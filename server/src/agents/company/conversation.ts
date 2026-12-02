import type { Usage } from "@avs/runtimes";

/**
 * How long one conversation of the CEO or a role lasts. A resumed conversation sends its whole history again with every
 * model call, so a long one makes every step of every block expensive; a fresh one starts small and reads the agent's
 * files. When the calls of a block carried more than conversation_tokens on average (ceo.json for everyone, a role's
 * own value for that role, 0 for never), the conversation ends right after that block and the next one starts fresh.
 * A conversation grows several times over from one block to the next, so one more block in it would be the most
 * expensive of all; every agent is told from the start to keep in its files what it needs to carry on.
 */

export const DEFAULT_CONVERSATION_TOKENS = 80_000;

type Limits = { conversation_tokens?: number | null };
type Conversation = { thread?: string | null; tokens_total?: number; conversation_full?: number; conversation_last?: boolean };

/** The limit for an agent: its role's own value, else the company's, else the default; 0 means no limit. */
export function conversationLimit(company: Limits, role: Limits = {}): number {
  const v = role.conversation_tokens ?? company.conversation_tokens;
  return typeof v === "number" && Number.isFinite(v) ? Math.max(0, v) : DEFAULT_CONVERSATION_TOKENS;
}

/** The block's own input: Codex reports the conversation's totals, so the reading before the block is taken off. */
export function ownInput(usage: Usage | null | undefined, before: number | undefined): number {
  const total = usage?.input_tokens ?? 0;
  if (!usage?.cumulative) return total;
  return before !== undefined && total >= before ? total - before : total;
}

/** The standing note of every conversation: it may end after any block, so the files carry what matters. */
export const KEEP_FILES = "To keep every step small, a conversation ends once it has grown large, and the next one starts fresh "
  + "from your files alone. So at the end of every block, keep in your files what you need to carry on.";

/** At the start of a block: the note on how the last conversation ended, or null. */
export function lastBlockNote(st: Conversation, thread: string | null): string | null {
  const size = st.conversation_full;
  delete st.conversation_full;
  if (!size) {
    delete st.conversation_last;
    return null;
  }
  if (!thread) {
    delete st.conversation_last;
    return `Your previous conversation grew to about ${Math.round(size / 1000)}k tokens per step and was ended to keep every step small. `
      + "This one starts fresh: what you need is in your files.";
  }
  // a conversation marked full before conversations ended right away: it gets its last block as it was told
  st.conversation_last = true;
  return `This conversation has grown to about ${Math.round(size / 1000)}k tokens per step, and every step sends all of it `
    + "again. This is its last block: before you answer, write into your files what you need to carry on, because the next "
    + "block starts a fresh conversation that knows only your files.";
}

/**
 * At the end of a block, after its usage is counted: ends the conversation when its calls carried more than the limit on
 * average (and keeps the size for the next block's note), or when it was marked as its last block.
 */
export function afterBlock(st: Conversation, limit: number, own: number, calls: number | null | undefined): void {
  const end = () => {
    delete st.conversation_last;
    delete st.thread;
    delete st.tokens_total;
  };
  if (st.conversation_last) return end();
  if (limit > 0 && calls && calls > 0 && own / calls > limit) {
    st.conversation_full = Math.round(own / calls);
    end();
  }
}
