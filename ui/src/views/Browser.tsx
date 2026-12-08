import { useCallback, useEffect, useRef, useState } from "react";
import { browserFrame, browserOf, send } from "../api.js";
import { t } from "../i18n.js";
import { Empty, Icon, ICONS, Section, Toggle } from "../parts.js";
import { useUi } from "../state.js";
import type { BrowserFrame, BrowserView, SavedLogin } from "../types.js";

// The company's browser on the founder's phone: its page as a picture to tap, a line to type in, the saved sign-ins and
// the hand-back. And the vault with those sign-ins, where a password goes in and never comes out again.

const act = (data: Record<string, unknown>): Promise<boolean> => send("/browser", data);
/** A desktop page this wide shows what a narrow one hides. */
const WIDE = 1000;

/** A sign-in to save: the site, the user name and the password. */
function LoginForm({ old, site, done }: { old?: SavedLogin; site?: string; done: () => void }) {
  const [f, setF] = useState({ site: old?.site ?? site ?? "", user: old?.user ?? "", password: "" });
  return (
    <form className="sheet keyform" autoComplete="off" onSubmit={async (e) => {
      e.preventDefault();
      if (await send("/login_entry", { ...f, id: old?.id })) done();
    }}>
      <label>{t("Website")}
        <input value={f.site} placeholder="shop.example" inputMode="url" autoCapitalize="off" spellCheck={false} onChange={(e) => setF({ ...f, site: e.target.value })} />
      </label>
      <label>{t("User name or mail address")}
        <input value={f.user} autoCapitalize="off" autoComplete="off" spellCheck={false} onChange={(e) => setF({ ...f, user: e.target.value })} />
      </label>
      <label>{t("Password")}
        <input type="password" value={f.password} autoComplete="new-password" placeholder={old ? t("unchanged") : ""} onChange={(e) => setF({ ...f, password: e.target.value })} />
      </label>
      <div className="row">
        <button type="submit" className="pillbtn pri" disabled={!f.site.trim() || (!old && !f.password)}>{t("Save")}</button>
        <button type="button" className="pillbtn" onClick={done}>{t("Cancel")}</button>
      </div>
    </form>
  );
}

/** Connections: the company's browser and the vault with its passwords and passkeys. */
export function Vault() {
  const { openBrowser, browser } = useUi();
  const [v, setV] = useState<BrowserView | null>(null);
  const [edit, setEdit] = useState<string | null>(null);
  const [sure, setSure] = useState<string | null>(null);
  const load = useCallback(() => void browserOf().then(setV).catch(() => undefined), []);
  useEffect(() => {
    if (!browser) load(); // a passkey made in the browser shows once it closes
  }, [load, browser]);
  if (!v) return null;
  const remove = async (id: string) => {
    if (sure !== id) return setSure(id);
    setSure(null);
    if (await send("/login_entry", { remove: id })) load();
  };
  const bin = (id: string) => <button className={"textbtn" + (sure === id ? " warnt" : "")} onClick={() => void remove(id)}>{t(sure === id ? "Really delete?" : "Delete")}</button>;
  return (
    <div id="vault"><Section title="Browser and vault" label={t("passwords and passkeys, encrypted")}>
      <div className="list">
        <div className="vt-top">
          <p>{t("Sign in for your team in the company's browser. Your team can then work there with your account; it never sees passwords or passkeys.")}</p>
          {v.problem ? <p className="lbl">{t(v.problem)}</p>
            : <button className="pillbtn pri lg" onClick={() => openBrowser({})}><Icon d={ICONS.browser} />{t("Open browser")}</button>}
          {v.vault_problem && <p className="lbl warnt">{t(v.vault_problem)}</p>}
        </div>
        {v.logins.map((l) => (edit === l.id ? <LoginForm key={l.id} old={l} done={() => { setEdit(null); load(); }} /> : (
          <div className="kv" key={l.id}>
            <span className="vt-name"><b>{l.site}</b><span className="lbl">{l.user || t("Password")}</span></span>
            <span className="vt-acts"><button className="textbtn" onClick={() => setEdit(l.id)}>{t("Change")}</button>{bin(l.id)}</span>
          </div>
        )))}
        {v.passkeys.map((p) => (
          <div className="kv" key={p.id}>
            <span className="vt-name"><b>{p.site}</b><span className="lbl">{[t("Passkey"), p.user].filter(Boolean).join(" · ")}</span></span>
            <span className="vt-acts">{bin(p.id)}</span>
          </div>
        ))}
        {!v.logins.length && !v.passkeys.length && edit !== "new" && <Empty>{t("No password or passkey saved yet")}</Empty>}
        {edit === "new" ? <LoginForm done={() => { setEdit(null); load(); }} />
          : <div className="vt-add"><button className="pillbtn" onClick={() => setEdit("new")}><Icon d={ICONS.plus} />{t("Save a password")}</button></div>}
        <p className="lbl vt-hint">{t("You make a passkey in the browser: switch on Passkeys there and add one in your account at the site. Passkeys from your iPhone cannot be moved here.")}</p>
      </div>
    </Section></div>
  );
}

