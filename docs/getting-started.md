# Getting started

From a fresh Mac to a running company in about ten minutes. You need a Mac that stays switched on (a Mac mini is
ideal) and a paid ChatGPT plan (Plus, Pro, Business, Edu or Enterprise), which the team works on through Codex.

Three things have to be on the Mac first, in this order:

1. [Homebrew](https://brew.sh); it brings Git along. Run the commands it shows at the end.
2. Node: `brew install node`
3. Codex: `npm install -g @openai/codex`

## 1. Install

```bash
curl -fsSL https://raw.githubusercontent.com/tiipeng/tpng/main/install.sh | sh
```

The installer puts the code in `~/.tpng/code`, builds it and adds the command `tpng` to `~/.local/bin`. Your company
will live in `~/tpng/company`; to put it somewhere else, set `TPNG_HOME` (and add that line to `~/.zshrc` as well).

## 2. Answer a few questions

```bash
tpng
```

The setup opens in your browser. Prefer the terminal? `tpng start` asks the same, with the arrow keys:

```bash
tpng start
```

It asks for the company's name, your first name, what kind of company it is (a shop, a newsletter, a software
product, a service, or your own goal), what it sells and to whom, where it stands (not launched yet, launched without
sales, already selling), the language the team writes to you in and the one customers read, the monthly budget, how
free the team is (careful, balanced or free, which also sets how active it is), anything it must never do and which AI
plan you use. Then it writes the whole company: the CEO's settings, the goal with metrics and first deadlines that fit where it stands, the
team that fits the kind of company, and your founder file. Nothing to edit by hand. If another company already runs on
this Mac, the new one gets its own service names, keychain entries and ports by itself.

Scripted instead of asked: `tpng start --answers answers.json` with the same fields as in `cli/src/start.ts`
(`StartAnswers`).

In the browser, the setup goes on by itself: it signs in your AI plan and starts the company, then shows its
HQ. Steps 3 to 5 are the same in the terminal, after `tpng start`.

## 3. Sign in your AI plan

```bash
tpng setup
```

## 4. See what is missing

```bash
tpng check
```

`MISSING` lines are needed to start. `later` lines are optional and can come any time: a mailbox for the company, a
Telegram bot to talk to the CEO from your phone, a website, Stripe or Gumroad for payments. Each line names its next
step.

## 5. Start

```bash
tpng services --install
tpng                    # the console: talk to your CEO
```

HQ shows the company in a browser; `tpng password` sets its password for this Mac. Everything you
answered can be changed later in HQ or in the files under `~/tpng/company/config`.
