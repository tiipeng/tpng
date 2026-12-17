// What the hq server sends (GET /situation, GET /files/:who, GET /file); see server/src/hq/views.ts.

export interface Build {
  project: string;
  exists: boolean;
  done: number;
  stories: number;
  milestones: number;
  reviewed: number;
  finished: boolean;
  to_review: string[];
  file: string | null;
}

export interface Person {
  id: string;
  name: string;
  title: string;
  image: string | null;
  active: boolean;
  working: boolean;
  /** When the running block started (ISO time with the company's offset), while someone works. */
  since?: string | null;
  last_result: string | null;
  build?: Build | null;
}

export interface Task {
  id: string;
  name: string;
  title: string;
  image: string | null;
  active: boolean;
  order: { text: string; done_when: string | null; since: string | null; open: boolean } | null;
  now: { kind: string; text: string };
  next: { points: string[]; more: number; items?: NextItem[] };
  delivered?: { t: string; what: string; evidence: string }[];
}

export interface NextItem {
  kind: "story" | "review" | "message" | "due" | "goal";
  label: string;
  text: string;
  detail?: string;
}

export interface ChannelLine {
  t: string;
  source: string;
  to: string;
  toAll: string[];
  fromName: string;
  toName: string;
  text: string;
}

export interface SavedLogin { id: string; site: string; user: string }
/** The company's browser and its vault: names only. */
export interface BrowserView { problem: string; vault_problem: string; open: boolean; logins: SavedLogin[]; passkeys: SavedLogin[] }
/** The browser's page now; image only when it changed. */
export interface BrowserFrame { open: boolean; v?: number; url?: string; host?: string; tabs?: number; passkeys?: boolean; problem?: string; w?: number; h?: number;
  dialog?: { kind: string; text: string } | null; fits?: SavedLogin[]; image?: string }

export interface ForYou {
  /** A step in the company's browser: the request's id and the page to start at. */
  browser?: string;
  page?: string;
  /** A request about tpng itself, to pass on to whoever looks after it. */
  development?: boolean;
  title: string;
  short: string;
  since: string;
  parts: [string, string][];
  task?: string;
  from?: string;
  /** Who reads the answer when it is not the one who asked: that unit is switched off. */
  to?: string;
  approval?: string;
  action?: string;
  image?: string | null;
  video?: string | null;
  /** The mail an approval is about, with its attachments' names. */
  mail?: { to: string; subject: string; text: string; files: string[] };
  /** An approval's own key: what this device keeps for it is kept under this, not under its number. */
  draft?: string;
  /** Which request or recipient a draft belongs to, even when titles match. */
  answerKey?: string;
  /** What a request or task asks, as a key: an answer counts only for the version it was started on. */
  version?: string;
}

/** What became of a mail the founder decided about; "unsure" may have gone out all the same. */
export interface DecidedMail {
  id: string;
  draft: string;
  to: string;
  subject: string;
  /** Null while HQ cannot say it: the founder changed the text, and how the sending ended is not known yet. */
  text: string | null;
  from: string;
  t: string;
  state: "sending" | "sent" | "failed" | "unsure" | "refused";
  why: string | null;
}

export interface Board {
  day: string;
  date: string;
  sentence: string;
  /** Each proposal whole: what to do, and why (its chance and risk). */
  proposals: { text: string; why?: string; continue: boolean }[];
  open: boolean;
  text: string;
}

export interface Deadline {
  i: number;
  what: string;
  until: string;
  iso: string;
  days: number;
}

/** The CEO's plan for a product: its steps and the one up now. */
export interface CeoPlan {
  done: number;
  total: number;
  up_now: string | null;
}

export interface Reply {
  id: string;
  source: string;
  address: string;
  subject: string;
  t: string;
  text: string | null;
}

export interface Day {
  day: string;
  reached: number;
  replies: number;
  outside: number;
}

export interface Track {
  goal: string;
  since: string;
  state?: string;
  short?: string;
}

