import { cover, icon } from './icons.mjs';
import { Lexer } from '/vendor/marked.mjs';
import { childNodes, renderMarkdown, safeHTTP } from './markdown.mjs';
const markdown = (source) => renderMarkdown(source, document, (value, options) => Lexer.lex(value, options));

const glyphs = { '◧': 'panel', '⊕': 'newChat', '✧': 'lightbulb', '◷': 'clock', '▱': 'folder', '≡': 'menu',
  '◦': 'chat', '···': 'more', '+': 'plus', '↑': 'arrow', '×': 'close', '☰': 'menu', '☆': 'star',
  '★': 'star', '▶': 'play', '■': 'stop', '✓': 'check' };
const glyphIcon = (symbol) => icon(glyphs[symbol] ?? symbol, symbol === '★');
const $ = (selector) => document.querySelector(selector);
function element(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
    else if (key === 'class') el.className = value;
    else if (key === 'value') el.value = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...childNodes(...children));
  return el;
}
const E = element;
const text = (value, className) => E('p', { class: className }, value);
function button(label, onClick, { cls = 'button', title, disabled = false, ...attrs } = {}) {
  return E('button', { class: cls, type: 'button', onclick: onClick, title, disabled, ...attrs }, label);
}
function iconButton(label, glyph, onClick, cls = 'icon-button') {
  return button(glyphIcon(glyph), onClick, { cls, title: label, 'aria-label': label });
}
const linkButton = (label, onClick) => button(label, onClick, { cls: 'link' });
const art = (name, cls = '') => E('img', { class: cls, src: `/assets/${name}.webp`, alt: '', draggable: 'false' });
const row = (...children) => E('div', { class: 'actions' }, ...children);
const box = (...children) => E('article', { class: 'panel' }, ...children);
const title = (value) => E('h1', {}, value);
const heading = (value) => E('h2', {}, value);
const smallTitle = (value) => E('h3', {}, value);
const fact = (value) => text(value, 'muted');
const field = (label, control, hint) => E('label', { class: 'field' }, E('span', {}, label), control, hint && E('small', {}, hint));
const input = (name, value = '', attrs = {}) => E('input', { name, value, ...attrs });
const textarea = (name, value = '', attrs = {}) => E('textarea', { name, rows: 3, ...attrs }, value);
const option = (value, label, selected) => E('option', { value, selected }, label);
const select = (name, choices, value, attrs = {}) => E('select', { name, ...attrs },
  choices.map(([v, label]) => option(v, label, String(v) === String(value))));
const checkbox = (name, label, checked = false) => E('label', { class: 'check' }, input(name, 'yes', { type: 'checkbox', checked }), label);
const external = (label, href) => safeHTTP(href)
  ? E('a', { href: safeHTTP(href), target: '_blank', rel: 'noreferrer noopener' }, label)
  : E('span', {}, label);

const view = $('#view'), sidebar = $('#sidebar'), composerFiles = new Map(), chatDrafts = new Map();
const modal = $('#dialog'), player = $('#audio'), dock = $('#dock');
let state, renderedRoute = '', sidebarSignature = '', pageSignature = '', chatUI, route = 'main', drawer = false, lastEpisode, suggestedIdeas = [];
let ideaFilter = 'All', creationFilter = 'All', creationSearch = '';
let toastTimer, stateRequest, stateMore = false, source, stopPolling;
const tags = { brief: 'Keep it brief', conversational: 'Conversational', sources: 'Explain sources', practical: 'Practical takeaways', calm: 'Calm delivery', noBanter: 'Less banter' };
const flowNames = {
  daily: 'Create my daily podcast', deep: 'Go deep on a topic', travel: 'Build me a travel guide',
  favourite: 'Build from a recent favourite', show: 'Make a show-inspired podcast',
};
const starterCards = [
  ['daily', 'mic', 'Create a daily catch-up', 'Daily news, local weather, latest scores, whatever’s useful to you'],
  ['deep', 'search', 'Go deep on a topic', 'Episode by episode, from the basics to the deep end'],
  ['travel', 'travel', 'Build me a travel guide', 'For a trip you’re planning, from your bookings and notes'],
  ['other', '', 'Something else entirely', 'Tell me what you’ve got in mind'],
];
const ideas = [
  ['Learn', 'How maps changed the world', 'An episode on the surprising history of maps and the choices behind them'],
  ['Learn', 'A beginner’s guide to bird calls', 'Make an episode on recognising common birds by their calls through spoken descriptions'],
  ['Learn', 'How the internet finds you', 'Make an accessible episode on how internet routing works using real-world examples'],
  ['Learn', 'The science of better sleep', 'Make an episode about the science of sleep and what current evidence says about common sleep habits'],
  ['Discover', 'The story behind my street', 'Ask for a street or neighbourhood, then research the story of its name and landmarks'],
  ['Discover', 'A short weekend in a new city', 'Help me plan a listening guide to a weekend city break'],
  ['Discover', 'A museum before the visit', 'Ask me for a museum and make a short guide to what is worth looking out for'],
  ['Discover', 'An unexpected inventor', 'Make an episode on a little-known inventor and the everyday problem they tackled'],
  ['Catch up', 'My week in five minutes', 'Help me turn my weekly notes into a five-minute episode with practical takeaways'],
  ['Catch up', 'Preview the weekend’s sport', 'Ask which sports and teams I follow and make a grounded weekend preview'],
  ['Catch up', 'A kinder tech briefing', 'Make a digest of three meaningful tech developments without hype and explain why they matter'],
  ['Catch up', 'Two sides of the debate', 'Ask for an issue and explain the strongest good-faith arguments on both sides, with sources'],
  ['Make', 'Notes from a book club', 'Make an original discussion from my own book club notes without quoting the book'],
  ['Make', 'A commute-sized lesson', 'Ask what I want to learn and teach one idea clearly in a short episode with examples'],
  ['Make', 'The making of a meal', 'Ask for a dish and make an audio guide to its history and core techniques'],
];
const chatId = () => route === 'main' ? 'main' : route.startsWith('chat/') ? route.slice(5) : null;
const getEpisode = (slug) => state.creations.find((item) => item.slug === slug);
const formatTime = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
const dateFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const dateTime = (date, timeZone) => new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium', timeStyle: 'short', timeZone,
}).format(new Date(date));

function notify(message) {
  const toast = $('#toast');
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 4400);
}

async function request(type, values = {}) {
  let response;
  try {
    response = await fetch('/api/action', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-pod-studio': '1' },
      body: JSON.stringify({ type, ...values }),
    });
  } catch { throw new Error('Studio is offline. Reconnect to the local server and retry.'); }
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || 'Studio could not finish. Please retry.');
  return payload;
}
function act(type, values, done) {
  return request(type, values).then(async (result) => {
    await sync();
    done?.(result);
    return result;
  }).catch((error) => notify(error.message));
}

function form(values, onSubmit, label, ...controls) {
  const error = E('p', { role: 'alert', class: 'form-error', hidden: true });
  const commit = E('button', { type: 'submit', class: 'button primary' }, label);
  const f = E('form', { class: 'form', onsubmit: async (event) => {
    event.preventDefault();
    error.hidden = true;
    const options = [...f.querySelectorAll('button[type="submit"]')];
    const fields = new FormData(f, event.submitter);
    for (const option of options) option.disabled = true;
    try {
      await onSubmit(Object.assign({}, values, Object.fromEntries(fields)), fields);
    } catch (failure) {
      error.textContent = failure.message;
      error.hidden = false;
    } finally { for (const option of options) option.disabled = false; }
  } }, controls, error, row(commit));
  return f;
}

