import { useState, type CSSProperties } from "react";
import { shrinkImage } from "../api.js";
import { t } from "../i18n.js";
import { Avatar, Empty, ExpandRow, Icon, ICONS, LongText, Picture, RichText, Section, Segmented, WithFiles } from "../parts.js";
import { useUi } from "../state.js";
import { barHeight, dayMonth, dayName, longDate } from "../text.js";
import type { Board, ForYou } from "../types.js";

// Today: the numbers, the office, what waits for the founder, replies, projects, deadlines, the week, the channels and the tracks.

function Stat({ n, label, zero = !n }: { n: number | string; label: string; zero?: boolean }) {
  return <div className="stat"><span className={"num" + (zero ? " zero" : "")}>{n}</span><span className="lbl">{t(label)}</span></div>;
}

const IDEA_STATUS: Record<string, string> = { new: "new", waiting: "waiting for engineering", started: "being built" };

/** The founder brings a project in: a new one, or an existing folder on this Mac. The CEO assesses it first. */
function ProjectSheet() {
  const { sheet, setSheet, post, situation } = useUi();
  if (!sheet || sheet.kind !== "project") return null;
  const folders = situation.project_folders ?? [];
  const sh = sheet;
  return (
    <form className="sheet" onSubmit={async (e) => {
      e.preventDefault();
      if (await post("/project", { title: sh.title, text: sh.text, folder: sh.existing ? sh.folder : null })) setSheet(null);
    }}>
      <Segmented options={[["new", "New project"], ["existing", "Existing project"]]} value={sh.existing ? "existing" : "new"}
        put={(v) => setSheet({ ...sh, existing: v === "existing" })} />
      <label className="vh" htmlFor="projecttitle">{t("Name")}</label>
      <input type="text" id="projecttitle" placeholder={t("Name of the project")} maxLength={120} value={sh.title}
        onChange={(e) => setSheet({ ...sh, title: e.target.value })} />
      {sh.existing && <>
        <label className="vh" htmlFor="projectfolder">{t("Folder")}</label>
        <input type="text" id="projectfolder" list="projectfolders" placeholder={t("Folder on the company's computer, for example my-app")}
          value={sh.folder} onChange={(e) => setSheet({ ...sh, folder: e.target.value })} />
        <datalist id="projectfolders">{folders.map((f) => <option key={f} value={f} />)}</datalist>
      </>}
      <label className="vh" htmlFor="projecttext">{t("What it is")}</label>
      <textarea id="projecttext" placeholder={sh.existing ? t("What it is and what you want from it") : t("What it should be, for whom, why now")}
        value={sh.text} onChange={(e) => setSheet({ ...sh, text: e.target.value })} />
      <div className="row">
        <span className="lbl" style={{ flex: 1 }}>{t("The CEO assesses it first; then you decide with Run.")}</span>
        <button type="button" className="pillbtn" onClick={() => setSheet(null)}>{t("Cancel")}</button>
        <button type="submit" className="pillbtn pri">{t("Add")}</button>
      </div>
    </form>
  );
}

const HEADS: Record<string, string> = { you: "For you", decide: "Decision", done: "Done", problem: "Problem" };

/** One update: its first lines, all of it over the whole screen. */
function UpdateItem({ u }: { u: { t: string; kind: string; text: string } }) {
  return (
    <div className="upd">
      <span className="uhead">{u.kind in HEADS && <span className={"chip k-" + u.kind}>{t(HEADS[u.kind])}</span>}<span className="lbl">{u.t}</span></span>
      <LongText text={u.text} title={(u.kind in HEADS ? t(HEADS[u.kind]) + " · " : "") + u.t} lines={3} />
    </div>
  );
}

/** Everything the shell told the founder, also what no longer comes on Telegram. */
function Updates() {
  const { situation } = useUi();
  const [all, setAll] = useState(false);
  const list = situation.updates ?? [];
  if (!list.length) return null;
  const shown = all ? list : list.slice(0, 8);
  return (
    <Section title="Updates" label={t("Telegram only gets what needs you")}>
      <div className="list updates">
        {shown.map((u, i) => <UpdateItem key={i} u={u} />)}
        {!all && list.length > shown.length && <button className="morebtn" onClick={() => setAll(true)}>{t("Show {n} more", { n: list.length - shown.length })}</button>}
      </div>
    </Section>
  );
}

