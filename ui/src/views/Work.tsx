import { useEffect, useState } from "react";
import { t } from "../i18n.js";
import { Avatar, BottomSheet, Empty, Icon, ICONS, LongText, Toggle } from "../parts.js";
import { toast } from "../toast.js";
import { useUi, type ProjectNote } from "../state.js";
import { dayMonth } from "../text.js";
import type { ProjectView } from "../types.js";
import { IdeaCard, ProjectSheet } from "./Decisions.js";
import { PublishedArea } from "./TeamAreas.js";

// Work answers: what are we building and selling, and what comes next. Each project with its phase and progress,
// the ideas the team brought, this week's tracks and where the reach came from.

const PHASES = ["Idea", "Building", "Review", "Live", "Selling"];

/** Where a project stands on the way from idea to selling. */
function phaseOf(p: ProjectView): number {
  if (p.phase === "selling") return 4;
  if (p.stories > 0 && p.done >= p.stories) return p.accepted ? 3 : 2;
  // a product the CEO builds itself is built once every step of its plan is done
  if (!p.stories && p.ceo_plan?.total && p.ceo_plan.done >= p.ceo_plan.total) return 2;
  return 1;
}

/** How far a project is: its build plan's stories, else the CEO's plan for it; null without either. */
function progressOf(p: ProjectView): { text: string; part: number } | null {
  if (p.stories) return { text: t("{done} of {total} stories done", { done: p.done, total: p.stories }), part: Math.round((100 * p.done) / p.stories) };
  const cp = p.ceo_plan;
  if (cp?.total) return { text: t("CEO's plan: {done} of {total} steps", { done: cp.done, total: cp.total }), part: Math.round((100 * cp.done) / cp.total) };
  return null;
}

const inDays = (d: { days: number; until: string }) =>
  d.days < 0 ? t("since {date}", { date: d.until }) : d.days === 0 ? t("today") : t("in {n} days · {date}", { n: d.days, date: d.until });

/** The deadline that comes next; a passed one only when none is still ahead. */
const nextDeadline = (p: ProjectView) => [...p.deadlines].sort((a, b) => (a.days < 0 ? 1e6 - a.days : a.days) - (b.days < 0 ? 1e6 - b.days : b.days))[0];

const ordersText = (n: number) => (n === 1 ? t("1 order") : n ? t("{n} orders", { n }) : t("No orders"));

/** Its chip: paused, selling, or where the build stands. */
function chipOf(p: ProjectView): [string, string] {
  if (p.paused) return [t("Paused"), ""];
  if (p.phase === "selling") return [t("Sells"), "ok"];
  return p.still_days !== null && p.still_days >= 2 ? [t("Stands still"), "warn"] : [t("Builds"), "ok"];
}

/** What the daily check of its folder says, in a few words. */
function healthOf(p: ProjectView): { ok: boolean; text: string } | null {
  if (!p.health) return null;
  const n = p.health.high + p.health.medium;
  return n ? { ok: false, text: n === 1 ? t("1 note on its folder") : t("{n} notes on its folder", { n }) } : { ok: true, text: t("Folder in order") };
}

const WARN = "M12 4l9 16H3zM12 10v4M12 17.2v.1";
const CLOCK = "M12 7v5l3 2M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 0 0 0-17";

/** A project as a short card in the founder's order; a tap opens all of it. */
function ProjectCard({ p, i, open }: { p: ProjectView; i: number; open: () => void }) {
  const { situation } = useUi();
  const prog = progressOf(p);
  const d = nextDeadline(p);
  const [chip, tone] = chipOf(p);
  const h = healthOf(p);
  const faces = (p.team ?? []).map((w) => situation.team.find((x) => x.id === w.id)).filter((x) => x !== undefined).slice(0, 5);
  return (
    <button className={`card pj-card pj-c${i % 5}${p.paused ? " paused" : ""}`} onClick={open}
      aria-label={t("{name}, rank {n}, {state}. Open", { name: p.name, n: p.rank, state: chip })}>
      <span className="pj-top">
        <span className="pj-rank">{p.rank}</span>
        <b className="pj-name">{p.name}</b>
        <span className={"tag2 " + tone}>{chip}</span>
        <Icon d={ICONS.chevron} className="ic chev" />
      </span>
      <span className={"pj-goal" + (p.goal ? "" : " none")}>{p.goal || t("No goal from you yet")}</span>
      {prog && (
        <span className="pj-prog">
          <span className="pj-progline"><span>{prog.text}</span><span>{prog.part} %</span></span>
          <span className="pj-bar"><i style={{ width: prog.part + "%" }} /></span>
        </span>
      )}
      {d && <span className={"pj-due" + (d.days <= 7 ? " soon" : "")}><Icon d={CLOCK} />{t(d.what)} · {inDays(d)}</span>}
      <span className="pj-foot">
        {faces.length > 0 && <span className="pj-faces">{faces.map((x) => <Avatar key={x.id} p={{ ...x, working: false }} small />)}</span>}
        <span className="pj-orders">{ordersText(p.orders_7d)}</span>
        {h && <span className={"pj-health" + (h.ok ? "" : " warn")}><Icon d={h.ok ? ICONS.check : WARN} />{h.text}</span>}
      </span>
    </button>
  );
}

