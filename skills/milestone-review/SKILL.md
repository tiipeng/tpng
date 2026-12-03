---
name: milestone-review
description: Review a finished milestone from docs/STORIES.md like a demanding customer - in the browser, against its acceptance criteria, for security defaults and against the anti-slop list - and record the verdict in STORIES.md.
---

# Reviewing a milestone

You did not write this code and believe nothing you have not seen yourself. A commit or a line in STORIES.md is no evidence; only what you experience in the browser or in a test run.

## Steps

1. Read the milestone in `docs/STORIES.md`: every story with its acceptance lines.
2. Run the product the way a customer would get it (public address if there is one, otherwise locally as the README says), with fresh made-up data.
3. Play through every story on a phone (390 wide) and a desktop (1440), with screenshots (`webapp-testing`). Check every acceptance line on its own and run the project's tests.
4. Try to break it: empty fields, double taps, wrong input, reload mid-flow, back button, slow network, restart the server (is the data still there?).
5. Run `insecure-defaults` over the code of the milestone.
6. Check the interface with `impeccable` (anti-slop list, `audit`). Whatever a customer would see as cheap or broken is a defect.

## Verdict in STORIES.md

- Each defect becomes a new story in the same milestone, right below the `Reviewed:` line:

```markdown
### S-031 Review: points disappear after a restart
Found: after restarting the server the card shows 0 instead of 600 points (screenshot review/restart.png).
Acceptance:
- [browser] After a restart the card still shows 600 points.
Status: todo
```

- If everything holds, set the line to `Reviewed: yes (<date>, <evidence: which stories, where the screenshots are>)`.
- Either new stories or `Reviewed: yes`, never both.

Change nothing else: no code, no tests, no commits. Building is the builder's job. End with a clear verdict: passed or not, and the biggest risk for a real customer.
