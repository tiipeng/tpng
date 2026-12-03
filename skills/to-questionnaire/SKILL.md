---
name: to-questionnaire
description: Turn a decision you can't fully answer into a questionnaire for someone else to fill in.
---

> **How this skill works in this company.** You work on your own; nobody is in the conversation with you. "The user" here is whoever gave you the job: an order from the CEO, the founder's goal, or your own weekly goal. Where the skill says to ask the user, decide from what you know and write your assumption down; a question only someone else can answer goes to them the way your role says. The company's limits and rules always come first. Leave out tools and skills it mentions that you do not have.
>
> Source: mattpocock/skills at fe3b143, MIT. Adapted for tpng: this note, and you settle the recipient and the need yourself instead of interviewing someone.

Turn something the user can't answer alone into a **questionnaire**: a Markdown document they hand to one person to fill in async, or fill out together over a meeting. The recipient holds knowledge the user lacks; the questionnaire pulls it out of them.

**Settle the send, not the subject.** Before writing, settle the _send_ yourself: who it goes to, and what you need back. The questions in the document then target the **gap** between what the recipient knows and what you need.


1. **Who is it going to?** Name the recipient's role, what they know and how much time they have; for the founder, assume little time and no context. This fixes the questionnaire's tone and how much context it must carry. Done when you know who the recipient is and what they know that you don't.

2. **What do you need back?** List the specific decisions or facts you can't resolve alone. Done when you have a concrete list of what you must walk away able to do or decide.

3. **Write the questionnaire.** Draft questions aimed at the gap from steps 1–2, following the Document structure below. Write it in your own folder as `questionnaire-<slug>.md` (slug from the topic) and send it the way your role reaches that person, with the path. Done when the file exists and every item from step 2 is covered by a question.

## Document structure

Frame the document as a **discovery questionnaire**: the user lacks context, the recipient holds it. Order questions most-important-first, since async means you may only get one pass, and group them under `##` headings by theme once there are more than a handful. Write it using the template below.

<questionnaire-template>

# <Questionnaire title>

**Purpose:** why this questionnaire exists and the decision riding on it.

**From:** <the user>, **To:** <the recipient>, **How your answers will be used:** <where they go>

## Context

One paragraph orienting a recipient who wasn't in the user's head. Enough to answer well, not a page.

## How to answer

Deadline and rough effort. Partial answers and "I don't know" are useful: flag anything you're unsure of rather than skipping it.

## <Theme heading>

One `##` section per theme. Under each, its questions, most-important-first. Every question is one idea, never compound, with an answer stub directly beneath, and a one-line _why this matters_ only where the question could be misread or invite a throwaway answer.

<question-example>
### What load is the system expected to handle at launch?

_Why this matters: it decides whether we provision for burst traffic now or defer it._

>
</question-example>

## Anything else?

A closing catch-all: anything we didn't ask that we should know?

</questionnaire-template>