export interface Post {
  nr: string;
  platform: string;
  text: string;
  t: string;
  link: string | null;
  image: string | null;
  /** The unit that wrote it. */
  by?: string | null;
  /** What the platform counted: views, likes, comments, shares. */
  numbers?: Record<string, number> | null;
}

/** A comment under a post on a company account. */
export interface PostComment {
  nr: string;
  platform: string;
  author: string;
  text: string;
  t: string;
  link: string | null;
  status: "open" | "waiting" | "answered" | "left";
  answer: string | null;
}

export interface ChatLine {
  /** Files that came with the message, and where HQ gives them out. */
  files?: { name: string; url: string }[];
  source: "ceo" | "you";
  t: string;
  day: string;
  text: string;
}

export interface Runtime {
  id: string;
  title: string;
  ready: boolean;
  hint: string;
  models: string[];
}

export interface RuntimeChoice {
  runtime: string;
  model: string | null;
  runtimes: Runtime[];
}

export interface Settings extends RuntimeChoice {
  reasoning: string;
  block_minutes: number;
  /** Thousands of tokens per step before a conversation starts fresh; 0: never. */
  conversation_k: number;
  board_active: boolean;
  mail_notices: boolean;
  notice_mailbox: string | null;
  activity: string;
  night_rest: boolean;
  night_rest_from: number;
  night_rest_until: number;
  first_contacts_per_day: number;
  freedom: Record<string, string>;
  /** The preset the freedom and activity match, or null when set one by one. */
  preset: string | null;
  weekly_report: boolean;
  /** 0 Sunday … 6 Saturday. */
  weekly_report_day: number;
  weekly_report_hour: number;
  /** Millions of tokens in seven days; 0 means no cap. */
  zentrale_language: string;
  zentrale_languages: string[];
  ceo_picture: string | null;
  ceo_tone: string;
  /** The team gallery's pictures and the tones with what each means. */
  pictures: string[];
  tones: Record<string, string>;
  model_plan: string;
  token_cap_week: number;
  week_tokens: number;
  countries: { code: string; name: string; to: boolean }[];
}

export interface PostizView {
  key: boolean;
  host: string | null;
  cloud: boolean;
  /** Where the founder connects channels, or null. */
  app: string | null;
  per_hour: number | null;
  numbers: string[];
  channels: { id: string; platform: string; supported: boolean; name: string; profile: string; disabled: boolean; company: boolean }[] | null;
  error: string | null;
}

export interface Budget {
  month: number | null;
  spent: number;
  items: { t: string; who: string; euro: number; what: string }[];
}

export interface Idea {
  id: string;
  title: string;
  idea: string;
  who_pays: string;
  why_now: string;
  smallest_test: string;
  expected_revenue: string;
  risks: string;
  evidence_links: string;
  ceo_note: string;
  status: string;
  t: string;
  project: string | null;
  existing: boolean;
  /** Who proposed it: the founder, the CEO or a unit of the team. */
  from: "you" | "ceo" | "team";
}

export type Money = Record<string, number>;

export interface Finance {
  months: { month: string; income: Money; expenses: Money }[];
  running_costs: { what: string; amount: number; currency: string; how: string }[];
}

export interface Limit {
  what: string;
  short: string;
  text: string;
  raw: string;
}

export interface Service {
  name: string;
  ok: boolean;
  text: string;
}

