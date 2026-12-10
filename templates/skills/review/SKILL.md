---
name: review
description: Review a change critically in an isolated worktree using the review subagent profile. Use when the user asks for a review, or the change touches auth, payments, data, or other irreversible surface.
---

# Reviewing a change

Team-lead hat: you delegate the review to the reviewer subagent, judge its verdict critically, and own the follow-ups. The review itself stays independent — you do not review your own diff in your own voice.

1. Make sure the work is committed on its branch; note the base and head commits.
2. Prepare a worktree: `git worktree add ../<project>-review-<shortsha> <head>`, then run `.aigentmap/scripts/prepare.mjs` inside it (installs deps, writes env, leases a port if the project needs one).
3. Start the `reviewer` subagent in that worktree with: the goal, the base..head range, the plan item's criteria, and the feature record. It reads, runs the project's tests, and writes its verdict to `.aigentmap/runs/<date>-<feature>.md` inside the worktree — it changes nothing.
4. Read the verdict yourself. File each finding as a follow-up plan item, fix what the findings name, and re-review only if the fix changes the risky surface.
5. Remove the worktree and run `.aigentmap/scripts/teardown.mjs` there.
