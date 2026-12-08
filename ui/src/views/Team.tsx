import { t } from "../i18n.js";
import { Avatar, Empty, ExpandRow, Icon, ICONS, LongText, Runs, isOpen, LEVELS, Row, RuntimeRows, Section, Segmented, Stepper, TextSheet, Toggle } from "../parts.js";
import { useEffect, useState, type KeyboardEvent } from "react";
import { threadOf } from "../api.js";
import { useUi } from "../state.js";
import { Board, Chat, KnowledgeArea, PublishedArea } from "./TeamAreas.js";
import { PersonToolsTab, TeamTools } from "./Tools.js";
import { working } from "./Decisions.js";
import { buildLine } from "../text.js";
import type { Person, Task, Thread, UnitFile } from "../types.js";

// Team answers: who does what. A card per person, their tools, the board, the company channel, knowledge and what was
// published; a person's own page with their work, their tools, their look and voice and how they work.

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
            <textarea id="goalmeasure" placeholder={t("Done when, for example: one idea in HQ")} value={editing.measured_by}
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
        <span className="lbl">{t(a.title)} · <button className="textbtn rename" onClick={() => { setFailed(false); setEdit(a.name); }}>{t("Rename")}</button></span>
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
  // the same rules as the server, so the founder sees what is missing before tapping Add, not after
  const missing = [
    sh.title.trim().length < 2 && t("a title"),
    !/^[\p{L}][\p{L} .'-]{0,39}$/u.test(sh.person.trim()) && t("a first name"),
    sh.text.trim().length < 20 && t("a description of at least 20 characters"),
  ].filter(Boolean) as string[];
  // Return in a field goes on to the next one instead of sending the form half filled
  const onward = (next: string) => (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    document.getElementById(next)?.focus();
  };
  return (
    <form className="sheet card" onSubmit={async (e) => {
      e.preventDefault();
      if (missing.length) return;
      if (await post("/role", { title: sh.title, person: sh.person, text: sh.text, fields: sh.fields })) setSheet(null);
    }}>
      <label className="vh" htmlFor="roletitle">{t("Title")}</label>
      <input type="text" id="roletitle" placeholder={t("Title, for example Customer care")} maxLength={60} value={sh.title} enterKeyHint="next"
        onKeyDown={onward("roleperson")} onChange={(e) => setSheet({ ...sh, title: e.target.value })} />
      <label className="vh" htmlFor="roleperson">{t("Name")}</label>
      <input type="text" id="roleperson" placeholder={t("First name of the person")} maxLength={40} value={sh.person} enterKeyHint="next"
        onKeyDown={onward("roletext")} onChange={(e) => setSheet({ ...sh, person: e.target.value })} />
      <label className="vh" htmlFor="roletext">{t("Role")}</label>
      <textarea id="roletext" placeholder={t("What this person is responsible for, what good work looks like, what not to do")} value={sh.text}
        onChange={(e) => setSheet({ ...sh, text: e.target.value })} />
      {ROLE_FIELDS.map(([f, name]) => (
        <Row key={f} label={t(name)}><Toggle on={sh.fields.includes(f)} label={t(name)} onClick={() => flip(f)} /></Row>
      ))}
      <p className="lbl" style={{ whiteSpace: "normal", margin: 0 }}>{t("Works in an own rhythm with a weekly goal from the CEO.")}</p>
      {missing.length > 0 && <p className="lbl" style={{ whiteSpace: "normal", margin: 0 }}>{t("Still missing: {what}", { what: missing.join(", ") })}</p>}
      <div className="row">
        <span className="sp" />
        <button type="button" className="pillbtn" onClick={() => setSheet(null)}>{t("Cancel")}</button>
        <button type="submit" className="pillbtn pri" disabled={missing.length > 0}>{t("Add")}</button>
      </div>
    </form>
  );
}

const ROLE_FIELDS: [string, string][] = [["mails", "May send mails"], ["posts", "May draft posts"], ["website", "May publish the website"]];

const AREAS: [string, string][] = [["people", "People"], ["tools", "Tools"], ["board", "Board"], ["channel", "Channel"], ["knowledge", "Knowledge"], ["published", "Published"]];

function remembered(): string {
  try {
    const a = localStorage.getItem("team-area") ?? "people";
    return AREAS.some(([k]) => k === a) ? a : "people";
  } catch {
    return "people";
  }
}