interface Touch { x: number; y: number; lastX: number; lastY: number; moved: boolean; held: boolean; timer: ReturnType<typeof setTimeout> }

/** The page as a picture: a tap clicks, a swipe scrolls, a long press holds the button down. */
function Screen({ f, image }: { f: BrowserFrame; image: string }) {
  const touch = useRef<Touch | null>(null);
  const swipe = useRef({ dx: 0, dy: 0, timer: 0 });
  const at = (e: { clientX: number; clientY: number; currentTarget: Element }) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height, scale: (f.w ?? r.width) / r.width };
  };
  const scroll = (p: { x: number; y: number }, dx: number, dy: number) => {
    const s = swipe.current;
    s.dx += dx;
    s.dy += dy;
    s.timer ||= window.setTimeout(() => {
      void act({ do: "scroll", x: p.x, y: p.y, dx: s.dx, dy: s.dy });
      swipe.current = { dx: 0, dy: 0, timer: 0 };
    }, 80);
  };
  const end = (e: React.PointerEvent, cancel: boolean) => {
    const g = touch.current;
    touch.current = null;
    if (!g) return;
    clearTimeout(g.timer);
    const p = at(e);
    if (g.held) void act({ do: "hold", down: false, x: p.x, y: p.y });
    else if (!g.moved && !cancel) void act({ do: "tap", x: p.x, y: p.y });
  };
  return (
    <img className="bw-img" src={"data:image/jpeg;base64," + image} alt={t("The page in the company's browser")} draggable={false}
      onContextMenu={(e) => e.preventDefault()}
      onWheel={(e) => scroll(at(e), e.deltaX, e.deltaY)}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        const p = at(e);
        const g: Touch = { x: e.clientX, y: e.clientY, lastX: e.clientX, lastY: e.clientY, moved: false, held: false, timer: setTimeout(() => {
          g.held = true;
          void act({ do: "hold", down: true, x: p.x, y: p.y });
        }, 600) };
        touch.current = g;
      }}
      onPointerMove={(e) => {
        const g = touch.current;
        if (!g || g.held) return;
        if (!g.moved && Math.hypot(e.clientX - g.x, e.clientY - g.y) < 9) return;
        g.moved = true;
        clearTimeout(g.timer);
        const p = at(e);
        scroll(p, (g.lastX - e.clientX) * p.scale, (g.lastY - e.clientY) * p.scale);
        [g.lastX, g.lastY] = [e.clientX, e.clientY];
      }}
      onPointerUp={(e) => end(e, false)} onPointerCancel={(e) => end(e, true)} />
  );
}

