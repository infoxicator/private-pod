import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { root } from '../cli/config.mjs';
import { run } from '../cli/system.mjs';

const cli = join(root, 'bin', 'pod.mjs');

test('broadcast mix renders stereo 160k MP3 with intro bed, bumper sting, outro chord, and 3 chapters', { timeout: 120_000 }, async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'infoxicator-broadcast-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));

  const segDir = join(scratch, 'segments');
  const outMp3 = join(scratch, 'daily.mp3');
  await run('mkdir', ['-p', segDir]);

  await writeFile(join(segDir, '01-cold-open.txt'),
    '# chapter: Intro\n# role: cold-open\n\nSophie [warm]: Morning Ruben. I am Sophie and this is the Infoxicator Daily Show.\n');
  await writeFile(join(segDir, '02-hook.txt'),
    '# chapter: none\n# role: hook\n\nSophie [amused]: Claire has your Seaford radar and Mark has the tech desk right after this.\n');
  await writeFile(join(segDir, '03-your-day.txt'),
    '# chapter: Your Day & Radar\n# role: chapter\n\nSophie: Claire, how is Seaford looking?\nClaire [warm]: Crisp winter sun and clean wind.\n');
  await writeFile(join(segDir, '04-headlines.txt'),
    '# chapter: Hits & Headlines\n# role: chapter\n\nSophie: Mark, what moved on X overnight?\nMark [upbeat]: Agent evals just dropped fast.\n');
  await writeFile(join(segDir, '05-outro.txt'),
    '# chapter: none\n# role: outro\n\nSophie [warm]: I am Sophie, powered by Dot, with Claire powered by Muse and Mark powered by Grok. We will see you tomorrow.\n');

  const stdout = (await run(process.execPath, [
    cli, 'render', '--segments', segDir, '--out', outMp3,
    '--title', 'Broadcast Mix Test', '--music', '--mock-tts', '--json',
  ], { cwd: scratch })).stdout;

  const result = JSON.parse(stdout);
  assert.equal(result.broadcastMix, true);
  assert.deepEqual(result.chapters.map((c) => c.title), ['Intro', 'Your Day & Radar', 'Hits & Headlines']);
  assert.equal(result.chapters[0].startTime, 0);
  // Cold open + 6.5s intro lead + hook + 3.5s tail => Headlines starts well after 10s
  assert.ok(result.chapters[1].startTime > 10);
  // Headlines + 5.6s sting => Main Story starts well after Headlines
  assert.ok(result.chapters[2].startTime > result.chapters[1].startTime + 6);

  const probe = JSON.parse((await run('ffprobe', [
    '-v', 'error', '-show_chapters', '-show_streams', '-print_format', 'json', outMp3,
  ])).stdout);
  assert.equal(probe.streams[0].codec_name, 'mp3');
  assert.equal(probe.streams[0].channels, 2);
  assert.equal(probe.streams[0].sample_rate, '44100');
  assert.equal(probe.streams[0].bit_rate, '160000');
  assert.deepEqual(probe.chapters.map((c) => c.tags.title), ['Intro', 'Your Day & Radar', 'Hits & Headlines']);

  const { stderr } = await run('ffmpeg', [
    '-hide_banner', '-nostats', '-i', outMp3,
    '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json', '-f', 'null', '-',
  ]);
  const measured = JSON.parse(stderr.slice(stderr.lastIndexOf('{'), stderr.lastIndexOf('}') + 1));
  assert.ok(Math.abs(Number(measured.input_i) + 16) < 1.2);
  assert.ok(Number(measured.input_tp) <= -0.8);

  // Confirm all three music assets are audible (guards against silent trims).
  for (const asset of ['intro.mp3', 'sting.mp3', 'outro.mp3']) {
    const vol = (await run('ffmpeg', [
      '-hide_banner', '-i', join(root, 'assets', 'music', asset), '-af', 'volumedetect', '-f', 'null', '-',
    ])).stderr;
    const mean = Number(/mean_volume:\s*([-\d.]+)\s*dB/.exec(vol)?.[1]);
    assert.ok(Number.isFinite(mean) && mean > -30, `${asset} should not be silent (got ${mean} dB)`);
  }
});
