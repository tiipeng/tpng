import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { runsOf, upload } from "../api.js";
import { t, tLines } from "../i18n.js";
import { Avatar, Icon, ICONS, isOpen, LongText, TextSheet } from "../parts.js";
import { useUi } from "../state.js";
import { firstLine, longDate } from "../text.js";
import type { CeoFile, Run } from "../types.js";

// The CEO on one screen: on the left what it is doing, what waits for it, its plans, its last blocks and its files;
// on the right the same conversation as in Telegram, scrolling inside its own card.

/** While an answer of the CEO is due, the conversation looks this often instead of every 30 seconds. */
const WAITING_MS = 4000;

function Card({ title, label, children }: { title: string; label?: ReactNode; children: ReactNode }) {
  return (
    <section className="ccard">
      <div className="chead"><h2>{t(title)}</h2>{label !== undefined && <span className="lbl">{label}</span>}</div>
      {children}
    </section>
  );
}

function Overview() {
  const { situation: L, go, files, showText, sheet, setSheet, post, loadFile } = useUi();
  const [runs, setRuns] = useState<Run[] | null>(null);
  useEffect(() => {
    void runsOf<Run[]>("ceo").catch(() => null).then(setRuns);
  }, [L.now]);
  const me = L.tasks.find((p) => p.id === "ceo");
  const person = L.team.find((p) => p.id === "ceo");
  // an AI employee is the CEO under its own name
  const lead = person && person.name !== "CEO" ? person.name : null;
  const waiting = me?.next.items ?? [];
  const plans = L.projects.filter((p) => p.ceo_plan);
  const docs = (files.ceo as CeoFile | undefined)?.documents ?? [];
  const about = docs.find((d) => d.raw !== null);
  const kind = L.paused ? "off" : me?.now.kind ?? "wait";
  return (
    <div className="cside">
      <section className="ccard cwho">
        <Avatar p={{ name: person?.name ?? "CEO", image: person?.image ?? "ceo", working: kind === "go" }} />
        <div className="whotext">
          <h1>{person?.name ?? "CEO"}</h1>
          <p className={"now " + kind}>{me ? t(me.now.text) : ""}</p>
        </div>
      </section>
      {L.for_you.length > 0 && (
        <button className="ccard foryou" onClick={() => go("home")}>
          <b>{t(L.for_you.length === 1 ? "1 task for you" : "{n} tasks for you", { n: L.for_you.length })}</b>
          <span>{L.for_you[0].action && L.for_you[0].from ? `${L.for_you[0].from}: ${t(L.for_you[0].action)}` : t(L.for_you[0].title)}</span>
          <Icon d={ICONS.chevron} className="ic chev" />
        </button>
      )}
      {waiting.length > 0 && (
        <Card title={lead ? t("Waiting for {name}", { name: lead }) : "Waiting for the CEO"} label={waiting.length}>
          {waiting.slice(-3).reverse().map((m, i) => (
            <button className="cline" key={i} onClick={() => showText(t(m.label), m.text)}>
              <b>{t(m.label)}</b><span>{m.text}</span>
            </button>
          ))}
        </Card>
      )}
      {plans.length > 0 && (
        <Card title="Plans">
          {plans.slice(0, 3).map((p) => (
            <div className="cplan" key={p.name}>
              <div className="cplanhead"><b>{p.name}</b><span className="lbl">{p.ceo_plan!.done}/{p.ceo_plan!.total}</span></div>
              <div className="track"><i style={{ width: `${(100 * p.ceo_plan!.done) / Math.max(1, p.ceo_plan!.total)}%` }} /></div>
              {p.ceo_plan!.up_now && <span className="lbl">{t("Now")}: {p.ceo_plan!.up_now}</span>}
            </div>
          ))}
        </Card>
      )}
      {(L.updates ?? []).length > 0 && (
        <Card title="Updates" label={L.telegram ? t("Telegram only gets what needs you") : undefined}>
          {(L.updates ?? []).slice(0, 4).map((u, i) => (
            <div className="upd2" key={i}><span className="lbl">{u.t}</span><LongText text={tLines(u.text)} title={u.t} lines={2} /></div>
          ))}
        </Card>
      )}
      <Card title="Recent blocks">
        {runs && runs.length ? runs.slice(0, 4).map((r) => (
          <div className="crun" key={r.id}>
            <i className={"svc" + (r.ok ? "" : " bad")} />
            <span>{r.trigger ? t(r.trigger) : "—"}</span>
            <span className="lbl">{r.t.slice(-5)}{r.minutes !== null ? ` · ${r.minutes} min` : ""}</span>
          </div>
        )) : <span className="lbl">{runs ? t("No block yet") : t("Loading …")}</span>}
      </Card>
      <Card title="Files">
        <div className="cchips">
          {docs.map((d) => (
            <button className="cchip" key={d.id} title={d.text ? firstLine(d.text) : t("missing")} onClick={() => showText(t(d.title), d.text || t("This file is missing"))}>
              {t(d.title)}
            </button>
          ))}
          {about && (
            <button className="cchip edit" onClick={() => setSheet({ kind: "doc", id: about.id, text: about.raw ?? "", label: t("How you think and decide"), lang: true })}>
              {t("Change")} „{t(about.title)}“
            </button>
          )}
        </div>
      </Card>
      {about && isOpen(sheet, "doc", about.id) && (
        <div className="overlay" onClick={() => setSheet(null)}>
          <div className="dsheet" role="dialog" aria-modal="true" aria-label={t(about.title)} onClick={(e) => e.stopPropagation()}>
            <div className="dhead"><b>{t(about.title)}</b></div>
            <div style={{ padding: 16 }}>
              <TextSheet save={async (sh) => {
                const ok = await post("/text", { what: "founder", text: sh.text });
                if (ok) await loadFile("ceo", true);
                return ok;
              }} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** An attached file in the conversation by its name; the CEO gets its path. */
const fileNames = (text: string): string => text.replace(/^File: .*\/\d{8}-\d{6}-[0-9a-f]{4}-(.+)$/gm, (_, name: string) => t("File: {name}", { name }));

function Conversation() {
  const { situation: L, post, draft, setDraft, refresh } = useUi();
  const [files, setFiles] = useState<string[]>([]);
  const [loading, setLoading] = useState<number | null>(null);
  const attach = async (picked: File[]) => {
    for (const f of picked) {
      setLoading(0);
      const path = await upload(f, setLoading);
      if (path) setFiles((all) => [...all, "File: " + path]);
    }
    setLoading(null);
  };
  const box = useRef<HTMLDivElement>(null);
  const last = L.chat.at(-1);
  const ceo = L.team.find((p) => p.id === "ceo");
  const to = ceo && ceo.name !== "CEO" ? t("Message to {name}", { name: ceo.name }) : t("Message to the CEO");
  const due = last?.source === "you" || L.tasks.find((p) => p.id === "ceo")?.now.kind === "go";
  useEffect(() => {
    if (!due) return;
    const r = setInterval(() => void refresh(), WAITING_MS);
    return () => clearInterval(r);
  }, [due, refresh]);
  const inner = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useLayoutEffect(() => {
    // stays at the newest line while the long texts measure themselves, unless the founder scrolled up to read
    const el = box.current;
    if (!el || !inner.current) return;
    const down = () => stick.current && (el.scrollTop = el.scrollHeight);
    down();
    const watch = new ResizeObserver(down);
    watch.observe(inner.current);
    return () => watch.disconnect();
  }, []);
  useLayoutEffect(() => {
    stick.current = true;
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [L.chat.length, due]);
  const chat: ReactNode[] = [];
  const name = L.team.find((p) => p.id === "ceo")?.name ?? "CEO";
  let day = "";
  L.chat.forEach((m, i) => {
    if (m.day !== day) {
      day = m.day;
      chat.push(<p className="day" key={"d" + i}>{longDate(day)}</p>);
    }
    chat.push(
      <div className={"bub " + m.source} key={i}>
        <LongText text={fileNames(m.text)} title={m.source === "ceo" ? name : t("You")} lines={10} />
        {m.files?.map((f) => <a key={f.url} className="bfile" href={f.url} target="_blank" rel="noreferrer">{f.name}</a>)}
        <span className="bt">{m.t}</span>
      </div>,
    );
  });
  return (
    <section className="ccard talk">
      <div className="chead"><h2>{t("Conversation")}</h2>{L.telegram && <span className="lbl">{t("The same conversation as in Telegram")}</span>}</div>
      <div className="chat" ref={box} aria-live="polite"
        onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60; }}>
        <div className="chatin" ref={inner}>
          {chat}
          {last?.source === "you" && (
            <div className="bub ceo typing"><span className="dots" aria-hidden="true"><i /><i /><i /></span>{t("The CEO is writing …")}</div>
          )}
        </div>
      </div>
      {(files.length > 0 || loading !== null) && (
        <div className="attached" role="status">
          {files.map((f) => <span key={f}>{fileNames(f)}<button type="button" aria-label={t("Remove")} onClick={() => setFiles(files.filter((x) => x !== f))}>×</button></span>)}
          {loading !== null && <span>{t("Uploading, {n} %; keep this page open", { n: loading })}</span>}
        </div>
      )}
      <form className="send" onSubmit={(e) => {
        e.preventDefault();
        const text = [draft.trim(), ...files].filter(Boolean).join("\n");
        if (text && loading === null) {
          setDraft("");
          setFiles([]);
          void post("/message", { text });
        }
      }}>
        <label className="vh" htmlFor="message">{to}</label>
        <input id="message" placeholder={to} autoComplete="off" value={draft} onChange={(e) => setDraft(e.target.value)} />
        <span className="filebtn clip">
          <Icon d={ICONS.clip} />
          <input type="file" multiple disabled={loading !== null} aria-label={t("Attach files")} title={t("Attach files")} onChange={(e) => {
            void attach([...(e.target.files ?? [])]);
            e.target.value = "";
          }} />
        </span>
        <button type="submit" disabled={loading !== null} aria-label={t("Send")}><Icon d={ICONS.send} /></button>
      </form>
    </section>
  );
}

export function Ceo() {
  const { loadFile } = useUi();
  useEffect(() => {
    void loadFile("ceo");
  }, [loadFile]);
  return (
    <div className="ceopage">
      <Overview />
      <Conversation />
    </div>
  );
}
