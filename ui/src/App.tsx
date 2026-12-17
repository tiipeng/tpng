import { Activity, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { companyFile, send, situation as fetchSituation, unitFile } from "./api.js";
import { setTexts, t } from "./i18n.js";
import { Avatar, BottomSheet, Icon, ICONS, RichText, TooLong } from "./parts.js";
import { pushCheck } from "./push.js";
import { COMPANY, personOf, standstill, UiContext, viewOf, type OpenBrowser, type PushState, type Sheet, type Ui, type View } from "./state.js";
import { MESSAGE_MAX, readable } from "./text.js";
import type { CeoFile, OpenedFile, Person, Situation, UnitFile } from "./types.js";
import { BrowserPane } from "./views/Browser.js";
import { Ceo } from "./views/Ceo.js";
import { Connections } from "./views/Connections.js";
import { needsYou } from "./views/Decisions.js";
import { Flow } from "./views/Flow.js";
import { Home } from "./views/Home.js";
import { Money } from "./views/Money.js";
import { Settings } from "./views/Settings.js";
import { PersonPage, Team } from "./views/Team.js";
import { Welcome } from "./views/Welcome.js";
import { Work } from "./views/Work.js";

// HQ: Today, the CEO and the work for the founder, then the company (Team, Flow, Money), refreshed every 30 seconds.
// On a phone the sidebar becomes four tabs, and the settings open from the founder's picture at the top. A person
// opens as a sheet over the view. ⌘K opens a search over views and people that can also write to the CEO.

export const TITLES: Record<View, string> = { home: "Today", ceo: "CEO", team: "Team", flow: "Flow", work: "Work", money: "Money", connections: "Connections", settings: "Settings" };
/** A view's name; the CEO's view carries the AI employee's name when the company is one employee. */
export const titleOf = (id: View, L: Situation): string => (id === "ceo" ? L.team.find((p) => p.id === "ceo")?.name ?? "CEO" : t(TITLES[id]));
const SCREENS: Record<View, () => React.JSX.Element> = { home: Home, ceo: Ceo, team: Team, flow: Flow, work: Work, money: Money, connections: Connections, settings: Settings };
const REFRESH_MS = 30_000;
/** After a request HQ left without an answer the page asks again this soon, until HQ answers. */
const AGAIN_MS = 4000;
const OFFICE_MS = 3400;

/** A company file or a long text, as a sheet over the whole page. */
function FileSheet({ file, close }: { file: OpenedFile; close: () => void }) {
  return (
    <div className="overlay" onClick={close}>
      <div className="dsheet" role="dialog" aria-modal="true" aria-label={file.name} onClick={(e) => e.stopPropagation()}>
        <div className="dhead"><b>{file.name}</b><button className="textbtn" onClick={close}>{t("Close")}</button></div>
        <div className="doc">
          {readable(file.text).map((l, i) => l.heading ? <span key={i}><b className="dh">{l.text}</b>{"\n"}</span>
            : <span key={i}><RichText text={l.text} />{"\n"}</span>)}
        </div>
      </div>
    </div>
  );
}

/** The two letters of the company's mark. */
const initials = (name: string): string => (name.match(/\b\p{L}/gu) ?? [name.charAt(0)]).slice(0, 2).join("").toUpperCase() || "HQ";

function NavLink({ id, view, go, extra, label }: { id: View; view: View; go: (v: View) => void; extra?: React.ReactNode; label?: string }) {
  return (
    <a className={"nav" + (view === id ? " on" : "")} href={"#" + id} aria-current={view === id ? "page" : undefined}
      onClick={(e) => { e.preventDefault(); go(id); }}>
      <Icon d={ICONS[id]} />{label ?? t(TITLES[id])}{extra}
    </a>
  );
}

export function Sidebar({ ui, ask }: { ui: Ui; ask: () => void }) {
  const { situation: L, view, go, openPalette, post } = ui;
  const needs = needsYou(L);
  const working = L.team.filter((p) => p.working).length;
  return (
    <aside className="side" aria-label="HQ">
      <div className="brandrow">
        <span className="mark" aria-hidden="true">{initials(L.studio || "HQ")}</span>
        <span className="brandtext"><b>{L.studio || "HQ"}</b><small>HQ</small></span>
      </div>
      <button className="searchbtn" onClick={openPalette}>
        <Icon d={ICONS.search} />{t("Search or ask")}<span className="keys"><kbd>⌘</kbd><kbd>K</kbd></span>
      </button>
      <nav className="navgroup" aria-label={t("Views")}>
        <NavLink id="home" view={view} go={go} extra={needs > 0 && <span className="badge" aria-label={needs === 1 ? t("1 waits for you") : t("{n} wait for you", { n: needs })}>{needs}</span>} />
        <NavLink id="ceo" view={view} go={go} label={titleOf("ceo", L)} />
        <NavLink id="work" view={view} go={go} />
        <span className="navlabel">{t("Company")}</span>
        <NavLink id="team" view={view} go={go} extra={working > 0 && <span className="navlive"><i />{working}</span>} />
        <NavLink id="flow" view={view} go={go} extra={L.next_block && <span className="navnext" title={t("Next block: {name}", { name: L.next_block.name })}>{L.next_block.at}</span>} />
        <NavLink id="money" view={view} go={go} />
      </nav>
      <div className="sidefoot">
        {/* the connections are the settings' first point */}
        <NavLink id="settings" view={view === "connections" ? "settings" : view} go={go} />
        <div className="me">
          <span className="meav" aria-hidden="true">{(L.founder || "?").charAt(0).toUpperCase()}</span>
          <span className="metext">
            <b>{L.founder || t("You")}</b>
            <small><i className={"dot" + (L.paused || standstill(L) ? " off" : "")} />
              {L.paused ? t("Company paused") : L.service_down ? t("Service issue") : L.signed_out ? t("No AI is signed in yet") : t("Company running")}</small>
          </span>
          {L.paused ? <button className="pillbtn pri" onClick={() => void post("/resume")}>{t("Resume")}</button>
            : <button className="round" aria-label={t("Pause everything")} onClick={ask}><Icon d={ICONS.pause} /></button>}
        </div>
      </div>
    </aside>
  );
}

/** The phone's four tabs; Company holds Team, Flow and Money and opens the one seen last. */
const TABS = ["home", "ceo", "work", "company"] as const;
const LAST_COMPANY = "company-view";

function lastCompany(): View {
  try {
    const v = localStorage.getItem(LAST_COMPANY);
    return COMPANY.find((c) => c === v) ?? "team";
  } catch {
    return "team";
  }
}

function TabBar({ ui }: { ui: Ui }) {
  const needs = needsYou(ui.situation);
  return (
    <nav className="tabbar" aria-label={t("Views")}>
      {TABS.map((id) => {
        const on = id === "company" ? COMPANY.includes(ui.view) : ui.view === id;
        return (
          <button key={id} className={"tb" + (on ? " on" : "")} aria-current={on ? "page" : undefined} onClick={() => ui.go(id === "company" ? lastCompany() : id)}>
            <span className="tbic"><Icon d={ICONS[id]} />{id === "home" && needs > 0 && <span className="badge">{needs}</span>}</span>
            {id === "company" ? t("Company") : titleOf(id, ui.situation)}
          </button>
        );
      })}
    </nav>
  );
}

/** On a phone, the Company tab's title and the switch between Team, Flow and Money. */
function CompanySwitch({ ui }: { ui: Ui }) {
  return (
    <div className="companyseg">
      <h1 className="h1">{t("Company")}</h1>
      <nav className="seg2" aria-label={t("Company")}>
        {COMPANY.map((v) => <button key={v} className={ui.view === v ? "on" : ""} aria-pressed={ui.view === v} onClick={() => ui.go(v)}>{t(TITLES[v])}</button>)}
      </nav>
    </div>
  );
}

/** The phone's top line: the company, the search, and the founder's picture, which opens the settings. */
function TopBar({ ui }: { ui: Ui }) {
  const L = ui.situation;
  const mine = ui.view === "settings" || ui.view === "connections";
  return (
    <header className="topbar">
      <span className="mark" aria-hidden="true">{initials(L.studio || "HQ")}</span>
      <b className="toptitle">{L.studio || "HQ"}</b>
      <button className="round" aria-label={t("Search or ask")} onClick={ui.openPalette}><Icon d={ICONS.search} /></button>
      <button className={"meav topme" + (mine ? " on" : "")} aria-label={t("Settings")} aria-current={mine ? "page" : undefined}
        onClick={() => ui.go("settings")}>{(L.founder || "?").charAt(0).toUpperCase()}</button>
    </header>
  );
}

/** One line while someone works or the company is paused: who and since when. A tap opens the person. */
export function LiveLine({ ui, offline = false, otherFolder = false }: { ui: Ui; offline?: boolean; otherFolder?: boolean }) {
  const L = ui.situation;
  // nothing on the page is sure any more, so this stands in place of what HQ said last, and stays in view
  if (offline || otherFolder) {
    return (
      <p className="liveline off lost" role="alert">
        <i className="dot off" /><span>{otherFolder
          ? t("HQ is using a different folder or cannot find this one. This page still shows the original company. Copy your text before reloading.")
          : t("HQ is not answering. You see how things stood at {time}. What you enter counts only once HQ confirms it.", { time: L.now.slice(11, 16) })}</span>
      </p>
    );
  }
  // without the service nothing starts, whatever the state files still say; a tap shows which service and since when
  if (L.service_down) {
    return (
      <button className="liveline off" onClick={() => { location.hash = "settings/system"; }}>
        <i className="dot off" /><span>{t("The company service is not responding.")}</span><Icon d={ICONS.chevron} className="ic chev" />
      </button>
    );
  }
  // what resuming does, once per view; the CEO's conversation says it itself. Overdue posts go out without an AI too
  if (L.paused) {
    return (
      <div className="liveline off">
        <i className="dot off" /><span>{t("Company paused. When you resume, all overdue posts may go out at once.")}</span>
        {!L.signed_out && <button className="pillbtn pri" onClick={() => void ui.post("/resume")}>{t("Resume")}</button>}
      </div>
    );
  }
  if (L.signed_out) return null;
  const on = L.team.filter((p) => p.working);
  if (!on.length) return null;
  const first = on[0];
  const since = first.since?.slice(11, 16);
  const text = on.length > 1 ? t("{names} are working", { names: on.map((p) => p.name).join(", ") })
    : since ? t("{name} is working since {time}", { name: first.name, time: since }) : t("{name} is working", { name: first.name });
  return (
    <button className="liveline" onClick={() => (first.id === "ceo" ? ui.go("ceo") : ui.openPerson(first.id))}>
      <i className="dot" /><span>{text}</span><Icon d={ICONS.chevron} className="ic chev" />
    </button>
  );
}

/** A person's page as a sheet over the view the founder is on. */
function PersonSheet({ p, close }: { p: Person; close: () => void }) {
  return <BottomSheet label={p.name} close={close}><div className="psheetbody"><PersonPage p={p} /></div></BottomSheet>;
}

interface Command { key: string; label: string; hint: string; image?: { name: string; image: string | null }; icon?: string; run(): void }

/** ⌘K: jump to a view or a person, or write what was typed to the CEO. */
export function Palette({ ui, close }: { ui: Ui; close: () => void }) {
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const [opener] = useState(() => typeof document !== "undefined" && document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const results = useRef<HTMLDivElement>(null);
  useEffect(() => {
    results.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [at]);
  const L = ui.situation;
  const all: Command[] = [
    ...(Object.keys(TITLES) as View[]).map((v) => ({ key: "v" + v, label: titleOf(v, L), hint: t("View"), icon: ICONS[v], run: () => ui.go(v) })),
    ...L.team.filter((p) => p.id !== "ceo").map((p) => ({ key: "p" + p.id, label: p.name, hint: t(p.title), image: p, run: () => ui.openPerson(p.id) })),
    ...L.projects.map((p) => ({ key: "w" + p.folder, label: p.name, hint: t("Project"), icon: ICONS.work, run: () => ui.go("work") })),
  ];
  const needle = q.trim().toLowerCase();
  const found = needle ? all.filter((c) => (c.label + " " + c.hint).toLowerCase().includes(needle)) : all.slice(0, 9);
  // too long a message is not offered: the palette stays open with the text and says why
  const tooLong = q.trim().length > MESSAGE_MAX;
  const list: Command[] = needle && !tooLong ? [...found, { key: "ask", label: t("Write to the CEO: “{text}”", { text: q.trim() }), hint: t("Message"),
    icon: ICONS.ceo, run: () => {
      const text = q.trim();
      // the palette is closed by then, so the conversation shows what HQ did not confirm
      void ui.post("/message", { text }).then((ok) => { if (!ok) ui.setUnconfirmed((now) => [...now, text]); });
      ui.go("ceo");
    } }] : found;
  const pick = (c: Command | undefined) => {
    if (!c) return;
    close();
    c.run();
  };
  return (
    <div className="overlay palette-wrap" onClick={close}>
      <div className="palette" role="dialog" aria-modal="true" aria-label={t("Search or ask")} onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") {
            e.stopPropagation();
            close();
            opener?.focus({ preventScroll: true });
          } else if (e.key === "Tab") {
            e.preventDefault();
            const controls = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("input, button"));
            const next = controls.indexOf(e.target as HTMLElement) + (e.shiftKey ? -1 : 1);
            controls[(next + controls.length) % controls.length].focus();
          }
        }}>
        <div className="pinput">
          <Icon d={ICONS.search} />
          <input autoFocus value={q} role="combobox" aria-autocomplete="list" aria-controls="palette-results" aria-expanded
            aria-activedescendant={list[at] ? `palette-result-${at}` : undefined} placeholder={t("Search views, people and projects, or ask the CEO")} aria-label={t("Search or ask")}
            onChange={(e) => { setQ(e.target.value); setAt(0); }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "ArrowDown") { e.preventDefault(); if (list.length) setAt((i) => Math.min(list.length - 1, i + 1)); }
              else if (e.key === "ArrowUp") { e.preventDefault(); setAt((i) => Math.max(0, i - 1)); }
              else if (e.key === "Enter") { e.preventDefault(); pick(list[at]); }
            }} />
          <kbd>esc</kbd>
        </div>
        {tooLong && <TooLong text={q.trim()} />}
        <div className="plist" ref={results} id="palette-results" role="listbox" aria-label={t("Results")}>
          {list.map((c, i) => (
            <button key={c.key} role="option" id={`palette-result-${i}`} onFocus={() => setAt(i)} aria-selected={i === at} className={"pitem2" + (i === at ? " on" : "")} onMouseEnter={() => setAt(i)} onClick={() => pick(c)}>
              {c.image ? <Avatar p={c.image} small /> : <span className="picon"><Icon d={c.icon ?? ICONS.chevron} /></span>}
              <span className="plabel">{c.label}</span>
              <span className="phint">{c.hint}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/** HQ answers a message in the POST. Reading the conversation afterwards can take longer or fail. */
export async function postAndRefresh(refresh: Ui["refresh"], path: string, data: unknown, receipt: (ok: boolean) => void) {
  const ok = await send(path, data ?? {});
  if (path === "/message") {
    receipt(ok);
    void refresh();
  } else await refresh();
  return ok;
}

export function App() {
  const [situation, setSituation] = useState<Situation | null>(null);
  const [view, setView] = useState<View>(viewOf(location.hash || "#home"));
  const [sel, setSel] = useState<string | null>(personOf(location.hash));
  const [asking, setAsking] = useState(false);
  const [board, setBoard] = useState(false);
  const [tick, setTick] = useState(0);
  const [draft, setDraft] = useState("");
  const [unconfirmed, setUnconfirmed] = useState<string[]>([]);
  // an open form and a project's note stay with the founder's words across views, until HQ confirmed them or the founder closes them
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [otherAnswers, setOtherAnswers] = useState<Ui["otherAnswers"]>([]);
  const [notes, setNotes] = useState<Ui["notes"]>({});
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [files, setFiles] = useState<Record<string, UnitFile | CeoFile>>({});
  const [file, setFile] = useState<OpenedFile | null>(null);
  const [push, setPush] = useState<PushState>("checking");
  const [palette, setPalette] = useState(false);
  const [browser, setBrowser] = useState<OpenBrowser | null>(null);
  const loaded = useRef<Record<string, boolean>>({});
  const [notice, setNotice] = useState<"offline" | "folder" | null>(null);
  const [welcomeOpen, setWelcomeOpen] = useState(false);
  const welcomed = useRef(false);

  // Keep the receipt until a read started after it has succeeded. No message text is saved here.
  const [sentAfter, setSentAfter] = useState<number | null>(null);
  const reads = useRef({ asked: 0, answered: 0, checked: Infinity, again: 0 });
  const refresh = useCallback(async () => {
    const turn = ++reads.current.asked;
    let online = false;
    let otherFolder = false;
    try {
      const s = await fetchSituation(() => { otherFolder = true; });
      if (s) {
        setTexts(s.texts);
        document.documentElement.lang = (s.texts?.locale ?? "en").slice(0, 2);
        setSituation(s);
        setSentAfter((at) => at !== null && turn > at ? null : at);
        online = true;
      }
    } catch {
      // next try on the next refresh
    }
    // A late answer cannot tell us whether a more recent request reached HQ.
    if (turn <= reads.current.answered) return;
    reads.current.answered = turn;
    if (online || otherFolder) {
      clearTimeout(reads.current.again);
      Object.assign(reads.current, { checked: Infinity, again: 0 });
      setNotice(otherFolder ? "folder" : null);
      return;
    }
    // One miss alone can be a device that just woke up or an HQ busy with a long task: only the next one makes it sure.
    if (turn > reads.current.checked) setNotice("offline");
    reads.current.again ||= window.setTimeout(() => {
      const { asked, answered, checked } = reads.current;
      Object.assign(reads.current, { checked: Math.min(checked, asked), again: 0 });
      if (asked === answered) void refresh(); // otherwise one is under way
    }, AGAIN_MS);
  }, []);

  /** Closes a person's sheet and leaves the view under it as it was. */
  const closePerson = useCallback(() => {
    setSel(null);
    history.replaceState(null, "", "#" + viewOf(location.hash));
  }, []);

  const loadFile = useCallback(async (id: string, fresh = false) => {
    if (loaded.current[id] && !fresh) return;
    loaded.current[id] = true;
    try {
      const f = await unitFile<UnitFile | CeoFile>(id);
      if (f) setFiles((all) => ({ ...all, [id]: f }));
      else loaded.current[id] = false;
    } catch {
      loaded.current[id] = false; // later
    }
  }, []);

  useEffect(() => {
    void refresh();
    void pushCheck().then(setPush);
    const r = setInterval(() => void refresh(), REFRESH_MS);
    const o = setInterval(() => setTick((t) => t + 1), OFFICE_MS);
    const onHash = () => {
      setView(viewOf(location.hash));
      setFile(null); // the phone's back gesture closes an open text too
      const person = personOf(location.hash);
      setSel(person);
      if (person && person !== "ceo") void loadFile(person);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette((p) => !p);
      } else if (e.key === "Escape") {
        setFile(null);
        if (personOf(location.hash)) closePerson();
      }
    };
    window.addEventListener("hashchange", onHash);
    window.addEventListener("keydown", onKey);
    const first = personOf(location.hash);
    if (first && first !== "ceo") void loadFile(first);
    const asking = reads.current;
    return () => {
      clearInterval(r);
      clearInterval(o);
      clearTimeout(asking.again);
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("keydown", onKey);
    };
  }, [refresh, loadFile, closePerson]);

  const post = useCallback<Ui["post"]>((path, data) =>
    postAndRefresh(refresh, path, data, (ok) => setSentAfter(ok ? reads.current.asked : null)), [refresh]);

  const go = useCallback((v: View) => {
    if (COMPANY.includes(v)) {
      try {
        localStorage.setItem(LAST_COMPANY, v);
      } catch {
        // the last area is only a convenience
      }
    }
    setView(v);
    setSel(null);
    setAsking(false);
    location.hash = v;
    window.scrollTo(0, 0);
  }, []);

  // the sheet opens over the view the founder is on, so closing it leaves them where they were
  const openPerson = useCallback((id: string) => {
    setSel(id);
    if (id !== "ceo") void loadFile(id);
    location.hash = viewOf(location.hash) + "/@" + id;
  }, [loadFile]);

  // the first opening after the setup starts with the CEO's welcome
  useEffect(() => {
    if (situation?.welcome && !situation.welcome.seen && !welcomed.current) {
      welcomed.current = true;
      setWelcomeOpen(true);
    }
  }, [situation]);

  const ui = useMemo<Ui | null>(() => situation && {
    situation, view, go, sel, sheet, setSheet, open, files, loadFile, file, post, refresh, push, setPush, tick, board, setBoard, draft, setDraft, unconfirmed, setUnconfirmed, notes, setNotes, otherAnswers, setOtherAnswers,
    openPerson, browser, openBrowser: setBrowser,
    openPalette: () => setPalette(true),
    askPause: () => setAsking(true),
    showWelcome: () => setWelcomeOpen(true),
    choose: (id) => {
      if (id) openPerson(id);
      else go("team");
    },
    toggleOpen: (key) => setOpen((o) => ({ ...o, [key]: !o[key] })),
    openFile: (ref) => void companyFile(ref).then(setFile),
    showText: (name, text) => setFile({ name, text }),
  }, [situation, view, go, openPerson, sel, sheet, open, files, loadFile, file, post, refresh, push, tick, board, draft, unconfirmed, notes, otherAnswers, browser]);

  if (!ui || !situation) {
    return <div className="shell"><main className="content"><div className="wrap"><p className="lbl">{t("Loading …")}</p></div></main></div>;
  }
  const Screen = SCREENS[view];
  const ask = () => setAsking(true);
  const person: Person | undefined = sel ? situation.team.find((p) => p.id === sel) : undefined;
  const company = COMPANY.includes(view);
  return (
    <UiContext.Provider value={ui}>
      <div className="shell">
        <Sidebar ui={ui} ask={ask} />
        <TopBar ui={ui} />
        <main className={"content" + (view === "ceo" ? " fit" : "") + (company ? " incompany" : "")}>
          <div className="wrap">
            {(notice || view !== "ceo") && <LiveLine ui={ui} offline={notice === "offline"} otherFolder={notice === "folder"} />}
            {company && <CompanySwitch ui={ui} />}
            {asking && (
              <div className="alert" role="alertdialog" aria-label={t("Pause everything?")}>
                <p><b>{t("Pause everything?") + " "}</b>{t("The team stops. A delivery already in progress can still finish.")}
                  {" " + t("When you resume, all overdue posts may go out at once.")}</p>
                <button className="pillbtn" onClick={() => setAsking(false)}>{t("Cancel")}</button>
                <button className="pillbtn pri" onClick={() => { setAsking(false); void post("/pause"); }}>{t("Pause")}</button>
              </div>
            )}
            {/* Keep attachments, a pending send and any missing confirmation with the draft across views. */}
            <Activity mode={view === "ceo" ? "visible" : "hidden"}><Ceo sent={sentAfter !== null} stale={notice !== null} /></Activity>
            {view !== "ceo" && <Screen />}
          </div>
        </main>
        <TabBar ui={ui} />
        {person && <PersonSheet p={person} close={closePerson} />}
        {file && <FileSheet file={file} close={() => setFile(null)} />}
        {browser && <BrowserPane />}
        {palette && <Palette ui={ui} close={() => setPalette(false)} />}
        {welcomeOpen && situation.welcome && <Welcome close={() => {
          setWelcomeOpen(false);
          go("home");
          void post("/welcome");
        }} />}
      </div>
    </UiContext.Provider>
  );
}