/** What a folder of a project holds, in the founder's words. */
function partName(path: string, team: { id: string; name: string }[]): string {
  if (path === "docs") return t("Plans and briefs");
  if (path === "public") return t("Its page");
  if (path.startsWith("team/")) return t("Files of {name}", { name: team.find((x) => x.id === path.slice(5))?.name ?? path.slice(5) });
  return path;
}

const GITHUB = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+?(?:\.git)?\/?$/;

/** The project's folder on the company's computer, what is in it, and its repository on GitHub if it has one. */
function ProjectFolder({ p }: { p: ProjectView }) {
  const { situation, post } = useUi();
  const [edit, setEdit] = useState<string | null>(null);
  const parts = p.layout ?? [];
  const save = async (repo: string) => {
    if (await post("/project_repo", { name: p.name, repo })) setEdit(null);
  };
  return (
    <section className="sect">
      <div className="sh"><h2 className="h2">{t("Folder")}</h2><span className="lbl mono">{p.folder}</span></div>
      <div className="list">
        {parts.map((x) => (
          <div className="li pj-folder" key={x.path}>
            <span className="glyph"><Icon d={ICONS.folder} /></span>
            <span className="lit"><b>{partName(x.path, situation.team)}</b><span className="mono">{x.path}/</span></span>
            <span className="lbl">{x.files === 1 ? t("1 file") : t("{n} files", { n: x.files })}</span>
          </div>
        ))}
        {!parts.length && <div className="li"><span className="lbl">{t("The folder is still empty.")}</span></div>}
        <div className="li pj-folder">
          <span className="glyph"><Icon d={ICONS.connections} /></span>
          {edit === null ? (
            <>
              <span className="lit"><b>GitHub</b>{p.repo
                ? <a href={p.repo} target="_blank" rel="noopener noreferrer">{p.repo.replace("https://github.com/", "")}</a>
                : <span>{t("No repository linked")}</span>}</span>
              <button className="pillbtn" onClick={() => setEdit(p.repo_given ? p.repo ?? "" : "")}>{p.repo_given ? t("Change") : t("Link repository")}</button>
            </>
          ) : (
            <form className="pj-repo" onSubmit={(e) => { e.preventDefault(); void save(edit.trim()); }}>
              <input type="url" inputMode="url" autoFocus value={edit} placeholder="https://github.com/…" aria-label={t("GitHub repository")}
                onChange={(e) => setEdit(e.target.value)} />
              <span className="pj-repobtns">
                <button className="pillbtn pri" type="submit" disabled={!edit.trim() || !GITHUB.test(edit.trim())}>{t("Save")}</button>
                {p.repo_given && <button className="pillbtn" type="button" onClick={() => void save("")}>{t("Remove")}</button>}
                <button className="pillbtn" type="button" onClick={() => setEdit(null)}>{t("Cancel")}</button>
              </span>
            </form>
          )}
        </div>
      </div>
      <p className="lbl pj-note">{t("The team keeps what it makes for the project in team/, one folder each. It is not committed, so it never reaches GitHub.")}</p>
    </section>
  );
}

