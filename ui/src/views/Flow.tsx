import { useEffect, useRef, useState, type CSSProperties } from "react";
import { blockOf, flowOf } from "../api.js";
import { t } from "../i18n.js";
import { Avatar, Empty, Icon, ICONS, LongText } from "../parts.js";
import { useUi } from "../state.js";

// Flow answers: how does the company work. Everyone works in blocks: they wake, work on one thing, hand it on and
// rest. The day hour by hour with each person's blocks and next block, the handoffs between them, who waits for whom,
// and what was made; a block opened shows what happened in it.

interface Block { id: string; start: string; end: string | null; minutes: number | null; trigger: string; state: "done" | "running" | "failed" }
interface Row { id: string; name: string; title: string; image: string | null; blocks: Block[]; next: { at: string | null; why: string } }
interface Handoff { t: string; from: string; to: string; kind: "order" | "request" | "message" | "result"; text: string; state: string }
interface Wait { who: string; on: string; what: string; since: string }
interface Output { t: string; who: string; kind: "result" | "idea" | "post"; title: string; detail: string }
interface FlowData {
  day: string; today: boolean; now: string; night: { from: number; until: number } | null;
  people: Row[]; handoffs: Handoff[]; waits: Wait[]; outputs: Output[];
  counts: { blocks: number; running: number; minutes: number; handoffs: number; open: number; waits: number; you: number };
  next: { who: string; name: string; at: string; why: string } | null;
  paused?: boolean;
}
interface Step { kind: "said" | "files" | "search" | "work" | "failed"; text: string; count?: number; failed?: number }
interface BlockData extends Block { who: string; name: string; title: string; image: string | null; day: string; steps: Step[];
  files: { path: string; kind: string }[]; usage: { tokens: number; fresh: number; turns: number | null } | null }

const KIND: Record<Handoff["kind"], string> = { order: "Order", request: "Request", message: "Message", result: "Result" };
const OUTPUT: Record<Output["kind"], [string, string]> = { result: ["Result", ICONS.check], idea: ["Idea", ICONS.eye], post: ["Post", ICONS.send] };
const minutesOf = (hm: string): number => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
const duration = (m: number): string => (m >= 60 ? t("{h} h {m} min", { h: Math.floor(m / 60), m: m % 60 }) : t("{m} min", { m }));
const amount = (n: number): string => (n >= 1e6 ? (n / 1e6).toFixed(1) + " " + t("million") : Math.round(n / 1000) + "k");

/** The block a "#flow/<who>/<id>" link opens. */
const blockOfHash = (): { who: string; id: string } | null => {
  const m = /^#flow\/([\w-]+)\/(\d{8}-\d{6}[\w-]*)$/.exec(location.hash);
  return m ? { who: m[1], id: m[2] } : null;
};

/** The day's window in hours: the waking hours, widened to every block. */
function windowOf(v: FlowData): [number, number] {
  let from = v.night ? v.night.until : 6;
  let to = v.night ? v.night.from : 22;
  if (to <= from) [from, to] = [6, 22];
  for (const r of v.people) for (const b of r.blocks) {
    from = Math.min(from, Math.floor(minutesOf(b.start) / 60));
    to = Math.max(to, Math.ceil(minutesOf(b.end ?? v.now) / 60));
  }
  return [Math.max(0, from), Math.min(24, Math.max(to, from + 1))];
}

