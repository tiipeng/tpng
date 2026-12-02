import { t } from "../i18n.js";
import { Avatar, Empty, ExpandRow, LongText, Picture, Runs, isOpen, LEVELS, Row, RuntimeRows, Section, Segmented, Stepper, TextSheet, Toggle } from "../parts.js";
import { useEffect, useState } from "react";
import { threadOf } from "../api.js";
import { useUi } from "../state.js";
import { Board, Chat, KnowledgeArea, PublishedArea } from "./TeamAreas.js";
import { working } from "./Today.js";
import { buildLine } from "../text.js";
import type { Person, Thread, UnitFile } from "../types.js";

// Team: everyone with their file, the tasks, the company channel and what was published.

const inner = { background: "var(--bg)" };

const KIND: Record<string, string> = { order: "Order", sent: "Sent", received: "Received", result: "Result" };

/** Everything about the person's current work in one place: order, messages, requests, results. */
function ThreadView({ id }: { id: string }) {
  const { situation } = useUi();
  const [thread, setThread] = useState<Thread | null>(null);
  useEffect(() => {
    void threadOf<Thread>(id).catch(() => null).then((t) => setThread(t ?? null));
  }, [id, situation.now]);
  return (
    <div className="sect">
      <div className="sh"><h2 className="h2" style={{ fontSize: 17 }}>{t("Current work")}</h2><span className="lbl">{thread?.open ? t("order open") : ""}</span></div>
      <div className="list funk" style={inner}>
        {thread && thread.items.length ? thread.items.map((i, n) => (
          <div className="li" key={n}>
            <div className="lit">
              <p className="fhead"><b>{t(KIND[i.kind] ?? i.kind)}</b>{" " + i.who}<span>{i.t}</span></p>
              <div className="ftext"><LongText text={i.text} title={t(KIND[i.kind] ?? i.kind) + " " + i.who + " · " + i.t} /></div>
            </div>
          </div>
        )) : <Empty>{thread ? t("No order and no messages yet") : t("Loading …")}</Empty>}
      </div>
    </div>
  );
}

/** The company's skills and the ones the agents learned, with how often they were used. */
function Skills() {
  const { situation } = useUi();
  const learned = situation.skills.filter((s) => s.kind === "learned");
  return (
    <Section title="Skills" label={t("{learned} learned · {given} given", { learned: learned.length, given: situation.skills.length - learned.length })}>
      <div className="list">
        {situation.skills.length ? situation.skills.map((s) => (
          <div className="li" key={s.kind + s.name}>
            <span className="lit">
              <b>{s.name}</b>
              <span className="two">{(s.kind === "learned" ? t("learned · used {n}×", { n: s.uses ?? 0 }) + (s.last ? ", " + t("last {date}", { date: s.last.slice(5, 10) }) : "") : t("given")) + " · " + s.description}</span>
            </span>
          </div>
        )) : <Empty>{t("No skills yet")}</Empty>}
      </div>
    </Section>
  );
}

