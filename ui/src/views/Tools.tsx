import { useCallback, useEffect, useState } from "react";
import { send, toolsOf } from "../api.js";
import { t } from "../i18n.js";
import { Avatar, Empty, Section, Toggle } from "../parts.js";
import { useUi } from "../state.js";
import type { PersonTools, SkillCheck, Tool, ToolRequest, ToolsView } from "../types.js";

// The team's tools: the skills each person works with. Per person what comes with the role, what the founder added and
// what the team learned, switchable; a request for a skill from outside with what the check found; and for the whole
// team where the tools come from.

/** The team's tools, loaded once and again after every change. */
export function useTools(): [ToolsView | null, () => Promise<void>] {
  const [v, setV] = useState<ToolsView | null>(null);
  const load = useCallback(async () => setV(await toolsOf().catch(() => null)), []);
  useEffect(() => {
    void load();
  }, [load]);
  return [v, load];
}

const SHIPPED_SOURCE = (tool: Tool) => (tool.license ? `${tool.source} · ${tool.license}` : tool.kind === "learned" ? t("learned by {who}", { who: tool.source }) : tool.source);

function ToolRow({ tool, who, reload, add }: { tool: Tool; who: string; reload: () => Promise<void>; add?: boolean }) {
  const flip = async (on: boolean) => {
    if (await send("/tool", { who, name: tool.name, on })) await reload();
  };
  return (
    <div className="li tl-row">
      <span className="glyph tl-glyph" aria-hidden="true">{tool.title.slice(0, 1).toUpperCase()}</span>
      <span className="lit">
        <b>{t(tool.title)}</b>
        <span className="tl-line">{t(tool.line)}</span>
        <span className="tl-src">{SHIPPED_SOURCE(tool)}</span>
      </span>
      {!add && <span className="tl-uses" title={t("read this week")}>{tool.uses ? tool.uses : "–"}</span>}
      {add ? <button className="pillbtn" onClick={() => void flip(true)}>{t("Add")}</button>
        : <Toggle on={tool.on} label={t(tool.title)} onClick={() => void flip(!tool.on)} />}
    </div>
  );
}

/** What the automatic check found, as short facts. */
function CheckPills({ c }: { c: SkillCheck }) {
  const pills: [string, boolean][] = [
    [c.scripts || c.binaries ? t("{n} scripts", { n: c.scripts + c.binaries }) : t("Text only"), Boolean(c.scripts || c.binaries)],
    [c.network ? t("Uses the network") : t("Contacts no one"), c.network > 0],
    ...(c.secrets ? [[t("Touches keys or secrets"), true] as [string, boolean]] : []),
    ...(c.hidden ? [[t("Hidden characters"), true] as [string, boolean]] : []),
    ...(c.injection ? [[t("Text that gives the agent instructions"), true] as [string, boolean]] : []),
    ...(c.installs.length ? [[t("Installs software"), true] as [string, boolean]] : []),
    [c.license ? t("License: {name}", { name: c.license }) : t("No license found"), !c.license],
  ];
  return <div className="tl-pills">{pills.map(([text, warn]) => <span key={text} className={"tl-pill" + (warn ? " warn" : "")}>{text}</span>)}</div>;
}

function AskCard({ r, person, reload }: { r: ToolRequest; person: PersonTools | undefined; reload: () => Promise<void> }) {
  const decide = async (ok: boolean) => {
    if (await send("/tool_request", { id: r.id, ok })) await reload();
  };
  const name = person?.name ?? r.who;
  return (
    <section className="card tl-ask">
      <div className="tl-askhead">
        {person && <Avatar p={person} small />}
        <div className="lit">
          <b>{t("{name} asks for a tool: {tool}", { name, tool: r.name })}</b>
          {r.why && <p className="tl-why">“{r.why}”</p>}
          <span className="tl-src">{[r.source, r.version, r.license].filter(Boolean).join(" · ")}</span>
          <CheckPills c={r.check} />
          <span className="lbl">{t("Checked automatically, not read by a person. Only you decide.")}</span>
        </div>
      </div>
      <div className="tl-askbtns">
        <button className="pillbtn" onClick={() => void decide(false)}>{t("Not now")}</button>
        <button className="pillbtn pri" onClick={() => void decide(true)}>{t("Give it to {name}", { name })}</button>
      </div>
    </section>
  );
}