function Lanes({ v, open }: { v: FlowData; open: (who: string, id: string) => void }) {
  const [from, to] = windowOf(v);
  const span = (to - from) * 60;
  const x = (hm: string) => Math.max(0, Math.min(100, ((minutesOf(hm) - from * 60) / span) * 100));
  const rowOf = new Map(v.people.map((p, i) => [p.id, i]));
  const hours = Array.from({ length: to - from + 1 }, (_, i) => from + i).filter((h, i, all) => all.length <= 10 || (h - from) % 2 === 0);
  const ROW = 52;
  const TOP = 28;
  return (
    <div className="lanes">
      <div className="lrow lhead" aria-hidden="true"><span /><div className="ltrack">{hours.map((h) => <span key={h} className="hour" style={{ left: ((h - from) / (to - from)) * 100 + "%" }}>{String(h).padStart(2, "0")}</span>)}</div><span /></div>
      {v.people.map((p) => {
        const nextAt = v.today && p.next.at && !p.next.at.includes(".") ? p.next.at : null;
        return (
          <div className="lrow" key={p.id}>
            <span className="lwho"><Avatar p={{ name: p.name, image: p.image, working: p.blocks.some((b) => b.state === "running") }} small />{p.name}</span>
            <div className="ltrack">
              {v.night && v.night.until > from && <i className="lnight" style={{ left: 0, width: x(String(v.night.until).padStart(2, "0") + ":00") + "%" }} />}
              {v.night && v.night.from < to && <i className="lnight" style={{ left: x(String(v.night.from).padStart(2, "0") + ":00") + "%", right: 0 }} />}
              {p.blocks.map((b) => {
                const left = x(b.start);
                const width = Math.max(0.8, x(b.end ?? v.now) - left);
                return (
                  <button key={b.id} className={"lblock b-" + b.state} style={{ left: left + "%", width: width + "%" }}
                    title={`${b.start}${b.end ? "–" + b.end : ""} · ${t(b.trigger)}`} aria-label={t("{name}'s block at {time}", { name: p.name, time: b.start })}
                    onClick={() => open(p.id, b.id)}>
                    {width > 6 && <span>{t(b.trigger)}</span>}
                  </button>
                );
              })}
              {nextAt && minutesOf(nextAt) / 60 < to && <span className="lnext" style={{ left: x(nextAt) + "%" }}>{nextAt}</span>}
            </div>
            {v.today ? (
              <span className="lafter"><b>{p.blocks.some((b) => b.state === "running") ? t("now") : p.next.at ?? t(p.next.why)}</b>
                {p.next.at && <small>{t(p.next.why)}</small>}</span>
            ) : (
              <span className="lafter"><b>{p.blocks.length ? duration(p.blocks.reduce((a, b) => a + (b.minutes ?? 0), 0)) : "–"}</b>
                <small>{p.blocks.length === 1 ? t("1 block") : t("{n} blocks", { n: p.blocks.length })}</small></span>
            )}
          </div>
        );
      })}
      <div className="loverlay" aria-hidden="true">
        {v.today && <><i className="lnow" style={{ left: x(v.now) + "%" }} /><span className="lnowtag" style={{ left: x(v.now) + "%" }}>{v.now}</span></>}
        {v.handoffs.filter((h) => rowOf.has(h.from) && rowOf.has(h.to) && h.from !== h.to).map((h, i) => {
          const a = rowOf.get(h.from)!;
          const b = rowOf.get(h.to)!;
          const style: CSSProperties = { left: x(h.t) + "%", top: TOP + Math.min(a, b) * ROW + ROW / 2, height: Math.abs(b - a) * ROW };
          return <i key={i} className={"lhand" + (b < a ? " up" : "")} style={style} title={`${h.t} ${h.from} → ${h.to}`} />;
        })}
      </div>
    </div>
  );
}

/** The day's lanes; where they are wider than the screen (a phone) they open at the current time, not at the morning. */
function LaneScroll({ v, open }: { v: FlowData; open: (who: string, id: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    const now = el?.querySelector<HTMLElement>(".lnow");
    if (!el || !now?.parentElement || el.scrollWidth <= el.clientWidth) return;
    el.scrollLeft = now.parentElement.offsetLeft + now.offsetLeft - el.clientWidth * 0.6;
  }, [v.today]);
  return <div className="lanescroll" ref={ref}><Lanes v={v} open={open} /></div>;
}

function Handoffs({ v }: { v: FlowData }) {
  const { situation } = useUi();
  const me = (situation.founder || t("You")).charAt(0).toUpperCase();
  const by = new Map(v.people.map((p) => [p.id, p]));
  if (!v.handoffs.length) return <Empty>{t("Nobody handed anything on yet on this day.")}</Empty>;
  return (
    <div className="hlist">
      {v.handoffs.slice(0, 12).map((h, i) => {
        const a = by.get(h.from);
        const b = by.get(h.to);
        return (
          <div className="hrow" key={i}>
            <time>{h.t}</time>
            <span className="hpair">{a && <Avatar p={{ ...a, working: false }} small />}<Icon d={ICONS.chevron} className="ic harrow" />{b ? <Avatar p={{ ...b, working: false }} small /> : <span className="meav">{me}</span>}</span>
            <span className={"kind k-" + h.kind}>{t(KIND[h.kind])}</span>
            <span className="htext"><LongText text={h.text} title={`${a?.name ?? h.from} → ${b?.name ?? h.to} · ${h.t}`} lines={2} /></span>
            <span className={"hstate" + (h.state === "open" ? " open" : "")}>{stateText(h.state)}</span>
          </div>
        );
      })}
    </div>
  );
}