function Ideas() {
  const { situation, post, sheet, setSheet } = useUi();
  // only ideas still to decide; one that was run is a project from then on (section Projects)
  const ideas = (situation.ideas ?? []).filter((i) => i.status === "new");
  const decide = (id: string, value: string) => post("/setting", { what: "idea", id, value });
  const adding = Boolean(sheet && sheet.kind === "project");
  return (
    <Section title="Ideas" label={ideas.filter((i) => i.status === "new").length || ""}>
      <div className="list expanded">
        {ideas.map((i) => (
          <div className="li" key={i.id}>
            <div className="lit">
              <p className="fhead"><b>{i.title}</b>{(i.existing ? t("existing project") + ", " : "") + t(IDEA_STATUS[i.status] ?? i.status) + (i.project ? " · " + i.project : "")}<span>{i.t}</span></p>
              <div className="what"><LongText text={i.idea} title={i.title} /></div>
              <div className="ceonote">
                <small>CEO</small>
                <LongText text={i.ceo_note || (i.status === "new" ? t("Assessment follows.") : t("No assessment."))} title={t("CEO on {title}", { title: i.title })} lines={6} />
              </div>
              <dl className="ifields">
                {([["Who pays", i.who_pays], ["Why now", i.why_now], ["Smallest test", i.smallest_test], ["Expected revenue", i.expected_revenue], ["Risks", i.risks]] as [string, string][])
                  .filter(([, v]) => v).map(([k, v]) => <div key={k}><dt>{t(k)}</dt><dd><RichText text={v} /></dd></div>)}
              </dl>
              {i.evidence_links && (
                <div className="ievidence">
                  <small>{t("Evidence")}</small>
                  <ul>{i.evidence_links.split(/\s+·\s+|\n+/).filter((e) => e.trim()).map((e, n) => <li key={n}><RichText text={e.replace(/^[-*]\s*/, "")} /></li>)}</ul>
                </div>
              )}
              {i.status === "new" && (
                <div className="ideabtns">
                  <button className="pillbtn pri" onClick={() => decide(i.id, "run")}>{i.existing ? t("Take in") : t("Run")}</button>
                  <button className="pillbtn" onClick={() => decide(i.id, "drop")}>{t("Discard")}</button>
                </div>
              )}
            </div>
          </div>
        ))}
        {adding ? <ProjectSheet /> : (
          <button className="li" style={{ color: "var(--blue)" }}
            onClick={() => setSheet({ kind: "project", id: "new", title: "", text: "", folder: "", existing: false })}>{t("Add a project")}</button>
        )}
      </div>
    </Section>
  );
}

/** The company's projects: building or selling, how far each one is, how it sells and where it can be seen. */
function Projects() {
  const { situation, openFile, showText } = useUi();
  const selling = situation.projects.filter((p) => p.phase === "selling").length;
  return (
    <Section title="Projects" label={situation.projects.length ? t("{building} building · {selling} selling", { building: situation.projects.length - selling, selling }) : ""}>
      <div className="list">
        {situation.projects.length ? situation.projects.map((p) => (
          <div className="spur" key={p.folder}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
              <b>{p.name}</b>
              <span className={"tag " + (p.phase === "selling" ? (p.quiet ? "wait" : "go") : p.step.startsWith("no commit") ? "wait" : "")}><i />
                {p.phase === "selling" ? t("selling since {date}", { date: p.for_sale ?? "" }) : t("building") + ": " + t(p.step)}</span>
            </div>
            {p.phase === "building" && p.stories > 0 && <div className="track"><i style={{ width: Math.round((100 * p.done) / Math.max(p.stories, 1)) + "%" }} /></div>}
            {p.phase === "building" ? (
              p.stories > 0 && <p className="pline">{t("{done} of {stories} stories, {reviewed} of {milestones} milestones reviewed",
                { done: p.done, stories: p.stories, reviewed: p.reviewed, milestones: p.milestones })}</p>
            ) : (
              <ul className="pfacts">
                <li>{t("{n} visits in 7 days", { n: p.visits ?? 0 })}</li>
                <li>{t("{n} sales ({recent} in 7 days, {turnover})", { n: p.sales, recent: p.recent, turnover: p.turnover })}</li>
                <li>{t("{n} posts name the page", { n: p.posts })}</li>
                {p.homepage !== null && <li className={p.homepage ? "" : "warn"}>{p.homepage ? t("linked on the homepage") : t("not linked on the homepage")}</li>}
                {p.payable === false && <li className="warn">{t("its page shows no way to pay")}</li>}
                <li className={p.delivery.startsWith("automatic") ? "" : "warn"}>{t(p.delivery)}</li>
                {p.no_plan && <li className="warn">{t("no plan has an open step for it")}</li>}
              </ul>
            )}
            {p.ceo_plan?.up_now && (
              <p className="pline">{t("CEO plan, step {n} of {total}:", { n: p.ceo_plan.done + 1, total: p.ceo_plan.total }) + " " + p.ceo_plan.up_now}</p>
            )}
            {p.outside && (
              <button className="textbtn" onClick={() => showText(t("Outside view of {name}, {date}", { name: p.name, date: p.outside!.t }), p.outside!.text)}>
                {t("Outside view of {date}", { date: p.outside.t })}
              </button>
            )}
            <div className="what" style={{ display: "flex", gap: 12, marginTop: 6 }}>
              {p.plan && <button className="textbtn" onClick={() => openFile(p.plan!)}>{t("Build plan")}</button>}
              {p.page && <a className="textbtn" href={p.page} target="_blank" rel="noopener noreferrer">{p.phase === "selling" ? t("Product page") : t("Page")}</a>}
            </div>
          </div>
        )) : <Empty>{t("No project yet. Add one under Ideas.")}</Empty>}
      </div>
    </Section>
  );
}

