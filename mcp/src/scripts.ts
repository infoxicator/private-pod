import { createHash, randomUUID } from 'node:crypto';
import { library, requireSlug, slugFor } from '../../cli/episodes.mjs';
import { parseSegment } from '../../cli/segments.mjs';
import { introductoryTts, usageCost } from '../../cli/studio/costs.mjs';
import { validateDialogue } from '../../cli/studio/editorial.mjs';
import { exists, keys, readJson, writeJson } from './storage.ts';
import type { Plan, Status } from './storage.ts';

export interface Segment { title: string; dialogue: string; role?: string; transition?: string }
export interface Script {
  id: string; format: string; title: string; summary: string; notes?: string; segments: Segment[]; created: string; updated: string;
}
export interface Variation {
  name: string; hosts?: Record<string, { name?: string; voice?: string }>; style?: string; music?: boolean;
}
export interface Chapter {
  path: string; title: string | null; role: string; transition?: string; cast: Record<string, string>; style?: string; script: string;
}
export interface RenderRequest { script: string; variations: string[] }

const line = /^([A-Za-z]+)((?:\s+\[[^\]]+\])?:\s+.+)$/;
const oneLine = (value: string) => value.replace(/[\x00-\x1f\x7f]+/g, ' ').trim();
const linesOf = (dialogue: string) => dialogue.split(/\r?\n/).map((text) => text.trim()).filter(Boolean);
const sha256 = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const maxWords = 4500;
const maxSegmentWords = 1500;

export function voiceUsd(config: any, usage: { promptTokenCount?: number; candidatesTokenCount?: number }): number | null {
  const model = config.ttsModel;
  const { usd, unknownRate } = usageCost(config, [{ model, introductoryTts: introductoryTts(model),
    input: usage.promptTokenCount ?? 0, output: usage.candidatesTokenCount ?? 0, cached: 0, searches: 0 }]);
  return unknownRate ? null : usd;
}

interface Options {
  bucket: R2Bucket;
  renders: Pick<Workflow<RenderRequest>, 'create' | 'get'>;
  config: any;
  audioUrl: (id: string, name: string) => Promise<string>;
}

