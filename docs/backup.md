# Backup

Every night at 05:30 `server/src/bin/backup.ts` runs as its own launchd service (`<prefix>.backup`). Log: `logs/backup.log`.

## What is backed up

| What | Where to |
|---|---|
| the repositories listed in `backup_repos` (`config/instance.json`) | private GitHub repositories of `github_account`: all branches and tags, except tags of old code (`archiv/*`, `archive/*`) that stay on this Mac |
| the state: the CEO's and the units' memory, `state/`, `config/`, the project data's copies | a branch (`backup_branch`, default `state`) in `backup_state_repo` (default: this code's repository) |
| project data (for example a project's database) | daily local copies in `backups/`, the last 14 days |

The repositories have no remote on purpose: the address is only in the backup, so no agent pushes by itself.
Conversations and `logs/` stay out, because keys could be in them; from the mailbox only the metadata is copied.

## Before every push

The target must be private, and gitleaks checks everything new (`packages/backup/gitleaks.toml`). A finding in code stops
the push of that repository; a finding in the state only takes that file out of the copy. Only the kind and the file are
reported, never a value. The founder hears from the backup only when something did not work.

## Restoring

Clone the state branch and copy its folders back while the services are stopped:

```bash
git clone -b state https://github.com/<account>/<repository>.git /tmp/state
launchctl bootout gui/$(id -u)/<prefix>.service   # stop the company first
rsync -a /tmp/state/state/ ~/tpng/company/state/
rsync -a /tmp/state/config/ ~/tpng/company/config/
```

After a restore the agents start fresh conversations: remove the field `thread` from `state/ceo.json` and from the
files in `state/units/`.
