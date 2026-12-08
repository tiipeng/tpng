import { z } from "zod";

// The company's configuration in $AVS_HOME/config and the founder's sender file. Only the founder edits these files;
// every schema keeps unknown keys (notes starting with "_", later additions) so a rewrite never loses anything.

const stringMap = z.record(z.string(), z.string());
const note = z.string().optional();

export const runtimeName = z.enum(["codex", "claude", "gemini"]);
export type RuntimeName = z.infer<typeof runtimeName>;

export const connections = z.looseObject({
  all: z.boolean().optional(),
  apps: stringMap.optional(),
  mcp: z.array(z.string()).optional(),
  chrome_origins: z.array(z.string()).optional(),
  chrome_reuse_for_order: z.boolean().optional(),
  plugins: z.array(z.string()).optional(),
  /** App ids that stay off even with all: the shell sets it for paid apps while the budget holds them back. */
  blocked: z.array(z.string()).optional(),
});
export type Connections = z.infer<typeof connections>;

/** A keychain entry passed to the agent as an environment variable. paid: it costs real money from the budget in GOAL.md. */
export const testKey = z.looseObject({ service: z.string(), account: z.string(), paid: z.boolean().optional() });

export const unitConfig = z.looseObject({
  active: z.boolean().optional(),
  person: z.string().optional(),
  /** Names the person had before; messages and signatures with them still find the person. */
  former_names: z.array(z.string()).optional(),
  title: z.string().optional(),
  /** A picture from the team gallery (for example "fox"); a picture of the company's own wins only without it. */
  picture: z.string().optional(),
  /** How this person writes: a tone of the shell (warm, clear, bold, playful) or the founder's own words. */
  tone: z.string().optional(),
  strand: z.string().optional(),
  memory: z.string().optional(),
  work_folder: z.string().optional(),
  wake: z.enum(["regular", "order", "on_call"]).optional(),
  priority: z.number().optional(),
  block_minutes: z.number().optional(),
  blocks_per_day: z.number().optional(),
  minutes_per_day: z.number().nullable().optional(),
  quota_stop: z.number().optional(),
  reasoning: z.string().optional(),
  self_directed: z.boolean().optional(),
  outside_actions: z.boolean().optional(),
  pipeline: z.boolean().optional(),
  projects: z.boolean().optional(),
  test_keys: z.boolean().optional(),
  exchange_ceo_hours: z.number().optional(),
  fields: z.array(z.string()).optional(),
  connections: connections.optional(),
  runtime: runtimeName.optional(),
  model: z.string().nullable().optional(),
  /** This role's own conversation_tokens (see the CEO's); null or missing: the company's. */
  conversation_tokens: z.number().nullable().optional(),
  /** Removed by the founder: the role no longer works or appears in the team; its memory stays. */
  retired: z.boolean().optional(),
});
export type UnitConfig = z.infer<typeof unitConfig>;

