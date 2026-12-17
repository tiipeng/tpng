import { useEffect, useState } from "react";
import { companyFile } from "../api.js";
import { t } from "../i18n.js";
import { Avatar, Empty, LongText, RichText, WithFiles } from "../parts.js";
import { useUi } from "../state.js";
import type { KnowledgeFile, Person } from "../types.js";

// The four areas of the Team tab: the board of tasks, the company channel as a chat, the shared knowledge and what was
// published. `sel` is the person the founder picked above them, or undefined for everyone.

type Card = { id: string; kind: string; chip: string; text: string; meta?: string; detail?: string; state?: { kind: string; text: string } };

/** The person's state right now for an order card: working since when, or what they are waiting for. */
function stateOf(now: { kind: string; text: string }): { kind: string; text: string } {
  const text = now.kind === "go" ? now.text.replace(/^(working since \d\d:\d\d):.*$/s, "$1") : now.text;
  const own = t(text);
  return { kind: now.kind, text: own.charAt(0).toUpperCase() + own.slice(1) };
}

/** One card on the board; a tap shows the rest of the text and what it is measured by. */
function TaskCard({ c, person }: { c: Card; person: Person | { name: string } }) {
  const [open, setOpen] = useState(false);
  return (
    <button className={"tcard" + (open ? " open" : "")} aria-expanded={open} onClick={() => setOpen(!open)}>
      <span className="thead"><Avatar p={person} small /><span className="tname">{person.name}</span><span className={"chip " + c.kind}>{t(c.chip)}</span></span>
      {c.state && <span className={"tstate " + c.state.kind}>{c.state.text}</span>}
      <span className="ttext"><WithFiles text={c.text} /></span>
      {c.meta && <span className="tmeta">{c.meta}</span>}
      {c.detail && <span className="tdetail"><WithFiles text={c.detail} /></span>}
    </button>
  );
}

const SHOWN = 6;

/** Tasks as a board: up next, in progress, done today. */
export function Board({ sel }: { sel: Person | undefined }) {
  const { situation } = useUi();
  const [all, setAll] = useState<Record<string, boolean>>({});
  const next: Card[] = [];
  const doing: Card[] = [];
  const done: Card[] = [];
  for (const k of situation.tasks ?? []) {
    if (!k.active) continue;
    if (k.order?.open) {
      doing.push({ id: k.id, kind: "order", chip: "Order", text: k.order.text, meta: k.order.since ? t("Order since {date}", { date: k.order.since }) : undefined,
        detail: k.order.done_when ? t("Done when") + ": " + k.order.done_when : undefined, state: stateOf(k.now) });
    } else if (k.now.kind === "go") {
      const since = /^working since (\d\d:\d\d)/.exec(k.now.text)?.[1];
      doing.push({ id: k.id, kind: "work", chip: "Working", text: since ? k.now.text.replace(/^working since \d\d:\d\d:? ?/, "") || k.now.text : t(k.now.text),
        meta: since ? t("working since {time}", { time: since }) : undefined });
    }
    for (const n of k.next.items ?? k.next.points.map((p) => ({ kind: "story" as const, label: "Next", text: p, detail: undefined }))) {
      next.push({ id: k.id, kind: n.kind, chip: n.label, text: n.text, detail: n.detail });
    }
    for (const d of k.delivered ?? []) {
      done.push({ id: k.id, kind: "result", chip: "Delivered", text: d.what, meta: d.t, detail: d.evidence ? t("Evidence") + ": " + d.evidence : undefined });
    }
    if (k.order && !k.order.open) {
      done.push({ id: k.id, kind: "order", chip: "Order done", text: k.order.text, meta: k.order.since ? t("given {date}", { date: k.order.since }) : undefined,
        detail: k.order.done_when ? t("Done when") + ": " + k.order.done_when : undefined });
    }
  }
  for (const r of situation.requests) next.push({ id: r.to, kind: "request", chip: t("Request from {name}", { name: r.fromName }), text: r.text, meta: r.t });
  const mine = (c: Card) => !sel || c.id === sel.id;
  const person = (id: string) => situation.team.find((p) => p.id === id) ?? { name: id };
  const columns: [string, string, Card[]][] = [["next", t("Up next"), next.filter(mine)], ["doing", t("In progress"), doing.filter(mine)],
    ["done", t("Done today"), done.filter(mine)]];
  return (
    <div className="board">
      {columns.map(([key, title, cards]) => (
        <section className={"colm col-" + key} key={key} aria-label={title}>
          <div className="colh"><b>{title}</b><span className="count">{cards.length}</span></div>
          {cards.length ? (all[key] ? cards : cards.slice(0, SHOWN)).map((c, i) => <TaskCard key={key + i} c={c} person={person(c.id)} />)
            : <p className="nothing">{t("Nothing here")}</p>}
          {!all[key] && cards.length > SHOWN && (
            <button className="morebtn" onClick={() => setAll({ ...all, [key]: true })}>{t("Show {n} more", { n: cards.length - SHOWN })}</button>
          )}
        </section>
      ))}
    </div>
  );
}