/** A person's tools, on their page. */
export function PersonToolsTab({ who }: { who: string }) {
  const [v, reload] = useTools();
  const [more, setMore] = useState(false);
  const p = v?.people.find((x) => x.id === who);
  if (!v) return <p className="lbl">{t("Loading …")}</p>;
  if (!p) return <Empty>{t("No tools for this person")}</Empty>;
  const role = p.tools.filter((x) => x.kind === "role");
  const added = p.tools.filter((x) => x.kind === "added");
  return (
    <div className="split">
      <div className="main2">
        {p.asks.map((r) => <AskCard key={r.id} r={r} person={p} reload={reload} />)}
        <Section title="Comes with the role" label={p.blocks_week === 1 ? t("read this week, of 1 block") : t("read this week, of {n} blocks", { n: p.blocks_week })}>
          <div className="list">{role.length ? role.map((x) => <ToolRow key={x.name} tool={x} who={who} reload={reload} />) : <Empty>{t("No tools come with this role")}</Empty>}</div>
        </Section>
        {added.length > 0 && (
          <Section title="Added by you">
            <div className="list">{added.map((x) => <ToolRow key={x.name} tool={x} who={who} reload={reload} />)}</div>
          </Section>
        )}
        {p.shared.length > 0 && (
          <Section title="Learned by the team" label={t("ways the team found out itself")}>
            <div className="list">{p.shared.map((x) => <ToolRow key={x.name} tool={x} who={who} reload={reload} />)}</div>
          </Section>
        )}
        {p.more.length > 0 && (
          <Section title="More tools" label={more ? undefined : t("{n} more in the catalog", { n: p.more.length })}>
            {more ? <div className="list">{p.more.map((x) => <ToolRow key={x.name} tool={x} who={who} reload={reload} add />)}</div>
              : <div className="docbtn"><button className="textbtn" onClick={() => setMore(true)}>{t("Show the catalog")}</button></div>}
          </Section>
        )}
      </div>
      <div className="aside2">
        <TrustCard />
        <section className="card tl-note">
          <h2 className="h2">{t("Why only a few")}</h2>
          <p>{t("Every tool costs {name} a little attention in every block. A few that fit work better than many. The number shows how often {name} read it this week.", { name: p.name })}</p>
        </section>
      </div>
    </div>
  );
}

function TrustCard() {
  const lines = ["Every file checked by tpng, scripts included", "Open license, source named", "Downloads nothing, sends nothing out",
    "One fixed version: it never changes unseen", "Rewritten for a team that works alone"];
  return (
    <section className="card tl-note">
      <h2 className="h2">{t("Checked before it arrives")}</h2>
      <ul className="tl-checks">{lines.map((l) => <li key={l}>{t(l)}</li>)}</ul>
      <p className="lbl">{t("This holds for the tools tpng brings. A tool a person asks for is only checked automatically; you decide.")}</p>
    </section>
  );
}

/** The whole team's tools: who has which, where they come from, and open requests. */
export function TeamTools() {
  const [v, reload] = useTools();
  const { openPerson, go } = useUi();
  if (!v) return <p className="lbl">{t("Loading …")}</p>;
  const counts = v.people.map((p) => p.on);
  const range = counts.length ? `${Math.min(...counts)}–${Math.max(...counts)}` : "0";
  return (
    <>
      <p className="tl-lead">{t("Every role starts with the tools that fit it. You don't have to choose anything; change it per person whenever you like.")}</p>
      <div className="tl-figs">
        <div><b>{v.counts.shipped + v.counts.added + v.counts.learned + v.counts.company}</b><span className="lbl">{t("tools in the team")}</span></div>
        <div><b>{v.sources.length}</b><span className="lbl">{t("sources, all open licenses")}</span></div>
        <div><b>{range}</b><span className="lbl">{t("per person")}</span></div>
        <div><b>{v.requests.length}</b><span className="lbl">{t("asked for")}</span></div>
      </div>
      {v.requests.map((r) => <AskCard key={r.id} r={r} person={v.people.find((p) => p.id === r.who)} reload={reload} />)}
      <div className="tl-grid">
        {v.people.map((p) => (
          <button key={p.id} className="card tl-who" onClick={() => (p.id === "ceo" ? go("ceo") : openPerson(p.id))}>
            <span className="tl-whohead"><Avatar p={p} small /><span className="lit"><b>{p.name}</b><span>{t(p.title)}</span></span></span>
            <span className="tl-chips">
              {[...p.tools, ...p.shared].filter((x) => x.on).map((x) => <span key={x.name} className={"tl-chip" + (x.source === "tpng" ? " own" : "")}>{t(x.title)}</span>)}
            </span>
          </button>
        ))}
      </div>
      <div className="split">
        <div className="main2">
          <Section title="Where they come from" label={t("every tool at one fixed version")}>
            <div className="list">
              {v.sources.map((s) => (
                <div className="kv" key={s.key}>
                  <span>{s.url ? <a href={s.url} target="_blank" rel="noreferrer">{s.name}</a> : s.name}<span className="lbl">{" · " + s.license}</span></span>
                  <span>{t("{n} tools", { n: s.count }) + (s.version ? " · " + s.version : "")}</span>
                </div>
              ))}
            </div>
          </Section>
        </div>
        <div className="aside2"><TrustCard /></div>
      </div>
    </>
  );
}