function Waits({ v }: { v: FlowData }) {
  const { go, situation } = useUi();
  const me = (situation.founder || t("You")).charAt(0).toUpperCase();
  const by = new Map(v.people.map((p) => [p.id, p]));
  if (!v.waits.length) return <p className="lbl">{t("Nobody waits for anyone. Everyone can work on.")}</p>;
  return (
    <div className="wlist">
      {v.waits.map((w, i) => {
        const a = by.get(w.who);
        const b = by.get(w.on);
        return (
          <div className={"wrow2" + (w.on === "you" ? " you" : "")} key={i}>
            <div className="wpair">
              {a && <Avatar p={{ ...a, working: false }} small />}<b>{a?.name ?? w.who}</b>
              <span className="wdash" />
              {b ? <><Avatar p={{ ...b, working: false }} small /><b>{b.name}</b></> : <><span className="meav">{me}</span><b>{t("you")}</b></>}
            </div>
            <span className="wwhat">{w.what}{w.since ? " · " + t("since {date}", { date: w.since }) : ""}</span>
            {w.on === "you" && <button className="textbtn" onClick={() => go("home")}>{t("Decide now")}</button>}
          </div>
        );
      })}
    </div>
  );
}

function Outputs({ v }: { v: FlowData }) {
  const by = new Map(v.people.map((p) => [p.id, p]));
  if (!v.outputs.length) return <Empty>{t("Nothing made yet on this day.")}</Empty>;
  return (
    <div className="outgrid">
      {v.outputs.slice(0, 12).map((o, i) => {
        const who = by.get(o.who);
        return (
          <article className="card outcard" key={i}>
            <div className="outtop"><span className={"outic o-" + o.kind}><Icon d={OUTPUT[o.kind][1]} /></span>
              <span className="outname"><b>{o.title}</b><span className="lbl">{t(OUTPUT[o.kind][0])}</span></span></div>
            {o.detail && <div className="outtext"><LongText text={o.detail} title={o.title} lines={2} /></div>}
            <span className="outmeta">{who && <Avatar p={{ ...who, working: false }} small />}{(who?.name ?? o.who) + " · " + o.t}</span>
          </article>
        );
      })}
    </div>
  );
}

const STEP_ICON: Record<Step["kind"], string> = { said: ICONS.ceo, files: ICONS.work, search: ICONS.search, work: ICONS.settings, failed: ICONS.shield };

