import { useEffect, useState } from "react";
import { keysOf, postizOf } from "../api.js";
import { inApp, pushOn, pushProbe } from "../push.js";
import { locale, t } from "../i18n.js";
import { Empty, ExpandRow, isOpen, LEVELS, LongText, Row, RuntimeRows, Section, Segmented, Stepper, TextSheet, Toggle } from "../parts.js";
import { useUi, type Sheet } from "../state.js";
import { euro, money } from "../text.js";
import type { PostizView } from "../types.js";

/** How busy the company is: the longest pause of agents with a wake-up call after their block. */
const ACTIVITY: [string, string][] = [["calm", "Calm"], ["active", "Active"], ["full", "Full"]];
const ACTIVITY_HINT: Record<string, string> = {
  calm: "Agents decide themselves when they work again, often only the next day.",
  active: "Units with a wake-up call work again at the latest 2 hours after their block.",
  full: "Units with a wake-up call work again at the latest 30 minutes after their block.",
};

// Means: quota, budget, sales, finance, expenses, settings, deadlines, first contacts, the shell's services and the limits.

const CIRCUMFERENCE = 251.3;

function Ring({ percent, color, label }: { percent: number; color: string; label: string }) {
  const part = Math.max(0.1, (CIRCUMFERENCE * Math.min(percent, 100)) / 100);
  return (
    <svg viewBox="0 0 100 100" role="img" aria-label={label}>
      <circle cx="50" cy="50" r="40" stroke="#E8E8ED" strokeWidth="14" fill="none" />
      <circle cx="50" cy="50" r="40" stroke={color} strokeWidth="14" fill="none" strokeLinecap="round" strokeDasharray={`${part.toFixed(1)} ${CIRCUMFERENCE}`} />
    </svg>
  );
}

function Finance() {
  const F = useUi().situation.finance ?? { months: [], running_costs: [] };
  return (
    <Section title="Finance" label={t("booked by finance")}>
      <div className="list">
        {F.months.length ? F.months.map((m) => (
          <div className="kv" key={m.month}><span>{m.month}</span><span>{t("Income") + " " + money(m.income) + " · " + t("Costs") + " " + money(m.expenses)}</span></div>
        )) : <Empty>{t("No entries yet")}</Empty>}
        {F.running_costs.map((e) => (
          <div className="kv" key={e.what}>
            <span>{e.what}</span>
            <span>{e.amount.toLocaleString(locale(), { minimumFractionDigits: 2 }) + " " + e.currency + " " + (e.how === "monthly" ? t("a month") : t("a year"))}</span>
          </div>
        ))}
      </div>
    </Section>
  );
}

/** This month's sales through Stripe next to what was spent. */
function Sales() {
  const { sales: S, budget: b } = useUi().situation;
  return (
    <Section title="Sales" label={t("this month, through Stripe")}>
      <div className="list">
        <div className="kv"><span><b style={{ fontWeight: 600 }}>{S.turnover}</b>{" " + (S.count === 1 ? t("from 1 sale") : t("from {n} sales", { n: S.count }))}</span>
          <span>{t("spent {amount}", { amount: euro(b.spent) })}</span></div>
        {S.items.map((x, i) => (
          <div className="kv" key={i}><span><b style={{ fontWeight: 600 }}>{x.amount}</b>{" · " + x.product + (x.delivery ? " · " + t(x.delivery) : "")}</span>
            <span style={{ whiteSpace: "nowrap" }}>{x.t}</span></div>
        ))}
      </div>
    </Section>
  );
}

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
  return <span className="lbl">{push === "unsupported" ? t("add to home screen first") : "…"}</span>;
}

interface KeyLine { project: string; key: string; service: string; stored: boolean }

