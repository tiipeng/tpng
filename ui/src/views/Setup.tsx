import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { locale, setTexts, t } from "../i18n.js";
import type { Texts } from "../i18n.js";

// The setup in the browser: tpng without a company opens this. One question at a time, the company taking shape beside
// it as the founder answers, then the AI's sign-in and the start; at the end the browser goes on to HQ.

interface Choice { value: string; label: string; hint?: string }
interface Member { unit: string; person: string; title: string; does: string; picture: string | null }
interface Kind { value: string; label: string; ask: [[string, string], [string, string]] | null; goal: string; price: string; contact: number;
  sale: number; team: Member[] }
interface Stage { value: string; label: string; next: string; metrics: string[]; deadlines: { after: number | "contact" | "sale"; what: string }[] }
interface Page { url: string; title: string; description: string; site: string }
export interface SetupState {
  setup: true;
  texts?: Texts;
  ui: string;
  ui_languages: string[];
  guess: { founder: string; language: string };
  kinds: Kind[];
  stages: Stage[];
  page: Page | null;
  languages: string[];
  customers_own: string;
  budgets: number[];
  presets: Choice[];
  runtimes: Choice[];
  company: { name: string; goal: string | null; team: string[] } | null;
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
    return s.setup ? s : null;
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

async function post<T>(path: string, data: unknown = {}): Promise<T> {
  const r = await fetch(path, { method: "POST", headers: { "X-HQ": "1", "Content-Type": "application/json" }, body: JSON.stringify(data) });
  if (!r.ok) throw new Error((await r.text()).trim() || t("That did not work ({code}).", { code: r.status }));
  return (await r.json()) as T;
}

type Answers = { company: string; link: string; template: string; what: string; who: string; goal: string; stage: string; price: string;
  tried: string; founder: string; language: string; public_language: string; budget: string; otherBudget: string; preset: string; never: string;
  runtime: string };

type Id = "welcome" | "name" | "link" | "kind" | "what" | "who" | "goal" | "stage" | "price" | "tried" | "you" | "budget" | "freedom" | "never"
  | "ai" | "review" | "signin" | "launch";

/** The part of the setup a screen belongs to, shown above the question. */
const PART: Partial<Record<Id, string>> = { name: "Your business", link: "Your business", kind: "Your business", what: "Your business",
  who: "Your business", goal: "Your business", stage: "Your business", price: "Your business", tried: "Your business", you: "You and your team",
  budget: "You and your team", freedom: "You and your team", never: "You and your team", ai: "Your AI", review: "Your team" };

const initials = (name: string) => name.split(/\s+/).map((w) => w[0] ?? "").join("").slice(0, 2).toUpperCase();
const day = (days: number) => new Date(Date.now() + days * 86_400_000).toLocaleDateString(locale(), { day: "numeric", month: "long" });

function Cards({ items, value, pick, columns }: { items: Choice[]; value: string; pick: (v: string) => void; columns?: number }) {
  return (
    <div className="sx-choices" role="radiogroup" style={columns ? { gridTemplateColumns: `repeat(${columns},minmax(0,1fr))` } : undefined}>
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

/** The company as it takes shape: what the team will read about it, who works on it, what counts and by when. */
function Preview({ s, a, kind, stage, full, means }: { s: SetupState; a: Answers; kind?: Kind; stage?: Stage; full?: boolean; means?: boolean }) {
  const what = a.what.trim() || t("your product");
  const who = a.who.trim() || t("the people who need it");
  const raw = a.template === "own" ? a.goal.trim() : kind?.goal ? t(kind.goal, { what, who }) : "";
  const goal = raw.charAt(0).toUpperCase() + raw.slice(1);
  const preset = s.presets.find((p) => p.value === a.preset);
  const budget = a.budget === "other" ? a.otherBudget || "0" : a.budget;
  return (
    <div className={"sx-card" + (full ? " full" : "")}>
      <p className="lbl">{t("Your company")}</p>
      <h2 className="sx-name">{a.company.trim() || t("Your company")}</h2>
      {s.page && (
        <a className="sx-page" href={s.page.url} target="_blank" rel="noreferrer">
          <small>{s.page.site}</small><b>{s.page.title}</b>{s.page.description && <span>{s.page.description}</span>}
        </a>
      )}
      {goal && <p className="sx-goal">{goal}{stage?.next ? " " + t(stage.next) : ""}</p>}
      <div className="sx-team">
        <div className="sx-member"><span className="av s"><img src="/assets/team/penguin.jpg" alt="" /></span>
          <span><b>CEO</b><small>{t("leads the team and talks to you")}</small></span></div>
        {(kind?.team ?? []).map((m, i) => (
          <div key={m.unit} className="sx-member" style={{ animationDelay: `${i * 70}ms` }}>
            <span className="av s">{m.picture ? <img src={`/assets/team/${m.picture}.jpg`} alt="" /> : initials(m.person)}</span>
            <span><b>{m.person} <i>{t(m.title)}</i></b><small>{t(m.does)}</small></span>
          </div>
        ))}
      </div>
      {stage && kind && (
        <div className="sx-measure">
          <p className="lbl">{t("What counts")}</p>
          <p>{stage.metrics.map((m) => t(m)).join(" · ")}</p>
          <p className="lbl">{t("First deadlines")}</p>
          <ul>
            {stage.deadlines.map((d) => {
              const days = d.after === "contact" ? kind.contact : d.after === "sale" ? kind.sale : d.after;
              return <li key={d.what}><b>{day(days)}</b> {t(d.what)}</li>;
            })}
          </ul>
        </div>
      )}
      {means && (preset || budget) && (
        <p className="sx-chips">
          {budget && <span>{t("{x} € a month", { x: budget })}</span>}
          {preset && <span>{t(preset.label)}</span>}
        </p>
      )}
    </div>
  );
}

export function Setup({ first }: { first: SetupState }) {
  const [s, setS] = useState(first);
  const [a, setA] = useState<Answers>({
    company: "", link: "", template: "", what: "", who: "", goal: "", stage: "", price: "", tried: "", founder: first.guess.founder,
    language: first.guess.language, public_language: "same", budget: "100", otherBudget: "", preset: "balanced", never: "",
    runtime: first.runtimes[0]?.value ?? "codex",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [languageChosen, setLanguageChosen] = useState(false);
  const kind = s.kinds.find((k) => k.value === a.template);
  const stage = s.stages.find((x) => x.value === a.stage);

  const ids = useMemo<Id[]>(() => {
    if (s.company) return ["signin", "launch"];
    const business: Id[] = a.template === "own" ? ["goal"] : ["what", "who"];
    return ["welcome", "name", "link", "kind", ...business, "stage", "price", "tried", "you", "budget", "freedom", "never",
      ...(s.runtimes.length > 1 ? (["ai"] as Id[]) : []), "review"];
  }, [s.company, s.runtimes.length, a.template]);
  const [id, setId] = useState<Id>(first.company ? "signin" : "welcome");
  const at = Math.max(0, ids.indexOf(id));
  const questions: Id[] = ids.filter((x) => x !== "welcome" && x !== "review" && x !== "signin" && x !== "launch");
  const progress = s.company ? (s.sign_in?.ready ? 0.95 : 0.85) : id === "review" ? 0.8
    : Math.min(0.8, ((questions.indexOf(id) + 1) / (questions.length + 1)) * 0.8);

  const set = (k: keyof Answers) => (v: string) => setA((x) => ({ ...x, [k]: v }));
  const go = useCallback((to: Id) => {
    setError("");
    setId(to);
    window.scrollTo(0, 0);
  }, []);
  const nextRef = useRef<() => void>(() => undefined);
  const next = useCallback(() => {
    const n = ids[at + 1];
    if (n) go(n);
  }, [ids, at, go]);
  nextRef.current = next;
  const back = () => at > 0 && go(ids[at - 1]);

  const reload = useCallback(async () => {
    const n = await setupState();
    if (n) setS(n);
  }, []);
  // while the sign-in runs in another window, the page looks every two seconds whether it is done
  useEffect(() => {
    if (!s.company || (s.sign_in?.ready && (s.welcome?.done || !s.welcome?.writing))) return;
    const timer = setInterval(() => void reload(), 2000);
    return () => clearInterval(timer);
  }, [s.company, s.sign_in?.ready, reload]);
  useEffect(() => {
    if (id === "signin" && s.sign_in?.ready) {
      const timer = setTimeout(() => go("launch"), 900);
      return () => clearTimeout(timer);
    }
  }, [id, s.sign_in?.ready, go]);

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
    if (!a.link.trim()) return next();
    await post("/setup/read", { link: a.link });
    await reload();
    next();
  });
  const create = () => act(async () => {
    const budget = a.budget === "other" ? Number(a.otherBudget.replace(",", ".")) || 0 : Number(a.budget);
    const public_language = a.public_language === "same" ? a.language : a.public_language;
    setS(await post<SetupState>("/setup/company", { ...a, budget, public_language }));
    go("signin");
  });
  const signIn = () => act(async () => setS(await post<SetupState>("/setup/signin")));
  // the whole setup switches its language; the team writes in it too, unless the founder chose its language already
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

  // a choice moves on by itself, a moment after it was made
  const choose = (k: keyof Answers) => (v: string) => {
    set(k)(v);
    if (!(k === "budget" && v === "other")) setTimeout(() => nextRef.current(), 260);
  };

  const valid: Partial<Record<Id, boolean>> = {
    name: a.company.trim() !== "", kind: a.template !== "", what: a.what.trim() !== "", goal: a.goal.trim() !== "", stage: a.stage !== "",
    budget: a.budget !== "other" || a.otherBudget.trim() !== "",
  };
  const ok = valid[id] ?? true;
  const action: Partial<Record<Id, () => void>> = { link: () => void readLink(), review: () => void create(), signin: () => void signIn(),
    launch: () => void start() };
  const proceed = () => {
    if (!ok || busy) return;
    if (id === "signin" && (s.sign_in?.ready || s.sign_in?.busy || s.sign_in?.terminal)) return;
    (action[id] ?? next)();
  };

  const budgets: Choice[] = [...s.budgets.map((b) => ({ value: String(b), label: `${b} €` })), { value: "other", label: "Another amount" }];
  const choiceList: Partial<Record<Id, [Choice[], (v: string) => void]>> = {
    kind: [s.kinds, choose("template")], stage: [s.stages, choose("stage")], budget: [budgets, choose("budget")],
    freedom: [s.presets, choose("preset")], ai: [s.runtimes, choose("runtime")],
  };
  const list = choiceList[id];
  // Enter goes on, a number picks a choice
  const keys = useRef<{ proceed: () => void; pick?: (i: number) => void }>({ proceed });
  keys.current = { proceed, pick: list ? (i) => list[0][i] && list[1](list[0][i].value) : undefined };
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

  const ask = (q: string, hint?: string) => (
    <>
      <p className="sx-eyebrow">{t(PART[id] ?? "tpng")}</p>
      <h1 className="sx-h">{q}</h1>
      {hint && <p className="sx-hint">{hint}</p>}
    </>
  );
  const field = (k: keyof Answers, placeholder: string, more: { inputMode?: "url" | "decimal" } = {}) => (
    <input className="sx-input" value={a[k]} onChange={(e) => set(k)(e.target.value)} placeholder={placeholder} autoFocus {...more} />
  );
  const languages = s.languages.map((l) => ({ value: l, label: l }));
  const optional = ["who", "price", "tried", "never"].includes(id);

  const screen = (): React.ReactNode => {
    switch (id) {
      case "welcome":
        return (
          <>
            <p className="sx-eyebrow">tpng</p>
            <h1 className="sx-h big">{a.founder ? t("Hi {x}. Let's build your team.", { x: a.founder }) : t("Let's build your team.")}</h1>
            <p className="sx-hint">{t("A CEO and up to seven specialists for the business you already have. Tell me about it; it takes about three minutes, and everything can be changed later.")}</p>
          </>
        );
      case "name":
        return <>{ask(t("What is your business called?"))}{field("company", t("for example: {x}", { x: "Northwind Studio" }))}</>;
      case "link":
        return (
          <>
            {ask(t("Where can people see it?"), t("A website, an app store page or a shop. The team reads it to learn what you sell."))}
            {field("link", "yourbusiness.com", { inputMode: "url" })}
            {busy && <p className="sx-note"><span className="sx-spin" /> {t("Reading your page …")}</p>}
            {error && !busy && <button className="sx-ghost" onClick={next}>{t("Go on without reading it")}</button>}
          </>
        );
      case "kind":
        return <>{ask(t("What kind of business is it?"), t("This decides who is on your team."))}<Cards items={s.kinds} value={a.template} pick={choose("template")} /></>;
      case "what":
        return (
          <>
            {ask(t(kind?.ask?.[0][0] ?? "What is it?"))}
            {field("what", t("for example: {x}", { x: t(kind?.ask?.[0][1] ?? "") }))}
            {s.page?.description && a.what !== s.page.description && (
              <button className="sx-suggest" onClick={() => set("what")(s.page?.description ?? "")}>
                <small>{t("From your page")}</small>{s.page.description}
              </button>
            )}
          </>
        );
      case "who":
        return <>{ask(t(kind?.ask?.[1][0] ?? "Who is it for?"))}{field("who", t("for example: {x}", { x: t(kind?.ask?.[1][1] ?? "") }))}</>;
      case "goal":
        return <>{ask(t("What should the company achieve? One sentence"))}{field("goal", t("for example: {x}", { x: t("find the first paying customers for my idea") }))}</>;
      case "stage":
        return <>{ask(t("Where does it stand?"), t("This decides what the team measures first."))}<Cards items={s.stages} value={a.stage} pick={choose("stage")} /></>;
      case "price":
        return <>{ask(t("What does it cost?"))}{field("price", kind?.price ? t("for example: {x}", { x: t(kind.price) }) : "")}</>;
      case "tried":
        return (
          <>
            {ask(t("What have you tried so far to find customers?"), t("What worked, what did not. It saves your team from starting over."))}
            <textarea className="sx-input area" value={a.tried} onChange={(e) => set("tried")(e.target.value)} autoFocus rows={4}
              placeholder={t("for example: {x}", { x: t("two posts on Reddit, a few mails to friends; nothing paid yet") })} />
          </>
        );
      case "you":
        return (
          <>
            {ask(t("A little about you"))}
            <label className="sx-row"><span>{t("Your first name")}</span><input className="sx-input small" value={a.founder} onChange={(e) => set("founder")(e.target.value)} /></label>
            <label className="sx-row"><span>{t("The team writes to you in")}</span>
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
          </>
        );
      case "budget":
        return (
          <>
            {ask(t("What may the team spend each month?"), t("On tools and ads, booked with its purpose. Your AI plan is extra."))}
            <Cards items={budgets} value={a.budget} pick={choose("budget")} columns={3} />
            {a.budget === "other" && field("otherBudget", t("Euros a month"), { inputMode: "decimal" })}
          </>
        );
      case "freedom":
        return <>{ask(t("How free should the team be?"), t("Later you can set each kind of action on its own."))}<Cards items={s.presets} value={a.preset} pick={choose("preset")} /></>;
      case "never":
        return <>{ask(t("Anything the team must never do?"))}{field("never", t("for example: {x}", { x: t("no discounts") }))}</>;
      case "ai":
        return <>{ask(t("Which AI plan should the team use?"), t("ChatGPT runs on the plan you already pay for. Claude needs an API key, billed by use."))}<Cards items={s.runtimes} value={a.runtime} pick={choose("runtime")} /></>;
      case "review":
        return (
          <>
            {ask(t("This is your team."), t("Look it over. You can change anything here, and later in HQ."))}
            <div className="sx-summary">
              {([["name", t("Name"), a.company], ["link", t("Page"), s.page?.title ?? a.link], ["kind", t("Kind"), t(kind?.label ?? "")],
                [a.template === "own" ? "goal" : "what", t("What it is"), a.template === "own" ? a.goal : a.what],
                ["stage", t("Where it stands"), t(stage?.label ?? "")], ["price", t("Price"), a.price],
                ["budget", t("Budget"), t("{x} € a month", { x: a.budget === "other" ? a.otherBudget : a.budget })],
                ["freedom", t("Freedom"), t(s.presets.find((p) => p.value === a.preset)?.label ?? "")]] as [Id, string, string][])
                .filter(([, , v]) => v).map(([to, name, v]) => (
                  <button key={to} className="sx-line" onClick={() => go(to)}><span>{name}</span><b>{v}</b><i>{t("Change")}</i></button>
                ))}
            </div>
            <div className="sx-mobile"><Preview s={s} a={a} kind={kind} stage={stage} full means /></div>
          </>
        );
      case "signin":
        return (
          <>
            <p className="sx-eyebrow">{t("Almost there")}</p>
            <h1 className="sx-h">{s.sign_in?.ready ? t("{x} is connected.", { x: s.sign_in.title }) : t("Connect your AI")}</h1>
            {s.sign_in?.ready ? <p className="sx-ok">✓ {t("Your team has its own sign-in.")}</p>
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
                  <p className="sx-hint">{t("Sign in with your ChatGPT account. The team gets its own sign-in; your own Codex stays as it is.")}</p>
                  {s.sign_in?.error && <p className="sx-error">{t(s.sign_in.error)}</p>}
                </>
              )}
          </>
        );
      case "launch":
        return (
          <>
            <p className="sx-eyebrow">{t("Ready")}</p>
            <h1 className="sx-h big">{busy ? t("Waking up your team …") : t("Your team is ready.")}</h1>
            <p className="sx-hint">{busy ? t("Your CEO finishes a welcome for you; this can take up to two minutes. Then you see your company's HQ.")
              : t("When you start, the CEO plans the first day and the team gets to work.")}</p>
            {s.welcome?.done ? <p className="sx-ok">✓ {t("Your CEO has written you a welcome.")}</p>
              : s.welcome?.writing && <p className="sx-note"><span className="sx-spin" /> {t("Your CEO is writing you a welcome …")}</p>}
          </>
        );
    }
  };

  const label: Partial<Record<Id, string>> = { welcome: t("Let's start"), link: a.link.trim() ? t("Read my page") : t("I have no link yet"),
    review: t("Set up my company"), signin: t("Sign in with ChatGPT"), launch: t("Start my company") };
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
            {optional && <button className="sx-ghost" onClick={next}>{t("Skip")}</button>}
            {at > 0 && !s.company && <button className="sx-back" onClick={back}>{t("Back")}</button>}
          </div>
        </section>
        {id !== "welcome" && id !== "launch" && (
          <aside className="sx-side"><Preview s={s} a={a} kind={kind} stage={stage} means={at > ids.indexOf("budget") || Boolean(s.company)} /></aside>
        )}
      </main>
    </div>
  );
}