/** The answer to a request for the founder: a text, an image, done or not possible. */
function DoneSheet({ f }: { f: ForYou }) {
  const { sheet, setSheet, post } = useUi();
  if (!sheet || sheet.kind !== "done") return null;
  const sh = sheet;
  const finish = async (how: "done" | "no" | "question") => {
    const base = { title: f.title, text: sh.text, ...(f.task ? { task: f.task } : {}) };
    const data = how === "no" ? { ...base, no: true } : how === "question" ? { ...base, question: true } : { ...base, image: sh.image };
    if (await post("/done", data)) setSheet(null);
  };
  const to = f.from ?? t("the CEO");
  return (
    <form className="sheet" onSubmit={(e) => { e.preventDefault(); void finish("done"); }}>
      <label className="vh" htmlFor="reply">{t("Answer to {to}", { to })}</label>
      <textarea id="reply" placeholder={t("For {to}: a code, why it is not possible, or your question", { to })} value={sh.text}
        onChange={(e) => setSheet({ ...sh, text: e.target.value })} />
      <div className="row">
        {sh.image && <img src={sh.image} alt={t("Attached image")} />}
        <span className="pillbtn filebtn">
          {sh.image ? t("Other image") : t("Attach image")}
          <input type="file" accept="image/*" aria-label={t("Attach image")} onChange={async (e) => {
            const d = e.target.files?.[0];
            if (d) setSheet({ ...sh, image: await shrinkImage(d) });
          }} />
        </span>
        <span className="sp" />
        <button type="button" className="pillbtn" onClick={() => setSheet(null)}>{t("Cancel")}</button>
      </div>
      <div className="row answers">
        <button type="button" className="pillbtn" disabled={!sh.text.trim()} title={t("The task stays open")}
          onClick={() => void finish("question")}>{t("Ask {to}", { to })}</button>
        <button type="button" className="pillbtn danger" onClick={() => void finish("no")}>{t("Not possible")}</button>
        <button type="submit" className="pillbtn pri">{t("Done")}</button>
      </div>
      <p className="lbl">{t("Ask {to} keeps the task open; Not possible and Done close it. A text is optional for both.", { to })}</p>
    </form>
  );
}

