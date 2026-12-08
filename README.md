# tpng

tpng is a team of AI agents for a business you already have, or one you have clearly in mind: a product, an app, a
skill or a customer base, and too little time for the work around it. A CEO agent and a team (sales, marketing,
product, review, finance, research) work on their own, in blocks, on the ChatGPT plan you already pay for
(through Codex) or on Claude with an API key. It runs on your own Mac; your data stays with you.

You set the goal, the budget, the limits and how free the team is: per kind of action (mails, first contacts, posts,
putting the website live, spending money) it acts itself, asks you first or never does it, and a weekly token cap
keeps the cost known. You never approve single work steps. You follow it in HQ (a web app for phone and
desktop, also as an iPhone app), in a terminal console or on Telegram.

## Install

A Mac, nothing else:

```bash
curl -fsSL https://raw.githubusercontent.com/tiipeng/tpng/main/install.sh | sh
tpng          # the setup in your browser (the installer opens it too), later the console
tpng demo     # first look at HQ with an invented company, on http://127.0.0.1:8799
```

The installer puts everything into `~/.tpng`: the code, and a Node of its own with Codex, so it neither needs nor
changes yours. It adds the command `tpng` to `~/.local/bin`. If Apple's command line tools (git) are missing, Apple's own
window asks to install them. Read it first if you like: [install.sh](install.sh).

New versions are installed by themselves at night: built and tried next to the running one, with the old one back if HQ
does not answer. HQ's settings switch that off or install one at once; `tpng update` and `tpng update --back` do it in
the terminal.

## What it does

- **A team that works by itself.** Every unit has a role, its own memory and conversation. The CEO conducts: once a week
  it sets every strand a weekly goal, gives orders and routines, and answers when someone is stuck.
- **Products from idea to sale.** Research proposes ideas with evidence; the CEO assesses them; the founder runs one.
  Requirements writes a brief and a build plan, engineering builds story by story, review checks every milestone,
  requirements accepts the product, and only then sales sells it.
- **Working together.** Units see what their colleagues do, ask each other for things (requests stay open until
  answered), share facts in a knowledge base and write down what they learned as skills every agent gets.
- **Keeping going.** A scheduler with named rules, an independent check before an order counts as done, a watchdog for
  stalled orders, a sign-of-life watch that restarts a hanging service, and a fallback runtime when the first one
  cannot work.
- **Within limits.** An oversight reads every tool call and stops forbidden ones (secrets, accounts, money beyond the
  budget); mail and posts go out only through the shell, with outreach rules; GOAL.md holds the founder's limits.
- **Seeing everything.** HQ (phone and desktop, installable) and the `tpng` console show the team, every
  person's current work and recent blocks, projects, requests, knowledge, skills, routines, money and the shell.

## Your own company

tpng runs on macOS (launchd for the services; keys in tpng's own encrypted vault) with Codex, or Claude Code with an
API key.

`tpng` opens the setup in your browser: an AI employee for one job (social media, customer mails, quotes and invoices,
or work you describe; at most two), a few words about it, what it may do on its own and what it asks you first, and
your AI plan; then the sign-in and the start. The employee is the company's CEO doing the work itself under its own
name, a second job is the unit that does it in a team, and it starts at once, on the first evening too. At the end
the browser shows HQ; later `tpng hq` opens it again and `tpng` is the console where you type to your employee.

The terminal sets up a company with a whole team instead:

```bash
tpng start           # the questions, then sign-in and start after a yes each
tpng setup           # sign in the runtimes and choose a model per role
tpng check           # what is still missing; optional means are marked "later"
tpng services --install
tpng                 # the console: type to your CEO, /help for the commands
```

From a checkout instead of the installer: `npm install && npm run build`, then `bin/avs` in place of `tpng` (the same command under its code name).

Step by step: [docs/getting-started.md](docs/getting-started.md). `tpng init` copies the invented example unchanged,
for those who prefer to edit the files.

Optional: a Telegram bot (the founder's chat with the CEO), a mailbox for the company, Postiz (Cloud or your own; `tpng setup postiz`) for social posts,
Cloudflare for HQ's and the projects' addresses. `tpng check` names what is missing and how to add it.

## Layout

| Where | What |
|---|---|
| `server/` | the company: scheduler, CEO, units, oversight, board, maintenance, HQ's API |
| `ui/` | HQ (React) |
| `cli/` | `tpng`: the console and its commands, setup, check, services, migration, demo |
| `packages/` | shared schemas, core (paths, config, files), runtimes, Telegram, mail, hosting, social, backup, tools |
| `example/` | the invented Example Studio; the tests and `tpng demo` use it |
| `docs/` | [architecture](docs/architecture.md), [backup](docs/backup.md) |

Everything that belongs to one company lives outside the code, in `TPNG_HOME`, default `~/tpng/company` (`config/`, `state/`, `logs/`, `history/`)
and next to it (memory, knowledge, skills, project data, tools, backups, the founder's files).

## Development

```bash
npm run check        # typecheck, lint, tests (no language model needed: the tests use a fake runtime)
```

The code names no person, domain, account, date or decision of an installation; a test checks it.

`tpng publish` brings the checked state into a public repository under the publisher's name: only committed code, only
after `npm run check`, as one commit without the private history, and not at all if gitleaks or a list of private words
finds something. Its settings are in `publish.local.json` next to the code (not checked in):
`{"repo": "https://github.com/<account>/<name>.git", "author": "Name <address>", "private_words": [...]}`; `--dry-run`
shows the commit without pushing it.

## License

[Functional Source License 1.1, Apache 2.0 future license](LICENSE.md) (FSL-1.1-ALv2): you may use, change and share
tpng for your own business and for anything but a product that competes with it. Two years after each version is
released, that version is also available under the Apache License 2.0.
