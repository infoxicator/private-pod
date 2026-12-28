import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { mkdir, stat } from 'node:fs/promises';
import { baseUrl, feedToken, geminiKey, kodyToken, stateDir } from '../config.mjs';
import { fetchKodyInbox } from '../kody.mjs';
import { run } from '../system.mjs';
import { openStore, now, withStudioLock } from './store.mjs';
import { makeGemini } from './gemini.mjs';
import { makeEpisodes, clean, planOf, webSearchWasOff } from './episodes.mjs';
import { attachmentStore, flatEpisodes, makeAgent, preferenceOptions, requestError, styleDirections } from './agent.mjs';
import { dailyWorkflow, dayNames, manageSchedule, scheduleFields, scheduleWindow } from './schedule.mjs';
import { listenStudio } from './server.mjs';
import { introductoryTts, planCost, searchLimit, tokenPrice, usageCost } from './costs.mjs';

const daysText = 'Routines run while Studio is open. If a run was missed, Studio catches up once next time it opens. A macOS schedule can also run them in the background.';

export async function makeStudio({ dir, config, mock, apiKey, inboxToken, feedAccess = () => feedToken(config, false), storageFactory, geminiFetcher, ttsFetcher, publicShow, sourceFetcher }) {
  const store = await openStore(dir);
  const attachments = attachmentStore(dir);
  const studioModel = config.studio?.model;
  const listener = clean(config.studio?.listener || config.author || 'there').split(/\s+/)[0];
  const workflow = await dailyWorkflow();
  const inboxAvailable = mock || Boolean(inboxToken && config.kody?.packageId);
  const canGenerate = mock || Boolean(apiKey && studioModel);
  const setupHelp = studioModel
    ? 'Set GEMINI_API_KEY or add gemini-api-key to your macOS Keychain, then restart Studio.'
    : 'Studio has no writing model by default, because each episode is billed to your Gemini key. Set studio.model in pod.config.json to choose one, then restart Studio.';
  const routineClaims = new Set();
  const zone = config.studio?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'Europe/London';
  const searchBudget = searchLimit(config);
  const service = { feed: mock, publishing: mock, checkedFeed: mock };
  const connectionDetails = () => [
    { name: 'Gemini', connected: canGenerate, help: setupHelp },
    { name: 'Feed library', connected: service.feed, pending: !service.checkedFeed, help: 'Run npx wrangler login, then refresh the feed.' },
    { name: 'Feed publishing', connected: service.publishing, pending: !service.checkedFeed,
      help: 'Copy the existing token from the main machine. Set PODCAST_TOKEN to that value and restart Studio. The configured feed URL and Cloudflare access are also required.' },
    { name: 'Kody', connected: inboxAvailable, help: 'Set KODY_API_TOKEN, check kody.packageId, then restart Studio.' },
  ];
  const publishHelp = 'To change the feed, copy the existing feed token from the main machine, set PODCAST_TOKEN to that value, and restart Studio.';


  function addUsage(rows, model, raw, searches, audio) {
    const intro = introductoryTts(model);
    const key = model + (audio ? ':audio' : ':text') + (intro ? ':intro' : '');
    const row = rows[key] ??= { model, audio, introductoryTts: intro, input: 0, cached: 0, output: 0, searches: 0 };
    row.input += raw?.promptTokenCount ?? 0;
    row.cached += raw?.cachedContentTokenCount ?? 0;
    row.output += (raw?.candidatesTokenCount ?? 0) + (raw?.thoughtsTokenCount ?? 0);
    row.searches += searches ?? 0;
  }

  async function onUsage(model, raw, searches = 0, audio = false, slug) {
    if (!raw && !searches) return;
    await store.change((s) => {
      // A model call is either billed here or globally by the Gemini client. Never both.
      if (!slug || audio) addUsage(s.usage, model, raw, searches, audio);
      if (slug && s.jobs[slug]) addUsage(s.jobs[slug].usage ??= {}, model, raw, searches, audio);
    });
  }

  const gemini = makeGemini({ key: apiKey, model: studioModel, onUsage, fetcher: geminiFetcher });
  const episodes = makeEpisodes({
    store, dir, mock, gemini, onUsage, config: { ...config, apiKey }, readAttachments: attachments.read,
    listener, searchBudget, storageFactory, feedAccess, ttsFetcher, sourceFetcher,
    getInbox: async () => !mock && inboxAvailable ? fetchKodyInbox({ packageId: config.kody.packageId, token: inboxToken }) : null,
  });
  const agent = makeAgent({ store, mock, gemini, episodes, attachments, inboxAvailable, canGenerate, setupHelp, confirmation, zone, searchBudget, publicShow });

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
      ...chat, messages: chat.messages.map(({ context, ...item }) => {
        if (item.kind === 'plan') return { ...item, plan: planOf(item.plan), estimate: planCost(config, item.plan.minutes, mock, searchBudget,
          Boolean(context?.fileIds?.length || context?.kody || context?.travel || context?.show || context?.previous)) };
        if (item.kind === 'confirmation') {
          const { payload, ...publicPreview } = item.preview;
          return { ...item, preview: publicPreview };
        }
        return item;
      }), draft: chat.pending ? agent.drafts.get(id)?.text : '',
    }]));
    const jobs = Object.fromEntries(Object.entries(state.jobs).map(([id, job]) => [id, {
      slug: job.slug, title: job.plan.title, plan: job.plan, stage: job.stage, status: job.status,
      voiced: job.voiced, total: job.total, error: job.error, detail: job.detail,
      stageStartedAt: job.stageStartedAt ?? job.created,
      cost: usageCost(config, Object.values(job.usage ?? {})), publishError: job.publishError, daily: job.context.daily,
      routineTime: job.context.time,
    }]));
    const usage = Object.values(state.usage).map((row) => ({ ...row, usd: tokenPrice(config, row) }));
    const routines = Object.values(state.routines).map((routine) => ({
      ...routine, next: routine.paused ? null : scheduleWindow(routine).next?.timestamp,
    }));
    return {
      settings: state.settings, stars: state.stars, chats, jobs, creations: flatEpisodes(state).map((item) => ({
        ...item, cost: state.jobs[item.slug]?.usage || (mock && state.jobs[item.slug]) ? usageCost(config, Object.values(state.jobs[item.slug].usage ?? {})) : null,
        ...(webSearchWasOff(state.jobs[item.slug]?.research) && { webSearch: 'off' }),
        published: state.published.some((entry) => entry.slug === item.slug), local: Boolean(state.episodes[item.slug]),
      })), series: Object.values(state.series), routines, usage, workflow, listener,
      model: studioModel, mock, canGenerate, setupHelp, inboxAvailable, preferenceOptions, daysText,
      connections: connectionDetails(), publishing: service.publishing, publishHelp, zone,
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

  function routineDraft(body, old) {
    const merged = { ...old, ...Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined)) };
    const schedule = scheduleFields({ ...merged, zone: merged.zone ?? zone });
    const title = clean(merged.title, 120), topic = clean(merged.topic, 1500);
    const seriesId = owns('series', merged.seriesId) ? merged.seriesId : undefined;
    if (!title || (!seriesId && !topic)) throw requestError('Enter a name and topic for the routine.');
    return { ...schedule, title, topic, seriesId, minutes: planOf(merged).minutes,
      autoPublish: merged.autoPublish === true, daily: merged.daily === true, kody: merged.kody === true && inboxAvailable };
  }

  const renderRoutine = (draft) => [
    ['Routine', draft.title], ['Days', draft.days.map((day) => dayNames[day]).join(', ')],
    ['Time', draft.time], ['Time zone', draft.zone], ['Topic', draft.topic || 'Next episode in the selected series'],
    ['Length', draft.minutes + ' minutes'], ['Add to my feed automatically', draft.autoPublish ? 'On' : 'Off'],
  ];
  function routineAcknowledgement(draft, revised) {
    const ordered = [1, 2, 3, 4, 5, 6, 0];
    const indices = ordered.flatMap((day, index) => draft.days.includes(day) ? [index] : []);
    const days = indices.map((index) => dayNames[ordered[index]]);
    const time = draft.time.replace(/^0/, '');
    const when = days.length === 7 ? 'every day' : days.length >= 3 && indices.at(-1) - indices[0] === days.length - 1
      ? days[0] + ' to ' + days.at(-1)
      : new Intl.ListFormat('en-GB', { type: 'conjunction' }).format(days);
    return revised ? `Here’s the routine, now ${time} ${when}.` : `Here’s the routine for “${draft.title}” at ${time} ${when}.`;
  }

  function confirmation(name, args, chatId) {
    if (name === 'propose_routine') {
      const old = args.id && owns('routines', args.id) ? store.data.routines[args.id] : null;
      if (args.id && !old) throw requestError('Find the routine before changing it.');
      const item = routineDraft(args, old);
      return { label: old ? 'Save routine changes' : 'Create routine', details: renderRoutine(item), autoPublish: item.autoPublish,
        acknowledgement: routineAcknowledgement(item, Boolean(old || args.replaceId)),
        blocked: item.autoPublish && !service.publishing
          ? 'Turn off “Add to my feed automatically” to save this routine now. ' + publishHelp : '',
        payload: { type: 'routine-save', ...item, id: old?.id, chatId } };
    }
    if (name === 'routine_action') {
      if (!owns('routines', args.id)) throw requestError('Find the routine before changing it.');
      const labels = { pause: 'Pause routine', resume: 'Resume routine', delete: 'Delete routine', run: 'Run routine now' };
      if (!Object.hasOwn(labels, args.action)) throw requestError('Choose a supported routine action.');
      const routine = store.data.routines[args.id];
      const actions = { pause: 'pause', resume: 'resume', delete: 'delete', run: 'run' };
      return { label: labels[args.action], details: renderRoutine(routine),
        acknowledgement: `Here’s the request to ${actions[args.action]} “${routine.title}”${args.action === 'run' ? ' now' : ''}.`,
        payload: { type: args.action === 'pause' || args.action === 'resume' ? 'routine-pause' : 'routine-' + args.action,
          id: routine.id, paused: args.action === 'pause' } };
    }
    if (name === 'episode_action') {
      const episode = visibleEpisode(args.id);
      if (!episode) throw requestError('Find the episode before making changes.');
      const labels = { publish: 'Add to feed', unpublish: 'Remove from feed', delete: 'Delete episode' };
      if (!Object.hasOwn(labels, args.action)) throw requestError('Choose a supported episode action.');
      const published = store.data.published.some(({ slug }) => slug === episode.slug);
      if (args.action === 'publish' && !owns('episodes', episode.slug)) throw requestError('Choose a completed Studio episode.');
      if (args.action === 'delete' && !owns('episodes', episode.slug)) throw requestError('Use Remove from feed for a published-only episode.');
      return { label: labels[args.action], details: [['Episode', episode.title], ['Feed', published ? 'Published' : 'Not published'],
        ...(args.action === 'delete' && published ? [['Also removes', 'The published copy on your feed']] : [])],
        blocked: (!service.publishing && (args.action !== 'delete' || published)) ? publishHelp : '',
        payload: { type: args.action === 'delete' ? 'episode-delete' : args.action, id: episode.slug } };
    }
    if (name === 'rename_assistant') {
      const value = clean(args.name, 32);
      if (!value) throw requestError('Enter a name for your assistant.');
      return { label: 'Rename assistant', details: [['New name', value]], payload: { type: 'settings', name: value } };
    }
    const value = clean(args.text, 1800);
    if (!value) throw requestError('Enter a standing preference.');
    return { label: 'Save preference', details: [['Preference', value]], payload: { type: 'feedback', text: value } };
  }

  async function confirmTool(chatId, id, autoPublish) {
    const actionBody = await store.change((state) => {
      const card = state.chats[existingChat(chatId)]?.messages.find((item) => item.kind === 'confirmation' && item.id === id);
      if (card?.replaced) throw requestError('This confirmation was replaced. Use the newer card.');
      if (!card || card.confirmed || card.confirming || card.dismissed) throw requestError('This confirmation is no longer available.');
      const payload = { ...card.preview.payload };
      if (payload.type === 'routine-save' && typeof autoPublish === 'boolean') payload.autoPublish = autoPublish;
      if (card.preview.blocked && !(payload.type === 'routine-save' && !payload.autoPublish)) throw requestError(card.preview.blocked);
      card.confirming = true;
      return payload;
    });
    try {
      const result = await action(actionBody);
      await store.change((state) => {
        const card = state.chats[chatId]?.messages.find((item) => item.id === id);
        if (card) {
          card.confirmed = true;
          card.confirming = false;
          if (actionBody.type === 'routine-save') {
            card.preview.autoPublish = actionBody.autoPublish;
            card.preview.blocked = '';
          }
        }
      });
      return result;
    } catch (error) {
      await store.change((state) => {
        const card = state.chats[chatId]?.messages.find((item) => item.id === id);
        if (card) card.confirming = false;
      });
      throw error;
    }
  }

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
      let link = 'http://127.0.0.1/mock-feed.xml';
      if (!mock) {
        try { link = `${baseUrl(config, false)}/${await feedAccess()}/feed.xml`; }
        catch { throw requestError(publishHelp); }
      }
      await run('pbcopy', [], { input: link });
      return;
    }
    if (type === 'tool-confirm') return confirmTool(chatId, id, body.autoPublish);
    if (type === 'tool-dismiss') {
      existingChat(chatId);
      await store.change((state) => {
        const card = state.chats[chatId].messages.find((item) => item.kind === 'confirmation' && item.id === id);
        if (card && !card.confirmed && !card.confirming && !card.replaced) card.dismissed = true;
      });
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
    if (type === 'refresh-feed') return refresh();
    if (['star', 'publish', 'unpublish', 'episode-delete'].includes(type)) {
      if (!visibleEpisode(id)) throw requestError('This episode could not be found.', 404);
      const affectsFeed = type === 'publish' || type === 'unpublish' || (type === 'episode-delete' && store.data.published.some(({ slug }) => slug === id));
      if (affectsFeed && !service.publishing) throw requestError(publishHelp);
      if (type === 'star') {
        await store.change((s) => { if (s.stars[id]) delete s.stars[id]; else s.stars[id] = true; });
      } else if (type === 'episode-delete') await episodes.remove(id);
      else await episodes.setFeed(id, type === 'publish');
      return;
    }
    if (type === 'routine-save') {
      const old = owns('routines', id) ? store.data.routines[id] : null;
      const draft = routineDraft(body, old);
      if (draft.autoPublish && !service.publishing) throw requestError(publishHelp);
      const key = old?.id ?? randomUUID();
      const changed = !old || JSON.stringify(draft.days) !== JSON.stringify(old.days) || draft.time !== old.time || draft.zone !== old.zone;
      await store.change((s) => {
        s.routines[key] = {
          id: key, ...draft, paused: old?.paused ?? false, since: changed ? now() : old.since,
          last: old?.last, lastSlot: changed ? undefined : old?.lastSlot,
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
          s.routines[id].paused = typeof body.paused === 'boolean' ? body.paused : !s.routines[id].paused;
          if (!s.routines[id].paused) s.routines[id].since = now();
        }
      });
      return;
    }
    throw requestError('Unknown Studio action.');
  }

  async function refresh() {
    if (mock) return;
    const [list, token] = await Promise.allSettled([
      episodes.refresh(),
      Promise.resolve().then(async () => { baseUrl(config, false); return feedAccess(); }),
    ]);
    service.checkedFeed = true;
    service.feed = list.status === 'fulfilled';
    service.publishing = service.feed && token.status === 'fulfilled' && Boolean(token.value);
    store.events.emit('changed');
    if (list.status === 'rejected') throw list.reason;
  }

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
