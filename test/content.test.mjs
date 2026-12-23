import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { parseCast, loadSegments, parseSegment } from '../cli/segments.mjs';
import { generateFeed } from '../cli/feed.mjs';
import { root, readConfig } from '../cli/config.mjs';
import { geminiAudio, geminiPayload, applyPronunciations } from '../cli/tts.mjs';
import { formatShowNotes } from '../cli/daily.mjs';
import { collectBriefings } from '../briefings/sources.mjs';

const defaults = { cast: parseCast('Sam=Charon,Marco=Puck'), style: 'Relaxed' };

test('segment parser strips top directives and recognizes guest and solo chapters', async () => {
  const guest = parseSegment('\uFEFF\r\n# chapter: Guest talk\r\n# speakers: Sam=Charon,Elena=Kore\r\n# style: Understated\r\n\r\nSam [calm]: Hi.\r\nElena: Hello.\r\n', '02-guest.txt', defaults);
  assert.equal(guest.number, 2);
  assert.equal(guest.title, 'Guest talk');
  assert.equal(guest.style, 'Understated');
  assert.deepEqual(guest.cast, { Sam: 'Charon', Elena: 'Kore' });
  assert.equal(guest.script, 'Sam [calm]: Hi.\nElena: Hello.');
  const solo = parseSegment('Marco: Good morning.', '01-good-morning.txt', defaults);
  assert.deepEqual(solo.cast, { Marco: 'Puck' });
  assert.equal(solo.title, 'Good morning');
  assert.deepEqual(parseSegment('A short narrated passage.', '01-solo.txt', defaults).cast, { Sam: 'Charon' });
  assert.throws(() => parseSegment('Elena: Hi.', '03-guest.txt', defaults), /Uncast speaker/);
  assert.throws(() => parseSegment('# chapter: A\n# chapter: B\nHello.', '01-duplicate.txt', defaults), /duplicate/);
  assert.throws(() => parseCast('Sam=Charon,Marco=Puck,Elena=Kore'), /one or two/);
  const botDefaults = {
    cast: parseCast('Sophie=en-gb-commercial-9,Claire=en-ie-podcaster-1'),
    voiceBook: { Sophie: 'en-gb-commercial-9', Claire: 'en-ie-podcaster-1', Mark: 'Achird' },
    style: 'Upbeat',
  };
  assert.deepEqual(parseSegment('Sophie [warm]: Morning!', '01-cold-open.txt', botDefaults).cast, { Sophie: 'en-gb-commercial-9' });
  assert.deepEqual(
    parseSegment('Sophie: Over to you, Claire.\nClaire: Crisp morning in Seaford.', '03-your-day.txt', botDefaults).cast,
    { Sophie: 'en-gb-commercial-9', Claire: 'en-ie-podcaster-1' },
  );
  assert.deepEqual(
    parseSegment('Sophie: What is moving on X, Mark?\nMark: Agent evals just blew up.', '04-headlines.txt', botDefaults).cast,
    { Sophie: 'en-gb-commercial-9', Mark: 'Achird' },
  );
  assert.throws(
    () => parseSegment('Sophie: Hi.\nClaire: Hey.\nMark: Yo.', '05-crowded.txt', botDefaults),
    /Too many speakers/,
  );
  const directory = join(root, 'examples', 'sample-episode');
  const ordered = await loadSegments([join(directory, '02-architecture.txt'), join(directory, '01-intro.txt')], defaults);
  assert.deepEqual(ordered.map(({ number }) => number), [1, 2]);
});

