import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { locale, setTexts, t } from "../i18n.js";
import type { Texts } from "../i18n.js";

// The setup in the browser: tpng without a company opens this. The founder picks the work an AI employee takes over,
// says a little about it and what the employee may do on its own, then signs in the AI and starts; the employee takes
// shape beside the questions, and at the end the browser goes on to HQ.

interface Choice { value: string; label: string; hint?: string }
interface Job { value: string; label: string; text: string; person: string; picture: string; duties: string[]; counts: string; first: string;
  freedom: { action: string; label: string }[] }
interface Page { url: string; title: string; description: string; site: string }
export interface SetupState {
  setup: true;
  run?: string;
  texts?: Texts;
  ui: string;
  ui_languages: string[];
  guess: { founder: string; language: string };
  jobs: Job[];
  channels: string[];
  per_week: number[];
  ai_week: Choice[];
  page: Page | null;
  languages: string[];
  customers_own: string;
  runtimes: Choice[];
  company: { name: string; goal: string | null; team: string[]; person?: string | null } | null;
  sign_in: { runtime: string; title: string; ready: boolean; busy: boolean; url: string | null; error: string | null; terminal: boolean } | null;
  started: boolean;
  welcome?: { writing: boolean; done: boolean };
}

/** The setup's state, or null when this page is a company's HQ. */
export async function setupState(): Promise<SetupState | null> {
  try {
    const r = await fetch("/setup/state", { cache: "no-store" });
    if (!r.ok || !(r.headers.get("Content-Type") ?? "").includes("json")) return null;
    const s = (await r.json()) as SetupState;
    return s.setup ? { ...s, run: r.headers.get("X-Setup-Run") ?? undefined } : null;
  } catch {
    return null;
  }
}

/** Takes the setup's words before it renders. */
export function setupTexts(s: SetupState): void {
  setTexts(s.texts);
  document.title = "tpng · " + t("Setup");
  document.documentElement.lang = (s.texts?.locale ?? "en").slice(0, 2);
}

type Level = "ask" | "self" | "never";
/** What the founder said about a job: the mailbox or program, and the work in their words. */
interface Said { tool?: string; describe?: string }
interface Answers { company: string; what: string; link: string; jobs: string[]; channels: string[]; per_week: number; said: Record<string, Said>;
  freedom: Record<string, Level>; founder: string; language: string; public_language: string; runtime: string; ai_week: string }

type Id = "welcome" | "name" | "job" | "detail" | "detail2" | "perms" | "you" | "review" | "signin" | "launch";

const questionsFor = (count: number): Id[] => ["welcome", "name", "job", "detail", ...(count > 1 ? ["detail2" as const] : []), "perms", "you", "review"];
const KEPT = "tpng-setup";
type Fields = Omit<Answers, "freedom" | "runtime" | "ai_week">;
interface Draft { run: string; a: Fields; id: Id; languageChosen: boolean }
const fields = ({ company, what, link, jobs, channels, per_week, said, founder, language, public_language }: Fields): Fields =>
  ({ company, what, link, jobs, channels, per_week, said, founder, language, public_language });
const told = (a: Fields, job?: string) => job === "social" ? a.channels.length > 0 : job === "other" ? Boolean(a.said.other?.describe?.trim()) : true;

