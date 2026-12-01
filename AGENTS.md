# AI Venture Studio

The code of AVS, the shell for a company run by AI agents (see [README.md](README.md)). The code is generic and in
English; a company, its data and its history live outside it, in the installation (`AVS_HOME`).

Read first: [docs/architecture.md](docs/architecture.md).

Working rules:
- Code and company are separate. Everything of one installation lives under one root, for example `~/AVS`:
  `AVS_HOME=~/AVS/company` with `config/`, `state/`, `logs/`, `history/`; next to it `ceo/` and `units/` (memory),
  `knowledge/`, `skills/`, `data/`, `founder/`, `tools/`, `backups/`, `archive/`. `example/` is the invented example
  company the tests use.
- Change only the code. Never change a company's state, memory, projects or history to make it look better: what AVS
  achieves must be the company's own work.
- Code, comments, tests and docs in English. No names, domains, accounts, dates or decision numbers of an installation
  in the code; a test checks it.
- Business solutions do not go into prompts; the CEO and the units find them themselves. The shell gives structure,
  means and limits.
- `npm run check` (typecheck, lint, tests) must pass before a commit. Never read or print secrets.

Machine-specific rules of an installation belong in `CLAUDE.local.md` (not checked in).