function dialog(label, ...contents) {
  if (modal.open) modal.close();
  const h = heading(label);
  h.id = 'dialog-heading';
  modal.setAttribute('aria-labelledby', h.id);
  modal.replaceChildren(E('header', { class: 'dialog-head' }, h, iconButton('Close dialog', '×', () => modal.close())), ...childNodes(contents));
  modal.showModal();
}
function confirmAction(label, detail, type, values, done) {
  const f = form(values, async (data) => {
    await request(type, data);
    modal.close();
    await sync();
    done?.();
  }, label);
  f.querySelector('.actions').prepend(button('Cancel', () => modal.close()));
  dialog(label, fact(detail), f);
}

function getRoute() {
  const path = location.hash.slice(1);
  if (path === 'ideas' || path === 'creations' || path === 'routines' || /^(chat|episode)\/[a-z0-9_-]+$/.test(path)) return path;
  return 'main';
}
function go(path) {
  const destination = path === 'main' ? '' : '#' + path;
  if (location.hash !== destination) {
    if (destination) history.pushState(null, '', destination);
    else history.pushState(null, '', '/');
  }
  route = path;
  const closeDrawer = drawer;
  drawer = false;
  render();
  if (closeDrawer) $('#workspace').focus();

}
$('.skip').addEventListener('click', (event) => {
  event.preventDefault();
  $('#workspace').focus();
});
window.addEventListener('popstate', () => { route = getRoute(); render(); });
window.addEventListener('hashchange', () => { route = getRoute(); render(); });
$('#drawer-scrim').addEventListener('click', () => { drawer = false; render(); });
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && drawer) { drawer = false; render(); $('#mobile-header button')?.focus(); }
});
matchMedia('(max-width: 700px)').addEventListener('change', () => { drawer = false; sidebarSignature = ''; render(); });

function start(flow, useCurrent = false) {
  if (flow === 'other') { chatUI?.input.focus(); return; }
  const id = chatId();
  if (useCurrent && id) act('start-flow', { chatId: id, flow });
  else act('chat-new', { title: flowNames[flow], flow }, ({ id }) => go('chat/' + id));
}
function newSideChat() {
  act('chat-new', {}, ({ id }) => { go('chat/' + id); chatUI?.input.focus(); });
}
function renameChat(chat) {
  dialog('Rename side chat', form({ id: chat.id }, async (data) => {
    await request('chat-rename', data); modal.close(); await sync();
  }, 'Save name', field('Chat name', input('title', chat.title, { maxlength: 100, required: true }))));
}
function chatMenu(chat) {
  const menu = E('details', { class: 'flyout chat-menu' },
    E('summary', { class: 'icon-button', 'aria-label': 'Actions for ' + chat.title, title: 'Chat actions' }, icon('more')),
    E('div', { class: 'flyout-body' }, button('Rename', () => { menu.open = false; renameChat(chat); }),
      button('Delete', () => {
        menu.open = false;
        confirmAction('Delete side chat', `Delete “${chat.title}” and its conversation? Its episodes will stay in Creations.`,
          'chat-delete', { id: chat.id }, () => { if (chatId() === chat.id) go('main'); });
      })));
  return menu;
}
function renderSidebar() {
  const mobile = matchMedia('(max-width: 700px)').matches;
  const collapsed = state.settings.collapsed && !mobile;
  $('#shell').classList.toggle('collapsed', collapsed);
  $('#shell').classList.toggle('drawer-open', drawer);
  sidebar.inert = mobile && !drawer;
  $('#drawer-scrim').hidden = !drawer;
  $('#workspace').inert = mobile && drawer;
  const sig = JSON.stringify([route, state.settings.name, state.settings.appearance, collapsed, mobile, state.mock, state.listener,
    Object.values(state.chats).map(({ id, title, touched, messages }) => [id, title, touched || messages.some(({ role }) => role === 'user')])]);
  if (sig === sidebarSignature) return;
  sidebarSignature = sig;
  const navButton = (label, asset, onClick, active = false, kind) => button(
    [asset && (asset.length > 2 ? E('span', { class: 'nav-tile ' + (kind ?? '') }, art(asset)) : E('span', { class: 'nav-symbol', 'aria-hidden': 'true' }, glyphIcon(asset))),
      E('span', { class: 'nav-text' }, label)],
    onClick, { cls: 'nav-button' + (active ? ' active' : ''), title: label, 'aria-current': active ? 'page' : undefined },
  );
  const collapse = iconButton(mobile ? 'Close navigation' : collapsed ? 'Expand navigation' : 'Collapse navigation', collapsed ? 'expand' : 'panel', () => {
    if (mobile) { drawer = false; render(); $('#mobile-header button')?.focus(); }
    else act('settings', { collapsed: !state.settings.collapsed });
  });
  const appearance = field('Appearance', select('appearance', [['light', 'Light'], ['dark', 'Dark'], ['system', 'System']], state.settings.appearance, {
    onchange: (event) => act('settings', { appearance: event.target.value }),
  }));
  const footerMenu = E('details', { class: 'flyout account-menu' },
    E('summary', { 'aria-label': 'Account menu', title: 'Account menu' }, E('span', { class: 'avatar' }, state.listener.slice(0, 1).toUpperCase()),
      E('span', { class: 'nav-text' }, state.listener), E('span', { class: 'menu-mark', 'aria-hidden': 'true' }, icon('menu'))),
    E('div', { class: 'flyout-body' },
      button('Settings', () => { footerMenu.open = false; settingsDialog(); }),
      button('Usage', () => { footerMenu.open = false; usageDialog(); }),
      button('Copy private feed link', () => { footerMenu.open = false; act('copy-feed', {}, () => notify(state.mock ? 'Mock feed link copied' : 'Private feed link copied')); }),
      appearance));
  sidebar.replaceChildren(
    E('div', { class: 'brand-bar' }, collapse, E('span', { class: 'brand-name' }, 'Pod Studio'), state.mock && E('span', { class: 'mode-pill' }, 'Mock')),
    E('div', { class: 'mascot' }, art('fox'), E('strong', {}, state.settings.name)),
    E('nav', { class: 'navigation', 'aria-label': 'Chats and tools' },
      navButton('Main chat', 'chat', () => go('main'), route === 'main'),
      button([E('span', { class: 'nav-text' }, 'Start a side chat'), E('span', { class: 'add-chat', 'aria-hidden': 'true' }, icon('newChat'))], newSideChat,
        { cls: 'nav-button side-start', title: 'Start a side chat', 'aria-label': 'Start a side chat' }),
      Object.values(state.chats).filter(({ id, touched, messages }) => id !== 'main' && (touched || messages.some(({ role }) => role === 'user'))).reverse().map((chat) => E('div', { class: 'side-row' },
        navButton(chat.title, '◦', () => go('chat/' + chat.id), chatId() === chat.id), chatMenu(chat))),
      E('p', { class: 'nav-overline' }, 'Do more with ' + state.settings.name),
      navButton(flowNames.daily, 'mic', () => start('daily')),
      navButton(flowNames.favourite, 'records', () => start('favourite')),
      navButton(flowNames.show, 'mic', () => start('show'), false, 'rose'),
      navButton('More ideas', '✧', () => go('ideas'), route === 'ideas'),
      navButton('Routines', '◷', () => go('routines'), route === 'routines'),
      navButton('Creations', '▱', () => go('creations'), route === 'creations' || route.startsWith('episode/'))),
    E('footer', { class: 'sidebar-footer' }, footerMenu));
  $('#mobile-header').replaceChildren(iconButton('Open navigation', '☰', () => { drawer = true; render(); sidebar.querySelector('button')?.focus(); }),
    E('strong', {}, 'Pod Studio'), ...childNodes(state.mock ? E('span', { class: 'mode-pill' }, 'Mock') : null));
}

