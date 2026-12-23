#!/usr/bin/env node
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { baseUrl, cloudflareToken, feedToken, geminiKey, initToken, kodyToken, locked, origin, readConfig, root, stateDir, writeConfig } from '../cli/config.mjs';
import { fetchKodyInbox, recordKodyEpisode, todayLondonDate } from '../cli/kody.mjs';
import { generateDailyScreenplay, normalizeDraft, renderDailyScreenplay } from '../cli/daily.mjs';
import { library, prepareEpisode, requireSlug } from '../cli/episodes.mjs';
import { durationLabel } from '../cli/feed.mjs';
import { createStorage, persistence, provisionBucket, wrangler } from '../cli/r2.mjs';
import { renderEpisode } from '../cli/render.mjs';
import { loadSegments, parseCast } from '../cli/segments.mjs';
import { json, run } from '../cli/system.mjs';

const commands = {
  init: {
    usage: 'pod init [--base-url <origin>] [--rotate] [--deploy]',
    flags: { 'base-url': 'string', rotate: 'boolean', deploy: 'boolean' },
  },
  render: {
    usage: 'pod render --segments <dir-or-files...> --out <episode.mp3> [--chapters-out <file>]\n' +
      '           [--title <title>] [--cast <Sam=Charon,Marco=Puck>] [--style <direction>]\n' +
      '           [--model <model>] [--pause-ms <800>] [--music | --no-music] [--mock-tts | --tts-backend <gemini|gemini-api>] [--dry-run] [--json]',
    flags: {
      segments: 'string[]', out: 'string', 'chapters-out': 'string', title: 'string', cast: 'string', style: 'string',
      model: 'string', 'pause-ms': 'string', music: 'boolean', 'no-music': 'boolean',
      'mock-tts': 'boolean', 'tts-backend': 'string', 'dry-run': 'boolean', json: 'boolean',
    },
  },
  publish: {
    usage: 'pod publish --title <title> --audio <episode.mp3> [--notes <markdown-or-file>]\n' +
      '            [--chapters <file>] [--summary <text>] [--slug <slug>] [--date <ISO-date>] [--local] [--json]',
    flags: {
      title: 'string', audio: 'string', notes: 'string', chapters: 'string', summary: 'string',
      slug: 'string', date: 'string', local: 'boolean', json: 'boolean',
    },
  },
  list: {
    usage: 'pod list [--local] [--cached] [--json]',
    flags: { local: 'boolean', cached: 'boolean', json: 'boolean' },
  },
  delete: {
    usage: 'pod delete <slug> [--local] [--json]',
    flags: { local: 'boolean', json: 'boolean' }, positionals: 1,
  },
  'set-cover': {
    usage: 'pod set-cover <image-path> [--local] [--json]',
    flags: { local: 'boolean', json: 'boolean' }, positionals: 1,
  },
  'feed-url': {
    usage: 'pod feed-url [--copy] [--print] [--local]',
    flags: { copy: 'boolean', print: 'boolean', local: 'boolean' },
  },
  inbox: {
    usage: 'pod inbox [--date <YYYY-MM-DD>] [--json]',
    flags: { date: 'string', json: 'boolean' },
  },
  daily: {
    usage: 'pod daily [--date <YYYY-MM-DD>] [--cast <bots|uk|us|Name=Voice,...>] [--editor-model <model>]\n' +
      '          [--force] [--dry-run] [--no-publish] [--no-music] [--mock-tts] [--local] [--json]',
    flags: {
      date: 'string', cast: 'string', 'editor-model': 'string', force: 'boolean',
      'dry-run': 'boolean', 'no-publish': 'boolean', 'no-music': 'boolean',
      'mock-tts': 'boolean', local: 'boolean', json: 'boolean',
    },
  },
  dev: {
    usage: 'pod dev',
    flags: {},
  },
};

