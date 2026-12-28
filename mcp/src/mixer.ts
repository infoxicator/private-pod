import { DurableObject } from 'cloudflare:workers';
import type { Env } from './env.ts';

const port = 8080;
const idle = 2 * 60 * 1000;

/** Starts the FFmpeg container on demand and passes requests to it. One render, one container. */
export class Mixer extends DurableObject<Env> {
  private starting?: Promise<void>;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    if (ctx.container?.running) {
      ctx.blockConcurrencyWhile(() => ctx.container!.setInactivityTimeout(idle));
      this.observe();
    }
  }

  async fetch(request: Request): Promise<Response> {
    await (this.starting ??= this.start().finally(() => { this.starting = undefined; }));
    const { pathname } = new URL(request.url);
    return this.ctx.container!.getTcpPort(port).fetch(new Request(`http://mixer${pathname}`, request));
  }

  async stop(): Promise<void> {
    if (this.ctx.container?.running) await this.ctx.container.destroy();
  }

  private observe(): void {
    this.ctx.waitUntil(this.ctx.container!.monitor().catch(() => {}));
  }

  private async start(): Promise<void> {
    const container = this.ctx.container!;
    if (!container.running) {
      container.start({ image: container.images.mixer, instance: 'standard-2', enableInternet: false });
      this.observe();
      await container.setInactivityTimeout(idle);
    }
    for (let attempt = 0; attempt < 150; attempt++) {
      try {
        const response = await container.getTcpPort(port).fetch('http://mixer/health', { signal: AbortSignal.timeout(1000) });
        await response.body?.cancel();
        if (response.ok) return;
      } catch { /* not listening yet */ }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error('The audio mixer did not start.');
  }
}