// A tab can outlive its setup. Only resume valid questions from this run, and always review control again.
function resume(s: SetupState): Draft | null {
  if (!s.run || s.company || s.started) return null;
  try {
    const d = JSON.parse(sessionStorage.getItem(KEPT) ?? "null") as Draft | null;
    if (!d || d.run !== s.run || typeof d.languageChosen !== "boolean") return null;
    const a = fields(d.a);
    const known = (job: string) => s.jobs.some((j) => j.value === job);
    if (![a.company, a.what, a.link, a.founder].every((v) => typeof v === "string") || !s.languages.includes(a.language)
      || !["same", s.customers_own, ...s.languages].includes(a.public_language) || !s.per_week.includes(a.per_week)
      || !Array.isArray(a.jobs) || a.jobs.length > 2 || new Set(a.jobs).size !== a.jobs.length || !a.jobs.every(known)
      || !Array.isArray(a.channels) || new Set(a.channels).size !== a.channels.length || !a.channels.every((v) => s.channels.includes(v))
      || !a.said || typeof a.said !== "object" || Array.isArray(a.said)) return null;
    for (const [job, detail] of Object.entries(a.said)) {
      const tools = job === "mails" ? MAILBOXES : job === "offers" ? PROGRAMS : [];
      if (!known(job) || !detail || typeof detail !== "object" || Array.isArray(detail)
        || (detail.tool !== undefined && !tools.includes(detail.tool))
        || Object.entries(detail).some(([key, value]) => !["describe", "tool"].includes(key) || typeof value !== "string")) return null;
    }
    const id = d.id === "you" || d.id === "review" ? "perms" : d.id;
    if (!questionsFor(a.jobs.length).includes(id) || (!["welcome", "name"].includes(id) && !a.company.trim())
      || (["detail", "detail2", "perms"].includes(id) && !a.jobs.length) || (id === "detail2" && !told(a, a.jobs[0]))
      || (id === "perms" && !a.jobs.every((job) => told(a, job)))) return null;
    return { run: s.run, a, id, languageChosen: d.languageChosen };
  } catch {
    return null;
  }
}

/** Keep answers until the company is made. After a failed write discard the older copy if storage allows it. */
export function keepSetup(run: string | undefined, a: Answers, id: Id, languageChosen: boolean): void {
  if (run && (id !== "welcome" || a.company || a.what || a.link)) {
    try {
      sessionStorage.setItem(KEPT, JSON.stringify({ run, a: fields(a), id, languageChosen } satisfies Draft));
      return;
    } catch { /* no room, or storage is blocked */ }
  }
  try { sessionStorage.removeItem(KEPT); } catch { /* storage is optional */ }
}

/** The part of the setup a screen belongs to, shown above the question. */
const PART: Partial<Record<Id, string>> = { name: "Your business", job: "The work", perms: "Control", you: "You", review: "Ready" };

/** What the founder picks from for the mailbox and for the program quotes are written in today. */
const MAILBOXES = ["Gmail", "Outlook", "Another mailbox"];
const PROGRAMS = ["Word or Excel", "lexoffice", "sevDesk", "Another program"];
const LEVELS: [Level, string][] = [["ask", "Asks you"], ["self", "On its own"], ["never", "Never"]];

/** A job's name inside a sentence: English writes it small, German keeps its nouns capitalised. */
const inSentence = (label: string) => (locale().startsWith("en") ? t(label).toLowerCase() : t(label));
const listed = (items: string[]) => (items.length > 1 ? t("{a} and {b}", { a: items.slice(0, -1).join(", "), b: items[items.length - 1] }) : items[0] ?? "");

function Cards({ items, value, pick }: { items: Choice[]; value: string; pick: (v: string) => void }) {
  return (
    <div className="sx-choices" role="radiogroup">
      {items.map((c, i) => (
        <button key={c.value} type="button" role="radio" aria-checked={value === c.value} className={"sx-choice" + (value === c.value ? " on" : "")}
          onClick={() => pick(c.value)}>
          <kbd>{i + 1}</kbd>
          <span><b>{t(c.label)}</b>{c.hint && <small>{t(c.hint)}</small>}</span>
        </button>
      ))}
    </div>
  );
}

function Pills({ items, on, pick, label }: { items: string[]; on: (v: string) => boolean; pick: (v: string) => void; label: string }) {
  return (
    <div className="sx-pills" role="group" aria-label={label}>
      {items.map((v) => (
        <button key={v} type="button" className={"sx-pill" + (on(v) ? " on" : "")} aria-pressed={on(v)} onClick={() => pick(v)}>{t(v)}</button>
      ))}
    </div>
  );
}

