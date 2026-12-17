import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { de } from "../../../server/src/hq/locales/de.js";
import { App } from "../App.js";
import { TextSheet } from "../parts.js";
import { UiContext, type Sheet, type Ui } from "../state.js";
import type { ForYou, Person, ProjectView, Situation, UnitFile } from "../types.js";
import { ForYouItem, NeedsList, ProjectSheet } from "./Decisions.js";
import { PersonPage, Team } from "./Team.js";
import { Work } from "./Work.js";

// What the founder wrote while HQ did not confirm it: the text and whom it is for stay until HQ did, also in another view,
// and a late yes closes only what it is about. Rendered without a browser, with everything invented.

vi.mock("../toast.js", () => ({ toast: () => undefined })); // it needs a page

// a component runs without a browser: its state lives here, effects do not run
const hooks = vi.hoisted(() => ({ kept: [] as unknown[], at: 0, on: false }));
vi.mock("react", async (real) => {
  const react = await real<typeof import("react")>();
  return { ...react,
    useState: (first: unknown) => {
      if (!hooks.on) return react.useState(first);
      const i = hooks.at++;
      if (!(i in hooks.kept)) hooks.kept[i] = typeof first === "function" ? (first as () => unknown)() : first;
      return [hooks.kept[i], (v: unknown) => { hooks.kept[i] = typeof v === "function" ? (v as (now: unknown) => unknown)(hooks.kept[i]) : v; }];
    } };
});

const TEXT = "Tuesday suits me, please book the room.";
const card: ForYou = { title: "Name a day", short: "", since: "Today", parts: [], task: "t1", answerKey: "k1", version: "v1", from: "Lena" };
const person = (id: string, name: string) => ({ id, name, title: "", image: null, active: true, working: false, since: null });
const project = (first = "sales") => ({ name: "Candle course", folder: "/invented/course", phase: "building", deadlines: [], rank: 1, ranks: 1, notes: [],
  team: ["sales", "marketing"].sort((a) => (a === first ? -1 : 1)).map((id, i) => ({ id, n: 5 - i })) }) as unknown as ProjectView;

let sheet: Sheet | null;
let notes: Ui["notes"];
let sent: [string, Record<string, unknown>][];
let land: (ok: boolean) => void;
let situation: Situation;
beforeEach(() => {
  [sheet, notes, sent] = [null, {}, []];
  Object.assign(hooks, { kept: [], at: 0, on: false });
  situation = { for_you: [card], ideas: [], team: [person("ceo", "CEO"), person("sales", "Lena"), person("marketing", "Jonas")], projects: [project()], tasks: [], channel: [], channels: [], tracks: {},
    posts: [], comments: [] } as unknown as Situation;
  vi.stubGlobal("sessionStorage", { getItem: () => null, setItem() {}, removeItem() {} });
});
afterEach(() => vi.unstubAllGlobals());

const ui = (more: Partial<Ui> = {}): Ui => ({ situation, open: {}, files: {}, sheet, notes, refresh: async () => undefined, loadFile: async () => undefined,
  setSheet: (v: Parameters<Ui["setSheet"]>[0]) => { sheet = typeof v === "function" ? v(sheet) : v; },
  setNotes: (change: Parameters<Ui["setNotes"]>[0]) => { notes = change(notes); },
  post: (path: string, data: Record<string, unknown>) => { sent.push([path, data]); return new Promise<boolean>((r) => (land = r)); }, ...more }) as unknown as Ui;
const parts = (n: ReactNode): ReactElement[] => (Array.isArray(n) ? n.flatMap(parts)
  : isValidElement<{ children?: ReactNode }>(n) ? [n, ...parts(n.props.children)] : []);
