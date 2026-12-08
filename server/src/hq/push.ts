import { createCipheriv, createECDH, createPrivateKey, createSign, hkdfSync, randomBytes, type KeyObject } from "node:crypto";
import { join } from "node:path";
import { credentials, log, paths, readJson, writeJson } from "@avs/core";
import { inbox, outreach } from "@avs/mail";
import { config, founderWords, messenger } from "../agents/ceo/settings.js";
import { hqAddress } from "./auth.js";
import { answerable, answerTag } from "./mail-answer.js";
import { forYou, type ForYou } from "./views.js";

/** Notifications to the founder's phone (Web Push, RFC 8030/8291/8292): no outside service except the device's push service. */

const PUSH_HOSTS = /^(web\.push\.apple\.com|fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[\w.-]+\.notify\.windows\.com)$/;

export const pushFiles = {
  get file(): string {
    return file ?? join(paths.state, "hq_push.json");
  },
  set file(v: string) {
    file = v;
  },
};
let file: string | undefined;

export const b64 = (raw: Buffer): string => raw.toString("base64url");
export const unb64 = (text: string): Buffer => Buffer.from(text, "base64url");

export interface Subscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}
interface PushData {
  subscriptions: Subscription[];
  seen: string[] | null;
  /** After a notice by mail failed: not tried again before this time (ms). */
  retry_after?: number;
}

/** A P-256 key from its private value: the shape Node's crypto signs with. */
export function keyFromPrivate(privateValue: Buffer): { key: KeyObject; publicRaw: Buffer } {
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(privateValue);
  const publicRaw = ecdh.getPublicKey();
  const jwk = { kty: "EC", crv: "P-256", d: b64(privateValue), x: b64(publicRaw.subarray(1, 33)), y: b64(publicRaw.subarray(33, 65)) };
  return { key: createPrivateKey({ key: jwk, format: "jwk" }), publicRaw };
}

/** The private key for notifications (avs-hq-push). If it is missing, HQ creates it itself. */
export function pushKey(): { key: KeyObject; publicRaw: Buffer } {
  let value = credentials.get("hq-push");
  if (!value) {
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    value = b64(ecdh.getPrivateKey());
    if (!credentials.store("hq-push", value)) throw new Error("the notification key could not be stored");
  }
  return keyFromPrivate(unb64(value));
}

/** aes128gcm per RFC 8291: only the device with this subscription can read the notification. */
export function encryptPush(subscription: Subscription, content: Buffer): Buffer {
  const deviceKey = unb64(subscription.keys.p256dh);
  const auth = unb64(subscription.keys.auth);
  const ephemeral = createECDH("prime256v1");
  ephemeral.generateKeys();
  const ephemeralRaw = ephemeral.getPublicKey();
  const shared = ephemeral.computeSecret(deviceKey);
  const ikm = Buffer.from(hkdfSync("sha256", shared, auth, Buffer.concat([Buffer.from("WebPush: info\0"), deviceKey, ephemeralRaw]), 32));
  const salt = randomBytes(16);
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([content, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([ephemeralRaw.length]), ephemeralRaw, body]);
}

/** The VAPID header: a JWT for the push service, signed by HQ's key. */
export function vapid(endpoint: string, key: { key: KeyObject; publicRaw: Buffer }): string {
  const url = new URL(endpoint);
  const head = b64(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const body = b64(Buffer.from(JSON.stringify({ aud: `${url.protocol}//${url.host}`, exp: Math.trunc(Date.now() / 1000) + 12 * 3600,
    sub: hqAddress() })));
  const signature = createSign("SHA256").update(`${head}.${body}`).sign({ key: key.key, dsaEncoding: "ieee-p1363" });
  return `vapid t=${head}.${body}.${b64(signature)}, k=${b64(key.publicRaw)}`;
}

export const pushData = (): PushData => readJson<PushData>(pushFiles.file, { subscriptions: [], seen: null });

function validSubscription(s: unknown): s is Subscription {
  try {
    const sub = s as Subscription;
    const url = new URL(sub.endpoint);
    return url.protocol === "https:" && PUSH_HOSTS.test(url.hostname) && unb64(sub.keys.p256dh).length === 65 && unb64(sub.keys.auth).length === 16;
  } catch {
    return false;
  }
}

export function subscribe(s: unknown): boolean {
  if (!validSubscription(s)) return false;
  const d = pushData();
  d.subscriptions = [...d.subscriptions.filter((a) => a.endpoint !== s.endpoint), { endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh,
    auth: s.keys.auth } }];
  writeJson(pushFiles.file, d);
  return true;
}

