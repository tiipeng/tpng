import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { companyFile, send, situation as fetchSituation, unitFile } from "./api.js";
import { setTexts, t } from "./i18n.js";
import { Avatar, Icon, ICONS, RichText } from "./parts.js";
import { pushCheck } from "./push.js";
import { personOf, UiContext, viewOf, type OpenBrowser, type PushState, type Sheet, type Ui, type View } from "./state.js";
import { readable } from "./text.js";
import type { CeoFile, OpenedFile, Situation, UnitFile } from "./types.js";
import { BrowserPane } from "./views/Browser.js";
import { Ceo } from "./views/Ceo.js";
import { Connections } from "./views/Connections.js";
import { needsYou } from "./views/Decisions.js";
import { Flow } from "./views/Flow.js";
import { Home } from "./views/Home.js";
import { Money } from "./views/Money.js";
import { Settings } from "./views/Settings.js";
import { Team } from "./views/Team.js";
import { Welcome } from "./views/Welcome.js";
import { Work } from "./views/Work.js";

// HQ: eight views in a sidebar (Home and the CEO for the founder, then the company), refreshed every 30 seconds. On a
// phone the sidebar becomes a tab bar. ⌘K opens a search over views and people that can also write to the CEO.

export const TITLES: Record<View, string> = { home: "Home", ceo: "CEO", team: "Team", flow: "Flow", work: "Work", money: "Money", connections: "Connections", settings: "Settings" };
/** A view's name; the CEO's view carries the AI employee's name when the company is one employee. */
export const titleOf = (id: View, L: Situation): string => (id === "ceo" ? L.team.find((p) => p.id === "ceo")?.name ?? "CEO" : t(TITLES[id]));
const SCREENS: Record<View, () => React.JSX.Element> = { home: Home, ceo: Ceo, team: Team, flow: Flow, work: Work, money: Money, connections: Connections, settings: Settings };
const REFRESH_MS = 30_000;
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

function Sidebar({ ui, ask }: { ui: Ui; ask: () => void }) {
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
        <span className="navlabel">{t("Company")}</span>
        <NavLink id="team" view={view} go={go} extra={working > 0 && <span className="navlive"><i />{working}</span>} />
        <NavLink id="flow" view={view} go={go} extra={L.next_block && <span className="navnext" title={t("Next block: {name}", { name: L.next_block.name })}>{L.next_block.at}</span>} />
        <NavLink id="work" view={view} go={go} />
        <NavLink id="money" view={view} go={go} />
        <NavLink id="connections" view={view} go={go} />
      </nav>
      <div className="sidefoot">
        <NavLink id="settings" view={view} go={go} />
        <div className="me">
          <span className="meav" aria-hidden="true">{(L.founder || "?").charAt(0).toUpperCase()}</span>
          <span className="metext">
            <b>{L.founder || t("You")}</b>
            <small><i className={"dot" + (L.paused ? " off" : "")} />{L.paused ? t("Company paused") : t("Company running")}</small>
          </span>
          {L.paused ? <button className="pillbtn pri" onClick={() => void post("/resume")}>{t("Resume")}</button>
            : <button className="round" aria-label={t("Pause everything")} onClick={ask}><Icon d={ICONS.pause} /></button>}
        </div>
      </div>
    </aside>
  );
}

const TABS: View[] = ["home", "ceo", "team", "flow", "work", "money"];

function TabBar({ ui }: { ui: Ui }) {
  const needs = needsYou(ui.situation);
  return (
    <nav className="tabbar" aria-label={t("Views")}>
      {TABS.map((id) => (
        <button key={id} className={"tb" + (ui.view === id ? " on" : "")} aria-current={ui.view === id ? "page" : undefined} onClick={() => ui.go(id)}>
          <span className="tbic"><Icon d={ICONS[id]} />{id === "home" && needs > 0 && <span className="badge">{needs}</span>}</span>
          {titleOf(id, ui.situation)}
        </button>
      ))}
    </nav>
  );
}

