import { z } from "zod";
import { agentSchema } from "./agent-schema.js";

// The answers the agents give at the end of a block. Only what has a field here can happen.

const firstContact = z.strictObject({ country: z.string(), source: z.string(), reason: z.string() }).nullable();
const message = z.strictObject({ to: z.string(), text: z.string(), wake: z.boolean() });
const wakeUpHours = z.int().min(1).max(24);
const website = z.enum(["preview", "live"]).nullable();
const humanHelp = z.strictObject({ reason: z.string(), browser: z.boolean(), page: z.string() }).nullable()
  .describe("Only when a step on this Mac needs the founder in person within the next 15 minutes; a step that can wait is a "
    + "founder_task. Set browser true for a manual step in the shared "
    + "signed-in profile; the shell opens a new visible browser after your block, not the existing context. For other steps "
    + "set browser false and open the visible window first. page is the exact web address where the founder starts, or \"\". Without "
    + "Temano the founder does browser steps in HQ, and the request waits there without a deadline. Give a short reason without secrets; otherwise null.");
const founderTask = z.strictObject({
  title: z.string(),
  why: z.string(),
  link: z.string(),
  steps: z.array(z.string()),
  prepared: z.array(z.string()),
  done_when: z.string(),
  product: z.string().describe("The project folder name of the product this task serves, or \"company\" for the company as a "
    + "whole. A product gets at most one task for the founder, and one company task is open at a time: choose ways the "
    + "company can go alone, and put all a product needs from the founder into its one task."),
}).nullable()
  .describe("A step only the founder can do in person that can wait (a human check on a site, a button behind it, an identity "
    + "check, a signature), or a question only the founder can answer (a fact, a receipt, whether they did something): "
    + "the founder answers it there in words. Do everything else first, so the founder only acts: title, why, link (the exact page, or \"\"), "
    + "at most three steps, prepared (texts to paste, files with their paths, where you left an open tab) and done_when (what "
    + "you will check). Ask once for all the work ahead needs there: a right or setting one key needs, its other keys will need "
    + "too (a test key's right also on the live key), so name every key or account in the same task, not one task per key. "
    + "It waits in HQ without a deadline; you are woken with the answer. When your plan changes, send your open task "
    + "again for the same product: the new version replaces the old one in HQ. Never for a yes, an approval "
    + "or a confirmation the browser asks for before a public post, reply or comment: the CEO gives those. Otherwise null.");
export type FounderTaskAnswer = NonNullable<z.infer<typeof founderTask>>;

/** A new project proposed to the founder: by research (ideas) or by the CEO (proposals). */
const proposal = z.strictObject({
  title: z.string(),
  idea: z.string(),
  who_pays: z.string(),
  why_now: z.string(),
  smallest_test: z.string(),
  expected_revenue: z.string().describe("How many buyers, where they are found and at what price: the revenue you expect in "
    + "the first month, with how you got to it."),
  risks: z.string(),
  evidence_links: z.string(),
});

const commentReplies = z.array(z.strictObject({ nr: z.string(), text: z.string() }));

