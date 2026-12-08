import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { credentials, DEFAULT_PORTS, folder, instance, log, masterKeyFile, paths, readJson, secretsFolder, TOOL_FOLDERS, writeJson } from "@avs/core";
import { projectAddress } from "./projects.js";

/**
 * Servers of the company's projects. A project that has a file server.json in its last commit gets a running server:
 * the shell starts it, restarts it on every new commit and after a crash, and the project pages pass the requests
 * to https://<folder name>.<domain> on to it. One data folder <data>/<project> outside the project (the agents do not
 * write there) and this one manager, no service per product.
 *
 * server.json (committed by the project):
 *   {"command": ["python3", "server.py"], "cwd": "pilot",
 *    "env": {"APP_PORT": "{port}", "APP_DB": "{data}/app.sqlite3", "APP_ORIGIN": "{url}", "APP_PASSWORD": "{secret:admin}"}}
 * Always set: PORT, DATA_DIR, PUBLIC_URL, and TMPDIR inside the data folder. {secret:<name>} comes from the vault, but
 * only if the company has assigned this name to the project in instance.json (project_secrets); the project itself
 * cannot ask for other keys.
 *
 * Agents write a server's code, and the server answers the internet, so it runs in a sandbox (see serverSandbox).
 */

export const MANIFEST = "server.json";
export const CHECK_SECONDS = 20; // seconds between two looks at commit and server
const PAUSE = 30; // wait this long when the server ends again right after the start
/** The first project's port when instance.json names none (ports.project_servers_from). */
export const FIRST_PORT = DEFAULT_PORTS.project_servers_from;

export interface Manifest {
  command?: unknown[];
  cwd?: string;
  env?: Record<string, unknown>;
  errors?: string;
}

const say = (text: string) => log("Project servers: " + text);

