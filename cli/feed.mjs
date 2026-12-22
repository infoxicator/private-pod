import { Marked } from 'marked';

const xmlEscapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
const xmlChars = /[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu;
const clean = (value) => String(value).replace(xmlChars, '');
const xml = (value) => clean(value).replace(/[&<>"']/g, (character) => xmlEscapes[character]);
const cdata = (value) => '<![CDATA[' + clean(value).replaceAll(']]>', ']]]]><![CDATA[>') + ']]>';
const markdown = new Marked({
  gfm: true,
  renderer: { html: () => '' },
  walkTokens(token) {
    if (!['link', 'image'].includes(token.type)) return;
    try {
      const url = new URL(token.href);
      if (['https:', 'http:', 'mailto:'].includes(url.protocol) && !url.username && !url.password) return;
    } catch {
      // URLs in syndicated notes must be absolute.
    }
    token.href = '#';
  },
});

export function durationLabel(seconds, alwaysHours = false) {
  const whole = Math.floor(seconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor(whole / 60) % 60;
  const part = (value) => String(value).padStart(2, '0');
  return (hours || alwaysHours ? part(hours) + ':' : '') + part(minutes) + ':' + part(whole % 60);
}

function podloveTime(seconds) {
  const milliseconds = Math.round(seconds * 1000);
  return durationLabel(milliseconds / 1000, true) + '.' + String(milliseconds % 1000).padStart(3, '0');
}

export function episodeKeys(slug) {
  return { audio: `episodes/${slug}.mp3`, chapters: `episodes/${slug}.chapters.json` };
}

export function generateFeed(config, episodes, prefix, now = new Date()) {
  const coverUrl = prefix + '/cover.jpg';
  const items = [...episodes].sort((a, b) =>
    new Date(b.date) - new Date(a.date) || a.slug.localeCompare(b.slug),
  ).map((episode) => {
    const keys = episodeKeys(episode.mediaSlug ?? episode.slug);
    const audio = prefix + '/' + keys.audio;
    const markers = episode.chapters;
    const timestampList = markers.length ? '<h2>Chapters</h2><ul>' + markers.map(({ startTime, title }) =>
      `<li><a href="${xml(audio)}#t=${startTime}">${durationLabel(startTime)}</a> ${xml(title)}</li>`,
    ).join('') + '</ul>' : '';
    const summary = episode.summary ? `<p>${xml(episode.summary)}</p>` : '';
    const notes = summary + markdown.parse(episode.notes ?? '') + timestampList;
    const podlove = markers.length ? [
      '      <psc:chapters version="1.2" xmlns:psc="http://podlove.org/simple-chapters">',
      ...markers.map(({ startTime, title }) =>
        `        <psc:chapter start="${podloveTime(startTime)}" title="${xml(title)}" />`),
      '      </psc:chapters>',
      `      <podcast:chapters url="${xml(prefix + '/' + keys.chapters)}" type="application/json+chapters" />`,
    ] : [];
    return [
      '    <item>',
      `      <title>${xml(episode.title)}</title>`,
      `      <description>${cdata(notes)}</description>`,
      `      <content:encoded>${cdata(notes)}</content:encoded>`,
      `      <itunes:summary>${xml(episode.summary || episode.title)}</itunes:summary>`,
      '      <itunes:explicit>false</itunes:explicit>',
      `      <itunes:duration>${Math.ceil(episode.duration)}</itunes:duration>`,
      `      <enclosure url="${xml(audio)}" length="${episode.size}" type="audio/mpeg" />`,
      `      <guid isPermaLink="false">urn:infoxicator:private-pod:${xml(episode.slug)}</guid>`,
      `      <pubDate>${new Date(episode.date).toUTCString()}</pubDate>`,
      ...podlove,
      '    </item>',
    ].join('\n');
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:podcast="https://podcastindex.org/namespace/1.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:atom="http://www.w3.org/2005/Atom">',
    '  <channel>',
    `    <title>${xml(config.title)}</title>`,
    `    <link>${xml(config.website)}</link>`,
    `    <description>${xml(config.description)}</description>`,
    `    <language>${xml(config.language)}</language>`,
    `    <lastBuildDate>${now.toUTCString()}</lastBuildDate>`,
    `    <atom:link href="${xml(prefix + '/feed.xml')}" rel="self" type="application/rss+xml" />`,
    `    <itunes:author>${xml(config.author)}</itunes:author>`,
    '    <itunes:block>yes</itunes:block>',
    '    <itunes:explicit>false</itunes:explicit>',
    `    <itunes:image href="${xml(coverUrl)}" />`,
    `    <image><url>${xml(coverUrl)}</url><title>${xml(config.title)}</title><link>${xml(config.website)}</link></image>`,
    ...items,
    '  </channel>',
    '</rss>',
    '',
  ].join('\n');
}
