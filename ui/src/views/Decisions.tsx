import { useEffect, useState } from "react";
import { foldersOf, send, shrinkImage, type FolderList } from "../api.js";
import { t, tLines } from "../i18n.js";
import { Avatar, Icon, ICONS, LongText, Picture, RichText, Segmented } from "../parts.js";
import { standstill, useUi, type Sheet } from "../state.js";
import { keepOwnWords, leftWords, ownWords, type OwnWords } from "../own-words.js";
import type { Board, DecidedMail, ForYou, Idea, Situation } from "../types.js";

// What waits for the founder, wherever it shows: tasks only a human can do, approvals, new ideas to run or discard,
// and the board's proposals. Home shows all of it under "Needs you"; Work shows the ideas again beside the projects.

/** How many things wait for the founder: the sidebar's and the tab bar's badge. */
export const needsYou = (L: Situation): number =>
  L.for_you.length + (L.ideas ?? []).filter((i) => i.status === "new").length + (L.board?.open ? 1 : 0);

/** "1 working now", "3 working now". */
export const working = (n: number): string => (n === 1 ? t("1 working now") : t("{n} working now", { n }));

/** The founder brings a project in: a new one, or an existing folder on the company's computer. The CEO assesses it first. */
export function ProjectSheet() {
  const { sheet, setSheet, post, situation } = useUi();
  // the folder browser: HQ often runs on another device, whose own file picker cannot see the company's computer
  const [browse, setBrowse] = useState<FolderList | null>(null);
  const go = async (p?: string) => setBrowse(await foldersOf(p));
  if (!sheet || sheet.kind !== "project") return null;
  const folders = situation.project_folders ?? [];
  const sh = sheet;
  return (
    <form className="sheet card" onSubmit={async (e) => {
      e.preventDefault();
      if (await post("/project", { title: sh.title, text: sh.text, folder: sh.existing ? sh.folder : null })) setSheet((now) => now === sh ? null : now);
    }}>
      <Segmented options={[["new", "New project"], ["existing", "Existing project"]]} value={sh.existing ? "existing" : "new"}
        put={(v) => setSheet({ ...sh, existing: v === "existing" })} />
      <label className="vh" htmlFor="projecttitle">{t("Name")}</label>
      <input type="text" id="projecttitle" placeholder={t("Name of the project")} maxLength={120} value={sh.title}
        onChange={(e) => setSheet({ ...sh, title: e.target.value })} />
      {sh.existing && <>
        <label className="vh" htmlFor="projectfolder">{t("Folder")}</label>
        <div className="pickrow">
          <input type="text" id="projectfolder" list="projectfolders" placeholder={t("Folder on the company's computer, for example my-app")}
            value={sh.folder} onChange={(e) => setSheet({ ...sh, folder: e.target.value })} />
          <button type="button" className="pillbtn lg" aria-expanded={Boolean(browse)}
            onClick={() => (browse ? setBrowse(null) : go(sh.folder.startsWith("/") ? sh.folder : undefined))}>
            <Icon d={ICONS.folder} />{t("Browse")}
          </button>
        </div>
        <datalist id="projectfolders">{folders.map((f) => <option key={f} value={f} />)}</datalist>
        {browse && (
          <div className="picker">
            <div className="pickhead">
              {browse.parent && (
                <button type="button" className="round" aria-label={t("Up")} onClick={() => go(browse.parent ?? undefined)}><Icon d={ICONS.back} /></button>
              )}
              <span className="pickpath" title={browse.path}>{browse.path.length > 56 ? "…" + browse.path.slice(-55) : browse.path}</span>
              <button type="button" className="pillbtn pri" disabled={!browse.allowed}
                onClick={() => { setSheet({ ...sh, folder: browse.path }); setBrowse(null); }}>{t("Choose this folder")}</button>
            </div>
            <div className="picklist">
              {browse.folders.length ? browse.folders.map((f) => (
                <button type="button" key={f.path} className={"pickitem" + (f.allowed ? "" : " off")} onClick={() => go(f.path)}>
                  <Icon d={ICONS.folder} /><span>{f.name}</span><Icon d={ICONS.chevron} className="ic go" />
                </button>
              )) : <p className="lbl pickempty">{t("No folders here")}</p>}
            </div>
            {!browse.allowed && browse.parent && <p className="lbl pickempty">{t("This folder cannot be a project: pick one inside your home folder, outside the company.")}</p>}
          </div>
        )}
      </>}
      <label className="vh" htmlFor="projecttext">{t("What it is")}</label>
      <textarea id="projecttext" placeholder={sh.existing ? t("What it is and what you want from it") : t("What it should be, for whom, why now")}
        value={sh.text} onChange={(e) => setSheet({ ...sh, text: e.target.value })} />
      <div className="row">
        <span className="lbl" style={{ flex: 1 }}>{t("The CEO assesses it first; then you decide with Run.")}</span>
        <button type="button" className="pillbtn" onClick={() => setSheet(null)}>{t("Cancel")}</button>
        <button type="submit" className="pillbtn pri">{t("Add")}</button>
      </div>
    </form>
  );
}