function parse(command, args) {
  const spec = commands[command];
  const options = Object.fromEntries(Object.entries({ ...spec.flags, help: 'boolean' }).map(([name, type]) =>
    [name, type === 'string[]' ? { type: 'string', multiple: true } : { type }],
  ));
  const normalized = [];
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    normalized.push(argument);
    if (command !== 'render' || argument !== '--segments' || !args[index + 1] || args[index + 1].startsWith('--')) continue;
    normalized.push(args[++index]);
    while (args[index + 1] && !args[index + 1].startsWith('--')) normalized.push('--segments', args[++index]);
  }
  const parsed = parseArgs({ args: normalized, options, allowPositionals: Boolean(spec.positionals) });
  if (!parsed.values.help && parsed.positionals.length !== (spec.positionals ?? 0)) {
    throw new Error(spec.usage);
  }
  return parsed;
}

function printResult(flags, data, message) {
  process.stdout.write(flags.json ? json(data) : message + '\n');
}

async function initialize(flags) {
  await locked('remote', async () => {
    const config = await readConfig();
    if (flags['base-url']) config.baseUrl = origin(flags['base-url']);
    const token = await initToken(config, flags.rotate);
    if (!flags.deploy) {
      await writeConfig(config);
      console.log('Feed token is in macOS Keychain.');
      console.log('After authenticating Wrangler, run pod init --deploy to create the R2 bucket, deploy the Worker and run wrangler secret put PODCAST_TOKEN using Keychain.');
      return;
    }
    const cfToken = await cloudflareToken(config);
    await provisionBucket(config.bucket, cfToken);
    const deployment = await wrangler(['deploy'], { logLevel: 'log', cfToken });
    if (config.baseUrl.includes('YOUR-SUBDOMAIN')) {
      const match = /https:\/\/[a-z\d-]+\.[a-z\d-]+\.workers\.dev\b/i.exec(deployment.stdout);
      if (!match) throw new Error('Worker deployed. Re-run pod init --deploy --base-url <worker-origin>.');
      config.baseUrl = origin(match[0]);
    }
    try {
      await wrangler(['secret', 'put', 'PODCAST_TOKEN'], { input: token + '\n', cfToken });
    } catch {
      throw new Error('Wrangler could not install PODCAST_TOKEN. Check Cloudflare authentication and Worker permissions, then re-run pod init --deploy.');
    }
    await writeConfig(config);
    const storage = createStorage(config.bucket, false, cfToken);
    const db = library(storage, cachePath(config, false));
    const prefix = `${baseUrl(config, false)}/${token}`;
    // First deployment installs the bundled artwork. A later deployment preserves custom artwork.
    if ((await storage.get('cover.jpg')) === null) {
      await db.setCover(config, prefix, join(root, 'assets', 'cover.jpg'));
    } else {
      await db.refresh(config, prefix);
    }
    console.log(`Deployed Infoxicator Private Pod to ${config.baseUrl}. Use pod feed-url --copy to subscribe.`);
  });
}

function cachePath(config, local) {
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(config.bucket)) throw new Error('Invalid R2 bucket name in pod.config.json.');
  const namespace = local ? 'local-' + createHash('sha256').update(persistence).digest('hex').slice(0, 16) : 'remote';
  return join(stateDir, namespace, config.bucket, 'episodes.json');
}

