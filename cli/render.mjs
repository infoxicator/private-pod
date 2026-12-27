import { copyFile, access, mkdir, mkdtemp, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { atomicWrite, json, run } from './system.mjs';
import { sampleRate, synthesize } from './tts.mjs';

import { root } from './config.mjs';

export function resolveMusic(config, enabled = true) {
  if (!enabled || !config.music) return undefined;
  const { intro, sting, outro, ...timing } = config.music;
  return { ...timing, intro: intro && join(root, intro), sting: sting && join(root, sting), outro: outro && join(root, outro) };
}

const loudnorm = 'loudnorm=I=-16:TP=-1.5:LRA=11';
const musicSampleRate = 44100;

async function probe(path, args) {
  const { stdout } = await run('ffprobe', ['-v', 'error', ...args, '-of', 'json', resolve(path)]);
  return JSON.parse(stdout);
}

export async function inspectMp3(path) {
  const result = await probe(path, ['-show_format', '-show_streams', '-show_chapters']);
  const audio = result.streams.find((stream) => stream.codec_type === 'audio');
  const duration = Number(result.format.duration);
  if (audio?.codec_name !== 'mp3' || !Number.isFinite(duration) || duration <= 0) {
    throw new Error('Audio must be a readable MP3.');
  }
  return { duration, size: (await stat(path)).size, chapters: result.chapters ?? [] };
}

async function wavSamples(path, expectedRate = sampleRate, expectedChannels = 1) {
  const { streams } = await probe(path, ['-select_streams', 'a:0', '-show_streams']);
  const stream = streams[0];
  if (stream?.sample_rate !== String(expectedRate) || stream.channels !== expectedChannels ||
      stream.codec_name !== 'pcm_s16le' || stream.time_base !== `1/${expectedRate}` ||
      !Number.isSafeInteger(stream.duration_ts) || stream.duration_ts <= 0) {
    throw new Error(`Expected ${expectedRate} Hz ${expectedChannels}-channel 16-bit PCM WAV.`);
  }
  return stream.duration_ts;
}

async function audioDuration(path) {
  const { format } = await probe(path, ['-show_format']);
  const duration = Number(format?.duration);
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new Error(`Unreadable audio asset: ${path}`);
  }
  return duration;
}