const IDEA_STATUS: Record<string, string> = { new: "new", waiting: "waiting for engineering", started: "being built" };
const IDEA_FACTS: [keyof Idea, string][] = [["who_pays", "Who pays"], ["smallest_test", "Smallest test"], ["expected_revenue", "Expected revenue"]];
const IDEA_MORE: [keyof Idea, string][] = [["why_now", "Why now"], ["risks", "Risks"]];

/** An idea: what it is, the CEO's view, who pays and the smallest test; a new one with Run and Discard. */
export function IdeaCard({ i }: { i: Idea }) {
  const { situation: L, post, open, toggleOpen } = useUi();
  const decide = (value: string) => post("/setting", { what: "idea", id: i.id, value });
  const more = IDEA_MORE.filter(([k]) => i[k]);
  const key = "idea" + i.id;
  const ceo = L.team.find((p) => p.id === "ceo");
  return (
    <article className={"need idea" + (i.status === "new" ? "" : " quiet")}>
      <div className="needtop">
        <span className={"tag2 " + (i.status === "new" ? "you" : "")}>{i.status === "new" ? t("Needs you") : t(IDEA_STATUS[i.status] ?? i.status)}</span>
        <span className="lbl">{[i.from === "you" ? t("from you") : i.from === "ceo" ? t("from the CEO") : t("from the team"), i.existing ? t("existing project") : ""]
          .filter(Boolean).join(" · ") + " · " + i.t + (i.project ? " · " + i.project : "")}</span>
      </div>
      <h3 className="needh">{i.title}</h3>
      <div className="needtext"><LongText text={i.idea} title={i.title} lines={3} /></div>
      {IDEA_FACTS.some(([k]) => i[k]) && (
        <div className="facts">
          {IDEA_FACTS.filter(([k]) => i[k]).map(([k, label]) => (
            <div className="fact" key={k}><span className="lbl">{t(label)}</span><span><RichText text={String(i[k])} /></span></div>
          ))}
        </div>
      )}
      <div className="ceosays">
        {ceo && <Avatar p={{ ...ceo, working: false }} small />}
        <div className="ltextwrap"><LongText text={(i.ceo_note === "My own proposal." ? t(i.ceo_note) : i.ceo_note) || (i.status === "new" ? t("Assessment follows.") : t("No assessment."))}
          title={t("CEO on {title}", { title: i.title })} lines={3} /></div>
      </div>
      {(more.length > 0 || i.evidence_links) && (
        <button className="textbtn" aria-expanded={Boolean(open[key])} onClick={() => toggleOpen(key)}>{open[key] ? t("Less") : t("Why now, risks and evidence")}</button>
      )}
      {open[key] && (
        <dl className="ifields">
          {more.map(([k, label]) => <div key={k}><dt>{t(label)}</dt><dd><RichText text={String(i[k])} /></dd></div>)}
          {i.evidence_links && <div><dt>{t("Evidence")}</dt><dd><ul className="evlist">{i.evidence_links.split(/\s+·\s+|\n+/).filter((e) => e.trim())
            .map((e, n) => <li key={n}><RichText text={e.replace(/^[-*]\s*/, "")} /></li>)}</ul></dd></div>}
        </dl>
      )}
      {i.status === "new" && (
        <div className="needbtns">
          <button className="pillbtn pri lg" onClick={() => void decide("run")}>{i.existing ? t("Take in") : t("Run it")}</button>
          <button className="pillbtn lg" onClick={() => void decide("drop")}>{t("Discard")}</button>
        </div>
      )}
    </article>
  );
}