/** Runs a component's body and returns what it is made of, without rendering what is beneath it. */
function made(body: () => ReactNode, value = ui()): ReactElement[] {
  let all: ReactNode;
  renderToStaticMarkup(createElement(UiContext.Provider, { value }, createElement(() => { all = body(); return null; })));
  return parts(all);
}
const html = (body: () => ReactNode) => renderToStaticMarkup(createElement(UiContext.Provider, { value: ui() }, createElement(body as () => ReactElement)));
const inside = (all: ReactElement[], name: string) => { const e = all.find((x) => typeof x.type === "function" && x.type.name === name)!; return () => (e.type as (p: unknown) => ReactNode)(e.props); };
/** Runs a body whose state is kept here; `first` is what its first states hold. */
const keeping = (body: () => ReactNode, first: unknown[] = []) => () => {
  Object.assign(hooks, { kept: hooks.kept.length ? hooks.kept : first, at: 0, on: true });
  try { return body(); } finally { hooks.on = false; }
};
const prop = <T>(e: ReactElement | undefined, name: string) => (e!.props as Record<string, T>)[name];
const submit = (all: ReactElement[]) => void prop<(e: unknown) => unknown>(all.find((e) => e.type === "form"), "onSubmit")({ preventDefault() {} });
const type = (all: ReactElement[], text: string) => prop<(e: unknown) => void>(all.find((e) => e.type === "textarea"), "onChange")({ target: { value: text } });
const settle = () => new Promise((r) => setTimeout(r, 5));

describe("a form", () => {
  const answer: Sheet = { kind: "done", id: "k1", version: "v1", text: TEXT, image: null };
  const unit = { id: "sales", name: "Lena", title: "Sales", weekly_goal: { goal: "", measured_by: "", by: "ceo" }, results: [] } as unknown as UnitFile;
  const FORMS: [string, Sheet, () => ReactElement[]][] = [
    ["a new project", { kind: "project", id: "new", title: "Evening course", text: "Two evenings.", folder: "", existing: false }, () => made(ProjectSheet)],
    ["a new role", { kind: "newrole", id: "new", title: "Care", person: "Ida", text: "Answers the customers' questions.", fields: [] }, () => made(inside(made(inside(made(Team), "People")), "NewRoleSheet"))],
    ["a weekly goal", { kind: "goal", id: "sales", goal: "Ten orders.", measured_by: "Orders" }, () => made(inside(made(() => PersonPage({ p: person("sales", "Lena") as unknown as Person }), ui({ files: { sales: unit } })), "WeeklyGoal"))],
    ["a limit", { kind: "limit", id: "new", text: "None before March.", label: "" }, () => made(() => TextSheet({ save: () => ui().post("/limit", {}) }))],
  ];
  it.each(FORMS)("%s: closes once HQ confirmed it, and a late yes leaves alone what is open by then", async (_, form, body) => {
    const writtenOn = { ...form };
    for (const [ok, meanwhile, then] of [[true, form, null], [false, form, form], [true, answer, answer], [true, writtenOn, writtenOn]] as const) {
      sheet = form;
      submit(body());
      expect(sent).toHaveLength(1);
      sent = [];
      sheet = meanwhile;
      land(ok);
      await settle();
      expect(sheet).toBe(then);
    }
  });

  it("and a project's note stay when the founder looks at another view or at a person", () => {
    vi.stubGlobal("location", { hash: "#home" });
    vi.stubGlobal("localStorage", { getItem: () => null, setItem() {} });
    vi.stubGlobal("window", { scrollTo() {} });
    const app = () => prop<Ui>(made(keeping(App, [situation]))[0], "value");
    const note = { to: [person("sales", "Lena")], text: TEXT, keep: false };
    app().setSheet(answer);
    app().setNotes(() => ({ "/invented/course": note }));
    app().go("ceo");
    app().openPerson("ceo");
    app().go("home");
    expect([app().sheet, app().notes["/invented/course"]]).toEqual([answer, note]);
  });

  it("that was answered keeps the task's name and who asked, for when its card is gone", () => {
    prop<() => void>(made(() => ForYouItem({ f: card })).find((e) => e.type === "button" && prop(e, "children") === "Answer"), "onClick")();
    sheet = { ...sheet!, text: TEXT } as Sheet;
    expect(html(NeedsList)).not.toContain("no longer open");
    situation = { ...situation, for_you: [] };
    const left = html(NeedsList);
    for (const s of ["This card is no longer open.", TEXT, "Name a day", "Answer to Lena"]) expect(left).toContain(s);
  });
});

