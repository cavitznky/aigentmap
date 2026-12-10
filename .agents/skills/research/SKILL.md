---
name: research
description: Research one question across several sources (market, competitors, regulation, vendors, libraries) and deliver a sourced brief with a recommendation. Use when a choice needs evidence beyond the codebase.
---

# Researching a question

1. Start the `researcher` subagent with the exact question, the decision it informs, and what the answer must settle.
2. It searches the web and project sources, and writes a brief to `.aigentmap/evidence/<feature-or-topic>/research-<date>.md`: sources cited, options compared, one recommendation with the deciding reason.
3. Read the brief, then record the decision it drove: `remember` for a project-wide choice, or the feature record's decisions when it belongs to one feature. Link the brief as the feature's `source` when it justifies opening the feature.