/** Older HQs have no key. Keep an unversioned draft with the visible request it was written for. */
const cardOf = (f: ForYou): string => f.answerKey ?? f.task ?? JSON.stringify([f.title, f.since, f.version ? null : f.parts]);

/** A changed card can be reviewed only if its destination is still unambiguous. */
const answeredCard = (all: ForYou[], sheet: Sheet | null): ForYou | undefined => {
  if (sheet?.kind !== "done") return undefined;
  const named = all.filter((f) => !f.approval && !f.browser && cardOf(f) === sheet.id);
  const same = named.filter((f) => f.version === sheet.version);
  const found = same.length === 1 ? same[0] : named.length === 1 ? named[0] : undefined;
  // An older HQ may reuse a task number even if somebody else will read the answer.
  return found && "to" in sheet && (found.to ?? found.from) !== sheet.to ? undefined : found;
};

/** The answer to a request for the founder: a text, an image, done or not possible. */
function DoneSheet({ f }: { f: ForYou }) {
  const { sheet, setSheet, post, setOtherAnswers } = useUi();
  if (!sheet || sheet.kind !== "done") return null;
  const sh = sheet;
  // the page refreshes by itself: what the founder read before they wrote counts, not what the card says by now
  const changed = Boolean(sh.version && f.version && sh.version !== f.version);
  const finish = async (how: "done" | "no" | "question") => {
    if (changed) return;
    const base = { title: f.title, since: f.since, version: sh.version, text: sh.text, ...(f.task ? { task: f.task } : {}) };
    const data = how === "no" ? { ...base, no: true } : how === "question" ? { ...base, question: true } : { ...base, image: sh.image };
    if (await post("/done", { ...data, image: sh.image })) {
      setSheet((now) => now === sh ? null : now);
      setOtherAnswers((others) => others.filter((a) => a !== sh));
    }
  };
  const to = f.to ?? f.from ?? t("the CEO");
  return (
    <form className="sheet inline" onSubmit={(e) => { e.preventDefault(); void finish("done"); }}>
      <label className="vh" htmlFor="reply">{t("Answer to {to}", { to })}</label>
      <textarea id="reply" autoFocus placeholder={t("For {to}: a code, why it is not possible, or your question", { to })} value={sh.text}
        onChange={(e) => setSheet({ ...sh, text: e.target.value })} />
      <div className="row">
        {sh.image && <img src={sh.image} alt={t("Attached image")} />}
        <span className="pillbtn filebtn">
          {sh.image ? t("Other image") : t("Attach image")}
          <input type="file" accept="image/*" aria-label={t("Attach image")} onChange={async (e) => {
            const d = e.target.files?.[0];
            if (!d) return;
            const selection = Symbol(); // The founder can choose again, keep typing or close this draft while the image shrinks.
            setSheet({ ...sh, selection });
            const image = await shrinkImage(d);
            setSheet((now) => now?.kind === "done" && now.selection === selection ? { ...now, image } : now);
            setOtherAnswers((others) => others.map((a) => a.selection === selection ? { ...a, image } : a));
          }} />
        </span>
        <span className="sp" />
        <button type="button" className="pillbtn" onClick={() => setSheet(null)}>{t("Cancel")}</button>
      </div>
      {changed ? (
        <div className="row answers">
          <p className="needtext" role="status">{t("This changed while you were answering. Check it again above; your text is still here.")}</p>
          <button type="button" className="pillbtn pri" onClick={() => setSheet({ ...sh, version: f.version })}>{t("I have checked it")}</button>
        </div>
      ) : <div className="row answers">
        <button type="button" className="pillbtn" disabled={!sh.text.trim()} title={t("The task stays open")}
          onClick={() => void finish("question")}>{t("Ask {to}", { to })}</button>
        <button type="button" className="pillbtn danger" onClick={() => void finish("no")}>{t("Not possible")}</button>
        <button type="submit" className="pillbtn pri">{t("Done")}</button>
      </div>}
      <p className="lbl">{t("Ask {to} keeps the task open; Not possible and Done close it. A text is optional for both.", { to })}</p>
    </form>
  );
}