/** What the founder has to do, in the order it is needed: the steps first, then the link, what is prepared and why. */
function ForYouDetail({ f }: { f: ForYou }) {
  const { go } = useUi();
  const part = Object.fromEntries(f.parts);
  const steps = (part.Steps ?? "").split("\n").map((x) => x.replace(/^\d+\.\s*/, "").trim()).filter(Boolean);
  const prepared = (part.Prepared ?? "").split("\n").map((x) => x.trim()).filter(Boolean);
  const rest = f.parts.filter(([k]) => !["Steps", "Prepared", "Link", "Why", "Done when", "From"].includes(k));
  return (
    <div className="fdetail">
      {steps.length > 0 && (
        <div className="fblock">
          <small>{t("What you do")}</small>
          <ol className="fsteps">{steps.map((x, i) => <li key={i}><RichText text={x} /></li>)}</ol>
        </div>
      )}
      {part.Link && <a className="pillbtn pri flink" href={part.Link} target="_blank" rel="noopener noreferrer">{t("Open the page for it")}</a>}
      {/keychain|schlüsselbund|project_secrets/i.test(f.parts.map(([, v]) => v).join(" ")) && (
        <button className="pillbtn flink" onClick={() => {
          go("means");
          setTimeout(() => document.getElementById("keys")?.scrollIntoView({ behavior: "smooth" }), 300);
        }}>{t("Enter keys here")}</button>
      )}
      {prepared.length > 0 && (
        <div className="fblock">
          <small>{t("Already prepared for you")}</small>
          <ul className="fprep">{prepared.map((x, i) => <li key={i}><RichText text={x} /></li>)}</ul>
        </div>
      )}
      {part.Why && <div className="fblock"><small>{t("Why")}</small><p><RichText text={part.Why} /></p></div>}
      {part["Done when"] && <div className="fblock"><small>{t("How it is checked afterwards")}</small><p><RichText text={part["Done when"]} /></p></div>}
      {rest.map(([k, v]) => <div className="fblock" key={k}><small>{t(k)}</small><p><RichText text={v} /></p></div>)}
      {part.From && <p className="lbl">{t("From") + " " + part.From}</p>}
    </div>
  );
}

function ForYouItem({ f }: { f: ForYou }) {
  const { open, toggleOpen, sheet, setSheet, post } = useUi();
  if (f.approval) {
    const key = "a" + f.approval;
    return (
      <div>
        <div className="li">
          <span className="glyph"><Icon d={ICONS.shield} /></span>
          <button className="lit litbtn" aria-expanded={Boolean(open[key])} onClick={() => toggleOpen(key)}>
            <b>{f.title}</b><span className={open[key] ? "" : "two"}>{(f.since ? t("since {date}", { date: f.since }) + " · " : "") + f.short}</span>
          </button>
          <span className="row" style={{ display: "flex", gap: 8 }}>
            <button className="pillbtn" onClick={() => void post("/approval", { id: f.approval, ok: false })}>{t("No")}</button>
            <button className="pillbtn pri" onClick={() => void post("/approval", { id: f.approval, ok: true })}>{t("Allow")}</button>
          </span>
        </div>
        {open[key] && <ForYouDetail f={f} />}
      </div>
    );
  }
  const key = "f" + (f.task ?? f.title);
  const answering = Boolean(sheet && sheet.kind === "done" && sheet.id === (f.task ?? f.title));
  const shown = Boolean(open[key]) || answering;
  // collapsed, the first step says what to do, not why
  const first = (Object.fromEntries(f.parts).Steps ?? "").split("\n")[0]?.replace(/^\d+\.\s*/, "").trim();
  return (
    <div>
      <div className="li">
        <span className="glyph"><Icon d={ICONS.shield} /></span>
        <button className="lit litbtn" aria-expanded={shown} onClick={() => !answering && toggleOpen(key)}>
          <b>{f.title}</b>
          <span className={shown ? "" : "two"}>{(f.since ? t("since {date}", { date: f.since }) + " · " : "")
            + (shown ? t("collapse") : first ? t("Your step: {step}", { step: first }) : f.short)}</span>
        </button>
        {!answering && <button className="pillbtn" onClick={() => setSheet({ kind: "done", id: f.task ?? f.title, text: "", image: null })}>{t("Answer")}</button>}
      </div>
      {shown && <ForYouDetail f={f} />}
      {answering && <DoneSheet f={f} />}
    </div>
  );
}