/** The weekly goal of a self-directed person: what it is, who set it; the founder can replace it. */
function WeeklyGoal({ a }: { a: UnitFile }) {
  const { post, loadFile, sheet, setSheet } = useUi();
  const w = a.weekly_goal;
  if (!w) {
    return (
      <div className="sect">
        <div className="sh"><h2 className="h2" style={{ fontSize: 17 }}>{t("Weekly goal")}</h2></div>
        <div className="list" style={inner}><Empty>{t("{name} works on orders from the CEO, not on a weekly goal", { name: a.name })}</Empty></div>
      </div>
    );
  }
  const editing = sheet?.kind === "goal" && sheet.id === a.id ? sheet : null;
  const by = w.by === "founder" ? t("set by you") : t("set by the CEO");
  return (
    <div className="sect">
      <div className="sh">
        <h2 className="h2" style={{ fontSize: 17 }}>{t("Weekly goal")}</h2>
        <span className="lbl">{w.goal ? `${by}, ${w.since}${w.old ? ", " + t("older than a week") : ""}` : t("none set")}</span>
      </div>
      <div className="list" style={inner}>
        {editing ? (
          <form className="sheet" onSubmit={async (e) => {
            e.preventDefault();
            if (await post("/weekly_goal", { unit: a.id, goal: editing.goal, measured_by: editing.measured_by })) {
              setSheet(null);
              await loadFile(a.id, true);
            }
          }}>
            <label className="lbl" htmlFor="goaltext">{t("Weekly goal")}</label>
            <textarea id="goaltext" placeholder={t("What should be reached this week")} value={editing.goal}
              onChange={(e) => setSheet({ ...editing, goal: e.target.value })} />
            <label className="lbl" htmlFor="goalmeasure">{t("Measured by")}</label>
            <textarea id="goalmeasure" placeholder={t("Done when, for example: one idea in the Zentrale")} value={editing.measured_by}
              onChange={(e) => setSheet({ ...editing, measured_by: e.target.value })} />
            <div className="row">
              <span className="lbl" style={{ flex: 1 }}>{t("{name} starts on it right away; the CEO keeps it for this week.", { name: a.name })}</span>
              <button type="button" className="pillbtn" onClick={() => setSheet(null)}>{t("Cancel")}</button>
              <button type="submit" className="pillbtn pri">{t("Save")}</button>
            </div>
          </form>
        ) : <>
          {w.goal ? <>
            <div className="docbox"><LongText text={w.goal} title={t("Weekly goal of {name}", { name: a.name })} /></div>
            {w.measured_by && <div className="docbox"><span className="lbl">{t("Measured by") + ": "}</span>
              <LongText text={w.measured_by} title={t("Measured by")} /></div>}
          </> : <Empty>{t("No weekly goal yet")}</Empty>}
          <div className="docbtn">
            <button className="textbtn" onClick={() => setSheet({ kind: "goal", id: a.id, goal: w.goal ?? "", measured_by: w.measured_by ?? "" })}>
              {w.goal ? t("Change weekly goal") : t("Set weekly goal")}
            </button>
          </div>
        </>}
      </div>
    </div>
  );
}

/** The person's name, renamed in place: only the name changes, the work stays. */
function Name({ a }: { a: UnitFile }) {
  const { post, loadFile, refresh } = useUi();
  const [edit, setEdit] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  if (edit === null) {
    return (
      <div className="lit">
        <b style={{ fontSize: 20 }}>{a.name}</b>
        <span className="lbl">{a.title} · <button className="textbtn rename" onClick={() => { setFailed(false); setEdit(a.name); }}>{t("Rename")}</button></span>
      </div>
    );
  }
  const save = async () => {
    const ok = await post("/rename", { unit: a.id, name: edit.trim() });
    if (!ok) return setFailed(true);
    setEdit(null);
    await loadFile(a.id, true);
    await refresh();
  };
  return (
    <form className="renameform" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <label className="vh" htmlFor={"name-" + a.id}>{t("New name")}</label>
      <input id={"name-" + a.id} value={edit} maxLength={30} autoFocus onFocus={(e) => e.currentTarget.select()} onChange={(e) => setEdit(e.target.value)} />
      <span className="lbl">
        {failed ? t("This name is not possible: it is taken or has other characters than letters.") : t("Only the name changes; role, memory and work stay.")}
      </span>
      <div className="renamebtns">
        <button type="submit" className="textbtn">{t("Save")}</button>
        <button type="button" className="textbtn" onClick={() => setEdit(null)}>{t("Cancel")}</button>
      </div>
    </form>
  );
}

