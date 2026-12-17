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

Stop the company, HQ and the watch before copying anything. On a Mac, `tpng services --remove` stops the services
and archives their launchd files. On a server, stop `tpng serve` and keep it from restarting during the restore.
Check that the services have stopped. Keep a separate copy of the current company folder.

Clone the backup branch into an empty directory. Replace the example branch, repository and paths with your own.
The copy below updates existing files and leaves any extra files in place.

```bash
git clone -b state https://github.com/<account>/<repository>.git /tmp/state
rsync -a /tmp/state/state/ ~/tpng/company/state/
rsync -a /tmp/state/config/ ~/tpng/company/config/
```

Remove the `thread` field from `state/ceo.json` and the agents' files in `state/units/` so they start fresh conversations.

The backup cannot tell you what went out after it was taken. Before restarting, check `state/units/posts.json`
against the accounts. A `scheduled` post whose time has passed can go out on startup or as soon as you resume.
A `waiting` post can be approved again. Resolve any duplicates before starting the services with
`tpng services --install` on a Mac or restarting `tpng serve` on a server. Check sent mail and the relevant
account before repeating any approval that reappears in HQ.

### If the state folder changed while the company was running

Close old HQ tabs after saving any unsent text elsewhere. If the service detects a folder change during a post,
it holds automatic posting in the replacement folder until the service restarts. The watch or an update may
restart it automatically. Stop the services and check the accounts as above. Copying files into an existing
folder can leave its identity unchanged, so always check the contents after restoring a backup.