describe("a note to the people on a project", () => {
  /** The project's page, opened anew: nothing is left of the one before but what the page keeps. */
  const page = () => {
    hooks.kept = [];
    return made(inside(made(inside(made(keeping(Work, ["/invented/course"])), "ProjectPage")), "ToTheTeam"));
  };
  const readers = () => page().filter((e) => prop(e, "aria-pressed") === true).map((e) => e.key);

  it.each([["it is empty once HQ confirmed it", true, ""], ["it is still there while HQ did not", false, TEXT]] as const)("%s, also on a page opened anew", async (_, ok, text) => {
    type(page(), TEXT);
    submit(page());
    // an HQ from before reads only the name and the ids; a newer one compares them with what the page showed
    expect(sent).toEqual([["/project_note", { name: "Candle course", folder: "/invented/course", to: ["sales"], readers: [{ id: "sales", name: "Lena", title: "" }], text: TEXT, keep: false }]]);
    land(ok);
    await settle();
    expect(prop(page().find((e) => e.type === "textarea"), "value")).toBe(text);
  });

  it("goes to the one it was written for, also when someone else has more orders by the time it is sent again", async () => {
    type(page(), TEXT);
    submit(page());
    land(false);
    await settle();
    situation = { ...situation, projects: [project("marketing")] };
    expect(readers()).toEqual(["sales"]);
    submit(page());
    expect(sent.map(([, d]) => d.to)).toEqual([["sales"], ["sales"]]);
  });

  it("offers whoever has the most orders while nothing is written", () => {
    situation = { ...situation, projects: [project("marketing")] };
    expect(readers()).toEqual(["marketing"]);
  });

  it("a late yes leaves alone what was written on meanwhile", async () => {
    type(page(), TEXT);
    submit(page());
    type(page(), TEXT + " And Sundays.");
    land(true);
    await settle();
    expect(prop(page().find((e) => e.type === "textarea"), "value")).toBe(TEXT + " And Sundays.");
  });
});

