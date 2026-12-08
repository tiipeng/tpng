import type { ChildProcess } from "node:child_process";
import type { Readable, Writable } from "node:stream";

/**
 * Talks to Chromium over two pipes (--remote-debugging-pipe) instead of a port: a port on this machine would be open to
 * every program on it, the agents' among them.
 */
export interface CdpEvent { method: string; params: Record<string, unknown>; sessionId?: string }

const ANSWER_MS = 15_000;

export class Cdp {
  private next = 1;
  private waiting = new Map<number, { ok: (r: Record<string, unknown>) => void; fail: (e: Error) => void; timer: NodeJS.Timeout }>();
  private rest = Buffer.alloc(0);
  closed = false;

  constructor(private proc: ChildProcess, private hear: (e: CdpEvent) => void, ended: (code: number | null) => void) {
    const end = (code: number | null) => {
      if (this.closed) return;
      this.closed = true;
      for (const w of this.waiting.values()) {
        clearTimeout(w.timer);
        w.fail(new Error("The browser closed."));
      }
      this.waiting.clear();
      ended(code);
    };
    proc.once("exit", end);
    proc.once("error", () => end(null));
    (proc.stdio[3] as Writable).on("error", () => undefined); // the browser went away; exit says so
    (proc.stdio[4] as Readable).on("data", (d: Buffer) => this.read(d));
  }

  private read(d: Buffer): void {
    this.rest = Buffer.concat([this.rest, d]);
    for (let at = this.rest.indexOf(0); at >= 0; at = this.rest.indexOf(0)) {
      const text = this.rest.subarray(0, at).toString("utf8");
      this.rest = this.rest.subarray(at + 1);
      const m = JSON.parse(text) as { id?: number; result?: Record<string, unknown>; error?: { message: string } } & CdpEvent;
      if (m.id === undefined) {
        this.hear(m);
        continue;
      }
      const w = this.waiting.get(m.id);
      if (!w) continue;
      this.waiting.delete(m.id);
      clearTimeout(w.timer);
      if (m.error) w.fail(new Error(m.error.message));
      else w.ok(m.result ?? {});
    }
  }

  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> {
    if (this.closed) return Promise.reject(new Error("The browser closed."));
    const id = this.next++;
    return new Promise<T>((ok, fail) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        fail(new Error("The browser does not answer."));
      }, ANSWER_MS);
      this.waiting.set(id, { ok: ok as (r: Record<string, unknown>) => void, fail, timer });
      (this.proc.stdio[3] as Writable).write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + "\0");
    });
  }
}