function PersonnelFile({ p }: { p: Person }) {
  const { situation: L, files, loadFile, post, go, open, sheet, setSheet, openFile } = useUi();
  if (p.id === "ceo") {
    const s = L.settings;
    return (
      <section className="card">
        <div className="who"><Avatar p={p} small /><div><b>CEO</b><p className="lbl">{t("Strategy, handbook, lessons and your profile")}</p></div></div>
        <LookAndVoice who="CEO" picture={s.ceo_picture} tone={s.ceo_tone} put={(data) => post("/setting", { unit: "ceo", ...data })} />
        <button className="textbtn" onClick={() => go("ceo")}>{t("To the CEO's files")}</button>
      </section>
    );
  }
  const a = files[p.id] as UnitFile | undefined;
  if (!a) return <section className="card"><p className="lbl">{t("Loading …")}</p></section>;
  const put = async (data: Record<string, unknown>) => {
    await post("/setting", { unit: a.id, ...data });
    await loadFile(a.id, true);
  };
  const s = a.settings;
  return (
    <section className="card dossier">
      <div className="head">
        <Avatar p={p} />
        <Name a={a} />
        <span className="lbl">{a.active ? t("on duty") : t("off")}</span>
        <Toggle on={a.active} label={t("{name} on duty", { name: a.name })} onClick={() => put({ what: "active", value: !a.active })} />
      </div>
      <LookAndVoice who={a.name} picture={s.picture} tone={s.tone} put={put} />
      <div className="list" style={inner}>
        <RuntimeRows e={s} apply={put} />
        <Row label={t("Reasoning effort")}><Segmented options={LEVELS} value={s.reasoning} put={(w) => put({ what: "reasoning", value: w })} /></Row>
        <Row label={t("Block at most")}><Stepper value={s.block_minutes} suffix="min" step={15} min={15} max={180} put={(w) => put({ what: "block_minutes", value: w })} /></Row>
        <Row label={t("Pauses from quota")}><Stepper value={s.quota_stop} suffix="%" step={10} min={10} max={100} put={(w) => put({ what: "quota_stop", value: w })} /></Row>
        <Row label={t("Works")}>
          <select aria-label={t("Works")} value={s.wake} onChange={(ev) => put({ what: "wake", value: ev.target.value })}>
            {WAKE.map(([v, name]) => <option key={v} value={v}>{t(name)}</option>)}
          </select>
        </Row>
        <Row label={t("At most a day")}>
          <Stepper value={s.minutes_per_day} suffix="min" zero={t("no limit")} step={30} min={0} max={1440}
            put={(w) => put({ what: "minutes_per_day", value: w || null })} />
        </Row>
        <Row label={t("Fresh conversation from")}>
          <Stepper value={s.conversation_k} suffix="k" zero={t("like the company")} step={10} min={0} max={500}
            put={(w) => put({ what: "conversation_tokens", value: w || null })} />
        </Row>
      </div>
      <WeeklyGoal a={a} />
      <ThreadView id={a.id} />
      <Runs id={a.id} />
      {p.build && (
        <div className="list" style={inner}>
          <Row label={buildLine(p.build)}>{p.build.file && <button className="dlink" onClick={() => openFile(p.build!.file!)}>{t("Build plan")}</button>}</Row>
        </div>
      )}
      <div className="sect">
        <div className="sh"><h2 className="h2" style={{ fontSize: 17 }}>{t("Delivered recently")}</h2></div>
        <div className="list" style={inner}>
          {a.results.length ? a.results.map((e, i) => <div className="kv" key={i}><span><LongText text={e.what} title={a.name + " · " + e.t} lines={3} /></span>
            <span style={{ whiteSpace: "nowrap" }}>{e.t}</span></div>)
            : <Empty>{t("Nothing evidenced delivered yet")}</Empty>}
        </div>
      </div>
      <div className="sect">
        <div className="sh"><h2 className="h2" style={{ fontSize: 17 }}>{t("Accesses")}</h2><span className="lbl">{t("{n} on", { n: a.accesses.filter((z) => z.to).length })}</span></div>
        <div className="list" style={inner}>
          {a.accesses.map((z) => (
            <Row key={z.name} label={<>{z.name}{z.fixed && <span className="lbl">{" · " + t("fixed")}</span>}</>}>
              <Toggle on={z.to} label={t("Access {name}", { name: z.name })} disabled={z.fixed} onClick={() => put({ what: "access", connection: z.name, value: !z.to })} />
            </Row>
          ))}
        </div>
      </div>
      {a.role && (
        <div className="list" style={inner}>
          <ExpandRow id={"role-" + a.id}><span className="lit"><b>{t("Role")}</b><span>{t("What {name} does and how", { name: a.name })}</span></span></ExpandRow>
          {open["role-" + a.id] && (isOpen(sheet, "role", a.id) ? (
            <TextSheet save={async (sh) => {
              const ok = await post("/text", { what: "role", unit: a.id, text: sh.text });
              if (ok) await loadFile(a.id, true);
              return ok;
            }} />
          ) : <>
            <div className="docbox"><LongText text={a.role} title={t("Role of {name}", { name: a.name })} lines={8} /></div>
            {a.role_raw && (
              <div className="docbtn">
                <button className="textbtn" onClick={() => setSheet({ kind: "role", id: a.id, text: a.role_raw ?? "", label: t("Role of {name}", { name: a.name }), lang: true })}>
                  {t("Change role")}
                </button>
              </div>
            )}
          </>)}
        </div>
      )}
      <RemoveRole a={a} />
    </section>
  );
}

