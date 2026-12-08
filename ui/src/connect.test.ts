import { describe, expect, it } from "vitest";
import { needsToConnect } from "./connect.js";
import type { Connection, ConnectionsView } from "./types.js";

const person = (name: string, on: boolean) => ({ id: name.toLowerCase(), name, image: null, on, fixed: false });

function conn(id: string, group: Connection["group"], state: Connection["state"], people: string[], signin = false): Connection {
  return { id, group, name: id, line: "", account: null, state, note: null, disconnect: false, people: people.map((n) => person(n, true)),
    connect: signin ? { kind: "signin", provider: id.split("-")[1], name: id, app: true, callback: "/connect/callback" } : null,
    who: { kind: "field", field: group === "social" ? "posts" : "mails" }, freedom: [], recent: [] };
}

const view = (...connections: Connection[]): ConnectionsView => ({ connections, freedom: {}, notes: {} });

describe("what Today asks the founder to connect", () => {
  it("asks for Instagram and a mailbox when the team posts and answers mail without them", () => {
    const needs = needsToConnect(view(conn("social-instagram", "social", "missing", []), conn("mail-gmail", "mail", "missing", ["Ava"], true),
      conn("mail-microsoft", "mail", "missing", ["Ava"], true), conn("mail-studio", "mail", "on", ["Ava"])), "Sam");
    expect(needs.map((n) => [n.kind, n.names, n.ways.map((w) => w.id)])).toEqual([
      ["social", ["Sam"], ["social-instagram"]], ["mail", ["Ava"], ["mail-gmail", "mail-microsoft"]]]);
  });

  it("an AI employee for mails is asked for a mailbox and not for Instagram", () => {
    const v = view(conn("social-instagram", "social", "missing", []), conn("mail-gmail", "mail", "missing", [], true));
    expect(needsToConnect({ ...v, jobs: ["mails"] }, "Sam").map((n) => [n.kind, n.names])).toEqual([["mail", ["Sam"]]]);
    expect(needsToConnect({ ...v, jobs: ["social"] }, "Sam").map((n) => [n.kind, n.names])).toEqual([["social", ["Sam"]]]);
  });

  it("asks for nothing that is connected, and nothing nobody needs", () => {
    expect(needsToConnect(view(conn("social-instagram", "social", "missing", []), conn("social-threads", "social", "on", ["Ava"]),
      conn("mail-gmail", "mail", "missing", ["Ava"], true), conn("mail-microsoft", "mail", "on", ["Ava"], true)), "Sam")).toEqual([]);
    expect(needsToConnect(view(conn("social-instagram", "social", "missing", []), conn("mail-gmail", "mail", "missing", [], true)), null)).toEqual([]);
  });
});