export interface Situation {
  now: string;
  /** The company's folder itself: a copy in its place is another one. Missing from an older HQ. */
  folder?: string | null;
  studio: string;
  /** The founder's first name. */
  founder?: string;
  /** Who works next today and when. */
  next_block?: { name: string; at: string } | null;
  paused: boolean;
  /** No AI is signed in for the team yet: nothing starts until tpng setup. */
  signed_out?: boolean;
  /** The company's service is not set up, stopped or silent: nothing starts, whatever else the state says. */
  service_down?: "not set up" | "stopped" | "silent" | null;
  telegram?: boolean;
  /** The CEO's welcome from the setup; shown on the first opening. */
  welcome: { greeting: string; intros: Record<string, string>; seen: boolean } | null;
  numbers: { reached: number; replies: number; payments: number; turnover: string };
  /** HQ's words in the installation's language, if it has them. */
  texts?: { locale?: string; texts?: Record<string, string> } | null;
  /** This month's sales through Stripe. */
  sales: { turnover: string; count: number; items: { t: string; product: string; amount: string; delivery: string }[] };
  /** Per channel in the last 7 days: actions that reached people, how often the founder was needed, expired live links. */
  channels: { channel: string; actions: number; needed: number; expired: number }[];
  history: Day[];
  for_you: ForYou[];
  decided_mails?: DecidedMail[];
  replies: Reply[];
  board: Board | null;
  ceo: { t: string; sentence: string } | null;
  deadlines: Deadline[];
  tracks: Partial<Record<"customers" | "product", Track | null>>;
  team: Person[];
  tasks: Task[];
  channel: ChannelLine[];
  posts: Post[];
  comments: PostComment[];
  chat: ChatLine[];
  quota: { percent: number; reset: string };
  budget: Budget;
  ideas: Idea[];
  /** What the founder was told; kind "info" stayed in HQ, the others also went to Telegram. */
  updates?: { t: string; kind: string; text: string }[];
  /** Folders on the company's computer an existing project can come from. */
  project_folders?: string[];
  finance: Finance;
  limits: Limit[];
  settings: Settings;
  shell: Service[];
  /** Where the installer looks after the code. */
  update: { available: boolean; auto: boolean; running: boolean; failed: boolean; since: string | null } | null;
  requests: { id: string; from: string; to: string; fromName: string; toName: string; text: string; t: string }[];
  config_history: { t: string; message: string; files: string[] }[];
  projects: ProjectView[];
  /** Where the orders of the last week went: per project name, "company" for all of them, "" for those that named none. */
  orders_split?: { name: string; n: number }[];
  routines: { id: string; unit: string; name: string; when: string; text: string; last: string | null }[];
  fallback: { on: boolean; active: boolean; ready: string[] };
  knowledge: KnowledgeFile[];
}

export interface ProjectView {
  name: string;
  folder: string;
  page: string | null;
  phase: "building" | "selling";
  step: string;
  done: number;
  stories: number;
  milestones: number;
  reviewed: number;
  accepted: boolean;
  for_sale: string | null;
  plan: string | null;
  visits: number | null;
  sales: number;
  recent: number;
  turnover: string;
  posts: number;
  online: number;
  homepage: boolean | null;
  payable: boolean | null;
  delivery: string;
  still_days: number | null;
  no_plan: boolean;
  outside: { t: string; text: string } | null;
  quiet: boolean;
  ceo_plan: CeoPlan | null;
  /** The founder's order of the projects: rank 1 comes first in every unit's queue. */
  rank: number;
  ranked: boolean;
  ranks: number;
  goal: string;
  paused: boolean;
  orders_7d: number;
  /** Who got orders for it in the last week, most first. */
  team?: { id: string; n: number }[];
  /** Its repository on GitHub; repo_given when the founder linked it, not only found as the folder's origin. */
  repo?: string | null;
  repo_given?: boolean;
  /** Its folders with how many files each holds; the team's are team/<unit>. */
  layout?: { path: string; files: number }[];
  /** What the founder wants to hold for it until they take it back. */
  notes?: { time: string; t: string; text: string }[];
  deadlines: { what: string; until: string; days: number }[];
  /** The daily health check of the project folder (Cockpit), or null without one. */
  health: { attention: string | null; high: number; medium: number; low: number; findings: string[] } | null;
}

export interface Run {
  id: string;
  t: string;
  trigger: string;
  minutes: number | null;
  end: string;
  ok: boolean;
}

export interface Thread {
  id: string;
  name: string;
  open: boolean;
  items: { t: string; kind: "order" | "sent" | "received" | "result"; who: string; text: string }[];
}

