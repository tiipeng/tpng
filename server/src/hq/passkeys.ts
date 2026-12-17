import { createHash, createPublicKey, randomBytes, verify, type KeyObject } from "node:crypto";
import { join } from "node:path";
import { instance, paths, readJson, writeJson } from "@avs/core";

/**
 * Passkeys for HQ on its internet address (hq_url, https only): the founder adds one from a device that is already
 * signed in, and from then on signs in with Face ID, Touch ID or the device's PIN instead of the link. HQ keeps only
 * the public keys, so reading its state gives nobody a sign-in. Every challenge is random, used once and valid for
 * five minutes; the device must check the person (user verification), and the browser vouches for the address it
 * was on, so a page elsewhere cannot use a passkey for HQ.
 */

export const passkeySettings = { challengeMinutes: 5, max: 20, openChallenges: 200 };

export interface Passkey {
  id: string;
  /** The public key, SPKI DER in base64url. */
  key: string;
  /** COSE algorithm: -7 ES256 or -257 RS256. */
  alg: number;
  name: string;
  created: string;
  used?: string;
  count: number;
}

const ALGS = [-7, -257];
const file = () => join(paths.state, "hq_passkeys.json");
export const passkeys = (): Passkey[] => readJson<{ keys?: Passkey[] }>(file(), {}).keys ?? [];
const save = (keys: Passkey[]) => writeJson(file(), { keys });
const sha = (data: Buffer | string) => createHash("sha256").update(data).digest();
const unb64 = (s: unknown): Buffer | null => (typeof s === "string" && /^[A-Za-z0-9_-]{1,4096}$/.test(s) ? Buffer.from(s, "base64url") : null);

/** HQ's own internet address over https, which passkeys belong to; without one there are no passkeys. */
export function passkeyHome(): { origin: string; rpId: string } | null {
  const url = instance.values.hq_url;
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" ? { origin: u.origin, rpId: u.hostname } : null;
  } catch {
    return null;
  }
}

const open = new Map<string, { kind: "create" | "get"; until: number }>();

function challenge(kind: "create" | "get"): string {
  const now = Date.now();
  for (const [c, x] of open) if (x.until <= now) open.delete(c);
  // the sign-in page asks without being signed in: a flood only pushes out the oldest challenges
  while (open.size >= passkeySettings.openChallenges) open.delete(open.keys().next().value as string);
  const c = randomBytes(32).toString("base64url");
  open.set(c, { kind, until: now + passkeySettings.challengeMinutes * 60_000 });
  return c;
}

function take(c: string, kind: "create" | "get"): boolean {
  const x = open.get(c);
  open.delete(c);
  return Boolean(x && x.kind === kind && x.until > Date.now());
}

/** The browser's word on what it signed: the right kind, a challenge of ours and HQ's own address. */
function clientDataOk(raw: Buffer, kind: "create" | "get", origin: string): boolean {
  try {
    const d = JSON.parse(raw.toString("utf8")) as { type?: unknown; challenge?: unknown; origin?: unknown };
    return d.type === `webauthn.${kind}` && typeof d.challenge === "string" && take(d.challenge, kind) && d.origin === origin;
  } catch {
    return false;
  }
}

/** The device's data: made for HQ's address, with the person present and checked. */
function authenticatorOk(data: Buffer, rpId: string): boolean {
  return data.length >= 37 && data.subarray(0, 32).equals(sha(rpId)) && (data[32] & 0x01) !== 0 && (data[32] & 0x04) !== 0;
}

/** What the device is called in the list, from its browser's name. */
export function deviceName(agent = ""): string {
  for (const [hint, name] of [["iPhone", "iPhone"], ["iPad", "iPad"], ["Android", "Android"], ["Macintosh", "Mac"], ["Windows", "Windows"], ["Linux", "Linux"]]) {
    if (agent.includes(hint)) return name;
  }
  return "Device";
}

