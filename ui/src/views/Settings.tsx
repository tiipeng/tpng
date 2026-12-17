import { createContext, useContext, useEffect, useState } from "react";
import { toast } from "../toast.js";
import { addPasskey, keysOf, passkeyOptions, passkeysOf, postizOf, send, type PasskeysView } from "../api.js";
import { inApp, pushOn, pushProbe } from "../push.js";
import { locale, t } from "../i18n.js";
import { Empty, ExpandRow, Icon, ICONS, isOpen, LEVELS, LongText, Row, RuntimeRows, Section, Segmented, Stepper, TextSheet, Toggle } from "../parts.js";
import { standstill, useUi, type Sheet } from "../state.js";
import type { PostizView } from "../types.js";

/** How busy the company is: the longest pause of agents with a wake-up call after their block. */
const ACTIVITY: [string, string][] = [["calm", "Calm"], ["active", "Active"], ["full", "Full"]];
const ACTIVITY_HINT: Record<string, string> = {
  calm: "Agents decide themselves when they work again, often only the next day.",
  active: "Units with a wake-up call work again at the latest 2 hours after their block.",
  full: "Units with a wake-up call work again at the latest 30 minutes after their block.",
};

// Settings answers: what may the team do, and how does it work. A short list, as on an iPhone: the founder and the
// pause, the connections, then freedom, the AI, the rhythm, keys and accounts, the limits, the company's deadlines and
// routines, language and phone, and the shell's own state, each its own page ("#settings/<id>"). On a wide screen the
// list stays beside the page.

/** Ready-made settings for freedom and activity (server: PRESETS in agents/company/freedom.ts). */
const PRESETS: [string, string][] = [["careful", "Careful"], ["balanced", "Balanced"], ["free", "Free"]];
const PRESET_HINT: Record<string, string> = {
  careful: "Asks you before anything goes out, never spends money, works calmly",
  balanced: "Mails and posts itself, asks before first contacts, going live and spending",
  free: "Does everything itself within the limits, works at full pace",
};
const CONVERSATION_HINT = "Tokens per step on average. Lower costs less, higher remembers more.";

const WEEKDAYS: [string, string][] = [["1", "Monday"], ["2", "Tuesday"], ["3", "Wednesday"], ["4", "Thursday"], ["5", "Friday"], ["6", "Saturday"],
  ["0", "Sunday"]];

/** A routine's time as the founder reads it: "weekly fri 16:00" → "every Friday, 16:00". */
function routineTime(when: string): string {
  const [, kind, day, time] = /^\s*(\w+)\s+(?:(\w+)\s+)?(\d{1,2}:\d{2})\s*$/.exec(when) ?? [];
  const weekday = WEEKDAYS.find(([, name]) => day && name.slice(0, 3).toLowerCase() === day.slice(0, 3).toLowerCase());
  if (kind?.toLowerCase() === "daily") return t("daily, {time}", { time });
  if (kind?.toLowerCase() === "weekly" && weekday) return t("every {day}, {time}", { day: t(weekday[1]), time });
  if (kind?.toLowerCase() === "monthly" && day) return t("monthly on day {day}, {time}", { day, time });
  return when;
}

/** The kinds of outward action the founder sets the company's freedom for (server: agents/company/freedom.ts). */
const FREEDOM: [string, string][] = [["mail", "Sending mails"], ["contact", "Writing to new people (first contact)"], ["post", "Posting on the company accounts"],
  ["publish", "Putting the website live"], ["spend", "Spending money"]];

function PushRow() {
  const { push, setPush } = useUi();
  if (inApp()) return <span className="lbl">{t("through Telegram")}</span>;
  if (push === "on") {
    return <span className="row" style={{ display: "flex", gap: 8 }}><span className="lbl">{t("on")}</span><button className="pillbtn" onClick={() => void pushProbe()}>{t("Test")}</button></span>;
  }
  if (push === "off") return <button className="pillbtn pri" onClick={async () => { if (await pushOn()) setPush("on"); }}>{t("Switch on")}</button>;
  return <span className="lbl">{push === "unsupported" ? t("add to home screen first") : push === "insecure" ? t("only when HQ runs on https") : "…"}</span>;
}

