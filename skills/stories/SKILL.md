---
name: stories
description: Write the build plan docs/STORIES.md for a product - user stories with checkable acceptance criteria, grouped into milestones. Use before building, when the plan is missing, or when it needs reordering.
---

# Writing the build plan (docs/STORIES.md)

Screens show what a product looks like. Stories say what a person does with it. You build and test stories, not screens. The workflow follows bama (daveebbelaar/bama, MIT), adapted for web products.

First read what the project already has: README, `docs/BRIEF.md`, prototypes, presentations, notes, existing code. Find out who uses the product (for example an operator and their customers) and what each of them must do with it on a normal day. What you do not know, assume sensibly and write the assumption under `## Assumptions`.

## Format (the shell parses this - keep it exact)

```markdown
# Build plan: <product>
Accepted: no

## M1 Core loop
Reviewed: no

### S-001 Guest signs up with a phone number
As a guest I enter my number and then see my membership card.
Depends: none
Acceptance:
- [browser] After submitting, the card shows 0 points, on a phone (390) and a desktop (1440).
- [test] A number that already exists does not create a second account.
Status: todo
```

- The line `Accepted: no` at the top is for the final acceptance; only the requirements engineer sets it to `yes`. Without a requirements engineer, leave the line out.
- Milestones are headed `## M1 …`, `## M2 …`, with the line `Reviewed: no` directly below. Only the reviewer sets it to `yes`.
- Every story has exactly one `Status:` line: `todo`, `doing`, `done` or `dropped`.
- One action per story: "Redeem points at the counter", not "Manage points".
- Every acceptance line says how it is checked: `[browser]` in a real browser with a screenshot, `[test]` an automated test, `[manual]` only if a person truly has to try it. "Works well" is not checkable.
- `Depends:` names stories that must be done first.
- Every story traces back to the brief: a main job, a decision or a constraint. The builder may add technical stories titled "Tech: …"; stories added by the reviewer are titled "Review: …", by the acceptance "Acceptance: …".

## Milestones

Each milestone ends with a product someone can really use for a day.

1. **M1 Core loop**: the one thing the product is for, end to end, with real data that survives a restart.
2. Then what daily operation needs: administration, error cases, empty states, permissions, help.
3. Last, what makes it sellable and operable: onboarding a new customer, backups, billing, privacy, polish.

Name them to fit the product. Inside a milestone, stories others depend on come first.

## Leave things out

What nobody needs on day one goes under `## Later`, one line each. What you deliberately do not build goes under `## Dropped` with a reason. Neither counts as open.

## Size

M1 has 5 to 10 stories. More than 60 stories in total means version one is too big; move some to `## Later`.

Write user-facing text in the plan (titles, descriptions) in the company language given in your instructions. Commit STORIES.md before you build.