/**
 * Keys for the shell and the projects: the founder pastes a key once; it goes into this Mac's keychain and is never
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
          <Row label={t("Postiz is not connected")}><span className="lbl" style={{ whiteSpace: "normal" }}>{t("in the terminal: tpng setup postiz")}</span></Row>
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
    <div id="keys"><Section title="Keys" label={t("into this Mac's keychain")}>
      <div className="list">
        {keys?.lines.length ? keys.lines.map((l) => (
          <div className="kv" key={l.project + l.key}>
            <span><b style={{ fontWeight: 600 }}>{l.key}</b>{" · " + l.project}<br /><span className="lbl">{l.service}</span></span>
            <span className={l.stored ? "lbl" : "lbl warnt"}>{l.stored ? t("stored") : t("missing")}</span>
          </div>
        )) : <Empty>{t("No key is assigned to a project yet")}</Empty>}
        <form className="sheet keyform" autoComplete="off" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <label>{t("Name in the keychain")}
            <input value={form.service} spellCheck={false} autoCapitalize="off" onChange={(e) => setForm({ ...form, service: e.target.value.toLowerCase() })} />
          </label>
          <label>{t("Key")}
            <input type="password" value={form.value} autoComplete="new-password" spellCheck={false}
              onChange={(e) => setForm({ ...form, value: e.target.value })} />
          </label>
          <label>{t("For project (optional)")}
            <select value={form.project} onChange={(e) => setForm({ ...form, project: e.target.value })}>
              <option value="">{t("none, only into the keychain")}</option>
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
          <p className="lbl">{t("The key goes straight into this Mac's keychain; neither the Zentrale nor the agents ever show or send it. Names and assignments the task names under Already prepared.")}</p>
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

export function Means() {
  const { situation: L, post, open, sheet, setSheet, showWelcome } = useUi();
  const k = L.quota;
  const b = L.budget;
  const e = L.settings;
  const put = (data: Record<string, unknown>) => post("/setting", data);
  const part = b.month ? (100 * b.spent) / b.month : 0;
  const saveLimit = (sh: Sheet) => post("/limit", sh.kind === "limit" ? { nr: sh.nr, old: sh.old, what: sh.what, text: sh.text } : {});
  return (
    <>
      <div><h1 className="h1">{t("Means")}</h1><p className="date">{t("Only you change this")}</p></div>
      <div className="rings">
        <section className="card ring">
          <Ring percent={k.percent} color="#0066CC" label={t("{n} percent used", { n: k.percent })} />
          <div><b>{Math.round(k.percent) + " %"}</b><span className="lbl">{t("Codex quota · reset {date}", { date: k.reset })}</span></div>
        </section>
        <section className="card ring">
          <Ring percent={part} color={part > 90 ? "#FF3B30" : "#34C759"} label={t("{spent} of {month}", { spent: euro(b.spent), month: b.month ? euro(b.month) : "?" })} />
          <div><b>{euro(b.spent)}</b><span className="lbl">{b.month ? t("of {amount} budget this month", { amount: euro(b.month) }) : t("No budget in GOAL.md")}</span></div>
        </section>
      </div>
      <Sales />
      <Finance />
      <Section title="Expenses" label={t("reported with an amount")}>
        <div className="list">
          {b.items.length ? b.items.map((p, i) => (
            <div className="kv" key={i}><span><b style={{ fontWeight: 600 }}>{euro(p.euro)}</b>{" · " + p.what}</span><span style={{ whiteSpace: "nowrap" }}>{p.t}</span></div>
          )) : <Empty>{t("Nobody has reported an expense with an amount this month")}</Empty>}
        </div>
      </Section>
      <SocialMedia />
      <Keys />
      <Section title="Settings">
        <div className="list">
          {L.welcome && (
            <Row label={t("Welcome and tour")}><button className="pillbtn" onClick={showWelcome}>{t("Show again")}</button></Row>
          )}
          <Row label={t("Language of the Zentrale")}>
            <Segmented options={e.zentrale_languages.map((l) => [l, l])} value={e.zentrale_language}
              put={(w) => put({ what: "zentrale_language", value: w })} />
          </Row>
          {b.month !== null && <Row label={t("Budget a month")}><Stepper value={b.month} suffix="€" step={10} min={0} max={5000} put={(w) => put({ what: "budget", value: w })} /></Row>}
          <Row label={t("Token cap in seven days")}>
            <Stepper value={e.token_cap_week} suffix={t("million")} zero={t("none")} step={10} min={0} max={5000}
              put={(w) => put({ what: "token_cap_week", value: w })} />
          </Row>
          <Row label={t("Used in the last seven days")}><span className="lbl">{t("{n} million tokens", { n: e.week_tokens })}</span></Row>
          <Row label={<>{t("AI for the team")}<span className="lbl" style={{ display: "block", whiteSpace: "normal" }}>{t(MODEL_PLAN_HINT[e.model_plan] ?? "")}</span></>}>
            <Segmented options={MODEL_PLANS} value={e.model_plan} put={(w) => put({ what: "model_plan", value: w })} />
          </Row>
          <RuntimeRows e={e} apply={put} />
          {(e.runtimes ?? []).map((l) => (
            <Row key={l.id} label={t("Sign-in {name}", { name: l.title })}>
              <span style={{ whiteSpace: "normal" }}>{l.ready ? t("ready") + " (" + t(l.hint) + ")" : t("missing, in the terminal: tpng setup")}</span>
            </Row>
          ))}
          <Row label={t("CEO reasoning effort")}><Segmented options={LEVELS} value={e.reasoning} put={(w) => put({ what: "reasoning", value: w })} /></Row>
          <Row label={t("CEO block at most")}>
            <Stepper value={e.block_minutes} suffix="min" step={15} min={15} max={240} put={(w) => put({ what: "ceo_block_minutes", value: w })} />
          </Row>
          <Row label={<>{t("Fresh conversation from")}<span className="lbl" style={{ display: "block", whiteSpace: "normal" }}>{t(CONVERSATION_HINT)}</span></>}>
            <Stepper value={e.conversation_k} suffix="k" zero={t("never")} step={10} min={0} max={500}
              put={(w) => put({ what: "conversation_tokens", value: w })} />
          </Row>
          <Row label={<>{t("Activity of the company")}<span className="lbl" style={{ display: "block", whiteSpace: "normal" }}>{t(ACTIVITY_HINT[e.activity] ?? "")}</span></>}>
            <Segmented options={ACTIVITY} value={e.activity} put={(w) => put({ what: "activity", value: w })} />
          </Row>
          <Row label={t("Board, report every morning")}><Toggle on={e.board_active} label={t("Board")} onClick={() => put({ what: "board_active", value: !e.board_active })} /></Row>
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
          <Row label={t("Night rest, only urgent things at night")}>
            <Toggle on={e.night_rest} label={t("Night rest")} onClick={() => put({ what: "night_rest", value: !e.night_rest })} />
          </Row>
          {e.night_rest && <Row label={t("Night rest from")}>
            <Stepper value={e.night_rest_from} suffix="h" step={1} min={0} max={23} put={(w) => put({ what: "night_rest_from", value: w })} />
          </Row>}
          {e.night_rest && <Row label={t("Night rest until")}>
            <Stepper value={e.night_rest_until} suffix="h" step={1} min={0} max={23} put={(w) => put({ what: "night_rest_until", value: w })} />
          </Row>}
          <Row label={t("First contacts a day")}>
            <Stepper value={e.first_contacts_per_day} suffix="" step={1} min={0} max={50} put={(w) => put({ what: "first_contacts_per_day", value: w })} />
          </Row>
          <Row label={t("Fallback runtime when Codex cannot work")}>
            <Toggle on={L.fallback.on} label={t("Fallback runtime")} onClick={() => put({ what: "runtime_fallback", value: !L.fallback.on })} />
          </Row>
          {L.fallback.on && (
            <Row label={L.fallback.active ? t("Fallback is working now") : t("Can take over")}>
              <span style={{ whiteSpace: "normal" }}>{L.fallback.ready.filter((r) => r !== "Codex").join(", ") || t("nothing signed in besides Codex")}</span>
            </Row>
          )}
          <Row label={t("Notifications to the phone")}><PushRow /></Row>
          {inApp() && <Row label={t("This phone")}><a className="pillbtn" style={{ textDecoration: "none", color: "inherit" }} href="tpng://disconnect">{t("Connect another company")}</a></Row>}
        </div>
      </Section>
      <Section title="Freedom" label={t("what the company may do itself")}>
        <div className="list">
          <Row label={<>{t("Preset")}<span className="lbl" style={{ display: "block", whiteSpace: "normal" }}>
            {e.preset ? t(PRESET_HINT[e.preset]) : t("Set one by one; a preset sets freedom and activity at once")}</span></>}>
            <Segmented options={PRESETS} value={e.preset ?? ""} put={(w) => put({ what: "preset", value: w })} />
          </Row>
          {FREEDOM.map(([k, name]) => (
            <Row key={k} label={t(name)}>
              <Segmented options={[["self", "Itself"], ["ask", "Ask me"], ["never", "Never"]]} value={e.freedom?.[k] ?? "self"}
                put={(w) => put({ what: "freedom", action: k, value: w })} />
            </Row>
          ))}
        </div>
      </Section>
      <Section title="Routines" label={t("set by the CEO")}>
        <div className="list">
          {L.routines.length ? L.routines.map((r) => (
            <div className="kv" key={r.id} style={{ alignItems: "center" }}>
              <span><b style={{ fontWeight: 500 }}>{r.name}</b>{` · ${r.when}`}{r.last ? <span className="lbl">{" · " + t("last {date}", { date: r.last })}</span> : null}
                <LongText text={r.text} title={r.name + " · " + r.when} lines={2} /></span>
              <button className="pillbtn danger" onClick={() => put({ what: "routine_stop", id: r.id })}>{t("Stop")}</button>
            </div>
          )) : <Empty>{t("No routines yet")}</Empty>}
        </div>
      </Section>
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
      <Section title="First contacts" label={t("allowed countries")}>
        <div className="list">
          {e.countries.map((l) => (
            <Row key={l.code} label={t(l.name)}>
              <Toggle on={l.to} label={t("First contacts to {country}", { country: t(l.name) })} onClick={() => put({ what: "country", country: l.code, value: !l.to })} />
            </Row>
          ))}
        </div>
      </Section>
      <Section title="Shell" label={L.shell.every((d) => d.ok) ? t("all fine") : t("something is wrong")}>
        <div className="list">
          {L.shell.map((d) => (
            <Row key={d.name} label={<span style={{ display: "flex", alignItems: "center", gap: 10 }}><i className={"svc" + (d.ok ? "" : " bad")} />{t(d.name)}</span>}>
              <span>{t(d.text.replace(/\d\d\.\d\d\. \d\d:\d\d/, "{time}"), { time: /\d\d\.\d\d\. \d\d:\d\d/.exec(d.text)?.[0] ?? "" })}</span>
            </Row>
          ))}
        </div>
      </Section>
      <Section title="Limits" label={t("from GOAL.md")}>
        <div className="list">
          {L.limits.map((g, i) => (
            <div key={i}>
              <ExpandRow id={"g" + i}><span className="lit"><b>{t(g.what)}</b><span className="two">{g.short}</span></span></ExpandRow>
              {open["g" + i] && (isOpen(sheet, "limit", i) ? <TextSheet save={saveLimit} /> : <>
                <div className="docbox"><LongText text={g.text} title={t(g.what)} lines={8} /></div>
                <div className="docbtn">
                  <button className="textbtn" onClick={() => setSheet({ kind: "limit", id: i, nr: i, old: g.what, what: g.what, text: g.raw, label: t("What applies"),
                    remove: true, lang: true })}>{t("Change")}</button>
                </div>
              </>)}
            </div>
          ))}
          {isOpen(sheet, "limit", "new") ? <TextSheet save={saveLimit} /> : (
            <button className="li" style={{ color: "var(--blue)" }}
              onClick={() => setSheet({ kind: "limit", id: "new", nr: null, what: "", text: "", label: t("What applies") })}>{t("Add limit")}</button>
          )}
        </div>
      </Section>
      {L.config_history.length > 0 && (
        <Section title="Changes" label={t("roles and settings")}>
          <div className="list">
            {L.config_history.map((h, i) => (
              <div className="kv" key={i}><span>{h.message + (h.files.length ? " · " + h.files.slice(0, 3).join(", ") : "")}</span>
                <span style={{ whiteSpace: "nowrap" }}>{h.t}</span></div>
            ))}
          </div>
        </Section>
      )}
      <p className="lbl">{t("Everything here is in GOAL.md and the company's files. It takes effect from the next block; the CEO learns about every change.")}</p>
    </>
  );
}
