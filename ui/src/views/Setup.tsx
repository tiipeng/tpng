import { useCallback, useEffect, useState } from "react";
import { setTexts, t } from "../i18n.js";
import type { Texts } from "../i18n.js";

// The setup in the browser: tpng without a company opens this. Three steps of questions, then the AI's sign-in and the
// start; at the end the browser goes on to the company's Zentrale.

interface Choice { value: string; label: string; hint?: string }
export interface SetupState {
  setup: true;
  texts?: Texts;
  guess: { founder: string; language: string };
  kinds: { value: string; label: string; ask: [[string, string], [string, string]] | null }[];
  stages: Choice[];
  languages: string[];
  customers_own: string;
  budgets: number[];
  presets: Choice[];
  runtimes: Choice[];
  company: { name: string; goal: string | null; team: string[] } | null;
  sign_in: { runtime: string; title: string; ready: boolean; busy: boolean; url: string | null; error: string | null; terminal: boolean } | null;
  started: boolean;
}

/** The setup's state, or null when this page is a company's Zentrale. */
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

async function post<T>(path: string, data: unknown = {}): Promise<T> {
  const r = await fetch(path, { method: "POST", headers: { "X-Zentrale": "1", "Content-Type": "application/json" }, body: JSON.stringify(data) });
  if (!r.ok) throw new Error((await r.text()).trim() || t("That did not work ({code}).", { code: r.status }));
  return (await r.json()) as T;
}

function Choices({ items, value, set, wide, tight }: { items: Choice[]; value: string; set: (v: string) => void; wide?: boolean; tight?: boolean }) {
  return (
    <div className={"choices" + (wide ? " wide" : tight ? " tight" : "")} role="radiogroup">
      {items.map((c) => (
        <button key={c.value} type="button" role="radio" aria-checked={value === c.value} className={"choice" + (value === c.value ? " on" : "")}
          onClick={() => set(c.value)}>
          <b>{t(c.label)}</b>{c.hint && <span>{t(c.hint)}</span>}
        </button>
      ))}
    </div>
  );
}

function Field({ label, children, note }: { label: string; children: React.ReactNode; note?: string }) {
  return (
    <label className="field"><span className="fl">{label}</span>{children}{note && <span className="lbl">{note}</span>}</label>
  );
}

const STEPS = ["Your business", "How the team works", "Your AI", "Start"];

