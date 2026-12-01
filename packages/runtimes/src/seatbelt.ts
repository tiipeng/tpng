import { existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";

/**
 * A macOS sandbox profile (sandbox-exec) for a runtime that has no sandbox of its own for its commands: the whole
 * program runs inside it. It may read everything except the closed paths, write only in the given folders, the
 * temporary folders and the terminal devices, and never reach the keychain. The network stays open.
 */

const real = (p: string): string => {
  try {
    return existsSync(p) ? realpathSync(p) : p;
  } catch {
    return p;
  }
};
const quoted = (p: string): string => JSON.stringify(real(p));

export function seatbeltProfile(write: string[], closed: string[]): string {
  const writable = [...new Set([...write, tmpdir(), "/private/tmp", "/private/var/folders"].filter(Boolean).map(quoted))];
  const lines = [
    "(version 1)",
    "(allow default)",
    "(deny file-write*)",
    `(allow file-write* ${writable.map((p) => `(subpath ${p})`).join(" ")})`,
    '(allow file-write* (literal "/dev/null") (literal "/dev/zero") (literal "/dev/dtracehelper") (regex #"^/dev/(fd/|tty|ptmx|ttys)"))',
    // the keychain belongs to the shell; the runtime keeps its own sign-in in a file
    '(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd"))',
  ];
  const deny = [...new Set(closed.filter(Boolean).map(quoted))];
  if (deny.length) lines.push(`(deny file-read* ${deny.map((p) => `(subpath ${p})`).join(" ")})`);
  return lines.join("\n") + "\n";
}

export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";