export function commit(projectFolder: string): string {
  return spawnSync("git", ["-C", projectFolder, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();
}

/** server.json from the last commit, or null. Only what is committed counts, as for the project pages. */
export function manifest(projectFolder: string): Manifest | null {
  const p = spawnSync("git", ["-C", projectFolder, "cat-file", "blob", "HEAD:" + MANIFEST], { encoding: "utf8" });
  if (p.status) return null;
  let m: unknown;
  try {
    m = JSON.parse(p.stdout);
  } catch {
    return { errors: "server.json is not valid JSON" };
  }
  const value = m as Manifest;
  if (!m || typeof m !== "object" || Array.isArray(m) || !Array.isArray(value.command) || !value.command.length) {
    return { errors: 'server.json needs command as a list, for example ["python3", "server.py"]' };
  }
  return value;
}

const portsFile = () => join(paths.state, "project_ports.json");
const pidsFile = () => join(paths.state, "project_servers.json");

/** A fixed port per project, assigned the first time. */
export function port(name: string): number {
  const ports = readJson<Record<string, number>>(portsFile(), {});
  if (!(name in ports)) {
    ports[name] = Math.max(...Object.values(ports), instance.port("project_servers_from") - 1) + 1;
    writeJson(portsFile(), ports);
  }
  return ports[name];
}

/** Remembers which process is a project's server, so a restart of this service finds it again. */
function remember(name: string, pid: number | null): void {
  const pids = readJson<Record<string, number>>(pidsFile(), {});
  if (pid) pids[name] = pid;
  else delete pids[name];
  writeJson(pidsFile(), pids);
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};

const inside = (child: string, parent: string) => child === parent || child.startsWith(parent + sep);

/**
 * Ends a server of this project that survived a restart of the service. Only if the remembered process still runs and
 * works in this project folder: a reused process number is never hit.
 */
export async function cleanUp(name: string, projectFolder: string): Promise<boolean> {
  const pid = readJson<Record<string, number>>(pidsFile(), {})[name];
  if (!pid) return false;
  const p = spawnSync("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], { encoding: "utf8" });
  const cwd = (p.stdout ?? "").split("\n").find((z) => z.startsWith("n"))?.slice(1) ?? "";
  if (!cwd || !inside(real(cwd), real(projectFolder))) {
    remember(name, null);
    return false;
  }
  try {
    process.kill(pid, 15);
    for (let i = 0; i < 50 && alive(pid); i++) await new Promise((r) => setTimeout(r, 200));
    if (alive(pid)) process.kill(pid, 9);
  } catch {
    // already gone
  }
  remember(name, null);
  say(`${name}: old server ${pid} ended`);
  return true;
}

function data(name: string): string {
  const d = join(folder("data"), name);
  mkdirSync(d, { recursive: true });
  return d;
}

export type SecretSource = (name: string, key: string) => string;

/** Value from the vault for a project, only through the company's assignment. Never logged. */
export const projectSecret: SecretSource = (name, key) => {
  const service = instance.values.project_secrets?.[name]?.[key];
  if (!service) return "";
  return credentials.read(service) ?? "";
};

export function environment(name: string, m: Manifest, secret: SecretSource = projectSecret): Record<string, string> {
  const values: Record<string, string> = { port: String(port(name)), data: data(name), url: projectAddress(name) };
  const env: Record<string, string> = {};
  for (const k of ["PATH", "HOME", "LANG"]) if (process.env[k] !== undefined) env[k] = process.env[k] as string;
  const tmp = join(values.data, ".tmp"); // the sandbox lets the server write only in its data folder
  mkdirSync(tmp, { recursive: true });
  Object.assign(env, { PORT: values.port, DATA_DIR: values.data, PUBLIC_URL: values.url, TMPDIR: tmp });
  for (const [k, raw] of Object.entries(m.env ?? {})) {
    let v = String(raw);
    if (v.startsWith("{secret:") && v.endsWith("}")) {
      env[k] = secret(name, v.slice("{secret:".length, -1));
    } else {
      for (const [placeholder, value] of Object.entries(values)) v = v.replaceAll(`{${placeholder}}`, value);
      env[k] = v;
    }
  }
  return env;
}

const quote = (s: string) => JSON.stringify(s);

/**
 * The macOS sandbox profile of a project server. It may read its project, its data folder and the build tools' folders,
 * but nothing else in the user folder (keys, other projects, the company's memory); it writes only in its data folder;
 * it cannot use the keychain, start programs outside itself (launchctl, osascript, open, crontab), signal other processes
 * or connect to services on this Mac. It still answers on its port and reaches the internet. Its keys arrive in its
 * environment, so a server that is broken into loses only its own keys and data, never the Mac.
 */
export function serverProfile(project: string, dataDir: string, home = homedir()): string {
  const r = (p: string) => quote(real(p));
  const readable = [real(project), real(dataDir), ...TOOL_FOLDERS.map((t) => join(home, t))].map((p) => `(subpath ${quote(p)})`);
  return `(version 1)
(allow default)
(deny file-read-data (subpath ${r(home)}))
(allow file-read-data ${readable.join(" ")})
(deny file-write* (subpath "/"))
(allow file-write* (subpath ${r(dataDir)}) (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/dtracehelper") (subpath "/dev/fd"))
(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd") (global-name "com.apple.coreservices.appleevents") (global-name "com.apple.coreservices.launchservicesd"))
(deny process-exec ${["/usr/bin/security", "/bin/launchctl", "/usr/bin/osascript", "/usr/bin/open", "/usr/bin/sudo", "/usr/bin/crontab", "/usr/bin/at"].map((p) => `(literal "${p}")`).join(" ")})
(deny signal)
(allow signal (target same-sandbox))
(deny network-outbound (remote ip "localhost:*"))
`;
}

/**
 * The same limits on Linux, with bubblewrap: the system read only; the user folder, the installation (memory, other
 * projects, the vault) and the master key's folder hidden behind empty folders; back in are its project and the build
 * tools' folders read only and its data folder writable. Its own process namespace, so it cannot signal the shell; it
 * ends with the shell. Unlike on a Mac it can still connect to services on this machine (HQ asks for a sign-in).
 */
export function linuxSandbox(project: string, dataDir: string, home = homedir(), hidden = [paths.root, secretsFolder(), dirname(masterKeyFile())]): string[] {
  const args = ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp", "--unshare-pid", "--unshare-ipc",
    "--unshare-uts", "--die-with-parent", "--new-session"];
  const covered = [...new Set([home, ...hidden].filter(Boolean).map((p) => real(p)))];
  for (const p of covered) if (existsSync(p)) args.push("--tmpfs", p);
  for (const t of TOOL_FOLDERS.map((t) => join(home, t)).filter(existsSync)) args.push("--ro-bind", real(t), real(t));
  args.push("--ro-bind", real(project), real(project), "--bind", real(dataDir), real(dataDir));
  return args;
}

const BWRAP = ["/usr/bin/bwrap", "/bin/bwrap"];
let bwrapChecked: string | null | undefined;
/**
 * bubblewrap, if it can make its namespaces here; null otherwise (missing, or the host forbids user namespaces, like
 * Ubuntu 24.04 by default). Checked once.
 */
function workingBwrap(): string | null {
  if (bwrapChecked === undefined) {
    const tool = BWRAP.find(existsSync) ?? null;
    bwrapChecked = tool && spawnSync(tool, ["--ro-bind", "/", "/", "--unshare-pid", "true"], { timeout: 10_000 }).status === 0 ? tool : null;
  }
  return bwrapChecked;
}

/**
 * Wraps a server's command in its sandbox: sandbox-exec on a Mac, bubblewrap on Linux. Where neither works the server
 * does not start (null): code an agent wrote never answers the internet unsandboxed. Tests replace it.
 */
export const serverSandbox = {
  wrap(command: string[], project: string, dataDir: string): string[] | null {
    const tool = "/usr/bin/sandbox-exec";
    if (existsSync(tool)) return [tool, "-p", serverProfile(project, dataDir), ...command];
    const bwrap = workingBwrap();
    return bwrap ? [bwrap, ...linuxSandbox(project, dataDir), "--", ...command] : null;
  },
};

/** A running project server. */
export class Server {
  proc: ChildProcess | null = null;
  exited = false;
  exitCode: number | null = null;
  state: string | null = null;
  started = 0;
  port: number | null = null;
  /** The commit that could not start for want of a sandbox; it is not tried again until the next one. */
  unsandboxed: string | null = null;

  constructor(readonly name: string, readonly folder: string) {}

  running(): boolean {
    return this.proc !== null && !this.exited;
  }

  async start(m: Manifest, state: string, secret: SecretSource = projectSecret): Promise<void> {
    const cwd = real(join(this.folder, m.cwd ?? "."));
    if (!inside(cwd, real(this.folder))) {
      say(`${this.name}: cwd points out of the project, no start`);
      return;
    }
    this.port = port(this.name);
    await cleanUp(this.name, this.folder);
    const logFile = openSync(join(paths.logs, `project-${this.name}.log`), "a");
    const command = serverSandbox.wrap((m.command ?? []).map(String), this.folder, data(this.name));
    if (!command) {
      closeSync(logFile);
      if (this.unsandboxed !== state) say(`${this.name}: no sandbox on this system (bubblewrap is missing or the host forbids user namespaces), no start`);
      this.unsandboxed = state;
      return;
    }
    try {
      this.proc = spawn(command[0], command.slice(1), { cwd, env: environment(this.name, m, secret),
        stdio: ["ignore", logFile, logFile], detached: true });
    } finally {
      closeSync(logFile);
    }
    this.exited = false;
    this.exitCode = null;
    this.proc.on("exit", (code) => {
      this.exited = true;
      this.exitCode = code;
    });
    this.proc.on("error", () => {
      this.exited = true;
    });
    this.state = state;
    this.started = Date.now();
    remember(this.name, this.proc.pid ?? null);
    say(`${this.name} started at ${state.slice(0, 7)} on port ${this.port}`);
  }

  async stop(): Promise<void> {
    const proc = this.proc;
    if (!proc) return;
    if (!this.exited) {
      const ended = new Promise<void>((r) => proc.once("exit", () => r()));
      proc.kill("SIGTERM");
      const done = await Promise.race([ended.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 10_000))]);
      if (!done) {
        proc.kill("SIGKILL");
        await ended;
      }
    }
    this.proc = null;
    remember(this.name, null);
  }
}

