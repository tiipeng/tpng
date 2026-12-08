import type { Connection, ConnectionsView } from "./types.js";

/**
 * What the team still needs connected for its work, for the card on Today: a social account when someone posts and no
 * account is connected, a mailbox when someone answers mail and no mailbox is signed in. Per need who it is for and the
 * connections that would fill it.
 */
export interface Need { kind: "social" | "mail"; names: string[]; ways: Connection[] }

/**
 * lead: the AI employee's name, who does the work itself when no role has the field. With the jobs the founder chose the
 * lead needs only what its own job needs: whoever answers mails was once asked for Instagram and for no mailbox.
 */
export function needsToConnect(v: ConnectionsView, lead: string | null): Need[] {
  const out: Need[] = [];
  const using = (cs: Connection[]): string[] => [...new Set(cs.flatMap((c) => c.people.filter((p) => p.on).map((p) => p.name)))];
  const social = v.connections.filter((c) => c.group === "social");
  const instagram = social.find((c) => c.id === "social-instagram");
  if (instagram && !social.some((c) => c.state === "on")) {
    const names = using([instagram]);
    if (!names.length && lead && (!v.jobs || v.jobs[0] === "social")) names.push(lead);
    if (names.length) out.push({ kind: "social", names, ways: [instagram] });
  }
  const mailboxes = v.connections.filter((c) => c.group === "mail" && (c.connect?.kind === "signin" || c.connect?.kind === "mailbox"));
  if (mailboxes.length && !mailboxes.some((c) => c.state === "on")) {
    const names = using(mailboxes);
    if (lead && v.jobs && v.jobs[0] !== "social") names.unshift(lead);
    if (names.length) out.push({ kind: "mail", names, ways: mailboxes });
  }
  return out;
}
