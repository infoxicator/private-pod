import type { Chapter, Variation } from './scripts.ts';

/** Everything private to this server lives under mcp/, which the feed Worker never serves. */
export const keys = {
  script: (id: string) => `mcp/scripts/${id}.json`,
  renders: (id: string) => `mcp/renders/${id}/`,
  status: (id: string, name: string) => `mcp/renders/${id}/${name}/status.json`,
  plan: (id: string, name: string) => `mcp/renders/${id}/${name}/plan.json`,
  audio: (id: string, name: string) => `mcp/renders/${id}/${name}/episode.mp3`,
  voice: (hash: string) => `mcp/voices/${hash}.wav`,
};

/** What a render needs, fixed when it starts so later script edits cannot change it. */
export interface Plan {
  title: string;
  summary: string;
  notes: string;
  music: boolean;
  chapters: Chapter[];
  voices: string[];
}

export interface Episode {
  entry: {
    slug: string; title: string; summary: string; notes: string; duration: number; size: number; mediaHash: string;
    chapters: { title: string; startTime: number }[];
  };
  chapterJson: string;
}

export interface Status {
  variation: string;
  state: 'rendering' | 'ready' | 'failed';
  input: string;
  instance: string;
  voices: string[];
  usd?: number;
  reused_voices?: number;
  error?: string;
  episode?: Episode;
  settings: Omit<Variation, 'name'>;
}

export async function readJson<T>(bucket: R2Bucket, key: string): Promise<T | null> {
  const object = await bucket.get(key);
  return object ? object.json<T>() : null;
}

export async function writeJson(bucket: R2Bucket, key: string, value: unknown, onlyIf?: R2Conditional): Promise<R2Object | null> {
  return bucket.put(key, JSON.stringify(value), { httpMetadata: { contentType: 'application/json' }, onlyIf });
}

export async function exists(bucket: R2Bucket, key: string): Promise<boolean> {
  return await bucket.head(key) !== null;
}
