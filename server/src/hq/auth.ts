import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { credentials, instance } from "@avs/core";
import { hqAccess, tailnet, tailnetAddress } from "./tailnet.js";
import { passkeys } from "./passkeys.js";

/**
 * Sign-in to HQ: a link the bot sends on /hq. HQ puts the key for it into the vault itself
 * (avs-hq); nobody has to know it, and it is never printed.
 */

/** HQ's port on 127.0.0.1: the environment (the demo), otherwise instance.json (ports.hq), otherwise 8790. */
export const hqSettings = {
  get port(): number {
    return Number(process.env.AVS_HQ_PORT || process.env.AVS_ZENTRALE_PORT || instance.port("hq"));
  },
};

/** The key for the sign-in link; tests replace it. */
export const hqKey = {
  key(): string {
    if (process.env.AVS_HQ_KEY) return process.env.AVS_HQ_KEY; // the demo brings its own key and never touches the vault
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

/** The answer to /hq in Telegram: the sign-in link. It only goes to the founder's chat. */
export function hqLinkText(): string {
  const withPasskey = passkeys().length ? `\nWith your passkey just open ${hqAddress()}.` : "";
  if (hqAccess() === "tailscale" && instance.values.hq_url) {
    const self = tailnet.self();
    return `HQ: ${hqAddress()}/signin?t=${hqKey.key()}\nThe link signs in this device. Don't pass it on.` + withPasskey
      + (self ? `\nOn your devices with Tailscale also ${tailnetAddress(self)}, without a link.` : "");
  }
  if (hqAccess() === "tailscale") {
    const self = tailnet.self();
    return self ? `HQ: ${tailnetAddress(self)}\nIt opens on your devices with Tailscale; no link or password needed.`
      : "HQ is in your Tailscale network, but Tailscale does not run on the Mac right now.";
  }
  return `HQ: ${hqAddress()}/signin?t=${hqKey.key()}\nThe link signs in this device. Don't pass it on.` + withPasskey;
}

/** The page for a device without a sign-in, in the founder's language: with a passkey first when HQ has one. The
 * challenge is fetched before the tap, because Safari only asks for Face ID straight from a tap. */
export const signInPage = (say: (text: string) => string, passkey = false): string => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="apple-mobile-web-app-capable" content="yes"><link rel="manifest" href="/manifest.json"><link rel="apple-touch-icon" href="/icon.jpg">
<title>HQ</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#F5F5F7;color:#1D1D1F;
font:15px/1.4 -apple-system,BlinkMacSystemFont,system-ui,sans-serif}form{width:min(360px,calc(100% - 32px));display:flex;flex-direction:column;
gap:12px}h1{font-size:28px;margin:0}p{margin:0;color:#6E6E73}input{font:inherit;font-size:16px;padding:12px 14px;border:0;border-radius:12px;
background:#fff}button{font:inherit;font-weight:600;padding:12px;border:0;border-radius:12px;background:#0071E3;color:#fff}
button.alt{background:#fff;color:#0071E3}#m{color:#B3261E;min-height:1.4em}
:root{color-scheme:light dark}@media (prefers-color-scheme:dark){body{background:#000;color:#F5F5F7}p{color:#98989D}
input{background:#1C1C1E;color:#F5F5F7}button.alt{background:#1C1C1E;color:#409CFF}#m{color:#FF6961}}</style></head>
<body><form id="f"><h1>HQ</h1>${passkey ? `<button type="button" id="pk">${say("Sign in with passkey")}</button><p id="m" role="status"></p>
<p>${say("Or with a sign-in link: send /hq to your Telegram bot, or type tpng hq in the terminal of the computer tpng runs on.")}</p>`
  : `<p>${say("This device is not signed in yet. Type tpng hq in the terminal of the computer tpng runs on, or send /hq to your Telegram bot. Open the link you get, or paste it here.")}</p>`}
<label for="l" style="position:absolute;left:-9999px">${say("Sign-in link")}</label><input id="l" placeholder="${say("Paste sign-in link")}" autocomplete="off"><button${passkey ? ' class="alt"' : ""}>${say("Sign in")}</button></form><script>
document.getElementById('f').onsubmit=function(e){e.preventDefault();var v=document.getElementById('l').value.trim(),m=v.match(/[?&]t=([^&#\\s]+)/);
location.href='/signin?t='+encodeURIComponent(m?decodeURIComponent(m[1]):v);};${passkey ? `
var o=null,pk=document.getElementById('pk'),msg=document.getElementById('m');
function u(s){s=s.replace(/-/g,'+').replace(/_/g,'/');var b=atob(s),a=new Uint8Array(b.length);for(var i=0;i<b.length;i++)a[i]=b.charCodeAt(i);return a.buffer;}
function e(x){var a=new Uint8Array(x),s='';for(var i=0;i<a.length;i++)s+=String.fromCharCode(a[i]);return btoa(s).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'');}
function load(){fetch('/passkey/start',{method:'POST',headers:{'X-HQ':'1'}}).then(function(r){return r.ok?r.json():null;}).then(function(x){o=x;});}
load();setInterval(load,240000);
pk.onclick=function(){if(!o||!window.PublicKeyCredential){msg.textContent=${JSON.stringify(say("Passkeys do not work in this browser. Use the link."))};return;}
var p=o;o=null;p.challenge=u(p.challenge);msg.textContent='';
navigator.credentials.get({publicKey:p}).then(function(c){return fetch('/passkey/signin',{method:'POST',headers:{'X-HQ':'1','Content-Type':'application/json'},
body:JSON.stringify({id:c.id,clientDataJSON:e(c.response.clientDataJSON),authenticatorData:e(c.response.authenticatorData),signature:e(c.response.signature)})});})
.then(function(r){if(r.ok)location.href='/';else throw 0;}).catch(function(){msg.textContent=${JSON.stringify(say("That did not work. Try again, or use the link."))};load();});};` : ""}</script></body></html>`;

export const SERVICE_WORKER = `self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (x) { d = {}; }
  e.waitUntil(self.registration.showNotification(d.title || 'HQ', { body: d.text || '', tag: d.text || 'zentrale', icon: '/icon.jpg' }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(clients.matchAll({ type: 'window' }).then((l) => l.length ? l[0].focus() : clients.openWindow('/#today')));
});
`;

export const MANIFEST = { name: "HQ", short_name: "HQ", start_url: "/", scope: "/", display: "standalone",
  background_color: "#F5F5F7", theme_color: "#F5F5F7", icons: [{ src: "/icon.jpg", sizes: "320x320", type: "image/jpeg" }] };
