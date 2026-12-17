# Architecture

How AVS is built. Why a company decided something is in its own history (`$AVS_HOME/history/`), not here.

## In one sentence

A shell in TypeScript wakes AI agents (Codex, Claude Code or Gemini CLI), gives them their situation, order and means, carries out
their answers and keeps the limits; the agents decide what the company does.

## Four layers

| Layer | Where | Who writes | Works through |
|---|---|---|---|
| Shell | this repository | development | code: what is possible at all |
| Constitution | `$AVS_HOME/config/` | the founder | it is given to every block |
| The company's memory | `ceo/`, `units/`, `knowledge/`, `skills/` next to `AVS_HOME` | the company itself | agents read it in their next block |
| Skills from outside | `skills-asked/` (what an agent asks for), `skills-added/` (what the founder approved) next to `AVS_HOME` | agents ask, the founder decides | the person who asked, from their next block |
| Files from the founder | `from-founder/` next to `AVS_HOME` | the founder, in HQ's conversation with the CEO | agents read them; not in the nightly backup |
| History | `$AVS_HOME/history/` | the founder and development | decisions with the founder's words |

What is in code an agent cannot get around; what is in text files is guidance. Hard limits therefore live in the shell
(answer schemas, sandbox permissions, oversight), not in prompts. Business solutions live nowhere in the shell: the
company finds them.

## Who works

- **CEO**: one continuous agent conversation. It conducts: once a week it plans every active strand and sets each a
  weekly goal, gives orders and routines, assesses new ideas, and decides what it can; budget, approvals and new ideas go
  to the founder. Otherwise it is woken by the founder, mail, urgent messages and the watchdog; on call, a unit's message
  with wake or its request to the CEO wakes it too. Every block shows it, for the last seven days and by channel, what
  reached humans and how often the founder was needed (`server/src/agents/company/channels.ts`).
- **Units**: one agent conversation each, with a role file (`config/units/<name>.md`), its own memory folder and only
  its own connections and answer fields. Every unit belongs to a strand: engineering (requirements, product, review),
  research, sales, marketing, finance. Self-directed units work toward their weekly goal without an order; the CEO sees
  next to each goal how often it changed within the week.
  A message from a colleague wakes every unit, whatever its wake mode: one with wake right away, the others once the oldest
  has waited 15 minutes (not at night), so work handed from one unit to the next never waits for a wake-up call. A unit blocked on a colleague's answer
  to a request it opened for its order keeps the order open and is woken by the answer; only other obstacles wake the CEO.
  When what is left of an order has to wait for a certain time, the unit answers goal `later` and the shell wakes it then.
  Wake-up calls in a row that bring nothing come less and less often, up to eight hours apart. A unit that answers
  `asleep` (nothing it can do moves its work until something new comes) gets no wake-up call until a message, an order,
  a mail or an answered task wakes it.