function feedbackDialog() {
  dialog('Share feedback',
    fact('Save a preference for future episodes. Your written feedback stays on this device.'),
    form({}, async ({ text: value }, fields) => {
      await request('feedback', { text: value, tags: fields.getAll('tags') });
      modal.close(); await sync(); notify('Preference saved');
    }, 'Save preference',
    field('What would you like more or less of?', textarea('text', '', { maxlength: 1800, rows: 4 })),
    E('div', { class: 'checks' }, state.preferenceOptions.map(([key]) => checkbox('tags', tags[key], false)).map((label, index) => {
      label.querySelector('input').value = state.preferenceOptions[index][0];
      return label;
    }))));
}
const connectionCommands = {
  Gemini: 'GEMINI_API_KEY=<your-key> pod studio',
  'Feed library': 'npx wrangler login',
  'Feed publishing': 'PODCAST_TOKEN=<existing-feed-token> pod studio',
  Kody: 'KODY_API_TOKEN=<your-token> pod studio',
};

function settingsDialog() {
  dialog('Settings',
    form({}, async (data) => {
      await request('settings', data); await sync(); settingsDialog(); notify('Settings saved');
    }, 'Save settings',
    field('Assistant name', input('name', state.settings.name, { required: true, maxlength: 32 })),
    field('Appearance', select('appearance', [['light', 'Light'], ['dark', 'Dark'], ['system', 'System']], state.settings.appearance))),
    heading('Connections'),
    E('ul', { class: 'plain-list connections' }, state.connections.map((entry) => E('li', { class: 'usage-line' },
      E('div', { class: 'connection-status' }, E('strong', {}, entry.name),
        E('span', { class: entry.connected ? 'connected' : 'muted' }, entry.pending ? 'Checking…' : entry.connected ? 'Connected' : 'Not connected')),
      !entry.connected && !entry.pending ? E('div', { class: 'connection-help' },
        fact(entry.help), E('code', {}, connectionCommands[entry.name])) : null))),
    linkButton('Check feed connections', async () => {
      try { await request('refresh-feed'); } catch (error) { notify(error.message); }
      await sync(); settingsDialog();
    }),
    heading('Standing preferences'),
    state.settings.preferences.length ? E('ul', { class: 'plain-list' }, state.settings.preferences.map((item) =>
      E('li', { class: 'list-line' }, E('div', {}, item.text && text(item.text), item.tags.length > 0 && fact(item.tags.map((key) => tags[key]).join(' · '))),
        button('Delete', () => act('feedback-delete', { id: item.id }, settingsDialog))))) : fact('No preferences saved yet.'),
    linkButton('Add feedback', feedbackDialog));
}
function usageDialog() {
  const total = state.usage.reduce((sum, item) => sum + (item.usd ?? 0) + item.searches * 0.014, 0);
  dialog('Usage',
    state.mock && fact('Mock mode uses no Gemini tokens, web searches or paid audio.'),
    text('Estimated Gemini charges · US$' + total.toFixed(4), 'usage-total'),
    state.usage.length ? E('ul', { class: 'plain-list' }, state.usage.map((item) => E('li', { class: 'usage-line' },
      E('strong', {}, item.model), fact(`${item.input.toLocaleString()} input · ${item.output.toLocaleString()} ${item.audio ? 'audio' : 'output'} tokens`),
      item.audio && item.model === 'gemini-3.8-flash-tts' ? fact(`About ${formatTime(item.output / 25)} of generated audio`) : null,
      item.searches ? fact(`${item.searches} Google Search queries`) : null,
      fact(item.usd === null ? 'Rate unavailable for this model' : 'US$' + item.usd.toFixed(4))))) : fact('No billable activity recorded.'),
    fact('Estimates use reported tokens and standard rates. Google Search allowance and any charges beyond it are tracked by Google.'),
    external('Gemini pricing', 'https://ai.google.dev/gemini-api/docs/pricing'));
}
function privacyDialog() {
  dialog('What’s shared',
    text('Google receives the conversation, relevant attachments, research requests and scripts for writing and voice generation. Recording instructions can include the preferences you choose. Your written feedback stays on this device.'),
    text('Cloudflare stores the audio, metadata, notes and sources of episodes you add to the private feed. Studio also reads the feed library so you can listen and browse here.'),
    text('Kody receives a request for today’s bot briefings when you select that source. Relevant parts of the result may be sent to Google for the episode.'),
    text('Show search sends your query to Apple. Opening a show or RSS link contacts that public site. Mock mode uses local fixtures for these services.'),
    text('Studio keeps your chats, uploaded files, drafts and audio locally. Service keys and the private feed token stay on the server. Copy feed link writes to your system clipboard.'));
}

function welcome(showChoices, empty) {
  const intro = E('section', { class: 'welcome' },
    empty && title(`Hey, ${state.listener}`),
    empty && text('Let’s make you something to listen to, right now.', 'welcome-lead'),
    empty && text('I can build on episodes in your pod and find what else we need on the web.', 'welcome-copy'),
    showChoices && heading('What should we do first?'),
    showChoices && E('div', { class: 'starter-grid' }, starterCards.map(([flow, image, name, subtitle]) =>
      button([image && art(image, 'starter-icon'), E('span', { class: 'starter-text' }, E('strong', {}, name), E('span', {}, subtitle))],
        () => start(flow, true), { cls: 'starter ' + flow }))));
  return intro;
}