describe("the same project note after a change or a late reply", () => {
  const panel = (folder = "/invented/course") => {
    hooks.kept = [];
    return made(inside(made(inside(made(keeping(Work, [folder])), "ProjectPage")), "ToTheTeam"));
  };
  const read = () => prop<string>(panel().find((e) => e.type === "textarea"), "value");
  const disabled = () => prop<boolean>(panel().find((e) => prop(e, "type") === "submit"), "disabled");
  const click = (id: string) => prop<() => void>(panel().find((e) => e.key === id || prop(e, "children") === id), "onClick")();

  it.each(["renamed", "reassigned", "removed", "inactive"])("requires a fresh choice if a selected reader was %s", (change) => {
    type(panel(), TEXT);
    click("marketing");
    const current = situation.team;
    situation.team = current.flatMap((p) => p.id !== "sales" ? [p] : change === "removed" ? []
      : [{ ...p, ...(change === "renamed" ? { name: "Ari" } : change === "inactive" ? { active: false } : { title: "New duties" }) }]);
    expect(disabled()).toBe(true);
    type(panel(), TEXT + " More.");
    submit(panel());
    expect(sent).toHaveLength(0);
    expect(read()).toBe(TEXT + " More.");
    click("I have checked it");
    submit(panel());
    expect(sent[0][1].to).toEqual(["marketing"]);
  });

  it("never sends to a replacement in the same role and allows the founder to select the original person", () => {
    type(panel(), TEXT);
    [situation.team[1].name, situation.team[2].name] = ["Jonas", "Lena"];
    expect(panel().some((e) => prop(e, "aria-pressed") === true)).toBe(false);
    expect(disabled()).toBe(true);
    click("I have checked it");
    expect(disabled()).toBe(true);
    click("marketing");
    submit(panel());
    expect(sent[0][1]).toMatchObject({ text: TEXT, to: ["marketing"] });
  });

  it("keeps an inactive reader while the founder edits the note until the same person returns", () => {
    type(panel(), TEXT);
    situation.team[1].active = false;
    type(panel(), TEXT + " More.");
    situation.team[1].active = true;
    submit(panel());
    expect(sent[0][1]).toMatchObject({ text: TEXT + " More.", to: ["sales"] });
  });

  it("does not silently turn a held message into a note with no readers", () => {
    type(panel(), TEXT);
    prop<() => void>(panel().find((e) => prop(e, "label") === "Holds from now on"), "onClick")();
    situation.team = situation.team.filter((x) => x.id !== "sales");
    expect(disabled()).toBe(true);
    submit(panel());
    expect(sent).toHaveLength(0);
    click("I have checked it");
    submit(panel());
    expect(sent[0][1]).toMatchObject({ to: [], keep: true });
  });

  it("keeps a pending note separate from a second project and the answer on a card", async () => {
    const second = { ...project("marketing"), folder: "/invented/shop", name: "Shop" };
    situation.projects.push(second);
    type(panel(), TEXT);
    submit(panel());
    const firstReply = land;
    type(panel(second.folder), "For the shop");
    submit(panel(second.folder));
    sheet = { kind: "done", id: "other", text: "Another reply", image: null };
    type(panel(), TEXT + " More.");
    expect(disabled()).toBe(true);
    submit(panel());
    expect(sent.map(([, d]) => [d.name, d.to])).toEqual([["Candle course", ["sales"]], ["Shop", ["marketing"]]]);
    land(true);
    firstReply(true);
    await settle();
    expect(read()).toBe(TEXT + " More.");
    expect(disabled()).toBe(false);
    expect(prop(panel(second.folder).find((e) => e.type === "textarea"), "value")).toBe("");
    expect(sheet.text).toBe("Another reply");
  });

  it("keeps a draft with its original project if the folder gets a new name", () => {
    type(panel(), TEXT);
    situation.projects = [{ ...project(), name: "Another project" }];
    expect(read()).toBe("");
    situation.projects = [project()];
    expect(read()).toBe(TEXT);
  });

  it("does not post by name alone if two projects have that name", () => {
    type(panel(), TEXT);
    situation.projects.push({ ...project(), folder: "/invented/another" });
    expect(disabled()).toBe(true);
    submit(panel());
    expect(sent).toHaveLength(0);
  });

  describe("when its project is no longer there under that name and folder", () => {
    const LEFT = "This project has changed or is no longer there. HQ has not confirmed your note:";
    const work = () => { hooks.kept = []; return html(keeping(Work, [null])); };
    const discard = () => prop<() => void>(made(inside(made(keeping(Work, [null])), "LeftNotes")).find((e) => prop(e, "children") === "Discard"), "onClick")();
    beforeEach(() => { situation.folder = "first"; });

    it.each<[string, () => ProjectView[]]>([
      ["got a new name", () => [{ ...project(), name: "Evening course" }]],
      ["moved", () => [{ ...project(), folder: "/invented/new-place" }]],
      ["is gone", () => []],
    ])("can be read in Work and discarded, and goes to no other project (it %s)", (_, now) => {
      type(panel(), TEXT);
      click("marketing");
      expect(work()).not.toContain(TEXT);
      situation.projects = now();
      const page = work();
      for (const s of [LEFT, "Candle course", "Lena · Jonas", TEXT]) expect(page).toContain(s);
      for (const p of situation.projects) expect(prop(panel(p.folder).find((e) => e.type === "textarea"), "value")).toBe("");
      discard();
      expect(work()).not.toContain(TEXT);
      situation.projects = [project()];
      expect([read(), sent]).toEqual(["", []]);
      expect(de).toHaveProperty([LEFT]);
    });

    it("is back in its own form alone once the project returns, and is not sent by itself", () => {
      type(panel(), TEXT);
      situation.projects = [];
      expect(work()).toContain(TEXT);
      situation.projects = [{ ...project(), folder: "/invented/new-place" }, project()];
      expect(work()).not.toContain(TEXT);
      expect([read(), prop(panel("/invented/new-place").find((e) => e.type === "textarea"), "value"), sent]).toEqual([TEXT, "", []]);
    });

    it.each([true, false])("a late reply still counts for it (%s)", async (ok) => {
      type(panel(), TEXT);
      submit(panel());
      situation.projects = [];
      expect(work()).toContain(TEXT);
      land(ok);
      await settle();
      expect(work().includes(TEXT)).toBe(!ok);
      expect(sent).toHaveLength(1);
    });

    it.each([["first", "copy"], [undefined, undefined], [undefined, "copy"]])("is not shown where it may be another company (%s, then %s)", (written, shown) => {
      situation.folder = written;
      type(panel(), TEXT);
      Object.assign(situation, { folder: shown, projects: [] });
      expect(work()).not.toContain(TEXT);
    });
  });
});