export const ceoAnswer = z.strictObject({
  status: z.enum(["continue", "waiting", "night"]),
  message: z.string().nullable().describe("Your news for the founder: it waits in the CEO chat of HQ, on Telegram only "
    + "when the founder wrote to you. What the founder must answer or do goes into founder_task, which waits under \"For you\"."),
  attachments: z.array(z.string()),
  next_wake_up_hours: wakeUpHours,
  mails: z.array(z.strictObject({
    to: z.string(),
    subject: z.string(),
    text: z.string(),
    in_reply_to: z.string().nullable(),
    attachments: z.array(z.string()),
    invitation: z.strictObject({ url: z.string(), passage: z.string() }).nullable(),
    first_contact: firstContact,
  })),
  website,
  metrics: z.array(z.strictObject({
    metric: z.string().describe("A metric GOAL.md names in backticks, e.g. paying_customers."),
    value: z.number(),
    evidence: z.string(),
  })),
  decisions: z.array(z.strictObject({ decision: z.string(), quote: z.string() })),
  means_requests: z.array(z.strictObject({
    what: z.string(),
    what_for: z.string(),
    cost: z.string(),
    who: z.enum(["founder", "development"]),
    steps: z.string(),
  })),
  linkedin_actions: z.int().min(0),
  daily_report: z.string().nullable(),
  orders: z.array(z.strictObject({ to: z.string(), text: z.string(), done_when: z.string(),
    project: z.string().describe("The project from \"Your projects\" this order serves, by name, or \"company\" for work that serves all of them.") })),
  weekly_goals: z.array(z.strictObject({ to: z.string(), goal: z.string(), measured_by: z.string() })),
  tracks: z.array(z.strictObject({
    track: z.enum(["customers", "product"]),
    goal: z.string(),
    number: z.string(),
    state: z.string(),
  })),
  messages: z.array(message),
  posts: z.array(z.strictObject({ nr: z.string(), ok: z.boolean(), wish: z.string(),
    at: z.string().nullable().describe("Local time YYYY-MM-DD HH:MM for an approved post. Include the UTC offset if the time occurs twice. A past time or null means now.") })),
  post_drafts: z.array(z.strictObject({ platform: z.string(), text: z.string(), source: z.string(), image: z.string().nullable(),
    video: z.string().nullable().describe("Path to an MP4 video for the post, or null. A post has an image or a video, not both."),
    made_with_ai: z.boolean().describe("true if the image or video was generated with AI."),
    shows_founder: z.boolean().describe("true if the founder is seen or heard in the image or video: it goes online only after their own yes.") }))
    .describe("Posts you wrote yourself for the company accounts; otherwise empty."),
  comment_replies: commentReplies,
  accesses: z.array(z.strictObject({ to: z.string(), connection: z.string(), give: z.boolean(), reason: z.string() })),
  hires: z.array(z.strictObject({ role: z.string(), why: z.string() }))
    .describe("Prepared roles you bring in (section \"Roles you can bring in\"); otherwise empty."),
  releases: z.array(z.strictObject({ role: z.string(), why: z.string() })).describe("Roles you switch off again; otherwise empty."),
  project_keys: z.array(z.strictObject({ project: z.string(), key: z.string(), service: z.string() })),
  idea_assessments: z.array(z.strictObject({ id: z.string(), assessment: z.string() })),
  proposals: z.array(proposal).describe("New projects you propose to the founder; otherwise empty."),
  routines: z.array(z.strictObject({ to: z.string(), text: z.string(), when: z.string() })),
  stop_routines: z.array(z.string()),
  human_help: humanHelp,
  founder_task: founderTask,
  brake: z.strictObject({ brake: z.string(), founder_limit: z.string() }).nullable()
    .describe("Only when your block shows \"Deadline at risk\": brake is the one thing that most holds back its metric now, "
      + "founder_limit the limit or decision of the founder you would need loosened for it, or \"none\". Otherwise null."),
  plan: z.strictObject({
    product: z.string(),
    goal: z.string(),
    milestones: z.array(z.strictObject({
      nr: z.int(),
      what: z.string(),
      done_when: z.string(),
      who: z.string(),
      status: z.enum(["open", "running", "done", "dropped"]),
      evidence: z.string(),
    })),
  }).nullable(),
});
export type CeoAnswer = z.infer<typeof ceoAnswer>;

const goal = z.strictObject({ state: z.enum(["open", "later", "done", "blocked", "none"]), proof: z.string() });
const result = z.strictObject({ what: z.string(), evidence: z.string() });

