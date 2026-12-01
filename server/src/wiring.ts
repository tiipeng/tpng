import { mailHooks } from "@avs/mail";
import { telegram } from "@avs/telegram";
import { config, messenger } from "./agents/ceo/settings.js";
import { status as ceoStatus } from "./agents/ceo/status.js";
import { companyText, statusLines } from "./agents/units/overview.js";
import { postDecision, posts } from "./agents/units/posts.js";
import { approvals, decideApproval } from "./agents/company/freedom.js";
import { outsideModel } from "./oversight/outside-view.js";
import { hqAddress, hqLinkText } from "./hq/auth.js";
import { hqAccess, tailnet } from "./hq/tailnet.js";

/** Connects the packages to the company: what the bot and the mail module ask the rest of the shell. */
export function wire(): void {
  telegram.handlers = {
    statusLines: () => [ceoStatus(), ...statusLines()],
    linkText: () => hqLinkText(),
    companyText: () => companyText(),
    hasPost: (nr) => String(nr) in posts(),
    postDecision: (nr, ok, rest) => postDecision(nr, ok, rest),
    approvalDecision: async (nr, ok) => (nr in approvals() ? decideApproval(nr, ok) : null),
    ceoActive: () => Boolean(config().active),
  };
  let zentrale: string | null | undefined;
  messenger.zentrale = () => {
    if (zentrale === undefined) {
      const self = hqAccess() === "tailscale" ? tailnet.self() : null;
      zentrale = self ? `https://${self.dns}:${tailnet.port}` : hqAccess() === "tailscale" ? null : hqAddress();
    }
    return zentrale;
  };
  mailHooks.question = (prompt, blockMinutes) => outsideModel.question(prompt, { blockMinutes });
  mailHooks.persons = () => {
    try {
      // former names too: a mail an agent still signs with its old name loses that signature as well
      return Object.values(config().units ?? {}).flatMap((v) => (typeof v === "object" && v.person ? [v.person, ...(v.former_names ?? [])] : []));
    } catch {
      return [];
    }
  };
  mailHooks.studio = () => {
    try {
      return config().studio ?? "";
    } catch {
      return "";
    }
  };
}