/** The board's report stays with the founder until every proposal went to the CEO or the report is marked as read. */
function BoardPoint({ b }: { b: Board }) {
  const { board, setBoard, post } = useUi();
  // only "read", no "no": the CEO has the report itself and decides what to act on
  const markRead = () => post("/message", { text: `Board report of ${b.date} read. You decide yourself what to act on.` });
  return (
    <div>
      <div className="li">
        <span className="glyph"><Icon d={ICONS.eye} /></span>
        <span className="lit"><b>{t("Proposals from the board")}</b><span>{b.date + " · " + b.sentence}</span></span>
        <button className="pillbtn" aria-expanded={board} onClick={() => setBoard(!board)}>{board ? t("Less") : t("View")}</button>
      </div>
      {board && (
        <div className="bdetail">
          <p>{b.sentence}</p>
          <ul className="more">
            {b.proposals.map((v) => (
              <li key={v.text}>{v.text}{" "}
                {v.continue ? <span className="lbl">{t("passed to the CEO")}</span>
                  : <button className="textbtn" onClick={() => post("/message", { text: "Proposal from the board, please look at it: " + v.text })}>{t("To the CEO")}</button>}
              </li>
            ))}
          </ul>
          <button className="pillbtn" onClick={markRead}>{t("Read")}</button>
        </div>
      )}
    </div>
  );
}

/** "1 working now", "3 working now". */
export const working = (n: number): string => (n === 1 ? t("1 working now") : t("{n} working now", { n }));

/** The office: a desk per active person; the CEO's last orders fly as paper to the desks. */
export function Office() {
  const { situation: L, tick, go, choose } = useUi();
  const people = L.team.filter((p) => p.active);
  const resting = L.paused || !people.some((p) => p.working);
  const orders = L.channel.filter((m) => m.source === "ceo" && people.some((p) => p.id === m.to));
  const a = !resting && orders.length ? orders[tick % orders.length] : null;
  const goal = a ? people.findIndex((p) => p.id === a.to) : -1;
  const pos = (i: number) => (((2 * i + 1) / (2 * people.length)) * 100).toFixed(2) + "%";
  const caption = L.signed_out ? t("No AI is signed in for the team yet. In the terminal: tpng setup")
    : L.paused ? t("Paused, everyone is asleep")
    : resting ? t("The company is resting. New mail wakes the CEO.") : working(people.filter((p) => p.working).length);
  return (
    <section id="office" className={"office" + (resting ? " night" : "")} aria-label={t("The office")}>
      <div><h2 className="h2">{t("Office")}</h2><p className="lbl">{caption}</p></div>
      <div className="desks" style={{ "--n": people.length } as CSSProperties}>
        {goal > 0 && <span key={tick} className="paper" aria-hidden="true"
          style={{ "--from": pos(0), "--to": pos(goal), left: pos(0) } as CSSProperties} />}
        {people.map((p) => (
          <button key={p.id} className={"seat" + (!resting && (p.working || (a && a.to === p.id)) ? " busy" : "")}
            onClick={() => { go("team"); choose(p.id); }}>
            <span className="zzz" aria-hidden="true">z z</span>
            <Avatar p={p} />
            <span className="nm">{p.name}</span>
            <span className="dots" aria-hidden="true"><i /><i /><i /></span>
          </button>
        ))}
      </div>
      <p className="caption" aria-live="polite">{a ? <><b>{t("CEO to {name}:", { name: a.toName }) + " "}</b>{a.text}</> : resting ? "Psst." : ""}</p>
    </section>
  );
}

function Week() {
  const v = useUi().situation.history;
  const line = (key: "reached" | "replies", label: string, cls: string) => {
    const max = Math.max(1, ...v.map((d) => d[key]));
    const sum = v.reduce((a, d) => a + d[key], 0);
    return (
      <div className="wrow">
        <div><b>{sum}</b><span className="lbl">{t(label)}</span></div>
        <div className={"bars " + cls} role="img" aria-label={t(label) + ": " + v.map((d) => d[key]).join(", ")}>
          {v.map((d) => (
            <i key={d.day} className={d[key] ? "" : "null"} title={dayName(d.day) + " " + dayMonth(d.day) + ": " + d[key]}
              style={{ height: barHeight(d[key], max) + "%" }} />
          ))}
        </div>
      </div>
    );
  };
  return (
    <section className="card">
      <div className="sh" style={{ padding: 0 }}><h2 className="h2">{t("Week")}</h2><span className="lbl">{t("last 7 days")}</span></div>
      <div className="week">
        {line("reached", "People reached", "")}
        {line("replies", "Replies", "blue")}
        <div className="days" aria-hidden="true"><span /><div>{v.map((d) => <span key={d.day}>{dayName(d.day)}</span>)}</div></div>
      </div>
    </section>
  );
}

