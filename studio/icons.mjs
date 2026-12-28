const ns = 'http://www.w3.org/2000/svg';
const paths = {
  panel: 'M3 5h18v14H3zM9 5v14m6-10-3 3 3 3',
  expand: 'M3 5h18v14H3zM9 5v14m4-10 3 3-3 3',
  newChat: 'M13 4h6a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-2v3l-4-3H8a2 2 0 0 1-2-2v-4M6 2v8M2 6h8',
  chat: 'M4 4h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H9l-5 3v-3H3V5a1 1 0 0 1 1-1zM8 10h8M8 14h5',
  lightbulb: 'M9 18h6m-5 3h4M9 15c0-2-3-3-3-7a6 6 0 0 1 12 0c0 4-3 5-3 7',
  clock: 'M12 2a10 10 0 1 1-10 10 10 10 0 0 1 10-10zm0 4v6l4 2',
  folder: 'M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z',
  menu: 'M4 6h16M4 12h16M4 18h16',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  plus: 'M12 5v14M5 12h14',
  arrow: 'M12 20V4m-6 6 6-6 6 6',
  left: 'M19 12H5m6-6-6 6 6 6',
  close: 'm6 6 12 12M6 18 18 6',
  check: 'm4 12 5 5L20 6',
  star: 'm12 3 2.8 5.7 6.3.9-4.5 4.4 1 6.2-5.6-3-5.6 3 1-6.2L3 9.6l6.2-.9z',
  play: 'M8 4v16l12-8z',
  pause: 'M9 5v14m6-14v14',
  stop: 'M6 6h12v12H6z',
};

function svg(tag, attrs = {}) {
  const node = document.createElementNS(ns, tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  return node;
}

export function icon(name, filled = false) {
  const node = svg('svg', { viewBox: '0 0 24 24', width: 20, height: 20, class: 'line-icon', 'aria-hidden': 'true', focusable: 'false' });
  node.append(svg('path', { d: paths[name], fill: filled ? 'currentColor' : 'none', stroke: 'currentColor',
    'stroke-width': name === 'more' ? 3 : 1.65, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
  return node;
}

const palettes = [
  ['#e8d9f6', '#583b84', '#a881ce'], ['#f8dccc', '#813964', '#ed9f77'], ['#d1eced', '#22576b', '#79bcc0'],
  ['#eddbeb', '#7c406a', '#cf95ac'], ['#dae2f8', '#424d85', '#839bd3'], ['#f4e1cb', '#714c6b', '#dfad70'],
  ['#e0dafa', '#4d3c77', '#9c8bd6'], ['#dcefe5', '#38625a', '#91b3a6'],
];

export function cover(slug) {
  let hash = 2166136261;
  for (const ch of slug) hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619);
  const key = hash >>> 0;
  const [base, ink, accent] = palettes[key % palettes.length];
  const cx = 24 + (key >>> 5) % 30;
  const cy = 17 + (key >>> 9) % 25;
  const rotation = (key >>> 14) % 80 - 40;
  const node = svg('svg', { viewBox: '0 0 64 64', width: 64, height: 64, class: 'episode-cover', 'aria-hidden': 'true' });
  node.append(
    svg('rect', { width: 64, height: 64, rx: 11, fill: base }),
    svg('circle', { cx, cy, r: 17, fill: accent }),
    svg('circle', { cx, cy, r: 8, fill: base, opacity: '.7' }),
    svg('path', { d: 'M6 48c9 0 10-16 17-16s7 16 14 16 8-12 14-12 5 7 10 7',
      fill: 'none', stroke: ink, 'stroke-width': 2.6, 'stroke-linecap': 'round', transform: `rotate(${rotation} 32 32)` }),
    svg('path', { d: 'M9 14h11m-5.5-5.5v11', stroke: ink, 'stroke-width': 1.6, 'stroke-linecap': 'round' }),
  );
  return node;
}