/** What the founder has to do, in the order it is needed: the steps first, then the link, what is prepared and why. */
function ForYouDetail({ f }: { f: ForYou }) {
  const part = Object.fromEntries(f.parts);
  const steps = (part.Steps ?? "").split("\n").map((x) => x.replace(/^\d+\.\s*/, "").trim()).filter(Boolean);
  const prepared = (part.Prepared ?? "").split("\n").map((x) => x.trim()).filter(Boolean);
  const rest = f.parts.filter(([k]) => !["Steps", "Prepared", "Link", "Why", "Done when", "From", ...(f.mail ? ["What"] : [])].includes(k));
  return (
    <div className="fdetail">
      {steps.length > 0 && (
        <div className="fblock">
          <small>{t("What you do")}</small>
          <ol className="fsteps">{steps.map((x, i) => <li key={i}><RichText text={x} /></li>)}</ol>
        </div>
      )}
      {part.Link && <a className="pillbtn pri flink" href={part.Link} target="_blank" rel="noopener noreferrer">{t("Open the page for it")}</a>}
      {!f.development && /keychain|schlüsselbund|project_secrets/i.test(f.parts.map(([, v]) => v).join(" ")) && (
        <button className="pillbtn flink" onClick={() => { location.hash = "settings/keys"; window.scrollTo(0, 0); }}>{t("Enter keys here")}</button>
      )}
      {prepared.length > 0 && (
        <div className="fblock">
          <small>{t("Already prepared for you")}</small>
          <ul className="fprep">{prepared.map((x, i) => <li key={i}><RichText text={x} /></li>)}</ul>
        </div>
      )}
      {part.Why && <div className="fblock"><small>{t("Why")}</small><p><RichText text={tLines(part.Why)} /></p></div>}
      {part["Done when"] && <div className="fblock"><small>{t("How it is checked afterwards")}</small><p><RichText text={part["Done when"]} /></p></div>}
      {rest.map(([k, v]) => <div className="fblock" key={k}><small>{t(k)}</small><p><RichText text={v} /></p></div>)}
      {part.From && <p className="lbl">{t("From") + " " + part.From}</p>}
    </div>
  );
}

/** A step in the company's browser: the founder does it right here in HQ. */
function BrowserItem({ f }: { f: ForYou }) {
  const { openBrowser, post } = useUi();
  return (
    <article className="need">
      <div className="needtop"><span className="tag2 you">{t("Needs you")}</span>
        <span className="lbl">{t("from {who}", { who: f.from ?? "" }) + " · " + t("since {date}", { date: f.since })}</span></div>
      <h3 className="needh">{f.title}</h3>
      <p className="needtext">{t("Do it here in the company's browser, then hand back.")}</p>
      <div className="needbtns">
        <button className="pillbtn pri lg" onClick={() => openBrowser({ request: f.browser, page: f.page, reason: f.title, from: f.from })}>{t("Open browser")}</button>
        <button className="pillbtn lg" onClick={() => void post("/browser", { do: "decline", request: f.browser })}>{t("Not possible")}</button>
      </div>
    </article>
  );
}

