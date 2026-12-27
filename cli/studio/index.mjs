import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { mkdir, stat } from 'node:fs/promises';
import { baseUrl, feedToken, geminiKey, kodyToken, stateDir } from '../config.mjs';
import { fetchKodyInbox } from '../kody.mjs';
import { run } from '../system.mjs';
import { openStore, now, withStudioLock } from './store.mjs';
import { makeGemini } from './gemini.mjs';
import { makeEpisodes, clean, planOf } from './episodes.mjs';
import { attachmentStore, flatEpisodes, makeAgent, preferenceOptions, requestError, styleDirections } from './agent.mjs';
import { dailyWorkflow, manageSchedule, scheduleFields, scheduleWindow } from './schedule.mjs';
import { listenStudio } from './server.mjs';

const rates = {
  'gemini-4-neon': [3, 15, 0.15],
  'gemini-2.5-flash-preview-tts': [0.5, 10, 0.5],
  'gemini-2.5-pro-preview-tts': [1, 20, 1],
};
const daysText = 'Routines run while Studio is open. If a run was missed, Studio catches up once next time it opens. A macOS schedule can also run them in the background.';

export async function makeStudio({ dir, config, mock, apiKey, inboxToken }) {
  const store = await openStore(dir);
  const attachments = attachmentStore(dir);
  const studioModel = config.studio?.model || 'gemini-4-neon';
  const listener = clean(config.studio?.listener || config.author || 'there').split(/\s+/)[0];
  const workflow = await dailyWorkflow();
  const inboxAvailable = mock || Boolean(inboxToken && config.kody?.packageId);
  const canGenerate = Boolean(apiKey || mock);
  const routineClaims = new Set();

  async function onUsage(model, raw, searches = 0, audio = false) {
    if (!raw && !searches) return;
    await store.change((s) => {
      const introductoryTts = model === 'gemini-3.8-flash-tts' && Date.now() < Date.UTC(2027, 0, 1);
      const key = model + (audio ? ':audio' : ':text') + (introductoryTts ? ':intro' : '');
      const row = s.usage[key] ??= { model, audio, introductoryTts, input: 0, cached: 0, output: 0, searches: 0 };
      row.input += raw?.promptTokenCount ?? 0;
      row.cached += raw?.cachedContentTokenCount ?? 0;
      row.output += (raw?.candidatesTokenCount ?? 0) + (raw?.thoughtsTokenCount ?? 0);
      row.searches += searches;
    });
  }

  const gemini = makeGemini({ key: apiKey, model: studioModel, onUsage });
  const episodes = makeEpisodes({
    store, dir, mock, gemini, onUsage, config: { ...config, apiKey }, readAttachments: attachments.read,
    getInbox: async () => !mock && inboxAvailable ? fetchKodyInbox({ packageId: config.kody.packageId, token: inboxToken }) : null,
  });
  const agent = makeAgent({ store, mock, gemini, episodes, attachments, inboxAvailable, canGenerate });

  if (mock && !store.data.mockFixture) {
    const slug = 'preview-daily-show';
    const folder = episodes.pathFor(slug);
    const audio = join(folder, 'episode.mp3');
    await mkdir(folder, { recursive: true, mode: 0o700 });
    if (!(await stat(audio).catch(() => null))) {
      await run('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi',
        '-i', 'sine=frequency=325:duration=12', '-af', 'afade=d=0.5,afade=t=out:st=11:d=1',
        '-c:a', 'libmp3lame', audio]);
    }
    await store.change((s) => {
      s.mockFixture = true;
      s.published.push({
        title: 'The daily show · sample briefing', slug, date: now(), duration: 12, published: true,
        summary: 'A sample from the mock private feed to try playback and follow-ups.',
        notes: 'Sample notes for the mock daily show.',
        chapters: [{ title: 'Morning briefing', startTime: 0 }, { title: 'One more thing', startTime: 6 }],
      });
    });
  }

  function snapshot() {
    const state = store.data;
    const chats = Object.fromEntries(Object.entries(state.chats).map(([id, chat]) => [id, {
      ...chat, messages: chat.messages.map(({ context, ...item }) => item), draft: chat.pending ? agent.drafts.get(id)?.text : '',
    }]));
    const jobs = Object.fromEntries(Object.entries(state.jobs).map(([id, job]) => [id, {
      slug: job.slug, title: job.plan.title, plan: job.plan, stage: job.stage, status: job.status,
      voiced: job.voiced, total: job.total, error: job.error, publishError: job.publishError, daily: job.context.daily,
      routineTime: job.context.time,
    }]));
    const usage = Object.values(state.usage).map((row) => {
      const publishedPrice = row.model === 'gemini-3.8-flash-tts'
        ? (row.introductoryTts ? [0.5, 9, 0.5] : [1, 18, 1]) : rates[row.model];
      const price = config.studio?.prices?.[row.model] ?? publishedPrice;
      const usd = Array.isArray(price) && price.length === 3 && price.every((item) => Number.isFinite(item) && item >= 0)
        ? ((row.input - row.cached) * price[0] + row.output * price[1] + row.cached * price[2]) / 1_000_000 : null;
      return { ...row, usd };
    });
    const routines = Object.values(state.routines).map((routine) => ({
      ...routine, next: routine.paused ? null : scheduleWindow(routine).next?.timestamp,
    }));
    return {
      settings: state.settings, stars: state.stars, chats, jobs, creations: flatEpisodes(state).map((item) => ({
        ...item, published: state.published.some((entry) => entry.slug === item.slug), local: Boolean(state.episodes[item.slug]),
      })), series: Object.values(state.series), routines, usage, workflow, listener,
      model: studioModel, mock, canGenerate, inboxAvailable, preferenceOptions, daysText,
    };
  }

  async function runRoutine(id, slot) {
    if (routineClaims.has(id)) return;
    routineClaims.add(id);
    try {
      const routine = store.data.routines[id];
      if (!routine || !Object.hasOwn(store.data.routines, id)) throw requestError('This routine could not be found.');
      if (routine.last?.status === 'running' && store.data.jobs[routine.last.slug]?.status === 'running') {
        if (slot) return;
        throw requestError('This routine is already making an episode.');
      }
      if (slot && (routine.paused || slot.key <= (routine.lastSlot ?? '') || slot.timestamp < Date.parse(routine.since))) return;
      try {
        agent.assertGenerate();
        const next = routine.seriesId ? agent.nextSeries(store.data, routine.seriesId) : {
          plan: planOf({ title: routine.title, angle: routine.topic, minutes: routine.minutes, hosts: ['Sophie', 'Claire'],
            segments: ['The opening', 'The main story', 'What to take away'] }),
          context: { daily: routine.daily, kody: routine.kody },
        };
        return await episodes.create(next.plan, {
          ...next.context, routineId: id, routineSlot: slot?.key, autoPublish: routine.autoPublish, directions: styleDirections(store.data),
        }, routine.chatId ?? 'main');
      } catch (error) {
        await store.change((s) => {
          const record = s.routines[id];
          if (record) {
            record.last = { at: now(), status: 'failed', error: error.message };
            if (slot) record.lastSlot = slot.key;
          }
        });
        if (!slot) throw error;
      }
    } finally { routineClaims.delete(id); }
  }

  async function runDue() {
    for (const routine of Object.values(store.data.routines)) {
      if (!routine.paused) await runRoutine(routine.id, scheduleWindow(routine).previous);
    }
  }

  const owns = (group, id) => typeof id === 'string' && Object.hasOwn(store.data[group], id);
  const visibleEpisode = (id) => flatEpisodes(store.data).find(({ slug }) => slug === id);
  const existingChat = (id) => {
    if (!owns('chats', id)) throw requestError('This chat could not be found.', 404);
    return id;
  };

  async function action(body) {
    const { type, id, chatId = 'main' } = body;
    if (type === 'settings') {
      await store.change((s) => {
        const data = s.settings;
        if (typeof body.name === 'string' && clean(body.name, 32)) data.name = clean(body.name, 32);
        if (['light', 'dark', 'system'].includes(body.appearance)) data.appearance = body.appearance;
        if ([1, 1.25, 1.5, 2].includes(body.speed)) data.speed = body.speed;
        for (const field of ['collapsed', 'feedbackHidden']) if (typeof body[field] === 'boolean') data[field] = body[field];
      });
      return;
    }
    if (type === 'feedback') {
      const text = clean(body.text, 1800);
      const inferred = [
        [/short|brief|concise/i, 'brief'], [/conversational|informal|casual/i, 'conversational'],
        [/cite|source|evidence/i, 'sources'], [/practical|takeaway/i, 'practical'],
        [/calm|slow|measured/i, 'calm'], [/banter|less jok/i, 'noBanter'],
      ].filter(([test]) => test.test(text)).map(([, tag]) => tag);
      const tags = [...new Set([...(Array.isArray(body.tags) ? body.tags : []), ...inferred])]
        .filter((tag) => preferenceOptions.some(([option]) => option === tag));
      if (!text && !tags.length) throw requestError('Add feedback or choose a standing preference.');
      await store.change((s) => { s.settings.preferences.push({ id: randomUUID(), text, tags }); });
      return;
    }
    if (type === 'feedback-delete') {
      await store.change((s) => { s.settings.preferences = s.settings.preferences.filter((item) => item.id !== id); });
      return;
    }
    if (type === 'copy-feed') {
      if (!mock && process.platform !== 'darwin') throw requestError('Clipboard copy requires macOS on this device. Use pod feed-url from your terminal.');
      if (mock && process.platform !== 'darwin') throw requestError('The mock feed link is http://127.0.0.1/mock-feed.xml.');
      const link = mock ? 'http://127.0.0.1/mock-feed.xml' : `${baseUrl(config, false)}/${await feedToken(config, false)}/feed.xml`;
      await run('pbcopy', [], { input: link });
      return;
    }
    if (type === 'chat-new') return { id: await agent.startChat(body.title, body.flow) };
    if (type === 'chat-rename' || type === 'chat-delete') {
      existingChat(id);
      if (id === 'main') throw requestError('Main chat is always available.');
      if (type === 'chat-delete') agent.stop(id);
      await store.change((s) => {
        if (type === 'chat-delete') delete s.chats[id];
        else s.chats[id].title = clean(body.title, 100) || 'Untitled chat';
      });
      return;
    }
    if (type === 'start-flow') return agent.startFlow(existingChat(chatId), body.flow);
    if (type === 'chat-send') return agent.send(existingChat(chatId), body);
    if (type === 'chat-stop') return agent.stop(existingChat(chatId));
    if (type === 'chat-retry') return agent.retry(existingChat(chatId));
    if (type === 'flow') return agent.runFlow(existingChat(chatId), body.flow, body, AbortSignal.timeout(150_000));
    if (type === 'shows') {
      if (!clean(body.query)) throw requestError('Enter a podcast name.');
      return { shows: await agent.searchShows(body.query) };
    }
    if (type === 'ideas') return { ideas: await agent.ideas() };
    if (type === 'create') return { slug: await agent.createFromPlan(existingChat(chatId), id) };
    if (type === 'outline') return { slug: await agent.approveOutline(existingChat(chatId), id, body) };
    if (type === 'series-next') {
      const next = agent.nextSeries(store.data, id);
      return agent.propose(existingChat(chatId), next.plan, next.context);
    }
    if (type === 'retry-job') {
      agent.assertGenerate();
      if (!owns('jobs', id)) throw requestError('This job could not be found.');
      await episodes.retry(id);
      return;
    }
    if (type === 'cancel-job') return episodes.cancel(id);
    if (type === 'refresh-feed') return episodes.refresh();
    if (['star', 'publish', 'unpublish', 'episode-delete'].includes(type)) {
      if (!visibleEpisode(id)) throw requestError('This episode could not be found.', 404);
      if (type === 'star') {
        await store.change((s) => { if (s.stars[id]) delete s.stars[id]; else s.stars[id] = true; });
      } else if (type === 'episode-delete') await episodes.remove(id);
      else await episodes.setFeed(id, type === 'publish');
      return;
    }
    if (type === 'routine-save') {
      const old = owns('routines', id) ? store.data.routines[id] : null;
      const schedule = scheduleFields(body);
      const title = clean(body.title, 120), topic = clean(body.topic, 1500);
      const seriesId = owns('series', body.seriesId) ? body.seriesId : undefined;
      if (!title || (!seriesId && !topic)) throw requestError('Enter a name and topic for the routine.');
      const key = old?.id ?? randomUUID();
      const changed = !old || JSON.stringify(schedule.days) !== JSON.stringify(old.days) || schedule.time !== old.time || schedule.zone !== old.zone;
      await store.change((s) => {
        s.routines[key] = {
          id: key, ...schedule, title, topic, seriesId, minutes: planOf(body).minutes, paused: old?.paused ?? false,
          autoPublish: body.autoPublish === true, daily: body.daily === true, kody: body.kody === true && inboxAvailable,
          since: changed ? now() : old.since, last: old?.last, lastSlot: changed ? undefined : old?.lastSlot,
          chatId: owns('chats', body.chatId) ? body.chatId : 'main',
        };
      });
      return { id: key };
    }
    if (['routine-run', 'routine-pause', 'routine-delete'].includes(type)) {
      if (!owns('routines', id)) throw requestError('This routine could not be found.');
      if (type === 'routine-run') return { slug: await runRoutine(id) };
      await store.change((s) => {
        if (type === 'routine-delete') delete s.routines[id];
        else {
          s.routines[id].paused = !s.routines[id].paused;
          if (!s.routines[id].paused) s.routines[id].since = now();
        }
      });
      return;
    }
    throw requestError('Unknown Studio action.');
  }

  const refresh = async () => { if (!mock) await episodes.refresh(); };
  return { store, snapshot, action, episodes, agent, runDue, refresh };
}