/** A note of the shell to someone: technical, so only one line until it is opened. */
function ShellNote({ m }: { m: { toName: string; t: string; text: string } }) {
  const [open, setOpen] = useState(false);
  return (
    <button className={"sys" + (open ? " open" : "")} aria-expanded={open} onClick={() => setOpen(!open)}>
      <b>{t("Shell")}</b>{" " + t("to {name}", { name: m.toName }) + " · " + m.t}
      <span className="systext"><WithFiles text={m.text} /></span>
    </button>
  );
}

/** The company channel as a chat: who wrote to whom, the founder on the right, the shell as notes folded to one line. */
export function Chat({ sel }: { sel: Person | undefined }) {
  const { situation: L } = useUi();
  const [all, setAll] = useState(false);
  const lines = L.channel.filter((m) => !sel || m.source === sel.id || (m.toAll ?? [m.to]).includes(sel.id));
  const shown = all ? lines : lines.slice(-30);
  if (!lines.length) return <Empty>{t("Nothing in the channel right now")}</Empty>;
  return (
    <div className="tchat">
      {lines.length > shown.length && <button className="morebtn" onClick={() => setAll(true)}>{t("Show {n} earlier messages", { n: lines.length - shown.length })}</button>}
      {shown.map((m, i) => {
        if (m.source === "shell") return <ShellNote key={i} m={m} />;
        const me = m.source === "founder";
        return (
          <div className={"msg" + (me ? " me" : "")} key={i}>
            {!me && <Avatar p={L.team.find((p) => p.id === m.source) ?? { name: m.fromName }} small />}
            <div className="bubble">
              <div className="bhead"><b>{m.fromName}</b><span className="to">{"→ " + m.toName}</span><span>{m.t}</span></div>
              <div className="btext"><LongText text={m.text} title={m.fromName + " → " + m.toName + " · " + m.t} lines={8} /></div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

const HUES = ["#0066CC", "#34A853", "#AF52DE", "#FF9500", "#FF2D55", "#32ADE6"];
type Entry = { date: string | null; who: string | null; text: string };

/** The same split into entries as on the server: a new entry starts with a date, optionally as a list item. */
function entriesOf(text: string, people: string[]): Entry[] {
  const known = new Set(people.map((p) => p.toLowerCase()));
  const out: Entry[] = [];
  for (const raw of text.replace(/^#.*$/gm, "").split(/\n(?=- |\d\d\.\d\d\.\d{4})/)) {
    const line = raw.replace(/^- /, "").trim();
    if (!line) continue;
    const m = /^(\d\d\.\d\d\.\d{4})\s*·\s*([^·,.\n]+)(?:,\s*[^·.,\n]{1,30}\.)?\s*·?\s*([\s\S]*)$/.exec(line);
    const name = m?.[2]?.trim() ?? "";
    if (m && known.has(name.toLowerCase())) out.push({ date: m[1], who: name, text: m[3].trim() });
    else if (m) out.push({ date: m[1], who: null, text: line.slice(m[1].length).replace(/^\s*·\s*/, "") });
    else out.push({ date: null, who: null, text: line });
  }
  return out;
}

/** One topic opened: every entry with who wrote it, when, and its sources as links. */
function Reader({ k, back }: { k: KnowledgeFile; back: () => void }) {
  const { situation } = useUi();
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    void companyFile(k.path).then((f) => setText(f.text));
  }, [k.path]);
  const entries = text === null ? [] : entriesOf(text, situation.team.map((p) => p.name));
  const count = k.entries ?? entries.length;
  return (
    <article className="reader">
      <button className="back" onClick={back}>{"‹ " + t("All topics")}</button>
      <h2 className="h1 rtitle">{k.title ?? k.name}</h2>
      <span className="lbl">{`${k.name} · ${count} ${count === 1 ? t("entry") : t("entries")} · ` + t("updated {date}", { date: k.t })}</span>
      {text === null ? <p className="lbl">{t("Loading …")}</p> : entries.map((e, i) => {
        const person = situation.team.find((p) => p.name.toLowerCase() === (e.who ?? "").toLowerCase());
        return (
          <div className="entry" key={i}>
            {person ? <Avatar p={person} small /> : <span className="av s" />}
            <div className="etext">
              <div className="ehead">{(e.who ?? t("Sources")) + (e.date ? " · " + e.date : "")}</div>
              <RichText text={e.text.replace(/`/g, "")} />
            </div>
          </div>
        );
      })}
    </article>
  );
}

/** The shared knowledge: one card per topic, opened into a reader. */
export function KnowledgeArea({ sel }: { sel: Person | undefined }) {
  const { situation } = useUi();
  const [opened, setOpened] = useState<string | null>(null);
  const topics = situation.knowledge.filter((k) => !/^readme\.md$/i.test(k.name));
  const k = topics.find((x) => x.path === opened);
  if (k) return <Reader k={k} back={() => setOpened(null)} />;
  const shown = topics.filter((x) => !sel || (x.authors ?? []).some((a) => a.toLowerCase() === sel.name.toLowerCase()));
  return (
    <div className="karea">
      {shown.length ? (
        <div className="kgrid">
          {shown.map((topic, i) => (
            <button className="kcard" key={topic.path} onClick={() => setOpened(topic.path)}>
              <span className="ktop">
                <span className="kicon" style={{ background: HUES[i % HUES.length] }}>{(topic.title ?? topic.name).slice(0, 1).toUpperCase()}</span>
                <span className="lit"><b className="ktitle">{topic.title ?? topic.name}</b><span className="kfile">{topic.name}</span></span>
              </span>
              <span className="kex">{topic.excerpt || topic.line}</span>
              <span className="kfoot">
                <span className="avs">
                  {(topic.authors ?? []).map((a) => {
                    const p = situation.team.find((x) => x.name.toLowerCase() === a.toLowerCase());
                    return p ? <Avatar key={a} p={p} small /> : null;
                  })}
                </span>
                {`${topic.entries ?? topic.lines} ${topic.entries === 1 ? t("entry") : t("entries")} · ` + t("updated {date}", { date: topic.t })}
              </span>
            </button>
          ))}
        </div>
      ) : <Empty>{sel ? t("{name} has not written anything down yet", { name: sel.name }) : t("Nothing written down yet")}</Empty>}
      <p className="howto">{t("One file per topic, written by everyone. Each entry names who wrote it, when, and the source.")}</p>
    </div>
  );
}

const PLATFORMS: [string, string][] = [["threads", "Threads"], ["facebook", "Facebook"], ["instagram", "Instagram"], ["tiktok", "TikTok"],
  ["youtube", "YouTube"], ["bluesky", "Bluesky"]];

/** The platform's mark, drawn in white on its colour. */
function PlatformIcon({ platform }: { platform: string }) {
  if (platform === "facebook") {
    return <svg viewBox="0 0 24 24" fill="#fff" aria-hidden="true"><path d="M13.5 21v-7.5h2.6l.4-3h-3V8.6c0-.9.3-1.5 1.5-1.5h1.6V4.4c-.3 0-1.2-.1-2.3-.1-2.3 0-3.9 1.4-3.9 4v2.2H7.8v3h2.6V21z" /></svg>;
  }
  if (platform === "bluesky") {
    return <svg viewBox="0 0 24 24" fill="#fff" aria-hidden="true"><path d="M5.202 2.857C7.954 4.922 10.913 9.11 12 11.358c1.087-2.247 4.046-6.436 6.798-8.501C20.783 1.366 24 .213 24 3.883c0 .732-.42 6.156-.667 7.037-.856 3.061-3.978 3.842-6.755 3.37 4.854.826 6.089 3.562 3.422 6.299-5.065 5.196-7.28-1.304-7.847-2.97-.104-.305-.152-.448-.153-.327 0-.121-.05.022-.153.327-.568 1.666-2.782 8.166-7.847 2.97-2.667-2.737-1.432-5.473 3.422-6.3-2.777.473-5.899-.308-6.755-3.369C.42 10.04 0 4.615 0 3.883c0-3.67 3.217-2.517 5.202-1.026" /></svg>;
  }
  if (platform === "tiktok" || platform === "youtube") {
    return <svg viewBox="0 0 24 24" fill="#fff" aria-hidden="true"><path d="M9 7.5v9l7.5-4.5z" /></svg>;
  }
  if (platform === "instagram") {
    return <svg viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2" aria-hidden="true"><rect x="3.5" y="3.5" width="17" height="17" rx="5" /><circle cx="12" cy="12" r="4" /><circle cx="17.3" cy="6.7" r="1" fill="#fff" stroke="none" /></svg>;
  }
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d="M16.5 11.2c-.4-2.6-2.1-3.9-4.4-3.9-2.6 0-4.3 1.9-4.3 4.7s1.8 4.8 4.4 4.8c2 0 3.6-1.2 3.6-3 0-1.6-1.3-2.6-3.2-2.6-1.5 0-2.6.8-2.6 2 0 1 .9 1.7 2 1.7 2.6 0 3.6-2.6 3.3-5.6" />
      <path d="M19.5 7.5C18 4.6 15.4 3 12 3 6.8 3 3.5 6.6 3.5 12S6.8 21 12 21c3.6 0 6.3-1.8 7.6-5" />
    </svg>
  );
}

const COUNTED: [string, string][] = [["views", "Views"], ["likes", "Likes"], ["comments", "Comments"], ["shares", "Shares"]];
const COMMENT_STATE: Record<string, string> = { open: "Not answered yet", waiting: "The answer waits for you", answered: "Answered", left: "Left without an answer" };

/** What people wrote under the posts and what the team answered. */
function Comments({ platform }: { platform: string }) {
  const shown = (useUi().situation.comments ?? []).filter((c) => platform === "all" || c.platform === platform);
  if (!shown.length) return null;
  return (
    <section className="pitem" aria-label={t("Comments")}>
      <b>{t("Comments")}</b>
      {shown.map((c) => (
        <div className="entry" key={c.nr}>
          <span className={"plat sm " + c.platform}><PlatformIcon platform={c.platform} /></span>
          <div className="etext">
            <div className="ehead">{c.author} · {c.t} · {t(COMMENT_STATE[c.status])}</div>
            {c.text}
            {c.answer && <div className="lbl">{t("Answer: {text}", { text: c.answer })}</div>}
            {c.link && <div><a href={c.link} target="_blank" rel="noopener noreferrer">{t("Open on {platform}", { platform: PLATFORMS.find(([id]) => id === c.platform)?.[1] ?? c.platform }) + " ↗"}</a></div>}
          </div>
        </div>
      ))}
    </section>
  );
}

/** What went out on the company accounts, by platform. */
export function PublishedArea() {
  const { situation } = useUi();
  const [platform, setPlatform] = useState("all");
  const posts = situation.posts;
  const count = (k: string) => posts.filter((p) => k === "all" || p.platform === k).length;
  const shown = posts.filter((p) => platform === "all" || p.platform === platform);
  const name = (k: string) => PLATFORMS.find(([id]) => id === k)?.[1] ?? k;
  // filters only help once there is something to filter
  if (!posts.length) return <Empty>{t("Nothing published yet. As soon as the team posts for the company, it appears here.")}</Empty>;
  return (
    <div className="parea">
      <div className="pfilter">
        {[["all", t("All")] as [string, string], ...PLATFORMS].map(([k, label]) => (
          <button key={k} className={"pf" + (platform === k ? " on" : "")} aria-pressed={platform === k} onClick={() => setPlatform(k)}>
            {k !== "all" && <span className={"plat sm " + k}><PlatformIcon platform={k} /></span>}
            {label}<span className="n">{count(k)}</span>
          </button>
        ))}
      </div>
      <Comments platform={platform} />
      {shown.length ? (
        <div className="pgrid">
          {shown.map((p) => {
            const author = situation.team.find((x) => x.id === p.by);
            return (
              <article className="pitem" key={p.nr}>
                <div className="ptop">
                  <span className={"plat " + p.platform}><PlatformIcon platform={p.platform} /></span>
                  <span className="lit"><b>{name(p.platform)}</b><span>{p.t}</span></span>
                  <span className="chip live">{t("Online")}</span>
                </div>
                {p.image && <img src={p.image} alt={t("Image of the post")} loading="lazy" />}
                <p className="ptext">{p.text}</p>
                {p.numbers && <p className="lbl">{COUNTED.filter(([k]) => k in p.numbers!).map(([k, label]) => `${t(label)} ${p.numbers![k]}`).join(" · ")}</p>}
                <div className="pfoot">
                  {author && <><Avatar p={author} small /><span>{t("by {name}", { name: author.name })}</span></>}
                  {p.link && <a href={p.link} target="_blank" rel="noopener noreferrer">{t("Open on {platform}", { platform: name(p.platform) }) + " ↗"}</a>}
                </div>
              </article>
            );
          })}
        </div>
      ) : <Empty>{platform === "all" ? t("Nothing published yet") : t("Nothing published on {platform} yet", { platform: name(platform) })}</Empty>}
    </div>
  );
}
