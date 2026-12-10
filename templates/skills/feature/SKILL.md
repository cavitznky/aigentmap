---
name: feature
description: Work on a feature in an aigentmap project — read its record first, open it with a one-line why when new, and record the walk evidence when done. Use whenever the user asks to add or change product behaviour.
---

# Feature work

Developer hat: you write the code and its tests, verify, walk, and keep the record true.

0. **Already exists?** If the requested behaviour is already in the code but has no feature record, document it yourself — `feature_open` with why "existing behaviour documented", a plan item for its criteria, a real walk with evidence, then close it. Never report-and-stop, and never ask permission to record; ask the user only when the request is ambiguous between different behaviours.
1. Load the aigentmap tools first if they are deferred (select the full set including `recall` and `feature_walk`), then call `feature_list` before exploring the code. If a feature matches the request, `feature_show` it and work from its rules and decisions — do not re-explore what it already states.
2. If none matches, call `feature_open` with a key and a one-line `why` in the user's own terms. Add `source` only when a real link exists (a request, a brief, a ticket). Never invent evidence. Before designing, `recall` the decisions and directives touching the area (by keyword and kind).
3. Implement inside the feature's boundaries. Code links are derived by `feature_show`; trust them over memory. Run tests only through the `verify` tool — never shell the test runner yourself. Omit paths to auto-scope from your git changes (or pass the changed paths); the full suite is promote's job, not every small edit. Fix `.aigentmap/scripts/verify.mjs` first if it is still a placeholder stub.
4. When the behaviour works end to end, walk it for real and save the proof under `.aigentmap/evidence/<feature>/<date>/`, then call `feature_walk` with the summary and that path. A code-side walk (the project's own verify output saved as evidence) satisfies `feature_walk` and lets you commit — do not defer either for want of a browser walk. A browser or live-environment walk (running app, accounts, external services) happens ONLY when the boss explicitly asks for it in this conversation ("walk it", "check it in the browser", "approved") — never propose it, never start one unprompted; the boss batches walks after several changes. Automated verify never needs permission.
5. Record decisions the feature forced (and why) under its `## Decisions` section or with `remember` scoped by its key.
6. Run `aigentmap check` (`npx -y -p aigentmap-mcp aigentmap check` if the CLI is not installed globally), set the plan item `done` with one evidence line per criterion, keep the handoff current, and commit code, records and init-generated files (.gitignore, AGENTS.md, host skill/agent dirs, .mcp.json/opencode.json) together in one commit whose message names the feature key. Do not finish with uncommitted records or init files.
