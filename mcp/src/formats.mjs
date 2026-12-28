import { voiceGuide } from '../../cli/studio/editorial.mjs';

export const formats = {
  daily: {
    use: 'A morning catch-up built from the listener’s day, local news and tech headlines.',
    minutes: '5-6',
    gather: 'Today’s calendar, weather, local updates and two or three headlines. Bot drops are in the Kody podcast inbox. Skip stories covered in recent published episodes.',
    outline: ['cold-open: greeting, date and show name (15-20 words, one host)', 'hook: tease what is coming (35-50 words, one host)', 'chapter: the listener’s day and local radar', 'chapter: two or three headlines', 'chapter: one deep dive with a tension, two facts and a takeaway', 'outro: sign-off (30-45 words, one host)'],
  },
  'deep-dive': {
    use: 'One topic, or one part of a series that goes from the basics to the deep end.',
    minutes: '5-10',
    gather: 'Primary sources, a concrete example and the strongest counter-argument. For a series, save one script per part and recap the previous part in a sentence.',
    outline: ['hook: the question worth answering', 'chapter: the basics through one example', 'chapter: how it works', 'chapter: where it breaks or what people disagree about', 'outro: what to remember and where to go next'],
  },
  'travel-guide': {
    use: 'A guide for a specific trip, from bookings and notes.',
    minutes: '4-8',
    gather: 'Dates, travellers, hotel area, bookings, transport, seasonal opening hours and closures on those weekdays. Leave booking references and other private details out of the script and notes.',
    outline: ['hook: the trip in two sentences', 'chapter: arrival and getting around', 'chapter: a plan by day or neighbourhood', 'chapter: food, weather and closures to plan around', 'outro: the one thing to book now'],
  },
  'follow-up': {
    use: 'More on a story from an earlier episode.',
    minutes: '3-6',
    gather: 'Read the earlier episode with get_episode, then find what is new or was left unanswered.',
    outline: ['hook: remind the listener of the story and the open question', 'chapter: what is new', 'chapter: what it means and what is still doubtful', 'outro: what to watch next'],
  },
  'show-inspired': {
    use: 'An original episode that borrows the structure and pace of a podcast the listener likes.',
    minutes: '4-10',
    gather: 'Study how the show is built: opening, segment order, pace and tone. Borrow that structure. Do not copy its name, hosts, voices, catchphrases or scripts.',
    outline: ['hook: in the pace of the inspiring show', 'chapter: its signature segment, with original material', 'chapter: a second segment', 'outro: original sign-off'],
  },
  custom: {
    use: 'Anything else.',
    minutes: '3-10',
    gather: 'Whatever the request needs, with sources for factual claims.',
    outline: ['hook', 'one or more chapters', 'outro'],
  },
};

export function formatGuide(config, showBible, name) {
  const listener = config.studio?.listener || config.author?.split(/\s+/)[0];
  const presets = Object.values(config.casts ?? {}).flatMap((cast) => cast.split(',').map((pair) => pair.split('=')));
  return {
    formats: name ? { [name]: formats[name] } : formats,
    listener,
    hosts: { ...Object.fromEntries(presets), ...config.botVoices },
    script_rules: [
      'Each dialogue line is `Name [cue]: words`. The [cue] is optional.',
      'One or two hosts per segment. Different segments can use different pairs.',
      'Spoken length is roughly 145 words per minute, plus about 14 seconds of music.',
      'Links, versions and code belong in the notes, never in dialogue.',
      'Only state facts you have checked, and link their sources in the notes.',
    ],
    writing_style: voiceGuide(showBible, listener),
    default_delivery: config.style,
    variations: {
      what: 'One saved script can be rendered several ways. Name each variation and change any of these.',
      hosts: 'Recast a host: {"Claire": {"name": "Mark"}} gives Claire’s lines to Mark, or {"Claire": {"voice": "Kore"}} keeps the name and changes the Gemini voice.',
      style: 'Delivery direction, for example "Calm, late-night, unhurried and intimate."',
      music: 'false gives a dry voice-only mix.',
      note: 'For a different length, angle or format, save another script.',
    },
  };
}