/** Passkeys for HQ's internet address: add one on this device, see and remove the others. */
function Passkeys() {
  const [v, setV] = useState<PasskeysView | null>(null);
  const [options, setOptions] = useState<{ o: Record<string, unknown>; at: number } | null>(null);
  const here = Boolean(v?.origin && location.origin === v.origin && window.PublicKeyCredential);
  const load = async () => setV(await passkeysOf());
  const prepare = async () => {
    const o = await passkeyOptions();
    setOptions(o ? { o, at: Date.now() } : null);
  };
  useEffect(() => { void load(); }, []);
  useEffect(() => { if (here) void prepare(); }, [here]);
  if (!v?.origin) return null;
  const day = (iso: string) => new Date(iso).toLocaleDateString(locale(), { day: "numeric", month: "short" });
  return (
    <>
      <Row label={<span>{t("Passkeys")}<span className="lbl" style={{ display: "block" }}>{t("Sign in with Face ID or Touch ID instead of the link")}</span></span>}>
        {here ? <button className="pillbtn pri" disabled={!options} onClick={async () => {
          if (!options) return;
          if (Date.now() - options.at > 4 * 60_000) { await prepare(); toast(t("Tap once more.")); return; }
          setOptions(null);
          if (await addPasskey(options.o)) toast(t("Passkey added. From now on Face ID or Touch ID signs you in."));
          await load();
          await prepare();
        }}>{t("Add on this device")}</button>
          : <a className="pillbtn" style={{ textDecoration: "none", color: "inherit" }} href={v.origin}>{t("Open HQ on its address")}</a>}
      </Row>
      {v.keys.map((k) => (
        <Row key={k.id} label={<span>{t(k.name)}<span className="lbl" style={{ display: "block" }}>
          {t("added {date}", { date: day(k.created) }) + (k.used ? " · " + t("last used {date}", { date: day(k.used) }) : "")}</span></span>}>
          <button className="pillbtn" onClick={async () => { if (await send("/passkey/remove", { id: k.id })) await load(); }}>{t("Remove")}</button>
        </Row>
      ))}
    </>
  );
}

interface KeyLine { project: string; key: string; service: string; stored: boolean }

/**
 * Keys for the shell and the projects: the founder pastes a key once; it goes into tpng's vault and is never
 * shown again. With a project it is also assigned there, and the project servers restart to read it.
 */
/** Social media through Postiz: which connected channel is the company's account per platform, and what Postiz measured. */
function SocialMedia() {
  const { post } = useUi();
  const [v, setV] = useState<PostizView | null>(null);
  const load = (fresh = false) => void postizOf<PostizView>(fresh).then(setV);
  useEffect(() => load(), []);
  const platform = (p: string) => p.charAt(0).toUpperCase() + p.slice(1);
  return (
    <Section title="Social media" label={v?.host ? (v.cloud ? t("through Postiz Cloud") : t("through Postiz on {host}", { host: v.host })) : t("through Postiz")}>
      <div className="list">
        {!v ? <Empty>{t("Loading …")}</Empty> : !v.key ? (
          <Row label={t("Postiz is not connected")}><span className="lbl" style={{ whiteSpace: "normal" }}>{t("Only TikTok needs it; you sign in to the others under Connections. In the terminal: tpng setup postiz")}</span></Row>
        ) : <>
          {v.error && <Row label={t("Postiz does not answer")}><span className="lbl warnt" style={{ whiteSpace: "normal" }}>{v.error}</span></Row>}
          {(v.channels ?? []).map((c) => (
            <Row key={c.id} label={<>{platform(c.platform) + " · " + c.name}
              {(c.disabled || !c.supported) && <span className="lbl" style={{ display: "block", whiteSpace: "normal" }}>
                {c.disabled ? t("disabled in Postiz, reconnect it there") : t("Not posted there yet")}</span>}</>}>
              {c.supported && <Toggle on={c.company} label={t("{name} is the company's account", { name: c.name })}
                onClick={async () => {
                  if (await post("/setting", { what: "postiz_channel", id: c.id, value: !c.company })) load();
                }} />}
            </Row>
          ))}
          {v.channels && !v.channels.length && <Empty>{t("No channel connected in Postiz yet")}</Empty>}
          {v.numbers.map((n) => <div className="kv" key={n}><span>{n}</span><span className="lbl">{t("seven days")}</span></div>)}
          <div className="row" style={{ display: "flex", gap: 8, flexWrap: "wrap", padding: "10px 0" }}>
            {v.app && <a className="pillbtn" style={{ textDecoration: "none", color: "inherit" }} href={v.app} target="_blank" rel="noopener noreferrer">
              {t("Connect channels in Postiz")}</a>}
            <button className="pillbtn" onClick={() => load(true)}>{t("Refresh")}</button>
            {v.per_hour !== null && <span className="lbl">{t("at most {n} calls an hour", { n: v.per_hour })}</span>}
          </div>
        </>}
      </div>
    </Section>
  );
}