export function Setup({ first }: { first: SetupState }) {
  const [s, setS] = useState(first);
  const [step, setStep] = useState(first.company ? 3 : 0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [a, setA] = useState({
    company: "", founder: first.guess.founder, template: "saas", what: "", who: "", goal: "", stage: "launched",
    language: first.guess.language, public_language: "same", budget: "100", otherBudget: "", preset: "balanced", never: "",
    runtime: first.runtimes[0]?.value ?? "codex",
  });
  const set = (k: keyof typeof a) => (v: string) => setA((x) => ({ ...x, [k]: v }));
  const kind = s.kinds.find((k) => k.value === a.template);

  useEffect(() => window.scrollTo(0, 0), [step]);
  const reload = useCallback(async () => {
    const n = await setupState();
    if (n) setS(n);
  }, []);
  // while the sign-in runs in another window, the page looks every two seconds whether it is done
  useEffect(() => {
    if (!s.company || s.sign_in?.ready) return;
    const id = setInterval(() => void reload(), 2000);
    return () => clearInterval(id);
  }, [s.company, s.sign_in?.ready, reload]);

  const act = async (run: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await run();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const create = () => act(async () => {
    const budget = a.budget === "other" ? Number(a.otherBudget.replace(",", ".")) || 0 : Number(a.budget);
    const public_language = a.public_language === "same" ? a.language : a.public_language;
    setS(await post<SetupState>("/setup/company", { ...a, budget, public_language }));
    setStep(3);
  });
  const signIn = () => act(async () => setS(await post<SetupState>("/setup/signin")));
  const start = () => act(async () => {
    const r = await post<{ zentrale: string }>("/setup/launch");
    location.href = r.zentrale;
  });

  const canNext = step === 0 ? a.company.trim() !== "" && (a.template === "own" ? a.goal.trim() !== "" : a.what.trim() !== "") : true;
  const languages = [...s.languages.map((l) => ({ value: l, label: l }))];

  return (
    <div className="app">
      <header className="bar setupbar"><span className="brand">tpng</span><span className="lbl">{t("Setup")}</span></header>
      <main className="wrap setup">
        <ol className="steps" aria-label={t("Steps")}>
          {STEPS.map((x, i) => <li key={x} className={i === step ? "on" : i < step ? "ok" : ""}>{t(x)}</li>)}
        </ol>

        {step === 0 && (
          <section className="card form">
            <h1 className="h1">{t("Your business")}</h1>
            <p className="lbl">{t("A few answers, and your team knows what to work on. Everything can be changed later.")}</p>
            <Field label={t("What is your company called?")}>
              <input value={a.company} onChange={(e) => set("company")(e.target.value)} placeholder={t("for example: {x}", { x: "Northwind Studio" })} autoFocus />
            </Field>
            <Field label={t("Your first name")}><input value={a.founder} onChange={(e) => set("founder")(e.target.value)} /></Field>
            <Field label={t("What kind of business is it?")}>
              <Choices items={s.kinds} value={a.template} set={set("template")} wide />
            </Field>
            {kind?.ask ? (
              <>
                <Field label={t(kind.ask[0][0])}>
                  <input value={a.what} onChange={(e) => set("what")(e.target.value)} placeholder={t("for example: {x}", { x: t(kind.ask[0][1]) })} />
                </Field>
                <Field label={t(kind.ask[1][0])} note={t("Optional")}>
                  <input value={a.who} onChange={(e) => set("who")(e.target.value)} placeholder={t("for example: {x}", { x: t(kind.ask[1][1]) })} />
                </Field>
              </>
            ) : (
              <Field label={t("What should the company achieve? One sentence")}>
                <input value={a.goal} onChange={(e) => set("goal")(e.target.value)}
                  placeholder={t("for example: {x}", { x: t("find the first paying customers for my idea") })} />
              </Field>
            )}
            <Field label={t("Where does it stand?")}><Choices items={s.stages} value={a.stage} set={set("stage")} /></Field>
          </section>
        )}

        {step === 1 && (
          <section className="card form">
            <h1 className="h1">{t("How the team works")}</h1>
            <Field label={t("Which language should the team write to you in?")}>
              <select value={a.language} onChange={(e) => set("language")(e.target.value)}>
                {languages.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
              </select>
            </Field>
            <Field label={t("And to customers and the public?")}>
              <select value={a.public_language} onChange={(e) => set("public_language")(e.target.value)}>
                <option value="same">{t("Same as with me ({x})", { x: a.language })}</option>
                <option value={s.customers_own}>{t("The language each customer writes in")}</option>
                {languages.filter((l) => l.value !== a.language).map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
              </select>
            </Field>
            <Field label={t("Monthly budget for tools and ads")} note={t("The AI plan is extra. Every expense is booked with its purpose.")}>
              <Choices items={[...s.budgets.map((b) => ({ value: String(b), label: `${b} €` })), { value: "other", label: t("Other") }]}
                value={a.budget} set={set("budget")} tight />
              {a.budget === "other" && <input inputMode="decimal" value={a.otherBudget} onChange={(e) => set("otherBudget")(e.target.value)} placeholder="150" />}
            </Field>
            <Field label={t("How free should the team be?")} note={t("You can set each kind of action on its own later.")}>
              <Choices items={s.presets} value={a.preset} set={set("preset")} wide />
            </Field>
            <Field label={t("Anything the team must never do?")} note={t("Optional")}>
              <input value={a.never} onChange={(e) => set("never")(e.target.value)} placeholder={t("for example: {x}", { x: t("no discounts") })} />
            </Field>
          </section>
        )}

        {step === 2 && (
          <section className="card form">
            <h1 className="h1">{t("Your AI")}</h1>
            <p className="lbl">{t("The team works with the AI plan you already pay for. It signs in after the company is set up.")}</p>
            {s.runtimes.length > 1 ? <Choices items={s.runtimes} value={a.runtime} set={set("runtime")} wide />
              : <p className="one">{t(s.runtimes[0]?.label ?? "")}</p>}
          </section>
        )}

        {step === 3 && s.company && (
          <section className="card form">
            <h1 className="h1">{s.company.name}</h1>
            {s.company.goal && <p className="one">{s.company.goal}</p>}
            {s.company.team.length > 0 && <p className="lbl">{t("Team: the CEO with {x}", { x: s.company.team.join(", ") })}</p>}
            <div className="signin">
              {s.sign_in?.ready ? (
                <p className="okline">✓ {t("{x} is signed in for the team.", { x: s.sign_in.title })}</p>
              ) : s.sign_in?.terminal ? (
                <>
                  <p>{t("{x} signs in in the terminal: run tpng setup there, then come back.", { x: s.sign_in.title })}</p>
                  <button className="pillbtn" onClick={() => void reload()}>{t("Check again")}</button>
                </>
              ) : s.sign_in?.busy ? (
                <>
                  <p>{t("A window from OpenAI opened. Sign in there; this page goes on by itself.")}</p>
                  {s.sign_in.url && <a className="textbtn" href={s.sign_in.url} target="_blank" rel="noreferrer">{t("No window? Open the sign-in")}</a>}
                </>
              ) : (
                <>
                  <p>{t("Sign in with your ChatGPT account. The team gets its own sign-in; your own Codex stays as it is.")}</p>
                  {s.sign_in?.error && <p className="err">{t(s.sign_in.error)}</p>}
                  <button className="pillbtn pri big" disabled={busy} onClick={() => void signIn()}>{t("Sign in with ChatGPT")}</button>
                </>
              )}
            </div>
          </section>
        )}

        {error && <p className="err" role="alert">{error}</p>}

        <div className="nav">
          {step > 0 && step < 3 && <button className="textbtn" onClick={() => setStep(step - 1)}>{t("Back")}</button>}
          <span />
          {step < 2 && <button className="pillbtn pri big" disabled={!canNext} onClick={() => setStep(step + 1)}>{t("Next")}</button>}
          {step === 2 && <button className="pillbtn pri big" disabled={busy} onClick={() => void create()}>{t("Set up the company")}</button>}
          {step === 3 && <button className="pillbtn pri big" disabled={busy || !s.sign_in?.ready} onClick={() => void start()}>
            {busy ? t("Starting …") : t("Start the company")}</button>}
        </div>
      </main>
    </div>
  );
}

/** Takes the setup's words before it renders. */
export function setupTexts(s: SetupState): void {
  setTexts(s.texts);
  document.title = "tpng · " + t("Setup");
  document.documentElement.lang = (s.texts?.locale ?? "en").slice(0, 2);
}
