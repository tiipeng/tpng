import { z } from "zod";

// The shell's state in $AVS_HOME/state. Every schema keeps unknown keys: older installations carry fields the code
// no longer reads, and a rewrite must not drop them.

const iso = z.string();
const notes = z.array(z.string());

/** One line of a unit's or the CEO's inbox and of channel.jsonl. */
export const channelMessage = z.looseObject({ time: iso, source: z.string(), to: z.string(), text: z.string(),
  wake: z.boolean().optional() });
export type ChannelMessage = z.infer<typeof channelMessage>;

export const dayCounts = z.looseObject({
  day: z.string(),
  blocks: z.number().optional(),
  minutes: z.number().optional(),
  tokens: z.number().optional(),
  linkedin: z.number().optional(),
  limit: z.boolean().optional(),
  reserve: z.boolean().optional(),
});
export type DayCounts = z.infer<typeof dayCounts>;

export const runningBlock = z.looseObject({
  id: z.string(),
  pid: z.number(),
  start: iso,
  occasion: z.string().optional(),
  messages: z.array(channelMessage).optional(),
});

const sharedAgentState = {
  thread: z.string().nullable().optional(),
  notes: notes.optional(),
  continue: z.boolean().optional(),
  next_due: iso.optional(),
  retry_after: iso.optional(),
  stopped: z.string().optional(),
  errors: z.number().optional(),
  idle: z.number().optional(),
  day: dayCounts.optional(),
  block: runningBlock.optional(),
  conversation_mark: z.string().nullable().optional(),
  last_report_day: z.string().optional(),
  tokens_total: z.number().optional(),
  /** Tokens per model call of the block that found the conversation too large; the next block is its last. */
  conversation_full: z.number().optional(),
  /** The running block is its conversation's last; the block after it starts fresh. */
  conversation_last: z.boolean().optional(),
  /** When the agent's last block ended. */
  last_end: iso.optional(),
  /** The last block was a wake-up call that ended waiting: the company's activity level does not wake it again early. */
  rested: z.boolean().optional(),
};

export const unitState = z.looseObject({
  ...sharedAgentState,
  results: z.number().optional(),
  orders_done: z.number().optional(),
  order_open: z.boolean().optional(),
  order_since: iso.optional(),
  /** What is left of the open order cannot be done before this time; the unit named it, and the shell wakes it then. */
  order_due: iso.optional(),
  /** Wake-up calls in a row that brought nothing: each one lengthens the pause to the next. */
  empty_wakes: z.number().optional(),
  /** The unit said nothing it can do moves its work: no wake-up call until something new wakes it. */
  asleep: z.boolean().optional(),
  mailbox_until: iso.optional(),
  due_woken: z.string().optional(),
  braked: z.boolean().optional(),
  review: z.unknown().optional(),
  watchdog: z.string().optional(),
});
export type UnitState = z.infer<typeof unitState>;

export const ceoState = z.looseObject({
  ...sharedAgentState,
  last_block: iso.optional(),
  channel_until: iso.optional(),
  tour_until: iso.optional(),
  company_introduced: z.boolean().optional(),
  company_inbox: z.array(channelMessage).optional(),
  exchange: z.array(z.string()).optional(),
  night_until: iso.optional(),
  situation_report: z.record(z.string(), z.string()).optional(),
  challenged: z.string().optional(),
  week_planned: iso.optional(),
  goals_checked: z.string().optional(),
  /** When the CEO last named the brake on a deadline at risk. */
  brake_at: iso.optional(),
});
export type CeoState = z.infer<typeof ceoState>;

export const unitOrder = z.looseObject({
  text: z.string(),
  since: iso,
  new: z.boolean().optional(),
  source: z.string().optional(),
  report_to: z.string().nullable().optional(),
  buildplan: z.boolean().optional(),
  plan_for: z.string().optional(),
  acceptance: z.boolean().optional(),
  project: z.string().optional(),
  /** The project this order serves (its name or "company"); its rank decides whether it waits behind an open order. */
  serves: z.string().optional(),
});
/** An order file is empty ({}) when the unit has never had an order. */
export const unitOrderFile = z.union([unitOrder, z.looseObject({})]);
export type UnitOrder = z.infer<typeof unitOrder>;