function feedbackBanner() {
  return E('div', { class: 'feedback-banner' }, E('span', {}, 'Help shape your Studio'),
    linkButton('Share feedback', feedbackDialog),
    iconButton('Dismiss feedback banner', '×', () => act('settings', { feedbackHidden: true })));
}
function composer(id) {
  const message = textarea('message', chatDrafts.get(id) ?? '', { rows: 1, maxlength: 20000, placeholder: 'Write a message…', 'aria-label': 'Message' });
  const file = input('files', '', { type: 'file', multiple: true, accept: '.pdf,.txt,.md,.ics,.eml,.csv,.jpg,.jpeg,.png,.webp,.gif,.heic', hidden: true });
  const chips = E('div', { class: 'chips' });
  const status = E('p', { class: 'attach-limits', hidden: true }, 'PDF, text, calendar, email, CSV or image. 4 files, 3 MB each, 8 MB total. Text is read up to 180,000 characters per file.');
  const add = iconButton('Attach files', '+', () => { status.hidden = false; file.click(); });
  add.setAttribute('aria-describedby', 'attachment-limits');
  status.id = 'attachment-limits';
  const send = iconButton('Send message', '↑', sendMessage, 'send');
  const feedbackHome = E('div', {});
  const surface = E('div', { class: 'composer' }, chips, message,
    E('div', { class: 'composer-tools' }, add, file, status, send));
  const outer = E('footer', { class: 'composer-footer' }, feedbackHome, surface,
    E('p', { class: 'disclaimer' }, 'AI can make mistakes. Check important details.', E('br'),
      linkButton('Usage', usageDialog), ' · ', linkButton('What’s shared', privacyDialog)));
  let sending = false;

  function resize() {
    const rows = Math.max(1, Math.min(5, Math.ceil(message.value.length / Math.max(22, Math.floor(message.clientWidth / 8))) +
      (message.value.match(/\n/g)?.length ?? 0)));
    message.rows = rows;
    chatDrafts.set(id, message.value);
  }
  function displayFiles() {
    const files = composerFiles.get(id) ?? [];
    chips.replaceChildren(...files.map((item, index) => E('span', { class: 'chip', title: item.name },
      E('span', {}, item.name), iconButton('Remove ' + item.name, '×', () => {
        composerFiles.set(id, files.filter((_, offset) => offset !== index));
        displayFiles();
      }))));
    reflect();
  }
  function addFiles(list) {
    const files = [...(composerFiles.get(id) ?? [])];
    for (const item of list) {
      if (files.length >= 4) { notify('Attach up to four files.'); break; }
      if (!/\.(pdf|txt|md|ics|eml|csv|jpe?g|png|webp|gif|heic)$/i.test(item.name)) {
        notify('That file type isn’t supported. Open + for attachment limits.'); continue;
      }
      if (!item.size || item.size > 3 * 1024 * 1024 || files.reduce((n, file) => n + file.size, 0) + item.size > 8 * 1024 * 1024) {
        notify('Choose non-empty files. Limit 3 MB each and 8 MB total.'); continue;
      }
      files.push(item);
    }
    composerFiles.set(id, files);
    displayFiles();
  }
  async function uploadData(item) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve({ name: item.name, data: String(reader.result).split(',')[1] });
      reader.onerror = () => reject(new Error('Studio could not read ' + item.name));
      reader.readAsDataURL(item);
    });
  }
  async function sendMessage() {
    if (state.chats[id].pending) { act('chat-stop', { chatId: id }); return; }
    const draft = message.value.trim();
    const files = composerFiles.get(id) ?? [];
    if (sending || (!draft && !files.length)) return;
    sending = true;
    reflect();
    try {
      await request('chat-send', { chatId: id, text: draft, files: await Promise.all(files.map(uploadData)), targetPlan: chatUI?.targetPlan });
      if (chatId() === id && chatUI) chatUI.targetPlan = undefined;
      message.value = '';
      composerFiles.delete(id);
      resize();
      displayFiles();
      await sync();
      chatUI?.bottom();
    } catch (error) { notify(error.message); }
    finally { sending = false; reflect(); }
  }
  function reflect() {
    const pending = state.chats[id]?.pending;
    const label = pending ? 'Stop reply' : 'Send message';
    const sendIcon = pending ? 'stop' : 'arrow';
    if (send.dataset.icon !== sendIcon) { send.replaceChildren(icon(sendIcon)); send.dataset.icon = sendIcon; }
    send.setAttribute('aria-label', label);
    send.title = label;
    send.disabled = sending || (!pending && !message.value.trim() && !(composerFiles.get(id)?.length));
    if (state.settings.feedbackHidden) feedbackHome.replaceChildren();
    else if (!feedbackHome.firstChild) feedbackHome.append(feedbackBanner());
    outer.classList.toggle('has-feedback', !state.settings.feedbackHidden);
  }
  message.addEventListener('input', () => { resize(); reflect(); });
  message.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      if (!state.chats[id].pending) void sendMessage();
    }
  });
  file.addEventListener('change', () => { addFiles(file.files); file.value = ''; });
  message.addEventListener('paste', (event) => {
    const clipboard = event.clipboardData;
    if (!clipboard) return;
    const files = clipboard.files.length ? [...clipboard.files]
      : [...clipboard.items].filter((item) => item.kind === 'file').map((item) => item.getAsFile()).filter(Boolean);
    if (files.length) addFiles(files);
  });
  surface.addEventListener('dragover', (event) => { event.preventDefault(); surface.classList.add('dragging'); });
  surface.addEventListener('dragleave', () => surface.classList.remove('dragging'));
  surface.addEventListener('drop', (event) => {
    event.preventDefault();
    surface.classList.remove('dragging');
    addFiles(event.dataTransfer.files);
  });
  resize();
  displayFiles();
  return { outer, input: message, reflect };
}

function minutesField(value = 5) {
  return field('Length in minutes', input('minutes', value, { type: 'number', min: 1, max: 30, required: true }));
}
const moreOptions = (...fields) => E('details', { class: 'more-options' },
  E('summary', {}, 'More options'), E('div', { class: 'form' }, fields));

function flowForm(submit, label, controls, { skip = true } = {}) {
  const f = form({}, submit, label, ...controls);
  if (skip) f.querySelector(':scope > .actions').append(E('button', { type: 'submit', name: 'skip', value: 'yes', class: 'button' }, 'Just make it'));
  return f;
}

function flowPanel(item, id) {
  const submit = async (data) => {
    await request('flow', { ...data, chatId: id, flow: item.flow });
    await sync();
    chatUI?.bottom();
  };
  if (item.flow === 'daily') return box(smallTitle('Your daily catch-up'),
    flowForm(async (data) => submit({ ...data, kody: data.kody === 'yes' }), 'Plan my catch-up', [
      field('Topics', input('topic', '', { placeholder: 'News, tech, football…', required: true, maxlength: 450 })),
      moreOptions(field('Weather location (optional)', input('place', '', { placeholder: 'Town or city' })), minutesField(),
        field('Preferred time (optional)', input('time', '', { type: 'time' })),
        state.inboxAvailable && checkbox('kody', 'Use today’s bot briefings from Kody')),
    ]));
  if (item.flow === 'deep') return box(smallTitle('Plan a series'),
    flowForm(submit, 'Suggest an outline', [field('Topic', input('topic', '', { required: true, placeholder: 'What would you like to learn?' }))], { skip: false }));
  if (item.flow === 'travel') return box(smallTitle('Your travel guide'),
    fact('Send a booking or give your destination and dates here.'),
    flowForm(submit, 'Plan my guide', [
      E('div', { class: 'field-grid' }, field('Destination', input('place', '', { placeholder: 'Where are you going?' })),
        field('Travel dates', input('dates', '', { placeholder: 'For example, 12–16 May' }))),
      moreOptions(minutesField(), field('Notes (optional)', textarea('notes', '', { placeholder: 'Interests, accessibility, plans…' }))),
    ]));
  if (item.flow === 'favourite') {
    const entries = state.creations.toSorted((a, b) => Number(Boolean(state.stars[b.slug])) - Number(Boolean(state.stars[a.slug]))).slice(0, 16);
    return box(smallTitle('Build from an episode'),
      entries.length ? flowForm(submit, 'Plan a new episode', [
        field('Starred and recent episodes', select('slug', entries.map(({ slug, title }) => [slug, (state.stars[slug] ? 'Starred · ' : '') + title]), entries[0].slug)),
        field('Approach', select('approach', [['follow', 'Follow-up'], ['deep', 'Deeper dive'], ['fresh', 'Fresh take']])),
        moreOptions(minutesField(), field('What would you like to cover? (optional)', input('topic'))),
      ]) : fact('Make an episode or refresh the published feed in Creations to find something to build on.'));
  }
  const results = E('div', { class: 'show-results', 'aria-live': 'polite' });
  const url = input('url', '', { type: 'hidden' });
  const topic = input('topic', '', { required: true });
  const original = flowForm(submit, 'Use this format', [url, field('Topic for your original episode', topic), moreOptions(minutesField())]);
  original.hidden = true;
  return box(smallTitle('Find a podcast format'),
    form({}, async (data) => {
      const { shows } = await request('shows', data);
      original.hidden = true;
      url.value = '';
      results.replaceChildren(...(shows.length ? shows.map((show) => button([E('strong', {}, show.title), E('small', {}, show.author)],
        (event) => {
          url.value = show.url;
          original.hidden = false;
          results.querySelectorAll('button').forEach((item) => item.setAttribute('aria-pressed', 'false'));
          event.currentTarget.setAttribute('aria-pressed', 'true');
          topic.focus();
        }, { cls: 'show-choice', 'aria-pressed': 'false' })) : [fact('No shows found. Try a different name or paste a public RSS link.')]));
    }, 'Find show', field('Podcast name or public link', input('query', '', { required: true, placeholder: 'Name, Apple Podcasts link or RSS' }))),
    results, original);
}

const money = (value) => 'US$' + value.toFixed(2);