test('RSS serializes Apple metadata, Podlove markers, podcast chapters, and linked notes', async () => {
  const config = await readConfig();
  const prefix = 'https://example.com/private';
  const entry = {
    slug: 'talk', title: 'Tools & "timing"', date: '2026-12-15T10:00:00Z', duration: 80.1, size: 999,
    notes: 'A **private** note. [Unsafe](javascript:alert%281%29)\n\n<script>bad()</script>',
    summary: 'The ]]> sequence.',
    chapters: [{ startTime: 0, title: 'First' }, { startTime: 62.275, title: 'Second & third' }],
  };
  const feed = generateFeed(config, [entry], prefix);
  assert.match(feed, /<itunes:block>yes<\/itunes:block>/);
  assert.match(feed, /<itunes:explicit>false<\/itunes:explicit>/);
  assert.match(feed, /<itunes:image href="https:\/\/example.com\/private\/cover.jpg"/);
  assert.match(feed, /<itunes:duration>81<\/itunes:duration>/);
  assert.match(feed, /<pubDate>Tue, 15 Dec 2026 10:00:00 GMT<\/pubDate>/);
  assert.match(feed, /<title>Tools &amp; &quot;timing&quot;<\/title>/);
  assert.match(feed, /<guid isPermaLink="false">urn:infoxicator:private-pod:talk<\/guid>/);
  assert.match(feed, /<enclosure url="https:\/\/example.com\/private\/episodes\/talk.mp3" length="999" type="audio\/mpeg"/);
  assert.match(feed, /<psc:chapters version="1.2" xmlns:psc="http:\/\/podlove.org\/simple-chapters">/);
  assert.match(feed, /<psc:chapter start="00:01:02.275" title="Second &amp; third"/);
  assert.match(feed, /<podcast:chapters url="https:\/\/example.com\/private\/episodes\/talk.chapters.json" type="application\/json\+chapters"/);
  assert.match(feed, /<content:encoded><!\[CDATA\[/);
  assert.match(feed, /<strong>private<\/strong>/);
  assert.match(feed, /talk.mp3#t=62.275">01:02<\/a>/);
  assert.doesNotMatch(feed, /<script>|href="javascript:/);
  assert.match(feed, /urn:infoxicator:private-pod:talk/);
  assert.match(generateFeed(config, [entry], 'https://other.example/rotated'), /urn:infoxicator:private-pod:talk/);
});

test('Gemini REST request scopes speaker config, hides the key from the URL and wraps PCM', async () => {
  const chapter = { title: 'Discussion', script: 'Sam [curious]: Why?\nMarco: Here is why.', ...defaults };
  const fetcher = async (url, options) => {
    assert.ok(url.endsWith('/models/gemini-3.8-flash-tts:generateContent'));
    assert.ok(!url.includes('fake-api-key'));
    assert.equal(options.headers['x-goog-api-key'], 'fake-api-key');
    const payload = JSON.parse(options.body);
    assert.deepEqual(payload.generationConfig.responseModalities, ['AUDIO']);
    const { speakerVoiceConfigs } = payload.generationConfig.speechConfig.multiSpeakerVoiceConfig;
    assert.deepEqual(speakerVoiceConfigs.map(({ speaker }) => speaker), ['Sam', 'Marco']);
    assert.deepEqual(payload.contents[0].parts, [
      { text: 'Why?', speechMetadata: { speaker: 'Sam', style: 'Relaxed Delivery tone: curious.' } },
      { text: 'Here is why.', speechMetadata: { speaker: 'Marco', style: 'Relaxed' } },
    ]);
    return Response.json({ candidates: [{ content: { parts: [{
      inlineData: { mimeType: 'audio/L16;codec=pcm;rate=24000', data: Buffer.from([1, 0, 2, 0]).toString('base64') },
    }] } }] });
  };
  const options = { model: 'gemini-3.8-flash-tts', apiKey: 'fake-api-key', fetcher };
  const wav = await geminiAudio(chapter, options);
  assert.equal(wav.subarray(0, 4).toString(), 'RIFF');
  assert.equal(wav.readUInt32LE(24), 24000);
  assert.equal(wav.readUInt16LE(22), 1);
  assert.deepEqual([...wav.subarray(44)], [1, 0, 2, 0]);
  const solo = geminiPayload({ ...chapter, cast: { Sam: 'Charon' }, script: 'Sam: Hi.' });
  assert.deepEqual(solo.generationConfig.speechConfig, { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Charon' } } });
  assert.equal(
    applyPronunciations('Welcome to the Infoxicator show on infoxication.', { infoxicator: 'Infox-icator', infoxication: 'infox-ication' }),
    'Welcome to the Infox-icator show on infox-ication.',
  );
  const formattedNotes = formatShowNotes('## Your Day & Radar\n- Mild morning.', [
    { category: 'Tweets & Threads', label: 'Deepnote benchmark', url: 'https://x.com/i/trending/2135406727067566123', note: '6.8% accurate' },
    { category: 'Tweets & Threads', label: 'Duplicate ignored', url: 'https://x.com/i/trending/2135406727067566123' },
    { category: 'Bad', label: 'Unsafe', url: 'javascript:alert(1)' },
  ]);
  assert.match(formattedNotes, /## Links & Things to Check Out/);
  assert.match(formattedNotes, /\[Deepnote benchmark\]\(https:\/\/x\.com\/i\/trending\/2135406727067566123\) — 6\.8% accurate/);
  assert.doesNotMatch(formattedNotes, /Duplicate ignored|javascript:/);
  await assert.rejects(geminiAudio(chapter, {
    ...options, fetcher: async () => new Response('fake-api-key', { status: 403 }),
  }), { message: 'Gemini TTS returned HTTP 403 for "Discussion" (model gemini-3.8-flash-tts).' });
});

test('briefing sources preserve order and distinguish failed adapters from empty results', async () => {
  const sources = [
    { id: 'first', async collect({ date, timeZone }) {
      assert.equal(date, '2026-12-15');
      assert.equal(timeZone, 'Europe/London');
      return [{ title: 'Update', text: 'New details.' }];
    } },
    { id: 'second', async collect() { throw new Error('Provider timed out'); } },
    { id: 'third', async collect() { return []; } },
  ];
  const results = await collectBriefings(sources, { date: '2026-12-15' });
  assert.deepEqual(results.map(({ source, status, items }) => [source, status, items.length]),
    [['first', 'ok', 1], ['second', 'failed', 0], ['third', 'ok', 0]]);
  await assert.rejects(collectBriefings(sources, { date: '2026-02-31' }), /briefing date/);
});
