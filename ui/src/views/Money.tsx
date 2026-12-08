import { locale, t } from "../i18n.js";
import { Empty } from "../parts.js";
import { useUi } from "../state.js";
import { euro, money } from "../text.js";
import { UsageBody } from "./UsageBody.js";

// Money answers: what does the company cost and what does it bring. The budget, the AI and the sales at a glance,
// then who uses the AI, what was spent, and the books.

function Glance({ label, value, of, part, note }: { label: string; value: string; of?: string; part?: number; note: string }) {
  return (
    <section className="card stat2">
      <span className="lbl">{label}</span>
      <div className="statnum"><b>{value}</b>{of && <span className="lbl">{of}</span>}</div>
      {part !== undefined && <span className="track"><i style={{ width: Math.min(100, part) + "%" }} className={part > 90 ? "warn" : ""} /></span>}
      <span className="lbl">{note}</span>
    </section>
  );
}

export function Money() {
  const { situation: L, go } = useUi();
  const b = L.budget;
  const S = L.sales;
  const F = L.finance ?? { months: [], running_costs: [] };
  const part = b.month ? (100 * b.spent) / b.month : 0;
  return (
    <>
      <header className="pagehead">
        <div>
          <p className="eyebrow">{new Date(L.now).toLocaleDateString(locale(), { month: "long", year: "numeric" }) + " · " + t("only you change the budget")}</p>
          <h1 className="h1">{t("Money")}</h1>
        </div>
        <button className="pillbtn" onClick={() => {
          go("settings");
          setTimeout(() => document.getElementById("ai")?.scrollIntoView({ behavior: "smooth" }), 300);
        }}>{t("Budget and AI settings")}</button>
      </header>
      <div className="stats2">
        <Glance label={t("Spent this month")} value={euro(b.spent)} of={b.month ? t("of {amount}", { amount: euro(b.month) }) : undefined}
          part={b.month ? part : undefined} note={b.month ? t("{amount} left for tools and tests", { amount: euro(Math.max(0, b.month - b.spent)) }) : b.month === 0 ? t("Budget 0 €: the team spends no money") : t("No budget in GOAL.md")} />
        <Glance label={t("AI this week")} value={Math.round(L.quota.percent) + " %"} of={t("of the plan")} part={L.quota.percent}
          note={L.quota.reset === "unknown" ? "" : t("Starts again {date}", { date: L.quota.reset })} />
        <Glance label={t("Sales this month")} value={S.turnover} note={S.count ? (S.count === 1 ? t("from 1 sale") : t("from {n} sales", { n: S.count }))
          : t("Sales show here as soon as a customer pays through Stripe.")} />
      </div>
      <section className="card usage2"><UsageBody /></section>
      <div className="split">
        <section className="sect main2">
          <div className="sh"><h2 className="h2">{t("Spending")}</h2><span className="lbl">{t("reported with an amount")}</span></div>
          <div className="list">
            {b.items.length ? b.items.map((p, i) => (
              <div className="kv" key={i}><span><b style={{ fontWeight: 600 }}>{p.what}</b><span className="lbl" style={{ display: "block" }}>{p.who + " · " + p.t}</span></span>
                <b style={{ whiteSpace: "nowrap", color: "var(--ink)" }}>{euro(p.euro)}</b></div>
            )) : <Empty>{t("Nobody has reported an expense with an amount this month")}</Empty>}
          </div>
        </section>
        <section className="sect aside2">
          <div className="sh"><h2 className="h2">{t("Sales made")}</h2><span className="lbl">{t("this month, through Stripe")}</span></div>
          <div className="list">
            {S.items.length ? S.items.map((x, i) => (
              <div className="kv" key={i}><span><b style={{ fontWeight: 600 }}>{x.amount}</b>{" · " + x.product + (x.delivery ? " · " + t(x.delivery) : "")}</span>
                <span style={{ whiteSpace: "nowrap" }}>{x.t}</span></div>
            )) : <Empty>{t("No sale yet this month")}</Empty>}
          </div>
        </section>
      </div>
      <section className="sect">
        <div className="sh"><h2 className="h2">{t("Books")}</h2><span className="lbl">{t("booked by finance")}</span></div>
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
      </section>
    </>
  );
}