function planCard(item, id) {
  const p = item.plan;
  return box(E('span', { class: 'eyebrow' }, 'Episode plan'), heading(p.title), text(p.angle),
    fact(`${p.minutes} min · ${(p.hosts.length ? p.hosts : ['Sophie', 'Claire']).join(' & ')}`),
    p.segments.length ? E('ol', { class: 'segments plan-segments' }, p.segments.map((segment) => typeof segment === 'string'
      ? E('li', {}, segment)
      : E('li', {}, E('strong', {}, segment.title),
        E('small', {}, [segment.summary, segment.hosts?.join(' & '), segment.targetSeconds ? formatTime(segment.targetSeconds) + ' target' : ''].filter(Boolean).join(' · '))))) : null,
    item.estimate && fact(state.mock ? 'Estimated cost ' + money(0) + ' in mock mode' :
      `Estimated cost ${money(item.estimate.usd)}${item.estimate.withRepairUsd > item.estimate.usd ? ` to ${money(item.estimate.withRepairUsd)} with one repair pass` : ''} · includes thinking tokens and a target of ${item.estimate.searches} paid web queries`),
    !item.used && !item.replaced && row(button('Create', () => act('create', { chatId: id, id: item.id }, () => chatUI?.bottom()), { cls: 'button primary' }),
      button('Change', () => {
        chatUI.targetPlan = item.id;
        chatUI.input.placeholder = 'What would you like to change in this plan?';
        chatUI.input.focus();
      })),
    item.replaced ? fact('Replaced') : item.used ? fact('Plan approved') : null);
}
function outlineCard(item, id) {
  const entries = E('div', { class: 'form outline-fields' });
  const addLine = (value = '') => {
    const number = entries.children.length + 1;
    const div = E('div', { class: 'outline-line' },
      field('Episode ' + number, input('episodes', value, { maxlength: 180, required: true })));
    const remove = iconButton('Remove episode ' + number, '×', () => {
      if (entries.children.length > 3) { div.remove(); updateRows(); }
      else notify('A series needs at least three episodes.');
    });
    div.append(remove);
    entries.append(div);
    updateRows();
  };
  const add = button('Add episode', () => addLine());
  function updateRows() {
    add.disabled = entries.children.length >= 8;
    [...entries.children].forEach((line, index) => {
      line.querySelector('label span').textContent = 'Episode ' + (index + 1);
      line.querySelector('button').setAttribute('aria-label', 'Remove episode ' + (index + 1));
    });
  }
  if (item.used) return box(E('span', { class: 'eyebrow' }, 'Series approved'), heading(item.outline.title),
    E('ol', { class: 'segments' }, item.outline.episodes.map((part) => E('li', {}, part))));
  item.outline.episodes.forEach(addLine);
  return box(E('span', { class: 'eyebrow' }, 'Series outline'),
    form({ chatId: id, id: item.id }, async (data, fields) => {
      await request('outline', { ...data, episodes: fields.getAll('episodes') }); await sync(); chatUI?.bottom();
    }, 'Approve and create episode 1',
    field('Series title', input('title', item.outline.title, { required: true, maxlength: 180 })), entries, row(add), minutesField()));
}

function playEpisode(episode, seconds, autoplay = true) {
  if (!episode) return;
  if (lastEpisode !== episode.slug) {
    lastEpisode = episode.slug;
    player.src = `/media/${episode.slug}.mp3`;
  }
  dock.hidden = false;
  $('#dock-title').textContent = episode.title;
  player.playbackRate = state.settings.speed;
  $('#speed').value = String(state.settings.speed);
  const seek = () => { if (seconds !== undefined) player.currentTime = seconds; };
  if (player.readyState) seek();
  else player.addEventListener('loadedmetadata', seek, { once: true });
  if (autoplay) player.play().catch((error) => {
    if (error.name !== 'AbortError') notify('The audio could not start. Use the player to try again.');
  });
}
$('#speed').addEventListener('change', (event) => {
  const speed = Number(event.target.value);
  player.playbackRate = speed;
  act('settings', { speed });
});
player.addEventListener('loadedmetadata', () => { if (state) player.playbackRate = state.settings.speed; });
$('#dock-title').onclick = () => { if (lastEpisode) go('episode/' + lastEpisode); };
$('#dock-close').onclick = () => { player.pause(); player.removeAttribute('src'); player.load(); dock.hidden = true; lastEpisode = undefined; };

function playToggle(ep, compact = false) {
  const control = button('', () => {
    if (lastEpisode === ep.slug && !player.paused && !player.ended) player.pause();
    else playEpisode(ep);
  }, { cls: compact ? 'icon-button' : 'button primary', 'data-play-slug': ep.slug,
    'data-play-compact': compact ? '1' : '0', 'data-play-title': ep.title });
  showPlayState(control);
  return control;
}
function showPlayState(control) {
  const playing = lastEpisode === control.dataset.playSlug && !player.paused && !player.ended;
  const action = playing ? 'Pause' : 'Play';
  const label = control.dataset.playCompact === '1' ? action + ' ' + control.dataset.playTitle : action + ' episode';
  control.title = label;
  control.setAttribute('aria-label', label);
  control.replaceChildren(icon(playing ? 'pause' : 'play'), control.dataset.playCompact === '1' ? '' : label);
}
function reflectPlayback() {
  for (const control of document.querySelectorAll('[data-play-slug]')) showPlayState(control);
}
for (const event of ['play', 'pause', 'ended']) player.addEventListener(event, reflectPlayback);
player.addEventListener('error', async () => {
  const slug = lastEpisode;
  if (!slug) return;
  try {
    const result = await fetch(`/media/${slug}.mp3`, { headers: { range: 'bytes=0-0' } });
    if (!result.ok) {
      const { error } = await result.json();
      if (slug === lastEpisode) notify(error);
    } else {
      await result.body?.cancel();
      if (slug === lastEpisode) notify('The player could not read this audio. You can try downloading it.');
    }
  } catch {
    if (slug === lastEpisode) notify('Studio cannot reach this audio now. Reconnect and try again.');
  }
});

function toolConfirmation(item, id) {
  const preview = item.preview;
  const locked = item.confirmed || item.dismissed || item.confirming || item.replaced;
  const canToggle = typeof preview.autoPublish === 'boolean';
  const details = preview.details.filter(([label]) => !canToggle || label !== 'Add to my feed automatically');
  const switchInput = input('confirmation-auto-publish', 'yes', {
    type: 'checkbox', role: 'switch', checked: preview.autoPublish, disabled: locked,
  });
  const problem = text(preview.blocked || '', 'form-error');
  const confirm = button(item.confirming ? 'Applying…' : 'Confirm ' + preview.label.toLowerCase(), () => act('tool-confirm', {
    chatId: id, id: item.id, ...(canToggle && { autoPublish: switchInput.checked }),
  }), { cls: 'button primary' });
  function reflect() {
    const blocked = Boolean(preview.blocked) && (!canToggle || switchInput.checked);
    problem.hidden = !blocked;
    confirm.disabled = locked || blocked;
  }
  switchInput.addEventListener('change', reflect);
  reflect();
  return box(E('span', { class: 'eyebrow' }, 'Confirmation'), heading(preview.label),
    E('dl', { class: 'confirm-details' }, details.map(([label, value]) => [E('dt', {}, label), E('dd', {}, value)])),
    canToggle && E('label', { class: 'switch-row' }, switchInput, 'Add to my feed automatically'),
    problem,
    item.replaced ? fact('Replaced') : item.confirmed ? fact('Confirmed') : item.dismissed ? fact(item.interrupted ? 'Studio closed while applying this action. Check the result before asking again.' : 'Dismissed') :
      row(confirm, button('Dismiss', () => act('tool-dismiss', { chatId: id, id: item.id }), { disabled: locked })));
}

function elapsed(start) {
  return formatTime(Math.max(0, Math.floor((Date.now() - (Date.parse(start) || Date.now())) / 1000)));
}
setInterval(() => {
  for (const timer of document.querySelectorAll('[data-job-start]')) timer.textContent = elapsed(timer.dataset.jobStart);
}, 1000);

