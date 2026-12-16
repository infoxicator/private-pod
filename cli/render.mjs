import { mkdir, mkdtemp, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { atomicWrite, json, run } from './system.mjs';
import { sampleRate, synthesize } from './tts.mjs';

const loudnorm = 'loudnorm=I=-16:TP=-1.5:LRA=11';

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

async function wavSamples(path) {
  const { streams } = await probe(path, ['-select_streams', 'a:0', '-show_streams']);
  const stream = streams[0];
  if (stream?.sample_rate !== String(sampleRate) || stream.channels !== 1 ||
      stream.codec_name !== 'pcm_s16le' || stream.time_base !== `1/${sampleRate}` ||
      !Number.isSafeInteger(stream.duration_ts) || stream.duration_ts <= 0) {
    throw new Error('TTS must produce 24 kHz mono 16-bit PCM WAV.');
  }
  return stream.duration_ts;
}

function ffmetadata(title, chapters) {
  const escape = (value) => value.replace(/\r?\n/g, ' ').replace(/[\\=;#]/g, '\\$&');
  const milliseconds = (samples) => Math.round(samples * 1000 / sampleRate);
  return [
    ';FFMETADATA1', `title=${escape(title)}`,
    ...chapters.flatMap((chapter) => [
      '[CHAPTER]', 'TIMEBASE=1/1000', `START=${milliseconds(chapter.start)}`,
      `END=${milliseconds(chapter.end)}`, `title=${escape(chapter.title)}`,
    ]),
  ].join('\n') + '\n';
}

export async function renderEpisode(chapters, options) {
  const { title, pauseMs } = options;
  const out = resolve(options.out);
  const chaptersOut = resolve(options.chaptersOut);
  if (out === chaptersOut || chapters.some(({ path }) => path === out || path === chaptersOut)) {
    throw new Error('Audio, chapter JSON, and script paths must be distinct.');
  }
  const temporary = await mkdtemp(join(tmpdir(), 'infoxicator-render-'));
  const mp3 = join(dirname(out), `.${randomUUID()}.mp3`);
  try {
    const waves = chapters.map((_, index) => `chapter-${index}.wav`);
    const synthesis = waves.map((wave, index) =>
      synthesize(chapters[index], join(temporary, wave), options, index),
    );
    try {
      await Promise.all(synthesis);
    } catch (error) {
      await Promise.allSettled(synthesis);
      throw error;
    }
    const lengths = await Promise.all(waves.map((wave) => wavSamples(join(temporary, wave))));
    const playlist = [];
    const timeline = [];
    const pauseSamples = pauseMs * (sampleRate / 1000);
    let start = 0;
    for (const [index, wave] of waves.entries()) {
      playlist.push(wave);
      const end = start + lengths[index];
      timeline.push({ title: chapters[index].title, start, end });
      if (pauseMs && index < waves.length - 1) playlist.push('silence.wav');
      start = end + pauseSamples;
    }
    const concat = join(temporary, 'concat.txt');
    const metadata = join(temporary, 'chapters.ffmetadata');
    const stitched = join(temporary, 'episode.wav');
    const prepare = [
      writeFile(concat, playlist.map((wave) => `file ${wave}\n`).join('')),
      writeFile(metadata, ffmetadata(title, timeline)),
      mkdir(dirname(out), { recursive: true }),
    ];
    if (playlist.includes('silence.wav')) {
      prepare.push(run('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
        `anullsrc=r=${sampleRate}:cl=mono`, '-af', `atrim=end_sample=${pauseSamples}`,
        '-c:a', 'pcm_s16le', join(temporary, 'silence.wav')]));
    }
    const prepared = await Promise.allSettled(prepare);
    const failed = prepared.find(({ status }) => status === 'rejected');
    if (failed) throw failed.reason;
    await run('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'concat', '-i', concat, '-c:a', 'copy', stitched]);

    const { stderr } = await run('ffmpeg', ['-nostdin', '-hide_banner', '-nostats', '-i', stitched,
      '-af', `${loudnorm}:print_format=json`, '-f', 'null', '-']);
    const measurement = JSON.parse(stderr.slice(stderr.lastIndexOf('{'), stderr.lastIndexOf('}') + 1));
    const fields = { I: 'input_i', TP: 'input_tp', LRA: 'input_lra', thresh: 'input_thresh' };
    if (!Object.values(fields).every((field) => Number.isFinite(Number(measurement[field]))) ||
        !Number.isFinite(Number(measurement.target_offset))) {
      throw new Error('The synthesized audio is too quiet to normalize.');
    }
    const measured = Object.entries(fields).map(([name, key]) => `measured_${name}=${Number(measurement[key])}`);
    const normalize = [loudnorm, ...measured, `offset=${Number(measurement.target_offset)}`, 'linear=true'].join(':');
    await run('ffmpeg', ['-nostdin', '-v', 'error', '-i', stitched, '-f', 'ffmetadata', '-i', metadata,
      '-map', '0:a:0', '-map_metadata', '1', '-map_chapters', '1', '-af', normalize,
      '-ar', String(sampleRate), '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '128k', '-id3v2_version', '3', mp3]);

    const { duration, size } = await inspectMp3(mp3);
    const chapterDoc = {
      version: '1.2.0',
      chapters: timeline.map(({ title, start }) => ({ title, startTime: start / sampleRate })),
    };
    await atomicWrite(chaptersOut, json(chapterDoc));
    await rename(mp3, out);
    return { audio: out, chaptersFile: chaptersOut, duration, size, chapters: chapterDoc.chapters };
  } finally {
    await Promise.all([rm(temporary, { recursive: true, force: true }), rm(mp3, { force: true })]);
  }
}
