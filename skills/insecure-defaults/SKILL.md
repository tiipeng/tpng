---
name: insecure-defaults
description: Audit a project for insecure default configuration - fallback secrets, default credentials, fail-open switches, weak crypto, permissive access, debug leakage - and verify every candidate before reporting it. Use before a milestone ships, when reviewing auth, sessions, admin access or config, or when real user data is involved.
license: CC-BY-SA-4.0 (adapted from trailofbits/skills, plugin insecure-defaults)
---

# Insecure defaults audit

Adapted for a single agent from Trail of Bits' `insecure-defaults` plugin (CC-BY-SA-4.0); the catalogs in `references/` are theirs, unchanged. The original runs as a multi-agent workflow; here you do the same phases yourself, one after another.

The decisive question is never "is there an insecure literal?" but "does the app **run** with it, and does it reach a security decision?"

## Categories

| Category | Example | Catalog |
|---|---|---|
| Fallback secrets | `SECRET = env.get('KEY') or 'dev'` | `references/fallback-secrets.md` + `.json` |
| Default credentials | seeded `admin` / `admin123` | `references/default-credentials.md` + `.json` |
| Fail-open switches | `getenv('REQUIRE_AUTH', 'false')` | `references/fail-open-security.md` + `.json` |
| Weak crypto | `hashlib.md5(password)` | `references/weak-crypto.md` + `.json` |
| Permissive access | `ACL='public-read'`, `0o666`, CORS `*` | `references/permissive-access.md` + `.json` |
| Debug leakage | `traceback.format_exc()` in a response | `references/debug-features.md` + `.json` |

If `references/` cannot be read, stop and say so. Do not audit from memory.

## 1. Recon

Name the stack, the entry points (server, routes, CLI), the deploy files (service definitions, Dockerfile, env files) and the project's own config wrappers (`get_setting("X", default)` and the like). Note which wrappers can return a default.

## 2. Sweep, one category at a time

Read that category's `.md` (Report when / Skip when, vulnerable and secure pairs) and its `.json` seed patterns. Grep with the seeds (POSIX ERE: `[[:space:]]`, `[0-9]`; never `\s`, `\d`, `\b`), then with patterns you derive for this stack and its config wrappers. Collect candidates as `category:file:line`; do not judge yet. Note per category whether you only used the generic seeds; that is a coverage gap.

## 3. Verify, trying to refute each candidate

Start from "refuted" and stop at the first step that kills it:

1. Is the file reachable in production (not a test, fixture, doc or vendored file outside your scope)?
2. Is the insecure value the one that runs? Configurable (lookup with fallback): does it fail secure instead? A plain `env['K']` crashes, so it is fine. Unconditional (insecure as written): this step cannot refute it.
3. Is the value actually insecure?
4. Does it reach a security decision? Name the sink (signing, session, auth check, password hash, file mode, CORS, response body).
5. Configurable only: does every deployment always supply the variable? Partial or unknown counts as reachable.

An incomplete trace is refuted, not reported.

## 4. Report

For each confirmed finding: category, `file:line`, why it runs, the sink, severity (critical when it hands out access or secrets in production), and the fix. Then the coverage: categories swept, gaps. "No candidates" is a real result but not proof of absence; say so.

For committed secrets use a secret scanner instead (gitleaks, trufflehog); for fixed patterns a linter or Semgrep fits better.