/** A person at a glance: picture, role, what they do now, what they did today and what comes next. */
function PersonCard({ p, task }: { p: Person; task: Task | undefined }) {
  const { situation: L, openPerson, go } = useUi();
  const live = p.working && !L.paused;
  const today = task?.delivered?.[0]?.what;
  const next = task?.next.points[0];
  return (
    <button className={"card pcard2" + (live ? " live" : "") + (p.active ? "" : " off")} onClick={() => (p.id === "ceo" ? go("ceo") : openPerson(p.id))}>
      <div className="pctop">
        <Avatar p={p} />
        <div className="pcname">
          <b>{p.name}</b>
          <span className="lbl">{t(p.title)}</span>
          <span className={"pcstate" + (live ? " go" : "")}><i />{!p.active ? t("off") : task ? t(task.now.text) : ""}</span>
        </div>
      </div>
      {p.active && (today || next || task?.order) && (
        <dl className="pcdl">
          {(today || task?.order) && <><dt>{today ? t("Today") : t("Order")}</dt><dd>{today ?? task?.order?.text}</dd></>}
          {next && <><dt>{t("Next")}</dt><dd>{t(next)}</dd></>}
        </dl>
      )}
    </button>
  );
}

function People() {
  const { situation: L, sheet, setSheet } = useUi();
  const tasks = new Map(L.tasks.map((x) => [x.id, x]));
  return (
    <div className="pgrid2">
      {L.team.map((p) => <PersonCard key={p.id} p={p} task={tasks.get(p.id)} />)}
      {sheet?.kind === "newrole" ? <NewRoleSheet /> : (
        <button className="addcard" onClick={() => setSheet({ kind: "newrole", id: "new", title: "", person: "", text: "", fields: [] })}>
          <span className="addic"><Icon d={ICONS.plus} /></span>
          <b>{t("Add a person")}</b>
          <span className="lbl">{t("A role, a picture and how they write")}</span>
        </button>
      )}
    </div>
  );
}