/** Where the effort of the week went, per channel: what reached people and how often the founder was needed for it. */
function Channels() {
  const c = useUi().situation.channels;
  return (
    <Section title="Channels" label={t("last 7 days")}>
      <div className="list">
        {c.length ? c.map((x) => (
          <div className="kv" key={x.channel}>
            <span><b style={{ fontWeight: 600 }}>{x.channel}</b></span>
            <span>{t("{n} reached people · you were needed {needed}×", { n: x.actions, needed: x.needed })
              + (x.expired ? " " + t("({n} links expired)", { n: x.expired }) : "")}</span>
          </div>
        )) : <Empty>{t("Nothing reached people yet")}</Empty>}
      </div>
    </Section>
  );
}

function Tracks() {
  const { situation } = useUi();
  return (
    <Section title="Tracks" label={t("this week")}>
      <div className="list">
        {(["customers", "product"] as const).map((k) => {
          const sp = situation.tracks[k];
          return (
            <div className="spur" key={k}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                <b>{k === "customers" ? t("Customers") : t("Product")}</b>
                <span className={"tag " + (sp ? "go" : "wait")}><i />{sp ? t("since {date}", { date: dayMonth(sp.since) }) : t("goal missing")}</span>
              </div>
              {sp && <p>{sp.goal}</p>}
              {sp?.state && <LongText text={sp.state} title={k === "customers" ? t("Customers") : t("Product")} lines={3} />}
            </div>
          );
        })}
      </div>
    </Section>
  );
}

export function Today() {
  const { situation: L, open, go } = useUi();
  const z = L.numbers;
  const deadline = L.deadlines[0];
  const boardOpen = Boolean(L.board?.open);
  return (
    <>
      <div><h1 className="h1">{t("Today")}</h1><p className="date">{longDate(L.now)}</p></div>
      <div className="stats">
        <Stat n={z.reached} label="People reached today" />
        <Stat n={z.replies} label={z.replies === 1 ? "Reply today" : "Replies today"} />
        <Stat n={z.payments} label={z.payments === 1 ? "Paying customer" : "Paying customers"} />
        <Stat n={z.turnover} label="Turnover this month" zero={z.turnover === "0 €"} />
      </div>
      <Office />
      <div className="grid2">
        <div className="col">
          <Ideas />
          <Section title="For you" label={L.for_you.length + (boardOpen ? 1 : 0) || ""}>
            <div className="list">
              {L.for_you.length || boardOpen ? <>
                {L.for_you.map((f) => <ForYouItem key={f.task ?? f.title} f={f} />)}
                {boardOpen && L.board && <BoardPoint b={L.board} />}
              </> : (
                <div className="done">
                  <Picture src="/images/desk.jpg" alt="" />
                  <p>{t("All done. The company keeps working without you.")}</p>
                </div>
              )}
            </div>
          </Section>
          <Updates />
          <Section title="Replies" label={t("to our mails")}>
            <div className="list">
              {L.replies.length ? L.replies.map((m) => (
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
              )) : <Empty>{t("No reply to our mails yet")}</Empty>}
            </div>
          </Section>
          {L.ceo && (
            <section className="card">
              <div className="who"><Avatar p={L.team[0]} small /><div><b>CEO</b><p className="lbl">{L.ceo.t}</p></div></div>
              <p className="one"><WithFiles text={L.ceo.sentence} /></p>
              <button className="textbtn" onClick={() => go("ceo")}>{t("To the conversation")}</button>
            </section>
          )}
          <Projects />
        </div>
        <div className="col">
          {deadline && (
            <section className="card">
              <p className="lbl">{t(deadline.what)}</p>
              {deadline.days < 0 ? (
                <p className="big late">{-deadline.days} <small>{deadline.days === -1 ? t("day overdue") : t("days overdue")}</small></p>
              ) : <p className="big">{deadline.days} <small>{deadline.days === 1 ? t("day") : t("days")}</small></p>}
              <p className="lbl" style={{ marginTop: 10 }}>
                {t("until {date}", { date: deadline.until }) + L.deadlines.slice(1).map((d) => " · " + t(d.what) + " " + t("until {date}", { date: d.until })).join("")}
              </p>
            </section>
          )}
          <Week />
          <Channels />
          <Tracks />
        </div>
      </div>
    </>
  );
}