export const ceoConfig = z.looseObject({
  active: z.boolean().optional(),
  product: z.string(),
  studio: z.string(),
  founder: z.string(),
  /**
   * The name of the AI employee when the company is one employee for one job (the setup's jobs): the CEO then does the
   * work itself and is shown and addressed by this name; without it the CEO is the CEO.
   */
  person: z.string().optional(),
  /** The jobs of a company of AI employees, the lead's first. */
  jobs: z.array(z.string()).optional(),
  /** The language the team writes to the founder and among itself in. */
  language: z.string().optional(),
  /**
   * Which models the team uses where nobody chose one: "best" (the runtime's default everywhere, also without a plan),
   * "balanced" (the CEO and the roles that build and check keep the default, routine roles a lighter model) or "lean"
   * (the CEO and those roles a lighter model, routine roles the most affordable one).
   */
  model_plan: z.enum(["best", "balanced", "lean"]).optional(),
  /** The CEO's picture from the team gallery and how the CEO writes, like a unit's picture and tone. */
  picture: z.string().optional(),
  tone: z.string().optional(),
  /** HQ's own language, chosen by the founder; without it HQ follows language. */
  zentrale_language: z.string().optional(),
  /** The language of what the public reads (website, posts, mails to people outside); default the same as language. */
  public_language: z.string().optional(),
  work_folder: z.string(),
  more_folders: z.array(z.string()).optional(),
  memory: z.string(),
  runtime: runtimeName.optional(),
  model: z.string().nullable().optional(),
  reasoning: z.string().optional(),
  /**
   * How large a conversation may grow, in tokens per model call, before it ends with one more block and the next one
   * starts fresh; for the CEO and every role without its own value. 0: never; null or missing: the shell's default.
   */
  conversation_tokens: z.number().nullable().optional(),
  block_minutes: z.number().optional(),
  wake_up_hours: z.number().optional(),
  runtimes: z.record(z.string(), z.looseObject({
    home: z.string().nullable().optional(),
    login: z.enum(["subscription", "api"]).optional(),
  })).optional(),
  connections: connections.optional(),
  test_keys: z.record(z.string(), z.union([testKey, z.string()])).optional(),
  /** Codex apps that cost real money (name → app id): off for every agent while the budget in GOAL.md holds paid means back. */
  paid_apps: stringMap.optional(),
  docker: z.boolean().optional(),
  deadlines: z.array(z.looseObject({ what: z.string(), until: z.string(), metric: z.string().optional() })).optional(),
  ceo_does_not_build: z.boolean().optional(),
  ceo_on_call: z.boolean().optional(),
  product_url: z.string().optional(),
  founder_run_minutes: z.number().optional(),
  activity: z.string().optional(),
  night_rest: z.boolean().optional(),
  night_rest_from: z.number().optional(),
  night_rest_until: z.number().optional(),
  board_active: z.boolean().optional(),
  /** A new version of tpng is installed by itself at night (only where the installer looks after the code); default on. */
  auto_update: z.boolean().optional(),
  /** What waits for the founder also comes as a mail to the connected mailbox while no phone and no Telegram gets it; default on. */
  mail_notices: z.boolean().optional(),
  /** Per kind of outward action: "self" (default), "ask" (waits for the founder's approval) or "never". */
  freedom: z.looseObject({
    mail: z.enum(["self", "ask", "never"]).optional(),
    /** Mails to people the company has not been in touch with yet; the stricter of this and mail holds them. */
    contact: z.enum(["self", "ask", "never"]).optional(),
    post: z.enum(["self", "ask", "never"]).optional(),
    publish: z.enum(["self", "ask", "never"]).optional(),
    spend: z.enum(["self", "ask", "never"]).optional(),
  }).optional(),
  /** At most this many tokens (read and written) in seven days; then no block starts. Absent or null: no cap. */
  token_cap_week: z.number().nullable().optional(),
  /** The founder's weekly report: off with false; the weekday (0 Sunday … 6 Saturday, default 1) and the hour it comes. */
  weekly_report: z.boolean().optional(),
  weekly_report_day: z.number().optional(),
  weekly_report_hour: z.number().optional(),
  conversation_reset: z.string().nullable().optional(),
  distributable: z.looseObject({
    _note: note,
    apps: stringMap.optional(),
    mcp: z.array(z.string()).optional(),
    browser: stringMap.optional(),
    mailbox: z.boolean().optional(),
    google_admin: z.boolean().optional(),
  }).optional(),
  units: z.record(z.string(), z.union([unitConfig, z.string()])).optional(),
});
export type CeoConfig = z.infer<typeof ceoConfig>;