const WAKE: [string, string][] = [["regular", "Own rhythm"], ["order", "On orders"], ["on_call", "On call"]];
const ANIMALS: Record<string, string> = { penguin: "Penguin", fox: "Fox", otter: "Otter", beaver: "Beaver", owl: "Owl", cat: "Cat",
  "red-panda": "Red panda", meerkat: "Meerkat", hedgehog: "Hedgehog", rabbit: "Rabbit", bear: "Bear", raccoon: "Raccoon", crow: "Crow",
  capybara: "Capybara", turtle: "Turtle" };
const TONE_NAMES: [string, string][] = [["", "Natural"], ["warm", "Warm"], ["clear", "Clear"], ["bold", "Bold"], ["playful", "Playful"]];

/** How a person looks and writes: a picture from the team gallery and a tone, or the founder's own words for it. */
function LookAndVoice({ who, picture, tone, put }: { who: string; picture: string | null; tone: string; put: (data: Record<string, unknown>) => Promise<unknown> }) {
  const { situation: L } = useUi();
  const e = L.settings;
  const [choosing, setChoosing] = useState(false);
  const preset = tone in e.tones || tone === "";
  const [own, setOwn] = useState(preset ? "" : tone);
  return (
    <div className="look">
      <div className="look-row">
        <span className="lbl">{t("Picture")}</span>
        <button className="textbtn" onClick={() => setChoosing(!choosing)}>{choosing ? t("Done") : t("Choose another")}</button>
      </div>
      {choosing && (
        <div className="gallery" role="radiogroup" aria-label={t("Picture of {name}", { name: who })}>
          {e.pictures.map((p) => (
            <button key={p} role="radio" aria-checked={p === picture} className={p === picture ? "on" : ""} onClick={() => void put({ what: "picture", value: p })}>
              <img src={`/assets/team/${p}.jpg`} alt={t(ANIMALS[p] ?? p)} title={t(ANIMALS[p] ?? p)} loading="lazy" />
            </button>
          ))}
        </div>
      )}
      <div className="look-row"><span className="lbl">{t("How {name} writes", { name: who })}</span></div>
      <Segmented options={TONE_NAMES} value={preset ? tone : ""} put={(w) => { setOwn(""); void put({ what: "tone", value: w }); }} />
      <p className="lbl" style={{ whiteSpace: "normal" }}>{preset ? (tone ? t(e.tones[tone]) : t("Writes the way it would anyway.")) : t("In your own words.")}</p>
      <form className="look-own" onSubmit={(ev) => { ev.preventDefault(); void put({ what: "tone", value: own }); }}>
        <input value={own} maxLength={300} placeholder={t("Or in your own words, for example: like a friendly shop owner, short and warm")}
          onChange={(ev) => setOwn(ev.target.value)} aria-label={t("Tone in your own words")} />
        {own.trim() && own !== tone && <button type="submit" className="pillbtn">{t("Save")}</button>}
      </form>
    </div>
  );
}

/** Removes a role from the team after a second tap; its memory and history stay. */
function RemoveRole({ a }: { a: UnitFile }) {
  const { post, choose } = useUi();
  const [sure, setSure] = useState(false);
  return (
    <div className="docbtn">
      {sure ? <>
        <span className="lbl">{t("{name} stops working and leaves the team; files and history stay.", { name: a.name })}</span>
        <button className="pillbtn" onClick={() => setSure(false)}>{t("Cancel")}</button>
        <button className="pillbtn danger" onClick={async () => {
          if (await post("/role", { remove: a.id })) choose(null);
        }}>{t("Remove")}</button>
      </> : <button className="textbtn" onClick={() => setSure(true)}>{t("Remove role")}</button>}
    </div>
  );
}

