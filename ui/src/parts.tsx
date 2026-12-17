import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { runsOf } from "./api.js";
import { t } from "./i18n.js";
import { useUi, type Sheet } from "./state.js";
import { MESSAGE_MAX, withFiles as pieces } from "./text.js";
import type { Run, RuntimeChoice } from "./types.js";

// Small building blocks shared by the screens.

export const ICONS = {
  home: "M3.5 10.5L12 3.5l8.5 7M5.5 9.5V20h13V9.5M10 20v-5.5h4V20",
  work: "M12 3.5l8.5 4.7L12 13 3.5 8.2zM3.5 12.8L12 17.6l8.5-4.8",
  flow: "M5 4a2 2 0 1 0 0 4a2 2 0 0 0 0-4M19 16a2 2 0 1 0 0 4a2 2 0 0 0 0-4M7 6h4a3 3 0 0 1 3 3v6a3 3 0 0 0 3 3M3 18h7",
  money: "M3.5 6.5h17v12h-17zM3.5 10.5h17M15.5 15h2.5",
  connections: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
  settings: "M4 7h9M17 7h3M15 5a2 2 0 1 0 0 4a2 2 0 0 0 0-4M4 17h3M11 17h9M9 15a2 2 0 1 0 0 4a2 2 0 0 0 0-4",
  search: "M10.5 4.5a6 6 0 1 0 0 12a6 6 0 0 0 0-12M15 15l5 5",
  plus: "M12 5v14M5 12h14",
  check: "M5 12.5l4.5 4.5L19 7.5",
  today: "M4 13h4v7H4zM10 8h4v12h-4zM16 4h4v16h-4z",
  team: "M9 11a3.5 3.5 0 1 0 0-7a3.5 3.5 0 0 0 0 7M2.5 20c.6-3.6 3.2-5.5 6.5-5.5s5.9 1.9 6.5 5.5M16 4.3a3.5 3.5 0 0 1 0 6.4M18 14.8c1.9.7 3.1 2.4 3.5 5.2",
  ceo: "M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v10a1.5 1.5 0 0 1-1.5 1.5H10l-4.5 3.5V17A1.5 1.5 0 0 1 4 15.5z",
  means: "M4 7h9M17 7h3M15 5a2 2 0 1 0 0 4a2 2 0 0 0 0-4M4 17h3M11 17h9M9 15a2 2 0 1 0 0 4a2 2 0 0 0 0-4",
  usage: "M4 20h16M7 16v-5M12 16V6M17 16v-8",
  pause: "M9 6v12M15 6v12",
  shield: "M12 3.5l7 2.8v5.2c0 4.3-2.9 7.6-7 9c-4.1-1.4-7-4.7-7-9V6.3zM9.5 12l1.8 1.8L15 10",
  mail: "M4 6.5h16v11H4zM4.5 7l7.5 6l7.5-6",
  eye: "M2.5 12s3.5-6.5 9.5-6.5s9.5 6.5 9.5 6.5s-3.5 6.5-9.5 6.5s-9.5-6.5-9.5-6.5zM12 9.2a2.8 2.8 0 1 0 0 5.6a2.8 2.8 0 0 0 0-5.6",
  clip: "M19 11.5l-7.2 7.2a4.5 4.5 0 0 1-6.4-6.4l7.6-7.6a3 3 0 0 1 4.3 4.3l-7.6 7.5a1.5 1.5 0 0 1-2.1-2.1l6.8-6.8",
  send: "M12 19V5M6 11l6-6l6 6",
  chevron: "M9 6l6 6l-6 6",
  back: "M15 6l-6 6l6 6",
  globe: "M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 0 0 0-17M3.5 12h17M12 3.5c-2.3 2.4-3.4 5.2-3.4 8.5s1.1 6.1 3.4 8.5M12 3.5c2.3 2.4 3.4 5.2 3.4 8.5s-1.1 6.1-3.4 8.5",
  browser: "M3.5 5.5h17v13h-17zM3.5 9h17M6.5 7.25h.01M9 7.25h.01",
  company: "M4.5 20V5.5h9V20M13.5 9.5h6V20M3 20h18M7.5 8.5h3M7.5 12h3M7.5 15.5h3M16.5 13h.01M16.5 16.5h.01",
  folder: "M3.5 7a1.5 1.5 0 0 1 1.5-1.5h4.5l2 2.5h7.5A1.5 1.5 0 0 1 20.5 9.5v8A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z",
};

