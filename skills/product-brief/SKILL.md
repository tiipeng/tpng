---
name: product-brief
description: Write docs/BRIEF.md for a product from everything the company has about it - the founder's material, prototypes, presentations, notes and customer feedback. Use before the build plan is written, or when the product's direction changes.
---

# Product brief

The brief is the single page every later step reads: the build plan, the builder, the reviewer and the final acceptance. The structure follows bama's app-brief (daveebbelaar/bama, MIT), widened for products that are sold to businesses and used by several kinds of people.

## 1. Collect

Read every source before writing: the project's README and docs, prototypes (run them if you can, look at every screen), presentations and their speaker notes, notes, earlier demos, and what the CEO forwarded. Keep a list of every decision, wish and constraint you find, with its source.

## 2. Decide what you can, ask what you cannot

Answer each question below from the sources. Where they say nothing, decide sensibly and mark it "(assumption)". What only the founder or the customer can answer goes under "Open questions" with who can answer it; send them to the CEO in one message.

1. Who pays, and who uses it? Name every kind of user (owner, staff, end customer).
2. What does each of them do today instead, and what is painful about it?
3. What are the three to five things each user does most often? These become the main jobs.
4. What data does it hold? Name the nouns and their important fields.
5. Shape: web app, phone first or desktop first, does it need to work offline, which devices.
6. Integrations: payments, mail, POS, calendars - or none.
7. Look: a reference (prototype, brand, another product) and why.
8. Business: price or model if known, what a customer needs to stkind (setup, data import, training).
9. Constraints: privacy and personal data, legal, hosting, budget.
10. What is out of scope for version one?

## 3. Write docs/BRIEF.md

```markdown
# <Product>

One sentence: what it is and for whom.

## Customer and users
- <role>: <who, what they need>

## Today
<what they do now and what hurts>

## Main jobs
- <role>: 1. … 2. … 3. …

## Data
- <Type>: <fields>

## Shape
<web app, devices, offline, languages>

## Integrations
<…, or "none">

## Look
<reference and why>

## Business
<price/model, what a new customer needs to start>

## Decisions
- <decision> (source: <file or message, date>)

## Constraints
- <privacy, legal, hosting, budget>

## Operations
<what already runs for this product: servers, addresses, databases, backups - keep what the project's docs say>

## Open questions
- <question> - who can answer: <founder / customer> - assumption meanwhile: <…>

## Not in version one
- <item> - <reason>
```

Write it in the company language given in your instructions. Keep it to one or two pages; details belong in the stories.

Done when every section is filled (or says "none"), every decision has a source, and nothing from the collected list is missing.