/** The actions outside the chosen jobs need a setting for: one row per action, named by every job that has it. */
function freedomRows(jobs: Job[]): { action: string; label: string }[] {
  const rows = new Map<string, string[]>();
  for (const j of jobs) for (const f of j.freedom) rows.set(f.action, [...(rows.get(f.action) ?? []), t(f.label)]);
  return [...rows].map(([action, labels]) => ({ action, label: labels.join(", ") }));
}

/**
 * What goes out, under the level the founder chose. The setup keeps a first contact on "ask", so it still asks when mails go out on
 * their own; "uninvited", because a pitch to an editorial team that invites contributions counts as a mail (mailFreedom in freedom.ts).
 */
function whatGoesOut(jobs: Job[], freedom: Answers["freedom"]): [string, string[]][] {
  const rows = freedomRows(jobs);
  const at = (level: Level) => rows.filter((r) => (freedom[r.action] ?? "ask") === level).map((r) => r.label);
  const lists: [string, string[]][] = [
    [t("Asks you first"), [...at("ask"), ...(freedom.mail === "self" && rows.some((r) => r.action === "mail") ? [t("Uninvited first mails to companies")] : [])]],
    [t("May do on its own"), at("self")], [t("Never"), at("never")]];
  return lists.filter(([, labels]) => labels.length);
}

/** A job's first result; post drafts wait for the founder's yes only when posts ask first. */
const firstResult = (j: Job, freedom: Answers["freedom"]) => t((freedom.post ?? "ask") === "ask" ? j.first : j.first.replace(" waiting for your yes", ""));

/** The employee as it takes shape: who, the work, what it may do, what counts and the first result. */
export function Preview({ a, jobs, full }: { a: Answers; jobs: Job[]; full?: boolean }) {
  const channels = listed(a.channels.length ? a.channels : ["Instagram"]);
  return (
    <div className={"sx-card" + (full ? " full" : "")}>
      <p className="lbl">{a.company.trim() || t("Your business")}</p>
      {jobs.length === 0 ? <p className="sx-sub">{t("Choose the work, and your employee appears here.")}</p> : (
        <>
          <div className="sx-team">
            {jobs.map((j, i) => (
              <div key={j.value} className="sx-member" style={{ animationDelay: `${i * 70}ms` }}>
                <span className="av s"><img src={`/assets/team/${j.picture}.jpg`} alt="" /></span>
                <span><b>{j.person}</b><small>{t("your employee for {x}", { x: inSentence(j.label) })}</small></span>
              </div>
            ))}
          </div>
          <div className="sx-list">
            <p className="lbl">{t("The work")}</p>
            {jobs.flatMap((j) => j.duties).map((d) => <span key={d}>{t(d, { n: a.per_week, channels })}</span>)}
          </div>
          {whatGoesOut(jobs, a.freedom).map(([title, labels]) => (
            <div key={title} className="sx-list">
              <p className="lbl">{title}</p>
              {labels.map((x) => <span key={x}>{x}</span>)}
            </div>
          ))}
          <div className="sx-list">
            <p className="lbl">{t("What counts")}</p>
            <span>{jobs.map((j) => t(j.counts)).join(" · ")}</span>
            <span className="sx-first">{t("First: {x}", { x: firstResult(jobs[0], a.freedom) })}</span>
          </div>
        </>
      )}
    </div>
  );
}

