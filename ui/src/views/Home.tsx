import { useEffect, useState } from "react";
import { connectionsOf, signInAt } from "../api.js";
import { needsToConnect, type Need } from "../connect.js";
import { t } from "../i18n.js";
import { Avatar, Empty, ExpandRow, Icon, ICONS, LongText, WithFiles } from "../parts.js";
import { useUi } from "../state.js";
import { barHeight, dayMonth, dayName, euro, longDate } from "../text.js";
import type { Connection, Person } from "../types.js";
import { needsYou, NeedsList } from "./Decisions.js";

// Today is the founder's morning briefing: the CEO's word on the day, the goal as a ring, what waits for the founder
// with its answer right there, what is still to connect in one line, the office with who works and what happened,
// then the week and the money in a glance.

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
  // an AI employee is the CEO under its own name
  const label = ceo && ceo.name !== "CEO" ? ceo.name : t("Your CEO");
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
          <div className="brieftext"><span className="lbl">{label}</span>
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
          <span className="lbl">{when ? `${label} · ${when}` : label}</span>
          <div className="briefword">{word ? <LongText text={word} title={label} lines={3} /> : ceo && ceo.name !== "CEO" ? t("{name} writes here what matters today.", { name: ceo.name }) : t("Your CEO writes here what matters today.")}</div>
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

const LATER = "tpng-connect-later";

/** The mailbox sign-in, with what the team may do there said before the founder goes to the provider. */
function MailboxConsent({ need, way, freedom, back }: { need: Need; way: Connection; freedom: Record<string, string>; back: () => void }) {
  const who = need.names.join(", ");
  const provider = way.connect?.kind === "signin" ? way.connect : null;
  if (!provider) return null;
  const may = [t("read the mails in the mailbox"), t("prepare answers"),
    ...(freedom.mail === "self" ? [t("send mails from your address")] : freedom.mail === "ask" ? [t("send mails, but only after your yes")] : [])];
  const not = [...(freedom.mail === "never" ? [t("send mails")] : []), t("see your password or change the account")];
  const go = async () => {
    const url = await signInAt(provider.provider);
    if (url) location.href = url;
  };
  return (
    <section className="card connectcard">
      <h2 className="h2">{t("{name} gets access to your mailbox", { name: who })}</h2>
      <div className="consent"><span className="yes">{t("{name} may", { name: who })}</span>{may.map((x) => <span key={x}>{x}</span>)}</div>
      <div className="consent"><span className="lbl">{t("{name} may not", { name: who })}</span>{not.map((x) => <span key={x} className="lbl">{x}</span>)}</div>
      <p className="lbl">{t("{provider} opens now. Sign in and confirm; then you come back here. You can disconnect any time in Connections.", { provider: provider.name })}</p>
      <div className="row">
        <button type="button" className="pillbtn lg pri" onClick={() => void go()}>{t("On to {name}", { name: provider.name })}</button>
        <button type="button" className="pillbtn lg" onClick={back}>{t("Cancel")}</button>
      </div>
    </section>
  );
}

/** What the team still needs connected for its work, until the founder connects it or puts it off for the day. */
function ToConnect() {
  const { situation: L } = useUi();
  const [needs, setNeeds] = useState<Need[]>([]);
  const [freedom, setFreedom] = useState<Record<string, string>>({});
  const [consent, setConsent] = useState<{ need: Need; way: Connection } | null>(null);
  const today = L.now.slice(0, 10);
  const [later, setLater] = useState(() => localStorage.getItem(LATER) === today);
  const [shown, setShown] = useState(false);
  const ceo = L.team.find((p) => p.id === "ceo");
  const lead = ceo && ceo.name !== "CEO" ? ceo.name : null;
  useEffect(() => {
    if (later || L.signed_out) return;
    void connectionsOf().then((v) => {
      if (!v) return;
      setNeeds(needsToConnect(v, lead));
      setFreedom(v.freedom);
    }).catch(() => undefined);
  }, [later, L.signed_out, lead]);
  if (later || L.signed_out || !needs.length) return null;
  if (consent) return <MailboxConsent need={consent.need} way={consent.way} freedom={freedom} back={() => setConsent(null)} />;
  const title = needs.length === 1 ? t("One connection is still missing") : t("{n} connections are still missing", { n: needs.length });
  if (!shown) {
    return (
      <button className="card slimrow" aria-expanded={false} onClick={() => setShown(true)}>
        <span className="slimic"><Icon d={ICONS.connections} /></span>
        <span className="lit"><b>{title}</b><span>{needs.map((n) => (n.kind === "social" ? "Instagram" : t("Your mailbox"))).join(" · ")}</span></span>
        <Icon d={ICONS.chevron} className="ic chev" />
      </button>
    );
  }
  const open = (c: Connection) => { location.hash = "connections/" + c.id; };
  const choose = (need: Need, way: Connection) => (way.connect?.kind === "signin" && way.connect.app ? setConsent({ need, way }) : open(way));
  return (
    <section className="card connectcard">
      <div>
        <h2 className="h2">{title}</h2>
        <p className="lbl">{t("You connect them yourself; the AI never sees your password.")}</p>
      </div>
      {needs.map((n) => (
        <div key={n.kind} className="connectrow">
          <div className="connecthead">
            {(() => {
              const p = L.team.find((x) => x.name === n.names[0]);
              return p ? <Avatar p={{ ...p, working: false }} /> : <span className="connectmark">{n.names[0].charAt(0)}</span>;
            })()}
            <div><b>{n.kind === "social" ? "Instagram" : t("Your mailbox")}</b>
              <span className="lbl">{n.kind === "social"
                ? t(freedom.post === "ask" ? "for {name}: posts what you approve" : "for {name}: posts for the company", { name: n.names.join(", ") })
                : t("for {name}: reads customer mails, prepares answers", { name: n.names.join(", ") })}</span></div>
          </div>
          <div className="row">
            {n.kind === "social"
              ? <button type="button" className="pillbtn lg pri" onClick={() => open(n.ways[0])}>{t("Connect Instagram")}</button>
              : n.ways.map((w) => (
                <button key={w.id} type="button" className="pillbtn lg" onClick={() => choose(n, w)}>
                  {w.connect?.kind === "signin" ? t("With {name}", { name: w.connect.name }) : t("Another mailbox")}</button>))}
          </div>
          <span className="lbl small">{n.kind === "social" ? t("Needs a business or creator account; switching takes a minute in Instagram.")
            : t("Gmail, Outlook, Microsoft 365, IONOS, Strato, GMX, WEB.DE and every other mailbox with IMAP.")}</span>
        </div>
      ))}
      <div className="row">
        <button type="button" className="textbtn" onClick={() => { localStorage.setItem(LATER, today); setLater(true); }}>{t("Later")}</button>
        <button type="button" className="textbtn" aria-expanded={true} onClick={() => setShown(false)}>{t("Less")}</button>
      </div>
    </section>
  );
}

