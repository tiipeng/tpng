import { credentials } from "@avs/core";
import { passwordSettings, setPassword } from "@avs/server/hq/password";

/**
 * tpng password: the founder sets the Zentrale's password for this Mac, typed twice and never shown. Only its scrypt
 * fingerprint goes into the keychain; every earlier session ends.
 */

/** Reads a line without echoing it. */
export function readHidden(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const input = process.stdin;
    if (!input.isTTY) {
      reject(new Error("tpng password needs a terminal"));
      return;
    }
    process.stdout.write(prompt);
    input.setRawMode(true);
    input.resume();
    input.setEncoding("utf8");
    let text = "";
    const done = (value: string | null) => {
      input.setRawMode(false);
      input.pause();
      input.removeListener("data", onData);
      process.stdout.write("\n");
      if (value === null) reject(new Error("cancelled"));
      else resolve(value);
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") return done(text);
        if (ch === "\u0003") return done(null); // Ctrl+C
        if (ch === "\u007f" || ch === "\b") text = text.slice(0, -1);
        else if (ch >= " ") text += ch;
      }
    };
    input.on("data", onData);
  });
}

export async function passwordCommand(print: (line: string) => void, read = readHidden): Promise<number> {
  print(`The Zentrale's password for this Mac (at least ${passwordSettings.minLength} characters; use it nowhere else).`);
  const first = await read("Password: ");
  if (first.length < passwordSettings.minLength) {
    print(`Too short: at least ${passwordSettings.minLength} characters. Nothing changed.`);
    return 1;
  }
  if ((await read("Again: ")) !== first) {
    print("The two did not match. Nothing changed.");
    return 1;
  }
  if (!setPassword(first)) {
    print(`The keychain did not take it${credentials.storeError ? `: ${credentials.storeError}` : ""}. Nothing changed.`);
    return 1;
  }
  print("Saved. On this Mac the Zentrale now asks for this password; earlier sessions have ended.");
  return 0;
}