export function makeScripts({ bucket, renders, config, audioUrl }: Options) {
  const model: string = config.ttsModel;
  const book: Record<string, string> = {
    ...Object.fromEntries(Object.values<string>(config.casts ?? {}).flatMap((cast) => cast.split(',').map((pair) => pair.split('=')))),
    ...config.botVoices,
  };

  function chaptersFor(segments: Segment[], { hosts = {}, style }: Omit<Variation, 'name'> = {}): Chapter[] {
    const speakers = new Set(segments.flatMap(({ dialogue }) => linesOf(dialogue).map((text) => line.exec(text)?.[1] ?? '')));
    for (const name of Object.keys(hosts)) {
      if (!speakers.has(name)) throw new Error(`"${name}" does not speak in this script. Its hosts are ${[...speakers].join(', ')}.`);
    }
    const cast: Record<string, string> = {};
    for (const name of speakers) {
      const to = hosts[name]?.name ?? name;
      const voice = hosts[name]?.voice ?? book[to];
      if (!voice) throw new Error(`No voice is set for "${to}". Known hosts are ${Object.keys(book).join(', ')}. Pass a Gemini voice to add another.`);
      if (Object.hasOwn(cast, to)) throw new Error(`Two hosts would both be called "${to}". Give each host a different name.`);
      cast[to] = voice;
    }
    // Renames all happen at once, so two hosts can swap places.
    const names = Object.keys(hosts).filter((name) => hosts[name].name);
    const rename = (text: string) => names.length
      ? text.replace(new RegExp(`\\b(?:${names.join('|')})\\b`, 'g'), (name) => hosts[name].name!) : text;
    const last = segments.length - 1;
    return segments.map(({ title, role, dialogue, transition }, index) => {
      const part = role ?? (last && index === 0 ? 'hook' : last && index === last ? 'outro' : 'chapter');
      const source = [
        `# chapter: ${rename(oneLine(title))}`, `# role: ${part}`, ...(transition ? [`# transition: ${transition}`] : []), '',
        ...linesOf(dialogue).map(rename),
      ].join('\n');
      return parseSegment(source, `/${String(index + 1).padStart(2, '0')}-segment.txt`, { cast, style: oneLine(style ?? config.style ?? '') }) as Chapter;
    });
  }

  async function read(id: string): Promise<Script> {
    const script = await readJson<Script>(bucket, keys.script(requireSlug(id)));
    if (!script) throw new Error(`No saved script called "${id}". Use list_library to see what is saved.`);
    return script;
  }

  async function save({ script_id: id, ...input }: { script_id?: string } & Omit<Script, 'id' | 'created' | 'updated'>) {
    const previous = id ? await read(id) : null;
    const hosts = [...new Set(input.segments.flatMap(({ dialogue }) => linesOf(dialogue).flatMap((text) => line.exec(text)?.[1] ?? [])))];
    const report = validateDialogue(input, hosts);
    for (const [index, { dialogue }] of input.segments.entries()) {
      if (dialogue.split(/\s+/).length > maxSegmentWords) report.hard.push(`Segment ${index + 1}: Split it. Keep a segment under ${maxSegmentWords} words.`);
    }
    if (report.hard.length) throw new Error('The script was not saved. Fix these first:\n- ' + report.hard.join('\n- '));
    if (report.spokenWords > maxWords) throw new Error(`The script has ${report.spokenWords} words. Keep an episode under ${maxWords}, or split it into parts.`);
    // Unknown voices can still be supplied by a variation. Everything else must voice as written.
    const missing = hosts.filter((name) => !book[name]);
    chaptersFor(input.segments, { hosts: Object.fromEntries(missing.map((name) => [name, { voice: 'Kore' }])) });
    const scriptId = id ?? `${slugFor(input.title).slice(0, 60) || 'episode'}-${randomUUID().slice(0, 6)}`;
    const stamp = new Date().toISOString();
    await writeJson(bucket, keys.script(scriptId), {
      id: scriptId, ...input, title: oneLine(input.title), created: previous?.created ?? stamp, updated: stamp,
    });
    const usd = voiceUsd(config, { promptTokenCount: Math.ceil(report.spokenWords * 1.7), candidatesTokenCount: Math.ceil(report.spokenWords / 2.4 * 25) });
    return {
      script_id: scriptId, words: report.spokenWords, hosts,
      estimated_minutes: Number((report.spokenWords / 145 + 0.25).toFixed(1)),
      estimated_usd_per_variation: usd === null ? null : Number(usd.toFixed(3)),
      ...(missing.length ? { needs_voice: missing } : {}),
      suggestions: report.soft,
    };
  }

  /** The stored status, or a failure if its workflow stopped without writing one. */
  async function current(id: string, name: string) {
    const status = await readJson<Status>(bucket, keys.status(id, requireSlug(name)));
    if (!status || status.state !== 'rendering') return status;
    // Only a definite answer counts as stopped. A failed lookup must not invite a second, paid render.
    const state = await renders.get(status.instance).then((instance) => instance.status()).then(({ status: value }) => value,
      (error) => /not_found/.test(error.message) ? 'missing' : 'unknown');
    if (!['errored', 'terminated', 'complete', 'missing'].includes(state)) return status;
    const latest = await readJson<Status>(bucket, keys.status(id, name));
    if (latest?.instance !== status.instance || latest.state !== 'rendering') return latest;
    return { ...latest, state: 'failed' as const, error: 'The render stopped early. Render it again to continue. Finished voices are kept.' };
  }

  async function describe(id: string, status: Status) {
    const { variation, state, settings, voices, usd, reused_voices, error, episode } = status;
    if (state === 'rendering') {
      const voiced = (await Promise.all(voices.map((hash) => exists(bucket, keys.voice(hash))))).filter(Boolean).length;
      return { variation, state: voiced < voices.length ? 'voicing' : 'mixing', voiced, total: voices.length };
    }
    if (!episode) return { variation, state, error };
    return {
      variation, state, seconds: Math.round(episode.entry.duration), audio_url: await audioUrl(id, variation), usd, reused_voices,
      ...(Object.keys(settings).length ? { settings } : {}),
      chapters: episode.entry.chapters.map(({ title, startTime }) => ({ title, start: Math.round(startTime) })),
    };
  }

  async function render(id: string, variations: Variation[]) {
    const script = await read(id);
    if (new Set(variations.map(({ name }) => name)).size !== variations.length) throw new Error('Give each variation a different name.');
    // Check every variation before any of them costs money.
    const plans = await Promise.all(variations.map(async ({ name, ...settings }) => {
      const chapters = chaptersFor(script.segments, settings);
      const music = settings.music !== false;
      const plan: Plan = {
        title: script.title, summary: script.summary, notes: script.notes || script.summary, music, chapters,
        voices: chapters.map(({ script: words, cast, style }) => sha256([model, words, cast, style, config.pronunciations]).slice(0, 32)),
      };
      const input = sha256(plan);
      const existing = await bucket.head(keys.status(id, name));
      const status = existing && await current(id, name);
      const keep = status?.input === input && status.state !== 'failed';
      if (status?.state === 'rendering' && !keep) throw new Error(`"${name}" is still rendering. Wait for it, or use another name.`);
      return { name, settings, plan, input, keep, etag: existing?.etag };
    }));
    const instance = randomUUID();
    const started: string[] = [];
    for (const { name, settings, plan, input, keep, etag } of plans) {
      if (keep) continue;
      const status: Status = { variation: name, state: 'rendering', input, instance, voices: plan.voices, settings };
      // The condition stops two identical calls from both paying for the same render.
      const claimed = await writeJson(bucket, keys.status(id, name), status, etag ? { etagMatches: etag } : { etagDoesNotMatch: '*' });
      if (!claimed) continue;
      await writeJson(bucket, keys.plan(id, name), plan);
      started.push(name);
    }
    if (started.length) await renders.create({ id: instance, params: { script: id, variations: started } });
    return check(id, variations.map(({ name }) => name));
  }

  async function names(id: string): Promise<string[]> {
    const { delimitedPrefixes } = await bucket.list({ prefix: keys.renders(id), delimiter: '/' });
    return delimitedPrefixes.map((prefix) => prefix.split('/').at(-2)!);
  }

  async function statuses(id: string, wanted?: string[]): Promise<Status[]> {
    return Promise.all((wanted?.length ? wanted : await names(id)).map(async (name) => {
      const status = await current(id, name);
      if (!status) throw new Error(`No variation called "${name}" for "${id}".`);
      return status;
    }));
  }

  async function check(id: string, wanted?: string[], waitSeconds = 0, signal?: AbortSignal) {
    await read(id);
    const deadline = Date.now() + waitSeconds * 1000;
    for (;;) {
      const all = await statuses(id, wanted);
      if (Date.now() >= deadline || signal?.aborted || !all.some(({ state }) => state === 'rendering')) {
        return Promise.all(all.map((status) => describe(id, status)));
      }
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }

  // The published library is shared with the daily show, so a write must not undo one made since it was read.
  function feed() {
    let etag: string | undefined;
    return library({
      async get(key: string) {
        const object = await bucket.get(key);
        etag = object?.etag;
        return object ? object.text() : null;
      },
      async put(key: string, data: string, contentType: string, copy = false) {
        const httpMetadata = { contentType };
        if (copy) {
          const source = await bucket.get(data);
          if (!source) throw new Error('The rendered audio is missing. Render it again.');
          await bucket.put(key, source.body, { httpMetadata });
          return;
        }
        if (key !== 'episodes.json') return void await bucket.put(key, data, { httpMetadata });
        const saved = await bucket.put(key, data, { httpMetadata, onlyIf: etag ? { etagMatches: etag } : { etagDoesNotMatch: '*' } });
        if (!saved) throw new Error('The feed changed while publishing. Nothing was added. Try again.');
        etag = saved.etag;
      },
      delete: (key: string) => bucket.delete(key),
    }, `/tmp/episodes-${randomUUID()}.json`);
  }

  async function published(): Promise<any[]> {
    const { episodes } = await feed().load();
    return episodes.sort((a: any, b: any) => Date.parse(b.date) - Date.parse(a.date));
  }

  async function list(limit: number) {
    const objects: R2Object[] = [];
    let cursor: string | undefined;
    do {
      const page = await bucket.list({ prefix: 'mcp/scripts/', cursor });
      objects.push(...page.objects);
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    objects.sort((a, b) => b.uploaded.valueOf() - a.uploaded.valueOf());
    const scripts = await Promise.all(objects.slice(0, limit).map(async ({ key }) => {
      const script = (await readJson<Script>(bucket, key))!;
      return { script_id: script.id, title: script.title, format: script.format, updated: script.updated, variations: await names(script.id) };
    }));
    return {
      scripts,
      published: (await published()).slice(0, limit)
        .map(({ slug, title, date, duration, summary }) => ({ slug, title, date, seconds: Math.round(duration), summary })),
    };
  }

  async function get(id: string) {
    const script = await readJson<Script>(bucket, keys.script(requireSlug(id)));
    if (script) return { ...script, variations: await check(id) };
    const episode = (await published()).find(({ slug }) => slug === id);
    if (!episode) throw new Error(`Nothing saved or published is called "${id}".`);
    const { slug, title, date, duration, summary, notes, chapters } = episode;
    return { slug, title, date, seconds: Math.round(duration), summary, notes, chapters };
  }

  /** The feed address contains the feed's own token, so take it from the feed instead of storing a second copy. */
  async function feedPrefix(): Promise<string> {
    const xml = await (await bucket.get('feed.xml'))?.text();
    const prefix = /<atom:link href="(https?:\/\/[^"&]+)\/feed\.xml" rel="self"/.exec(xml ?? '')?.[1];
    if (!prefix) throw new Error('The podcast feed does not exist yet. Set it up with pod init and publish once from the CLI.');
    return prefix;
  }

  async function publish({ script_id: id, variation, title, slug, replace = false }: {
    script_id: string; variation: string; title?: string; slug?: string; replace?: boolean;
  }) {
    const [status] = await statuses(requireSlug(id), [variation]);
    if (status.state !== 'ready' || !status.episode) throw new Error(`"${variation}" is not ready. Only a ready variation can be published.`);
    const { entry, chapterJson } = status.episode;
    const name = oneLine(title ?? entry.title);
    const episode = await feed().publish(config, await feedPrefix(), {
      audio: keys.audio(id, variation), chapterJson, entry: { ...entry, title: name, slug: requireSlug(slug ?? slugFor(name)) },
    } as any, { replaceMedia: replace }) as any;
    return { published: true, slug: episode.slug, title: episode.title, date: episode.date, seconds: Math.round(episode.duration) };
  }

  return { save, render, check, list, get, publish };
}

export type Scripts = ReturnType<typeof makeScripts>;