/** The days a full ring stands for: the ring empties over the last month before a deadline. */
const RING_DAYS = 30;

/** The days left to a deadline as a ring; an overdue one is a full ring in red. */
function Ring({ days }: { days: number }) {
  const r = 27;
  const round = 2 * Math.PI * r;
  const part = days < 0 ? 1 : Math.min(1, days / RING_DAYS);
  return (
    <svg className="ring" viewBox="0 0 64 64" aria-hidden="true">
      <circle cx="32" cy="32" r={r} className="ringbg" />
      {part > 0 && <circle cx="32" cy="32" r={r} className="ringfg" strokeDasharray={`${part * round} ${round}`} transform="rotate(-90 32 32)" />}
    </svg>
  );
}

/** The next deadline as a ring with the days left, and the way to it: the product's progress, then the deadlines in order. */
function Goal() {
  const { situation: L, go } = useUi();
  const next = L.deadlines[0];
  const building = L.projects.find((p) => p.phase === "building" && p.stories > 0);
  return (
    <section className="card goal">
      <div className="cardhead"><h2 className="h2">{t("The goal")}</h2>{building && <button className="textbtn" onClick={() => go("work")}>{building.name}</button>}</div>
      {next ? (
        <div className="countdown">
          <span className={"ringbox" + (next.days < 0 ? " late" : next.days <= 7 ? " soon" : "")}>
            <Ring days={next.days} />
            <span className="ringnum"><b>{Math.abs(next.days)}</b><small>{Math.abs(next.days) === 1 ? t("day") : t("days")}</small></span>
          </span>
          <span className="cdtext">{t(next.what)}
            <small>{next.days < 0 ? t("overdue since {date}", { date: next.until }) : t("by {date}", { date: next.until })}</small></span>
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
export function Office() {
  const { situation: L, openPerson, go } = useUi();
  const people = L.team.filter((p) => p.active);
  const byId = new Map(L.team.map((p) => [p.id, p]));
  const moments: Moment[] = [];
  for (const task of L.tasks) {
    const who = byId.get(task.id);
    if (!who) continue;
    if (task.now.kind === "go" && task.id !== "ceo" && !L.paused) moments.push({ t: "99:99", who, text: task.order?.text ?? t(task.now.text), kind: "now" });
    for (const d of task.delivered ?? []) moments.push({ t: d.t, who, text: d.what, kind: "done" });
  }
  const today = L.now.slice(8, 10) + "." + L.now.slice(5, 7) + ".";
  for (const m of L.channel) {
    const who = byId.get(m.source);
    if (who && m.source === "ceo" && m.t.startsWith(today)) moments.push({ t: m.t.slice(-5), who, text: t("to {name}: {text}", { name: m.toName, text: m.text }), kind: "order" });
  }
  moments.sort((a, b) => b.t.localeCompare(a.t));
  const shown = moments.slice(0, 7);
  const caption = L.service_down ? t("The company service is not responding.")
    : L.signed_out ? t("No AI is signed in yet") : L.paused ? t("Paused, everyone is asleep")
    : people.some((p) => p.working) ? t("{names} at work", { names: people.filter((p) => p.working).map((p) => p.name).join(", ") })
    // what really wakes the team next: the next wake-up call, otherwise a message from the founder
    // the founder wrote and the CEO has not answered yet: it reads the message within the next minutes
    : L.chat.at(-1)?.source === "you" ? t("The CEO reads your message shortly.")
    : L.next_block ? t("The team rests until {at}; a message from you wakes it earlier.", { at: L.next_block.at })
    : t("The team rests until you write.");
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
      </header>
      <Brief />
      {/* on a phone the goal comes before what needs the founder */}
      <div className="split goalfirst">
        <section id="needs" className="sect main2">
          <div className="sh"><h2 className="h2">{t("Needs you")}</h2><span className="lbl">{needs ? String(needs) : ""}</span></div>
          <NeedsList />
        </section>
        <div className="aside2"><Goal /></div>
      </div>
      <ToConnect />
      <Office />
      <div className="split">
        <div className="main2"><Week /></div>
        <div className="aside2"><MoneyGlance /></div>
      </div>
      <Replies />
      {!L.team.length && <Empty>{t("No team yet")}</Empty>}
    </>
  );
}
