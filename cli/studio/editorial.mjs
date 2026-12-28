import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { root } from '../config.mjs';

export const hosts = ['Sophie', 'Claire', 'Mark'];
const speakerPattern = hosts.join('|');
const wordCount = (text) => text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)?.length ?? 0;

export function chapterTitle(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\x00-\x1f\x7f]+/g, ' ').trim()
    .replace(/^\[?\d{1,2}:\d{2}(?::\d{2})?(?:\s*[-–—]\s*\d{1,2}:\d{2}(?::\d{2})?)?\]?\s*[:–—-]?\s*/, '')
    .replace(new RegExp(`\\s*(?:[(:–—-]\\s*)(?:${speakerPattern})(?:\\s*(?:,|&|and|\\+)\\s*(?:${speakerPattern}))*\\s*\\)?$`, 'i'), '')
    .trim().slice(0, 66);
}

export async function showVoice(listener) {
  const source = await readFile(join(root, 'shows', 'daily', 'format.md'), 'utf8');
  const writingSection = source.split(/^## 4\..*$/m)[1]?.split(/^## 5\./m)[0]?.trim() ?? '';
  return [
    writingSection.replaceAll(/\bRuben\b/g, listener || 'the listener'),
    'Sophie is a warm, curious lead. Claire is sunny and instinctively practical. Mark is crisp, energetic and sceptical. Let those differences come through in how they respond to one another.',
    'Use the voice and pacing rules above with this episode’s own structure. Open with a cold open or a hook, then close with a proper sign-off. Have the host address the listener naturally when it fits.',
    'Choose the two or three things that matter most. Explain what happened and why it matters through a genuine exchange. Save secondary facts for the notes. Give each speaker turn its own line.',
  ].join('\n\n');
}

const cliches = /let['’]s (?:dive in|unpack this)|welcome back to another exciting episode|game[- ]changer|buckle up|without further ado|in today['’]s fast-paced world|double-edged sword/i;
const inlineSpeaker = new RegExp(`\\b(?:${speakerPattern})(?:\\s+\\[[^\\]]+\\])?:\\s`, 'i');
const lineSpeaker = /^([A-Za-z]+)(?:\s+\[([^\]]+)\])?:\s+(.+)$/;
const exactVersion = /\b(?:v?\d+\.\d+\.\d+(?:[-+][\w.]+)?|\d{4}-\d{2}-\d{2}|CVE-\d{4}-\d+)\b/i;
const sentenceSegmenter = new Intl.Segmenter('en-GB', { granularity: 'sentence' });

export function validateDialogue(draft, cast) {
  const issues = [];
  let spokenWords = 0;
  const segments = draft?.segments;
  if (!Array.isArray(segments) || segments.length < 2 || segments.length > 12) {
    return { issues: ['Use two to twelve titled segments.'], spokenWords };
  }
  for (const [index, segment] of segments.entries()) {
    const prefix = `Segment ${index + 1}`;
    const dialogue = typeof segment?.dialogue === 'string' ? segment.dialogue : '';
    const turns = dialogue.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const speakers = new Set();
    let offTarget = 0, sentenceCount = 0, cues = 0, numeric = 0, lastSpeaker, consecutive = 0, handoffs = 0;
    for (const [offset, line] of turns.entries()) {
      const match = lineSpeaker.exec(line);
      if (!match || !cast.includes(match[1])) {
        issues.push(`${prefix}, turn ${offset + 1}: put one approved speaker on each line.`);
        continue;
      }
      const [, speaker, cue, body] = match;
      if (inlineSpeaker.test(body)) issues.push(`${prefix}, turn ${offset + 1}: put one approved speaker on each line.`);
      if (cue) cues++;
      speakers.add(speaker);
      if (lastSpeaker && speaker !== lastSpeaker) handoffs++;
      consecutive = speaker === lastSpeaker ? consecutive + 1 : 1;
      lastSpeaker = speaker;
      if (cast.length > 1 && consecutive === 4 && index > 0 && index < segments.length - 1) {
        issues.push(`${prefix}: split the monologue with genuine speaker handoffs.`);
      }
      const sentences = [...sentenceSegmenter.segment(body)].map(({ segment }) => wordCount(segment)).filter(Boolean);
      const words = wordCount(body);
      spokenWords += words;
      sentenceCount += sentences.length;
      offTarget += sentences.filter((count) => count < 8 || count > 16).length;
      if (words > 48 || sentences.length > 3 || sentences.some((count) => count > 22)) {
        issues.push(`${prefix}, turn ${offset + 1}: use one to three short sentences, around eight to sixteen words each.`);
      }
      numeric += body.match(/\b\d+(?:[.,]\d+)*\b/g)?.length ?? 0;
      if (exactVersion.test(body) || /https?:\/\/|\s--[a-z][\w-]+\b/i.test(body)) {
        issues.push(`${prefix}: keep exact versions, ISO dates, links and syntax in the notes.`);
      }
      if (cliches.test(body)) issues.push(`${prefix}: remove stock podcast clichés.`);
    }
    if (!turns.length || !chapterTitle(segment?.title)) issues.push(`${prefix}: add a short title and spoken dialogue.`);
    if (index > 0 && index < segments.length - 1 && cast.length > 1 && (turns.length < 4 || speakers.size < 2 || handoffs < 2)) {
      issues.push(`${prefix}: give both hosts at least four turns between them.`);
    }
    if (sentenceCount >= 5 && offTarget / sentenceCount > 0.45) issues.push(`${prefix}: more sentences need to be eight to sixteen words long.`);
    if (numeric > Math.max(2, Math.ceil(turns.length / 3))) issues.push(`${prefix}: reduce number density and write key numbers as spoken words.`);
    if (cues > Math.max(2, Math.ceil(turns.length / 3))) issues.push(`${prefix}: use cues sparingly.`);
  }
  return { issues: [...new Set(issues)].slice(0, 18), spokenWords };
}