/** Sending notifications; tests replace it. */
export const pushSender = {
  /** Sends a notification to all the founder's devices. Expired subscriptions are dropped. Returns the number of devices. */
  async sendOut(title: string, text: string): Promise<number> {
    const d = pushData();
    if (!d.subscriptions.length) return 0;
    const key = pushKey();
    const content = Buffer.from(JSON.stringify({ title, text }));
    const keep: Subscription[] = [];
    let ok = 0;
    for (const subscription of d.subscriptions) {
      try {
        const r = await fetch(subscription.endpoint, { method: "POST", body: encryptPush(subscription, content), signal: AbortSignal.timeout(15_000),
          headers: { TTL: "86400", Urgency: "normal", "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream",
            Authorization: vapid(subscription.endpoint, key) } });
        if (r.ok) {
          ok++;
          keep.push(subscription);
        } else {
          if (![404, 410].includes(r.status)) keep.push(subscription); // 404/410: the device ended the subscription
          log(`HQ: notification to ${new URL(subscription.endpoint).hostname} refused (${r.status})`);
        }
      } catch (e) {
        keep.push(subscription);
        log(`HQ: notification not delivered (${(e as Error).message})`);
      }
    }
    if (keep.length !== d.subscriptions.length) {
      const fresh = pushData();
      fresh.subscriptions = fresh.subscriptions.filter((a) => keep.some((k) => k.endpoint === a.endpoint));
      writeJson(pushFiles.file, fresh);
    }
    return ok;
  },
};

/** Does what waits for the founder come by mail? Only while nothing else reaches them: no phone took it and no Telegram bot. */
const noticesByMail = (): boolean => config().mail_notices !== false && !credentials.has("telegram-bot") && Boolean(inbox.connectedMailbox());

/** [subject, text] of the mail about what waits for the founder: enough to judge it, and the way to HQ. */
export function noticeMail(items: ForYou[]): [string, string] {
  const say = founderWords.say;
  const title = (f: ForYou) => (f.action && f.from ? `${f.from}: ${say(f.action)}` : f.title);
  const about = (f: ForYou) => (f.mail ? `${say(`Recipient: ${f.mail.to}`)}\n${f.mail.subject}\n\n${f.mail.text}` : f.short).slice(0, 3000);
  const link = messenger.zentrale();
  const a = items.length === 1 ? answerable(items[0].approval) : null;
  if (a) {
    const f = items[0];
    const theirs = Object.fromEntries(f.parts)["Their mail"];
    return [`${title(f).slice(0, 100)} ${answerTag(a)}`, [
      say("Answer Yes and it is sent. Answer No and it is not, with a reason if you like."),
      `${say(`Recipient: ${f.mail!.to}`)}\n${f.mail!.subject}\n\n${f.mail!.text}`,
      ...(theirs ? [`${say("Their mail")}:\n\n${theirs.slice(0, 3000)}`] : []),
      [say("To change the text, open HQ."), link].filter(Boolean).join("\n")].join("\n\n----------\n\n") + "\n"];
  }
  return [items.length === 1 ? title(items[0]) : say(`${items.length} things wait for you`),
    [...items.map((f) => [title(f), about(f)].filter(Boolean).join("\n\n")), [say("You decide in HQ. Nobody reads an answer to this mail."), link].filter(Boolean).join("\n")]
      .join("\n\n----------\n\n") + "\n"];
}

/** A notice to try the way by mail, from HQ's settings. */
export const probeMail = (): Promise<void> => outreach.sending.noticeToSelf(founderWords.say("This is how tpng tells you when something waits for you"),
  [founderWords.say("You decide in HQ. Nobody reads an answer to this mail."), messenger.zentrale()].filter(Boolean).join("\n") + "\n");

/** New requests to the founder as a notification; the very first time everything open counts as reported. */
export async function reportNew(): Promise<string[]> {
  // every approval counts by its number: they share a title ("Lena: Sending mails"), and each one needs the founder
  const open = forYou().map((f) => ({ key: f.approval ? `f${f.approval} ${f.title}` : f.title, title: f.title, item: f }));
  const d = pushData();
  if (d.seen === null || d.seen === undefined) {
    d.seen = open.map((f) => f.key);
    writeJson(pushFiles.file, d);
    return [];
  }
  if (Date.now() < (d.retry_after ?? 0)) return [];
  const fresh = open.filter((f) => !d.seen!.includes(f.key));
  if (fresh.length) {
    d.seen = [...d.seen, ...fresh.map((f) => f.key)].slice(-200);
    writeJson(pushFiles.file, d);
    let devices = 0;
    const told: typeof fresh = [];
    for (const f of fresh) devices += await pushSender.sendOut("For you", f.title);
    if (!devices && noticesByMail()) {
      try {
        // a mail that can be decided by answering comes alone, so the answer is clear
        const alone = fresh.filter((f) => answerable(f.item.approval));
        const rest = fresh.filter((f) => !alone.includes(f));
        for (const f of alone) {
          await outreach.sending.noticeToSelf(...noticeMail([f.item]));
          fresh.splice(fresh.indexOf(f), 1); // told, also when a later one fails
          told.push(f);
        }
        if (rest.length) await outreach.sending.noticeToSelf(...noticeMail(rest.map((f) => f.item)));
      } catch (e) {
        // it counts as not told yet and is tried again later, not every minute: a provider may lock a mailbox for that
        const again = pushData();
        const keys = fresh.map((f) => f.key);
        writeJson(pushFiles.file, { ...again, seen: again.seen!.filter((k) => !keys.includes(k)), retry_after: Date.now() + 15 * 60_000 });
        log(`HQ: notice by mail not sent (${(e as Error).message}); next try in 15 minutes`);
        return told.map((f) => f.title);
      }
    }
    fresh.unshift(...told);
  }
  return fresh.map((f) => f.title);
}