- **Conversation length** (`server/src/agents/company/conversation.ts`): a resumed conversation sends its whole history
  with every model call, so cost per step grows with it. When a block's calls carried more than `conversation_tokens` on
  average (ceo.json for everyone, 80k by default, a role's own value in its config, 0 for never; both in HQ),
  the next block is told it is the conversation's last and writes down what it needs; the block after starts fresh.
  A block that comes more than ten minutes after the agent's last one also starts fresh (unless the limit is 0): the
  provider's cache has run out by then, and resuming would pay the whole history again at the full price.
- **Build loop** (`server/src/agents/buildplan.ts`): `docs/STORIES.md` in the project drives engineering story by story;
  review checks every milestone, at most twice (whether a review is done the shell reads in the plan itself): the second round records only what stops a customer and puts the rest
  under "## Later"; once that round is over and engineering has fixed what it recorded, the shell counts the milestone as
  reviewed itself (`state/reviews_closed.json`) and gives no third round; requirements accepts the product at the end,
  likewise in at most two rounds, after which the shell counts it as accepted. An accepted product is for sale.
- **Ideas and projects** (`server/src/agents/ideas.ts`): research hands in ideas, the founder brings in new or existing
  projects; the CEO assesses each, the founder runs it, requirements takes it in.
- **Projects with their own goals** (`server/src/agents/company/project-goals.ts`): `config/projects.json` gives every
  project (by name) its rank, goal, deadlines with metrics and whether it is paused; the founder sets rank and pause in
  HQ (Work). The first product owns the deadlines of `ceo.json`; a project the founder has not ranked comes after the
  ranked ones. Every CEO order names its project (or `company`, which serves all); an order for no project or a paused
  one is not handed over. An order for a lower-ranked project never replaces a unit's open order for a higher one: it
  waits in the unit's queue (`<unit>_queue.json`), and when the open order ends the best-ranked one starts; a
  better-ranked order pushes the open one into the queue. The CEO's block lists the projects in rank order with goal,
  deadlines and orders of the week; HQ shows the same per project.
- **Health of the project folders** (`server/src/agents/company/cockpit.ts`): once a day Cockpit, a separate read-only
  tool (`cockpit` in `instance.json`, else `tools/cockpit/bin/cockpit.mjs` of the installation), reads the project
  folders: work only on this machine, uncommitted changes, keys in git, merge conflicts. A new serious finding goes to
  the CEO once; HQ shows the findings per project. Without Cockpit nothing runs.
- **Deadlines at risk** (`server/src/agents/company/deadlines.ts`): in the last week before a deadline of any project
  whose metric is still short, the CEO's block asks for the biggest brake and the founder's limit it would need loosened;
  the answer (`brake`) goes to the founder, at most every two days.
- **Board** (`server/src/oversight/board.ts`): once a day another model reads the whole company and writes to the
  founder and the CEO, and once more when a product is done, before it goes to customers.
- **Maintenance round** (`server/src/oversight/maintenance.ts`): Codex repairs the shell with a test. It is checked every
  quarter of an hour and starts right away for a request to development the last round did not see; for problems in the
  log (not an outside service that was unreachable for a while) or requests still open it starts at most every three hours, and otherwise once a day; it rests while the company is paused. Every request it answers wakes the CEO, who wrote it; a key or an
  entry in `config/instance.json` is for the founder, so such a request waits for the founder instead of going back.

## The scheduler

`server/src/service.ts` is the permanent service. It runs two loops, the CEO's and the units', which ask the scheduler
(`server/src/scheduler/rules.ts`) every few seconds whether someone is up. Per role there is one ordered list of named
rules; the first rule that returns an occasion wins, a rule can also say "not now". A new occasion is a new rule in the
right place. At night only urgent things run.

When the founder pauses the company (`state/PAUSE`), the agents stop. Scheduled posts and products for Gumroad wait.
A post or product already on its way can still go out, as can a completed agent response or an action the founder
approves by hand. Sales are still read. On resume, all overdue posts are due at once.

The founder sets how busy the company is
(`activity` in `config/ceo.json`, in HQ under Settings, `server/src/agents/company/activity.ts`): agents with a
wake-up call choose their pause after a block themselves ("calm"), or work again at the latest two hours ("active") or
half an hour ("full") after it; a wake-up call that ends "waiting" lets that agent rest until its own time or until
something else wakes it (`rested` in its state). A new mail to the studio address wakes one unit only, the first active one by
priority with the company mailbox; the others read it in their next block and leave reporting it to that one. A newsletter or a mail server's report
(`bulk` in `packages/mail/src/inbox.ts`) wakes nobody by itself for twelve hours; it is read along with the next block. A restart after a build goes through `tpng restart`
(`state/RESTART`): the service starts no new block and ends itself once none runs, and launchd starts the new code.
A restart from outside could cut off a block that began a moment after the check.

Short network gaps (Telegram, the mailboxes) are logged only once they last ten minutes (`outage` in
`packages/core/src/log.ts`). The nightly backup packs block logs from months that ended more than 30 days ago
into `logs/archive/<month>.tar.gz`. For each Codex conversation with newer blocks or a resumable session, the last
older block with a token count stays in place. HQ and the weekly cap use that count to measure the next block.
The backup omits folders from an earlier layout and HQ's certificate.

Beside the blocks the units' loop writes a sign of life, keeps the history of `config/` in git, runs the watchdog for
open orders that do not move and for projects nobody moves (being built without a commit for two days, or for sale
without an open plan step; it wakes the CEO once per stretch and HQ shows it), and the curator for learned skills. The watch service (`server/src/oversight/liveness.ts`,
no AI) restarts a hanging service, reports failing blocks and wakes the CEO when the whole company has been quiet for a
day.

## A block

1. The shell builds the prompt: role and frame, then per block the trigger, messages, mails, notes, the order, what the
   colleagues are doing, open requests, products for sale and what others added to the shared knowledge (`knowledge/`,
   one file per topic, kept in git) since the agent's last block; a topic file over 15,000 characters gets a note to
   condense it. The agent gets its skills (`server/src/agents/company/skills.ts`): the ones tpng ships for its role (`skills/`,
   listed in `skills/catalog.json`), changed per person by the founder in HQ (`config/skills.json`), the ones the founder
   approved for it, the company's own and the learned ones. A skill from outside comes in only as a request: the agent
   puts it into `skills-asked/<who>/`, the shell checks it (scripts, network, secrets, hidden text) and the founder decides.
2. The runtime runs in a sandbox: writing only in the agent's folders, the shared knowledge and the skill library; keys
   and credentials blocked. If the preferred runtime cannot work (quota, sign-in), another signed-in one takes over.
   Codex and Claude Code sandbox their own commands. Gemini CLI runs its tools in its own process and has no answer
   schema, so the shell runs the whole program in a macOS sandbox written for the block (`packages/runtimes/src/seatbelt.ts`)
   and asks for the answer as a JSON object at the end of its last message (`packages/runtimes/src/gemini.ts`); its own
   sign-in in `agent/gemini` is the one file its commands can still read.
   The founder sets the company's freedom per kind of outward action (`freedom` in ceo.json: mail, contact, post,
   publish, spend; each "self", "ask" or "never", `server/src/agents/company/freedom.ts`). A first contact is held by
   the stricter of mail and contact. Presets (careful, balanced, free) set freedom and activity at once. A post that shows the founder (`shows_founder`) always waits for their yes. An action that has to ask waits as an
   approval under "For you" in HQ and on Telegram ("yes f3"); the shell carries it out only after the yes, and at most
   once: HQ and the service are two processes, so it is marked as begun in `state/approvals.json` before anything goes
   out. Cut off on the way (a restart, a crash) it becomes "unclear": the founder and whoever asked hear it, nobody repeats it.
   Without a phone or a bot it comes as a mail to the connected mailbox; a waiting mail without attachments is decided by
   answering that notice with Yes or No, checked by a code only HQ's key makes (`server/src/hq/mail-answer.ts`).
   A mail subject or a founder's message marked `[Test]` is shown to the agents as a test: they answer it and build
  nothing on it (`isTest` in `packages/core/src/outside.ts`).
  Against prompt injection: text from outside (mails in the CEO's and the units' blocks) stands between markers with
   a random id that a mail cannot forge or close (`packages/core/src/outside.ts`), and every prompt says it is data.
   A mail or post the company may send on its own is checked before it goes out
   (`server/src/agents/company/outgoing.ts`): a key, an internal file or path, or other people's addresses hold it, and
   a mail to someone who wrote in is read by a second model next to the mail it answers. What the check doubts waits
   for the founder's yes; a held post is not the CEO's to decide.
   Money is spent by the agents themselves, so for it the setting is a rule they are told. `token_cap_week` caps the
   tokens of the last seven days; once reached no block starts (`server/src/agents/company/token-cap.ts`).
   The founder adds and removes roles in HQ (`newRole`, `retireRole` in `server/src/hq/edits.ts`): a new role
   gets a role file, works in an own rhythm with a weekly goal; a removed one is marked `retired` and keeps its memory.
   Per role the founder sets runtime, model, reasoning, block length, how it wakes and its minutes a day.
   A step only the founder can do goes two ways: live help at the Mac through a private link that expires after 15
   minutes (`server/src/agents/company/handoff.ts`), or a prepared task without a deadline
   (`server/src/agents/company/founder-tasks.ts`): the agent does everything else first and hands over the link, at most
   three steps, what it prepared and how it will check the result. The task waits in HQ under "For you"; the
   founder's answer wakes the agent, which checks the result itself. Sent again for the same product, an agent's open
   task takes the new version, so a changed plan never leaves the old one in HQ. A live link the founder did not take within
   its 15 minutes becomes such a task. Every task names the product it serves (its project folder name) or
   "company": a product gets one task at most, and one company task is open at a time, so a way that needs the
   founder again and again is refused and the agent looks for one the company can go alone.
