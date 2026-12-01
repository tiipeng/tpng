import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, openSync } from "node:fs";

/** A running agent block: its own process group, output into files. */
export interface AgentProcess {
  pid: number;
  /** null while it runs, the exit code (or a negative signal number) afterwards. */
  exitCode(): number | null;
  /** Resolves with the exit code once the process has ended. */
  done: Promise<number | null>;
  child: ChildProcess;
}

const SIGNALS: Record<string, number> = { SIGINT: 2, SIGKILL: 9, SIGTERM: 15 };

/** Starts a command with stdin closed and stdout/stderr into files, in a new session like start_new_session. */
export function startAgent(cmd: string[], options: { cwd: string; env: Record<string, string>; stdout: string; stderr: string }): AgentProcess {
  const out = openSync(options.stdout, "w");
  const err = openSync(options.stderr, "w");
  let code: number | null = null;
  let ended = false;
  let child: ChildProcess;
  try {
    child = spawn(cmd[0], cmd.slice(1), { cwd: options.cwd, env: options.env, stdio: ["ignore", out, err], detached: true });
  } finally {
    closeSync(out);
    closeSync(err);
  }
  const done = new Promise<number | null>((resolve) => {
    child.on("error", () => {
      ended = true;
      code = 127;
      resolve(code);
    });
    child.on("exit", (c, signal) => {
      ended = true;
      code = c ?? (signal ? -(SIGNALS[signal] ?? 1) : null);
      resolve(code);
    });
  });
  return { pid: child.pid ?? -1, exitCode: () => (ended ? code : null), done, child };
}

const wait = (p: Promise<unknown>, seconds: number) =>
  Promise.race([p.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), seconds * 1000))]);

/** Like Ctrl+C: the runtime stops and saves the conversation; the next block resumes it. Then harder, as needed. */
export async function interrupt(proc: AgentProcess): Promise<void> {
  const steps: [NodeJS.Signals, number, boolean][] = [["SIGINT", 30, false], ["SIGTERM", 10, true], ["SIGKILL", 10, true]];
  for (const [signal, seconds, group] of steps) {
    if (proc.exitCode() !== null) return;
    try {
      process.kill(group ? -proc.pid : proc.pid, signal);
    } catch {
      return;
    }
    if (await wait(proc.done, seconds)) return;
  }
}

/** Ends a process group left over from a crashed service. */
export function killGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // already gone or not ours
  }
}
