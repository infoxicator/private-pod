import { runDailySchedule, type SchedulerEnv } from "./scheduler.ts";

interface Env extends SchedulerEnv {
  POD_BUCKET: R2Bucket;
  PODCAST_TOKEN?: string;
}

const encoder = new TextEncoder();
const tokenFormat = /^[a-f0-9]{64}$/;
const episodePath = /^episodes\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}\.(mp3|chapters\.json)$/;

export async function tokensMatch(candidate: string, secret: string): Promise<boolean> {
  const [actual, expected] = await Promise.all(
    [candidate, secret].map(async (value) =>
      new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value))),
    ),
  );
  let difference = actual.length ^ expected.length;
  for (let i = 0; i < expected.length; i++) difference |= actual[i] ^ expected[i];
  return difference === 0;
}

function headers(cache = "no-store"): Headers {
  return new Headers({
    "Cache-Control": "private, " + cache,
    "X-Robots-Tag": "noindex, nofollow, noarchive",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  });
}

function plain(request: Request, status: number, message: string): Response {
  const responseHeaders = headers();
  responseHeaders.set("Content-Type", "text/plain; charset=utf-8");
  return new Response(request.method === "HEAD" ? null : message, { status, headers: responseHeaders });
}

function route(key: string): { type: string; cache: string; audio?: boolean } | undefined {
  if (key === "feed.xml") return { type: "application/rss+xml; charset=utf-8", cache: "no-cache" };
  if (key === "cover.jpg") return { type: "image/jpeg", cache: "max-age=3600" };
  if (key === "cover.png") return { type: "image/png", cache: "max-age=3600" };
  if (!episodePath.test(key)) return undefined;
  if (key.endsWith(".mp3")) return { type: "audio/mpeg", cache: "max-age=86400", audio: true };
  return { type: "application/json+chapters; charset=utf-8", cache: "max-age=3600" };
}

export function parseRange(value: string, size: number): { offset: number; length: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value);
  if (!match || size === 0) return null;
  const [, start, end] = match;
  // Bound huge decimal inputs before converting them to offset/length.
  const limit = BigInt(size);
  if (!start) {
    if (!end || BigInt(end) === 0n) return null;
    const suffix = BigInt(end);
    const length = Number(suffix > limit ? limit : suffix);
    return { offset: size - length, length };
  }
  const offset = BigInt(start);
  const last = end ? BigInt(end) : limit - 1n;
  if (offset >= limit || last < offset) return null;
  return { offset: Number(offset), length: Number((last >= limit ? limit - 1n : last) - offset + 1n) };
}

function objectHeaders(responseHeaders: Headers, object: R2Object, length = object.size): void {
  responseHeaders.set("Content-Length", String(length));
  responseHeaders.set("ETag", object.httpEtag);
  responseHeaders.set("Last-Modified", object.uploaded.toUTCString());
}

async function handle(request: Request, env: Env): Promise<Response> {
  const { pathname } = new URL(request.url);
  const rawPath = /^https?:\/\/[^/?#]+(\/[^?#]*)/i.exec(request.url)?.[1];
  if (rawPath !== pathname) return plain(request, 404, "Not Found");
  if (pathname === "/robots.txt" && ["GET", "HEAD"].includes(request.method)) {
    return plain(request, 200, "User-agent: *\nDisallow: /\n");
  }

  const match = /^\/([^/]+)\/(.+)$/.exec(pathname);
  const secret = env.PODCAST_TOKEN;
  if (!match || !secret || !tokenFormat.test(secret)) return plain(request, 404, "Not Found");
  const [, token, key] = match;
  if (!(await tokensMatch(token, secret))) return plain(request, 404, "Not Found");
  const resource = route(key);
  if (!resource) return plain(request, 404, "Not Found");
  if (request.method !== "GET" && request.method !== "HEAD") {
    const response = plain(request, 405, "Method Not Allowed");
    response.headers.set("Allow", "GET, HEAD");
    return response;
  }

  const responseHeaders = headers(resource.cache);
  responseHeaders.set("Content-Type", resource.type);
  if (resource.audio) responseHeaders.set("Accept-Ranges", "bytes");

  // Range is a GET request modifier. HEAD describes the complete object.
  const range = request.method === "GET" && resource.audio ? request.headers.get("Range") : null;
  if (request.method === "HEAD" || range !== null) {
    const info = await env.POD_BUCKET.head(key);
    if (!info) return plain(request, 404, "Not Found");
    if (request.method === "HEAD") {
      objectHeaders(responseHeaders, info);
      return new Response(null, { headers: responseHeaders });
    }
    const ifRange = request.headers.get("If-Range");
    const rangeMatches = ifRange === null || ifRange === info.httpEtag || ifRange === info.uploaded.toUTCString();
    if (range !== null && rangeMatches) {
      const bounds = parseRange(range, info.size);
      if (!bounds) {
        responseHeaders.set("Cache-Control", "private, no-store");
        objectHeaders(responseHeaders, info, 0);
        responseHeaders.set("Content-Range", "bytes */" + info.size);
        return new Response(null, { status: 416, headers: responseHeaders });
      }
      const object = await env.POD_BUCKET.get(key, { range: bounds, onlyIf: { etagMatches: info.etag } });
      if (!object) return plain(request, 404, "Not Found");
      if ("body" in object) {
        objectHeaders(responseHeaders, object, bounds.length);
        responseHeaders.set("Content-Range", `bytes ${bounds.offset}-${bounds.offset + bounds.length - 1}/${info.size}`);
        return new Response(object.body, { status: 206, headers: responseHeaders });
      }
      // The object changed between head and get. Fall back to a complete response.
    }
  }

  const object = await env.POD_BUCKET.get(key);
  if (!object) return plain(request, 404, "Not Found");
  objectHeaders(responseHeaders, object);
  return new Response(object.body, { headers: responseHeaders });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await handle(request, env);
    } catch {
      return plain(request, 503, "Service Unavailable");
    }
  },
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      runDailySchedule(env).then((result) => {
        // Log only fixed redacted operational fields (never tokens, titles, notes, or links).
        console.log(JSON.stringify({
          event: "daily_scheduler",
          date: result.date,
          action: result.action,
          reason: result.reason,
          ...(result.runId !== undefined ? { runId: result.runId } : {}),
          ...(result.attempts !== undefined ? { attempts: result.attempts } : {}),
          ...(result.alertSent ? { alertSent: result.alertSent } : {}),
          ...(result.kodyStatus ? { kodyStatus: result.kodyStatus } : {}),
        }));
      }),
    );
  },
};