function Keys() {
  const { post } = useUi();
  const [keys, setKeys] = useState<{ lines: KeyLine[]; projects: string[]; prefix?: string } | null>(null);
  const [form, setForm] = useState({ service: "avs-", value: "", project: "", key: "" });
  const [saved, setSaved] = useState("");
  const prefix = keys?.prefix ?? "avs-";
  const load = () => void keysOf<{ lines: KeyLine[]; projects: string[]; prefix?: string }>().then((k) => {
    setKeys(k);
    // the installation's own start of the keychain names, while the founder has not typed a name yet
    if (k?.prefix) setForm((f) => (f.service === "avs-" ? { ...f, service: k.prefix as string } : f));
  });
  useEffect(load, []);
  const save = async () => {
    const ok = await post("/key", form);
    if (!ok) return;
    setSaved(form.service);
    setForm({ service: prefix, value: "", project: form.project, key: "" });
    load();
  };
  return (
    <div id="keys"><Section title="Keys" label={t("into tpng's vault")}>
      <div className="list">
        {keys?.lines.length ? keys.lines.map((l) => (
          <div className="kv" key={l.project + l.key}>
            <span><b style={{ fontWeight: 600 }}>{l.key}</b>{" · " + l.project}<br /><span className="lbl">{l.service}</span></span>
            <span className={l.stored ? "lbl" : "lbl warnt"}>{l.stored ? t("stored") : t("missing")}</span>
          </div>
        )) : <Empty>{t("No key is assigned to a project yet")}</Empty>}
        <form className="sheet keyform" autoComplete="off" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <label>{t("Name in the vault")}
            <input value={form.service} spellCheck={false} autoCapitalize="off" onChange={(e) => setForm({ ...form, service: e.target.value.toLowerCase() })} />
          </label>
          <label>{t("Key")}
            <input type="password" value={form.value} autoComplete="new-password" spellCheck={false}
              onChange={(e) => setForm({ ...form, value: e.target.value })} />
          </label>
          <label>{t("For project (optional)")}
            <select value={form.project} onChange={(e) => setForm({ ...form, project: e.target.value })}>
              <option value="">{t("none, only into the vault")}</option>
              {(keys?.projects ?? []).map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </label>
          {form.project && (
            <label>{t("Assignment in the project")}
              <input value={form.key} spellCheck={false} autoCapitalize="off" placeholder="checkout-live-api"
                onChange={(e) => setForm({ ...form, key: e.target.value.toLowerCase() })} />
            </label>
          )}
          <div className="row">
            <button type="submit" className="pillbtn pri" disabled={!form.value.trim() || form.service.length < 6}>{t("Store")}</button>
            {saved && <span className="lbl">{t("{name} is stored.", { name: saved })}</span>}
          </div>
          <p className="lbl">{t("The key goes straight into tpng's vault, encrypted; neither HQ nor the agents ever show or send it. Names and assignments the task names under Already prepared.")}</p>
        </form>
      </div>
    </Section></div>
  );
}

const MODEL_PLANS: [string, string][] = [["best", "Best quality"], ["balanced", "Balanced"], ["lean", "Economical"]];
const MODEL_PLAN_HINT: Record<string, string> = {
  best: "Everyone works with the strongest model. Highest quality, highest cost.",
  balanced: "The CEO and the roles that build and check use the strongest model; routine work a lighter one. A fraction of the cost.",
  lean: "Lighter models everywhere, the most affordable for routine work. Lowest cost; check the results now and then.",
};

const SECTIONS: [string, string][] = [["freedom", "Freedom"], ["ai", "AI"], ["rhythm", "Rhythm"], ["keys", "Keys and accounts"], ["limits", "Limits"],
  ["company", "Deadlines and routines"], ["you", "Language and phone"], ["system", "System"]];

const FREEDOM_HINT: Record<string, string> = {
  mail: "Answers and follow-ups from the company's mailbox",
  contact: "First contacts, researched and written with care",
  post: "On the company's social media accounts",
  publish: "A new page, or a change people can see",
  spend: "Within the monthly budget you set",
};

/** Three cards to choose one of, each with what it means. */
function Choices({ options, hints, value, put, label }: { options: [string, string][]; hints: Record<string, string>; value: string; put: (v: string) => void; label: string }) {
  return (
    <div className="choices" role="radiogroup" aria-label={label}>
      {options.map(([k, name]) => (
        <button key={k} role="radio" aria-checked={value === k} className={"choice" + (value === k ? " on" : "")} onClick={() => put(k)}>
          <b>{t(name)}</b><span>{t(hints[k] ?? "")}</span>
        </button>
      ))}
    </div>
  );
}

/** A service's state in words: a time in it stays as it is, the rest in the founder's language. */
function timeText(text: string): string {
  const time = /\d\d\.\d\d\. \d\d:\d\d/.exec(text)?.[0];
  return time ? t(text.replace(time, "{time}"), { time }) : t(text);
}

/** The settings page that is open; every other part stays closed. */
const Shown = createContext("");

/** The page a "#settings/<id>" link opens, or null for the list. */
function sectionOf(hash: string): string | null {
  const id = /^#settings\/(\w+)$/.exec(hash)?.[1];
  return SECTIONS.find(([k]) => k === id)?.[0] ?? null;
}

function Part({ id, title, hint, children }: { id: string; title: string; hint?: string; children: React.ReactNode }) {
  if (useContext(Shown) !== id) return null;
  return (
    <section id={id} className="part">
      <div className="parthead"><h2>{t(title)}</h2>{hint && <span className="lbl">{t(hint)}</span>}</div>
      {children}
    </section>
  );
}

export function Settings() {
  const { situation: L, post, open, sheet, setSheet, showWelcome, go, askPause } = useUi();
  const k = L.quota;
  const b = L.budget;
  const e = L.settings;
  const put = (data: Record<string, unknown>) => post("/setting", data);
  const saveLimit = (sh: Sheet) => post("/limit", sh.kind === "limit" ? { nr: sh.nr, old: sh.old, what: sh.what, text: sh.text } : {});
  const [picked, setPicked] = useState(() => sectionOf(location.hash));
  useEffect(() => {
    const onHash = () => setPicked(sectionOf(location.hash));
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  // a wide screen shows the first page beside the list; a phone shows the list until a page is picked
  const shown = picked ?? SECTIONS[0][0];
  const pick = (id: string | null) => {
    location.hash = id ? "settings/" + id : "settings";
    window.scrollTo(0, 0);
  };
  return (
    <>
      <header className="pagehead">
        <div>
          <p className="eyebrow">{t("Only you change these · each change counts from the team's next block, and the CEO hears about it")}</p>
          <h1 className="h1">{t("Settings")}</h1>
        </div>
      </header>
      <div className={"settings" + (picked ? " picked" : "")}>
        <nav className="setlist" aria-label={t("Settings sections")}>
          <div className="card setme">
            <span className="meav" aria-hidden="true">{(L.founder || "?").charAt(0).toUpperCase()}</span>
            <span className="lit"><b>{L.founder || t("You")}</b>
              <span><i className={"dot" + (L.paused || standstill(L) ? " off" : "")} />{" "}
                {L.paused ? t("Company paused") : L.service_down ? t("Service issue") : L.signed_out ? t("No AI is signed in yet") : t("Company running")}</span></span>
            {L.paused ? <button className="pillbtn pri" onClick={() => void post("/resume")}>{t("Resume")}</button>
              : <button className="pillbtn" onClick={askPause}>{t("Pause")}</button>}
          </div>
          <div className="list">
            <button className="setrow" onClick={() => go("connections")}>
              <Icon d={ICONS.connections} /><span className="lit"><b>{t("Connections")}</b><span>{t("Accounts, apps and the team's tools")}</span></span>
              <Icon d={ICONS.chevron} className="ic chev" />
            </button>
          </div>
          <div className="list">
            {SECTIONS.map(([id, name]) => (
              <button key={id} className={"setrow" + (shown === id ? " on" : "")} aria-current={shown === id ? "page" : undefined} onClick={() => pick(id)}>
                <span className="lit"><b>{t(name)}</b></span><Icon d={ICONS.chevron} className="ic chev" />
              </button>
            ))}
          </div>
        </nav>
        <div className="parts">
          <button className="setback" onClick={() => pick(null)}><Icon d={ICONS.back} />{t("Settings")}</button>
          <Shown.Provider value={shown}>
          <Part id="freedom" title="Freedom" hint="What the team does on its own, and what it asks you first">
            <Choices options={PRESETS} hints={PRESET_HINT} value={e.preset ?? ""} put={(w) => put({ what: "preset", value: w })} label={t("Preset")} />
            {!e.preset && <p className="lbl">{t("Set one by one; a preset sets freedom and activity at once")}</p>}
            <div className="list">
              {FREEDOM.map(([key, name]) => (
                <div className="kv rule2" key={key}>
                  <span><b>{t(name)}</b><span className="lbl" style={{ display: "block" }}>{t(FREEDOM_HINT[key] ?? "")}</span></span>
                  <Segmented options={[["self", "On its own"], ["ask", "Ask me"], ["never", "Never"]]} value={e.freedom?.[key] ?? "self"}
                    put={(w) => put({ what: "freedom", action: key, value: w })} />
                </div>
              ))}
            </div>
          </Part>

          <Part id="ai" title="AI" hint={t(k.reset === "unknown" ? "{n} % of this week used" : "{n} % of this week used · starts again {date}", { n: Math.round(k.percent), date: k.reset })}>
            <Choices options={MODEL_PLANS} hints={MODEL_PLAN_HINT} value={e.model_plan} put={(w) => put({ what: "model_plan", value: w })} label={t("AI for the team")} />
            <div className="list">
              {b.month !== null && <Row label={t("Budget a month")}><Stepper value={b.month} suffix="€" step={10} min={0} max={5000} put={(w) => put({ what: "budget", value: w })} /></Row>}
              <Row label={<>{t("Limit for the AI in seven days")}<span className="lbl" style={{ display: "block", whiteSpace: "normal" }}>
                {t("{n} million tokens used. A work session takes about half a million; at the limit the team stops and tells you", { n: e.week_tokens.toLocaleString(locale()) })}</span></>}>
                <Stepper value={e.token_cap_week} suffix={t("million")} zero={t("none")} step={10} min={0} max={5000}
                  put={(w) => put({ what: "token_cap_week", value: w })} />
              </Row>
              {(e.runtimes ?? []).map((l) => (
                <Row key={l.id} label={t("Sign-in {name}", { name: l.title })}>
                  <span style={{ whiteSpace: "normal" }}>{l.ready ? t("ready") + " (" + t(l.hint) + ")" : t("missing, in the terminal: tpng setup")}</span>
                </Row>
              ))}
              <Row label={t("Fallback runtime when Codex cannot work")}>
                <Toggle on={L.fallback.on} label={t("Fallback runtime")} onClick={() => put({ what: "runtime_fallback", value: !L.fallback.on })} />
              </Row>
              {L.fallback.on && (
                <Row label={L.fallback.active ? t("Fallback is working now") : t("Can take over")}>
                  <span style={{ whiteSpace: "normal" }}>{L.fallback.ready.filter((r) => r !== "Codex").join(", ") || t("nothing signed in besides Codex")}</span>
                </Row>
              )}
            </div>
            <div className="list">
              <ExpandRow id="advanced"><span className="lit"><b>{t("Advanced")}</b><span>{t("Runtime, model, thinking depth, conversation size")}</span></span></ExpandRow>
              {open.advanced && <>
                <RuntimeRows e={e} apply={put} />
                <Row label={t("CEO reasoning effort")}><Segmented options={LEVELS} value={e.reasoning} put={(w) => put({ what: "reasoning", value: w })} /></Row>
                <Row label={t("CEO block at most")}>
                  <Stepper value={e.block_minutes} suffix="min" step={15} min={15} max={240} put={(w) => put({ what: "ceo_block_minutes", value: w })} />
                </Row>
                <Row label={<>{t("Fresh conversation from")}<span className="lbl" style={{ display: "block", whiteSpace: "normal" }}>{t(CONVERSATION_HINT)}</span></>}>
                  <Stepper value={e.conversation_k} suffix="k" zero={t("never")} step={10} min={0} max={500}
                    put={(w) => put({ what: "conversation_tokens", value: w })} />
                </Row>
              </>}
            </div>
          </Part>

          <Part id="rhythm" title="Rhythm" hint="When the team works and when you hear from it">
            <div className="list">
              <Row label={<>{t("How busy the team is")}<span className="lbl" style={{ display: "block", whiteSpace: "normal" }}>{t(ACTIVITY_HINT[e.activity] ?? "")}</span></>}>
                <Segmented options={ACTIVITY} value={e.activity} put={(w) => put({ what: "activity", value: w })} />
              </Row>
              <Row label={t("Night rest, only urgent things at night")}>
                <Toggle on={e.night_rest} label={t("Night rest")} onClick={() => put({ what: "night_rest", value: !e.night_rest })} />
              </Row>
              {e.night_rest && <Row label={t("Night rest from")}>
                <Stepper value={e.night_rest_from} suffix="h" step={1} min={0} max={23} put={(w) => put({ what: "night_rest_from", value: w })} />
              </Row>}
              {e.night_rest && <Row label={t("Night rest until")}>
                <Stepper value={e.night_rest_until} suffix="h" step={1} min={0} max={23} put={(w) => put({ what: "night_rest_until", value: w })} />
              </Row>}
              <Row label={t("Weekly report")}>
                <Toggle on={e.weekly_report} label={t("Weekly report")} onClick={() => put({ what: "weekly_report", value: !e.weekly_report })} />
              </Row>
              {e.weekly_report && <Row label={t("Weekly report on")}>
                <select aria-label={t("Weekly report on")} value={String(e.weekly_report_day)}
                  onChange={(ev) => put({ what: "weekly_report_day", value: Number(ev.target.value) })}>
                  {WEEKDAYS.map(([v, name]) => <option key={v} value={v}>{t(name)}</option>)}
                </select>
              </Row>}
              {e.weekly_report && <Row label={t("Weekly report from")}>
                <Stepper value={e.weekly_report_hour} suffix="h" step={1} min={0} max={23} put={(w) => put({ what: "weekly_report_hour", value: w })} />
              </Row>}
              <Row label={t("Board, report every morning")}><Toggle on={e.board_active} label={t("Board, report every morning")} onClick={() => put({ what: "board_active", value: !e.board_active })} /></Row>
              <Row label={t("First contacts a day")}>
                <Stepper value={e.first_contacts_per_day} suffix="" step={1} min={0} max={50} put={(w) => put({ what: "first_contacts_per_day", value: w })} />
              </Row>
            </div>
          </Part>

          <Part id="keys" title="Keys and accounts" hint="Keys go into a store no agent can read">
            <SocialMedia />
            <Keys />
          </Part>

          <Part id="limits" title="Limits" hint="From GOAL.md: what always applies">
            <div className="list">
              {L.limits.map((g, i) => (
                <div key={i}>
                  <ExpandRow id={"g" + i}><span className="lit"><b>{t(g.what)}</b><span className="two">{t(g.short)}</span></span></ExpandRow>
                  {open["g" + i] && (isOpen(sheet, "limit", i) ? <TextSheet save={saveLimit} /> : <>
                    <div className="docbox"><LongText text={t(g.text)} title={t(g.what)} lines={8} /></div>
                    <div className="docbtn">
                      <button className="textbtn" onClick={() => setSheet({ kind: "limit", id: i, nr: i, old: g.what, what: g.what, text: g.raw, label: t("What applies"),
                        remove: true, lang: true })}>{t("Change")}</button>
                    </div>
                  </>)}
                </div>
              ))}
              {isOpen(sheet, "limit", "new") ? <TextSheet save={saveLimit} /> : (
                <button className="li addrow" onClick={() => setSheet({ kind: "limit", id: "new", nr: null, what: "", text: "", label: t("What applies") })}>{t("Add limit")}</button>
              )}
            </div>
          </Part>

          <Part id="company" title="Deadlines and routines">
            {L.deadlines.length > 0 && (
              <Section title="Deadlines" label={t("move")}>
                <div className="list">
                  {L.deadlines.map((d) => (
                    <Row key={d.i + d.iso} label={t(d.what)}>
                      <input type="date" defaultValue={d.iso} min={L.now.slice(0, 10)} aria-label={t("Deadline") + " " + t(d.what)}
                        onChange={(ev) => { if (ev.target.value && ev.target.value !== d.iso) void post("/deadline", { nr: d.i, until: ev.target.value }); }} />
                    </Row>
                  ))}
                </div>
              </Section>
            )}
            <Section title="Routines" label={t("set by the CEO")}>
              <div className="list">
                {L.routines.length ? L.routines.map((r) => (
                  <div className="kv" key={r.id} style={{ alignItems: "center" }}>
                    <span><b style={{ fontWeight: 600 }}>{r.name}</b>{` · ${routineTime(r.when)}`}{r.last ? <span className="lbl">{" · " + t("last {date}", { date: r.last })}</span> : null}
                      <LongText text={r.text} title={r.name + " · " + routineTime(r.when)} lines={2} /></span>
                    <button className="pillbtn danger" onClick={() => put({ what: "routine_stop", id: r.id })}>{t("Stop")}</button>
                  </div>
                )) : <Empty>{t("No routines yet")}</Empty>}
              </div>
            </Section>
            <Section title="First contacts" label={t("allowed countries")}>
              <div className="list">
                {e.countries.map((l) => (
                  <Row key={l.code} label={t(l.name)}>
                    <Toggle on={l.to} label={t("First contacts to {country}", { country: t(l.name) })} onClick={() => put({ what: "country", country: l.code, value: !l.to })} />
                  </Row>
                ))}
              </div>
            </Section>
          </Part>

          <Part id="you" title="Language and phone">
            <div className="list">
              <Row label={t("Language of HQ")}>
                <Segmented options={e.zentrale_languages.map((l) => [l, l])} value={e.zentrale_language}
                  put={(w) => put({ what: "zentrale_language", value: w })} />
              </Row>
              <Row label={t("Notifications to the phone")}><PushRow /></Row>
              <Passkeys />
              {e.notice_mailbox && !L.telegram && <Row label={t("Otherwise by mail to {to}", { to: e.notice_mailbox })}>
                <span className="row" style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  {e.mail_notices && <button className="pillbtn" onClick={async () => { if (await send("/push/mail", {})) toast(t("Sent. Look into your mailbox.")); }}>{t("Test")}</button>}
                  <Toggle on={e.mail_notices} label={t("Notices by mail")} onClick={() => put({ what: "mail_notices", value: !e.mail_notices })} />
                </span>
              </Row>}
              {inApp() && <Row label={t("This phone")}><a className="pillbtn" style={{ textDecoration: "none", color: "inherit" }} href="tpng://disconnect">{t("Connect another company")}</a></Row>}
              {L.welcome && <Row label={t("Welcome and tour")}><button className="pillbtn" onClick={showWelcome}>{t("Show again")}</button></Row>}
            </div>
          </Part>

          <Part id="system" title="System" hint={L.shell.every((d) => d.ok) ? "All services run" : "Something is wrong"}>
            <div className="list">
              {L.shell.map((d) => (
                <Row key={d.name} label={<span style={{ display: "flex", alignItems: "center", gap: 10 }}><i className={"svc" + (d.ok ? "" : " bad")} />{t(d.name)}</span>}>
                  <span style={{ whiteSpace: "normal" }}>{timeText(d.text)}</span>
                </Row>
              ))}
              {L.update && <Row label={L.update.running ? t("tpng is being updated …") : L.update.failed ? t("The update did not work; the version before runs on")
                : L.update.available ? t("A new version of tpng is there") : t("tpng is up to date")}>
                {L.update.available && !L.update.running && <button className="pillbtn" onClick={async () => {
                  if (await post("/update", {})) toast(t("The update runs. It takes a few minutes; HQ is gone for a moment."));
                }}>{L.update.failed ? t("Try again") : t("Install")}</button>}
              </Row>}
              {L.update && <Row label={t("Install updates by themselves at night")}>
                <Toggle on={L.update.auto} label={t("Install updates by themselves at night")} onClick={() => put({ what: "auto_update", value: !L.update!.auto })} />
              </Row>}
            </div>
            {L.config_history.length > 0 && (
              <Section title="Changes" label={t("roles and settings")}>
                <div className="list">
                  {L.config_history.map((h, i) => (
                    <div className="kv" key={i}><span>{t(h.message) + (h.files.length ? " · " + h.files.slice(0, 3).join(", ") : "")}</span>
                      <span style={{ whiteSpace: "nowrap" }}>{h.t}</span></div>
                  ))}
                </div>
              </Section>
            )}
          </Part>
          </Shown.Provider>
        </div>
      </div>
    </>
  );
}