export function Setup({ first }: { first: SetupState }) {
  const [s, setS] = useState(first);
  const [kept] = useState(() => resume(first));
  const [a, setA] = useState<Answers>({
    company: "", what: "", link: "", jobs: [], channels: ["Instagram"], per_week: first.per_week[1] ?? 3, said: {},
    founder: first.guess.founder, language: first.guess.language, public_language: "same", ...kept?.a,
    freedom: {}, runtime: first.runtimes[0]?.value ?? "codex", ai_week: "30",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [languageChosen, setLanguageChosen] = useState(kept?.languageChosen ?? false);
  const jobs = a.jobs.map((v) => s.jobs.find((j) => j.value === v)).filter((j): j is Job => Boolean(j));
  const lead = jobs[0];
  const names = listed(jobs.map((j) => j.person));

  const ids = useMemo<Id[]>(() => (s.company ? ["signin", "launch"] : questionsFor(a.jobs.length)),
    [s.company, a.jobs.length]);
  const [id, setId] = useState<Id>(first.company ? "signin" : kept?.id ?? "welcome");
  useEffect(() => keepSetup(s.company || s.started ? undefined : first.run, a, id, languageChosen), [a, id, languageChosen, s.company, s.started, first.run]);
  const at = Math.max(0, ids.indexOf(id));
  const questions: Id[] = ids.filter((x) => !["welcome", "review", "signin", "launch"].includes(x));
  const progress = s.company ? (s.sign_in?.ready ? 0.95 : 0.85) : id === "review" ? 0.8
    : Math.min(0.8, ((questions.indexOf(id) + 1) / (questions.length + 1)) * 0.8);

  const set = <K extends keyof Answers>(k: K) => (v: Answers[K]) => setA((x) => ({ ...x, [k]: v }));
  const go = useCallback((to: Id) => {
    // Two different jobs can share an action. Do not carry a grant back into a changed assignment.
    if (["name", "job", "detail", "detail2"].includes(to)) setA((x) => ({ ...x, freedom: {} }));
    setError("");
    setId(to);
    window.scrollTo(0, 0);
  }, []);
  const next = useCallback(() => {
    const n = ids[at + 1];
    if (n) go(n);
  }, [ids, at, go]);
  const back = () => at > 0 && go(ids[at - 1]);

  const reload = useCallback(async () => {
    const n = await setupState();
    if (n && n.run !== first.run) location.reload();
    else if (n) setS(n);
  }, [first.run]);
  // while the sign-in runs in another window, the page looks every two seconds whether it is done
  useEffect(() => {
    if (!s.company || (s.sign_in?.ready && (s.welcome?.done || !s.welcome?.writing))) return;
    const timer = setInterval(() => void reload(), 2000);
    // a browser slows the timer of a tab in the background, and the founder signs in in another window: coming back
    // to this tab looks at once
    const back = () => document.visibilityState === "visible" && void reload();
    document.addEventListener("visibilitychange", back);
    addEventListener("focus", back);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", back);
      removeEventListener("focus", back);
    };
  }, [s.company, s.sign_in?.ready, reload]);
  useEffect(() => {
    if (id === "signin" && s.sign_in?.ready) {
      const timer = setTimeout(() => go("launch"), 900);
      return () => clearTimeout(timer);
    }
  }, [id, s.sign_in?.ready, go]);

  async function post<T>(path: string, data: unknown = {}): Promise<T> {
    const headers: Record<string, string> = { "X-HQ": "1", "Content-Type": "application/json" };
    if (first.run) headers["X-Setup-Run"] = first.run;
    const r = await fetch(path, { method: "POST", headers, body: JSON.stringify(data) });
    if (r.status === 409 && first.run) location.reload();
    if (!r.ok) throw new Error((await r.text()).trim() || t("That did not work ({code}).", { code: r.status }));
    return (await r.json()) as T;
  }
  const act = async (run: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await run();
    } catch (e) {
      setError(t((e as Error).message));
    } finally {
      setBusy(false);
    }
  };
  const readLink = () => act(async () => {
    if (a.link.trim()) {
      await post("/setup/read", { link: a.link });
      await reload();
    }
    next();
  });
  const about = (job?: string) => (job ? { channels: a.channels, per_week: a.per_week, ...a.said[job] } : undefined);
  const create = () => act(async () => {
    const public_language = a.public_language === "same" ? a.language : a.public_language;
    const freedom = Object.fromEntries(freedomRows(jobs).map((r) => [r.action, a.freedom[r.action] ?? "ask"]));
    setS(await post<SetupState>("/setup/company", { company: a.company, what: a.what, link: a.link, jobs: a.jobs, founder: a.founder, language: a.language,
      public_language, runtime: a.runtime, ai_week: a.ai_week, freedom, detail: about(a.jobs[0]), second: about(a.jobs[1]) }));
    go("signin");
  });
  const signIn = () => act(async () => setS(await post<SetupState>("/setup/signin")));
  // the whole setup switches its language; the employee writes in it too, unless the founder chose its language already
  const switchLanguage = (language: string) => act(async () => {
    const n = await post<SetupState>("/setup/language", { language });
    setupTexts(n);
    setS(n);
    if (!languageChosen) setA((x) => ({ ...x, language }));
  });
  const start = () => act(async () => {
    const r = await post<{ zentrale: string }>("/setup/launch");
    location.href = r.zentrale;
  });

  // whoever has the customer mails leads, as the company is set up
  const toggleJob = (v: string) => setA((x) => ({ ...x, jobs: (x.jobs.includes(v) ? x.jobs.filter((j) => j !== v) : [...x.jobs, v].slice(-2))
    .sort((p, q) => Number(q === "mails") - Number(p === "mails")) }));
  const toggleChannel = (v: string) => setA((x) => ({ ...x, channels: x.channels.includes(v) ? x.channels.filter((c) => c !== v) : [...x.channels, v] }));

  const valid: Partial<Record<Id, boolean>> = {
    name: a.company.trim() !== "", job: jobs.length > 0,
    detail: told(a, jobs[0]?.value), detail2: told(a, jobs[1]?.value),
  };
  const ok = valid[id] ?? true;
  const action: Partial<Record<Id, () => void>> = { name: () => void readLink(), review: () => void create(), signin: () => void signIn(),
    launch: () => void start() };
  const proceed = () => {
    if (!ok || busy) return;
    if (id === "signin" && (s.sign_in?.ready || s.sign_in?.busy || s.sign_in?.terminal)) return;
    (action[id] ?? next)();
  };

  // Enter goes on, a number picks a job
  const keys = useRef<{ proceed: () => void; pick?: (i: number) => void }>({ proceed });
  keys.current = { proceed, pick: id === "job" ? (i) => s.jobs[i] && toggleJob(s.jobs[i].value) : undefined };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const area = e.target instanceof HTMLTextAreaElement;
      const typing = area || e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement;
      if (e.key === "Enter" && (!area || e.metaKey || e.ctrlKey) && !(e.target instanceof HTMLButtonElement)) {
        e.preventDefault();
        keys.current.proceed();
      } else if (/^[1-9]$/.test(e.key) && !typing) keys.current.pick?.(Number(e.key) - 1);
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);

  const ask = (q: string, hint?: string, part?: string) => (
    <>
      <p className="sx-eyebrow">{part ?? t(PART[id] ?? "tpng")}</p>
      <h1 className="sx-h">{q}</h1>
      {hint && <p className="sx-hint">{hint}</p>}
    </>
  );
  const languages = s.languages.map((l) => ({ value: l, label: l }));
  const person = s.company?.person || names;
  const weekly = (n: number) => t("{n} a week", { n });

  const detail = (job?: Job): React.ReactNode => {
    const part = t(job?.label ?? "");
    const said = a.said[job?.value ?? ""] ?? {};
    const say = (k: keyof Said) => (v: string) => set("said")({ ...a.said, [job?.value ?? ""]: { ...said, [k]: v } });
    switch (job?.value) {
      case "social":
        return (
          <>
            {ask(t("Where and how often should {x} post?", { x: job.person }), undefined, part)}
            <Pills label={t("Channels")} items={s.channels} on={(v) => a.channels.includes(v)} pick={toggleChannel} />
            <Pills label={t("Posts a week")} items={s.per_week.map(weekly)} on={(v) => v === weekly(a.per_week)}
              pick={(v) => set("per_week")(s.per_week.find((n) => weekly(n) === v) ?? 3)} />
            <p className="sx-sub">{t("You connect the accounts in HQ afterwards, with your own sign-in. Until then {x} writes drafts.", { x: job.person })}</p>
          </>
        );
      case "mails":
        return (
          <>
            {ask(t("Which mailbox, and what are the mails mostly about?"), undefined, part)}
            <Pills label={t("Mailbox")} items={MAILBOXES} on={(v) => said.tool === v} pick={say("tool")} />
            <textarea className="sx-input area" value={said.describe ?? ""} onChange={(e) => say("describe")(e.target.value)} rows={4}
              placeholder={t("for example: {x}", { x: t("questions about delivery times, special requests, returns") })} />
          </>
        );
      case "offers":
        return (
          <>
            {ask(t("What do you write quotes and invoices with today?"), undefined, part)}
            <Pills label={t("Program")} items={PROGRAMS} on={(v) => said.tool === v} pick={say("tool")} />
            <p className="sx-sub">{t("Afterwards upload two old quotes in HQ, so {x} knows your layout and your prices.", { x: job.person })}</p>
          </>
        );
      default:
        return (
          <>
            {ask(t("Describe the work the way you would explain it to a temp."), undefined, part)}
            <textarea className="sx-input area" value={said.describe ?? ""} onChange={(e) => say("describe")(e.target.value)} autoFocus rows={5}
              placeholder={t("What needs doing, how often, and how do you tell it was done well?")} />
          </>
        );
    }
  };

  const screen = (): React.ReactNode => {
    switch (id) {
      case "welcome":
        return (
          <>
            <p className="sx-eyebrow">tpng</p>
            <h1 className="sx-h big">{a.founder ? t("Hi {x}. Let's set up your AI employee.", { x: a.founder }) : t("Let's set up your AI employee.")}</h1>
            <p className="sx-hint">{t("It takes over a job that is left undone today. You decide what it may do on its own and what it asks you about, and you always see what it did. This takes about five minutes.")}</p>
          </>
        );
      case "name":
        return (
          <>
            {ask(t("What is your business called, and where can people see it?"))}
            <label className="sx-row"><span>{t("Name")}</span>
              <input className="sx-input" value={a.company} onChange={(e) => set("company")(e.target.value)} autoFocus
                placeholder={t("for example: {x}", { x: "Northwind Studio" })} /></label>
            <label className="sx-row"><span>{t("What you sell, in a few words")}</span>
              <input className="sx-input small" value={a.what} onChange={(e) => set("what")(e.target.value)}
                placeholder={t("for example: {x}", { x: t("handmade candles, from 18 € each") })} /></label>
            <label className="sx-row"><span>{t("Website, shop or social profile: your employee reads it to understand your business")}</span>
              <input className="sx-input small" value={a.link} onChange={(e) => set("link")(e.target.value)} inputMode="url" placeholder="yourbusiness.com" /></label>
            {busy && <p className="sx-note"><span className="sx-spin" /> {t("Reading your page …")}</p>}
            {error && !busy && <button className="sx-ghost" onClick={next}>{t("Go on without reading it")}</button>}
          </>
        );
      case "job":
        return (
          <>
            {ask(t("Which work should it take off your hands?"), t("Choose one, at most two. You get an employee of its own for each."))}
            <div className="sx-choices" role="group">
              {s.jobs.map((j, i) => (
                <button key={j.value} type="button" aria-pressed={a.jobs.includes(j.value)} className={"sx-choice" + (a.jobs.includes(j.value) ? " on" : "")}
                  onClick={() => toggleJob(j.value)}>
                  <kbd>{i + 1}</kbd>
                  <span><b>{t(j.label)}</b><small>{t(j.text)}</small></span>
                </button>
              ))}
            </div>
          </>
        );
      case "detail":
        return detail(jobs[0]);
      case "detail2":
        return detail(jobs[1]);
      case "perms":
        return (
          <>
            {ask(t("What may it do on its own, and what does it ask you about?"),
              kept?.id === "perms" ? t("Your answers are back. Check the permissions and the AI limit again.")
                : t("Drafting is always allowed. Everything someone else sees you set here, and later at any time in HQ."))}
            <div className="sx-perms">
              {freedomRows(jobs).map((r) => (
                <div key={r.action} className="sx-perm">
                  <span>{r.label}</span>
                  <span className="sx-seg" role="radiogroup" aria-label={r.label}>
                    {LEVELS.map(([v, l]) => {
                      const on = (a.freedom[r.action] ?? "ask") === v;
                      return <button key={v} type="button" role="radio" aria-checked={on} className={on ? "on" : ""}
                        onClick={() => set("freedom")({ ...a.freedom, [r.action]: v })}>{t(l)}</button>;
                    })}
                  </span>
                </div>
              ))}
            </div>
            <div className="sx-perms">
              <div className="sx-perm">
                <span>{t("How much may the AI work at most?")}</span>
                <span className="sx-seg" role="radiogroup" aria-label={t("How much may the AI work at most?")}>
                  {s.ai_week.map((w) => <button key={w.value} type="button" role="radio" aria-checked={a.ai_week === w.value}
                    className={a.ai_week === w.value ? "on" : ""} onClick={() => set("ai_week")(w.value)}>{t(w.label)}</button>)}
                </span>
              </div>
            </div>
            <p className="sx-sub">{t("That is {x}.", { x: t(s.ai_week.find((w) => w.value === a.ai_week)?.hint ?? "") })} {t("Then it stops and tells you. You can still write to it and raise the limit in HQ.")}</p>
          </>
        );
      case "you":
        return (
          <>
            {ask(t("What should {x} call you, and which AI do you use?", { x: names }))}
            <label className="sx-row"><span>{t("Your first name")}</span><input className="sx-input small" value={a.founder} onChange={(e) => set("founder")(e.target.value)} /></label>
            <label className="sx-row"><span>{t("Writes to you in")}</span>
              <select className="sx-input small" value={a.language} onChange={(e) => { setLanguageChosen(true); set("language")(e.target.value); }}>
                {languages.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
              </select>
            </label>
            <label className="sx-row"><span>{t("And to customers in")}</span>
              <select className="sx-input small" value={a.public_language} onChange={(e) => set("public_language")(e.target.value)}>
                <option value="same">{t("Same as with me ({x})", { x: a.language })}</option>
                <option value={s.customers_own}>{t("The language each customer writes in")}</option>
                {languages.filter((l) => l.value !== a.language).map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
              </select>
            </label>
            {s.runtimes.length > 1 && <Cards items={s.runtimes} value={a.runtime} pick={set("runtime")} />}
            <p className="sx-sub">{t("ChatGPT runs on the plan you already pay for. Claude needs an API key, billed by use.")}</p>
            {a.jobs.some((j) => j === "mails" || j === "offers") && <p className="sx-sub">{t("For your customers' data use ChatGPT Business: there OpenAI does not train on it.")}</p>}
          </>
        );
      case "review":
        return (
          <>
            {ask(jobs.length > 1 ? t("These are {x}.", { x: names })
              : t("This is {x}, your employee for {y}.", { x: names, y: inSentence(lead?.label ?? "") }))}
            <p className="sx-hint">{t("{x} starts right away, tonight too. First: {y}. You find everything in HQ and hear as soon as something needs your yes.",
              { x: lead?.person ?? "", y: lead ? firstResult(lead, a.freedom) : "" })}</p>
            <div className="sx-summary">
              {([["name", t("Business"), a.company], ["job", t("The work"), listed(jobs.map((j) => t(j.label)))],
                ...whatGoesOut(jobs, a.freedom).map(([title, labels]) => ["perms", title, labels.join(", ")]),
                ["perms", t("Limit for the AI"), t(s.ai_week.find((w) => w.value === a.ai_week)?.hint ?? "")],
                ["you", t("You"), a.founder]] as [Id, string, string][])
                .filter(([, , v]) => v).map(([to, name, v]) => (
                  <button key={name} className="sx-line" onClick={() => go(to)}><span>{name}</span><b>{v}</b><i>{t("Change")}</i></button>
                ))}
            </div>
            <div className="sx-mobile"><Preview a={a} jobs={jobs} full /></div>
          </>
        );
      case "signin":
        return (
          <>
            <p className="sx-eyebrow">{t("Almost there")}</p>
            <h1 className="sx-h">{s.sign_in?.ready ? t("{x} is connected.", { x: s.sign_in.title }) : t("Connect your AI")}</h1>
            {s.sign_in?.ready ? <p className="sx-ok">✓ {t("{x} has a sign-in of their own.", { x: person })}</p>
              : s.sign_in?.terminal ? (
                <>
                  <p className="sx-hint">{t("{x} signs in in the terminal: run tpng setup there, then come back.", { x: s.sign_in.title })}</p>
                  <button className="sx-ghost" onClick={() => void reload()}>{t("Check again")}</button>
                </>
              ) : s.sign_in?.busy ? (
                <>
                  <p className="sx-note"><span className="sx-spin" /> {t("A window from OpenAI opened. Sign in there; this page goes on by itself.")}</p>
                  {s.sign_in.url && <a className="textbtn" href={s.sign_in.url} target="_blank" rel="noreferrer">{t("No window? Open the sign-in")}</a>}
                </>
              ) : (
                <>
                  <p className="sx-hint">{t("Sign in with your ChatGPT account. {x} gets a sign-in of their own; your own Codex stays as it is.", { x: person })}</p>
                  {s.sign_in?.error && <p className="sx-error">{t(s.sign_in.error)}</p>}
                </>
              )}
          </>
        );
      case "launch":
        return (
          <>
            <p className="sx-eyebrow">{t("Ready")}</p>
            <h1 className="sx-h big">{busy ? t("{x} is getting started …", { x: person }) : t("{x} is ready.", { x: person })}</h1>
            <p className="sx-hint">{busy ? t("{x} finishes a welcome for you; this can take up to two minutes. Then you see HQ.", { x: person })
              : t("When you start, {x} gets to work right away.", { x: person })}</p>
            {s.welcome?.done ? <p className="sx-ok">✓ {t("{x} has written you a welcome.", { x: person })}</p>
              : s.welcome?.writing && <p className="sx-note"><span className="sx-spin" /> {t("{x} is writing you a welcome …", { x: person })}</p>}
          </>
        );
    }
  };

  const label: Partial<Record<Id, string>> = { welcome: t("Let's start"), review: t("Set up {x}", { x: names }), signin: t("Sign in with ChatGPT"),
    launch: t("Start {x}", { x: person }) };
  const hideMain = id === "signin" && Boolean(s.sign_in?.ready || s.sign_in?.terminal || s.sign_in?.busy);

  return (
    <div className="sx">
      <div className="sx-progress" aria-hidden="true"><i style={{ width: `${Math.round(progress * 100)}%` }} /></div>
      <header className="sx-top">
        <span className="brand">tpng</span>
        <span className="sx-top-r">
          {questions.includes(id) && <span className="lbl">{t("{n} of {total}", { n: questions.indexOf(id) + 1, total: questions.length })}</span>}
          <span className="sx-lang" role="group" aria-label={t("Language")}>
            {s.ui_languages.map((l) => (
              <button key={l} className={l === s.ui ? "on" : ""} aria-pressed={l === s.ui} onClick={() => l !== s.ui && void switchLanguage(l)}>{l}</button>
            ))}
          </span>
        </span>
      </header>
      <main className={"sx-main" + (id === "welcome" || id === "launch" ? " solo" : "")}>
        <section className="sx-q" key={id} aria-live="polite">
          {screen()}
          {error && <p className="sx-error" role="alert">{error}</p>}
          <div className="sx-actions">
            {!hideMain && (
              <button className="sx-next" disabled={!ok || busy} onClick={proceed}>
                {label[id] ?? t("Continue")} <kbd>↵</kbd>
              </button>
            )}
            {at > 0 && !s.company && <button className="sx-back" onClick={back}>{t("Back")}</button>}
          </div>
        </section>
        {id !== "welcome" && id !== "launch" && (!s.company || jobs.length > 0) && (
          <aside className="sx-side"><Preview a={a} jobs={jobs} /></aside>
        )}
      </main>
    </div>
  );
}
