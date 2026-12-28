import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { baseUrl, cloudflareToken, feedToken, geminiKey, locked } from '../config.mjs';
import { library, prepareEpisode, requireSlug, slugFor } from '../episodes.mjs';
import { cachePath, createStorage } from '../r2.mjs';
import { renderEpisode, resolveMusic } from '../render.mjs';
import { parseSegment } from '../segments.mjs';
import { atomicWrite, json, readJson, redact } from '../system.mjs';
import { synthesize } from '../tts.mjs';
import { introductoryTts, usageCost } from '../studio/costs.mjs';
import { validateDialogue } from '../studio/editorial.mjs';

const line = /^([A-Za-z]+)((?:\s+\[[^\]]+\])?:\s+.+)$/;
const oneLine = (value) => value.replace(/[\x00-\x1f\x7f]+/g, ' ').trim();
const linesOf = (dialogue) => dialogue.split(/\r?\n/).map((text) => text.trim()).filter(Boolean);
const working = new Set(['queued', 'voicing', 'mixing']);
const maxWords = 4500;

async function optionalJson(path) {
  try { return await readJson(path); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

const directories = async (path) => (await readdir(path, { withFileTypes: true }).catch((error) => {
  if (error.code === 'ENOENT') return [];
  throw error;
})).filter((entry) => entry.isDirectory()).map(({ name }) => name);

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

export function makeScripts({ dir, config, mock, fetcher, storageFactory,
  keyAccess = () => geminiKey(config), feedAccess = () => feedToken(config, false) }) {
  const running = new Map();
  let queue = Promise.resolve();
  const model = config.ttsModel;
  const book = {
    ...Object.fromEntries(Object.values(config.casts ?? {}).flatMap((cast) => cast.split(',').map((pair) => pair.split('=')))),
    ...config.botVoices,
  };
  const scriptDir = (id) => join(dir, requireSlug(id));
  const variationDir = (id, name) => join(scriptDir(id), 'variations', requireSlug(name));
  const statusPath = (id, name) => join(variationDir(id, name), 'status.json');

  function voiceCost(words) {
    if (mock) return 0;
    const { usd, unknownRate } = usageCost(config, [{ model, introductoryTts: introductoryTts(model),
      input: Math.ceil(words * 1.7), output: Math.ceil(words / 2.4 * 25), cached: 0, searches: 0 }]);
    return unknownRate ? null : Number(usd.toFixed(3));
  }

  function chaptersFor(script, { hosts = {}, style } = {}) {
    const speakers = new Set(script.segments.flatMap(({ dialogue }) => linesOf(dialogue).map((text) => line.exec(text)?.[1])));
    for (const name of Object.keys(hosts)) {
      if (!speakers.has(name)) throw new Error(`"${name}" does not speak in this script. Its hosts are ${[...speakers].join(', ')}.`);
    }
    const cast = {};
    for (const name of speakers) {
      const to = hosts[name]?.name ?? name;
      const voice = hosts[name]?.voice ?? book[to];
      if (!voice) throw new Error(`No voice is set for "${to}". Known hosts are ${Object.keys(book).join(', ')}. Pass a Gemini voice to add another.`);
      if (Object.hasOwn(cast, to)) throw new Error(`Two hosts would both be called "${to}". Give each host a different name.`);
      cast[to] = voice;
    }
    // Renames all happen at once, so two hosts can swap places.
    const names = Object.keys(hosts).filter((name) => hosts[name].name);
    const rename = (text) => names.length
      ? text.replace(new RegExp(`\\b(?:${names.join('|')})\\b`, 'g'), (name) => hosts[name].name) : text;
    const last = script.segments.length - 1;
    return script.segments.map(({ title, role, dialogue, transition }, index) => {
      const part = role ?? (last && index === 0 ? 'hook' : last && index === last ? 'outro' : 'chapter');
      const source = [
        `# chapter: ${rename(oneLine(title))}`, `# role: ${part}`, ...(transition ? [`# transition: ${transition}`] : []), '',
        ...linesOf(dialogue).map(rename),
      ].join('\n');
      const path = join(dir, `${String(index + 1).padStart(2, '0')}-segment.txt`);
      return parseSegment(source, path, { cast, style: oneLine(style ?? config.style ?? '') });
    });
  }

  async function read(id) {
    const script = await optionalJson(join(scriptDir(id), 'script.json'));
    if (!script) throw new Error(`No saved script called "${id}". Use list_library to see what is saved.`);
    return script;
  }

  async function save({ script_id: id, ...input }) {
    const previous = id ? await read(id) : null;
    const hosts = [...new Set(input.segments.flatMap(({ dialogue }) => linesOf(dialogue).map((text) => line.exec(text)?.[1]).filter(Boolean)))];
    const report = validateDialogue(input, hosts);
    if (report.hard.length) throw new Error('The script was not saved. Fix these first:\n- ' + report.hard.join('\n- '));
    if (report.spokenWords > maxWords) throw new Error(`The script has ${report.spokenWords} words. Keep an episode under ${maxWords}, or split it into parts.`);
    // Unknown voices can still be supplied by a variation. Everything else must voice as written.
    const missing = hosts.filter((name) => !book[name]);
    chaptersFor(input, { hosts: Object.fromEntries(missing.map((name) => [name, { voice: 'Kore' }])) });
    const scriptId = id ?? `${slugFor(input.title).slice(0, 60) || 'episode'}-${randomUUID().slice(0, 6)}`;
    const stamp = new Date().toISOString();
    await atomicWrite(join(scriptDir(scriptId), 'script.json'), json({
      id: scriptId, ...input, title: oneLine(input.title), created: previous?.created ?? stamp, updated: stamp,
    }));
    return {
      script_id: scriptId, words: report.spokenWords, hosts,
      estimated_minutes: Number((report.spokenWords / 145 + 0.25).toFixed(1)),
      estimated_usd_per_variation: voiceCost(report.spokenWords),
      ...(missing.length ? { needs_voice: missing } : {}),
      suggestions: report.soft,
    };
  }

  async function status(id, name) {
    const saved = await optionalJson(statusPath(id, name));
    if (!saved) throw new Error(`No variation called "${name}" for "${id}".`);
    const lost = working.has(saved.state) && (saved.pid === process.pid ? !running.has(`${id}/${name}`) : !alive(saved.pid));
    const { pid, input, ...result } = saved;
    return lost ? { ...result, state: 'interrupted', error: 'The server stopped during this render. Render it again to continue. Finished voices are kept.' } : result;
  }

  async function render(id, variations) {
    const script = await read(id);
    if (new Set(variations.map(({ name }) => name)).size !== variations.length) throw new Error('Give each variation a different name.');
    // Check every variation before any of them costs money.
    const plans = [];
    for (const variation of variations) {
      const chapters = chaptersFor(script, variation);
      const input = createHash('sha256').update(JSON.stringify([
        model, variation.music !== false, script.title, script.summary, script.notes, chapters.map(({ path, ...chapter }) => chapter),
      ])).digest('hex');
      const saved = await optionalJson(statusPath(id, variation.name));
      const current = saved && await status(id, variation.name);
      const same = saved?.input === input;
      if (current && working.has(current.state) && !same) throw new Error(`"${variation.name}" is still rendering. Wait for it, or use another name.`);
      plans.push({ variation, chapters, input, keep: same && (current.state === 'ready' || working.has(current.state)) });
    }
    const apiKey = mock ? undefined : await keyAccess();
    if (!mock && plans.some(({ keep }) => !keep) && !apiKey) throw new Error('Set GEMINI_API_KEY or store it in Keychain as gemini-api-key.');
    for (const plan of plans) {
      if (plan.keep) continue;
      const { variation, chapters, input } = plan;
      const key = `${id}/${variation.name}`;
      const controller = new AbortController();
      running.set(key, controller);
      const record = { variation: variation.name, state: 'queued', voiced: 0, total: chapters.length, reused_voices: 0, usd: 0, pid: process.pid, input };
      await atomicWrite(statusPath(id, variation.name), json(record));
      queue = queue.then(() => produce({ id, script, variation, chapters, apiKey, record, signal: controller.signal }))
        .catch((error) => console.error('pod mcp: could not save a render result:', error.code ?? error.name))
        .finally(() => running.delete(key));
    }
    return Promise.all(variations.map(({ name }) => status(id, name)));
  }

  async function produce({ id, script, variation, chapters, apiKey, record, signal }) {
    const folder = variationDir(id, variation.name);
    const voices = join(scriptDir(id), 'voices');
    let writes = Promise.resolve();
    const update = (change) => {
      Object.assign(record, change);
      const snapshot = json(record);
      return writes = writes.then(() => atomicWrite(statusPath(id, variation.name), snapshot));
    };
    try {
      signal.throwIfAborted();
      await update({ state: 'voicing' });
      await mkdir(voices, { recursive: true, mode: 0o700 });
      const voice = async (chapter, index) => {
        const { script: words, cast, style } = chapter;
        const hash = createHash('sha256').update(JSON.stringify([model, words, cast, style, config.pronunciations])).digest('hex').slice(0, 32);
        const path = join(voices, `${hash}.wav`);
        if (await stat(path).catch(() => null)) record.reused_voices++;
        else {
          const temporary = join(voices, `${randomUUID()}.partial.wav`);
          const options = { model, apiKey, pronunciations: config.pronunciations, backend: mock ? 'mock' : 'gemini', signal, fetcher,
            onUsage: (usage) => {
              const { usd } = usageCost(config, [{ model, introductoryTts: introductoryTts(model), input: usage?.promptTokenCount ?? 0,
                output: usage?.candidatesTokenCount ?? 0, cached: 0, searches: 0 }]);
              record.usd = Number((record.usd + usd).toFixed(4));
            } };
          try {
            for (let attempt = 1; ; attempt++) {
              try { await synthesize(chapter, temporary, options, index); break; }
              catch (error) {
                signal.throwIfAborted();
                if (attempt === 3 || /HTTP 4(?!29|08)/.test(error.message)) throw error;
                await new Promise((resolve) => setTimeout(resolve, attempt * 1500));
              }
            }
            await rename(temporary, path);
          } finally { await rm(temporary, { force: true }); }
        }
        await update({ voiced: record.voiced + 1 });
        return path;
      };
      const voiced = [];
      let next = 0;
      const results = await Promise.allSettled(Array.from({ length: 4 }, async () => {
        while (next < chapters.length) {
          signal.throwIfAborted();
          const index = next++;
          try { voiced[index] = await voice(chapters[index], index); }
          catch (error) { next = chapters.length; throw error; }
        }
      }));
      const failure = results.find(({ status: outcome }) => outcome === 'rejected');
      if (failure) throw failure.reason;
      await update({ state: 'mixing' });
      const rendered = await renderEpisode(chapters, {
        title: script.title, pauseMs: 550, music: resolveMusic(config, variation.music !== false), voiced, signal,
        out: join(folder, 'episode.mp3'), chaptersOut: join(folder, 'chapters.json'),
      });
      await atomicWrite(join(folder, 'notes.md'), script.notes || script.summary);
      // Later script edits must not change what this audio is published as.
      await atomicWrite(join(folder, 'episode.json'), json({ title: script.title, summary: script.summary }));
      await update({
        state: 'ready', seconds: Math.round(rendered.duration), audio: rendered.audio,
        chapters: rendered.chapters.map(({ title, startTime }) => ({ title, start: Math.round(startTime) })),
      });
    } catch (error) {
      await update(signal.aborted
        ? { state: 'interrupted', error: 'The server stopped during this render. Render it again to continue. Finished voices are kept.' }
        : { state: 'failed', error: error.name === 'CommandError' ? 'FFmpeg could not process the audio.' : redact(error.message) });
    }
  }

  async function check(id, names, waitSeconds = 0, signal) {
    await read(id);
    const wanted = names?.length ? names : await directories(join(scriptDir(id), 'variations'));
    const deadline = Date.now() + waitSeconds * 1000;
    for (;;) {
      const all = await Promise.all(wanted.map((name) => status(id, name)));
      if (Date.now() >= deadline || signal?.aborted || !all.some(({ state }) => working.has(state))) return all;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }

  async function remote(action) {
    const storage = storageFactory ? await storageFactory() : createStorage(config.bucket, false, await cloudflareToken(config));
    return locked('remote', () => action(library(storage, cachePath(config, false))));
  }

  async function published() {
    if (mock) return [];
    const { episodes } = await remote((db) => db.load());
    return episodes.sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
  }

  async function list(limit) {
    const saved = await Promise.all((await directories(dir)).map(async (id) => {
      const script = await optionalJson(join(dir, id, 'script.json'));
      return script && { script_id: id, title: script.title, format: script.format, updated: script.updated,
        variations: (await check(id)).map(({ variation, state }) => ({ variation, state })) };
    }));
    const result = { scripts: saved.filter(Boolean).sort((a, b) => b.updated.localeCompare(a.updated)).slice(0, limit) };
    try {
      result.published = (await published()).slice(0, limit)
        .map(({ slug, title, date, duration, summary }) => ({ slug, title, date, seconds: Math.round(duration), summary }));
    } catch (error) {
      result.published_error = redact(error.message);
    }
    return result;
  }

  async function get(id) {
    const script = await optionalJson(join(scriptDir(id), 'script.json'));
    if (script) return { ...script, variations: await check(id) };
    const episode = (await published()).find(({ slug }) => slug === id);
    if (!episode) throw new Error(`Nothing saved or published is called "${id}".`);
    const { slug, title, date, duration, summary, notes, chapters } = episode;
    return { slug, title, date, seconds: Math.round(duration), summary, notes, chapters };
  }

  async function publish({ script_id: id, variation, title, slug, replace = false }) {
    const current = await status(id, variation);
    if (current.state !== 'ready') throw new Error(`"${variation}" is ${current.state}. Only a ready variation can be published.`);
    const folder = variationDir(id, variation);
    const meta = await readJson(join(folder, 'episode.json'));
    const name = oneLine(title ?? meta.title);
    const entry = await prepareEpisode({
      title: name, slug: slug ?? slugFor(name), summary: meta.summary,
      audio: join(folder, 'episode.mp3'), chapters: join(folder, 'chapters.json'), notes: join(folder, 'notes.md'),
    });
    if (mock) return { published: false, mock: true, slug: entry.entry.slug, title: name };
    const token = await feedAccess();
    const episode = await remote((db) => db.publish(config, `${baseUrl(config, false)}/${token}`, entry, { replaceMedia: replace }));
    return { published: true, slug: episode.slug, title: episode.title, date: episode.date, seconds: Math.round(episode.duration) };
  }

  return {
    save, render, check, list, get, publish,
    async close() {
      for (const controller of running.values()) controller.abort();
      await queue;
    },
  };
}