function jobCard(job) {
  if (!job) return null;
  const ep = getEpisode(job.slug);
  if (job.status === 'ready') {
    if (!ep) return box(fact('This episode was deleted from Creations.'));
    return box(E('span', { class: 'eyebrow' }, 'Ready to listen'), heading(ep.title),
      fact(formatTime(ep.duration) + ' · ' + ep.chapters.length + ' chapters'),
      job.publishError && text(job.publishError, 'form-error'),
      row(playToggle(ep),
        button('Episode details', () => go('episode/' + ep.slug)),
        job.daily && button('Make this a routine', () => routineDialog({
          daily: true, time: job.routineTime, title: ep.title, topic: job.plan.angle, minutes: job.plan.minutes, chatId: chatId(),
        }))));
  }
  const stages = ['Researching', 'Writing', 'Voicing', 'Mixing', 'Ready'];
  const position = stages.indexOf(job.stage);
  const label = { failed: 'Episode paused by an error', interrupted: 'Episode interrupted', cancelled: 'Episode cancelled' }[job.status];
  return box(E('span', { class: 'eyebrow' }, label ?? 'Making your episode'), heading(job.title),
    E('ol', { class: 'job-stages', 'aria-label': 'Episode progress' }, stages.map((stage, index) =>
      E('li', { class: index < position ? 'done' : index === position ? 'current' : '', 'aria-current': index === position ? 'step' : undefined },
        E('span', { 'aria-hidden': 'true' }, index < position ? '✓' : index === position ? '●' : '○'), stage))),
    job.stage === 'Voicing' && fact(`${job.voiced} of ${job.total} segments voiced`),
    job.status === 'running' && E('p', { class: 'muted job-timing' },
      job.detail ? job.detail + ' · ' : '',
      E('time', { 'data-job-start': job.stageStartedAt, title: 'Time in this stage' }, elapsed(job.stageStartedAt))),
    job.error && text(job.error, 'form-error'),
    job.status !== 'running' && job.cost && fact(`Cost so far ${money(job.cost.usd)} · ${job.cost.searches} web queries${job.cost.unknownRate ? ' · some model rates unavailable' : ''}`),
    job.status === 'running'
      ? button('Cancel episode', () => act('cancel-job', { id: job.slug }))
      : button('Retry from ' + job.stage.toLowerCase(), () => act('retry-job', { id: job.slug }), { cls: 'button primary' }));
}

function chatMessage(item, id) {
  if (item.kind === 'flow') return flowPanel(item, id);
  if (item.kind === 'plan') return planCard(item, id);
  if (item.kind === 'confirmation') return toolConfirmation(item, id);
  if (item.kind === 'episode-list') return box(smallTitle('Matching episodes'),
    item.episodes.map((entry) => {
      const episode = getEpisode(entry.id);
      return episode ? episodeItem(episode) : null;
    }));
  if (item.kind === 'shows') return box(smallTitle('Matching podcasts'), fact('Choose a show and the topic for your own episode.'),
    flowForm(async (data) => {
      await request('flow', { ...data, chatId: id, flow: 'show' });
      await sync();
    }, 'Use this format', [field('Show', select('url', item.shows.map((show) => [show.url, show.title]), item.shows[0]?.url)),
      field('Topic for your original episode', input('topic', '', { required: true })), moreOptions(minutesField())]));

  if (item.kind === 'outline') return outlineCard(item, id);
  if (item.kind === 'job') return jobCard(state.jobs[item.slug]);
  if (item.kind === 'publish') {
    const ep = getEpisode(item.slug);
    if (!ep) return fact('This episode is no longer available.');
    return box(smallTitle('Add to the private feed?'), text(ep.title),
      ep.published ? fact('This episode is on the feed.') : button('Confirm add to feed', () => act('publish', { id: ep.slug }, () => notify('Added to your feed')),
        { cls: 'button primary' }));
  }
  return E('div', { class: 'message ' + item.role }, item.role === 'assistant' && art('fox', 'message-fox'),
    E('div', { class: 'message-content' }, item.role === 'assistant' ? markdown(item.text) : text(item.text),
      item.sources?.length ? E('ul', { class: 'source-list' }, item.sources.map(({ title, url }) => E('li', {}, external(title, url)))) : null,
      item.files?.length ? E('div', { class: 'chips' },
      item.files.map(({ name }) => E('span', { class: 'chip' }, name))) : null));
}

function initializeChat(id) {
  const scroller = E('div', { class: 'chat-scroll' }), content = E('div', { class: 'chat-content' });
  const conversation = E('section', { class: 'conversation', 'aria-label': 'Conversation' });
  const top = E('div', {}), error = E('div', {}), draft = E('div', { class: 'streaming', role: 'status' });
  const comp = composer(id);
  content.append(top, conversation, draft, error);
  scroller.append(content);
  view.replaceChildren(E('section', { class: 'chat-shell' }, scroller, comp.outer));
  chatUI = {
    ...comp, top, error, draft, conversation, entries: [], choices: false, introSig: '', errorSig: '',
    bottom() { scroller.scrollTop = scroller.scrollHeight; }, scroller,
  };
}
function renderChat(id, first) {
  const chat = state.chats[id];
  if (!chat) { go('main'); return; }
  if (first || !chatUI) initializeChat(id);
  const ui = chatUI;
  const atEnd = first || ui.scroller.scrollHeight - ui.scroller.clientHeight - ui.scroller.scrollTop < 105;
  const showWelcome = chat.messages.length === 0 || ui.choices;
  const topSig = JSON.stringify([showWelcome, chat.messages.length === 0, id, chat.title, state.canGenerate]);
  if (topSig !== ui.introSig) {
    ui.introSig = topSig;
    ui.top.replaceChildren(
      ...[
        id !== 'main' && E('div', { class: 'chat-titlebar' }, heading(chat.title), chatMenu(chat)),
        !state.canGenerate && box(heading('Connect Gemini to start'), fact('Set GEMINI_API_KEY or save gemini-api-key to the macOS Keychain, then restart Studio. Use pod studio --mock for a local demo.')),
        showWelcome ? welcome(true, chat.messages.length === 0 && id === 'main')
          : E('div', { class: 'back-ideas' }, linkButton('Conversation starters', () => {
            ui.choices = true; renderChat(id, false); ui.scroller.scrollTop = 0;
          })),
        ui.choices && chat.messages.length > 0 ? linkButton('Hide starters', () => { ui.choices = false; renderChat(id, false); }) : null,
      ].filter(Boolean));
  }
  for (const [index, item] of chat.messages.entries()) {
    const signature = JSON.stringify([item, item.kind === 'job' ? state.jobs[item.slug] : null,
      ['job', 'publish'].includes(item.kind) ? getEpisode(item.slug)?.published : null,
      item.kind === 'flow' && item.flow === 'favourite' ? state.creations.map(({ slug }) => [slug, state.stars[slug]]) : null]);
    if (ui.entries[index]?.signature === signature) continue;
    const element = chatMessage(item, id) ?? E('div', { hidden: true });
    if (ui.entries[index]) ui.entries[index].element.replaceWith(element);
    else ui.conversation.append(element);
    ui.entries[index] = { element, signature };
  }
  while (ui.entries.length > chat.messages.length) ui.entries.pop().element.remove();
  const streamed = chat.pending ? chat.draft || 'Thinking…' : '';
  if (ui.draftSig !== streamed) {
    ui.draftSig = streamed;
    ui.draft.replaceChildren(...childNodes(streamed ? markdown(streamed) : null));
  }
  if (ui.errorSig !== (chat.error ?? '')) {
    ui.errorSig = chat.error ?? '';
    ui.error.replaceChildren(...(chat.error ? [box(text(chat.error, 'form-error'), button('Retry reply', () => act('chat-retry', { chatId: id })))] : []));
  }
  ui.reflect();
  if (atEnd && chat.messages.length) requestAnimationFrame(() => ui.bottom());
}

