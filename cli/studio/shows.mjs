import { lookup } from 'node:dns/promises';
import { request as requestHttp } from 'node:http';
import { request as requestHttps } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { publicLink } from './gemini.mjs';

const reserved = new BlockList();
for (const [ip, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16],
  ['192.88.99.0', 24], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
]) reserved.addSubnet(ip, bits, 'ipv4');
for (const [ip, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) reserved.addSubnet(ip, bits, 'ipv6');
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');

export function publicAddress(address) {
  const family = isIP(address);
  return family === 4 ? !reserved.check(address, 'ipv4')
    : family === 6 && globalV6.check(address, 'ipv6') && !reserved.check(address, 'ipv6');
}

export async function externalText(input, signal, { maxBytes = 5_000_000, preview = false } = {}) {
  let current = input;
  for (let redirects = 0; redirects < 5; redirects++) {
    const safe = publicLink(current);
    if (!safe) throw new Error('Use a public podcast or RSS link.');
    const url = new URL(safe);
    if (url.port) throw new Error('Use a public podcast link on its standard port.');
    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    signal?.throwIfAborted();
    const addresses = isIP(hostname)
      ? [{ address: hostname, family: isIP(hostname) }]
      : await raceLookup(hostname, signal);
    if (!addresses.length || addresses.some(({ address }) => !publicAddress(address))) {
      throw new Error('Studio can only open public podcast links.');
    }
    const chosen = addresses[0];
    const request = url.protocol === 'https:' ? requestHttps : requestHttp;
    const res = await new Promise((resolve, reject) => {
      const req = request(url, {
        signal, agent: false, autoSelectFamily: false,
        lookup: (_host, _opts, cb) => cb(null, chosen.address, chosen.family),
        headers: { accept: preview ? 'text/html, text/plain, application/pdf, application/rss+xml, application/xml' :
          'application/json, application/rss+xml, application/xml, text/xml, text/html',
          ...(preview ? { range: `bytes=0-${maxBytes - 1}` } : {}) },
      }, resolve);
      req.on('error', reject).end();
    });
    if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
      current = new URL(res.headers.location, url).href;
      res.destroy();
      continue;
    }
    if (res.statusCode !== 200 && (!preview || res.statusCode !== 206)) {
      res.destroy();
      throw new Error('The podcast service could not return that show.');
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of res) {
      size += chunk.length;
      if (size > maxBytes) {
        if (preview) {
          chunks.push(chunk.subarray(0, maxBytes - (size - chunk.length)));
          break;
        }
        res.destroy();
        throw new Error('This podcast feed is too large to read.');
      }
      chunks.push(chunk);
    }
    return { text: Buffer.concat(chunks).toString('utf8'), url: url.href, status: res.statusCode, contentType: res.headers['content-type'], disposition: res.headers['content-disposition'] };
  }
  throw new Error('The show link redirects too many times.');
}

async function raceLookup(hostname, signal) {
  if (!signal) return lookup(hostname, { all: true }).catch(() => []);
  const abort = Promise.withResolvers();
  const stop = () => abort.reject(signal.reason);
  signal.addEventListener('abort', stop, { once: true });
  try {
    signal.throwIfAborted();
    return await Promise.race([lookup(hostname, { all: true }).catch(() => []), abort.promise]);
  } finally { signal.removeEventListener('abort', stop); }
}

export function plain(value) {
  const entities = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', bull: '•', middot: '·',
    mdash: '—', ndash: '–', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', copy: '©' };
  return value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]*>/g, ' ')
    .replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (all, entity) => {
      if (entity.startsWith('#')) {
        const code = /^#x/i.test(entity) ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1));
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
      }
      return Object.hasOwn(entities, entity.toLowerCase()) ? entities[entity.toLowerCase()] : all;
    }).replace(/\s+/g, ' ').trim();
}

export function tag(xml, name) {
  return plain(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, 'i').exec(xml)?.[1] ?? '');
}

export function readShow(xml, url) {
  const entries = [...xml.matchAll(/<(item|entry)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi)];
  if (!entries.length) throw new Error('No recent episodes were found at this podcast link.');
  return {
    title: tag(xml.slice(0, entries[0].index), 'title') || new URL(url).hostname,
    url,
    episodes: entries.slice(0, 6).map(([, , entry]) => ({
      title: tag(entry, 'title').slice(0, 220),
      description: (tag(entry, 'description') || tag(entry, 'summary')).slice(0, 700),
      duration: tag(entry, 'itunes:duration').slice(0, 20),
    })),
  };
}

export async function searchShows(query, { mock, signal }) {
  if (publicLink(query)) {
    const show = await showDetails(query, { mock, signal });
    return [{ title: show.title, author: mock ? 'Mock podcast' : 'Public show', url: show.url }];
  }
  if (mock) return [
    { title: query + ' · Desk Notes', author: 'Mock podcast', url: 'https://example.com/desk-notes.xml' },
    { title: query + ' · The Long Read', author: 'Mock podcast', url: 'https://example.com/long-read.xml' },
  ];
  const deadline = AbortSignal.any([AbortSignal.timeout(18_000), ...(signal ? [signal] : [])]);
  const { text } = await externalText('https://itunes.apple.com/search?' + new URLSearchParams({
    term: query, media: 'podcast', entity: 'podcast', limit: '10',
  }), deadline);
  return (JSON.parse(text).results ?? []).filter((show) => publicLink(show.feedUrl)).map((show) => ({
    title: show.collectionName, author: show.artistName, url: show.feedUrl,
  }));
}

export async function showDetails(link, { mock, signal }) {
  if (!publicLink(link)) throw new Error('Enter a public podcast or RSS link.');
  if (mock) return {
    title: link.includes('long-read') ? 'The Long Read' : 'Desk Notes', url: link,
    episodes: [
      { title: 'One question, three lenses', description: 'A short scene opens the show, then three chapters look at the same question from different angles.', duration: '12:00' },
      { title: 'A question from the inbox', description: 'A listener question, a quick explainer and a practical takeaway.', duration: '10:30' },
    ],
  };
  const deadline = AbortSignal.any([AbortSignal.timeout(22_000), ...(signal ? [signal] : [])]);
  const url = new URL(link);
  const appleId = url.hostname === 'podcasts.apple.com' && /\/id(\d+)\/?$/.exec(url.pathname)?.[1];
  if (appleId) {
    const { text } = await externalText(`https://itunes.apple.com/lookup?id=${appleId}&entity=podcast`, deadline);
    link = JSON.parse(text).results?.find((item) => item.feedUrl)?.feedUrl;
    if (!link) throw new Error('Apple Podcasts did not provide an RSS link for this show.');
  }
  const response = await externalText(link, deadline);
  if (/^\s*(?:<!doctype html|<html)/i.test(response.text)) {
    const alternate = [...response.text.matchAll(/<link\s+[^>]*>/gi)].find(([html]) => /type\s*=\s*['"]application\/(?:rss|atom)\+xml['"]/i.test(html));
    const href = alternate && /href\s*=\s*['"]([^'"]+)['"]/i.exec(alternate[0])?.[1];
    if (!href) throw new Error('This page has no discoverable RSS feed. Paste the show’s RSS link.');
    const feed = await externalText(new URL(plain(href), response.url).href, deadline);
    return readShow(feed.text, feed.url);
  }
  return readShow(response.text, response.url);
}