/** The founder tells the people on a project something directly; kept, it holds for the project until they take it back. */
function ToTheTeam({ p }: { p: ProjectView }) {
  const { situation, post, notes: written, setNotes } = useUi();
  const people = situation.team.filter((x) => x.id !== "ceo" && x.active);
  const worked = (p.team ?? []).map((w) => w.id).filter((id) => people.some((x) => x.id === id));
  const ordered = [...people].sort((a, b) => (worked.includes(a.id) ? worked.indexOf(a.id) : 99) - (worked.includes(b.id) ? worked.indexOf(b.id) : 99));
  // The request names the project. A new name at the same path must not inherit an old draft.
  const key = JSON.stringify([p.folder, p.name]);
  const ambiguous = situation.projects.filter((x) => x.name === p.name || x.folder === p.folder).length !== 1;
  const reader = ({ id, name, title }: ProjectNote["to"][number]) => ({ id, name, title });
  const note: ProjectNote = written[key] ?? { to: people.filter((x) => x.id === worked[0]).map(reader), text: "", keep: false, company: situation.folder };
  const { text, keep, to } = note;
  // A role can now belong to someone else. Keep the original readers until the founder reviews them.
  const active = to.filter((old) => people.some((x) => x.id === old.id && x.name === old.name && x.title === old.title));
  const chosen = active.map((x) => x.id);
  const changed = active.length !== to.length;
  const write = (change: Partial<ProjectNote>) => setNotes((all) => ({ ...all, [key]: { ...(all[key] ?? note), ...change } }));
  const flip = (x: ProjectNote["to"][number]) => {
    const others = to.filter((r) => r.id !== x.id);
    write({ to: chosen.includes(x.id) ? others : [...others, reader(x)] });
  };
  const disabled = ambiguous || changed || note.pending || text.trim().length < 2 || (!chosen.length && !keep);
  const send = async () => {
    if (disabled) return;
    const pending = { ...note, pending: true };
    setNotes((all) => ({ ...all, [key]: pending }));
    const ok = await post("/project_note", { name: p.name, folder: p.folder, to: chosen, readers: active, text: text.trim(), keep });
    setNotes((all) => {
      const now = all[key];
      return { ...all, [key]: !now || (ok && now === pending) ? undefined : { ...now, pending: false } };
    });
    if (!ok) return;
    toast(chosen.length ? t("Sent to {names}; the CEO reads along.", { names: people.filter((x) => chosen.includes(x.id)).map((x) => x.name).join(", ") })
      : t("Kept for {name}.", { name: p.name }));
  };
  const notes = p.notes ?? [];
  return (
    <section className="sect">
      <div className="sh"><h2 className="h2">{t("To the team")}</h2><span className="lbl">{t("the CEO reads along")}</span></div>
      <form className="card pj-note" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <div className="pj-to" role="group" aria-label={t("Who should read it")}>
          {ordered.map((x) => {
            const on = chosen.includes(x.id);
            return (
              <button type="button" key={x.id} className={"pj-chip" + (on ? " on" : "")} aria-pressed={on} onClick={() => flip(x)}>
                <Avatar p={{ ...x, working: false }} small />{x.name}
              </button>
            );
          })}
        </div>
        {ambiguous && <p role="status">{t("This project cannot be identified. Check its name and folder before sending.")}</p>}
        {changed && (
          <div>
            <p role="status">{t("The assignment for {names} changed or is no longer available. Check the recipients before sending.", {
              names: to.filter((x) => !active.includes(x)).map((x) => x.title ? x.name + " (" + x.title + ")" : x.name).join(", "),
            })}</p>
            <button type="button" className="pillbtn" onClick={() => write({ to: active })}>{t("I have checked it")}</button>
          </div>
        )}
        <textarea value={text} rows={3} maxLength={2000} aria-label={t("Message to the team")}
          placeholder={t("What should they know or do differently for {name}?", { name: p.name })} onChange={(e) => write({ text: e.target.value })} />
        <div className="pj-keep">
          <span><b>{t("Holds from now on")}</b><span className="lbl">{t("It stands in every order for {name} until you take it back.", { name: p.name })}</span></span>
          <Toggle on={keep} label={t("Holds from now on")} onClick={() => write({ keep: !keep })} />
        </div>
        <button className="pillbtn pri lg" type="submit" disabled={disabled}>{t("Send")}</button>
      </form>
      {notes.length > 0 && (
        <div className="list">
          {notes.map((n) => (
            <div className="li" key={n.time}>
              <span className="lit"><b className="pj-held">{n.text}</b><span>{t("holds since {date}", { date: n.t })}</span></span>
              <button className="pillbtn" onClick={() => void post("/project_note_drop", { name: p.name, time: n.time })}>{t("Take back")}</button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/**
 * Notes whose project has another name or folder now, or is gone: their words stay to be read until the founder discards
 * them, and go back to the project's form when it returns. Only for the company they were written in, as HQ names it.
 */
function LeftNotes() {
  const { situation: L, notes, setNotes } = useUi();
  const left = Object.entries(notes).flatMap(([key, note]) => {
    const [folder, name] = JSON.parse(key) as [string, string];
    const gone = !L.projects.some((p) => p.folder === folder && p.name === name);
    return note?.text.trim() && gone && note.company && note.company === L.folder ? [{ key, name, note }] : [];
  });
  if (!left.length) return null;
  return (
    <div className="needs">
      {left.map(({ key, name, note }) => (
        <article className="need quiet" key={key}>
          <p className="lbl" role="status">{t("This project has changed or is no longer there. HQ has not confirmed your note:")}</p>
          <b>{name}</b>
          <p className="lbl">{[...note.to.map((x) => x.name), note.keep ? t("Holds from now on") : ""].filter(Boolean).join(" · ")}</p>
          <p className="needbody">{note.text}</p>
          <button className="textbtn" onClick={() => setNotes((all) => ({ ...all, [key]: undefined }))}>{t("Discard")}</button>
        </article>
      ))}
    </div>
  );
}

/** A project, all of it: the founder's goal and deadlines, its phase, who worked on it, its folder, and its rank. */
function ProjectPage({ p, i }: { p: ProjectView; i: number }) {
  const { post, openFile, showText, situation, openPerson } = useUi();
  const at = phaseOf(p);
  const prog = progressOf(p);
  const [chip, tone] = chipOf(p);
  const h = healthOf(p);
  return (
    <div className={`psheetbody pj-page pj-c${i % 5}${p.paused ? " paused" : ""}`}>
      <header className="pj-head">
        <span className="pj-rank lg">{p.rank}</span>
        <h2 className="h1">{p.name}</h2>
        <span className={"tag2 " + tone}>{chip}</span>
      </header>
      <section className="card pj-box">
        <span className="lbl">{t("Your goal")}</span>
        <p className={p.goal ? "" : "lbl"}>{p.goal || t("No goal from you yet. The CEO works from its own plan.")}</p>
        {!p.ranked && <span className="lbl">{t("not ranked by you yet")}</span>}
      </section>
      {p.deadlines.length > 0 && (
        <div className="list">
          {p.deadlines.map((d) => (
            <div className="li pj-deadline" key={d.what + d.until}>
              <span className="lit"><b>{t(d.what)}</b></span>
              <span className={"pj-when" + (d.days >= 0 && d.days <= 7 ? " soon" : "")}>{inDays(d)}</span>
            </div>
          ))}
        </div>
      )}
      <ol className="phases" aria-label={t("Phase")}>
        {PHASES.map((ph, n) => (
          <li key={ph} className={n < at ? "ph-done" : n === at ? "ph-now" : ""} aria-current={n === at ? "step" : undefined}><i />{t(ph)}</li>
        ))}
      </ol>
      {p.phase === "building" ? (
        <section className="card pj-box">
          <span className="lbl">{prog ? prog.text : t(p.step)}</span>
          {prog && <span className="pj-bar"><i style={{ width: prog.part + "%" }} /></span>}
          {p.ceo_plan?.up_now && <><span className="lbl">{t("Next in the CEO's plan")}</span><p>{p.ceo_plan.up_now}</p></>}
        </section>
      ) : (
        <div className="projfacts">
          <div className="pf2"><b>{p.visits ?? 0}</b><span className="lbl">{t("visits in 7 days")}</span></div>
          <div className="pf2"><b>{p.sales}</b><span className="lbl">{t("sales · {recent} in 7 days", { recent: p.recent })}</span></div>
          <div className="pf2"><b>{p.turnover}</b><span className="lbl">{t("turnover")}</span></div>
          <div className="pf2"><b>{p.posts}</b><span className="lbl">{t("posts name the page")}</span></div>
        </div>
      )}
      {p.phase === "selling" && (
        <ul className="checks">
          {p.homepage !== null && <li className={p.homepage ? "" : "warn"}>{p.homepage ? t("linked on the homepage") : t("not linked on the homepage")}</li>}
          {p.payable === false && <li className="warn">{t("its page shows no way to pay")}</li>}
          <li className={p.delivery.startsWith("automatic") ? "" : "warn"}>{t(p.delivery)}</li>
          {p.no_plan && <li className="warn">{t("no plan has an open step for it")}</li>}
        </ul>
      )}
      <section className="sect">
        <div className="sh"><h2 className="h2">{t("Who worked on it")}</h2><span className="lbl">{t("orders in the last 7 days")}</span></div>
        <div className="list">
          {(p.team ?? []).map((w) => {
            const x = situation.team.find((m) => m.id === w.id);
            return x ? (
              <button className="li" key={w.id} onClick={() => openPerson(w.id)}>
                <Avatar p={x} small />
                <span className="lit"><b>{x.name}</b><span>{t(x.title)}</span></span>
                <span className="lbl">{ordersText(w.n)}</span>
              </button>
            ) : (
              <div className="li" key={w.id}><span className="lit"><b>{w.id}</b></span><span className="lbl">{ordersText(w.n)}</span></div>
            );
          })}
          {!(p.team ?? []).length && <div className="li"><span className="lbl">{t("Nobody had an order for it this week.")}</span></div>}
        </div>
      </section>
      <ToTheTeam p={p} />
      <ProjectFolder p={p} />
      {h && (
        <section className="card pj-box">
          <span className={"pj-health" + (h.ok ? "" : " warn")}><Icon d={h.ok ? ICONS.check : WARN} />{h.text}</span>
          {p.health && p.health.findings.length > 0 && <ul className="checks">{p.health.findings.map((f) => <li key={f} className="warn">{t(f)}</li>)}</ul>}
        </section>
      )}
      {(p.plan || p.page || p.outside) && (
        <div className="pj-actions">
          {p.plan && <button className="pillbtn lg" onClick={() => openFile(p.plan!)}>{t("Build plan")}</button>}
          {p.page && <a className="pillbtn lg" href={p.page} target="_blank" rel="noopener noreferrer">{p.phase === "selling" ? t("Product page") : t("Page")}</a>}
          {p.outside && (
            <button className="pillbtn lg" onClick={() => showText(t("Outside view of {name}, {date}", { name: p.name, date: p.outside!.t }), p.outside!.text)}>
              {t("Outside view of {date}", { date: p.outside.t })}
            </button>
          )}
        </div>
      )}
      <div className="pj-actions">
        {p.rank > 1 && <button className="pillbtn lg" onClick={() => void post("/project_rank", { name: p.name, rank: p.rank - 1 })}>{t("Move up")}</button>}
        {p.rank < p.ranks && <button className="pillbtn lg" onClick={() => void post("/project_rank", { name: p.name, rank: p.rank + 1 })}>{t("Move down")}</button>}
        <button className="pillbtn lg" onClick={() => void post("/project_pause", { name: p.name, paused: !p.paused })}>{p.paused ? t("Go on") : t("Pause")}</button>
      </div>
    </div>
  );
}

/** Where the orders of the week went: one bar, a part per project, then work for all and orders that named none. */
function WorkSplit({ projects }: { projects: ProjectView[] }) {
  const split = useUi().situation.orders_split ?? [];
  const all = split.reduce((a, b) => a + b.n, 0);
  if (!all) return null;
  const at = (name: string) => projects.findIndex((p) => p.name === name);
  const named = (name: string) => (name === "company" ? t("For all projects") : name || t("Without a project"));
  const rank = (name: string) => (at(name) < 0 ? 99 : at(name));
  const rows = [...split].sort((a, b) => rank(a.name) - rank(b.name) || b.n - a.n);
  const tone = (name: string) => (at(name) >= 0 ? `pj-c${at(name) % 5}` : name === "company" ? "all" : "rest");
  return (
    <section className="sect">
      <div className="sh"><h2 className="h2">{t("Where the work went")}</h2><span className="lbl">{t("last 7 days")}</span></div>
      <div className="card pj-split">
        <span className="pj-splitbar" aria-hidden="true">{rows.map((r) => <i key={r.name} className={tone(r.name)} style={{ flexGrow: r.n }} />)}</span>
        {rows.map((r) => (
          <div className="pj-splitrow" key={r.name}>
            <i className={tone(r.name)} />
            <span>{named(r.name)}</span>
            <b>{ordersText(r.n)}</b>
          </div>
        ))}
      </div>
    </section>
  );
}

function Tracks() {
  const { situation } = useUi();
  return (
    <section className="sect">
      <div className="sh"><h2 className="h2">{t("This week's tracks")}</h2><span className="lbl">{t("set by the CEO")}</span></div>
      <div className="tracks">
        {(["customers", "product"] as const).map((k) => {
          const sp = situation.tracks[k];
          return (
            <div className="card trackcard" key={k}>
              <div className="cardhead"><b>{k === "customers" ? t("Customers") : t("Product")}</b>
                <span className={"tag2 " + (sp ? "ok" : "warn")}>{sp ? t("since {date}", { date: dayMonth(sp.since) }) : t("goal missing")}</span></div>
              {sp ? <p className="trackgoal">{sp.goal}</p> : <p className="lbl">{t("The CEO sets this week's goal at the next planning.")}</p>}
              {sp?.state && <LongText text={sp.state} title={k === "customers" ? t("Customers") : t("Product")} lines={3} />}
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** Where the effort of the week went, per channel: what reached people and how often the founder was needed for it. */
function Channels() {
  const c = useUi().situation.channels;
  const top = Math.max(1, ...c.map((x) => x.actions));
  return (
    <section className="sect">
      <div className="sh"><h2 className="h2">{t("Channels")}</h2><span className="lbl">{t("last 7 days")}</span></div>
      <div className="card">
        {c.length ? c.map((x) => (
          <div className="rank" key={x.channel}>
            <span className="rname">{x.channel}</span>
            <span className="rbar"><i style={{ width: Math.max(3, (100 * x.actions) / top) + "%" }} /></span>
            <span className="rnum">{x.actions}</span>
            <span className="lbl rnote">{t("you were needed {needed}×", { needed: x.needed }) + (x.expired ? " · " + t("({n} links expired)", { n: x.expired }) : "")}</span>
          </div>
        )) : <p className="lbl">{t("Nothing reached people yet")}</p>}
      </div>
    </section>
  );
}

export function Work() {
  const { situation: L, sheet, setSheet } = useUi();
  const [open, setOpen] = useState<string | null>(null);
  // proposals still to decide or waiting for engineering; a started one is a project above
  const ideas = (L.ideas ?? []).filter((i) => ["new", "waiting"].includes(i.status));
  const waiting = ideas.filter((i) => i.status === "new").length;
  const paused = L.projects.filter((p) => p.paused).length;
  const soon = L.projects.filter((p) => !p.paused).flatMap((p) => p.deadlines).filter((d) => d.days >= 0).sort((a, b) => a.days - b.days)[0];
  const at = L.projects.findIndex((p) => p.folder === open);
  useEffect(() => {
    if (open === null) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  return (
    <>
      <header className="pagehead">
        <div>
          <p className="eyebrow">{[L.projects.length === 1 ? t("1 project") : t("{n} projects", { n: L.projects.length }),
            paused ? t("{n} paused", { n: paused }) : "",
            soon ? (soon.days === 0 ? t("deadline today") : t("deadline in {n} days", { n: soon.days })) : "",
            waiting === 1 ? t("1 proposal waits for you") : waiting ? t("{n} proposals wait for you", { n: waiting }) : ""].filter(Boolean).join(" · ")}</p>
          <h1 className="h1">{t("Work")}</h1>
        </div>
        {!(sheet && sheet.kind === "project") && (
          <button className="pillbtn" onClick={() => setSheet({ kind: "project", id: "new", title: "", text: "", folder: "", existing: false })}>
            <Icon d={ICONS.plus} />{t("Add a project")}
          </button>
        )}
      </header>
      <ProjectSheet />
      <LeftNotes />
      <section className="sect">
        <div className="sh"><h2 className="h2">{t("Projects")}</h2>{L.projects.length > 1 && <span className="lbl">{t("in your order")}</span>}</div>
        {L.projects.length ? (
          <div className="pj-grid">{L.projects.map((p, i) => <ProjectCard key={p.folder} p={p} i={i} open={() => setOpen(p.folder)} />)}</div>
        ) : <Empty>{t("No project yet. The CEO proposes one, or you add one.")}</Empty>}
      </section>
      <WorkSplit projects={L.projects} />
      {ideas.length > 0 && (
        <section className="sect">
          <div className="sh"><h2 className="h2">{t("Proposals")}</h2><span className="lbl">{t("new projects from the CEO or you; you decide")}</span></div>
          <div className="ideagrid">{ideas.map((i) => <IdeaCard key={i.id} i={i} />)}</div>
        </section>
      )}
      <Tracks />
      <Channels />
      <section className="sect">
        <div className="sh"><h2 className="h2">{t("Published")}</h2><span className="lbl">{t("what went out on the company's accounts")}</span></div>
        <PublishedArea />
      </section>
      {at >= 0 && <BottomSheet label={L.projects[at].name} close={() => setOpen(null)}><ProjectPage p={L.projects[at]} i={at} /></BottomSheet>}
    </>
  );
}
