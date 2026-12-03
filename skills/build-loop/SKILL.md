---
name: build-loop
description: Work through docs/STORIES.md one story at a time - plan, build, test, screenshot, compare, commit - until the product is done. Use whenever you build on the product.
---

# Build loop

One pass takes one story from `todo` to `done`:

```text
pick -> plan -> build -> test -> screenshot -> compare -> fix -> commit -> update STORIES.md
```

Then start the next one right away. You wait for nobody. The loop follows bama's improve-loop (daveebbelaar/bama, MIT), adapted for web products.

## 1. Pick

In `docs/STORIES.md` take the first `todo` story in the earliest unfinished milestone whose dependencies are `done`. Set it to `doing`. Stories added by the reviewer or the acceptance (titled "Review: …" or "Acceptance: …") come first.

If a requirements engineer wrote the plan, it is theirs: you may add technical stories (titled "Tech: …") and change status lines, but changes to what the product does - a story that should be different, dropped or new - you propose to them as a message and keep building meanwhile.

## 2. Plan

Two to five lines: which files change, which data is new, which page shows the story. New data fields get a default so existing data keeps loading. For any interface work use the skill `impeccable`.

## 3. Build test-first

Follow `test-driven-development`: for every `[test]` line write the failing test first, then the code. Real behaviour, no mock-ups: what the acceptance asks for must work with real data and survive a restart. Keep files small and readable. No secrets in code, no real customer data in tests. If something breaks and the cause is not obvious, switch to `systematic-debugging` instead of guessing.

## 4. Test and screenshot

- Run the whole test suite before every commit.
- Check every `[browser]` line in a real browser (skill `webapp-testing`, browser helper from your tools) on a phone (390 wide) and a desktop (1440). Take screenshots of the pages the story touches and look at them.

## 5. Compare

Put screenshot and acceptance side by side. What matters, in this order:

1. Missing or wrong behaviour against the acceptance.
2. Words and flow: names, states, error messages.
3. Structure: wrong order, missing element, overflow.
4. Hierarchy: what is biggest, boldest, seen first.
5. Spacing, alignment, colour, details (the anti-slop list in `impeccable`).

Fix, test and compare again. Three rounds per story at most; if it still fails, set it back to `todo` with a line `Blocker: …` and move on.

## 6. Commit

Before you mark anything done, follow `verification-before-completion`: run the checks and read their output. Then set the story to `done` and commit it with its code - one story per commit, with a message that says what a person can do now. If the product is public, check it there too after the commit.

## Milestone done

When the last story of a milestone is `done`, the shell hands the milestone to the reviewer by itself. Before that, run `insecure-defaults` once over the code the milestone touched and fix what it confirms. Then go straight on with the next milestone. What the reviewer finds arrives as new stories in the old milestone; do those first.

When a bug cost you real time, add a line to LESSONS.md in your folder: cause and rule.

## When you are stuck

Solve it yourself first: another approach, a smaller cut, an assumption written into the plan. If you truly need a decision or a resource you do not have, send the CEO a message with `wake` and work on another story meanwhile. Report `blocked` only when no open story can move without an answer.