/** project name → server */
export const SERVERS = new Map<string, Server>();

/**
 * One round: starts what should have a server, restarts on a new commit or crash, stops the rest.
 * projects: {name: folder}.
 */
export async function round(projectList: Record<string, string>, secret: SecretSource = projectSecret): Promise<void> {
  for (const name of [...SERVERS.keys()]) {
    if (!(name in projectList)) {
      await SERVERS.get(name)!.stop();
      SERVERS.delete(name);
    }
  }
  for (const [name, projectFolder] of Object.entries(projectList)) {
    const m = manifest(projectFolder);
    let s = SERVERS.get(name);
    if (!m || m.errors) {
      if (s) {
        say(`${name}: ${m ? m.errors : "no server.json any more"}, server stopped`);
        SERVERS.delete(name);
        await s.stop();
      }
      continue;
    }
    const state = commit(projectFolder);
    if (!s) {
      s = new Server(name, projectFolder);
      SERVERS.set(name, s);
    }
    if (s.running() && state !== s.state) {
      say(`${name}: new commit ${state.slice(0, 7)}, restart`);
      await s.stop();
    } else if (s.proc !== null && !s.running()) {
      say(`${name}: server ended with exit ${s.exitCode}`);
      s.proc = null;
      if (Date.now() - s.started < PAUSE * 1000) continue; // do not restart every second; the next round tries again
    }
    if (!s.running() && s.unsandboxed !== state) await s.start(m, state, secret);
  }
}

/** Port of a project's running server or null. */
export function target(name: string): number | null {
  const s = SERVERS.get(name);
  return s && s.running() ? s.port : null;
}

export async function stopAll(): Promise<void> {
  for (const [name, s] of [...SERVERS.entries()]) {
    SERVERS.delete(name);
    await s.stop();
  }
}