export async function runStudio(config, flags) {
  const variants = ['run-due', 'install-schedule', 'uninstall-schedule'].filter((name) => flags[name]);
  if (variants.length > 1) throw new Error('Choose one Studio schedule command at a time.');
  if (flags['install-schedule'] || flags['uninstall-schedule']) {
    if (flags.mock) throw new Error('The LaunchAgent is for live Studio. Use --run-due --mock to test a local schedule.');
    return manageSchedule(Boolean(flags['install-schedule']));
  }
  const port = Number(flags.port ?? 4321);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('Use a port between 1 and 65535.');
  const mock = Boolean(flags.mock);
  const dir = join(stateDir, 'studio', ...(mock ? ['mock'] : []));
  return withStudioLock(dir, async () => {
    let missingKey = false;
    const [apiKey, inboxToken] = mock ? [] : await Promise.all([
      geminiKey(config).catch(() => { missingKey = true; return undefined; }),
      config.kody?.packageId ? kodyToken(config).catch(() => undefined) : undefined,
    ]);
    const studio = await makeStudio({ dir, config, mock, apiKey, inboxToken });
    if (flags['run-due']) {
      await studio.runDue();
      await studio.episodes.wait();
      return;
    }
    const http = await listenStudio({
      port, events: studio.store.events, snapshot: studio.snapshot, action: studio.action, episodes: studio.episodes,
    });
    console.log(`Pod Studio${mock ? ' (mock)' : ''} is available at ${http.origin}`);
    if (missingKey) console.log('The Keychain could not be read. Unlock it or set GEMINI_API_KEY, then restart Studio.');
    if (!mock) studio.refresh().catch(() => {});
    let scheduler = studio.runDue();
    scheduler.catch((error) => console.error('Studio schedule:', error.message));
    const timer = setInterval(() => {
      scheduler = scheduler.catch(() => {}).then(studio.runDue);
      scheduler.catch((error) => console.error('Studio schedule:', error.message));
    }, 20_000);
    if (!flags['no-open']) {
      const open = { darwin: ['open', http.origin], win32: ['rundll32', 'url.dll,FileProtocolHandler', http.origin] }[process.platform] ??
        ['xdg-open', http.origin];
      void run(open[0], open.slice(1)).catch(() => console.log('Open the URL above in your browser.'));
    }
    await new Promise((resolve) => {
      const finish = () => {
        process.off('SIGINT', finish);
        process.off('SIGTERM', finish);
        resolve();
      };
      process.on('SIGINT', finish);
      process.on('SIGTERM', finish);
    });
    clearInterval(timer);
    await Promise.allSettled([http.close(), scheduler, studio.agent.shutdown()]);
    await studio.episodes.shutdown();
  }, { skip: Boolean(flags['run-due']) });
}
