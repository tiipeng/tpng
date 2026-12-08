import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { findProgram, instance, paths } from "@avs/core";

/**
 * HQ in the founder's Tailscale network instead of on the internet. It listens with its own HTTPS address on
 * this Mac's Tailscale address (plain HTTP where Tailscale gives the service no certificate, as on a Linux server
 * without root; the connection is encrypted by Tailscale anyway); who asks is told by Tailscale itself (whois on the connection's address), so there is
 * no link and no password. Only devices of the same Tailscale user get in, never this Mac itself (that is where the
 * agents run).
 */

export interface Self {
  dns: string;
  ip: string;
  /** All of this Mac's Tailscale addresses. */
  ips: string[];
  /** The stable node id. */
  node: string;
  login: string;
}

const run = (...args: string[]) => spawnSync(findProgram("tailscale"), args, { encoding: "utf8", timeout: 10_000 });

export const tailnet = {
  /** The port in the tailnet and the local network: the environment, otherwise instance.json (ports.hq_tailnet). */
  get port(): number {
    return Number(process.env.AVS_HQ_TAILNET_PORT || instance.port("hq_tailnet"));
  },
  /** This Mac in the tailnet, or null if Tailscale does not run. */
  self(): Self | null {
    const r = run("status", "--json");
    if (r.status !== 0) return null;
    try {
      const d = JSON.parse(r.stdout) as { BackendState?: string; Self?: { DNSName?: string; TailscaleIPs?: string[]; ID?: string; UserID?: number };
        User?: Record<string, { LoginName?: string }> };
      const s = d.Self;
      if (d.BackendState !== "Running" || !s?.DNSName || !s.TailscaleIPs?.length) return null;
      return { dns: s.DNSName.replace(/\.$/, ""), ip: s.TailscaleIPs.find((ip) => ip.includes(".")) ?? s.TailscaleIPs[0], ips: s.TailscaleIPs,
        node: String(s.ID ?? ""),
        login: d.User?.[String(s.UserID)]?.LoginName ?? "" };
    } catch {
      return null;
    }
  },
  /** Who is behind an address of the tailnet: [node id, login], or null. */
  whois(ip: string): [string, string] | null {
    const r = run("whois", "--json", ip);
    if (r.status !== 0) return null;
    try {
      // the stable id, as status names this Mac (the numeric ID is another number)
      const d = JSON.parse(r.stdout) as { Node?: { StableID?: string }; UserProfile?: { LoginName?: string } };
      return [String(d.Node?.StableID ?? ""), d.UserProfile?.LoginName ?? ""];
    } catch {
      return null;
    }
  },
  /** A certificate for the Mac's Tailscale name in dir, renewed after a week; [cert, key] or null. */
  cert(dir: string, dns: string): [string, string] | null {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const [cert, key] = [join(dir, "cert.pem"), join(dir, "key.pem")];
    const fresh = existsSync(cert) && Date.now() - statSync(cert).mtimeMs < 7 * 86_400_000;
    if (!fresh && run("cert", "--cert-file", cert, "--key-file", key, dns).status !== 0 && !existsSync(cert)) return null;
    return [readFileSync(cert, "utf8"), readFileSync(key, "utf8")];
  },
};

/** Where HQ keeps its Tailscale certificate. */
export const tlsFolder = (): string => join(paths.state, "hq-tls");

/** HQ's address in the tailnet: HTTP when HQ asked for a certificate and got none, otherwise HTTPS. */
export function tailnetAddress(self: Self): string {
  const plain = existsSync(tlsFolder()) && !existsSync(join(tlsFolder(), "cert.pem"));
  return `${plain ? "http" : "https"}://${self.dns}:${tailnet.port}`;
}

/** "tailscale" when instance.json says so (hq_access), otherwise the sign-in link. */
export const hqAccess = (): "tailscale" | "link" => ((instance.values as { hq_access?: string }).hq_access === "tailscale" ? "tailscale" : "link");

/** Is the request from this Mac itself (where the agents run)? */
export function fromSelf(address: string, self: Self | null): boolean {
  const ip = address.replace(/^::ffff:/, "");
  return Boolean(self && (self.ips.includes(ip) || ip.startsWith("127.") || ip === "::1"));
}

const seen = new Map<string, [boolean, number]>();

/** May this address in the tailnet use HQ? A device of the same user, not this Mac. Cached for five minutes. */
export function tailnetAllowed(address: string, self: Self | null = tailnet.self()): boolean {
  const ip = address.replace(/^::ffff:/, "");
  // never this Mac itself, by its addresses and by its node: that is where the agents run
  if (!self || !ip || self.ips.includes(ip) || ip.startsWith("127.") || ip === "::1") return false;
  const cached = seen.get(ip);
  if (cached && Date.now() - cached[1] < 300_000) return cached[0];
  const who = tailnet.whois(ip);
  const ok = Boolean(who && who[0] !== "" && who[0] !== self.node && who[1] !== "" && who[1] === self.login);
  seen.set(ip, [ok, Date.now()]);
  return ok;
}

export const forgetTailnet = (): void => seen.clear();

/** Is HQ also open in the local network, with the password (hq_lan in instance.json)? */
export const hqLan = (): boolean => (instance.values as { hq_lan?: boolean }).hq_lan === true;

/** An address of a private local network (home or office), not Tailscale's 100.64/10 and not this Mac's loopback. */
export function inLocalNetwork(address: string): boolean {
  const ip = address.replace(/^::ffff:/, "").toLowerCase();
  if (/^(10\.|192\.168\.)/.test(ip)) return true;
  const b = /^172\.(\d+)\./.exec(ip);
  if (b && Number(b[1]) >= 16 && Number(b[1]) <= 31) return true;
  return /^(fe80:|fd|fc)/.test(ip) && !ip.startsWith("fd7a:115c:a1e0"); // Tailscale's own IPv6 range stays Tailscale
}

/** This Mac's address in the local network, or null; tests replace it. */
export const localNetwork = {
  address(): string | null {
    for (const list of Object.values(networkInterfaces())) {
      for (const a of list ?? []) if (a.family === "IPv4" && !a.internal && inLocalNetwork(a.address)) return a.address;
    }
    return null;
  },
};