/** A person's own page: their work, their tools, their look and voice, and how they work. */
function PersonPage({ p }: { p: Person }) {
  const { situation: L, files, loadFile, post, go, openFile, open, sheet, setSheet } = useUi();
  const [tab, setTab] = useState("overview");
  const task = L.tasks.find((x) => x.id === p.id);
  const live = p.working && !L.paused;
  if (p.id === "ceo") {
    const s = L.settings;
    return (
      <>
        <nav className="crumbs" aria-label={t("Breadcrumb")}><button onClick={() => go("team")}>{t("Team")}</button><span aria-hidden="true">/</span><b>CEO</b></nav>
        <section className="card hero">
          <Avatar p={p} />
          <div className="herotext"><h1>CEO</h1><span className="lbl">{t("Strategy, handbook, lessons and your profile")}</span></div>
          <button className="pillbtn" onClick={() => go("ceo")}>{t("To the conversation")}</button>
        </section>
        <section className="card"><LookAndVoice who="CEO" picture={s.ceo_picture} tone={s.ceo_tone} put={(data) => post("/setting", { unit: "ceo", ...data })} /></section>
        <PersonToolsTab who="ceo" />
      </>
    );
  }
  const a = files[p.id] as UnitFile | undefined;
  const put = async (data: Record<string, unknown>) => {
    await post("/setting", { unit: p.id, ...data });
    await loadFile(p.id, true);
  };
  return (
    <>
      <nav className="crumbs" aria-label={t("Breadcrumb")}><button onClick={() => go("team")}>{t("Team")}</button><span aria-hidden="true">/</span><b>{p.name}</b></nav>
      <section className={"card hero" + (live ? " live" : "")}>
        <Avatar p={p} />
        <div className="herotext">
          {a ? <Name a={a} /> : <h1>{p.name}</h1>}
          <span className={"pcstate" + (live ? " go" : "")}><i />{task ? t(task.now.text) : ""}</span>
        </div>
        {a && (
          <div className="heroside">
            <span className="lbl">{a.active ? t("on duty") : t("off")}</span>
            <Toggle on={a.active} label={t("{name} on duty", { name: a.name })} onClick={() => void put({ what: "active", value: !a.active })} />
          </div>
        )}
      </section>
      <nav className="tabs2" aria-label={t("{name}'s page", { name: p.name })}>
        {([["overview", "Overview"], ["tools", "Tools"], ["look", "Look and voice"], ["how", "How {name} works"]] as [string, string][]).map(([k, label]) => (
          <button key={k} className={tab === k ? "on" : ""} aria-pressed={tab === k} onClick={() => setTab(k)}>{t(label, { name: p.name })}</button>
        ))}
      </nav>
      {!a ? <p className="lbl">{t("Loading …")}</p> : tab === "overview" ? (
        <div className="split">
          <div className="main2">
            <ThreadView id={a.id} />
            <div className="sect">
              <div className="sh"><h2 className="h2">{t("Delivered recently")}</h2></div>
              <div className="list">
                {a.results.length ? a.results.map((e, i) => <div className="kv" key={i}><span><LongText text={e.what} title={a.name + " · " + e.t} lines={3} /></span>
                  <span style={{ whiteSpace: "nowrap" }}>{e.t}</span></div>)
                  : <Empty>{t("Nothing evidenced delivered yet")}</Empty>}
              </div>
            </div>
          </div>
          <div className="aside2">
            <WeeklyGoal a={a} />
            {p.build && (
              <div className="list">
                <Row label={buildLine(p.build)}>{p.build.file && <button className="dlink" onClick={() => openFile(p.build!.file!)}>{t("Build plan")}</button>}</Row>
              </div>
            )}
            <Runs id={a.id} />
          </div>
        </div>
      ) : tab === "tools" ? (
        <PersonToolsTab who={p.id} />
      ) : tab === "look" ? (
        <section className="card"><LookAndVoice who={a.name} picture={a.settings.picture} tone={a.settings.tone} put={put} /></section>
      ) : (
        <>
          <Section title="AI and working time">
            <div className="list">
              <RuntimeRows e={a.settings} apply={put} />
              <Row label={t("Reasoning effort")}><Segmented options={LEVELS} value={a.settings.reasoning} put={(w) => put({ what: "reasoning", value: w })} /></Row>
              <Row label={t("Block at most")}><Stepper value={a.settings.block_minutes} suffix="min" step={15} min={15} max={180} put={(w) => put({ what: "block_minutes", value: w })} /></Row>
              <Row label={t("Pauses from quota")}><Stepper value={a.settings.quota_stop} suffix="%" step={10} min={10} max={100} put={(w) => put({ what: "quota_stop", value: w })} /></Row>
              <Row label={t("Works")}>
                <select aria-label={t("Works")} value={a.settings.wake} onChange={(ev) => put({ what: "wake", value: ev.target.value })}>
                  {WAKE.map(([v, name]) => <option key={v} value={v}>{t(name)}</option>)}
                </select>
              </Row>
              <Row label={t("At most a day")}>
                <Stepper value={a.settings.minutes_per_day} suffix="min" zero={t("no limit")} step={30} min={0} max={1440}
                  put={(w) => put({ what: "minutes_per_day", value: w || null })} />
              </Row>
              <Row label={t("Fresh conversation from")}>
                <Stepper value={a.settings.conversation_k} suffix="k" base={L.settings.conversation_k}
                  zero={t("like the company") + (L.settings.conversation_k ? ` (${L.settings.conversation_k} k)` : "")} step={10} min={0} max={500}
                  put={(w) => put({ what: "conversation_tokens", value: w || null })} />
              </Row>
            </div>
          </Section>
          <Section title="Accesses" label={t("{n} on", { n: a.accesses.filter((z) => z.to).length })}>
            <div className="list">
              {a.accesses.map((z) => (
                <Row key={z.name} label={<>{t(z.name)}{z.fixed && <span className="lbl">{" · " + t("fixed")}</span>}</>}>
                  <Toggle on={z.to} label={t("Access {name}", { name: t(z.name) })} disabled={z.fixed} onClick={() => put({ what: "access", connection: z.name, value: !z.to })} />
                </Row>
              ))}
            </div>
          </Section>
          {a.role && (
            <div className="list">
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
        </>
      )}
    </>
  );
}

export function Team() {
  const { situation: L, sel } = useUi();
  const person = L.team.find((p) => p.id === sel);
  const [area, setArea] = useState(remembered);
  if (person) return <PersonPage p={person} />;
  const show = (a: string) => {
    setArea(a);
    try {
      localStorage.setItem("team-area", a);
    } catch {
      // the area is only a convenience
    }
  };
  const active = L.team.filter((p) => p.active).length;
  return (
    <>
      <header className="pagehead">
        <div>
          <p className="eyebrow">{t("{n} in the team", { n: active }) + " · " + working(L.team.filter((p) => p.working).length)}</p>
          <h1 className="h1">{t("Team")}</h1>
        </div>
        <nav className="seg2" aria-label={t("Team areas")}>
          {AREAS.map(([k, label]) => (
            <button key={k} className={area === k ? "on" : ""} aria-pressed={area === k} onClick={() => show(k)}>
              {t(label)}
              {k === "channel" && L.channel.length > 0 && <span className="n">{L.channel.length}</span>}
              {k === "published" && L.posts.length > 0 && <span className="n">{L.posts.length}</span>}
            </button>
          ))}
        </nav>
      </header>
      {area === "people" && <People />}
      {area === "board" && <Board sel={undefined} />}
      {area === "channel" && <Chat sel={undefined} />}
      {area === "tools" && <TeamTools />}
      {area === "knowledge" && <KnowledgeArea sel={undefined} />}
      {area === "published" && <PublishedArea />}
    </>
  );
}
