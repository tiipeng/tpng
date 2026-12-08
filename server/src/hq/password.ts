import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import { credentials, paths, readJson, writeJson } from "@avs/core";

/**
 * HQ's password for this Mac itself (the founder's other devices come in through Tailscale). Only a scrypt
 * fingerprint is kept, in the vault, which agents cannot use. Five wrong tries lock it for fifteen minutes. A
 * session is a random token in the cookie; only its hash is kept, so reading the state gives nobody a session.
 */

export const passwordSettings = { tries: 5, lockMinutes: 15, sessionDays: 30, minLength: 12 };

const N = 1 << 15;
const KEY = "hq-password";

/** The stored form: scrypt$N$salt$hash. */
export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 32, { N, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${N}$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [kind, n, salt, hash] = stored.split("$");
  if (kind !== "scrypt" || !salt || !hash) return false;
  const want = Buffer.from(hash, "base64");
  const got = scryptSync(password, Buffer.from(salt, "base64"), want.length, { N: Number(n), r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return got.length === want.length && timingSafeEqual(got, want);
}

/** Where the fingerprint lives; tests replace it. */
export const passwordStore = {
  get: (): string | null => credentials.get(KEY),
  set: (value: string): boolean => credentials.store(KEY, value),
};

const file = () => join(paths.state, "hq_login.json");
interface LoginState {
  failures?: number;
  locked_until?: number;
  sessions?: Record<string, number>;
}
const read = () => readJson<LoginState>(file(), {});
const sha = (token: string) => createHash("sha256").update(token).digest("hex");

/** Minutes until the next try is allowed, 0 if now. */
export function lockedMinutes(): number {
  const until = read().locked_until ?? 0;
  return until > Date.now() ? Math.ceil((until - Date.now()) / 60_000) : 0;
}

/** Checks a password; returns a new session token, "locked", "unset" or "wrong". */
export function signIn(password: string): string {
  const st = read();
  if (lockedMinutes()) return "locked";
  const stored = passwordStore.get();
  if (!stored) return "unset";
  if (!verifyPassword(String(password ?? ""), stored)) {
    st.failures = (st.failures ?? 0) + 1;
    if (st.failures >= passwordSettings.tries) {
      st.locked_until = Date.now() + passwordSettings.lockMinutes * 60_000;
      st.failures = 0;
    }
    writeJson(file(), st);
    return "wrong";
  }
  const token = randomBytes(32).toString("base64url");
  const now = Date.now();
  const sessions = Object.fromEntries(Object.entries(st.sessions ?? {}).filter(([, until]) => until > now));
  sessions[sha(token)] = now + passwordSettings.sessionDays * 86_400_000;
  writeJson(file(), { failures: 0, sessions });
  return token;
}

export function sessionValid(token: string | undefined): boolean {
  if (!token) return false;
  const until = read().sessions?.[sha(token)];
  return Boolean(until && until > Date.now());
}

/** Sets the password (from the terminal); false if it is too short or the vault refused. */
export function setPassword(password: string): boolean {
  if (password.length < passwordSettings.minLength) return false;
  const ok = passwordStore.set(hashPassword(password));
  if (ok) writeJson(file(), {}); // every old session ends
  return ok;
}

/** The page that asks for HQ's password, in the founder's language. */
export const passwordPage = (say: (text: string) => string): string => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>HQ</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#F5F5F7;color:#1D1D1F;
font:15px/1.4 -apple-system,BlinkMacSystemFont,system-ui,sans-serif}form{width:min(360px,calc(100% - 32px));display:flex;flex-direction:column;gap:12px}
h1{font-size:28px;margin:0}p{margin:0;color:#6E6E73}input{font:inherit;font-size:16px;padding:12px 14px;border:0;border-radius:12px;background:#fff}
button{font:inherit;font-weight:600;padding:12px;border:0;border-radius:999px;background:#0066CC;color:#fff}#msg{color:#FF3B30;min-height:1.4em}</style>
</head><body><form id="f"><h1>HQ</h1><p>${say("Enter the password for HQ.")}</p>
<input type="password" id="pw" autocomplete="current-password" placeholder="${say("Password")}" required autofocus>
<button type="submit">${say("Sign in")}</button><p id="msg"></p></form><script>
document.getElementById('f').onsubmit = async (e) => {
  e.preventDefault();
  const r = await fetch('/login', { method: 'POST', headers: { 'X-HQ': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: document.getElementById('pw').value }) });
  if (r.ok) { location.href = '/'; return; }
  document.getElementById('msg').textContent = await r.text();
};
</script></body></html>`;
