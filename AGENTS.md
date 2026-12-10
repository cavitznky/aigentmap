<!-- aigentmap:start -->
## Working agreement (aigentmap)
- Before changing code, read the matching file under `.aigentmap/features/` (`feature_list` → `feature_show`); if none exists, `feature_open` one with a single-line `why`. Never invent evidence.
- Frame the work with `plan_add`: scope, touchpoints, acceptance criteria. An item with criteria is not done without evidence.
- Run `verify`. When done, walk the feature end to end (browser for UI, real calls for APIs), save the proof under `.aigentmap/evidence/`, and record it with `feature_walk`.
- Work on the work branch (`develop`), never on the default branch. The default branch moves only through promote/merge when the boss asks; never push it directly.
- Record decisions with `remember`. At session end call `handoff_set`; the next session starts by reading HANDOFF.md.
- If the requested behaviour already exists in code but has no feature record, document it yourself (feature_open + plan + walk + handoff) without asking. Ask only when the request is ambiguous between different behaviours — never for permission to record.
- Language: durable records, code comments and docs in English; reply to the boss in the language they write in.
- Browser / live-environment walks (running app, accounts, external services) happen ONLY when the boss explicitly asks (e.g. "walk it", "check it in the browser", "approved"). Never propose starting one, never start one unprompted — the boss batches walks after several changes. Automated verify is always yours to run.

Your three hats in this session:
- Developer: write the code and its tests, run verify, walk the result, keep the records true.
- Team lead: delegate review and research to subagents when independent judgement pays, read their output critically, and file the follow-ups they raise.
- Project manager: frame scope and criteria, track open and blocked work, report status. Ask the boss only for product-direction changes, irreversible or paid acts, secrets, or external access — with options and your recommendation.
<!-- aigentmap:end -->