function BlockPage({ who, id, back, open }: { who: string; id: string; back: () => void; open: (who: string, id: string) => void }) {
  const { situation } = useUi();
  const [b, setB] = useState<BlockData | null | undefined>(undefined);
  const [all, setAll] = useState<FlowData | null>(null);
  useEffect(() => {
    void blockOf<BlockData>(who, id).catch(() => null).then(setB);
  }, [who, id, situation.now]);
  useEffect(() => {
    if (b?.day) void flowOf<FlowData>(b.day).catch(() => null).then(setAll);
  }, [b?.day]);
  if (b === undefined) return <p className="lbl">{t("Loading …")}</p>;
  if (!b) return <><nav className="crumbs"><button onClick={back}>{t("Flow")}</button></nav><Empty>{t("This block is not there any more.")}</Empty></>;
  const mine = all?.people.find((p) => p.id === who)?.blocks ?? [];
  const at = mine.findIndex((x) => x.id === id);
  const handed = all?.handoffs.filter((h) => h.from === who && b.end && h.t >= b.start && h.t <= b.end) ?? [];
  const by = new Map((all?.people ?? []).map((p) => [p.id, p]));
  return (
    <>
      <nav className="crumbs" aria-label={t("Breadcrumb")}><button onClick={back}>{t("Flow")}</button><span aria-hidden="true">/</span><b>{b.name + ", " + b.start}</b></nav>
      <section className={"card hero" + (b.state === "running" ? " live" : "")}>
        <Avatar p={{ name: b.name, image: b.image, working: b.state === "running" }} />
        <div className="herotext">
          <span className="lbl">{t("{name}'s block", { name: b.name }) + " · " + b.start + (b.end ? "–" + b.end : "") + (b.minutes !== null ? " · " + duration(b.minutes) : "")}</span>
          <h1 className="btitle">{b.trigger ? t(b.trigger) : t("Block")}</h1>
          <span className={"pcstate" + (b.state === "running" ? " go" : "")}><i />{b.state === "running" ? t("working now") : b.state === "done" ? t("done") : t("ended without an answer")}</span>
        </div>
        <div className="heroside">
          <button className="pillbtn" disabled={at <= 0} onClick={() => open(who, mine[at - 1].id)}>{t("Previous block")}</button>
          <button className="pillbtn" disabled={at < 0 || at >= mine.length - 1} onClick={() => open(who, mine[at + 1].id)}>{t("Next block")}</button>
        </div>
      </section>
      <div className="split">
        <div className="main2">
          <section className="card">
            <div className="cardhead"><h2 className="h2">{t("What happened")}</h2><span className="lbl">{t("from the block's own log, in order")}</span></div>
            {b.steps.length ? (
              <ol className="bsteps">
                {b.steps.map((s, i) => (
                  <li key={i} className={"bs-" + s.kind}><span className="bsic"><Icon d={STEP_ICON[s.kind]} /></span>
                    <span className="bstext">{s.kind === "said" ? <LongText text={s.text} title={b.name} lines={4} /> : s.kind === "files" ? t("Changed {files}", { files: s.text })
                      : s.kind === "search" ? t("Searched the web: {q}", { q: s.text })
                      : s.failed ? t("{n} commands, {f} of them failed", { n: s.count ?? 0, f: s.failed }) : s.count === 1 ? t("1 command") : t("{n} commands", { n: s.count ?? 0 })}</span></li>
                ))}
              </ol>
            ) : <p className="lbl">{t("The log of this block has no steps.")}</p>}
          </section>
        </div>
        <div className="aside2">
          {handed.length > 0 && (
            <section className="card">
              <h2 className="h2">{t("Handed on")}</h2>
              {handed.map((h, i) => {
                const to = by.get(h.to);
                return <div className="handed" key={i}><span className={"kind k-" + h.kind}>{t(KIND[h.kind])}</span>{to && <Avatar p={{ ...to, working: false }} small />}<b>{to?.name ?? h.to}</b><span className="lbl">{h.t}</span></div>;
              })}
            </section>
          )}
          <section className="card">
            <h2 className="h2">{t("Files")}</h2>
            {b.files.length ? b.files.map((f) => <div className="bfile" key={f.path}><code>{f.path}</code><span className="lbl">{t(f.kind)}</span></div>)
              : <p className="lbl">{t("No file changed in this block.")}</p>}
          </section>
          {b.usage && (
            <section className="card">
              <h2 className="h2">{t("The block in numbers")}</h2>
              <div className="gline"><span>{t("AI used")}</span><b>{amount(b.usage.tokens) + " " + t("tokens")}</b></div>
              <div className="gline"><span>{t("Of it new")}</span><b>{amount(b.usage.fresh)}</b></div>
              {b.usage.turns !== null && <div className="gline"><span>{t("Model calls")}</span><b>{b.usage.turns}</b></div>}
            </section>
          )}
        </div>
      </div>
    </>
  );
}