async function render(config, flags) {
  if (!flags.segments?.length || !flags.out) throw new Error('pod render requires --segments and --out.');
  if (!/\.mp3$/i.test(flags.out)) throw new Error('--out must name an .mp3 file.');
  const pauseMs = Number(flags['pause-ms'] ?? 800);
  if (!Number.isSafeInteger(pauseMs) || pauseMs < 0 || pauseMs > 60000) {
    throw new Error('--pause-ms must be an integer from 0 to 60000.');
  }
  const backend = flags['mock-tts'] ? 'mock' : flags['tts-backend'] ?? 'gemini';
  if ((flags['mock-tts'] && flags['tts-backend']) || !['gemini', 'gemini-api', 'mock'].includes(backend)) {
    throw new Error('Select one TTS backend: gemini, gemini-api, or --mock-tts.');
  }
  const model = flags.model ?? process.env.POD_TTS_MODEL ?? config.ttsModel;
  if (!/^[a-zA-Z0-9._-]+$/.test(model)) throw new Error('Invalid Gemini model ID.');
  if (flags.music && flags['no-music']) throw new Error('Pass either --music or --no-music, not both.');
  const musicConfig = !flags['no-music'] && config.music
    ? {
      intro: config.music.intro ? join(root, config.music.intro) : undefined,
      sting: config.music.sting ? join(root, config.music.sting) : undefined,
      outro: config.music.outro ? join(root, config.music.outro) : undefined,
      introLeadSec: config.music.introLeadSec,
      introTailSec: config.music.introTailSec,
      outroLeadSec: config.music.outroLeadSec,
      outroTailSec: config.music.outroTailSec,
    }
    : undefined;
  const castSpec = flags.cast ? (config.casts?.[flags.cast] ?? flags.cast) : config.cast;
  const chapters = await loadSegments(flags.segments, {
    cast: parseCast(castSpec),
    voiceBook: config.botVoices,
    style: flags.style ?? config.style,
  });
  const title = flags.title ?? config.title;
  const chaptersOut = flags['chapters-out'] ?? flags.out.replace(/\.mp3$/i, '.chapters.json');
  if (flags['dry-run']) {
    const plan = {
      title, backend, model, pauseMs, music: Boolean(musicConfig), audio: flags.out, chaptersFile: chaptersOut,
      chapters: chapters.map(({ path, title, role, transition, cast, style }) => ({ path, title, role, transition, cast, style })),
    };
    printResult(flags, plan, `Would render ${chapters.length} chapters with ${backend} to ${flags.out}.\n` +
      plan.chapters.map((chapter) => `  ${chapter.title ?? `[${chapter.role}]`} (${Object.keys(chapter.cast).join(', ')})`).join('\n'));
    return;
  }
  const apiKey = backend === 'mock' ? undefined : await geminiKey(config);
  if (backend === 'gemini' && !apiKey) throw new Error('Set GEMINI_API_KEY or store it in Keychain as gemini-api-key.');
  const rendered = await renderEpisode(chapters, {
    title, backend, model, apiKey, pauseMs, music: musicConfig, forceMusic: Boolean(flags.music),
    pronunciations: config.pronunciations, out: flags.out, chaptersOut,
  });
  printResult(flags, rendered,
    `Rendered ${rendered.audio} (${durationLabel(rendered.duration)}, ${rendered.size} bytes)\nChapters: ${rendered.chaptersFile}`);
}

async function dev(config) {
  const token = await feedToken(config, true);
  const url = new URL(baseUrl(config, true));
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.protocol !== 'http:') {
    throw new Error('pod dev requires a loopback HTTP origin in localBaseUrl or POD_LOCAL_BASE_URL.');
  }
  const env = {
    PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR,
    PODCAST_TOKEN: token, CLOUDFLARE_INCLUDE_PROCESS_ENV: 'true',
    WRANGLER_SEND_METRICS: 'false', WRANGLER_LOG: 'error', WRANGLER_LOG_SANITIZE: 'true',
  };
  console.log(`Starting local Worker at ${url.origin}`);
  await wrangler(['dev', '--ip', url.hostname.replace(/^\[|\]$/g, ''), '--port', url.port || '80',
    '--persist-to', persistence, '--show-interactive-dev-session=false'], { inherit: true, env });
}

