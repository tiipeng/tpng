import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { instance } from "@avs/core";
import { setUpCompany, type TestCompany } from "../testing/company.js";
import { hqApp } from "./app.js";
import { hqKey, hqLinkText } from "./auth.js";
import { passkeys } from "./passkeys.js";

// Passkeys for HQ on its internet address, with a made-up device: a key pair in the test plays Face ID.

const ORIGIN = "https://hq.example.org";
const RP = "hq.example.org";
const savedKey = { ...hqKey };
let t: TestCompany;

beforeEach(() => {
  t = setUpCompany(true);
  instance.values = { ...instance.values, hq_access: "link", hq_url: ORIGIN } as never;
  hqKey.key = () => "secret-123";
});
afterEach(() => {
  Object.assign(hqKey, savedKey);
  t.restore();
});

const b64 = (b: Buffer) => b.toString("base64url");
const sha = (s: Buffer | string) => createHash("sha256").update(s).digest();

/** The device's data: the address's hash, the flags (present and checked) and its counter. */
const deviceData = (count = 0, flags = 0x05, rp = RP) => {
  const n = Buffer.alloc(4);
  n.writeUInt32BE(count);
  return Buffer.concat([sha(rp), Buffer.from([flags]), n]);
};
const clientData = (type: string, challenge: string, origin = ORIGIN) => Buffer.from(JSON.stringify({ type, challenge, origin }));

async function call(path: string, body?: unknown, cookie?: string, head = true) {
  const headers: Record<string, string> = { "Content-Type": "application/json", "X-Forwarded-Proto": "https" };
  if (cookie) headers.Cookie = cookie;
  if (head) headers["X-HQ"] = "1";
  const r = await hqApp().request(path, { method: body === undefined ? "GET" : "POST", headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, cookie: r.headers.get("Set-Cookie"), text: await r.text() };
}

async function linkCookie(): Promise<string> {
  return (await call("/signin?t=secret-123")).cookie!.split(";")[0];
}

/** Adds a passkey from a signed-in device; its private key plays the device. */
async function addDevice(cookie: string, id = "device-1"): Promise<KeyObject> {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const o = JSON.parse((await call("/passkey/new", {}, cookie)).text) as { challenge: string; rp: { id: string } };
  expect(o.rp.id).toBe(RP);
  const r = await call("/passkey/add", { id, alg: -7, publicKey: b64(publicKey.export({ format: "der", type: "spki" })),
    clientDataJSON: b64(clientData("webauthn.create", o.challenge)), authenticatorData: b64(deviceData()) }, cookie);
  expect(r.status).toBe(204);
  return privateKey;
}

/** The device's answer to a sign-in challenge. */
async function answer(device: KeyObject, change: { id?: string; count?: number; flags?: number; origin?: string; type?: string; challenge?: string } = {}) {
  const o = JSON.parse((await call("/passkey/start", {})).text) as { challenge: string; rpId: string };
  const data = deviceData(change.count ?? 0, change.flags ?? 0x05);
  const client = clientData(change.type ?? "webauthn.get", change.challenge ?? o.challenge, change.origin ?? ORIGIN);
  return { id: change.id ?? "device-1", clientDataJSON: b64(client), authenticatorData: b64(data), signature: b64(sign("sha256", Buffer.concat([data, sha(client)]), device)) };
}

describe("passkeys for HQ", () => {
  it("a device signed in with the link adds a passkey, and the passkey then signs in another session", async () => {
    expect((await call("/")).text).not.toContain("Sign in with passkey");
    const device = await addDevice(await linkCookie());
    expect(passkeys()).toHaveLength(1);
    expect((await call("/")).text).toContain("Sign in with passkey");
    expect(hqLinkText()).toContain(`With your passkey just open ${ORIGIN}`);
    const r = await call("/passkey/signin", await answer(device));
    expect(r.status).toBe(204);
    expect(r.cookie).toContain("HttpOnly");
    expect(r.cookie).toContain("Secure");
    const signed = r.cookie!.split(";")[0];
    expect((await call("/situation", undefined, signed)).status).toBe(200);
    expect(JSON.parse((await call("/passkeys", undefined, signed)).text).keys[0]).toMatchObject({ id: "device-1", name: "Device" });
  });

  it("nothing but a fresh, matching answer from the device signs in", async () => {
    const device = await addDevice(await linkCookie());
    const other = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey;
    const bad = [
      await answer(other), // another key
      await answer(device, { id: "unknown" }),
      await answer(device, { origin: "https://evil.example.org" }), // a page elsewhere
      await answer(device, { type: "webauthn.create" }),
      await answer(device, { flags: 0x01 }), // the person was not checked
      await answer(device, { challenge: "made-up" }),
    ];
    for (const body of bad) expect((await call("/passkey/signin", body)).status).toBe(401);
    const good = await answer(device);
    expect((await call("/passkey/signin", good)).status).toBe(204);
    expect((await call("/passkey/signin", good)).status).toBe(401); // a challenge counts once
    expect((await call("/passkey/signin", await answer(device), undefined, false)).status).toBe(403); // not from HQ's page
  });

  it("a counting device must count up", async () => {
    const device = await addDevice(await linkCookie());
    expect((await call("/passkey/signin", await answer(device, { count: 5 }))).status).toBe(204);
    expect((await call("/passkey/signin", await answer(device, { count: 5 }))).status).toBe(401);
    expect((await call("/passkey/signin", await answer(device, { count: 6 }))).status).toBe(204);
  });

  it("only a signed-in device adds or removes a passkey, and without an https address there are none", async () => {
    expect((await call("/passkey/new", {})).status).toBe(401);
    expect((await call("/passkey/add", { id: "x" })).status).toBe(401);
    expect((await call("/passkey/remove", { id: "x" })).status).toBe(401);
    const cookie = await linkCookie();
    await addDevice(cookie);
    expect((await call("/passkey/remove", { id: "device-1" }, cookie)).status).toBe(204);
    expect(passkeys()).toHaveLength(0);
    expect((await call("/passkey/start", {})).status).toBe(404); // no passkey left
    instance.values = { ...instance.values, hq_url: "http://hq.example.org" } as never;
    expect((await call("/passkey/new", {}, cookie)).status).toBe(404);
  });

  it("a passkey made for another address is not taken", async () => {
    const cookie = await linkCookie();
    const { publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const o = JSON.parse((await call("/passkey/new", {}, cookie)).text) as { challenge: string };
    const r = await call("/passkey/add", { id: "d", alg: -7, publicKey: b64(publicKey.export({ format: "der", type: "spki" })),
      clientDataJSON: b64(clientData("webauthn.create", o.challenge)), authenticatorData: b64(deviceData(0, 0x05, "evil.example.org")) }, cookie);
    expect(r.status).toBe(400);
    expect(passkeys()).toHaveLength(0);
  });
});