/** A task only the founder can do, or an action that waits for approval. */
export function ForYouItem({ f }: { f: ForYou }) {
  const { open, toggleOpen, sheet, setSheet, refresh, situation, otherAnswers = [], setOtherAnswers } = useUi();
  const answer = () => {
    const resume = otherAnswers.find((a) => answeredCard(situation.for_you, a) === f);
    const previous = sheet?.kind === "done" && (sheet.text.trim() || sheet.image || sheet.selection) ? [sheet] : [];
    if (resume || previous.length) setOtherAnswers((others) => [...others.filter((a) => a !== resume), ...previous]);
    setSheet(resume ?? { kind: "done", id: cardOf(f), version: f.version, title: f.title, to: f.to ?? f.from, text: "", image: null });
  };
  const approval = Boolean(f.approval);
  const key = approval ? "a" + f.approval : "f" + cardOf(f);
  const answering = answeredCard(situation.for_you, sheet) === f;
  const shown = Boolean(open[key]) || answering;
  // collapsed, the first step says what to do, not why
  const first = (Object.fromEntries(f.parts).Steps ?? "").split("\n")[0]?.replace(/^\d+\.\s*/, "").trim();
  // a mail's text as the founder changes it, null while it stays as written; and why not, while the founder is saying
  // no: whoever asked and the CEO read it
  const kept = f.mail && f.draft;
  const [own, setOwn] = useState<OwnWords>(() => ownWords(kept));
  const { text, no } = own;
  const write = (words: Partial<OwnWords>) => {
    setOwn({ ...own, ...words });
    if (kept) keepOwnWords(kept, { ...own, ...words });
  };
  const setText = (v: string | null) => write({ text: v });
  const setNo = (v: string | null) => write({ no: v });
  const [busy, setBusy] = useState(false);
  // HQ did not confirm the decision: where it stands is open until a newer situation says it
  const [unheard, setUnheard] = useState(false);
  useEffect(() => setUnheard(false), [situation]);
  const locked = busy || unheard; // it may have gone out, so nothing is sent again until HQ says where it stands
  const decide = async (ok: boolean) => {
    setBusy(true);
    const heard = await send("/approval", { id: f.approval, draft: f.draft, ok, ...(ok && text?.trim() ? { text } : !ok && no?.trim() ? { text: no.trim() } : {}) });
    // before HQ's next word: then the card is gone, and what was used must not show as still kept
    if (heard && kept) keepOwnWords(kept, null);
    setUnheard(!heard);
    await refresh();
    setBusy(heard); // once decided, a card that is still here only waits for that word
  };
  return (
    <article className="need">
      <div className="needtop">
        <span className="tag2 you">{approval ? t("Approval") : f.development ? t("About tpng") : t("Needs you")}</span>
        <span className="lbl">{(f.from ? t("from {who}", { who: f.from }) + " · " : "") + (f.since ? t("since {date}", { date: f.since }) : "")}</span>
      </div>
      <h3 className="needh">{f.action && f.from ? `${f.from}: ${t(f.action)}` : f.title}</h3>
      {f.image && <img className="needimg" src={f.image} alt="" loading="lazy" />}
      {f.video && <video className="needimg" src={f.video} controls playsInline preload="metadata" aria-label={t("Video of the post")} />}
      {f.mail ? (
        <div className="needmail">
          <p className="lbl">{t("Recipient: {to}", { to: f.mail.to })}</p>
          <b>{f.mail.subject}</b>
          {text === null ? <p className="needbody">{f.mail.text}</p>
            : <textarea autoFocus readOnly={busy} aria-label={t("Text of the mail")} value={text} rows={Math.min(18, text.split("\n").length + 4)} onChange={(e) => setText(e.target.value)} />}
          {f.mail.files.map((name, n) => <a key={n} className="pillbtn" href={`/approvalfile/${f.approval}/${n}`} target="_blank" rel="noopener">{name}</a>)}
        </div>
      ) : <p className="needtext">{first ? t("Your step: {step}", { step: first }) : f.short}</p>}
      {f.development && <p className="lbl">{t("The company needs a change in tpng itself. Pass it on to whoever looks after tpng, and answer once it is done.")}</p>}
      {unheard && <p className="needtext" role="status">{t("Your decision is not confirmed yet. Where it stands shows here once HQ answers.")}</p>}
      {shown && <ForYouDetail f={f} />}
      {answering && <DoneSheet f={f} />}
      {approval && no !== null && (
        <div className="needno">
          <label className="vh" htmlFor={"no" + f.approval}>{t("Why not?")}</label>
          <textarea id={"no" + f.approval} autoFocus readOnly={busy} rows={3} value={no} onChange={(e) => setNo(e.target.value)}
            placeholder={t("Why not, or what instead? Optional; {name} and the CEO read it.", { name: f.from ?? t("the team") })} />
          <div className="needbtns">
            <button className="pillbtn pri lg" disabled={locked} onClick={() => void decide(false)}>{t("Do not allow")}</button>
            <button className="pillbtn lg" disabled={busy} onClick={() => setNo(null)}>{t("Cancel")}</button>
          </div>
        </div>
      )}
      {!answering && no === null && (
        <div className="needbtns">
          {approval ? <>
            <button className="pillbtn pri lg" disabled={locked || text?.trim() === ""} onClick={() => void decide(true)}>{f.mail ? t(busy ? "Being sent …" : "Send") : t("Allow")}</button>
            {f.mail && <button className="pillbtn lg" disabled={busy} onClick={() => setText(text === null ? f.mail!.text : null)}>{text === null ? t("Change") : t("Cancel")}</button>}
            <button className="pillbtn lg" disabled={busy} onClick={() => setNo("")}>{t("No")}</button>
          </> : <button className="pillbtn pri lg" onClick={answer}>{t("Answer")}</button>}
          <button className="textbtn" aria-expanded={shown} onClick={() => toggleOpen(key)}>{shown ? t("Less") : f.development || f.mail ? t("Details") : t("Steps and details")}</button>
        </div>
      )}
    </article>
  );
}