export interface UnitFile {
  id: string;
  name: string;
  title: string;
  active: boolean;
  role: string | null;
  role_raw: string | null;
  settings: RuntimeChoice & { reasoning: string; block_minutes: number; quota_stop: number; minutes_per_day: number; wake: string;
    /** This role's own limit in thousands of tokens per step; 0: the company's. */
    conversation_k: number; picture: string | null; tone: string };
  results: { t: string; what: string }[];
  accesses: { name: string; to: boolean; fixed: boolean }[];
  /** Only for self-directed people; goal null when none is set. */
  weekly_goal: { goal: string | null; measured_by: string | null; since: string | null; by: "ceo" | "founder" | null; old: boolean } | null;
}

export interface CeoFile {
  documents: { id: string; title: string; text: string | null; raw: string | null }[];
}

export interface OpenedFile {
  name: string;
  text: string;
}

export interface KnowledgeFile {
  name: string;
  path: string;
  line: string;
  t: string;
  lines: number;
  title?: string;
  entries?: number;
  /** Names of the people who wrote entries. */
  authors?: string[];
  excerpt?: string;
}

/** Token use over the last days (server: hq/usage.ts); tokens = input incl. re-read + output, fresh = without re-read. */
export interface Usage {
  days: number;
  tokens: number;
  fresh: number;
  blocks: number;
  people: { id: string; name: string; tokens: number; fresh: number; blocks: number; share: number }[];
  projects: { project: string | null; name: string | null; tokens: number; fresh: number; blocks: number; share: number;
    by: { name: string; tokens: number }[] }[];
  per_day: { day: string; tokens: number }[];
  biggest: { who: string; name: string; id: string; t: string; tokens: number; fresh: number; steps: number; project: string | null;
    trigger: string }[];
}

/** A skill as a person's tool in HQ. */
export interface Tool {
  name: string;
  title: string;
  line: string;
  kind: "role" | "added" | "company" | "learned";
  on: boolean;
  source: string;
  license: string | null;
  version: string | null;
  uses: number;
  last: string | null;
  people?: number;
}

export interface SkillCheck {
  files: number;
  scripts: number;
  binaries: number;
  network: number;
  secrets: number;
  hidden: number;
  injection: number;
  installs: string[];
  license: string | null;
}

export interface ToolRequest {
  id: string;
  who: string;
  name: string;
  why: string;
  source: string;
  version: string;
  license: string;
  time: string;
  check: SkillCheck;
}

export interface PersonTools {
  id: string;
  name: string;
  title: string;
  image: string | null;
  tools: Tool[];
  shared: Tool[];
  more: Tool[];
  blocks_week: number;
  on: number;
  asks: ToolRequest[];
}

export interface ToolsView {
  people: PersonTools[];
  sources: { key: string; name: string; license: string; version: string | null; url: string | null; count: number }[];
  requests: ToolRequest[];
  counts: { shipped: number; learned: number; added: number; company: number };
}

/** A person who may or may not use a connection; fixed: given in the configuration, not switchable in HQ. */
export interface ConnectionPerson { id: string; name: string; image: string | null; on: boolean; fixed: boolean }

/** One outside account the team works with, as HQ's Connections show it. */
export interface Connection {
  id: string;
  group: "social" | "mail" | "apps" | "selling" | "website";
  name: string;
  line: string;
  account: string | null;
  state: "on" | "off" | "missing";
  note: string | null;
  connect: { kind: "postiz"; url: string | null } | { kind: "key"; name: string; entry: string; what: string } | { kind: "chatgpt" } | { kind: "appstore" } | { kind: "bluesky" } | { kind: "mailbox" }
    | { kind: "signin"; provider: string; name: string; app: boolean; callback: string; relay?: string | null } | null;
  /** Whether the founder can disconnect it here. */
  disconnect: boolean;
  channels?: { id: string; name: string; company: boolean; disabled: boolean }[];
  who: { kind: "field"; field: string } | { kind: "access"; name: string } | { kind: "shell" };
  people: ConnectionPerson[];
  freedom: string[];
  recent: Done[];
}

export interface Done { kind: "post" | "mail" | "live" | "sale"; who: string | null; time: string; detail: string | null }

export interface ConnectionsView { connections: Connection[]; freedom: Record<string, string>; notes: Record<string, string | null>;
  /** The jobs of a company of AI employees, the lead's first; null for a team. */
  jobs?: string[] | null }
