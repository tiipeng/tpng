import { afterEach, describe, expect, it } from "vitest";
import { credentials } from "@avs/core";
import { noneSignedIn, signIn } from "./fallback.js";

describe("a company whose AI is not signed in yet", () => {
  const get = credentials.get;
  afterEach(() => {
    credentials.get = get;
    Object.assign(signIn, { checkedAt: 0, none: false });
  });

  it("starts nothing until one is signed in; a company without own runtime homes is not affected", () => {
    credentials.get = () => null; // never this Mac's keychain
    const fresh = { runtimes: { codex: { home: "/nonexistent/agent/codex", login: "subscription" },
      claude: { home: "/nonexistent/agent/claude", login: "subscription" }, gemini: { home: "/nonexistent/agent/gemini", login: "subscription" } } };
    expect(noneSignedIn(fresh as never)).toBe(true);
    Object.assign(signIn, { checkedAt: 0, none: false });
    expect(noneSignedIn({})).toBe(false);
  });
});