/** The board's report stays with the founder until every proposal went to the CEO or the report is marked as read. */
export function BoardPoint({ b }: { b: Board }) {
  const { board, setBoard, post, showText } = useUi();
  // only "read", no "no": the CEO has the report itself and decides what to act on
  const markRead = () => post("/message", { text: `Board report of ${b.date} read. You decide yourself what to act on.` });
  return (
    <article className="need">
      <div className="needtop"><span className="tag2">{t("Proposals from the board")}</span><span className="lbl">{b.date}</span></div>
      <p className="needtext">{b.sentence}</p>
      {board && (
        <ol className="bprops">
          {b.proposals.map((v) => (
            <li key={v.text}>
              <p className="bwhat">{v.text}</p>
              {v.why && <p className="lbl bwhy">{v.why}</p>}
              {v.continue ? <span className="lbl">{t("passed to the CEO")}</span>
                : <button className="pillbtn" onClick={() => post("/message", { text: "Proposal from the board, please look at it: " + v.text })}>{t("To the CEO")}</button>}
            </li>
          ))}
        </ol>
      )}
      <div className="needbtns">
        <button className="pillbtn lg" aria-expanded={board} onClick={() => setBoard(!board)}>
          {board ? t("Less") : b.proposals.length === 1 ? t("View 1 proposal") : t("View {n} proposals", { n: b.proposals.length })}</button>
        <button className="pillbtn lg" onClick={() => void markRead()}>{t("Read")}</button>
        {board && <button className="textbtn" onClick={() => showText(t("Board report of {date}", { date: b.date }), b.text)}>{t("Whole report")}</button>}
      </div>
    </article>
  );
}

const MAIL_STATE: Record<DecidedMail["state"], [string, string]> = { sending: ["Sending started", ""], sent: ["Sent", "ok"], failed: ["Not sent", "warn"],
  unsure: ["Send status unknown", "warn"], refused: ["Not allowed", ""] };

