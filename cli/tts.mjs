import { writeFile } from 'node:fs/promises';
import { run } from './system.mjs';

export const sampleRate = 24000;

export function pcmToWav(pcm) {
  if (!pcm.length || pcm.length % 2 !== 0) throw new Error('Gemini returned incomplete 16-bit PCM audio.');
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(pcm.length + 36, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

function parseTurns(script, speakers) {
  const speakerNames = new Set(speakers.map(([name]) => name));
  const turns = [];
  for (const rawLine of script.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^([^:[\]\n]+?)(?:\s*\[([^\]\n]+)\])?\s*:\s*(.*)$/.exec(line);
    if (match && speakerNames.has(match[1].trim())) {
      const speaker = match[1].trim();
      const cue = match[2]?.trim();
      const body = match[3].trim();
      turns.push({ speaker, text: body, cue });
    } else if (turns.length) {
      turns[turns.length - 1].text += ` ${line}`;
    } else {
      turns.push({ speaker: speakers[0][0], text: line });
    }
  }
  return turns;
}

export function applyPronunciations(text, pronunciations) {
  if (!pronunciations || typeof pronunciations !== 'object') return text;
  let result = text;
  for (const [term, spoken] of Object.entries(pronunciations)) {
    if (!term || !spoken) continue;
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    result = result.replace(new RegExp(`\\b${escaped}\\b`, 'gi'), spoken);
  }
  return result;
}

export function geminiPayload(chapter, model = 'gemini-3.8-flash-tts', pronunciations) {
  const speakers = Object.entries(chapter.cast);
  const voiceConfig = (voiceName) => ({ prebuiltVoiceConfig: { voiceName } });
  const speechConfig = speakers.length === 1
    ? { voiceConfig: voiceConfig(speakers[0][1]) }
    : { multiSpeakerVoiceConfig: {
      speakerVoiceConfigs: speakers.map(([speaker, voice]) => ({ speaker, voiceConfig: voiceConfig(voice) })),
    } };
  const rawScript = applyPronunciations(chapter.script, pronunciations);
  if (/^gemini-2\.5-/i.test(model)) {
    const script = rawScript.replace(/^\s*([^:[\]\n]+?)\s*\[([^\]\n]+)\]\s*:/gm, '$1: [$2]')
      .replace(/^([^:\n]+):\s*/gm, (line, speaker) =>
        speakers.length === 1 && speaker === speakers[0][0] ? '' : line,
      );
    const prompt = [
      'Perform the following podcast script. Speak only the dialogue. Use speaker names and bracketed cues as direction.',
      chapter.style,
      'Script:',
      script,
    ].filter(Boolean).join('\n\n');
    return {
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { responseModalities: ['AUDIO'], speechConfig },
    };
  }
  const turns = parseTurns(rawScript, speakers);
  const parts = turns.map(({ speaker, text, cue }) => {
    const speechMetadata = {};
    if (speakers.length > 1) speechMetadata.speaker = speaker;
    const mergedStyle = [chapter.style, cue ? `Delivery tone: ${cue}.` : ''].filter(Boolean).join(' ');
    if (mergedStyle) speechMetadata.style = mergedStyle;
    return Object.keys(speechMetadata).length ? { text, speechMetadata } : { text };
  });
  return {
    contents: [{ role: 'user', parts }],
    generationConfig: { responseModalities: ['AUDIO'], speechConfig },
  };
}

export async function geminiAudio(chapter, { model, apiKey, pronunciations, signal, onUsage, fetcher = fetch }) {
  let response;
  try {
    response = await fetcher(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify(geminiPayload(chapter, model, pronunciations)),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(180_000)]) : AbortSignal.timeout(180_000),
      },
    );
  } catch {
    throw new Error(`Gemini TTS could not be reached for "${chapter.title}".`);
  }
  if (!response.ok) {
    // Provider error bodies can contain request data.
    await response.body?.cancel();
    throw new Error(`Gemini TTS returned HTTP ${response.status} for "${chapter.title}" (model ${model}).`);
  }
  const result = await response.json();
  await onUsage?.(result.usageMetadata);
  const parts = (result.candidates?.[0]?.content?.parts ?? [])
    .map((part) => part.inlineData).filter((part) => part?.data);
  if (!parts.length) throw new Error(`Gemini returned no audio for "${chapter.title}".`);
  if (parts.length === 1 && /^audio\/(?:wav|x-wav)(?:;|$)/i.test(parts[0].mimeType)) {
    return Buffer.from(parts[0].data, 'base64');
  }
  for (const part of parts) {
    if (!/^audio\/(?:L16|pcm)(?:;|$)/i.test(part.mimeType) ||
      /rate=(?!24000\b)\d+|channels=(?!1\b)\d+/i.test(part.mimeType)) {
      throw new Error(`Gemini returned an unsupported audio format for "${chapter.title}".`);
    }
  }
  return pcmToWav(Buffer.concat(parts.map((part) => Buffer.from(part.data, 'base64'))));
}

export async function synthesize(chapter, file, options, index) {
  if (options.backend === 'mock') {
    const words = chapter.script.split(/\s+/).length;
    const duration = options.mockDuration ?? Math.max(1.5, Math.min(5, words / 40));
    await run('ffmpeg', [
      '-nostdin', '-v', 'error', '-f', 'lavfi',
      '-i', `sine=frequency=${220 + (index % 30) * 47}:sample_rate=${sampleRate}:duration=${duration}`,
      '-af', 'afade=d=0.03,areverse,afade=d=0.03,areverse', '-c:a', 'pcm_s16le', file,
    ], { signal: options.signal });
    return;
  }
  if (options.backend === 'gemini-api') {
    const cast = Object.entries(chapter.cast);
    const voices = cast.length === 1
      ? ['--voice', cast[0][1]]
      : ['--multi-speaker', cast.map(([name, voice]) => `${name}=${voice}`).join(',')];
    try {
      await run('gemini-api', ['tts', '--model', options.model, ...voices,
        ...(chapter.style ? ['--style', chapter.style] : []), '--out', file, '--', applyPronunciations(chapter.script, options.pronunciations)], {
        env: options.apiKey ? { ...process.env, GEMINI_API_KEY: options.apiKey } : process.env,
      });
    } catch (error) {
      if (error.message.startsWith('Required command')) throw error;
      throw new Error(`gemini-api TTS failed for "${chapter.title}". Check its installation and authentication.`);
    }
    return;
  }
  await writeFile(file, await geminiAudio(chapter, options), { mode: 0o600 });
}