export const LEVELS: [string, string][] = [["low", "Low"], ["medium", "Medium"], ["high", "High"]];

export function Icon({ d, className = "ic" }: { d: string; className?: string }) {
  return <svg className={className} viewBox="0 0 24 24" aria-hidden="true"><path d={d} /></svg>;
}

/** A page as a sheet from below; the grabber line drags it down to close, as on an iPhone. On a wide screen it sits in the middle. */
export function BottomSheet({ label, close, children }: { label: string; close: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const from = useRef<number | null>(null);
  const move = (y: number) => {
    if (from.current !== null && box.current) box.current.style.transform = `translateY(${Math.max(0, y - from.current)}px)`;
  };
  const drop = (y: number) => {
    if (from.current === null) return;
    const moved = y - from.current;
    from.current = null;
    if (moved > 120) close();
    else if (box.current) box.current.style.transform = "";
  };
  return (
    <div className="overlay" onClick={close}>
      <div ref={box} className="dsheet psheet" role="dialog" aria-modal="true" aria-label={label} onClick={(e) => e.stopPropagation()}>
        <div className="dhead grabline"
          onPointerDown={(e) => {
            if ((e.target as HTMLElement).closest("button")) return;
            from.current = e.clientY;
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => move(e.clientY)} onPointerUp={(e) => drop(e.clientY)} onPointerCancel={() => drop(0)}>
          <span className="grab" aria-hidden="true" />
          <button className="textbtn" onClick={close}>{t("Close")}</button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** A person's picture, or their initials, with a dot for working, idle or paused. */
/** Where a person's picture is: one of the team gallery ("team/fox"), or one of the company's own images. */
export const pictureSrc = (image: string): string => (image.startsWith("team/") ? `/assets/${image}.jpg` : `/images/${image}.jpg`);

export function Avatar({ p, small }: { p: { name?: string; image?: string | null; working?: boolean }; small?: boolean }) {
  const { situation } = useUi();
  const [missing, setMissing] = useState(false);
  const st = situation.paused ? "off" : p.working ? "go" : "";
  return (
    <span className={"av " + (small ? "s" : "")}>
      {p.image && !missing ? <img src={pictureSrc(p.image)} alt="" onError={() => setMissing(true)} /> : (p.name || "?").slice(0, 2)}
      <span className={"st " + st} />
    </span>
  );
}

/** A picture of the company that may be missing; then nothing shows (wrap puts it into its frame). */
export function Picture({ src, alt, wrap }: { src: string; alt: string; wrap?: (img: ReactNode) => ReactNode }) {
  const [missing, setMissing] = useState(false);
  if (missing) return null;
  const img = <img src={src} alt={alt} onError={() => setMissing(true)} />;
  return <>{wrap ? wrap(img) : img}</>;
}

/** The last blocks of the CEO or a unit: when, why, how long, how it ended. */
export function Runs({ id }: { id: string }) {
  const { situation } = useUi();
  const [runs, setRuns] = useState<Run[] | null>(null);
  useEffect(() => {
    void runsOf<Run[]>(id).catch(() => null).then(setRuns);
  }, [id, situation.now]);
  return (
    <div className="sect">
      <div className="sh"><h2 className="h2" style={{ fontSize: "var(--fs-head)" }}>{t("Recent blocks")}</h2><span className="lbl">{t("when, why, how it ended")}</span></div>
      <div className="list" style={{ background: "var(--bg)" }}>
        {runs && runs.length ? runs.map((r) => (
          <div className="li" key={r.id}>
            <i className={"svc" + (r.ok ? "" : " bad")} />
            <span className="lit">
              <b style={{ fontWeight: 400, overflowWrap: "anywhere" }}>{r.trigger ? t(r.trigger) : "—"}</b>
              <span>{r.t + (r.minutes !== null ? ` · ${r.minutes} min` : "") + " · " + t(r.end)}</span>
            </span>
          </div>
        )) : <div className="done"><p>{runs ? t("No block yet") : t("Loading …")}</p></div>}
      </div>
    </div>
  );
}

/** A text whose file references open the file. */
const WEB = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)|(https?:\/\/[^\s)\]]+)/g;

/** The host of an address without "www.", as a short label for a bare link. */
const host = (href: string) => {
  try {
    return new URL(href).hostname.replace(/^www\./, "");
  } catch {
    return href;
  }
};

/**
 * Text with its web links as short links: [label](address) shows the label, a bare address shows its host. The rest
 * still opens company files like WithFiles.
 */
export function RichText({ text }: { text: unknown }) {
  const s = String(text ?? "");
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of s.matchAll(WEB)) {
    if ((m.index ?? 0) > at) out.push(<WithFiles key={out.length} text={s.slice(at, m.index)} />);
    const href = m[2] ?? m[3];
    out.push(<a key={out.length} className="wlink" href={href} target="_blank" rel="noopener noreferrer">{m[1] ?? host(href)}</a>);
    at = (m.index ?? 0) + m[0].length;
  }
  if (at < s.length) out.push(<WithFiles key={out.length} text={s.slice(at)} />);
  return <>{out}</>;
}

