import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addMinutes, isoLocal } from "@avs/core";
import { postizApi, PostizError } from "@avs/social";
import { approvals, decideApproval, settleCutOff } from "../company/freedom.js";
import { translator } from "../../hq/translate.js";
import { de } from "../../hq/locales/de.js";
import { setUpCompany, type TestCompany } from "../../testing/company.js";
import { readInbox } from "./messages.js";
import { checkPosts, offerPost, postCheck, postDecision, posts, releaseScheduled, updatePost } from "./posts.js";
import { unitNow } from "./settings.js";

// The platform took the post and its answer never came. Nothing sends it again, and nobody asks the founder to post it by hand unseen.

let t: TestCompany;
let sent: string[];
let end: () => unknown;
const saved = { ...postizApi };
beforeEach(() => {
  t = setUpCompany(true);
  sent = [];
  end = () => { throw new PostizError("Postiz is not reachable (TimeoutError)", { cause: new DOMException("too long", "TimeoutError") }); };
  postizApi.call = async (method, path, body) => {
    if (path === "/integrations") return [{ id: "th1", identifier: "threads", profile: "examplestudio", disabled: false }];
    if (method !== "POST") return { posts: [{ id: "p1", state: "QUEUE" }] };
    sent.push((body as { posts: { value: { content: string }[] }[] }).posts[0].value[0].content);
    return end();
  };
});
afterEach(() => {
  Object.assign(postizApi, saved);
  t.restore();
});

const COPY = /here to copy/i;
const german = translator(de);
const offer = (post: "ask" | "self") => {
  t.config({ freedom: { mail: "ask", contact: "ask", post, publish: "ask" } });
  offerPost("marketing", { platform: "threads", text: "Hello." }, []);
  t.sent.length = 0;
};
const WAYS: [string, "ask" | "self", () => Promise<string>][] = [
  ["the CEO's yes", "self", () => postDecision("1", true, "", true)],
  ["the founder's yes by number", "ask", () => postDecision("1", true)],
  ["the founder's yes to the approval", "ask", () => decideApproval("1", true)],
];

describe.each(WAYS)("%s, and the answer got lost", (_, freedom, yes) => {
  it("leaves it unclear, says so once and never sends it again", async () => {
    offer(freedom);
    expect(await yes()).not.toMatch(COPY);
    expect(posts()["1"].status).toBe("unclear");
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]).toContain("Please look at the account before you post it by hand.");
    expect(t.sent[0]).not.toMatch(COPY);
    for (const who of ["marketing", "ceo"]) expect(readInbox(who).at(-1)!.text + readInbox(who).at(-2)?.text).toContain("Do not submit it again.");
    expect(await yes()).toContain("already been decided");
    updatePost("1", { sending: isoLocal(addMinutes(unitNow(), -60)) });
    settleCutOff();
    await releaseScheduled();
    postCheck.last = 0;
    await checkPosts();
    expect([sent, t.sent.length, posts()["1"].status]).toEqual([["Hello."], 1, "unclear"]);
  });

  it("a clear no still hands over the text to copy", async () => {
    end = () => { throw new PostizError("Postiz answers 400: not allowed"); };
    offer(freedom);
    expect((await yes()) + t.sent.join()).toMatch(COPY);
    expect(posts()["1"]).toMatchObject({ status: "approved" });
    expect(posts()["1"].sending).toBeUndefined();
  });
});

it("the approval of a lost post says so, and a second yes hears why it does not count", async () => {
  offer("ask");
  await decideApproval("1", true);
  expect(approvals()["1"]).toMatchObject({ status: "unclear", result: expect.stringContaining("nobody heard how it ended") });
  expect(await decideApproval("1", true)).toMatch(/^Approval f1 has already been decided\. Post 1 .+ nobody heard how it ended/);
});

it("a post still in the queue after half an hour is not to be posted by hand either", async () => {
  end = () => [{ postId: "p1" }];
  offer("self");
  await postDecision("1", true, "", true);
  updatePost("1", { handed_over: isoLocal(addMinutes(unitNow(), -31)) });
  postCheck.last = 0;
  await checkPosts();
  expect(posts()["1"].status).toBe("unclear");
  expect(t.sent[0]).toContain("please do not post it by hand");
  expect(t.sent[0]).not.toMatch(COPY);
});

it("both notices are German where the founder reads German", async () => {
  offer("self");
  await postDecision("1", true, "", true);
  const lost = german(t.told().at(-1)!).split("\n");
  expect(lost[0]).toBe("Für Beitrag 1 (threads) fehlt die Bestätigung.");
  expect(lost[1]).toMatch(/^Der Vorgang begann am .+ und war möglicherweise erfolgreich. tpng wiederholt ihn deshalb nicht\.$/);
  expect(lost[2]).toBe("Bitte schau im Konto nach, bevor du ihn von Hand postest.");
  for (const [why, own] of [["Postiz shows it as QUEUE", "Postiz zeigt ihn als QUEUE"], ["Postiz does not list it", "Postiz führt ihn nicht auf"]]) {
    expect(german(`Post 1 (threads) is not online after 30 minutes: ${why}. The shell reads its state itself for 24 more hours and reports when it goes `
      + "online or fails; nobody has to sign in to Postiz for it\nIt may still go online, so please do not post it by hand.")).toBe(
      `Beitrag 1 (threads) ist nach 30 Minuten nicht online: ${own}. tpng sieht noch 24 Stunden selbst nach und meldet, wenn er online geht oder `
      + "scheitert; niemand muss sich dafür bei Postiz anmelden.\nEr kann noch online gehen, bitte poste ihn nicht von Hand.");
  }
});
