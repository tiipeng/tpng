import { t } from "../i18n.js";
import { Avatar, Empty, ExpandRow, Icon, ICONS, LongText, WithFiles } from "../parts.js";
import { useUi } from "../state.js";
import { barHeight, dayMonth, dayName, euro, longDate } from "../text.js";
import type { Person } from "../types.js";
import { needsYou, NeedsList } from "./Decisions.js";

// Home answers one question: what matters today and what needs me. The CEO's word on the day, what waits for the
// founder, how far the goal is, who works and what happened, the week and the money in a glance.

/** The ISO week of a date, for the line under the title. */
function isoWeek(iso: string): number {
  const d = new Date(iso.slice(0, 10) + "T12:00:00");
  d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7));
  const first = new Date(d.getFullYear(), 0, 4);
  return 1 + Math.round(((d.getTime() - first.getTime()) / 864e5 - 3 + ((first.getDay() + 6) % 7)) / 7);
}

/** The CEO's latest word to the founder: its summary of the day, else its last message in the conversation. */
function Brief() {
  const { situation: L, go, openPerson } = useUi();
  const ceo = L.team.find((p) => p.id === "ceo");
  const last = [...L.chat].reverse().find((m) => m.source === "ceo");
  const word = L.ceo?.sentence ?? last?.text ?? "";
  const when = L.ceo?.t ?? (last ? last.t : "");
  const delivered = L.tasks.flatMap((p) => (p.delivered ?? []).map((d) => ({ who: p, ...d }))).sort((a, b) => b.t.localeCompare(a.t)).slice(0, 3);
  const needs = needsYou(L);
  if (L.signed_out) {
    return (
      <section className="card brief">
        <div className="briefhead">
          {ceo && <Avatar p={ceo} />}
          <div className="brieftext"><span className="lbl">{t("Your CEO")}</span>
            <p className="briefword">{t("No AI is signed in for the team yet. Nothing starts until you sign one in: in the terminal, tpng setup.")}</p></div>
        </div>
      </section>
    );
  }
  return (
    <section className="card brief">
      <div className="briefhead">
        {ceo && <Avatar p={ceo} />}
        <div className="brieftext">
          <span className="lbl">{when ? t("Your CEO · {time}", { time: when }) : t("Your CEO")}</span>
          <div className="briefword">{word ? <LongText text={word} title={t("Your CEO")} lines={3} /> : t("Your CEO writes here what matters today.")}</div>
        </div>
        <button className="pillbtn" onClick={() => go("ceo")}>{t("Reply")}</button>
      </div>
      {(delivered.length > 0 || needs > 0) && (
        <div className="highlights">
          {delivered.map((d, i) => (
            <button key={i} className="hl" onClick={() => openPerson(d.who.id)} title={d.what}>
              <Avatar p={{ ...d.who, working: false }} small /><span>{d.what}</span>
            </button>
          ))}
          {needs > 0 && (
            <a className="hl you" href="#needs" onClick={(e) => { e.preventDefault(); document.getElementById("needs")?.scrollIntoView({ behavior: "smooth" }); }}>
              <span className="hlnum">{needs}</span><span>{needs === 1 ? t("1 thing waits for you") : t("{n} things wait for you", { n: needs })}</span>
            </a>
          )}
        </div>
      )}
    </section>
  );
}