/** The founder adds a role: name, title, what it does and what it may hand to the shell. */
function NewRoleSheet() {
  const { sheet, setSheet, post } = useUi();
  if (!sheet || sheet.kind !== "newrole") return null;
  const sh = sheet;
  const flip = (f: string) => setSheet({ ...sh, fields: sh.fields.includes(f) ? sh.fields.filter((x) => x !== f) : [...sh.fields, f] });
  return (
    <form className="sheet card" onSubmit={async (e) => {
      e.preventDefault();
      if (await post("/role", { title: sh.title, person: sh.person, text: sh.text, fields: sh.fields })) setSheet(null);
    }}>
      <label className="vh" htmlFor="roletitle">{t("Title")}</label>
      <input type="text" id="roletitle" placeholder={t("Title, for example Customer care")} maxLength={60} value={sh.title}
        onChange={(e) => setSheet({ ...sh, title: e.target.value })} />
      <label className="vh" htmlFor="roleperson">{t("Name")}</label>
      <input type="text" id="roleperson" placeholder={t("First name of the person")} maxLength={40} value={sh.person}
        onChange={(e) => setSheet({ ...sh, person: e.target.value })} />
      <label className="vh" htmlFor="roletext">{t("Role")}</label>
      <textarea id="roletext" placeholder={t("What this person is responsible for, what good work looks like, what not to do")} value={sh.text}
        onChange={(e) => setSheet({ ...sh, text: e.target.value })} />
      {ROLE_FIELDS.map(([f, name]) => (
        <Row key={f} label={t(name)}><Toggle on={sh.fields.includes(f)} label={t(name)} onClick={() => flip(f)} /></Row>
      ))}
      <div className="row">
        <span className="lbl" style={{ flex: 1 }}>{t("Works in an own rhythm with a weekly goal from the CEO.")}</span>
        <button type="button" className="pillbtn" onClick={() => setSheet(null)}>{t("Cancel")}</button>
        <button type="submit" className="pillbtn pri">{t("Add")}</button>
      </div>
    </form>
  );
}

const ROLE_FIELDS: [string, string][] = [["mails", "May send mails"], ["posts", "May draft posts"], ["website", "May publish the website"]];

const AREAS: [string, string][] = [["board", "Board"], ["channel", "Channel"], ["knowledge", "Knowledge"], ["published", "Published"]];

function remembered(): string {
  try {
    return localStorage.getItem("team-area") ?? "board";
  } catch {
    return "board";
  }
}

export function Team() {
  const { situation: L, sel, choose, sheet, setSheet } = useUi();
  const person = L.team.find((p) => p.id === sel);
  const [area, setArea] = useState(remembered);
  const show = (a: string) => {
    setArea(a);
    try {
      localStorage.setItem("team-area", a);
    } catch {
      // the area is only a convenience
    }
  };
  // the area stays when the founder picks another person; only "everyone" leaves a person's file
  const pick = (id: string | null) => {
    choose(id);
    if (!id && area === "file") show("board");
  };
  const current = area === "file" && !person ? "board" : area;
  const areas: [string, string][] = person ? [["file", person.id === "ceo" ? "CEO" : person.name], ...AREAS] : AREAS;
  return (
    <>
      <div>
        <h1 className="h1">{t("Team")}</h1>
        <p className="date">{working(L.team.filter((p) => p.working).length) + " · " + t("{n} in the team", { n: L.team.filter((p) => p.active).length })}</p>
      </div>
      <Picture key={L.paused ? "night" : "day"} src={"/images/office-" + (L.paused ? "night" : "day") + ".jpg"} alt={t("The office")}
        wrap={(img) => <figure className="scene">{img}</figure>} />
      <div className="prow" role="group" aria-label={t("Show one person")}>
        <button className={"pchip" + (person ? "" : " on")} aria-pressed={!person} onClick={() => pick(null)}>
          <span className="allbtn">{t("All")}</span>{t("Everyone")}
        </button>
        {L.team.map((p) => (
          <button key={p.id} className={"pchip" + (sel === p.id ? " on" : "") + (p.active ? "" : " off")} aria-pressed={sel === p.id}
            onClick={() => pick(sel === p.id ? null : p.id)}>
            <Avatar p={p} />
            {p.name}
          </button>
        ))}
      </div>
      <nav className="areas" aria-label={t("Team areas")}>
        {areas.map(([k, label]) => (
          <button key={k} className={current === k ? "on" : ""} aria-pressed={current === k} onClick={() => show(k)}>
            {t(label)}
            {k === "channel" && <span className="n">{L.channel.length}</span>}
            {k === "knowledge" && <span className="n">{L.knowledge.filter((x) => !/^readme\.md$/i.test(x.name)).length}</span>}
            {k === "published" && <span className="n">{L.posts.length}</span>}
          </button>
        ))}
      </nav>
      {!person && (sheet?.kind === "newrole" ? <NewRoleSheet /> : (
        <button className="li" style={{ color: "var(--blue)" }}
          onClick={() => setSheet({ kind: "newrole", id: "new", title: "", person: "", text: "", fields: [] })}>{t("Add a role")}</button>
      ))}
      {current === "file" && person && <PersonnelFile p={person} />}
      {current === "board" && <Board sel={person} />}
      {current === "channel" && <Chat sel={person} />}
      {current === "knowledge" && <><KnowledgeArea sel={person} /><Skills /></>}
      {current === "published" && <PublishedArea />}
    </>
  );
}