/** The options for adding a passkey on a signed-in device, or null without an internet address. */
export function creationOptions(): Record<string, unknown> | null {
  const home = passkeyHome();
  if (!home) return null;
  return {
    challenge: challenge("create"),
    rp: { id: home.rpId, name: "HQ" },
    // one user for every device: a device that syncs its passkeys keeps one for HQ, not one per try
    user: { id: sha("hq-founder:" + home.rpId).subarray(0, 16).toString("base64url"), name: "HQ", displayName: "HQ" },
    pubKeyCredParams: ALGS.map((alg) => ({ type: "public-key", alg })),
    authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "required" },
    attestation: "none",
    excludeCredentials: passkeys().map((k) => ({ type: "public-key", id: k.id })),
    timeout: 120_000,
  };
}

/** Adds the passkey a signed-in device made; "ok", or why not. */
export function addPasskey(body: Record<string, unknown>, agent?: string): "ok" | "invalid" | "full" | "unavailable" {
  const home = passkeyHome();
  if (!home) return "unavailable";
  const id = typeof body.id === "string" && /^[A-Za-z0-9_-]{1,1024}$/.test(body.id) ? body.id : null;
  const client = unb64(body.clientDataJSON);
  const data = unb64(body.authenticatorData);
  const der = unb64(body.publicKey);
  const alg = Number(body.alg);
  if (!id || !client || !data || !der || !ALGS.includes(alg)) return "invalid";
  if (!clientDataOk(client, "create", home.origin) || !authenticatorOk(data, home.rpId)) return "invalid";
  let key: KeyObject;
  try {
    key = createPublicKey({ key: der, format: "der", type: "spki" });
  } catch {
    return "invalid";
  }
  const fits = alg === -7 ? key.asymmetricKeyType === "ec" && key.asymmetricKeyDetails?.namedCurve === "prime256v1"
    : key.asymmetricKeyType === "rsa" && (key.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048;
  if (!fits) return "invalid";
  const keys = passkeys().filter((k) => k.id !== id);
  if (keys.length >= passkeySettings.max) return "full";
  keys.push({ id, key: der.toString("base64url"), alg, name: deviceName(agent), created: new Date().toISOString(), count: data.readUInt32BE(33) });
  save(keys);
  return "ok";
}

/** The options for signing in with a passkey, or null when HQ has none. */
export function signInOptions(): Record<string, unknown> | null {
  const home = passkeyHome();
  if (!home || !passkeys().length) return null;
  return { challenge: challenge("get"), rpId: home.rpId, userVerification: "required", timeout: 120_000 };
}

/** Checks a passkey's answer to one of HQ's challenges. */
export function passkeySignIn(body: Record<string, unknown>): boolean {
  const home = passkeyHome();
  if (!home) return false;
  const keys = passkeys();
  const k = keys.find((x) => x.id === body.id);
  const client = unb64(body.clientDataJSON);
  const data = unb64(body.authenticatorData);
  const signature = unb64(body.signature);
  if (!k || !client || !data || !signature) return false;
  if (!clientDataOk(client, "get", home.origin) || !authenticatorOk(data, home.rpId)) return false;
  let good: boolean;
  try {
    good = verify("sha256", Buffer.concat([data, sha(client)]), createPublicKey({ key: Buffer.from(k.key, "base64url"), format: "der", type: "spki" }), signature);
  } catch {
    return false;
  }
  if (!good) return false;
  // a device that counts its signatures must count up; a copy of the key would fall behind
  const count = data.readUInt32BE(33);
  if ((count || k.count) && count <= k.count) return false;
  k.count = count;
  k.used = new Date().toISOString();
  save(keys);
  return true;
}

export function removePasskey(id: unknown): boolean {
  const keys = passkeys();
  const rest = keys.filter((k) => k.id !== id);
  if (rest.length === keys.length) return false;
  save(rest);
  return true;
}

/** What HQ's settings show: whether passkeys work here, where, and the list without the keys. */
export function passkeysView(): { origin: string | null; keys: { id: string; name: string; created: string; used?: string }[] } {
  return { origin: passkeyHome()?.origin ?? null, keys: passkeys().map(({ id, name, created, used }) => ({ id, name, created, used })) };
}
