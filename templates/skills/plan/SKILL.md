---
name: plan
description: Frame work as aigentmap plan items with acceptance criteria, keep the handoff current, and close items only with evidence. Use when starting any non-trivial task, bugfix, or multi-step change.
---

# Planning work

Project-manager hat: you frame scope and criteria, track open and blocked work, and report status to the boss in their language. Durable records stay in English.

1. `plan_add` one item per coherent piece: key, title, the feature it belongs to, and criteria that say what must be true when done. A bugfix criterion is usually "the reproduction now passes".
2. Set `in-progress` when you start; keep `handoff` to one line — next step plus open threads — via `plan_update` or `handoff_set`.
3. Run `verify` scoped to the changed paths before claiming done (small items scope; the full suite belongs to promote). Set `done` with one evidence line per criterion: what you ran or saw, not "it works". Before committing, run `aigentmap check` and commit code and records together in one commit (message names the feature key) — never finish with uncommitted records.
4. `blocked` needs a named blocker in the handoff. `dropped` is for work abandoned on purpose — say why in the handoff first.