async function main(args) {
  const [command, ...rest] = args;
  if (!command || ['help', '--help', '-h'].includes(command)) {
    console.log('Infoxicator Private Pod\n\n' + Object.values(commands).map(({ usage }) => usage).join('\n\n'));
    return;
  }
  if (!Object.hasOwn(commands, command)) throw new Error('Unknown command. Run pod --help.');
  const { values: flags, positionals } = parse(command, rest);
  if (flags.help) {
    console.log(commands[command].usage);
    return;
  }
  if (command === 'init') return initialize(flags);

  const config = await readConfig();
  if (command === 'render') return render(config, flags);
  if (command === 'dev') return dev(config);
  if (command === 'inbox') {
    const token = await kodyToken(config);
    if (!token) throw new Error('Set KODY_API_TOKEN or store it in Keychain as kody-api-token.');
    const packageId = config.kody?.packageId;
    if (!packageId) throw new Error('Set kody.packageId in pod.config.json.');
    const date = flags.date ?? todayLondonDate();
    const bundle = await fetchKodyInbox({ packageId, token, date });
    const summary = bundle.briefings.length || bundle.draft
      ? `Kody inbox for ${bundle.date} (${bundle.briefings.length} bot drops${bundle.draft ? `, custom draft by ${bundle.draft.authorBot}` : ''}):\n` +
        bundle.briefings.map((b) =>
          `  ${b.bot} [${b.status}] — ${b.headlines?.length ?? 0} headlines${b.deepDive ? `, deep dive: "${b.deepDive.topic}"` : ''}`,
        ).join('\n')
      : `No bot briefings in Kody inbox for ${bundle.date} yet.`;
    printResult(flags, bundle, summary);
    return;
  }
  if (command === 'daily') {
    const kToken = await kodyToken(config);
    if (!kToken) throw new Error('Set KODY_API_TOKEN or store it in Keychain as kody-api-token.');
    const packageId = config.kody?.packageId;
    if (!packageId) throw new Error('Set kody.packageId in pod.config.json.');
    const date = flags.date ?? todayLondonDate();
    const bundle = await fetchKodyInbox({ packageId, token: kToken, date });

    const existing = bundle.recentEpisodes.find((ep) => ep.date === date);
    const draftIsNewer = Boolean(existing && bundle.draft && Date.parse(bundle.draft.updatedAt) > Date.parse(existing.publishedAt));
    if (existing && !flags.force && !draftIsNewer) {
      printResult(flags, { skipped: true, reason: 'already_published', date, slug: existing.slug },
        `Already published ${date} (${existing.slug}). Pass --force to re-publish.`);
      return;
    }
    if (!bundle.draft && !bundle.contributingBots.length) {
      printResult(flags, { skipped: true, reason: 'no_briefings', date },
        `No ready bot briefings or drafts in Kody for ${date}.`);
      return;
    }

    const castKey = flags.cast ?? bundle.draft?.cast;
    const castSpec = castKey ? (config.casts?.[castKey] ?? castKey) : config.cast;
    const hostTeam = castKey === 'us' || /Claire|Mark/i.test(castSpec) ? 'us' : 'bots';
    const editorModel = flags['editor-model'] ?? process.env.POD_EDITOR_MODEL ?? 'gemini-4-neon';
    const gKey = await geminiKey(config);

    let screenplay;
    if (bundle.draft) {
      screenplay = normalizeDraft(bundle.draft, bundle);
    } else {
      if (!gKey) throw new Error('Set GEMINI_API_KEY or store it in Keychain as gemini-api-key.');
      screenplay = await generateDailyScreenplay({
        bundle,
        cast: parseCast(castSpec),
        botVoices: hostTeam === 'us' ? undefined : config.botVoices,
        model: editorModel,
        apiKey: gKey,
      });
      screenplay.source = `editor:${editorModel}`;
    }

    if (flags['dry-run']) {
      const words = screenplay.segments.reduce((n, s) => n + s.script.trim().split(/\s+/).length, 0);
      printResult(flags, {
        dryRun: true, date, hostTeam, source: screenplay.source, title: screenplay.title,
        summary: screenplay.summary, spokenWords: words,
        chapters: screenplay.segments.map((s) => ({ role: s.role, chapter: s.chapter })),
        linksCount: screenplay.links?.length ?? 0,
        notesMd: screenplay.notesMd,
      }, `Dry run OK for ${date}: "${screenplay.title}" (${words} words, ${screenplay.links?.length ?? 0} links, source=${screenplay.source}).`);
      return;
    }

    if (!flags['mock-tts'] && !gKey) throw new Error('Set GEMINI_API_KEY or store it in Keychain as gemini-api-key.');
    const musicConfig = !flags['no-music'] && config.music
      ? {
        intro: config.music.intro ? join(root, config.music.intro) : undefined,
        sting: config.music.sting ? join(root, config.music.sting) : undefined,
        outro: config.music.outro ? join(root, config.music.outro) : undefined,
        introLeadSec: config.music.introLeadSec,
        introTailSec: config.music.introTailSec,
        outroLeadSec: config.music.outroLeadSec,
        outroTailSec: config.music.outroTailSec,
      }
      : undefined;

    const { workDir, cleanup, notesPath, rendered } = await renderDailyScreenplay({
      screenplay, config, castSpec, apiKey: gKey, musicConfig, mockTts: Boolean(flags['mock-tts']),
    });
    const slug = `${date}-daily`;
    try {
      if (flags['no-publish']) {
        printResult(flags, { date, slug, title: screenplay.title, source: screenplay.source, ...rendered },
          `Rendered "${screenplay.title}" (${durationLabel(rendered.duration)}) — skipped publishing.`);
        return;
      }
      const local = Boolean(flags.local);
      const cfToken = local ? undefined : await cloudflareToken(config);
      const db = library(createStorage(config.bucket, local, cfToken), cachePath(config, local));
      await locked(local ? 'local' : 'remote', async () => {
        const prefix = `${baseUrl(config, local)}/${await feedToken(config, local)}`;
        const episode = await db.publish(config, prefix, await prepareEpisode({
          title: screenplay.title,
          audio: rendered.audio,
          chapters: rendered.chaptersFile,
          notes: notesPath,
          summary: screenplay.summary,
          slug,
        }), { replaceMedia: Boolean(flags.force || draftIsNewer) });
        if (!local) {
          await recordKodyEpisode({
            packageId,
            token: kToken,
            date,
            slug,
            title: screenplay.title,
            mainStory: screenplay.mainStory,
            headlinesCovered: screenplay.headlinesCovered,
            botsCredited: screenplay.botsCredited,
            hostTeam,
            durationSec: rendered.duration,
          });
        }
        const { mediaHash, notes, ...result } = episode;
        printResult(flags, { ...result, hostTeam, source: screenplay.source },
          `Published "${episode.title}" (${slug}, ${durationLabel(rendered.duration)}, source=${screenplay.source}).`);
      });
    } finally {
      if (cleanup) {
        const { rm } = await import('node:fs/promises');
        await rm(workDir, { recursive: true, force: true });
      }
    }
    return;
  }
  const local = Boolean(flags.local);
  if (command === 'feed-url') {
    const url = `${baseUrl(config, local)}/${await feedToken(config, local)}/feed.xml`;
    if (flags.copy) {
      await run('pbcopy', [], { input: url });
      if (!flags.print) {
        console.log('Private feed URL copied to clipboard.');
        return;
      }
    }
    console.log(url);
    return;
  }
  const cfToken = local ? undefined : await cloudflareToken(config);
  const db = library(createStorage(config.bucket, local, cfToken), cachePath(config, local));
  if (command === 'list') {
    const { episodes } = flags.cached ? await db.load(true) : await locked(local ? 'local' : 'remote', () => db.load());
    episodes.sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
    const lines = episodes.map((episode) =>
      `${episode.date.slice(0, 10)}  ${episode.slug}  ${durationLabel(episode.duration)}  ${episode.size} B  ${episode.chapters.length} ch  ${episode.title}`,
    );
    printResult(flags, episodes, lines.join('\n') || 'No episodes published.');
    return;
  }

  await locked(local ? 'local' : 'remote', async () => {
    const prefix = `${baseUrl(config, local)}/${await feedToken(config, local)}`;
    if (command === 'publish') {
      const episode = await db.publish(config, prefix, await prepareEpisode(flags));
      const { mediaHash, notes, ...result } = episode;
      printResult(flags, result, `Published "${episode.title}" (${episode.slug}).`);
    } else if (command === 'delete') {
      const slug = requireSlug(positionals[0]);
      const deleted = await db.delete(config, prefix, slug);
      printResult(flags, { slug, deleted }, deleted ? `Deleted ${slug}.` : `No episode with slug ${slug}.`);
    } else {
      await db.setCover(config, prefix, positionals[0]);
      printResult(flags, { cover: 'cover.jpg' }, 'Updated cover.jpg and refreshed the feed.');
    }
  });
}

main(process.argv.slice(2)).catch((error) => {
  let message = error.message
    .replace(/[a-f0-9]{64}/gi, '[redacted]')
    .replace(/\bcfat_[A-Za-z0-9_-]+/g, '[redacted]')
    .replace(/\bkody_at_[A-Za-z0-9_-]+/g, '[redacted]');
  for (const secret of [process.env.GEMINI_API_KEY, process.env.PODCAST_TOKEN, process.env.CLOUDFLARE_API_TOKEN, process.env.KODY_API_TOKEN]) {
    if (secret) message = message.replaceAll(secret, '[redacted]');
  }
  console.error(`pod: ${message}`);
  process.exitCode = 1;
});