export function Flow() {
  const { situation, go } = useUi();
  const [day, setDay] = useState<"today" | "yesterday">("today");
  const [v, setV] = useState<FlowData | null>(null);
  const [blk, setBlk] = useState(blockOfHash);
  useEffect(() => {
    const onHash = () => setBlk(blockOfHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  useEffect(() => {
    let live = true;
    void flowOf<FlowData>(day === "yesterday" ? yesterdayOf(situation.now) : undefined).catch(() => null).then((d) => live && setV(d));
    return () => {
      live = false;
    };
  }, [day, situation.now]);
  const open = (who: string, id: string) => {
    location.hash = `flow/${who}/${id}`;
    window.scrollTo(0, 0);
  };
  if (blk) return <BlockPage who={blk.who} id={blk.id} open={open} back={() => { go("flow"); setBlk(null); }} />;
  return (
    <>
      <header className="pagehead">
        <div>
          <p className="eyebrow">{t("Each person wakes for a block, works on one thing, hands it on and rests.")}</p>
          <h1 className="h1">{t("Flow")}</h1>
        </div>
        <span className="segsm">
          <button className={day === "yesterday" ? "on" : ""} aria-pressed={day === "yesterday"} onClick={() => setDay("yesterday")}>{t("Yesterday")}</button>
          <button className={day === "today" ? "on" : ""} aria-pressed={day === "today"} onClick={() => setDay("today")}>{t("Today")}</button>
        </span>
      </header>
      {!v ? <p className="lbl">{t("Loading …")}</p> : <>
        <div className="figs4">
          <div className="card fig4"><span className="lbl">{t("Next block")}</span><b>{v.next?.at ?? "–"}</b>
            <span className="lbl">{v.next ? v.next.name + " · " + t(v.next.why) : v.paused ? t("Paused: nobody starts a block until you resume.") : t("Nobody has a time; they wake on a message or an order.")}</span></div>
          <div className="card fig4"><span className="lbl">{v.today ? t("Blocks today") : t("Blocks")}</span><b>{v.counts.blocks}</b>
            <span className="lbl">{(v.counts.running ? (v.counts.running === 1 ? t("1 running") : t("{n} running", { n: v.counts.running })) + " · " : "") + duration(v.counts.minutes)}</span></div>
          <div className="card fig4"><span className="lbl">{t("Handoffs")}</span><b>{v.counts.handoffs}</b>
            <span className="lbl">{v.counts.open ? t("{n} still open", { n: v.counts.open }) : t("none open")}</span></div>
          <div className="card fig4"><span className="lbl">{t("Waiting")}</span><b>{v.counts.waits}</b>
            <span className={"lbl" + (v.counts.you ? " youtext" : "")}>{v.counts.you === 1 ? t("1 waits for you") : v.counts.you ? t("{n} wait for you", { n: v.counts.you }) : t("nobody waits for you")}</span></div>
        </div>
        <section className="card lanescard">
          <div className="cardhead">
            <h2 className="h2">{v.today ? t("Today, hour by hour") : t("Yesterday, hour by hour")}</h2>
            <span className="legend2">
              <span><i className="lg lg-done" />{t("block")}</span><span><i className="lg lg-running" />{t("working now")}</span>
              <span><i className="lg lg-next" />{t("next block")}</span><span><i className="lg lg-hand" />{t("handoff")}</span>
              {v.night && <span><i className="lg lg-night" />{t("night rest")}</span>}
            </span>
          </div>
          <LaneScroll v={v} open={open} />
          <p className="lbl">{t("Click a block to see what happened in it.")}</p>
        </section>
        <div className="split">
          <section className="card main2">
            <div className="cardhead"><h2 className="h2">{t("Handoffs")}</h2><span className="lbl">{t("who gave what to whom")}</span></div>
            <Handoffs v={v} />
          </section>
          <section className="card aside2">
            <div className="cardhead"><h2 className="h2">{t("Who waits for whom")}</h2><span className="lbl">{t("now")}</span></div>
            <Waits v={v} />
          </section>
        </div>
        <section className="sect">
          <div className="sh"><h2 className="h2">{v.today ? t("Made today") : t("Made that day")}</h2><span className="lbl">{t("each with its evidence")}</span></div>
          <Outputs v={v} />
        </section>
      </>}
    </>
  );
}

/** A handoff's state in words: open, done, closed or answered at a time. */
function stateText(state: string): string {
  const answered = /^answered (.+)$/.exec(state);
  if (answered) return t("answered {time}", { time: answered[1] });
  return state ? t(state) : "";
}

/** Yesterday's date (YYYY-MM-DD) from HQ's "now". */
function yesterdayOf(now: string): string {
  const d = new Date(now.slice(0, 10) + "T12:00:00");
  d.setDate(d.getDate() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
