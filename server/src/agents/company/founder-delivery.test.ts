import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { logger, paths, readJson, writeJson } from "@avs/core";
import { ceoFiles } from "../ceo/settings.js";
import * as messages from "../units/messages.js";
import { addIdea, addProject, allIdeas, putIdea } from "../ideas.js";
import { channelPath, deliver, inboxPath, readInbox } from "../units/messages.js";
import { answerFounderTask, founderTasks } from "./founder-tasks.js";

const previous = { state: paths.state, config: ceoFiles.config };
let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "delivery-"));
  paths.state = folder;
  ceoFiles.config = join(paths.state, "company.json");
  writeJson(ceoFiles.config, { ...readJson(previous.config, {}), units: { sales: { active: true } } });
  vi.spyOn(logger, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(folder, { recursive: true, force: true });
  paths.state = previous.state;
  ceoFiles.config = previous.config;
});

it("keeps a project whose assessment reached the inbox before the channel log failed", () => {
  mkdirSync(channelPath());
  const add = () => addProject("Sample board", "Arrange cards", null, "test")[0];
  expect(add()).toBe("sample-board");
  expect(add()).toBeNull();
  expect(Object.keys(allIdeas())).toEqual(["sample-board"]);
  expect(readInbox("ceo").map((m) => m.text)).toEqual([expect.stringContaining("(id sample-board)")]);
  expect(logger.log).toHaveBeenCalledWith(expect.stringContaining("channel.jsonl"));
});

it("closes a task whose answer reached the unit before the channel log failed", () => {
  writeJson(join(paths.state, "founder_tasks.json"), { item: { status: "open", title: "Choose", who: "sales", done_when: "Chosen" } });
  mkdirSync(channelPath());
  const answer = () => answerFounderTask("item", true, "Selected", "cli");
  expect(answer()).toBe(true);
  expect(answer()).toBe(false);
  expect(founderTasks().item.status).toBe("done");
  expect(readInbox("sales").map((m) => m.text)).toEqual([expect.stringContaining("Selected")]);
  expect(logger.log).toHaveBeenCalledWith(expect.stringContaining("channel.jsonl"));
});

it("preserves normal delivery errors and still rejects a project if its inbox write fails", () => {
  mkdirSync(channelPath());
  expect(() => deliver("shell", "sales", "Test", true)).toThrow();
  mkdirSync(inboxPath("ceo"));
  expect(() => addProject("Sample board", "Arrange cards", null, "test")).toThrow();
  expect(allIdeas()).toEqual({});
  expect(logger.log).not.toHaveBeenCalled();
});

it("does not discard an unrelated idea received while an assessment failed", () => {
  vi.spyOn(messages, "deliver").mockImplementationOnce(() => {
    addIdea("research", { title: "Another project" }, "later");
    throw new Error("no room");
  });
  expect(() => addProject("Sample board", "Arrange cards", null, "test")).toThrow("no room");
  expect(Object.keys(allIdeas())).toEqual(["another-project"]);
});

it("does not roll back someone else's correction to the same idea", () => {
  vi.spyOn(messages, "deliver").mockImplementationOnce(() => {
    putIdea("sample-board", { idea: "New wording" });
    throw new Error("no room");
  });
  expect(() => addProject("Sample board", "Arrange cards", null, "test")).toThrow("no room");
  expect(allIdeas()["sample-board"]?.idea).toBe("New wording");
});