describe("two answer cards", () => {
  const second = { ...card, title: "Name a place", answerKey: "k2", task: "t2", from: "Jonas" };
  const app = () => ({ ...prop<Ui>(made(keeping(App, [situation]))[0], "value"), post: ui().post });
  const open = (f: ForYou) => prop<() => void>(made(() => ForYouItem({ f }), app())
    .find((e) => e.type === "button" && prop(e, "children") === "Answer"), "onClick")();
  const form = (f: ForYou) => made(inside(made(() => ForYouItem({ f }), app()), "DoneSheet"), app());
  beforeEach(() => {
    situation.for_you.push(second);
    vi.stubGlobal("location", { hash: "#home" });
    vi.stubGlobal("localStorage", { getItem: () => null, setItem() {} });
    vi.stubGlobal("window", { scrollTo() {} });
  });

  it.each([false, true])("a late confirmation clears only the matching, unchanged answer (%s)", async (ok) => {
    open(card);
    type(form(card), TEXT);
    submit(form(card));
    open(second);
    type(form(second), "Only for Jonas");
    land(ok);
    await settle();
    expect(app().sheet).toMatchObject({ id: "k2", text: "Only for Jonas" });
    open(card);
    expect(app().sheet).toMatchObject({ id: "k1", text: ok ? "" : TEXT });
    open(second);
    expect(app().sheet).toMatchObject({ id: "k2", text: "Only for Jonas" });
    expect(sent).toHaveLength(1);
  });

  it("a card that disappeared never lends its answer to a new card", async () => {
    open(card);
    type(form(card), TEXT);
    submit(form(card));
    type(form(card), TEXT + " More.");
    open(second);
    land(true);
    await settle();
    const replacement = { ...card, answerKey: "new", from: "Another" };
    situation.for_you = [replacement, second];
    const output = renderToStaticMarkup(createElement(UiContext.Provider, { value: app() }, createElement(NeedsList)));
    expect(output).toContain(TEXT + " More.");
    expect(output).toContain("Answer to Lena");
    open(replacement);
    expect(app().sheet).toMatchObject({ id: "new", text: "" });
  });

  it.each(["Ari", "CEO"])("never reuses a saved answer when an older HQ points the same task to %s", (to) => {
    const original = { ...card, answerKey: undefined, version: undefined };
    situation.for_you = [original, second];
    open(original);
    type(form(original), TEXT);
    open(second);
    const changed = { ...original, to };
    situation.for_you = [changed, second];
    open(changed);
    expect(app().sheet).toMatchObject({ id: "t1", to, text: "" });
    const output = renderToStaticMarkup(createElement(UiContext.Provider, { value: app() }, createElement(NeedsList)));
    expect(output).toContain(TEXT);
    expect(output).toContain("Answer to Lena");
  });
});
