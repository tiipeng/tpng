---
name: product-acceptance
description: Accept a finished product against docs/BRIEF.md the way the customer would - every user, every main job, from setup to daily use - and record the verdict in docs/STORIES.md.
---

# Product acceptance

Every milestone is built and reviewed. The reviewer checked each story against its acceptance criteria; you check something else: does the whole product do what the brief promised, for the people who will use it?

## Steps

1. Read `docs/BRIEF.md` again: users, main jobs, decisions, constraints, look.
2. Start like a new customer: open the product where the customer would get it, with fresh made-up data, and go through setup.
3. For every user in the brief, do every main job end to end, on a phone (390) and a desktop (1440), with screenshots (`webapp-testing`). Use it as that person would on a busy day, not as a tester.
4. Check every decision and constraint in the brief: is it met?
5. Compare the look with the reference named in the brief (`impeccable` for the details).

## Verdict in docs/STORIES.md

- Each gap becomes a new story with status `todo` in the milestone it belongs to, titled "Acceptance: …", with checkable acceptance criteria, and that milestone's line goes back to `Reviewed: no`.
- If the product does what the brief promises, set the line at the top to `Accepted: yes (<date>, <evidence: which users and jobs you went through, where the screenshots are>)`.
- Either new stories or `Accepted: yes`, never both.

Commit the change to `docs/STORIES.md`. Change no code. End with a clear verdict and the biggest risk for the customer.
