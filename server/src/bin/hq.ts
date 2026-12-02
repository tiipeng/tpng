import { createServer } from "node:https";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { credentials, log, paths } from "@avs/core";
import { hqKey, hqSettings } from "../hq/auth.js";
import { hqApp } from "../hq/app.js";
import { keychain } from "../hq/keys.js";
import { reportNew } from "../hq/push.js";
import { hqAccess, hqLan, localNetwork, tailnet } from "../hq/tailnet.js";
import { wire } from "../wiring.js";

/**
 * The Zentrale's service. On 127.0.0.1 for the Cloudflare tunnel (with the sign-in link); when the installation chose
 * Tailscale (hq_access in instance.json), also with HTTPS on this Mac's Tailscale address, where Tailscale says who
 * asks, and with hq_lan also on this Mac's address in the local network, with the password. The certificate is renewed by
 * restarting once a day (launchd starts the service again).
 */
wire();
if (process.env.AVS_DEMO) {
  // the demo shows the Zentrale with an invented company: a key stays in memory, nothing reaches this Mac's keychain
  const demoKeys = new Set<string>();
  keychain.store = (service) => Boolean(demoKeys.add(service));
  keychain.exists = (service) => demoKeys.has(service);
  keychain.restartProjects = () => undefined;
  // nor does it read this Mac's credentials: the example company's names would find a real installation's keys
  Object.assign(credentials, { get: () => null, has: () => false, keychain: () => null, read: () => null, exists: () => false,
    store: () => false, storeAs: () => false });
}
if (!process.env.AVS_DEMO) {
  setInterval(() => {
    reportNew().catch((e: Error) => log(`Zentrale: notifications disturbed (${e.message})`)); // the page keeps running
  }, 60_000);
}
// only this machine, unless TPNG_HQ_HOST says otherwise: in a container, whose own port mapping decides who reaches it
serve({ fetch: hqApp().fetch, hostname: process.env.TPNG_HQ_HOST || "127.0.0.1", port: hqSettings.port });

if (hqAccess() === "tailscale") {
  const self = tailnet.self();
  const cert = self ? tailnet.cert(join(paths.state, "hq-tls"), self.dns) : null;
  if (!self || !cert) {
    log("Zentrale: Tailscale does not run or gives no certificate; only 127.0.0.1 for now");
    setTimeout(() => process.exit(1), 300_000); // launchd tries again
  } else {
    serve({ fetch: hqApp({ tailnet: true }).fetch, hostname: self.ip, port: tailnet.port, createServer,
      serverOptions: { cert: cert[0], key: cert[1] } });
    log(`Zentrale: https://${self.dns}:${tailnet.port} (Tailscale)`);
    const lan = hqLan() ? localNetwork.address() : null;
    if (lan) {
      // the same certificate: its name is the Tailscale name, so the browser asks once whether to trust the address
      serve({ fetch: hqApp({ lan: true }).fetch, hostname: lan, port: tailnet.port, createServer, serverOptions: { cert: cert[0], key: cert[1] } });
      log(`Zentrale in the local network: https://${lan}:${tailnet.port} (with the password)`);
    }
    setTimeout(() => process.exit(0), 86_400_000).unref(); // a fresh certificate tomorrow
  }
} else {
  hqKey.key();
}
