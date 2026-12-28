import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider';
import type { Mixer } from './mixer.ts';
import type { RenderRequest } from './scripts.ts';

export interface Env {
  POD_BUCKET: R2Bucket;
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
  RENDERS: Workflow<RenderRequest>;
  MIXER: DurableObjectNamespace<Mixer>;
  PUBLIC_URL: string;
  MOCK_TTS: string;
  GEMINI_API_KEY: string;
  MCP_ACCESS_KEY: string;
}
