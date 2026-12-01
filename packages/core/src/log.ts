import { isoLocal, now } from "./time.js";

/** The shell's log: one line per event on stdout, which the service writes into logs/. Replaceable in tests. */
export const logger = {
  log(message: string): void {
    process.stdout.write(`${isoLocal(now())} ${message}\n`);
  },
};

export const log = (message: string): void => logger.log(message);

const outages = new Map<string, { since: number; told: number }>();

/**
 * A failure that is usually a short network gap (Telegram, a mailbox): logged only once it has lasted quietMinutes,
 * then at most once an hour, so the log and the maintenance round see real outages, not every hiccup.
 */
export function outage(key: string, message: string, quietMinutes = 10, nowMs = Date.now()): void {
  const o = outages.get(key) ?? { since: nowMs, told: 0 };
  outages.set(key, o);
  if (nowMs - o.since < quietMinutes * 60_000 || (o.told && nowMs - o.told < 3_600_000)) return;
  o.told = nowMs;
  log(`${message} (for ${Math.round((nowMs - o.since) / 60_000)} min)`);
}

/** The service works again; says so if its outage was logged. */
export function outageOver(key: string, what: string, nowMs = Date.now()): void {
  const o = outages.get(key);
  if (!o) return;
  outages.delete(key);
  if (o.told) log(`${what} reachable again after ${Math.round((nowMs - o.since) / 60_000)} min`);
}
