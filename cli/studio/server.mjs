import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { root } from '../config.mjs';
import { slugFormat } from '../episodes.mjs';
import { requestError } from './agent.mjs';

const rootFiles = new Set(['/', '/app.mjs', '/icons.mjs', '/markdown.mjs', '/vendor/marked.mjs', '/style.css', '/manifest.webmanifest', '/service-worker.mjs']);
const mime = {
  '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.webp': 'image/webp', '.png': 'image/png', '.webmanifest': 'application/manifest+json',
};
const charset = 'application/json; charset=utf-8';

async function readBody(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) throw requestError('A JSON request is required.', 415);
  const limit = 11_230_000;
  if (Number(req.headers['content-length']) > limit) throw requestError('The upload is too large.', 413);
  let bytes = 0;
  const chunks = [];
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > limit) throw requestError('The upload is too large.', 413);
    chunks.push(chunk);
  }
  let value;
  try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw requestError('This request could not be read.'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw requestError('This request could not be read.');
  return value;
}

function rangeFor(header, size) {
  if (!header) return { start: 0, end: size - 1, status: 200 };
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return Number.isSafeInteger(start) && start <= end && start < size ? { start, end, status: 206 } : null;
}

async function streamMedia(req, res, slug, episodes, download) {
  const controller = new AbortController();
  res.once('close', () => controller.abort());
  const media = await episodes.media(slug, req.headers.range, controller.signal);
  if (!media) throw requestError('Audio could not be found.', 404);
  const headers = { 'content-type': 'audio/mpeg', 'accept-ranges': 'bytes' };
  if (download) headers['content-disposition'] = `attachment; filename="${slug}.mp3"`;
  if (media.response) {
    for (const name of ['content-range', 'content-length']) {
      const value = media.response.headers.get(name);
      if (value) headers[name] = value;
    }
    res.writeHead(media.response.status, headers);
    if (req.method !== 'HEAD' && media.response.body) await pipeline(Readable.fromWeb(media.response.body), res);
    else {
      await media.response.body?.cancel();
      res.end();
    }
    return;
  }
  const metadata = await stat(media.path).catch(() => null);
  if (!metadata?.isFile()) throw requestError('Audio could not be found.', 404);
  const { size } = metadata;
  const range = rangeFor(req.headers.range, size);
  if (!range) {
    res.writeHead(416, { 'content-range': `bytes */${size}` }).end();
    return;
  }
  const { start, end, status } = range;
  if (status === 206) headers['content-range'] = `bytes ${start}-${end}/${size}`;
  headers['content-length'] = String(end - start + 1);
  res.writeHead(status, headers);
  if (req.method === 'HEAD') res.end();
  else await pipeline(createReadStream(media.path, { start, end }), res);
}

export async function listenStudio({ port, events, snapshot, action, episodes }) {
  const clients = new Set();
  let origin;
  let revision = 0;
  const server = createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; media-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    res.setHeader('Cache-Control', 'no-store');
    const send = (status, value) => res.writeHead(status, { 'content-type': charset }).end(JSON.stringify(value));
    const host = new URL(origin);
    const localhost = 'localhost:' + host.port;
    if (req.method === 'GET' && req.headers.host?.toLowerCase() === localhost &&
        /^\/(?:\?|$)/.test(req.url ?? '') && (!req.headers.origin || req.headers.origin === 'http://' + localhost)) {
      res.writeHead(302, { location: origin + req.url }).end();
      return;
    }
    if (req.headers.host !== host.host || (req.headers.origin && req.headers.origin !== origin) ||
        req.headers['sec-fetch-site'] === 'cross-site') {
      send(403, { error: 'Open Studio at its loopback address.' });
      return;
    }
    try {
      if (!req.url?.startsWith('/') || req.url.startsWith('//')) throw requestError('Invalid Studio path.');
      const url = new URL(req.url, origin);
      const path = url.pathname;
      const read = req.method === 'GET' || req.method === 'HEAD';
      if (req.method === 'GET' && path === '/api/state') return send(200, snapshot());
      if (req.method === 'GET' && path === '/api/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', connection: 'keep-alive' });
        res.write(`data: ${revision}\n\n`);
        clients.add(res);
        res.once('close', () => clients.delete(res));
        return;
      }
      if (req.method === 'POST' && path === '/api/action') {
        if (req.headers.origin !== origin || req.headers['x-pod-studio'] !== '1') throw requestError('Open Studio to make changes.', 403);
        return send(200, await action(await readBody(req)) ?? { ok: true });
      }
      if (read && path.startsWith('/media/')) {
        const slug = /^\/media\/([^/]+)\.mp3$/.exec(path)?.[1];
        if (slug && slugFormat.test(slug)) return await streamMedia(req, res, slug, episodes, url.searchParams.has('download'));
      }
      if (read && (rootFiles.has(path) || /^\/assets\/[a-z0-9-]+\.(webp|png)$/.test(path))) {
        const file = path === '/' ? 'index.html' : path.slice(1);
        const location = path === '/vendor/marked.mjs'
          ? join(root, 'node_modules', 'marked', 'lib', 'marked.esm.js') : join(root, 'studio', file);
        const body = await readFile(location);
        res.writeHead(200, { 'content-type': mime[extname(file)] ?? 'application/octet-stream' });
        return res.end(req.method === 'HEAD' ? undefined : body);
      }
      send(404, { error: 'This Studio page could not be found.' });
    } catch (error) {
      if (res.headersSent || res.destroyed) return res.destroy();
      const plain = error.status || pathIsAction(req.url);
      send(error.status ?? 500, { error: plain ? error.message.replace(/\b[a-f0-9]{64}\b/gi, '[private]') : 'Studio could not open this item.' });
    }
  });
  const broadcast = () => {
    revision++;
    for (const client of clients) client.write(`data: ${revision}\n\n`);
  };
  const heartbeats = setInterval(() => {
    for (const client of clients) client.write(': ping\n\n');
  }, 20_000);
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', resolve);
    });
  } catch (error) {
    clearInterval(heartbeats);
    throw error;
  }
  origin = 'http://127.0.0.1:' + server.address().port;
  events.on('changed', broadcast);
  return {
    origin, server,
    close() {
      clearInterval(heartbeats);
      events.off('changed', broadcast);
      for (const client of clients) client.end();
      return new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      });
    },
  };
}

function pathIsAction(url) {
  return url === '/api/action';
}
