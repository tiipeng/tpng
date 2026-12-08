import { t } from "../i18n.js";
import { Empty, Icon, ICONS, LongText } from "../parts.js";
import { useUi } from "../state.js";
import { dayMonth } from "../text.js";
import type { ProjectView } from "../types.js";
import { IdeaCard, ProjectSheet } from "./Decisions.js";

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

function Project({ p }: { p: ProjectView }) {
  const { openFile, showText } = useUi();
  const at = phaseOf(p);
  // without a build plan the CEO builds itself, along its own plan
  const cp = p.stories ? null : p.ceo_plan?.total ? p.ceo_plan : null;
  const part = p.stories ? Math.round((100 * p.done) / p.stories) : cp ? Math.round((100 * cp.done) / cp.total) : 0;
  return (
    <article className="card project">
      <div className="projhead">
        <span className="projicon"><Icon d={ICONS.work} /></span>
        <div className="projname">
          <h2>{p.name}</h2>
          <span className="lbl">{p.phase === "selling" ? t("selling since {date}", { date: p.for_sale ?? "" })
            : t("building") + ": " + (cp ? t("{done} of {total} steps of the CEO's plan done", { done: cp.done, total: cp.total }) : t(p.step))}</span>
        </div>
        <div className="projlinks">
          {p.plan && <button className="pillbtn" onClick={() => openFile(p.plan!)}>{t("Build plan")}</button>}
          {p.page && <a className="pillbtn" href={p.page} target="_blank" rel="noopener noreferrer">{p.phase === "selling" ? t("Product page") : t("Page")}</a>}
        </div>
      </div>
      <ol className="phases" aria-label={t("Phase")}>
        {PHASES.map((ph, i) => (
          <li key={ph} className={i < at ? "ph-done" : i === at ? "ph-now" : ""} aria-current={i === at ? "step" : undefined}>
            <i style={i === at && p.phase === "building" && (p.stories || cp) ? { background: `linear-gradient(90deg,var(--ink) ${part}%,var(--fill) ${part}%)` } : undefined} />
            {t(ph)}
          </li>
        ))}
      </ol>
      {p.phase === "building" ? (
        <div className="projfacts">
          {p.stories > 0 && <div className="pf2"><b>{p.done}<small>/{p.stories}</small></b><span className="lbl">{t("stories done")}</span></div>}
          {cp && <div className="pf2"><b>{cp.done}<small>/{cp.total}</small></b><span className="lbl">{t("steps of the CEO's plan done")}</span></div>}
          {p.milestones > 0 && <div className="pf2"><b>{p.reviewed}<small>/{p.milestones}</small></b><span className="lbl">{t("milestones reviewed")}</span></div>}
          {p.ceo_plan?.up_now && <div className="pf2 wide"><span className="lbl">{t("Next in the CEO's plan")}</span><span>{p.ceo_plan.up_now}</span></div>}
        </div>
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
      {p.outside && (
        <button className="textbtn" onClick={() => showText(t("Outside view of {name}, {date}", { name: p.name, date: p.outside!.t }), p.outside!.text)}>
          {t("Outside view of {date}", { date: p.outside.t })}
        </button>
      )}
    </article>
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
  const selling = L.projects.filter((p) => p.phase === "selling").length;
  // proposals still to decide or waiting for engineering; a started one is a project above
  const ideas = (L.ideas ?? []).filter((i) => ["new", "waiting"].includes(i.status));
  const waiting = ideas.filter((i) => i.status === "new").length;
  return (
    <>
      <header className="pagehead">
        <div>
          <p className="eyebrow">{[t("{n} building", { n: L.projects.length - selling }), t("{n} selling", { n: selling }),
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
      {L.projects.length ? L.projects.map((p) => <Project key={p.folder} p={p} />)
        : <Empty>{t("No project yet. The CEO proposes one, or you add one.")}</Empty>}
      {ideas.length > 0 && (
        <section className="sect">
          <div className="sh"><h2 className="h2">{t("Proposals")}</h2><span className="lbl">{t("new projects from the CEO or you; you decide")}</span></div>
          <div className="ideagrid">{ideas.map((i) => <IdeaCard key={i.id} i={i} />)}</div>
        </section>
      )}
      <Tracks />
      <Channels />
    </>
  );
}