export const instanceConfig = z.looseObject({
  folders: z.record(z.string(), z.string()).optional(),
  domain: z.string(),
  github_account: z.string(),
  backup_repos: z.array(z.string()).optional(),
  service_prefix: z.string(),
  /**
   * The start of this installation's keychain entries (default "avs-"). A second installation on the same Mac needs its
   * own, or both would share the bot, the mail keys and HQ's sign-in.
   */
  keychain_prefix: z.string().regex(/^[a-z][a-z0-9]*(-[a-z0-9]+)*-$/).optional(),
  /** This installation's ports where they differ from the defaults (a second installation on the same Mac). */
  ports: z.looseObject({
    hq: z.number().int().positive().optional(),
    hq_tailnet: z.number().int().positive().optional(),
    project_pages: z.number().int().positive().optional(),
    project_servers_from: z.number().int().positive().optional(),
  }).optional(),
  telegram_chat: z.string().optional(),
  hq_url: z.string().optional(),
  /** The maintenance service, in which Codex repairs the shell's own code; only for whoever develops the shell. */
  maintenance: z.boolean().optional(),
  /** platform → profile (or name) of the company's own account in Postiz; other connected accounts are never used. */
  postiz_accounts: stringMap.optional(),
  /**
   * Where the company's Postiz is: url of its public API (default this Mac's Postiz), app where the founder connects
   * channels, and how many calls an hour the shell makes at most (Postiz Cloud allows only a few).
   */
  /**
   * The sign-in apps tpng brings along, per provider (google, microsoft): apps of the installed kind, whose client ID
   * (and Google's client secret, which for such apps is not secret) ship with the installation, so a founder signs in
   * without making an app of their own. An app the founder stored in HQ takes precedence.
   */
  sign_in_apps: z.record(z.string(), z.looseObject({ client_id: z.string(), client_secret: z.string().optional() })).optional(),
  /**
   * An https page that sends the founder back to HQ after a sign-in with Meta, which returns only to https addresses:
   * for an HQ reached by plain http (inside a Tailscale network). The page reads HQ's address from the state.
   */
  sign_in_relay: z.string().optional(),
  postiz: z.looseObject({
    url: z.string().optional(),
    app: z.string().optional(),
    requests_per_hour: z.number().optional(),
  }).optional(),
  /**
   * Metrics of GOAL.md the shell fills in itself from what Postiz measured on the company accounts each day: metric →
   * the Postiz labels added up over every account, taken as the sum of the last seven days or the newest day ("last").
   */
  postiz_metrics: z.record(z.string(), z.looseObject({ labels: z.array(z.string()), take: z.enum(["sum", "last"]).optional() })).optional(),
  project_secrets: z.record(z.string(), stringMap).optional(),
  redirects: stringMap.optional(),
  hq_tunnel: z.looseObject({ config: z.string().optional() }).optional(),
  backup_branch: z.string().optional(),
  backup_state_repo: z.string().optional(),
  /** The Workspace admin the shell's read-only Google admin view acts for. */
  google_admin: z.looseObject({ subject: z.string() }).optional(),
  /** Another keychain entry with a Stripe key the shell reads sales with, if there is no avs-stripe-read. */
  stripe_sales_key: z.looseObject({ service: z.string(), account: z.string() }).optional(),
  /** Another installation on this Mac (its AVS_HOME) this company reports on; the shell gives it a cleaned daily account. */
  observes: z.looseObject({ home: z.string() }).optional(),
});
export type InstanceConfig = z.infer<typeof instanceConfig>;

export const oversightConfig = z.looseObject({
  stop_tools: stringMap,
  report_tools: stringMap,
  pattern: z.looseObject({
    stripe_money: z.string(),
    upwork_cost: z.string(),
    upwork_report: z.string(),
    credit_services: z.string(),
  }),
});
export type OversightConfig = z.infer<typeof oversightConfig>;

export const websiteConfig = z.looseObject({
  repo: z.string(),
  project: z.string(),
  account_id: z.string(),
  domain: z.string(),
  /** Domains the website had before; every request to them (and their www) redirects to domain with its path. */
  old_domains: z.array(z.string()).optional(),
  do_not_publish: z.array(z.string()),
  allowed_endings: z.array(z.string()),
  allowed_files_without_ending: z.array(z.string()).optional(),
  /** The website may read who in the team works right now from HQ (names and roles only). */
  public_team: z.boolean().optional(),
  /** The website may read the company's numbers from HQ: counts and sums since it started, nothing about a person. */
  public_numbers: z.boolean().optional(),
  /**
   * The website's waiting list: visitors leave an address, confirm it from a mail, and the founder hears of each one.
   * Absent: no waiting list. The mail texts per language contain {link}; the confirmed paths are pages of the website.
   */
  waitlist: z.looseObject({
    product: z.string(),
    mail: z.record(z.string(), z.object({ subject: z.string(), text: z.string() })),
    confirmed: z.record(z.string(), z.string()),
  }).optional(),
});
export type WebsiteConfig = z.infer<typeof websiteConfig>;

export const senderConfig = z.looseObject({
  from: z.string(),
  reply_to: z.string().optional(),
  signature: z.string().optional(),
  signature_first_contact: z.string().optional(),
  receiving_checked: z.boolean().optional(),
  allowed_domains: z.array(z.string()).optional(),
  copy_to: z.string().optional(),
  own_senders: z.array(z.string()).optional(),
  /** The company's own mailbox; hosts: where it is reached when it is not Gmail's. */
  gmail: z.looseObject({ address: z.string(), from: z.string().optional(), reply_to: z.string().optional(),
    hosts: z.object({ imap: z.string(), smtp: z.string() }).optional() }).optional(),
  first_contacts_per_day: z.number().optional(),
  first_contact_countries: z.array(z.string()).optional(),
});
export type SenderConfig = z.infer<typeof senderConfig>;
