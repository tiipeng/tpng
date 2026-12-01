// Times as the shell stores them: ISO 8601 in local time with the offset ("2026-01-02T03:04:05+01:00"), so that
// stored times compare correctly as strings within one installation.

/** The current time. A field of an object so tests can replace it. */
export const clock = { now: (): Date => new Date() };

export const now = (): Date => clock.now();

const pad = (n: number, width = 2) => String(Math.trunc(Math.abs(n))).padStart(width, "0");

function offset(d: Date): string {
  const minutes = -d.getTimezoneOffset();
  const sign = minutes >= 0 ? "+" : "-";
  return `${sign}${pad(Math.abs(minutes) / 60)}:${pad(Math.abs(minutes) % 60)}`;
}

/** ISO time in local time with offset, to the second or the minute. */
export function isoLocal(d: Date, timespec: "seconds" | "minutes" = "seconds"): string {
  const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const time = timespec === "minutes" ? `${pad(d.getHours())}:${pad(d.getMinutes())}`
    : `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  return `${date}T${time}${offset(d)}`;
}

/** ISO time in UTC with offset +00:00, to the second. */
export function isoUtc(d: Date): string {
  return d.toISOString().slice(0, 19) + "+00:00";
}

/** A stored ISO time; without offset it is local time. */
export function parseIso(value: string): Date {
  const v = value.trim().replace(" ", "T");
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const [y, m, d] = v.split("-").map(Number);
    return new Date(y, m - 1, d);
  }
  const d = new Date(/[zZ]|[+-]\d{2}:?\d{2}$/.test(v) ? v : localWithoutOffset(v));
  if (Number.isNaN(d.getTime())) throw new RangeError(`Invalid isoformat string: '${value}'`);
  return d;
}

function localWithoutOffset(v: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?$/.exec(v);
  if (!m) return "invalid";
  const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0), +((m[7] ?? "0").slice(0, 3).padEnd(3, "0")));
  return d.toISOString();
}

/** YYYY-MM-DD in local time. */
export function localDate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export const today = (): string => localDate(now());

/** strftime for the formats the shell uses: %Y %m %d %H %M %S, local time. */
export function strftime(d: Date, format: string): string {
  return format.replace(/%([YmdHMS%])/g, (_, c: string) => {
    switch (c) {
      case "Y": return String(d.getFullYear());
      case "m": return pad(d.getMonth() + 1);
      case "d": return pad(d.getDate());
      case "H": return pad(d.getHours());
      case "M": return pad(d.getMinutes());
      case "S": return pad(d.getSeconds());
      default: return "%";
    }
  });
}

export const addSeconds = (d: Date, seconds: number): Date => new Date(d.getTime() + seconds * 1000);
export const addMinutes = (d: Date, minutes: number): Date => addSeconds(d, minutes * 60);
export const addHours = (d: Date, hours: number): Date => addSeconds(d, hours * 3600);
export const addDays = (d: Date, days: number): Date => {
  const out = new Date(d);
  out.setDate(out.getDate() + days);
  return out;
};

/** Seconds from a to b. */
export const secondsBetween = (a: Date, b: Date): number => (b.getTime() - a.getTime()) / 1000;

export const sleep = (seconds: number): Promise<void> => new Promise((r) => setTimeout(r, seconds * 1000));
