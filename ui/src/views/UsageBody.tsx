import { useEffect, useState } from "react";
import { usageOf } from "../api.js";
import { locale, t } from "../i18n.js";
import { Empty, Section, Segmented } from "../parts.js";
import { useUi } from "../state.js";
import type { Usage as UsageData } from "../types.js";

// Usage, inside Money: how many tokens the CEO and the units used, for which project, on which day, and the largest blocks.

const PERIODS: [string, string][] = [["1", "Today"], ["7", "7 days"], ["30", "30 days"]];

// whole tokens: German has no short form for thousands, so an average would show as "712.680,5"
const amount = (n: number): string => new Intl.NumberFormat(locale(), { notation: "compact", maximumFractionDigits: 1 }).format(Math.round(n));
const percent = (n: number): string => n.toLocaleString(locale(), { maximumFractionDigits: 1 }) + " %";

function Bar({ part, of }: { part: number; of: number }) {
  return <span className="track" style={{ marginTop: 8, display: "block" }}><i style={{ width: `${of ? Math.max(1, (100 * part) / of) : 0}%` }} /></span>;
}

function Days({ days }: { days: UsageData["per_day"] }) {
  const top = Math.max(1, ...days.map((d) => d.tokens));
  return (
    <div className="card" style={{ padding: "16px 20px" }}>
      <div className="bars blue" style={{ gridTemplateColumns: `repeat(${days.length},minmax(0,1fr))`, height: 96 }}>
        {days.map((d) => (
          <i key={d.day} className={d.tokens ? "" : "null"} style={{ height: `${Math.max(3, (100 * d.tokens) / top)}%` }}
            title={new Date(d.day).toLocaleDateString(locale(), { day: "numeric", month: "short" }) + ": " + amount(d.tokens)} />
        ))}
      </div>
      <div className="kv" style={{ padding: "8px 0 0", minHeight: 0 }}>
        <span className="lbl">{new Date(days[0].day).toLocaleDateString(locale(), { day: "numeric", month: "short" })}</span>
        <span className="lbl">{t("Today")}</span>
      </div>
    </div>
  );
}

/** Who and what used the AI, by tokens; part of Money. */
export function UsageBody() {
  const { situation } = useUi();
  const [days, setDays] = useState("7");
  const [u, setU] = useState<UsageData | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let live = true;
    setLoading(true);
    void usageOf<UsageData>(Number(days)).catch(() => null).then((d) => {
      if (!live) return;
      if (d) setU(d);
      setLoading(false);
    });
    return () => {
      live = false;
    };
  }, [days, situation.now]);
  const shown = u && String(u.days) === days ? u : null;
  return (
    <>
      <div className="sh"><h2 className="h2">{t("Who uses the AI")}</h2><Segmented options={PERIODS} value={days} put={setDays} /></div>
      {!shown ? <p className="lbl">{loading ? t("Loading …") : t("No usage readable")}</p> : !shown.blocks ? <Empty>{t("No block used tokens in this time")}</Empty> : (
        <>
          <section className="card" style={{ padding: "18px 20px" }}>
            <b style={{ fontSize: 34, fontWeight: 700 }}>{amount(shown.tokens)}</b>
            <span className="lbl" style={{ display: "block" }}>
              {t(shown.blocks === 1 ? "tokens in 1 block · {fresh} of them new, the rest re-read" : "tokens in {n} blocks · {fresh} of them new, the rest re-read", { n: shown.blocks, fresh: amount(shown.fresh) })}
            </span>
            <p className="lbl" style={{ marginTop: 10 }}>
              {t("At every step the model reads the whole block so far again. Many steps in a long block cost the most.")}
            </p>
          </section>
          <Section title="Who" label={t("share of all tokens")}>
            <div className="list">
              {shown.people.map((p) => (
                <div className="kv" key={p.id} style={{ flexDirection: "column", alignItems: "stretch", gap: 0 }}>
                  <span style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
                    <b style={{ fontWeight: 600 }}>{p.name}</b>
                    <span className="lbl">{amount(p.tokens) + " · " + percent(p.share)}</span>
                  </span>
                  <Bar part={p.tokens} of={shown.people[0].tokens} />
                  <span className="lbl" style={{ marginTop: 6 }}>
                    {t(p.blocks === 1 ? "1 block" : "{n} blocks · {per} per block", { n: p.blocks, per: amount(p.blocks ? p.tokens / p.blocks : 0) })}
                  </span>
                </div>
              ))}
            </div>
          </Section>
          <Section title="For what" label={t("project the block worked in")}>
            <div className="list">
              {shown.projects.map((p) => (
                <div className="kv" key={p.project ?? ""} style={{ flexDirection: "column", alignItems: "stretch", gap: 0 }}>
                  <span style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
                    <b style={{ fontWeight: 600, overflowWrap: "anywhere" }}>{p.name ?? t("No project recognised (posts, books, leading …)")}</b>
                    <span className="lbl" style={{ whiteSpace: "nowrap" }}>{amount(p.tokens) + " · " + percent(p.share)}</span>
                  </span>
                  <Bar part={p.tokens} of={shown.projects[0].tokens} />
                  <span className="lbl" style={{ marginTop: 6 }}>{p.by.map((b) => b.name + " " + amount(b.tokens)).join(" · ")}</span>
                </div>
              ))}
            </div>
          </Section>
          {shown.days > 1 && <Section title="Per day"><Days days={shown.per_day} /></Section>}
          <Section title="Largest blocks" label={t("the most tokens in one block")}>
            <div className="list">
              {shown.biggest.map((b) => (
                <div className="kv" key={b.who + b.id}>
                  <span>
                    <b style={{ fontWeight: 600 }}>{b.name}</b>{" · " + b.t + (b.project ? " · " + b.project : "")}
                    {b.trigger && <span className="lbl" style={{ display: "block" }}>{t(b.trigger)}</span>}
                  </span>
                  <span style={{ whiteSpace: "nowrap" }}>{amount(b.tokens)}{b.steps > 0 && <span className="lbl" style={{ display: "block" }}>{t("{n} steps", { n: b.steps })}</span>}</span>
                </div>
              ))}
            </div>
          </Section>
          <p className="lbl">{t("Counted: the finished blocks of the CEO and the units that used tokens; Flow also shows running blocks and those that failed. Not counted: maintenance and your own sessions.")}</p>
        </>
      )}
    </>
  );
}