/** What became of the mails the founder decided about, on every device; and what this one wrote that is still here. */
function DecidedMails({ mails }: { mails: DecidedMail[] }) {
  const [, drop] = useState(0);
  return (
    <article className="need quiet">
      <h3 className="needh">{t("Mails you decided")}</h3>
      {mails.map((m) => (
        <div className="upd2" key={m.draft}>
          <div className="needtop"><span className={"tag2 " + MAIL_STATE[m.state][1]}>{t(MAIL_STATE[m.state][0])}</span><span className="lbl">{m.t + " · " + m.to}</span></div>
          <b>{m.subject}</b>
          {m.text === null ? <p className="needtext">{t("You changed the text. HQ has not kept that version, so it is not shown here.")}</p>
            : <LongText text={m.text} title={m.subject} lines={3} />}
          {m.state === "unsure" && <p className="needtext">{t("HQ has no confirmation, so it may have gone out. Look in your sent mail.")}</p>}
          {m.why && <p className="needtext">{t("Why") + ": " + t(m.why)}</p>}
          {(m.state === "unsure" || m.state === "failed") && <p className="lbl">{t("{name} knows about it.", { name: m.from })}</p>}
          {leftWords(m).map(({ words, unused }) => (
            <div className="needmail" key={words}>
              <p className="lbl">{t(unused ? "Not used, kept on this device:" : "Kept on this device. Whether it was used is not known here:")}</p>
              <p className="needbody">{words}</p>
              <button className="textbtn" onClick={() => { keepOwnWords(m.draft, null); drop((n) => n + 1); }}>{t("Discard")}</button>
            </div>
          ))}
        </div>
      ))}
    </article>
  );
}

/** The founder was still writing when the card went: answered in another tab, or taken back. Their words stay to be read. */
function LeftAnswer() {
  const { situation, sheet: open, setSheet, otherAnswers = [], setOtherAnswers } = useUi();
  const answers = open?.kind === "done" ? [open, ...otherAnswers] : otherAnswers;
  return answers.filter((a) => (a.text.trim() || a.image) && !answeredCard(situation.for_you, a)).map((sheet) => (
    <article className="need quiet" key={JSON.stringify([sheet.id, sheet.version, sheet.to])}>
      <p className="lbl" role="status">{t("This card is no longer open. What you wrote there:")}</p>
      {sheet.title && <p className="lbl">{t("Answer to {to}", { to: sheet.to ?? t("the CEO") })}</p>}
      {sheet.title && <b>{sheet.title}</b>}
      <p className="needbody">{sheet.text}</p>
      {sheet.image && <img className="needimg" src={sheet.image} alt={t("Attached image")} />}
      <button className="textbtn" onClick={() => sheet === open ? setSheet(null)
        : setOtherAnswers((others) => others.filter((a) => a !== sheet))}>{t("Discard")}</button>
    </article>
  ));
}

/** Everything that waits for the founder, or the calm "nothing" when there is nothing. */
export function NeedsList() {
  const { situation: L } = useUi();
  const ideas = (L.ideas ?? []).filter((i) => i.status === "new");
  const boardOpen = Boolean(L.board?.open);
  const decided = L.decided_mails?.length ? <DecidedMails mails={L.decided_mails} /> : null;
  // a mail on its way or not gone out is not "all done"
  const settled = (L.decided_mails ?? []).every((m) => m.state === "sent" || m.state === "refused");
  const halt = standstill(L);
  if (!L.for_you.length && !ideas.length && !boardOpen) {
    return (
      <div className="needs">
      {settled && <div className="allclear">
        <Picture src="/images/desk.jpg" alt="" />
        <div><b>{t("Nothing needs you")}</b><p className="lbl">{halt ? t(halt)
          : L.paused ? t("Company paused") : t("All done. The company keeps working without you.")}</p></div>
        <Icon d={ICONS.check} className="ic okic" />
      </div>}
      <LeftAnswer />
      {decided}
      </div>
    );
  }
  return (
    <div className="needs">
      {L.for_you.map((f) => (f.browser ? <BrowserItem key={f.browser} f={f} /> : <ForYouItem key={f.draft ?? cardOf(f)} f={f} />))}
      <LeftAnswer />
      {ideas.map((i) => <IdeaCard key={i.id} i={i} />)}
      {boardOpen && L.board && <BoardPoint b={L.board} />}
      {decided}
    </div>
  );
}