/** Every field a unit may answer; a unit's own schema holds the common fields plus the fields of its role. */
export const unitFields = {
  outside_actions: z.array(z.strictObject({
    what: z.string(),
    where: z.string(),
    evidence: z.string(),
    whom: z.enum(["person", "public", "reply", "entry"]),
    euro: z.number().nullable(),
  })),
  daily_report: z.string().nullable(),
  pipeline: z.array(z.strictObject({
    id: z.string(),
    name: z.string(),
    source: z.string(),
    contact_way: z.string(),
    allowed_because: z.string(),
    status: z.enum(["new", "qualified", "contacted", "replied", "conversation", "pilot", "customer", "rejected", "resting"]),
    next_step: z.string().nullable(),
    due: z.string().nullable(),
    note: z.string().nullable(),
    evidence: z.string().nullable(),
  })),
  mails: z.array(z.strictObject({
    to: z.string(),
    subject: z.string(),
    text: z.string(),
    in_reply_to: z.string().nullable(),
    first_contact: firstContact,
  })),
  website,
  posts: z.array(z.strictObject({ platform: z.string(), text: z.string(), source: z.string(), image: z.string().nullable(),
    video: z.string().nullable().describe("Path to an MP4 video for the post, or null. A post has an image or a video, not both."),
    made_with_ai: z.boolean().describe("true if the image or video was generated with AI."),
    shows_founder: z.boolean().describe("true if the founder is seen or heard in the image or video: it goes online only after their own yes.") })),
  comment_replies: commentReplies,
  ideas: z.array(proposal),
  bookings: z.array(z.strictObject({
    date: z.string(),
    kind: z.enum(["income", "expense"]),
    amount: z.number(),
    currency: z.string(),
    what: z.string(),
    evidence: z.string(),
    recurring: z.enum(["monthly", "yearly"]).nullable(),
  })),
};

/** The answer of units without a strand (the older, full format). */
/**
 * "asleep": nothing the unit can do moves its work until something new comes. Once a unit woke 86 times in a week for
 * its weekly goal while it waited for the founder's video, and each time found nothing to do.
 */
const unitStatus = z.enum(["continue", "waiting", "asleep"]);

export const unitsAnswer = z.strictObject({
  status: unitStatus,
  goal,
  next_wake_up_hours: wakeUpHours,
  messages: z.array(message),
  results: z.array(result),
  outside_actions: unitFields.outside_actions,
  daily_report: unitFields.daily_report,
  pipeline: unitFields.pipeline,
  mails: unitFields.mails,
  website: unitFields.website,
  posts: unitFields.posts,
  comment_replies: commentReplies,
  ideas: unitFields.ideas,
  bookings: unitFields.bookings,
  human_help: humanHelp,
  founder_task: founderTask,
});
export type UnitsAnswer = z.infer<typeof unitsAnswer>;

/** The fields every unit with a strand answers; the role adds its own from unitFields. */
export const frameAnswer = z.strictObject({
  status: unitStatus.describe("continue: continue right away; waiting: nothing sensible left to do now; asleep: nothing you "
    + "can do moves your work until something new comes (the founder's delivery, a colleague's answer): no wake-up call "
    + "wakes you until a message, an order, a mail or an answered task does."),
  goal: goal.describe("State of your order: open, done, blocked or none; proof holds the evidence or your question."),
  next_wake_up_hours: wakeUpHours.describe("Not used for engineering; answer 24."),
  messages: z.array(message).describe("Messages to ceo or a colleague (to); wake only if they must act now."),
  results: z.array(result).describe("Finished work (what) with evidence (evidence)."),
  requests: z.array(z.strictObject({ to: z.string(), text: z.string() }))
    .describe("What you need from a colleague (to, text); it stays open until they answer it. To ceo for a decision you "
      + "cannot go on without: it wakes the CEO. Otherwise empty."),
  answers: z.array(z.strictObject({ id: z.string(), text: z.string() }))
    .describe("Answers to requests to you (id, text), once they are done. Otherwise empty."),
  close_requests: z.array(z.strictObject({ id: z.string(), why: z.string() }))
    .describe("Requests you close without their result (id, why): one you asked that you no longer need, or one to you "
      + "whose condition did not occur or that cannot be done. The other side is told why. Otherwise empty."),
  human_help: humanHelp,
  founder_task: founderTask,
});
export type FrameAnswer = z.infer<typeof frameAnswer>;

/** What any unit may answer: the frame plus every role field, each optional. */
export type UnitAnswer = FrameAnswer & Partial<UnitsAnswer>;

export const maintenanceAnswer = z.strictObject({
  repaired: z.array(z.string()),
  for_founder: z.array(z.string()),
  report: z.string(),
});
export type MaintenanceAnswer = z.infer<typeof maintenanceAnswer>;

export const ceoAnswerSchema = () => agentSchema(ceoAnswer);
export const unitsAnswerSchema = () => agentSchema(unitsAnswer);
export const frameAnswerSchema = () => agentSchema(frameAnswer);
export const maintenanceAnswerSchema = () => agentSchema(maintenanceAnswer);
export type UnitFieldName = keyof typeof unitFields;