/** The phone's top line: the company, its state and the way to the settings. */
function TopBar({ ui, ask }: { ui: Ui; ask: () => void }) {
  const L = ui.situation;
  return (
    <header className="topbar">
      <span className="mark" aria-hidden="true">{initials(L.studio || "HQ")}</span>
      <b className="toptitle">{L.studio || "HQ"}</b>
      <button className="round" aria-label={t("Search or ask")} onClick={ui.openPalette}><Icon d={ICONS.search} /></button>
      {L.paused ? <button className="pillbtn pri" onClick={() => void ui.post("/resume")}>{t("Resume")}</button>
        : <button className="round" aria-label={t("Pause everything")} onClick={ask}><Icon d={ICONS.pause} /></button>}
      <button className={"round" + (ui.view === "settings" ? " on" : "")} aria-label={t("Settings")} onClick={() => ui.go("settings")}><Icon d={ICONS.settings} /></button>
    </header>
  );
}

interface Command { key: string; label: string; hint: string; image?: { name: string; image: string | null }; icon?: string; run(): void }

/** ⌘K: jump to a view or a person, or write what was typed to the CEO. */
function Palette({ ui, close }: { ui: Ui; close: () => void }) {
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const L = ui.situation;
  const all: Command[] = [
    ...(Object.keys(TITLES) as View[]).map((v) => ({ key: "v" + v, label: titleOf(v, L), hint: t("View"), icon: ICONS[v], run: () => ui.go(v) })),
    ...L.team.filter((p) => p.id !== "ceo").map((p) => ({ key: "p" + p.id, label: p.name, hint: t(p.title), image: p, run: () => ui.openPerson(p.id) })),
    ...L.projects.map((p) => ({ key: "w" + p.folder, label: p.name, hint: t("Project"), icon: ICONS.work, run: () => ui.go("work") })),
  ];
  const needle = q.trim().toLowerCase();
  const found = needle ? all.filter((c) => (c.label + " " + c.hint).toLowerCase().includes(needle)) : all.slice(0, 9);
  const list: Command[] = needle ? [...found, { key: "ask", label: t("Write to the CEO: “{text}”", { text: q.trim() }), hint: t("Message"),
    icon: ICONS.ceo, run: () => { void ui.post("/message", { text: q.trim() }); ui.go("ceo"); } }] : found;
  const pick = (c: Command | undefined) => {
    if (!c) return;
    close();
    c.run();
  };
  return (
    <div className="overlay palette-wrap" onClick={close}>
      <div className="palette" role="dialog" aria-modal="true" aria-label={t("Search or ask")} onClick={(e) => e.stopPropagation()}>
        <div className="pinput">
          <Icon d={ICONS.search} />
          <input autoFocus value={q} placeholder={t("Search views, people and projects, or ask the CEO")} aria-label={t("Search or ask")}
            onChange={(e) => { setQ(e.target.value); setAt(0); }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") { e.preventDefault(); setAt((i) => Math.min(list.length - 1, i + 1)); }
              else if (e.key === "ArrowUp") { e.preventDefault(); setAt((i) => Math.max(0, i - 1)); }
              else if (e.key === "Enter") { e.preventDefault(); pick(list[at]); }
              else if (e.key === "Escape") close();
            }} />
          <kbd>esc</kbd>
        </div>
        <div className="plist" role="listbox" aria-label={t("Results")}>
          {list.map((c, i) => (
            <button key={c.key} role="option" aria-selected={i === at} className={"pitem2" + (i === at ? " on" : "")} onMouseEnter={() => setAt(i)} onClick={() => pick(c)}>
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

export function App() {
  const [situation, setSituation] = useState<Situation | null>(null);
  const [view, setView] = useState<View>(viewOf(location.hash || "#home"));
  const [sel, setSel] = useState<string | null>(personOf(location.hash));
  const [asking, setAsking] = useState(false);
  const [board, setBoard] = useState(false);
  const [tick, setTick] = useState(0);
  const [draft, setDraft] = useState("");
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [files, setFiles] = useState<Record<string, UnitFile | CeoFile>>({});
  const [file, setFile] = useState<OpenedFile | null>(null);
  const [push, setPush] = useState<PushState>("checking");
  const [palette, setPalette] = useState(false);
  const [browser, setBrowser] = useState<OpenBrowser | null>(null);
  const loaded = useRef<Record<string, boolean>>({});
  const [welcomeOpen, setWelcomeOpen] = useState(false);
  const welcomed = useRef(false);

  const refresh = useCallback(async () => {
    try {
      const s = await fetchSituation();
      if (s) {
        setTexts(s.texts);
        document.documentElement.lang = (s.texts?.locale ?? "en").slice(0, 2);
        setSituation(s);
      }
    } catch {
      // next try on the next refresh
    }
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
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette((p) => !p);
      } else if (e.key === "Escape") setFile(null);
    };
    window.addEventListener("hashchange", onHash);
    window.addEventListener("keydown", onKey);
    const first = personOf(location.hash);
    if (first && first !== "ceo") void loadFile(first);
    return () => {
      clearInterval(r);
      clearInterval(o);
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("keydown", onKey);
    };
  }, [refresh, loadFile]);

  const post = useCallback(async (path: string, data?: unknown) => {
    const ok = await send(path, data ?? {});
    await refresh();
    return ok;
  }, [refresh]);

  const go = useCallback((v: View) => {
    setView(v);
    setSel(null);
    setAsking(false);
    setSheet(null);
    location.hash = v;
    window.scrollTo(0, 0);
  }, []);

  const openPerson = useCallback((id: string) => {
    setView("team");
    setSel(id);
    setSheet(null);
    if (id !== "ceo") void loadFile(id);
    location.hash = "team/" + id;
    window.scrollTo(0, 0);
  }, [loadFile]);

  // the first opening after the setup starts with the CEO's welcome
  useEffect(() => {
    if (situation?.welcome && !situation.welcome.seen && !welcomed.current) {
      welcomed.current = true;
      setWelcomeOpen(true);
    }
  }, [situation]);

  const ui = useMemo<Ui | null>(() => situation && {
    situation, view, go, sel, sheet, setSheet, open, files, loadFile, file, post, refresh, push, setPush, tick, board, setBoard, draft, setDraft,
    openPerson, browser, openBrowser: setBrowser,
    openPalette: () => setPalette(true),
    showWelcome: () => setWelcomeOpen(true),
    choose: (id) => {
      if (id) openPerson(id);
      else go("team");
    },
    toggleOpen: (key) => setOpen((o) => ({ ...o, [key]: !o[key] })),
    openFile: (ref) => void companyFile(ref).then(setFile),
    showText: (name, text) => setFile({ name, text }),
  }, [situation, view, go, openPerson, sel, sheet, open, files, loadFile, file, post, refresh, push, tick, board, draft, browser]);

  if (!ui || !situation) {
    return <div className="shell"><main className="content"><div className="wrap"><p className="lbl">{t("Loading …")}</p></div></main></div>;
  }
  const Screen = SCREENS[view];
  const ask = () => setAsking(true);
  return (
    <UiContext.Provider value={ui}>
      <div className="shell">
        <Sidebar ui={ui} ask={ask} />
        <TopBar ui={ui} ask={ask} />
        <main className={"content" + (view === "ceo" ? " fit" : "")}>
          <div className="wrap">
            {asking && (
              <div className="alert" role="alertdialog" aria-label={t("Pause everything?")}>
                <p><b>{t("Pause everything?") + " "}</b>{t("Everyone stops right away and continues at the same point after \"Resume\".")}</p>
                <button className="pillbtn" onClick={() => setAsking(false)}>{t("Cancel")}</button>
                <button className="pillbtn pri" onClick={() => { setAsking(false); void post("/pause"); }}>{t("Pause")}</button>
              </div>
            )}
            <Screen />
            {view !== "ceo" && <p className="foot">{t("As of {time} · refreshes every 30 seconds", { time: situation.now.slice(11, 16) })}</p>}
          </div>
        </main>
        <TabBar ui={ui} />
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
