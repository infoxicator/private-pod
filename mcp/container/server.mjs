// The FFmpeg half of the MCP server. It holds no keys and has no internet access.
import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { readConfig } from '../../cli/config.mjs';
import { prepareEpisode } from '../../cli/episodes.mjs';
import { renderEpisode, resolveMusic } from '../../cli/render.mjs';
import { CommandError } from '../../cli/system.mjs';
import { geminiAudio, synthesize } from '../../cli/tts.mjs';

const config = await readConfig();
const work = await mkdtemp(join(tmpdir(), 'mixer-'));
const voicePath = (name) => join(work, `${name}.wav`);
const mp3Path = (name) => join(work, `${name}.mp3`);

async function body(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function send(response, status, value, headers = {}) {
  const data = Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value));
  response.writeHead(status, { 'Content-Type': 'application/json', ...headers, 'Content-Length': data.length }).end(data);
}

const routes = {
  'GET /health': (_, response) => send(response, 200, { ok: true }),

  // Turns a Gemini speech response into a WAV. The caller made the request, so the key never comes here.
  'POST /decode': async (request, response) => {
    let usage;
    const wav = await geminiAudio({ title: 'this segment', script: '', cast: { Host: 'Kore' } }, {
      model: config.ttsModel, apiKey: '', onUsage: (value) => { usage = value; },
      fetcher: async () => new Response(Readable.toWeb(request)),
    });
    send(response, 200, wav, { 'Content-Type': 'audio/wav', 'X-Usage': JSON.stringify(usage ?? {}) });
  },

  'POST /tone': async (request, response) => {
    const { script, index } = JSON.parse(await body(request));
    const path = voicePath(`tone-${randomUUID()}`);
    await synthesize({ script }, path, { backend: 'mock' }, index);
    send(response, 200, await readFile(path), { 'Content-Type': 'audio/wav', 'X-Usage': '{}' });
  },

  'PUT /voices': async (request, response, name) => {
    await pipeline(request, createWriteStream(voicePath(name)));
    send(response, 200, { ok: true });
  },

  'POST /mix': async (request, response, name) => {
    const { title, summary, notes, music, chapters, voices } = JSON.parse(await body(request));
    const chaptersOut = join(work, `${name}.chapters.json`);
    const notesPath = join(work, `${name}.md`);
    await writeFile(notesPath, notes);
    await renderEpisode(chapters, {
      title, pauseMs: 550, music: resolveMusic(config, music), voiced: voices.map(voicePath), out: mp3Path(name), chaptersOut,
    });
    const { entry, chapterJson } = await prepareEpisode({
      title, summary, slug: 'draft', audio: mp3Path(name), chapters: chaptersOut, notes: notesPath,
    });
    send(response, 200, { entry, chapterJson });
  },

  'GET /mp3': async (_, response, name) => {
    const { size } = await stat(mp3Path(name));
    response.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': size });
    await pipeline(createReadStream(mp3Path(name)), response);
  },
};

const server = createServer(async (request, response) => {
  const [, action, name = ''] = new URL(request.url, 'http://mixer').pathname.split('/');
  const run = routes[`${request.method} /${action}`];
  if (!run || !/^[a-z0-9_-]{0,100}$/.test(name)) return send(response, 404, { error: 'Not found.' });
  try {
    await run(request, response, name);
  } catch (error) {
    console.error(action, error.code ?? error.name);
    if (response.headersSent) return response.destroy();
    send(response, 500, { error: error instanceof CommandError ? 'FFmpeg could not process the audio.' : error.message });
  }
});
server.requestTimeout = 0;
server.listen(8080);
process.once('SIGTERM', () => process.exit(0));