export const weeklyGoal = z.looseObject({ goal: z.string(), measured_by: z.string(), since: iso,
  /** "founder" when the founder set it in HQ; then the CEO does not replace it while it is current. */
  by: z.enum(["ceo", "founder"]).optional(),
  /** When the goals of the last week began, oldest first, the current one last. */
  history: z.array(iso).optional() });
export type WeeklyGoal = z.infer<typeof weeklyGoal>;

export const resultEntry = z.looseObject({ time: iso, what: z.string(), evidence: z.string() });
export const outsideEntry = z.looseObject({ time: iso, who: z.string(), text: z.string(),
  whom: z.string().optional(), euro: z.number().optional() });
export type OutsideEntry = z.infer<typeof outsideEntry>;

export const post = z.looseObject({
  platform: z.string(),
  text: z.string(),
  source: z.string(),
  status: z.string(),
  time: iso.optional(),
  image: z.string().nullable().optional(),
  video: z.string().nullable().optional(),
  made_with_ai: z.boolean().optional(),
  /** The founder is seen or heard in it: the post waits for their own yes, however free the company is. */
  shows_founder: z.boolean().optional(),
  wish: z.string().optional(),
  postiz_id: z.string().optional(),
  handed_over: iso.optional(),
  /** Approved and on its way to the platform since then; gone as soon as the shell hears how that ended. */
  sending: iso.optional(),
  link: z.string().nullable().optional(),
  /** An approved post goes online at this time (status "scheduled"). */
  at: iso.optional(),
});
export const posts = z.record(z.string(), post);
export type Post = z.infer<typeof post>;

export const access = z.looseObject({ kind: z.string(), value: z.string(), reason: z.string().optional(), since: iso.optional() });
export const accesses = z.record(z.string(), z.record(z.string(), access));
export type Access = z.infer<typeof access>;

export const pipelineEntry = z.looseObject({
  name: z.string(),
  source: z.string().optional(),
  contact_way: z.string().optional(),
  allowed_because: z.string().optional(),
  status: z.string(),
  next_step: z.string().nullable().optional(),
  due: z.string().nullable().optional(),
  evidence: z.string().nullable().optional(),
  highest: z.string().optional(),
  since: z.string().optional(),
  changed: z.string().optional(),
  history: z.array(z.looseObject({ day: z.string(), status: z.string(), note: z.string().nullable().optional() })).optional(),
});
export const pipeline = z.record(z.string(), pipelineEntry);
export type PipelineEntry = z.infer<typeof pipelineEntry>;

export const milestone = z.looseObject({ nr: z.number(), what: z.string(), done_when: z.string(), who: z.string(),
  status: z.string(), evidence: z.string() });
export const productPlan = z.looseObject({ goal: z.string(), state: z.string().optional(), milestones: z.array(milestone) });
export const ceoPlans = z.record(z.string(), productPlan);
export const planHistoryEntry = z.looseObject({ time: iso, plan: z.looseObject({}) });
export const projects = z.record(z.string(), z.string());
export const ports = z.record(z.string(), z.number());

export const founderMessage = z.looseObject({
  time: iso,
  text: z.string(),
  note: z.string().optional(),
  in_reply_to: z.string().nullable().optional(),
  source: z.string().optional(),
  via: z.string().optional(),
  handoff_id: z.string().optional(),
  /** Files the CEO gave with the message, by full path. */
  files: z.array(z.string()).optional(),
});
export type FounderMessage = z.infer<typeof founderMessage>;

export const metrics = z.record(z.string(), z.looseObject({ value: z.number(), evidence: z.string().optional(),
  since: z.string().optional() }));

export const quota = z.looseObject({ read: z.number().optional(), percent: z.number().optional(),
  reset: z.number().nullable().optional() });

export const track = z.looseObject({ goal: z.string(), number: z.string(), state: z.string(), since: iso.optional(),
  updated: iso.optional() });
export const tracks = z.record(z.string(), track);