3. During the block the oversight (`packages/runtimes/src/oversight.ts`) reads every tool call and stops what
   `config/oversight.json` forbids, and a shell command that sends a file or a command's output to a host outside
   this Mac and the company's domain (curl uploads, scp, nc and the like); data in a shell line going out is reported.
4. The answer must match the schema (`packages/shared/src/answers.ts`); only what has a field can happen.
5. The shell carries out the fields: mail through the outreach rules, posts through Postiz, the website with a page
   check, requests between units, routines, weekly goals. Before an order counts as done, an independent check reads
   the evidence against "Done when". Memory files over their limit get a note to condense them.

## Where things are

| What | Where |
|---|---|
| Shell code | `server/src`, `packages/*/src`, `cli/src`; tests next to the code |
| HQ | `ui/` (React), served with its API by `server/src/hq/`: views, each answering one question, on a phone in four tabs (Today, CEO, Work, Company with Team, Flow and Money) with the settings behind the founder's picture, and a line at the top while someone works (Today: the morning briefing of what matters and what needs me, the goal as a ring; CEO; Team, where a person opens as a sheet over any view; Flow; Work: projects, ideas and what was published; Money: budget, AI and sales; Connections, with the team's tools: the connected accounts with what was last done through each (from outside.jsonl, sent mails and sales), the apps and tools the CEO hands out, the rest to connect by kind, and per account how to connect it, who on the team may use it and the freedom of its kind of action, `server/src/hq/connections.ts`; connecting and disconnecting happen there too, `server/src/hq/connect.ts`: a sign-in at the provider where it offers one (Google or Microsoft for the company's mailbox, Facebook and Threads for posts), a key pasted once otherwise; Home asks for what the work still lacks (Instagram for whoever posts, a mailbox for whoever answers mail), `ui/src/connect.ts`; Settings: a short list whose points are pages of their own, freedom, AI, rhythm, keys, limits); ⌘K searches views, people and projects and writes to the CEO |
| Binding to person, machine, accounts | `config/instance.json` |
| Fresh stylesheets and scripts on the website | `staging()` in `packages/hosting/src/website.ts` sets every local `.css`/`.js` link in the published pages to `?v=` plus a hash of its content, so a long asset cache never keeps an old copy; the work folder stays unchanged |
| The website's live team line | `GET /public/team` behind the tunnel, only with `public_team: true` in `config/website.json`: name, role, since when someone works (ISO time) and why as a category (`cause`: mail, founder, ceo, colleague or own; `from`: the team member it came from), no text; open to the website's domain; `paused` says the founder paused the company |
| The website's live numbers | `GET /public/numbers` behind the tunnel, only with `public_numbers: true` in `config/website.json`: since when the company runs (its first event) and its days, which stop on the day it was paused, revenue, sales, people written to, replies, public posts, products for sale, finished blocks and how often the founder was needed, plus 14 days of contacts and replies; counts and sums only, read at most every ten minutes (`publicNumbers` in `server/src/hq/views.ts`) |
| The founder's weekly report | Every Monday after 08:00 (or the founder's `weekly_report_day` and `weekly_report_hour`; off with `weekly_report: false`) the service sends the founder one short message about the seven days before: revenue and sales, money booked this month, people reached, replies and posts, blocks per agent, how often the founder was needed, open founder tasks and the units' weekly goals. Built from the records alone, no model call; kept in `logs/reports/week-<date>.md` (`server/src/agents/company/weekly-report.ts`) |
| Old website domains | `old_domains` in `config/website.json`: every request to an old domain (and its www) redirects at the edge, before the cache, to `domain` with path and query kept |
| The website's waiting list | `POST /public/waitlist` behind the tunnel, only with a `waitlist` block in `config/website.json` (product name, confirmation mail per language with `{link}`, confirmed page per language): a form post from the website's own domain with address, consent, language and campaign source; the shell sends one confirmation mail and lists the address only after `GET /public/waitlist/confirm?t=…` (double opt-in), then tells the founder. Limits per visitor, per address and per hour; unconfirmed addresses go after 30 days (`server/src/hq/waitlist.ts`, list in `state/waitlist.json`) |
| Retired project addresses | `redirects` in `instance.json` maps a project's subdomain to another project, or with a path such as `"/"` to that page of the main website, so a stopped product's address does not end in an error |
| HQ's words in the founder's language | shipped per language in `server/src/hq/locales/` (German today), chosen by `language` in `config/ceo.json`; `config/zentrale-texts.json` (`{locale, texts: {English: own}}`) changes or adds words; otherwise HQ is English; the same words turn the shell's notices to the founder (HQ's updates and Telegram) into that language line by line when they are written, with the AI employee's name for "CEO" (`server/src/hq/translate.ts`, wired as `founderWords.say`); what customers read follows `public_language` |
| Prohibitions and reporting duties | `config/oversight.json` |
| Goal, limits, budget | `config/GOAL.md` |
| Goals and rank per project | `config/projects.json` |
| Team, runtimes, models | `config/ceo.json`; roles in `config/units/` |
| The shell's state | `state/` (CEO, units, orders, requests, routines, ideas, ledger, mailbox) |
| Logs and blocks | `logs/` |
| Token use | HQ → Usage (`server/src/hq/usage.ts`): each block's own use from its `outcome.json` (Codex counts per thread cumulatively, so the difference to the thread's previous reading), by person, project (the company project its events name most), day and largest block; maintenance and the founder's own sessions are not counted |
| Credentials | tpng's own vault, the same on every system: one file per entry `avs-<name>` (another start with `keychain_prefix` in `config/instance.json`) in the installation's `secrets/`, mode 0600, sealed with AES-256-GCM (the entry name bound to it) under a master key outside the installation (`TPNG_MASTER_KEY` in base64, else the file `TPNG_MASTER_KEY_FILE`, default `~/.config/tpng/master.key`, made on the first store and never replaced while sealed entries need it); entries kept in the macOS keychain or as plain files before move into the vault when first read (`TPNG_SECRETS=vault` leaves the keychain out, `TPNG_SECRETS=keychain` keeps an installation on it), only through `packages/core/src/credentials.ts`; sign-ins at a provider (OAuth with PKCE, `packages/core/src/oauth.ts`; Meta's without PKCE, its short access traded for a lasting one at once, a Threads access renewed ten days before its sixty run out) go through tpng's own app at the provider (`sign_in_apps` in `config/instance.json`, see [sign-in-apps.md](sign-in-apps.md)) or one the founder makes once (`<provider>-oauth-app`, which comes first), keep their tokens as `<provider>-oauth` and note only the account in `state/signins.json`; the way back (`/connect/callback`) comes without HQ's strict cookie and is proven by a one-time state; the shell lends a fresh access token to the mailbox's IMAP and SMTP (Gmail's or Microsoft's), agents never get it; agents never get them; the founder can paste one under Settings → Keys and accounts in HQ (`server/src/hq/keys.ts`), optionally assigned to a project (`project_secrets`); a key the company already uses for one project the CEO gives to another itself (`project_keys` in its answer; it sees the names and what a `server.json` lacks, never a value); `test_keys` in `config/ceo.json` reach the CEO and units with `test_keys` as environment variables, and one with `paid: true` costs real money: the shell passes it only while GOAL.md names a monthly budget (`N € a month`, also `N € im Monat`) that this month's reported expenses have not used up (`server/src/agents/ceo/means.ts`); the same holds for the Codex apps in `paid_apps` (name → app id): outside the budget the shell switches them off for every agent, also with `all` connections (`connections.blocked`) |

## Interfaces

Telegram to the founder, mail through Resend and Gmail, the website through Cloudflare Pages, posts through Postiz on
the company's own accounts (Threads, Facebook, Instagram, TikTok, YouTube; an MP4 video becomes a Reel on Instagram,
TikTok and YouTube take only videos; `packages/social/src/index.ts`). Postiz is on this Mac or Postiz Cloud
(`postiz` in instance.json, set up with `tpng setup postiz`); the shell keeps an hourly budget of calls, reads the
channel list at most every ten minutes and the company accounts' numbers once a day (`server/src/agents/company/social.ts`:
weekly report, the agents that post, and the metrics `postiz_metrics` in instance.json names, which the CEO then cannot set). The founder makes a connected channel the company's account in HQ;
other connected accounts are never used. Facebook, Instagram and Threads go straight to Meta instead once the founder signed
in with Facebook (the Pages shared there, each with its lasting access and the Instagram professional account linked to
it; the first Page is the company's) or with Threads in HQ (`packages/social/src/meta.ts`): Facebook takes a post right
away, Instagram and Threads take a container the shell publishes on its next look; they fetch an image only by a public
address, which the shell makes by putting it on the company's Page unpublished for a day, and a Reel goes up by direct
upload. Meta returns from a sign-in only to https, so an HQ on plain http names an https page for the way back
(`sign_in_relay` in instance.json, the page is [sign-in-relay.html](sign-in-relay.html) with [its script](sign-in-relay.js), both at the
website's root), which passes the answer on to the HQ address carried in the state, only inside a private network. Bluesky
always goes direct (`packages/social/src/bluesky.ts`): the founder connects the company's account in HQ with its name and an
app password, the shell makes links and hashtags clickable and chooses the post's key itself, so a post whose answer got lost
is looked up instead of sent twice. Every quarter of an hour the shell reads the comments
and numbers of the newest posts on the accounts it is connected to directly (`server/src/agents/company/comments.ts`, also under posts
written by hand): a new comment wakes whoever writes the posts, else the CEO, who answers in `comment_replies`; the answer goes
online under the freedom for posts, after the same check as a mail to a stranger. At Meta this needs a sign-in with the rights for it. Project pages under `https://<project>.<domain>`, HQ behind a Cloudflare tunnel or in the founder's Tailscale
network (`hq_access: "tailscale"`: Tailscale says who asks, so the founder's devices need no link or password; HTTPS with Tailscale's
certificate, plain HTTP inside the tailnet where the service gets none, as on a Linux server without root; with `hq_lan: true` also in the local
network, with the password),
Codex connections (for example Stripe or Outlook) under oversight.

The browser with the sign-ins (`signed_in_browser`) the founder opens in HQ (`server/src/hq/browser.ts`): HQ talks to
Chromium over pipes, never a port, shows its page as a picture and passes on taps and text. An agent's `human_help` with
`browser` waits there without a deadline where Temano is missing. Passwords and passkeys for it lie in the one vault entry
`browser-logins` (`logins.ts`); a password goes only into the field the founder tapped, on the site it was saved for. On
Linux the browser starts through `tools/company-browser.sh` (`packages/tools/src/chromium.ts`), for the agents too: one
user of the profile at a time, in a bubblewrap cage without the user folder and the vault.

Sales the shell reads itself from Stripe with a restricted read-only key (`avs-stripe-read`, or another vault entry
named in `stripe_sales_key` in `config/instance.json`; `server/src/agents/company/stripe-sales.ts`), and only reads with it: every ten minutes the paid checkouts, payment links included. A new sale
wakes the CEO and tells the founder, the paying customers count from it, and the channel line shows the sales.

A product for sale sells itself with a `sale.json` in its project folder: the Stripe payment link of its page, the
subject and message of the delivery mail and the files the buyer gets (inside the project, together at most 25 MB). A
paid checkout of that link is booked first and then delivered right away by mail through Resend from the studio address
(`server/src/agents/company/products.ts`, `stripe-sales.ts`); a failed delivery goes to the founder as a problem.
A checkout a project creates itself (no payment link, `metadata.project` = its folder name) the shell only books and
assigns to that project; the project delivers it with the keys it was given.
For buyers in every country, once the founder stored the access token of the company's Gumroad seller account
(`avs-gumroad`), `sale.json` can instead say `"checkout": "gumroad"` with name, price in cents, currency, an HTML
description and the files (`server/src/agents/company/gumroad.ts`). The shell then creates the product on Gumroad
itself, uploads the files, publishes it and updates it whenever `sale.json` or a file changes; Gumroad is the
merchant of record, so it takes the payment, handles sales tax and VAT everywhere and delivers. Agents never see
the token and need no sign-in. Every few minutes the shell reads the Gumroad sales like Stripe's (refunds, chargebacks
and free downloads are not revenue); every number counts both.

App Store sales the shell reads itself from Apple's daily report (`server/src/agents/company/app-store.ts`) with a team key
for sales and reports (`avs-app-store-connect`), only for the app named when it was connected; every number counts them too.

Every block of the CEO and the units, and the board's situation, starts with the scoreboard
(`server/src/agents/company/scoreboard.ts`): revenue since the company started, days without a sale, sales, replies
and humans reached in seven days, and what that cost in blocks and in the founder's help. Ideas carry an expected
revenue (buyers, where, price); the requirements plan holds only the smallest version a buyer pays for, at most two
days of building; and a product 14 days for sale without a single sale is a finished bet for the CEO: stop it, or
change something big and set a new end date.

`server/src/agents/blueprint.test.ts` walks the whole way once, from an idea to a delivered sale, and checks that the
shell itself wakes the next one at every handoff; the founder only presses "run" on the idea.

Every project has a phase the shell derives itself: building (brief, build plan, build, review, acceptance) or selling
(accepted and for sale). The project overview (`projectStatuses` in `products.ts`) is in the CEO's block, in the block of
every unit with a strand, in HQ and in `tpng projects`: per project its phase and progress, and once it sells
its page, its visits of the last seven days from Cloudflare (HTML requests, bots included, read hourly), its sales
through its payment link, the posts that name its page, whether the homepage links it and whether its page, or a page
it links, shows a way to pay (a checkout, a payment link or an order page, read hourly; if not, since when). When a product has been for
sale a week without a sale, the CEO's overview asks what it changes or whether it stops it. A product that becomes for
sale is announced to the CEO, the founder and every unit that sells or works on its own. Once a week a model without
company knowledge looks at every product page like a prospect and compares it with what else there is
(`server/src/oversight/product-view.ts`, the prompt of `outside-view.ts`); the CEO gets the text as a message.

The Google Workspace admin data (users, licenses, storage, Vault holds) the shell reads itself, read only, through a
service account with domain-wide delegation (`server/src/agents/company/google-admin.ts`) and shows it in the block of
units the CEO gave the access "Google admin (read)", read again every six hours. Set up: the service account's JSON key
in the vault as `avs-google-admin`, the admin it acts for as `google_admin.subject` in `config/instance.json`,
`distributable.google_admin: true` in `config/ceo.json`, and in the admin console the client id of the service account
with the scopes in `SCOPES`. A scope left out only empties its part. Prices and invoices are not in Google's API.

Where the Codex app is set up on the Mac, the signed-in browser of a Codex unit is Codex' own Chrome control (`packages/runtimes/src/codex-chrome.ts`): the app's JavaScript runtime drives the owner's Chrome through the ChatGPT
extension, under the connection name of the signed-in browser. Chrome asks nothing, and each agent sees only the tabs it
opened. The runtime runs in the agent's sandbox, so the shell copies the plugin once per version into `tools/codex-chrome/`,
keeps the owner's Codex home out of the runtime's settings and allows sites and uploads (not history or downloads) in the
agents' Codex home, since nobody can answer the plugin's question in the background. Without the app the paths below apply.

Whoever gets the signed-in browser also gets the clean browser, the connection `clean_browser` (`cleanBrowserArgs` in
`packages/runtimes/src/codex.ts`): Playwright MCP starts the installed Google Chrome visibly, with an in-memory profile
that is gone after the block and without the automation flag (`tools/mcp/clean-browser.json`). Codex starts the
connection outside the agent's sandbox, where a window may open; a browser started from the agent's own shell cannot.
With it an agent sees a page or a checkout as a stranger does, for example a guest checkout the signed-in seller cannot
make. It counts as outward work like the signed-in browser. Without Google Chrome or Playwright MCP it is left out.

A Codex unit with the signed-in browser grant can also use the owner's running Chrome. Set
`connections.chrome_origins` on that unit to the exact web origins it may operate, or to `["*"]` for every site. The
origin list applies to every request of the browser, including scripts a site loads from another domain, so an exact
list must name those domains too. The `chrome_session` connection
uses Chrome DevTools auto-connect and Chrome's own consent prompt. Enable remote debugging in the running Chrome at
`chrome://inspect/#remote-debugging`. Chrome 149 or later enforces the origin list. The unit can inspect tabs, interact
with forms and select upload files from its memory folder. A human-verification page is a handoff point.

With `connections.chrome_reuse_for_order` enabled for a unit, blocks on the same open order can reuse its approved
connection for ten minutes after the last browser action. Each block gets a new private endpoint. A change of order
or browser access, a pause or the idle timeout ends the connection. A block without an open order releases Chrome
as soon as it ends. After an unanswered Chrome connection prompt, further attempts in that block stop.

To check the full browser path on macOS, run `npm run typecheck` and then
`AVS_HOME=/path/to/company node server/checks/chrome-draft.mjs sales` with Chrome open. This opt-in check uses
the selected unit's role, model and existing Codex subscription in a temporary installation. Only its local test
site is accessible. Confirm Chrome's connection prompt. The check verifies both uploaded JPEGs byte for byte,
reopens the saved draft in a second block of the same order and checks how the unit sees an unavailable editor.

## Setting up

The iPhone app (`apps/ios/`, SwiftUI) shows a company's HQ full screen: the founder pastes the sign-in link from
`/hq`, the app keeps only the address and stays signed in with HQ's cookie, and handles what a browser
tab cannot (connect screen, unreachable Mac, links to other sites in Safari). See `apps/ios/README.md`.

`tpng init` creates a company from the example, `tpng setup` signs in the runtimes, `tpng check` names what is missing,
`tpng services --install` writes the launchd services, `tpng` opens the console. `tpng migrate` moves an installation of
the earlier Python shell to today's names.

A second company on the same Mac is a second installation (its own root and `AVS_HOME`) that runs from the same code.
In its `config/instance.json` it names its own `service_prefix` (launchd labels), `keychain_prefix` (vault entries:
its own bot, mail keys and HQ sign-in), `ports` (`hq`, `hq_tailnet`, `project_pages`, `project_servers_from`;
defaults 8790, 8790, 8793, 8800), `backup_branch` and, behind Cloudflare, `hq_tunnel.config`. `tpng start` finds the
other installations through their launchd files and sets these itself where the defaults are taken (`cli/src/neighbours.ts`).
`tpng services --install` never replaces a launchd file that runs another company.

Updates (`server/src/update.ts`) exist only where the installer looks after the code: `~/.tpng` holds `code`, `node` (Node
with Codex) and, after an update, `previous`. The watch looks for a new version once a night; `tpng update` builds it in
`next` with the new version's own `install.sh`, lets it read the company, changes the two folders' places, restarts HQ
and puts the old one back when HQ does not answer. The company's service restarts between blocks, and a second company on
the same code is restarted by its own watch (`state/code.json` says which version it runs).

A company can report on another one on the same Mac: `observes.home` in its `config/instance.json` names the other's
`AVS_HOME`. Before each block (at most hourly) the shell reads that installation's records, read only, and writes one
account per day into `data/observed/` (`server/src/agents/company/observed.ts`): its events, the mails it sent, the
founder's decisions by title and the shell's commits of the day, without mail addresses, links outside its domain,
handles, phone numbers, keys, local paths, its founder's name and accounts, the names of those it wrote to and what it reported of each contact with a person. Its agents never get the other's
folders, and nothing goes back.

Off a Mac (a Linux server, a container) the same code runs without launchd. `tpng serve` keeps the
services under one foreground process (`cli/src/supervisor.ts`): kept-alive ones restart after their throttle, the watch
runs on its interval, the backup at its time of day, each writes its own log, and `state/supervisor.json` tells the watch
and HQ what runs (`serviceControl` in `packages/core/src/services.ts`; on a Mac it asks launchd). Secrets are in
the vault as everywhere (`TPNG_SECRETS=vault`, folder `TPNG_SECRETS_DIR`); a server passes the master key in as
`TPNG_MASTER_KEY` so it never lies in the same volume; `tpng key <name>` stores one typed hidden or piped in, and every
agent's sandbox denies the vault and the master key's folder.
The `Dockerfile` builds that version: the installation in the volume `/data`, HQ on port 8790
(`TPNG_HQ_HOST=0.0.0.0` inside the container, so the port mapping decides who reaches it), `tpng serve` as its command
and waiting until `tpng start` made a company. Codex limits each agent to its folders with bubblewrap, which needs user
namespaces: the host must allow them (Debian 12 does; on Ubuntu 24.04 `kernel.apparmor_restrict_unprivileged_userns=0`),
and `container/compose.yaml` starts the container so it may create them: no capabilities, `no-new-privileges`, the
seccomp rule `container/seccomp.json` (everything but kernel modules, ptrace, keyrings, reboot and the like) and no
Docker AppArmor profile, which would forbid the sandbox's mounts. Inside, an agent writes only in its folders, cannot
list or read `secrets/`, and cannot reach the shell's processes through `/proc`. Without the namespaces every block
fails at its start, and nothing runs unsandboxed. Project servers run in bubblewrap there too
(`linuxSandbox` in `packages/hosting/src/project-servers.ts`): the system read only, the user folder, the installation
and the vault hidden, their project read only and their data folder writable, their own process namespace; unlike on a
Mac they can still reach services on the machine. Where neither sandbox exists, a project server does not start.
The image also brings sqlite3 (daily copy of project data), lsof, python3, curl and ripgrep; it has no gitleaks
(not in Debian), so a backup to GitHub stops there instead of pushing unchecked.
