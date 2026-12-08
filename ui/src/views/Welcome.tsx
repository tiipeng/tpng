import { useEffect, useRef, useState } from "react";
import { t } from "../i18n.js";
import { Avatar } from "../parts.js";
import { useUi, type View } from "../state.js";
import { useTools } from "./Tools.js";

// The first opening of HQ: the CEO's own message, the team with a sentence from the CEO for each and the tools each
// comes with, then a short tour of the seven views, each shown behind the card while it is explained.

const TOUR: [View, string, string][] = [
  ["home", "Home", "What matters today: your CEO's word on the day, what needs you, the goal, and the team at work. Start here every day."],
  ["ceo", "CEO", "Talk to your CEO like in a chat. The CEO plans, hands out the work and answers you."],
  ["team", "Team", "Everyone on your team: what they do now and did today. Open a person to rename them, change their picture or how they write."],
  ["flow", "Flow", "How the team works: everyone's blocks through the day, when the next one comes, who hands what to whom and who waits for whom."],
  ["work", "Work", "What the team builds and sells, how far each project is, and the proposals waiting for your yes."],
  ["money", "Money", "Budget, AI and sales at a glance, and who uses how much AI, so the cost never surprises you."],
  ["settings", "Settings", "What the team may do on its own, the AI, the rhythm, keys and limits. Only you change this."],
];

/** The tools a person comes with, in one quiet line. */
function ToolLine({ names }: { names: string[] }) {
  if (!names.length) return null;
  const shown = names.slice(0, 3).join(", ") + (names.length > 3 ? " " + t("and {n} more", { n: names.length - 3 }) : "");
  return <small className="wl-tools">{t("Comes with {n} tools", { n: names.length }) + ": " + shown}</small>;
}

/** Text that appears letter by letter, the way the CEO would type it; a click shows all of it at once. */
function Typed({ text, done }: { text: string; done: () => void }) {
  const [n, setN] = useState(0);
  const finished = useRef(false);
  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) setN(text.length);
    const timer = setInterval(() => setN((x) => Math.min(text.length, x + 2)), 18);
    return () => clearInterval(timer);
  }, [text]);
  useEffect(() => {
    if (n >= text.length && !finished.current) {
      finished.current = true;
      done();
    }
  }, [n, text.length, done]);
  return <p className="wl-text" onClick={() => setN(text.length)}>{text.slice(0, n)}{n < text.length && <span className="wl-caret" />}</p>;
}

export function Welcome({ close }: { close: () => void }) {
  const { situation: L, go, view } = useUi();
  const w = L.welcome;
  const [step, setStep] = useState(0);
  const [typed, setTyped] = useState(false);
  const [tools] = useTools();
  const team = L.team.filter((p) => p.active && p.id !== "ceo");
  const ceo = L.team.find((p) => p.id === "ceo");
  const last = 1 + TOUR.length;
  const next = () => {
    if (step >= last) return close();
    const n = step + 1;
    setStep(n);
    if (n >= 2) go(TOUR[n - 2][0]);
  };
  const back = () => {
    if (step === 0) return;
    const n = step - 1;
    setStep(n);
    if (n >= 2) go(TOUR[n - 2][0]);
    else if (view !== "home") go("home");
  };
  const keys = useRef({ next, back, close });
  keys.current = { next, back, close };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Enter" || e.key === "ArrowRight") keys.current.next();
      else if (e.key === "ArrowLeft") keys.current.back();
      else if (e.key === "Escape") keys.current.close();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);
  if (!w) return null;

  const tour = step >= 2 ? TOUR[step - 2] : null;
  return (
    <div className={"wl" + (tour ? " tour" : "")} role="dialog" aria-modal="true" aria-label={t("Welcome")}>
      <div className="wl-card" key={step}>
        {step === 0 && (
          <>
            <div className="wl-who">{ceo && <Avatar p={ceo} />}<span><b>{ceo && ceo.name !== "CEO" ? ceo.name : t("Your CEO")}</b><small>{L.studio}</small></span></div>
            <Typed text={w.greeting} done={() => setTyped(true)} />
            <div className="wl-actions">
              <button className="sx-next" onClick={next} disabled={!typed}>{t("Meet your team")} <kbd>↵</kbd></button>
              <button className="sx-back" onClick={close}>{t("Skip")}</button>
            </div>
          </>
        )}
        {step === 1 && (
          <>
            <p className="sx-eyebrow">{t("Your team")}</p>
            <h2 className="wl-h">{t("These are the people who work for you.")}</h2>
            <p className="wl-tip">{t("Each comes with the tools for the job; you change them on their page.")}</p>
            <div className="wl-team">
              {team.map((p, i) => (
                <div key={p.id} className="wl-member" style={{ animationDelay: `${i * 90}ms` }}>
                  <Avatar p={p} />
                  <span><b>{p.name} <i>{t(p.title)}</i></b><small>{w.intros[p.id] ?? ""}</small>
                    <ToolLine names={tools?.people.find((x) => x.id === p.id)?.tools.filter((x) => x.on).map((x) => t(x.title)) ?? []} /></span>
                </div>
              ))}
            </div>
            <div className="wl-actions">
              <button className="sx-next" onClick={next}>{t("Show me around")} <kbd>↵</kbd></button>
              <button className="sx-back" onClick={back}>{t("Back")}</button>
            </div>
          </>
        )}
        {tour && (
          <>
            <p className="sx-eyebrow">{t("{n} of {total}", { n: step - 1, total: TOUR.length })}</p>
            <h2 className="wl-h">{t(tour[1])}</h2>
            <p className="wl-tip">{t(tour[2])}</p>
            <div className="wl-dots" aria-hidden="true">{TOUR.map((x, i) => <i key={x[0]} className={i === step - 2 ? "on" : ""} />)}</div>
            <div className="wl-actions">
              <button className="sx-next" onClick={next}>{step >= last ? t("Let's go") : t("Next")} <kbd>↵</kbd></button>
              <button className="sx-back" onClick={back}>{t("Back")}</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