export const idea = z.looseObject({
  title: z.string(),
  idea: z.string(),
  who_pays: z.string().optional(),
  why_now: z.string().optional(),
  smallest_test: z.string().optional(),
  expected_revenue: z.string().optional(),
  risks: z.string().optional(),
  evidence_links: z.string().optional(),
  source: z.string(),
  time: iso,
  status: z.enum(["new", "waiting", "started", "dropped"]),
  project: z.string().optional(),
  ceo_note: z.string().optional(),
  existing: z.boolean().optional(),
  ceo_note_time: iso.optional(),
});
export const ideas = z.record(z.string(), idea);
export type Idea = z.infer<typeof idea>;

export const booking = z.looseObject({
  date: z.string(),
  kind: z.enum(["income", "expense"]),
  amount: z.number(),
  currency: z.string(),
  what: z.string(),
  evidence: z.string(),
  recurring: z.enum(["monthly", "yearly"]).nullable(),
  source: z.string().optional(),
  time: iso.optional(),
});
export type Booking = z.infer<typeof booking>;

export const sentMail = z.looseObject({
  time: iso,
  to: z.string(),
  subject: z.string().optional(),
  resend_id: z.string().optional(),
  gmail_id: z.string().optional(),
  in_reply_to: z.string().nullable().optional(),
  invitation: z.string().optional(),
  first_contact: z.string().optional(),
  source: z.string().optional(),
  attachments: z.array(z.looseObject({ name: z.string(), bytes: z.number() })).optional(),
  attachment_count: z.number().optional(),
});
export const invitation = z.looseObject({ time: iso, to: z.string(), url: z.string(), passage: z.string(),
  verdict: z.string().nullable().optional() });

/** The head of a received mail in state/mailbox/<id>.json. */
export const mailHead = z.looseObject({
  id: z.string(),
  from: z.string().optional(),
  to: z.array(z.string()).optional(),
  cc: z.array(z.string()).optional(),
  reply_to: z.array(z.string()).optional(),
  subject: z.string().nullable().optional(),
  created_at: z.string().optional(),
  message_id: z.string().nullable().optional(),
  mailbox: z.string().optional(),
  text: z.string().nullable().optional(),
  opt_out: z.boolean().optional(),
  /** A newsletter or a mail server's report: it wakes nobody at once. */
  bulk: z.boolean().optional(),
  confidential: z.boolean().optional(),
  attachments: z.array(z.looseObject({ name: z.string().optional(), file: z.string().optional(),
    size: z.number().optional(), type: z.string().optional() })).optional(),
});
export type MailHead = z.infer<typeof mailHead>;

export const unreadMails = z.array(z.string());
export const gmailState = z.looseObject({ uidvalidity: z.number(), uid: z.number() });
export const pushState = z.looseObject({ subscriptions: z.array(z.looseObject({ endpoint: z.string() })),
  seen: z.array(z.string()).nullable() });
export const maintenanceState = z.looseObject({ thread: z.string().nullable().optional() });

/** Every JSON state file by its path relative to the state folder; "*" stands for a unit's name or a file id. */
export const stateFiles = {
  "ceo.json": ceoState,
  "ceo_plan.json": ceoPlans,
  "metrics.json": metrics,
  "quota.json": quota,
  "tracks.json": tracks,
  "projects.json": projects,
  "project_ports.json": ports,
  "project_servers.json": ports,
  "sales_pipeline.json": pipeline,
  "ideas.json": ideas,
  "mail_unread.json": unreadMails,
  "gmail_state.json": gmailState,
  "hq_push.json": pushState,
  "maintenance.json": maintenanceState,
  "mailbox/*.json": mailHead,
  "units/posts.json": posts,
  "units/accesses.json": accesses,
  "units/*_order.json": unitOrderFile,
  "units/*_weekly_goal.json": weeklyGoal,
  "units/*.json": unitState,
} as const;

/** Every JSONL state file (one JSON object per line). */
export const stateLines = {
  "channel.jsonl": channelMessage,
  "founder_inbox.jsonl": founderMessage,
  "founder_archive.jsonl": founderMessage,
  "ceo_plan_history.jsonl": planHistoryEntry,
  "mails_sent.jsonl": sentMail,
  "invitations.jsonl": invitation,
  "ledger.jsonl": booking,
  "units/outside.jsonl": outsideEntry,
  "units/*_inbox.jsonl": channelMessage,
  "units/*_results.jsonl": resultEntry,
} as const;