/** The company's browser over the whole screen. */
export function BrowserPane() {
  const { browser, openBrowser, refresh } = useUi();
  const [f, setF] = useState<BrowserFrame | null>(null);
  const [image, setImage] = useState("");
  const [state, setState] = useState<"opening" | "open" | "closed">("opening");
  const [wide, setWide] = useState(false);
  const [text, setText] = useState("");
  const [hidden, setHidden] = useState(false);
  const [address, setAddress] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<{ height: number; top: number } | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const run = useRef(0);
  const request = browser?.request;
  const page = browser?.page;

  const size = useCallback((big: boolean) => {
    const r = area.current?.getBoundingClientRect();
    const [w, h] = [r?.width || 390, r?.height || 600];
    return big && w < WIDE ? { w: WIDE, h: (WIDE * h) / w } : { w, h };
  }, []);

  const open = useCallback(async () => {
    const mine = ++run.current;
    setState("opening");
    setImage("");
    const ok = await act({ do: "open", ...size(false), ...(page ? { url: page } : {}) });
    if (mine !== run.current) return;
    setWide(false);
    if (!ok) return setState("closed");
    setState("open");
    let after = 0;
    while (mine === run.current) {
      try {
        const r = await browserFrame(after);
        if (mine !== run.current) return;
        if (!r.open) return setState("closed");
        after = r.v ?? after;
        setF(r);
        if (r.image) setImage(r.image);
      } catch {
        await new Promise((go) => setTimeout(go, 1500)); // the phone was away for a moment
      }
    }
  }, [page, size]);

  useEffect(() => {
    void open();
    const turns = run;
    // the phone's keyboard covers the lower part of a page: the pane takes the part that stays visible
    const vv = window.visualViewport;
    const fit = () => vv && setView({ height: vv.height, top: vv.offsetTop });
    vv?.addEventListener("resize", fit);
    vv?.addEventListener("scroll", fit);
    document.body.style.overflow = "hidden";
    return () => {
      turns.current++;
      vv?.removeEventListener("resize", fit);
      vv?.removeEventListener("scroll", fit);
      document.body.style.overflow = "";
    };
  }, [open]);

  const leave = async (how: "close" | "decline") => {
    setBusy(true);
    run.current++;
    if (how === "decline") await act({ do: "close" });
    const ok = await act({ do: how, ...(request ? { request } : {}) });
    setBusy(false);
    if (ok || !request) openBrowser(null);
    else void open();
    void refresh();
  };
  const type = () => {
    if (!text) return;
    void act({ do: "text", text });
    setText("");
  };
  const shown = state === "open" && f;
  return (
    <div className="bw" role="dialog" aria-modal="true" aria-label={t("The company's browser")} style={view ? { height: view.height, top: view.top, bottom: "auto" } : undefined}>
      <header className="bw-head">
        <button className="round" aria-label={t("Back")} disabled={!shown} onClick={() => void act({ do: "back" })}><Icon d={ICONS.back} /></button>
        {address === null ? (
          <button className="bw-host" disabled={!shown} onClick={() => setAddress(f?.url ?? "")}><bdi>{(shown && f.url ? (f.url.startsWith("http:") ? "http://" : "") + f.host : "") || t("Enter an address")}</bdi></button>
        ) : (
          <form className="bw-go" onSubmit={(e) => { e.preventDefault(); void act({ do: "go", url: address }); setAddress(null); }}>
            <input autoFocus value={address} aria-label={t("Address")} inputMode="url" autoCapitalize="off" autoComplete="off" spellCheck={false}
              onFocus={(e) => e.target.select()} onBlur={() => setAddress(null)} onChange={(e) => setAddress(e.target.value)} />
          </form>
        )}
        <button className="pillbtn pri" disabled={busy} onClick={() => void leave("close")}>{busy ? t("Saving …") : t(request ? "Hand back" : "Finish")}</button>
      </header>
      {browser?.reason && (
        <div className="bw-why"><span>{browser.from ? browser.from + ": " : ""}{browser.reason}</span>
          <button className="textbtn" disabled={busy} onClick={() => void leave("decline")}>{t("Not possible")}</button></div>
      )}
      <div className="bw-area" ref={area}>
        {shown && image ? <Screen f={f} image={image} /> : state === "closed" ? (
          <div className="bw-note"><p>{t("The browser is closed.")}</p>
            <button className="pillbtn pri lg" onClick={() => void open()}>{t("Open again")}</button>
            <button className="textbtn" onClick={() => openBrowser(null)}>{t("Close")}</button></div>
        ) : <div className="bw-note"><p>{t("The browser is opening …")}</p></div>}
        {shown && f.dialog && (
          <div className="bw-ask" role="alertdialog" aria-label={t("The page asks")}>
            <p>{f.dialog.text || t("Leave this page?")}</p>
            <div className="row">
              {f.dialog.kind !== "alert" && <button className="pillbtn lg" onClick={() => void act({ do: "dialog", ok: false })}>{t("Cancel")}</button>}
              <button className="pillbtn pri lg" onClick={() => void act({ do: "dialog", ok: true })}>{t("OK")}</button>
            </div>
          </div>
        )}
        {saving && <div className="bw-ask"><LoginForm site={f?.host} done={() => setSaving(false)} /></div>}
      </div>
      <footer className="bw-foot">
        {shown && f.problem && <p className="lbl warnt">{t(f.problem)}</p>}
        <div className="bw-keys">
          {shown && (f.fits ?? []).map((l) => <button key={l.id} className="pillbtn pri" onClick={() => void act({ do: "fill", id: l.id })}>{t("Fill in {name}", { name: l.user || l.site })}</button>)}
          {shown && (f.tabs ?? 1) > 1 && <button className="pillbtn" onClick={() => void act({ do: "closetab" })}>{t("Close tab")}</button>}
          <button className="pillbtn" disabled={!shown} onClick={() => setSaving(true)}>{t("Save a password")}</button>
          <span className="bw-pk">{t("Passkeys")}<Toggle on={Boolean(shown && f.passkeys)} disabled={!shown} label={t("Use passkeys from the vault")}
            onClick={() => void act({ do: "passkeys", on: !f?.passkeys })} /></span>
          {([["Tab", "Tab"], ["ArrowUp", "↑"], ["ArrowDown", "↓"], ["Escape", "Esc"]] as const).map(([key, name]) => (
            <button key={key} className="pillbtn" aria-label={key} disabled={!shown} onClick={() => void act({ do: "key", key })}>{name}</button>
          ))}
          <button className="pillbtn" aria-pressed={wide} disabled={!shown} onClick={() => { setWide(!wide); void act({ do: "size", ...size(!wide) }); }}>{t(wide ? "Phone" : "Desktop")}</button>
          <button className="pillbtn" disabled={!shown} onClick={() => void act({ do: "reload" })}>{t("Reload")}</button>
        </div>
        {shown && f.passkeys && <p className="lbl">{t("Passkeys are on. If the site does not offer them, reload the page.")}</p>}
        <form className="bw-type" autoComplete="off" onSubmit={(e) => { e.preventDefault(); if (text) type(); else void act({ do: "key", key: "Enter" }); }}>
          <input type={hidden ? "password" : "text"} value={text} disabled={!shown} placeholder={t("Tap a field, type here")} aria-label={t("Text for the page")}
            autoCapitalize="off" autoCorrect="off" autoComplete={hidden ? "new-password" : "off"} spellCheck={false} onChange={(e) => setText(e.target.value)} />
          <button type="button" className={"round" + (hidden ? " on" : "")} aria-pressed={hidden} aria-label={t("Hide what I type")} onClick={() => setHidden(!hidden)}><Icon d={ICONS.eye} /></button>
          <button type="button" className="pillbtn lg" aria-label={t("Delete a character")} disabled={!shown} onClick={() => void act({ do: "key", key: "Backspace" })}>⌫</button>
          <button type="submit" className="pillbtn pri lg" disabled={!shown}>{text ? t("Type") : "Enter"}</button>
        </form>
      </footer>
    </div>
  );
}