async function fileExists(path) {
  if (!path) return false;
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function duckingEnvelope({ lead, voiceDur, fullVol, duckVol, tailVol }) {
  const d0 = Math.max(0, lead - 0.35);
  const d1 = lead + 0.15;
  const u0 = lead + voiceDur + 0.05;
  const u1 = u0 + 0.40;
  const f = (n) => n.toFixed(4);
  return (
    `if(lt(t,${f(d0)}),${f(fullVol)},` +
    `if(lt(t,${f(d1)}),${f(fullVol)}-(${f(fullVol - duckVol)})*(t-${f(d0)})/${f(d1 - d0)},` +
    `if(lt(t,${f(u0)}),${f(duckVol)},` +
    `if(lt(t,${f(u1)}),${f(duckVol)}+(${f(tailVol - duckVol)})*(t-${f(u0)})/${f(u1 - u0)},` +
    `${f(tailVol)}))))`
  );
}

async function toStereoMaster(inputPath, outputPath) {
  await run('ffmpeg', [
    '-nostdin', '-v', 'error', '-y', '-i', inputPath,
    '-ar', String(musicSampleRate), '-ac', '2', '-c:a', 'pcm_s16le', outputPath,
  ]);
  return wavSamples(outputPath, musicSampleRate, 2);
}

async function makeSilence(outputPath, durationSec, rate, channels) {
  const samples = Math.max(1, Math.round(durationSec * rate));
  const layout = channels === 2 ? 'stereo' : 'mono';
  await run('ffmpeg', [
    '-nostdin', '-v', 'error', '-y', '-f', 'lavfi',
    '-i', `anullsrc=r=${rate}:cl=${layout}`,
    '-af', `atrim=end_sample=${samples}`,
    '-c:a', 'pcm_s16le', outputPath,
  ]);
  return wavSamples(outputPath, rate, channels);
}

async function mixOverBed({ voicePath, musicPath, outputPath, leadSec, tailSec, endAligned = false, fadeOutSec = 0.75 }) {
  const voiceSamples = await wavSamples(voicePath, sampleRate, 1);
  const voiceDur = voiceSamples / sampleRate;
  const totalDur = leadSec + voiceDur + tailSec;
  const delayMs = Math.round(leadSec * 1000);
  const envExpr = duckingEnvelope({
    lead: leadSec,
    voiceDur,
    fullVol: endAligned ? 0.75 : 0.72,
    duckVol: 0.16,
    tailVol: endAligned ? 0.82 : 0.78,
  });

  const musicInputArgs = [];
  let fadeInFilter = 'afade=t=in:st=0:d=0.08';
  let fadeOutFilter = fadeOutSec > 0
    ? `,afade=t=out:st=${Math.max(0, totalDur - fadeOutSec).toFixed(3)}:d=${fadeOutSec.toFixed(3)}`
    : '';

  if (endAligned) {
    const assetDur = await audioDuration(musicPath);
    if (assetDur >= totalDur) {
      const startOffset = Math.max(0, assetDur - totalDur);
      musicInputArgs.push('-ss', startOffset.toFixed(3), '-i', musicPath);
      fadeInFilter = 'afade=t=in:st=0:d=0.35';
      fadeOutFilter = '';
    } else {
      musicInputArgs.push('-stream_loop', '-1', '-i', musicPath);
    }
  } else {
    musicInputArgs.push('-stream_loop', '-1', '-i', musicPath);
  }

  const filterComplex = [
    `[0:a]aformat=sample_rates=${musicSampleRate}:channel_layouts=stereo,` +
      `atrim=0:${totalDur.toFixed(3)},asetpts=PTS-STARTPTS,` +
      `volume='${envExpr}':eval=frame,${fadeInFilter}${fadeOutFilter}[bed]`,
    `[1:a]aformat=sample_rates=${musicSampleRate}:channel_layouts=stereo,` +
      `adelay=${delayMs}|${delayMs},apad=whole_dur=${totalDur.toFixed(3)}[vox]`,
    `[bed][vox]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95[out]`,
  ].join(';');

  await run('ffmpeg', [
    '-nostdin', '-v', 'error', '-y',
    ...musicInputArgs,
    '-i', voicePath,
    '-filter_complex', filterComplex,
    '-map', '[out]',
    '-ar', String(musicSampleRate), '-ac', '2', '-c:a', 'pcm_s16le',
    outputPath,
  ]);
  return wavSamples(outputPath, musicSampleRate, 2);
}

async function prepareSting(stingPath, outputPath) {
  await run('ffmpeg', [
    '-nostdin', '-v', 'error', '-y', '-i', stingPath,
    '-af', `aformat=sample_rates=${musicSampleRate}:channel_layouts=stereo,volume=0.80`,
    '-ar', String(musicSampleRate), '-ac', '2', '-c:a', 'pcm_s16le',
    outputPath,
  ]);
  return wavSamples(outputPath, musicSampleRate, 2);
}

function ffmetadata(title, chapters, rate) {
  const escape = (value) => value.replace(/\r?\n/g, ' ').replace(/[\\=;#]/g, '\\$&');
  const milliseconds = (samples) => Math.round(samples * 1000 / rate);
  return [
    ';FFMETADATA1', `title=${escape(title)}`,
    ...chapters.flatMap((chapter) => [
      '[CHAPTER]', 'TIMEBASE=1/1000', `START=${milliseconds(chapter.start)}`,
      `END=${milliseconds(chapter.end)}`, `title=${escape(chapter.title)}`,
    ]),
  ].join('\n') + '\n';
}

export async function renderEpisode(chapters, options) {
  const { title, pauseMs, music } = options;
  const out = resolve(options.out);
  const chaptersOut = resolve(options.chaptersOut);
  if (out === chaptersOut || chapters.some(({ path }) => path === out || path === chaptersOut)) {
    throw new Error('Audio, chapter JSON, and script paths must be distinct.');
  }

  const hasMusicAssets = Boolean(
    music && (await fileExists(music.intro) || await fileExists(music.sting) || await fileExists(music.outro)),
  );
  const useBroadcastMix = hasMusicAssets && (
    options.forceMusic ||
    chapters.some((c) => c.role && c.role !== 'chapter') ||
    chapters.some((c) => c.transition === 'sting')
  );

  const temporary = await mkdtemp(join(tmpdir(), 'infoxicator-render-'));
  const mp3 = join(dirname(out), `.${randomUUID()}.mp3`);
  try {
    const rawWaves = chapters.map((_, index) => `raw-${index}.wav`);
    if (options.voiced) {
      for (const [index, wave] of rawWaves.entries()) {
        options.signal?.throwIfAborted();
        await copyFile(options.voiced[index], join(temporary, wave));
      }
    } else {
      const synthesis = rawWaves.map((wave, index) =>
        synthesize(chapters[index], join(temporary, wave), options, index),
      );
      try {
        await Promise.all(synthesis);
      } catch (error) {
        await Promise.allSettled(synthesis);
        throw error;
      }
    }

    if (options.targetSeconds) {
      const lengths = await Promise.all(rawWaves.map((wave) => wavSamples(join(temporary, wave), sampleRate, 1)));
      const speechSeconds = lengths.reduce((total, count) => total + count, 0) / sampleRate;
      const overhead = useBroadcastMix ? 16 + chapters.length : pauseMs * (chapters.length - 1) / 1000;
      const targetSpeech = Math.max(options.targetSeconds - overhead, 1);
      const tempo = speechSeconds / targetSpeech;
      if (tempo < 0.85 || tempo > 1.15) {
        // Correct moderate timing differences while preserving pitch and chapter boundaries.
        const rate = Math.min(1.35, Math.max(0.75, tempo));
        for (const wave of rawWaves) {
          const raw = join(temporary, wave);
          const timed = join(temporary, 'timed.wav');
          await run('ffmpeg', ['-nostdin', '-v', 'error', '-i', raw, '-af', `atempo=${rate}`, timed], { signal: options.signal });
          await rename(timed, raw);
        }
      }
    }

    const masterRate = useBroadcastMix ? musicSampleRate : sampleRate;
    const masterChannels = useBroadcastMix ? 2 : 1;
    const playlist = [];
    const timeline = [];
    let cursor = 0;

    const pushGap = async (name, durationSec) => {
      if (durationSec <= 0) return;
      const samples = await makeSilence(join(temporary, name), durationSec, masterRate, masterChannels);
      playlist.push(name);
      cursor += samples;
    };

    const recordSegment = (chapter, segStart, segEnd) => {
      if (chapter.title !== null) {
        timeline.push({ title: chapter.title, start: segStart, end: segEnd });
      } else if (timeline.length) {
        timeline[timeline.length - 1].end = segEnd;
      } else {
        timeline.push({ title: 'Intro', start: segStart, end: segEnd });
      }
    };

    if (!useBroadcastMix) {
      const lengths = await Promise.all(rawWaves.map((wave) => wavSamples(join(temporary, wave), sampleRate, 1)));
      const pauseSamples = pauseMs * (sampleRate / 1000);
      let hasSilence = false;
      for (const [index, wave] of rawWaves.entries()) {
        const segStart = cursor;
        const segEnd = segStart + lengths[index];
        playlist.push(wave);
        recordSegment(chapters[index], segStart, segEnd);
        cursor = segEnd;
        if (pauseMs && index < rawWaves.length - 1) {
          playlist.push('silence.wav');
          hasSilence = true;
          cursor += pauseSamples;
        }
      }
      if (hasSilence) {
        await makeSilence(join(temporary, 'silence.wav'), pauseMs / 1000, sampleRate, 1);
      }
    } else {
      const hasIntro = await fileExists(music.intro);
      const hasSting = await fileExists(music.sting);
      const hasOutro = await fileExists(music.outro);
      let stingPrepared = false;
      let stingSamples = 0;

      for (const [index, rawWave] of rawWaves.entries()) {
        options.signal?.throwIfAborted();
        const chapter = chapters[index];
        const prev = index > 0 ? chapters[index - 1] : null;
        const role = chapter.role ?? 'chapter';
        const rawPath = join(temporary, rawWave);
        const mixedName = `mix-${index}.wav`;
        const mixedPath = join(temporary, mixedName);

        // Insert transition between previous segment and current segment
        if (prev) {
          const prevRole = prev.role ?? 'chapter';
          const explicitTransition = prev.transition;
          if (prevRole === 'cold-open' && role === 'hook') {
            await pushGap(`gap-pre-${index}.wav`, 0.25);
          } else if (prevRole === 'hook') {
            await pushGap(`gap-pre-${index}.wav`, 0.35);
          } else if (role === 'outro') {
            await pushGap(`gap-pre-${index}.wav`, 0.45);
          } else if (explicitTransition === 'none') {
            // no gap
          } else if (explicitTransition === 'pause' || !hasSting) {
            await pushGap(`gap-pre-${index}.wav`, pauseMs / 1000);
          } else {
            // Default between spoken chapters in broadcast mode: punchy bumper sting
            await pushGap(`gap-pre-sting-${index}.wav`, 0.30);
            if (!stingPrepared) {
              stingSamples = await prepareSting(music.sting, join(temporary, 'sting.wav'));
              stingPrepared = true;
            }
            playlist.push('sting.wav');
            cursor += stingSamples;
            await pushGap(`gap-post-sting-${index}.wav`, 0.30);
          }
        }

        const segStart = cursor;
        let samples;
        if (role === 'hook' && hasIntro) {
          samples = await mixOverBed({
            voicePath: rawPath,
            musicPath: music.intro,
            outputPath: mixedPath,
            leadSec: music.introLeadSec ?? 6.5,
            tailSec: music.introTailSec ?? 3.5,
            endAligned: false,
            fadeOutSec: 0.75,
          });
        } else if (role === 'outro' && hasOutro) {
          samples = await mixOverBed({
            voicePath: rawPath,
            musicPath: music.outro,
            outputPath: mixedPath,
            leadSec: music.outroLeadSec ?? 4.5,
            tailSec: music.outroTailSec ?? 6.5,
            endAligned: true,
            fadeOutSec: 0,
          });
        } else {
          samples = await toStereoMaster(rawPath, mixedPath);
        }

        playlist.push(mixedName);
        const segEnd = segStart + samples;
        recordSegment(chapter, segStart, segEnd);
        cursor = segEnd;
      }
    }

    const concat = join(temporary, 'concat.txt');
    const metadata = join(temporary, 'chapters.ffmetadata');
    const stitched = join(temporary, 'episode.wav');
    await Promise.all([
      writeFile(concat, playlist.map((wave) => `file ${wave}\n`).join('')),
      writeFile(metadata, ffmetadata(title, timeline, masterRate)),
      mkdir(dirname(out), { recursive: true }),
    ]);

    await run('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'concat', '-i', concat, '-c:a', 'copy', stitched], { signal: options.signal });

    const { stderr } = await run('ffmpeg', ['-nostdin', '-hide_banner', '-nostats', '-i', stitched,
      '-af', `${loudnorm}:print_format=json`, '-f', 'null', '-'], { signal: options.signal });
    const measurement = JSON.parse(stderr.slice(stderr.lastIndexOf('{'), stderr.lastIndexOf('}') + 1));
    const fields = { I: 'input_i', TP: 'input_tp', LRA: 'input_lra', thresh: 'input_thresh' };
    if (!Object.values(fields).every((field) => Number.isFinite(Number(measurement[field]))) ||
        !Number.isFinite(Number(measurement.target_offset))) {
      throw new Error('The synthesized audio is too quiet to normalize.');
    }
    const measured = Object.entries(fields).map(([name, key]) => `measured_${name}=${Number(measurement[key])}`);
    const normalize = [loudnorm, ...measured, `offset=${Number(measurement.target_offset)}`, 'linear=true'].join(':');
    const bitrate = useBroadcastMix ? '160k' : '128k';
    await run('ffmpeg', ['-nostdin', '-v', 'error', '-i', stitched, '-f', 'ffmetadata', '-i', metadata,
      '-map', '0:a:0', '-map_metadata', '1', '-map_chapters', '1', '-af', normalize,
      '-ar', String(masterRate), '-ac', String(masterChannels), '-c:a', 'libmp3lame', '-b:a', bitrate,
      '-id3v2_version', '3', mp3], { signal: options.signal });

    const { duration, size } = await inspectMp3(mp3);
    const chapterDoc = {
      version: '1.2.0',
      chapters: timeline.map(({ title: chapterTitle, start }) => ({ title: chapterTitle, startTime: start / masterRate })),
    };
    await atomicWrite(chaptersOut, json(chapterDoc));
    await rename(mp3, out);
    return { audio: out, chaptersFile: chaptersOut, duration, size, chapters: chapterDoc.chapters, broadcastMix: useBroadcastMix };
  } finally {
    await Promise.all([rm(temporary, { recursive: true, force: true }), rm(mp3, { force: true })]);
  }
}