function pageHeader(name, description, actions = []) {
  return E('header', { class: 'page-header' }, E('div', {}, title(name), description && fact(description)), row(actions));
}
function filters(choices, selected, onChange) {
  return E('div', { class: 'filters', 'aria-label': 'Filters' }, choices.map((label) =>
    button(label, () => onChange(label), { cls: 'filter', 'aria-pressed': String(label === selected) })));
}
function openIdea(prompt) {
  act('chat-new', {}, ({ id }) => {
    go('chat/' + id);
    act('chat-send', { chatId: id, text: prompt });
  });
}
function renderIdeas() {
  return E('section', { class: 'page' },
    pageHeader('More ideas', 'Find something you’d like to listen to.', [
      button('Suggest ideas for me', async (event) => {
        const pressed = event.currentTarget;
        pressed.disabled = true;
        pressed.textContent = 'Finding ideas…';
        try { suggestedIdeas = (await request('ideas')).ideas; pageSignature = ''; render(); }
        catch (error) { notify(error.message); }
        finally { pressed.disabled = false; pressed.textContent = 'Suggest ideas for me'; }
      }, { cls: 'button primary' }),
    ]),
    suggestedIdeas.length > 0 && E('section', { class: 'suggestions' }, heading('Suggested for you'),
      E('div', { class: 'page-grid' }, suggestedIdeas.map((name) => button(name, () => openIdea(`Help me make an episode about ${name}.`), { cls: 'idea-card' })))),
    filters(['All', 'Learn', 'Discover', 'Catch up', 'Make'], ideaFilter, (value) => { ideaFilter = value; pageSignature = ''; render(); }),
    E('div', { class: 'page-grid' }, ideas.filter(([group]) => ideaFilter === 'All' || ideaFilter === group)
      .map(([group, name, prompt]) => button([E('span', { class: 'eyebrow' }, group), E('strong', {}, name)], () => openIdea(prompt), { cls: 'idea-card' }))));
}
function starButton(ep) {
  const starred = Boolean(state.stars[ep.slug]);
  const label = starred ? 'Unstar ' + ep.title : 'Star ' + ep.title;
  return button(icon('star', starred), () => act('star', { id: ep.slug }), {
    cls: 'icon-button star', 'aria-label': label, title: label, 'aria-pressed': String(starred),
  });
}
function episodeItem(ep) {
  return E('article', { class: 'episode-item' },
    button([cover(ep.slug), E('span', { class: 'episode-label' }, E('strong', {}, ep.title),
      E('small', {}, `${dateFmt.format(new Date(ep.date))} · ${formatTime(ep.duration)}${ep.published ? ' · In feed' : ''}`))],
    () => go('episode/' + ep.slug), { cls: 'episode-open' }),
    playToggle(ep, true), starButton(ep));
}
function reviewSeries(series) {
  act('series-next', { id: series.id, chatId: state.chats[series.chatId] ? series.chatId : 'main' }, () =>
    go(series.chatId === 'main' || !state.chats[series.chatId] ? 'main' : 'chat/' + series.chatId));
}
function renderCreations() {
  const list = E('div', {});
  const search = input('creation-search', creationSearch, { type: 'search', placeholder: 'Search creations', 'aria-label': 'Search creations' });
  const matches = (ep, query) => !query || `${ep.title} ${ep.summary ?? ''}`.toLowerCase().includes(query);
  function draw() {
    const query = creationSearch.trim().toLowerCase();
    const episodeFilter = (ep) => (creationFilter !== 'Starred' || state.stars[ep.slug]) &&
      (creationFilter !== 'Studio' || ep.local) && (creationFilter !== 'Published' || ep.published);
    const all = state.creations.filter(episodeFilter);
    const loose = all.filter((ep) => !ep.seriesId && matches(ep, query));
    const groups = state.series.flatMap((series) => {
      const matching = all.filter((ep) => ep.seriesId === series.id && (matches(ep, query) || series.title.toLowerCase().includes(query)));
      if (!matching.length && (creationFilter !== 'All' || (query && !series.title.toLowerCase().includes(query)))) return [];
      const complete = series.episodes.filter((slug) => slug && getEpisode(slug)).length;
      return [box(E('span', { class: 'eyebrow' }, 'Series'), heading(series.title), fact(`${complete} of ${series.outline.length} episodes ready`),
        E('ol', { class: 'series-list' }, series.outline.flatMap((part, index) => {
          const episode = getEpisode(series.episodes[index]);
          if (episode && matching.some(({ slug }) => slug === episode.slug)) {
            return [E('li', {}, episodeItem(episode), E('span', { class: 'series-status' }, 'Ready'))];
          }
          if (!episode && creationFilter === 'All' && (!query || part.toLowerCase().includes(query) || series.title.toLowerCase().includes(query))) {
            return [E('li', {}, E('div', { class: 'series-pending' }, E('strong', {}, part), fact('Planned')))];
          }
          return [];
        })),
        complete < series.outline.length && row(button('Plan next episode', () => reviewSeries(series), { cls: 'button primary' }),
          button('Make a series routine', () => routineDialog({ title: series.title, seriesId: series.id, minutes: series.minutes, chatId: series.chatId }))))];
    });
    list.replaceChildren(...groups, ...loose.map(episodeItem));
    if (!list.childNodes.length) list.append(box(heading(query ? 'No matching episodes' : 'Nothing here yet'),
      fact(query ? 'Try a different search or filter.' : 'Your episodes will appear here when they’re ready.'),
      !query && creationFilter !== 'Starred' && button('Go to main chat', () => go('main'))));
  }
  search.addEventListener('input', () => { creationSearch = search.value; draw(); });
  draw();
  return E('section', { class: 'page' },
    pageHeader('Creations', 'Your Studio episodes, series and private feed.', [button('Refresh feed', () => act('refresh-feed', {}, () => notify('Feed refreshed')))]),
    E('div', { class: 'library-tools' }, search, filters(['All', 'Studio', 'Published', 'Starred'], creationFilter, (value) => {
      creationFilter = value; pageSignature = ''; render();
    })),
    list);
}

function notesBlock(notes) {
  return E('div', { class: 'notes' }, markdown(notes || 'No notes for this episode.'));
}
function followUp(ep) {
  act('chat-new', { title: 'Follow-up · ' + ep.title }, ({ id }) => {
    go('chat/' + id);
    act('flow', { chatId: id, flow: 'favourite', slug: ep.slug, approach: 'follow', minutes: 5 });
  });
}
function renderEpisode(slug) {
  const ep = getEpisode(slug);
  if (!ep) return E('section', { class: 'page' }, title('Episode unavailable'), button('Back to creations', () => go('creations')));
  const remove = () => confirmAction('Remove from feed', `Remove “${ep.title}” from the private feed?${ep.local ? ' The Studio copy stays in Creations.' : ''}`,
    'unpublish', { id: slug }, () => { notify('Removed from your feed'); if (!ep.local) go('creations'); });
  const add = () => confirmAction('Add to feed', `Add “${ep.title}” to your private feed?`, 'publish', { id: slug }, () => notify('Added to your feed'));
  const feedButton = ep.published ? button('Remove from feed', remove, { disabled: !state.publishing })
    : ep.local && button('Add to feed', add, { disabled: !state.publishing });
  return E('section', { class: 'page episode-page' },
    button([icon('left'), 'Creations'], () => go('creations'), { cls: 'back-link' }),
    E('div', { class: 'episode-hero' }, cover(ep.slug),
      pageHeader(ep.title, `${formatTime(ep.duration)} · ${dateFmt.format(new Date(ep.date))}${ep.published ? ' · In feed' : ''}`, [starButton(ep)])),
    box(row(playToggle(ep), feedButton,
      E('a', { class: 'button', href: `/media/${slug}.mp3?download=1`, download: slug + '.mp3' }, 'Download MP3'),
      button('Make a follow-up', () => followUp(ep))),
      feedButton && !state.publishing ? fact(state.publishHelp) : null,
      ep.webSearch === 'off' && fact('Web search was off when Studio made this episode.'),
      ep.cost && fact(state.mock ? 'Episode cost US$0.00 in mock mode' :
        `Usage-based cost ${money(ep.cost.usd)} · ${ep.cost.searches} search ${ep.cost.searches === 1 ? 'query' : 'queries'} (${money(ep.cost.searchUsd)} at standard rates)${ep.cost.unknownRate ? ' · some model rates are unavailable' : ''}`),
      ep.chapters.length > 0 && heading('Chapters'),
      E('ol', { class: 'chapter-list' }, ep.chapters.map(({ startTime, title }) => E('li', {},
        button([E('time', {}, formatTime(startTime)), title], () => playEpisode(ep, startTime), { cls: 'chapter' }))))),
    box(heading('Episode notes'), notesBlock(ep.notes || ep.summary)),
    box(heading('Transcript'), ep.transcript
      ? E('div', { class: 'transcript' }, ep.transcript.split('\n\n').map((part) => text(part)))
      : fact('A transcript isn’t available for this feed episode.')),
    ep.local && row(button('Delete episode', () => confirmAction('Delete episode',
      `Delete “${ep.title}” from Studio?${ep.published ? ' It will also be removed from the private feed.' : ''}`, 'episode-delete', { id: slug },
      () => { if (lastEpisode === slug) $('#dock-close').click(); go('creations'); }), { cls: 'button danger', disabled: ep.published && !state.publishing })));
}

