import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { paths } from "./paths.js";

/**
 * Tells the company's state folder itself apart, not its path: a copy in its place is another one, also while HQ runs,
 * and HQ starting again changes nothing. Where a system knows no birth, Node gives 0 or the last change instead; then
 * the disk it is on counts. Null while the folder is missing.
 */
export function folderKey(): string | null {
  const s = statSync(paths.state, { bigint: true, throwIfNoEntry: false });
  if (!s) return null;
  const born = s.birthtimeNs !== 0n && s.birthtimeNs !== s.ctimeNs;
  return createHash("sha256").update([s.ino, born ? s.birthtimeNs : `on ${s.dev}`].join(" ")).digest("base64url");
}

/** Said when something the founder wrote or sent was meant for a folder that is not there any more. */
export const OTHER_FOLDER = "The company's folder was exchanged or is missing, so nothing was sent. Copy your text, then reload this page.";
/** Said when the folder was exchanged after something had already begun to go out. */
export const FOLDER_LEFT = "The company's folder was exchanged while this was on its way, so it may have gone out. Look in your sent mail before you send it again.";
/** The same for what is no mail: a post, the answer to a comment or the website. */
export const FOLDER_LEFT_ONLINE = "The company's folder was exchanged while this was on its way, so it may be online. Look there before you allow it again.";
