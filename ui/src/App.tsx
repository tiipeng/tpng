import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { companyFile, send, situation as fetchSituation, unitFile } from "./api.js";
import { setTexts, t } from "./i18n.js";
import { Icon, ICONS, RichText } from "./parts.js";
import { pushCheck } from "./push.js";
import { UiContext, viewOf, VIEWS, type PushState, type Sheet, type Ui, type View } from "./state.js";
import { readable } from "./text.js";
import type { CeoFile, OpenedFile, Situation, UnitFile } from "./types.js";
import { Ceo } from "./views/Ceo.js";
import { Means } from "./views/Means.js";
import { Team } from "./views/Team.js";
import { Today } from "./views/Today.js";
import { Usage } from "./views/Usage.js";
import { Welcome } from "./views/Welcome.js";

// The Zentrale: five views (Today, Team, CEO, Means, Usage), refreshed every 30 seconds.

const TITLES: Record<View, string> = { today: "Today", team: "Team", ceo: "CEO", means: "Means", usage: "Usage" };
const SCREENS: Record<View, () => React.JSX.Element> = { today: Today, team: Team, ceo: Ceo, means: Means, usage: Usage };
const REFRESH_MS = 30_000;
const OFFICE_MS = 3400;

function Tabs({ view, go, bar }: { view: View; go: (v: View) => void; bar: boolean }) {
  return (
    <>
      {VIEWS.map((id) => (
        <button key={id} className={(bar ? "tb" : "") + (view === id ? " on" : "")} aria-current={view === id ? "page" : undefined} onClick={() => go(id)}>
          {bar && <Icon d={ICONS[id]} />}
          {t(TITLES[id])}
        </button>
      ))}
    </>
  );
}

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

export function App() {
  const [situation, setSituation] = useState<Situation | null>(null);
  const [view, setView] = useState<View>(viewOf(location.hash || "#today"));
  const [sel, setSel] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [board, setBoard] = useState(false);
  const [tick, setTick] = useState(0);
  const [draft, setDraft] = useState("");
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [files, setFiles] = useState<Record<string, UnitFile | CeoFile>>({});
  const [file, setFile] = useState<OpenedFile | null>(null);
  const [push, setPush] = useState<PushState>("checking");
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

  useEffect(() => {
    void refresh();
    void pushCheck().then(setPush);
    const r = setInterval(() => void refresh(), REFRESH_MS);
    const o = setInterval(() => setTick((t) => t + 1), OFFICE_MS);
    const onHash = () => setView(viewOf(location.hash));
    window.addEventListener("hashchange", onHash);
    return () => {
      clearInterval(r);
      clearInterval(o);
      window.removeEventListener("hashchange", onHash);
    };
  }, [refresh]);

  const post = useCallback(async (path: string, data?: unknown) => {
    const ok = await send(path, data ?? {});
    await refresh();
    return ok;
  }, [refresh]);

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

  const go = useCallback((v: View) => {
    setView(v);
    setSel(null);
    setAsking(false);
    setSheet(null);
    location.hash = v;
    window.scrollTo(0, 0);
  }, []);

  // the first opening after the setup starts with the CEO's welcome
  useEffect(() => {
    if (situation?.welcome && !situation.welcome.seen && !welcomed.current) {
      welcomed.current = true;
      setWelcomeOpen(true);
    }
  }, [situation]);

  const ui = useMemo<Ui | null>(() => situation && {
    situation, view, go, sel, sheet, setSheet, open, files, loadFile, file, post, refresh, push, setPush, tick, board, setBoard, draft, setDraft,
    showWelcome: () => setWelcomeOpen(true),
    choose: (id) => {
      setSel(id);
      if (id && id !== "ceo") void loadFile(id);
    },
    toggleOpen: (key) => setOpen((o) => ({ ...o, [key]: !o[key] })),
    openFile: (ref) => void companyFile(ref).then(setFile),
    showText: (name, text) => setFile({ name, text }),
  }, [situation, view, go, sel, sheet, open, files, loadFile, file, post, refresh, push, tick, board, draft]);

  if (!ui || !situation) {
    return <div className="app"><main className="wrap"><p className="lbl">{t("Loading …")}</p></main></div>;
  }
  const Screen = SCREENS[view];
  return (
    <UiContext.Provider value={ui}>
      <div className="app">
        <header className="bar">
          <span className="brand">{situation.studio || "Zentrale"}</span>
          <nav className="seg" aria-label={t("Views")}><Tabs view={view} go={go} bar={false} /></nav>
          <div className="right">
            <span className="state"><span className={"dot" + (situation.paused ? " off" : "")} /><span>{situation.paused ? t("Paused") : t("Running")}</span></span>
            <span>
              {situation.paused ? <button className="pillbtn pri" onClick={() => void post("/resume")}>{t("Resume")}</button>
                : <button className="round" aria-label={t("Pause everything")} onClick={() => setAsking(true)}><Icon d={ICONS.pause} /></button>}
            </span>
          </div>
        </header>
        <main className={"wrap" + (view === "ceo" ? " fit" : "")}>
          {asking && (
            <div className="alert">
              <p><b>{t("Pause everything?") + " "}</b>{t("Everyone stops right away and continues at the same point after \"Resume\".")}</p>
              <button className="pillbtn" onClick={() => setAsking(false)}>{t("Cancel")}</button>
              <button className="pillbtn pri" onClick={() => { setAsking(false); void post("/pause"); }}>{t("Pause")}</button>
            </div>
          )}
          <Screen />
          <p className="foot">{t("As of {time} · refreshes every 30 seconds", { time: situation.now.slice(11, 16) })}</p>
          {file && <FileSheet file={file} close={() => setFile(null)} />}
          {welcomeOpen && situation.welcome && <Welcome close={() => {
            setWelcomeOpen(false);
            go("today");
            void post("/welcome");
          }} />}
        </main>
        <nav className="tabbar" aria-label={t("Views")}><Tabs view={view} go={go} bar /></nav>
      </div>
    </UiContext.Provider>
  );
}