const weekdays = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [0, 'Sun']];
function routineDialog(routine = {}) {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/London';
  const dayFields = weekdays.map(([index, label]) => E('label', { class: 'day-choice' },
    input('days', index, { type: 'checkbox', checked: (routine.days ?? [1, 2, 3, 4, 5]).includes(index) }), E('span', {}, label)));
  dialog(routine.id ? 'Edit routine' : 'New routine',
    form({ id: routine.id, chatId: routine.chatId ?? chatId() ?? 'main' }, async (data, fields) => {
      await request('routine-save', { ...data, days: fields.getAll('days').map(Number),
        autoPublish: fields.has('autoPublish'), daily: fields.has('daily'), kody: fields.has('kody') });
      modal.close(); await sync(); go('routines');
    }, 'Save routine', field('Routine name', input('title', routine.title, { required: true, maxlength: 120 })),
    state.series.length > 0 && field('Series (optional)', select('seriesId', [['', 'Standalone episodes'],
      ...state.series.map(({ id, title }) => [id, title])], routine.seriesId)),
    field('What should it cover?', textarea('topic', routine.topic, { placeholder: 'Topic or recurring brief. Optional for a series.', maxlength: 1500 })),
    E('fieldset', { class: 'weekday-field' }, E('legend', {}, 'Days'), E('div', { class: 'weekdays' }, dayFields)),
    E('div', { class: 'field-grid' }, field('Time', input('time', routine.time || '07:00', { type: 'time', required: true })),
      field('Time zone', input('zone', routine.zone ?? timeZone, { required: true, placeholder: 'Europe/London' })), minutesField(routine.minutes)),
    checkbox('daily', 'Make it a daily catch-up', routine.daily),
    state.inboxAvailable && checkbox('kody', 'Use today’s Kody bot briefings', routine.kody),
    state.publishing ? checkbox('autoPublish', 'Add to my feed automatically', routine.autoPublish)
      : fact(state.publishHelp)));
}
function renderRoutines() {
  return E('section', { class: 'page' }, pageHeader('Routines', state.daysText, [
    button('New routine', () => routineDialog(), { cls: 'button primary' }),
  ]),
  !state.routines.length && box(heading('No Studio routines yet'), fact('Save a topic and choose when Studio should make a new episode.')),
  state.routines.map((routine) => {
    const linked = state.creations.filter((ep) => ep.routineId === routine.id);
    const last = routine.last;
    return box(E('span', { class: 'eyebrow' }, routine.paused ? 'Paused' : routine.autoPublish ? 'Adds to feed' : 'Saves to Creations'),
      heading(routine.title), fact(`${weekdays.filter(([day]) => routine.days.includes(day)).map(([, name]) => name).join(', ')} · ${routine.time} · ${routine.zone}`),
      routine.next && text('Next run ' + dateTime(routine.next, routine.zone)),
      last ? text(`Last run ${dateTime(last.at, routine.zone)} · ${last.status}`) : fact('This routine hasn’t run yet.'),
      last?.error && text(last.error, 'form-error'),
      linked.length > 0 && E('div', { class: 'routine-links' }, linked.map((ep) => linkButton(ep.title, () => go('episode/' + ep.slug)))),
      row(button('Run now', () => act('routine-run', { id: routine.id }, () => notify('Routine started')), { cls: 'button primary' }),
        button('Edit', () => routineDialog(routine)),
        button(routine.paused ? 'Resume' : 'Pause', () => act('routine-pause', { id: routine.id })),
        button('Delete', () => confirmAction('Delete routine', `Delete “${routine.title}”? Episodes already made will stay in Creations.`, 'routine-delete', { id: routine.id }))));
  }),
  state.workflow && box(E('span', { class: 'eyebrow' }, 'Managed in GitHub Actions'), heading(state.workflow.title),
    fact(state.workflow.cron.join(' · ')), fact('This schedule is read from the daily workflow.')));
}

function render() {
  if (!state) return;
  document.documentElement.dataset.theme = state.settings.appearance;
  renderSidebar();
  const changed = renderedRoute !== route;
  renderedRoute = route;
  if (chatId()) { pageSignature = ''; renderChat(chatId(), changed); return; }
  chatUI = undefined;
  const signature = JSON.stringify([route, state.stars, state.series, state.routines, state.creations.map((item) => [item.slug, item.published]), state.publishing]);
  if (!changed && pageSignature === signature) return;
  pageSignature = signature;
  const focus = document.activeElement;
  const scroll = view.scrollTop;
  const keepSearch = focus?.getAttribute('name') === 'creation-search';
  const start = keepSearch ? focus.selectionStart : null;
  const end = keepSearch ? focus.selectionEnd : null;
  view.replaceChildren(route === 'ideas' ? renderIdeas() : route === 'creations' ? renderCreations()
    : route === 'routines' ? renderRoutines() : renderEpisode(route.slice(8)));
  view.scrollTop = changed ? 0 : scroll;
  if (keepSearch) {
    const next = view.querySelector('[name="creation-search"]');
    next?.focus();
    if (next && start !== null) next.setSelectionRange(start, end);
  }
}

function sync() {
  if (stateRequest) {
    stateMore = true;
    return stateRequest;
  }
  stateRequest = (async () => {
    do {
      stateMore = false;
      const response = await fetch('/api/state');
      if (!response.ok) throw new Error('Could not read Studio state.');
      state = await response.json();
      render();
    } while (stateMore);
  })().finally(() => { stateRequest = undefined; });
  return stateRequest;
}
function offline() {
  if (!state) view.replaceChildren(E('section', { class: 'page' }, pageHeader('Studio is offline', 'Start the local server, then retry.'),
    button('Retry', bootstrap, { cls: 'button primary' })));
  else notify('Studio disconnected. Reconnecting…');
}
async function bootstrap() {
  route = getRoute();
  try { await sync(); } catch { offline(); }
  if (!source) {
    source = new EventSource('/api/events');
    source.onmessage = () => { void sync().catch(offline); };
    source.onopen = () => { clearInterval(stopPolling); stopPolling = undefined; };
    source.onerror = () => {
      offline();
      if (!stopPolling) stopPolling = setInterval(() => { void sync().catch(() => {}); }, 3500);
    };
  }
}
void bootstrap();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/service-worker.mjs').catch(() => {});
