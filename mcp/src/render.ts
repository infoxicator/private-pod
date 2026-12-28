import { WorkflowEntrypoint } from 'cloudflare:workers';
import type { WorkflowEvent, WorkflowStep } from 'cloudflare:workers';
import { NonRetryableError } from 'cloudflare:workflows';
import { redact } from '../../cli/system.mjs';
import { geminiPayload } from '../../cli/tts.mjs';
import config from '../../pod.config.json';
import type { Env } from './env.ts';
import { voiceUsd } from './scripts.ts';
import type { RenderRequest } from './scripts.ts';
import { exists, keys, readJson, writeJson } from './storage.ts';
import type { Episode, Plan, Status } from './storage.ts';

const parallelVoices = 4;

/** Voices and mixes variations. It runs on after the agent disconnects, and each finished voice is kept. */
export class RenderWorkflow extends WorkflowEntrypoint<Env, RenderRequest> {
  async run(event: WorkflowEvent<RenderRequest>, step: WorkflowStep) {
    const { script, variations } = event.payload;
    const bucket = this.env.POD_BUCKET;
    const mixer = this.env.MIXER.getByName(event.instanceId);

    const plans = await step.do('load', async () => Promise.all(variations.map(async (name) =>
      ({ name, voices: (await readJson<Plan>(bucket, keys.plan(script, name)))!.voices }))));

    // Variations often share segments, so voice each different one once.
    const jobs = new Map<string, { name: string; index: number }>();
    for (const { name, voices } of plans) voices.forEach((hash, index) => { if (!jobs.has(hash)) jobs.set(hash, { name, index }); });
    const results = new Map<string, { usd: number; reused: boolean } | { error: string }>();
    const pending = [...jobs];
    await Promise.all(Array.from({ length: parallelVoices }, async () => {
      for (let job = pending.shift(); job; job = pending.shift()) {
        const [hash, { name, index }] = job;
        try {
          results.set(hash, await step.do(`voice ${hash}`, {
            retries: { limit: 2, delay: '3 seconds', backoff: 'exponential' }, timeout: '4 minutes',
          }, () => this.voice(mixer, script, name, index, hash)));
        } catch (error) {
          results.set(hash, { error: redact((error as Error).message) });
        }
      }
    }));

    const charged = new Set<string>();
    for (const { name, voices } of plans) {
      const voiced = voices.map((hash) => results.get(hash)!);
      const failure = voiced.find((result) => 'error' in result);
      if (failure && 'error' in failure) {
        await this.finish(step, script, name, event.instanceId, { state: 'failed', error: failure.error });
        continue;
      }
      let usd = 0;
      let reused = 0;
      for (const hash of voices) {
        const result = results.get(hash) as { usd: number; reused: boolean };
        if (result.reused || charged.has(hash)) reused++;
        else usd += result.usd;
        charged.add(hash);
      }
      try {
        const episode = await step.do(`mix ${name}`, { retries: { limit: 2, delay: '3 seconds' }, timeout: '10 minutes' }, () => this.mix(mixer, script, name));
        await this.finish(step, script, name, event.instanceId, { state: 'ready', episode, usd: Number(usd.toFixed(4)), reused_voices: reused });
      } catch (error) {
        await this.finish(step, script, name, event.instanceId, { state: 'failed', error: redact((error as Error).message) });
      }
    }
    await step.do('stop mixer', async () => { await mixer.stop(); });
  }

  private async finish(step: WorkflowStep, script: string, name: string, instance: string, change: Partial<Status>) {
    await step.do(`save ${name}`, async () => {
      const key = keys.status(script, name);
      const status = await readJson<Status>(this.env.POD_BUCKET, key);
      if (status?.instance === instance) await writeJson(this.env.POD_BUCKET, key, { ...status, ...change });
    });
  }

  private async voice(mixer: Fetcher, script: string, name: string, index: number, hash: string) {
    const bucket = this.env.POD_BUCKET;
    if (await exists(bucket, keys.voice(hash))) return { usd: 0, reused: true };
    const chapter = (await readJson<Plan>(bucket, keys.plan(script, name)))!.chapters[index];
    let wav: Response;
    if (this.env.MOCK_TTS === 'true') {
      wav = await mixer.fetch('http://mixer/tone', { method: 'POST', body: JSON.stringify({ script: chapter.script, index }) });
    } else {
      const model = config.ttsModel;
      const speech = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': this.env.GEMINI_API_KEY },
        body: JSON.stringify(geminiPayload(chapter, model, config.pronunciations)),
        signal: AbortSignal.timeout(200_000),
      });
      if (!speech.ok) {
        // Provider error bodies can contain request data.
        await speech.body?.cancel();
        const message = `Gemini returned HTTP ${speech.status} for segment ${index + 1}.`;
        throw speech.status < 500 && speech.status !== 429 && speech.status !== 408 ? new NonRetryableError(message) : new Error(message);
      }
      // Long segments are tens of megabytes, so the container decodes them instead of this Worker.
      wav = await mixer.fetch('http://mixer/decode', { method: 'POST', body: speech.body });
    }
    await mixed(wav);
    await save(bucket, keys.voice(hash), wav, 'audio/wav');
    return { usd: voiceUsd(config, JSON.parse(wav.headers.get('X-Usage') ?? '{}')) ?? 0, reused: false };
  }

  private async mix(mixer: Fetcher, script: string, name: string): Promise<Episode> {
    const bucket = this.env.POD_BUCKET;
    const { title, summary, notes, music, chapters, voices } = (await readJson<Plan>(bucket, keys.plan(script, name)))!;
    for (const hash of new Set(voices)) {
      const voice = await bucket.get(keys.voice(hash));
      if (!voice) throw new NonRetryableError('A voiced segment is missing. Render it again.');
      const stored = await mixed(await mixer.fetch(`http://mixer/voices/${hash}`, { method: 'PUT', body: voice.body }));
      await stored.body?.cancel();
    }
    const result = await mixed(await mixer.fetch(`http://mixer/mix/${name}`, {
      method: 'POST', body: JSON.stringify({ title, summary, notes, music, chapters, voices }),
    }));
    const episode = await result.json<Episode>();
    await save(bucket, keys.audio(script, name), await mixed(await mixer.fetch(`http://mixer/mp3/${name}`)), 'audio/mpeg');
    return episode;
  }
}

async function mixed(response: Response): Promise<Response> {
  if (!response.ok) {
    const { error } = await response.json<{ error?: string }>().catch(() => ({ error: undefined }));
    throw new Error(error ?? `The audio mixer returned HTTP ${response.status}.`);
  }
  return response;
}

async function save(bucket: R2Bucket, key: string, response: Response, contentType: string): Promise<void> {
  // R2 needs to know a stream's length up front.
  const { readable, writable } = new FixedLengthStream(Number(response.headers.get('Content-Length')));
  await Promise.all([response.body!.pipeTo(writable), bucket.put(key, readable, { httpMetadata: { contentType } })]);
}