export function WithFiles({ text }: { text: unknown }) {
  const { openFile } = useUi();
  return (
    <>
      {pieces(text).map((p, i) => typeof p === "string" ? p : (
        <button type="button" key={i} className="dlink" onClick={(e) => { e.stopPropagation(); openFile(p.ref); }}>{p.name}</button>
      ))}
    </>
  );
}

export function Toggle({ on, label, onClick, disabled }: { on: boolean; label: string; onClick: () => void; disabled?: boolean }) {
  return <button type="button" className="sw" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={onClick} />;
}

/**
 * A number with − and +; zero, where it means "none", can show a word instead (zero). Where zero means "as inherited",
 * base is the inherited number, and − and + step from it.
 */
export function Stepper({ value, suffix, step, min, max, put, zero, base }:
  { value: number; suffix: string; step: number; min: number; max: number; put: (value: number) => void; zero?: string; base?: number }) {
  // the number counts on at once; quick taps add up before the server's answer comes back
  const [own, setOwn] = useState<number | null>(null);
  useEffect(() => setOwn(null), [value]);
  const now = own ?? value;
  const from = now === 0 && base ? base : now;
  const to = (v: number) => {
    setOwn(v);
    put(v);
  };
  return (
    <span className="step">
      <button type="button" aria-label={t("less")} onClick={() => to(Math.max(min, from - step))}>−</button>
      <span>{now === 0 && zero ? zero : now + (suffix ? " " + suffix : "")}</span>
      <button type="button" aria-label={t("more")} onClick={() => to(Math.min(max, from + step))}>+</button>
    </span>
  );
}

export function Segmented({ options, value, put }: { options: [string, string][]; value: string; put: (value: string) => void }) {
  return (
    <span className="segsm">
      {options.map(([id, label]) => (
        <button type="button" key={id} className={value === id ? "on" : ""} aria-pressed={value === id} onClick={() => put(id)}>{t(label)}</button>
      ))}
    </span>
  );
}

/** A section with a heading and a small label on the right. */
export function Section({ title, label, children }: { title: string; label?: ReactNode; children: ReactNode }) {
  return (
    <section className="sect">
      <div className="sh"><h2 className="h2">{t(title)}</h2>{label !== undefined && <span className="lbl">{label}</span>}</div>
      {children}
    </section>
  );
}

/** A key-value row. */
export function Row({ label, children, center = true }: { label: ReactNode; children: ReactNode; center?: boolean }) {
  return <div className="kv" style={center ? { alignItems: "center" } : undefined}><span>{label}</span>{children}</div>;
}

/**
 * A long text, readable: in full size, the first lines and "Read more", which opens all of it over the whole screen.
 * Not inside a button.
 */
export function LongText({ text, title, lines = 4 }: { text: unknown; title: string; lines?: number }) {
  const { showText } = useUi();
  const s = String(text ?? "").trim();
  const box = useRef<HTMLDivElement>(null);
  const [cut, setCut] = useState(false);
  // measured, not guessed: on a phone the same text needs more lines than on a wide screen
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const check = () => setCut(el.scrollHeight > el.clientHeight + 2);
    check();
    const watch = new ResizeObserver(check);
    watch.observe(el);
    return () => watch.disconnect();
  }, [s, lines]);
  return (
    <div className="ltext">
      <div ref={box} className="clamp" style={{ WebkitLineClamp: lines }}><RichText text={s} /></div>
      {cut && <button type="button" className="textbtn" onClick={(e) => { e.stopPropagation(); showText(title, s); }}>{t("Read more")}</button>}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="done"><p>{children}</p></div>;
}