/** The next deadline as a countdown, and the way to it: the product's progress, then the deadlines in order. */
function Goal() {
  const { situation: L, go } = useUi();
  const next = L.deadlines[0];
  const building = L.projects.find((p) => p.phase === "building" && p.stories > 0);
  return (
    <section className="card goal">
      <div className="cardhead"><h2 className="h2">{t("The goal")}</h2>{building && <button className="textbtn" onClick={() => go("work")}>{building.name}</button>}</div>
      {next ? (
        <div className="countdown">
          <span className={"cdnum" + (next.days < 0 ? " late" : "")}>{Math.abs(next.days)}</span>
          <span className="cdtext">{next.days < 0 ? (next.days === -1 ? t("day overdue") : t("days overdue")) : next.days === 1 ? t("day") : t("days")}
            <small>{t(next.what) + " · " + next.until}</small></span>
        </div>
      ) : <p className="lbl">{t("No deadline set. The CEO sets them with you in GOAL.md.")}</p>}
      <ol className="steps">
        {building && (
          <li className="s-now">
            <span className="sdot" />
            <span className="stext"><b>{t("{name} built", { name: building.name })}</b>
              <span className="track"><i style={{ width: Math.round((100 * building.done) / Math.max(1, building.stories)) + "%" }} /></span></span>
            <span className="lbl">{t("{done} of {n}", { done: building.done, n: building.stories })}</span>
          </li>
        )}
        {L.deadlines.map((d) => (
          <li key={d.i + d.iso} className={d.days < 0 ? "s-late" : ""}>
            <span className="sdot" /><span className="stext">{t(d.what)}</span><span className="lbl">{d.until}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

interface Moment { t: string; who: Person; text: string; kind: "now" | "done" | "order" }

/** Today in the office: who is there, who works, and the day as a timeline. */
function Office() {
  const { situation: L, openPerson, go } = useUi();
  const people = L.team.filter((p) => p.active);
  const byId = new Map(L.team.map((p) => [p.id, p]));
  const moments: Moment[] = [];
  for (const task of L.tasks) {
    const who = byId.get(task.id);
    if (!who || L.paused) continue;
    if (task.now.kind === "go" && task.id !== "ceo") moments.push({ t: "99:99", who, text: task.order?.text ?? t(task.now.text), kind: "now" });
    for (const d of task.delivered ?? []) moments.push({ t: d.t, who, text: d.what, kind: "done" });
  }
  const today = L.now.slice(8, 10) + "." + L.now.slice(5, 7) + ".";
  for (const m of L.channel) {
    const who = byId.get(m.source);
    if (who && m.source === "ceo" && m.t.startsWith(today)) moments.push({ t: m.t.slice(-5), who, text: t("to {name}: {text}", { name: m.toName, text: m.text }), kind: "order" });
  }
  moments.sort((a, b) => b.t.localeCompare(a.t));
  const shown = moments.slice(0, 7);
  const caption = L.signed_out ? t("No AI is signed in yet") : L.paused ? t("Paused, everyone is asleep")
    : people.some((p) => p.working) ? t("{names} at work", { names: people.filter((p) => p.working).map((p) => p.name).join(", ") }) : t("The team rests. New mail wakes the CEO.");
  return (
    <section className="card office2">
      <div className="cardhead"><h2 className="h2">{t("Today in the office")}</h2><span className="lbl">{caption}</span></div>
      <div className="faces">
        {people.map((p) => (
          <button key={p.id} className={"face" + (p.working && !L.paused ? " live" : "")} onClick={() => (p.id === "ceo" ? go("ceo") : openPerson(p.id))}>
            <Avatar p={p} /><span>{p.name}</span>
          </button>
        ))}
      </div>
      {shown.length ? (
        <ol className="timeline">
          {shown.map((m, i) => (
            <li key={i} className={"t-" + m.kind}>
              <time>{m.kind === "now" ? t("now") : m.t}</time>
              <Avatar p={{ ...m.who, working: false }} small />
              <span className="ttx"><b>{m.who.name}</b> <WithFiles text={m.text} /></span>
              {m.kind === "now" && <span className="tag2 live">{t("working")}</span>}
              {m.kind === "done" && <span className="tag2">{t("done")}</span>}
            </li>
          ))}
        </ol>
      ) : <p className="lbl quietday">{t("Nothing delivered yet today.")}</p>}
    </section>
  );
}

/** The week: people reached and replies, with the reply rate. */
function Week() {
  const v = useUi().situation.history;
  const reached = v.reduce((a, d) => a + d.reached, 0);
  const replies = v.reduce((a, d) => a + d.replies, 0);
  const max = Math.max(1, ...v.map((d) => d.reached));
  return (
    <section className="card week2">
      <div className="cardhead"><h2 className="h2">{t("This week")}</h2><span className="lbl">{t("people reached a day")}</span></div>
      <div className="figs">
        <div><b>{reached}</b><span className="lbl">{t("reached")}</span></div>
        <div><b>{replies}</b><span className="lbl">{reached ? t("replied · {n} %", { n: Math.round((100 * replies) / reached) }) : t("replied")}</span></div>
      </div>
      {!reached && !replies ? <p className="lbl">{t("Nobody reached yet this week. The first contacts show here.")}</p> : <>
      <div className="wbars" role="img" aria-label={t("People reached") + ": " + v.map((d) => d.reached).join(", ")}>
        {v.map((d, i) => (
          <i key={d.day} className={(d.reached ? "" : "null") + (i === v.length - 1 ? " today" : "")} title={dayName(d.day) + " " + dayMonth(d.day) + ": " + d.reached}
            style={{ height: barHeight(d.reached, max) + "%" }} />
        ))}
      </div>
      <div className="wdays" aria-hidden="true">{v.map((d, i) => <span key={d.day} className={i === v.length - 1 ? "today" : ""}>{i === v.length - 1 ? t("Today") : dayName(d.day)}</span>)}</div>
      </>}
    </section>
  );
}

/** Budget and AI in a glance; the details are in Money. */
function MoneyGlance() {
  const { situation: L, go } = useUi();
  const b = L.budget;
  const part = b.month ? Math.min(100, (100 * b.spent) / b.month) : 0;
  return (
    <button className="card glance" onClick={() => go("money")}>
      <div className="cardhead"><h2 className="h2">{t("Money")}</h2><Icon d={ICONS.chevron} className="ic chev" /></div>
      <div className="gline"><span>{t("Budget")}</span><span><b>{euro(b.spent)}</b> <span className="lbl">{b.month ? t("of {amount}", { amount: euro(b.month) }) : ""}</span></span></div>
      <span className="track"><i style={{ width: part + "%" }} className={part > 90 ? "warn" : ""} /></span>
      <div className="gline"><span>{t("AI this week")}</span><span><b>{Math.round(L.quota.percent)} %</b> <span className="lbl">{t("of the plan")}</span></span></div>
      <span className="track"><i style={{ width: Math.min(100, L.quota.percent) + "%" }} className={L.quota.percent > 90 ? "warn" : ""} /></span>
      <div className="gline"><span>{t("Sales this month")}</span><b>{L.sales.turnover}</b></div>
    </button>
  );
}

/** Replies to the company's mails, when there are any. */
function Replies() {
  const { situation: L, open } = useUi();
  if (!L.replies.length) return null;
  return (
    <section className="sect">
      <div className="sh"><h2 className="h2">{t("Replies")}</h2><span className="lbl">{t("to our mails")}</span></div>
      <div className="list">
        {L.replies.map((m) => (
          <div key={m.id}>
            <ExpandRow id={"m" + m.id}>
              <span className="glyph"><Icon d={ICONS.mail} /></span>
              <span className="lit"><b>{m.source}</b><span>{m.t + " · " + m.subject}</span></span>
            </ExpandRow>
            {open["m" + m.id] && (
              <div className="mailtext"><p className="lbl">{m.address}</p>
                <LongText text={m.text === null ? t("Confidential mail, content not shown") : m.text || t("No text")} title={m.subject} lines={8} /></div>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

export function Home() {
  const { situation: L } = useUi();
  const needs = needsYou(L);
  return (
    <>
      <header className="pagehead">
        <div>
          <p className="eyebrow">{longDate(L.now) + " · " + t("week {n}", { n: isoWeek(L.now) })}</p>
          <h1 className="h1">{t("Today")}</h1>
        </div>
        <span className="livestamp"><i className={"dot" + (L.paused ? " off" : "")} />{L.paused ? t("Paused") : t("Live · {time}", { time: L.now.slice(11, 16) })}</span>
      </header>
      <Brief />
      <div className="split">
        <section id="needs" className="sect main2">
          <div className="sh"><h2 className="h2">{t("Needs you")}</h2><span className="lbl">{needs ? String(needs) : ""}</span></div>
          <NeedsList />
        </section>
        <div className="aside2"><Goal /></div>
      </div>
      <div className="split">
        <div className="main2"><Office /></div>
        <div className="aside2">
          <Week />
          <MoneyGlance />
        </div>
      </div>
      <Replies />
      {!L.team.length && <Empty>{t("No team yet")}</Empty>}
    </>
  );
}
