import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { credentials, instance } from "@avs/core";
import { hqAccess, tailnet } from "./tailnet.js";

/**
 * Sign-in to the Zentrale: a link the bot sends on /zentrale. The Zentrale puts the key for it into the keychain itself
 * (avs-hq); nobody has to know it, and it is never printed.
 */

/** The Zentrale's port on 127.0.0.1: the environment (the demo), otherwise instance.json (ports.hq), otherwise 8790. */
export const hqSettings = {
  get port(): number {
    return Number(process.env.AVS_HQ_PORT || process.env.AVS_ZENTRALE_PORT || instance.port("hq"));
  },
};

/** The key for the sign-in link; tests replace it. */
export const hqKey = {
  key(): string {
    if (process.env.AVS_HQ_KEY) return process.env.AVS_HQ_KEY; // the demo brings its own key and never touches the keychain
    let value = credentials.get("hq");
    if (!value) {
      value = randomBytes(32).toString("base64url");
      if (!credentials.store("hq", value)) throw new Error("the sign-in key could not be stored");
    }
    return value;
  },
};

export const tokenMark = (value: string): string => createHash("sha256").update("zentrale:" + value).digest("hex");

export function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export const hqAddress = (): string => instance.values.hq_url || `http://localhost:${hqSettings.port}`;

/** The answer to /zentrale in Telegram: the sign-in link. It only goes to the founder's chat. */
export function hqLinkText(): string {
  if (hqAccess() === "tailscale") {
    const self = tailnet.self();
    return self ? `Zentrale: https://${self.dns}:${tailnet.port}\nIt opens on your devices with Tailscale; no link or password needed.`
      : "The Zentrale is in your Tailscale network, but Tailscale does not run on the Mac right now.";
  }
  return `Zentrale: ${hqAddress()}/signin?t=${hqKey.key()}\nThe link signs in this device. Don't pass it on.`;
}

export const SIGN_IN = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="apple-mobile-web-app-capable" content="yes"><link rel="manifest" href="/manifest.json"><link rel="apple-touch-icon" href="/icon.jpg">
<title>Zentrale</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#F5F5F7;color:#1D1D1F;
font:15px/1.4 -apple-system,BlinkMacSystemFont,system-ui,sans-serif}form{width:min(360px,calc(100% - 32px));display:flex;flex-direction:column;
gap:12px}h1{font-size:28px;margin:0}p{margin:0;color:#6E6E73}input{font:inherit;font-size:16px;padding:12px 14px;border:0;border-radius:12px;
background:#fff}button{font:inherit;font-weight:600;padding:12px;border:0;border-radius:12px;background:#0071E3;color:#fff}</style></head>
<body><form id="f"><h1>Zentrale</h1><p>On this Mac: run <b>tpng zentrale</b> in the terminal. With Telegram: send /zentrale
to your bot and open the link. In the app from the home screen: copy the link and paste it here.</p><label for="l" style="position:absolute;left:-9999px">Sign-in link</label>
<input id="l" placeholder="Paste sign-in link" autocomplete="off"><button>Sign in</button></form><script>
document.getElementById('f').onsubmit=function(e){e.preventDefault();var v=document.getElementById('l').value.trim(),m=v.match(/[?&]t=([^&#\\s]+)/);
location.href='/signin?t='+encodeURIComponent(m?decodeURIComponent(m[1]):v);};</script></body></html>`;

export const SERVICE_WORKER = `self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (x) { d = {}; }
  e.waitUntil(self.registration.showNotification(d.title || 'Zentrale', { body: d.text || '', tag: d.text || 'zentrale', icon: '/icon.jpg' }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(clients.matchAll({ type: 'window' }).then((l) => l.length ? l[0].focus() : clients.openWindow('/#today')));
});
`;

export const MANIFEST = { name: "Zentrale", short_name: "Zentrale", start_url: "/", scope: "/", display: "standalone",
  background_color: "#F5F5F7", theme_color: "#F5F5F7", icons: [{ src: "/icon.jpg", sizes: "320x320", type: "image/jpeg" }] };