/** A row that expands and collapses what follows it. */
export function ExpandRow({ id, children }: { id: string; children: ReactNode }) {
  const { open, toggleOpen } = useUi();
  return (
    <button type="button" className="li" aria-expanded={Boolean(open[id])} onClick={() => toggleOpen(id)}>
      {children}
      <Icon d={ICONS.chevron} className={"ic chev" + (open[id] ? " on" : "")} />
    </button>
  );
}

export const isOpen = (sheet: Sheet | null, kind: string, id: string | number): boolean => Boolean(sheet && sheet.kind === kind && sheet.id === id);

/** Why a message to the CEO cannot go out yet, and how much has to go; only the reason is read aloud, not every new number. */
export function TooLong({ text }: { text: string }) {
  return (
    <div className="toolong">
      <p className="lbl" role="status">{t("This message is too long to send. HQ takes at most {max} characters at once, including the paths of attached files.", { max: MESSAGE_MAX })}</p>
      <b>{t("Characters too many: {n}", { n: text.length - MESSAGE_MAX })}</b>
    </div>
  );
}

/** A form for a text the founder changes: a limit, a role, "about you". Delete needs a second tap. */
export function TextSheet({ save }: { save: (sheet: Sheet & { kind: "role" | "doc" | "limit" }) => Promise<boolean> }) {
  const { sheet, setSheet } = useUi();
  if (!sheet || sheet.kind === "done" || sheet.kind === "project" || sheet.kind === "goal" || sheet.kind === "newrole") return null;
  const sh = sheet;
  const finish = async (s: typeof sh) => {
    if (await save(s)) setSheet((now) => now === sh ? null : now);
  };
  return (
    <form className="sheet" onSubmit={(e) => { e.preventDefault(); void finish(sh); }}>
      {sh.what !== undefined && <>
        <label className="vh" htmlFor="sheetwhat">{t("Keyword")}</label>
        <input type="text" id="sheetwhat" placeholder={t("Keyword, for example advertising")} maxLength={80} value={sh.what}
          onChange={(e) => setSheet({ ...sh, what: e.target.value })} />
      </>}
      <label className="vh" htmlFor="sheettext">{sh.label}</label>
      <textarea id="sheettext" className={sh.lang ? "lang" : undefined} placeholder={sh.label} value={sh.text}
        onChange={(e) => setSheet({ ...sh, text: e.target.value })} />
      <div className="row">
        {sh.remove && (
          <button type="button" className="pillbtn danger"
            onClick={() => (sh.sure ? void finish({ ...sh, text: "" }) : setSheet({ ...sh, sure: true }))}>
            {sh.sure ? t("Really delete") : t("Delete")}
          </button>
        )}
        <span className="sp" />
        <button type="button" className="pillbtn" onClick={() => setSheet(null)}>{t("Cancel")}</button>
        <button type="submit" className="pillbtn pri">{t("Save")}</button>
      </div>
    </form>
  );
}

/** Runtime and model of the CEO or a unit. */
export function RuntimeRows({ e, apply }: { e: RuntimeChoice; apply: (data: Record<string, unknown>) => void }) {
  const rts = e.runtimes ?? [];
  const current = rts.find((l) => l.id === e.runtime) ?? rts[0] ?? { title: "", hint: "", models: [], ready: true };
  const models = e.model && !current.models.includes(e.model) ? [e.model, ...current.models] : current.models;
  return (
    <>
      <Row label={t("Runtime")}>
        <select aria-label={t("Runtime")} value={e.runtime} onChange={(ev) => apply({ what: "runtime", value: ev.target.value })}>
          {rts.map((l) => <option key={l.id} value={l.id}>{l.title}</option>)}
        </select>
      </Row>
      <Row label={t("Model")}>
        <select aria-label={t("Model")} value={e.model ?? ""} onChange={(ev) => apply({ what: "model", value: ev.target.value || null })}>
          <option value="">{t("Default")}</option>
          {models.map((m) => <option key={m} value={m}>{m}</option>)}
        </select>
      </Row>
      {!current.ready && <div className="kv"><span className="lbl">{current.title + ": " + t(current.hint)}</span></div>}
    </>
  );
}
