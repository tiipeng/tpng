import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { credentials, instance, paths } from "@avs/core";
import { channelLines, CLOUD_APP, CLOUD_URL, forgetChannels, LOCAL_URL, PostizError, safeAddress } from "@avs/social";

/**
 * tpng setup postiz: connects the company's Postiz for social media. Where it is (Postiz Cloud, Postiz on this Mac or
 * another address), its key straight into the keychain through macOS' own prompt (this command never sees it), and
 * which connected channel is the company's account per platform. Other accounts connected in Postiz are never used.
 */

type Edit = (values: Record<string, unknown>) => void;

function editInstance(change: Edit): void {
  const file = join(paths.config, "instance.json");
  const values = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  change(values);
  writeFileSync(file, JSON.stringify(values, null, 2) + "\n");
  instance.reload();
  forgetChannels();
}

export async function setupPostiz(print: (s: string) => void = console.log): Promise<number> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ask = async (q: string, fallback = "") => (await rl.question(`${q}${fallback ? ` [${fallback}]` : ""}: `)).trim() || fallback;
  try {
    print(`Postiz for the company in ${paths.home}: the agents draft posts, the shell publishes them through Postiz.\n`);
    const current = instance.values.postiz?.url;
    const now = current === CLOUD_URL ? "cloud" : !current || current === LOCAL_URL ? "mac" : current;
    let url = "";
    for (;;) {
      const where = await ask("Where is your Postiz? cloud (Postiz Cloud, a paid plan), mac (Postiz on this Mac) or the address of its public API", now);
      url = where === "cloud" ? CLOUD_URL : where === "mac" ? LOCAL_URL : where.replace(/\/+$/, "");
      if (safeAddress(url)) break;
      print("  The address must start with https:// (or http:// on this Mac), for example https://postiz.example.com/api/public/v1");
    }
    let app = url === CLOUD_URL ? CLOUD_APP : await ask("Where you connect channels in Postiz, as a web address (empty: none)", instance.values.postiz?.app ?? "");
    if (app && !safeAddress(app)) {
      print("  Not a safe address; the Zentrale will not link to it.");
      app = "";
    }
    editInstance((v) => {
      v.postiz = { ...((v.postiz as object) ?? {}), url, ...(app ? { app } : {}) };
    });

    const had = Boolean(credentials.get("postiz"));
    if (!had || (await ask("A Postiz key is stored. Replace it? y/n", "n")) === "y") {
      print("In Postiz: Settings, Public API, copy the key. macOS now asks for it; it goes straight into the keychain.");
      const ok = spawnSync("security", ["add-generic-password", "-U", "-a", "avs", "-s", credentials.entry("postiz"), "-w"], { stdio: "inherit" }).status === 0;
      if (!ok) {
        print("The key was not stored. Run tpng setup postiz again.");
        return 1;
      }
    }

    let lines;
    try {
      lines = await channelLines(true);
    } catch (e) {
      if (!(e instanceof PostizError)) throw e;
      print(`Postiz does not answer: ${e.message}. Check the address and the key, then run tpng setup postiz again.`);
      return 1;
    }
    if (!lines.length) {
      print(`Postiz answers, but no channel is connected yet.${app ? ` Connect the company's accounts at ${app},` : " Connect the company's accounts in Postiz,"} then run tpng setup postiz again.`);
      return 0;
    }
    print("\nConnected in Postiz:");
    lines.forEach((l, i) => print(`  ${i + 1}. ${l.platform}: ${l.name}${l.profile && l.profile !== l.name ? ` (${l.profile})` : ""}`
      + `${l.supported ? "" : ", not posted there yet"}${l.disabled ? ", disabled in Postiz" : ""}`));
    print("Posts go only to the accounts you choose now; your private accounts stay untouched.\n");
    const chosen: Record<string, string> = {};
    for (const platform of [...new Set(lines.filter((l) => l.supported).map((l) => l.platform))]) {
      const options = lines.map((l, i) => [i + 1, l] as const).filter(([, l]) => l.platform === platform);
      const was = options.find(([, l]) => l.company);
      for (;;) {
        const pick = await ask(`Company account for ${platform}: ${options.map(([n]) => n).join(" or ")}, or none`, was ? String(was[0]) : "none");
        if (pick === "none") break;
        const hit = options.find(([n]) => String(n) === pick);
        if (hit) {
          chosen[platform] = hit[1].profile || hit[1].name;
          break;
        }
        print("  Please answer with one of the numbers or none.");
      }
    }
    editInstance((v) => {
      v.postiz_accounts = chosen;
    });
    print(Object.keys(chosen).length ? `\nDone: ${Object.entries(chosen).map(([p, a]) => `${p} → ${a}`).join(", ")}. Change it later in the Zentrale under Means.`
      : "\nNo company account chosen; nothing will be posted.");
    return 0;
  } finally {
    rl.close();
  }
}
