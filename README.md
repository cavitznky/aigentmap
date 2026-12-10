# aigentmap

An MCP server that gives a coding session a durable memory inside the repo: a plan with acceptance criteria, project decisions, and one record per feature — why it exists, its rules, and the proof it was walked end to end. Works with any MCP-capable CLI (Claude Code, Codex, OpenCode, Antigravity); there is no daemon, no hook, and nothing to keep running.

## Why

A coding session is stateless across compactions. Without records it re-explores the code every time, loses *why* decisions were made, and declares work done when tests pass — even if the feature was never actually used. aigentmap keeps those three things in git-tracked files the session reads and writes through 13 small MCP tools, with bounded answers so the records never flood the context.

## Install

No global install needed — `npx` downloads and runs the published package on demand:

```bash
# Set up a project (creates .aigentmap/, AGENTS.md block, skills, hooks):
npx -y -p aigentmap-mcp aigentmap init

# Or install globally:
npm install -g aigentmap-mcp
aigentmap init        # CLI
aigentmap-mcp         # MCP server (stdio)
```

In a terminal, `aigentmap init` asks which clients (Claude Code, Codex, OpenCode, Antigravity) to set up — Enter selects all. Non-interactively: `aigentmap init --client claude,codex`.

## Quickstart

1. Add the MCP server to your CLI (Claude Code and OpenCode project configs are written by `init` in step 2; Codex and Antigravity use global config snippets):

   ```jsonc
   // Claude Code (.mcp.json) / Antigravity (mcp_config.json)
   { "mcpServers": { "aigentmap": { "command": "npx", "args": ["-y", "aigentmap-mcp"] } } }
   ```
   ```toml
   # Codex (~/.codex/config.toml)
   [mcp_servers.aigentmap]
   command = "npx"
   args = ["-y", "aigentmap-mcp"]
   ```
   ```jsonc
   // OpenCode (opencode.json)
   { "mcp": { "aigentmap": { "type": "local", "command": ["npx", "-y", "aigentmap-mcp"] } } }
   ```

2. Set the project up (once per repo):

   ```bash
   npx -y -p aigentmap-mcp aigentmap init   # creates .aigentmap/, AGENTS.md block, skill copies, script stubs
   git add .aigentmap AGENTS.md CLAUDE.md .agents .claude .gitignore
   git commit -m "aigentmap init"
   ```

3. Work normally. The session reads the matching feature record before changing its code, frames work with `plan_add`, runs `verify`, walks the result and records the evidence with `feature_walk`, and keeps `HANDOFF.md` current so the next session resumes where this one stopped.

## The loop

```
read the feature record (or open one with a one-line why)
→ plan_add: scope + acceptance criteria
→ implement + tests, verify scoped
→ walk it for real; save proof under .aigentmap/evidence/; feature_walk
→ decisions with remember; handoff_set; commit code + records together
→ CI: aigentmap check (evidence per criterion, active features carry a why)
```

Enforcement lives at merge time (`aigentmap check` in CI), not in the session: nothing refuses you mid-work, and the gate cannot be talked around.

**Guarantee layers** (strongest last): the working agreement in AGENTS.md guides; MCP tool refusals stop evidence-free closes at write time; a repo commit-msg hook (`.aigentmap/hooks/commit-msg`, installed by init) refuses a code commit that carries no `.aigentmap/` update — the hook lives inside the tracked records directory so it exists on every branch, never only on the work branch; and CI `aigentmap check --base <ref>` repeats the records-travel rule plus evidence checks on the whole range — the layer nobody can skip locally.

**Work branch:** `init` detects the default branch, records it in local config, and switches you to `develop` (created from the default branch when missing; `--work-branch <name>` renames it, `--on-current-branch` keeps you put). The commit-msg hook refuses commits on the default branch unless the message carries `aigentmap:promote` — the default branch moves only through promote or merge, when you ask.

## Tools

`feature_open · feature_list · feature_show · feature_walk · plan_add · plan_update · plan_list · plan_show · remember · recall · forget · verify · handoff_set`

## Layout of an aigentmap project

```
.aigentmap/
  plan.json            items with criteria, evidence, handoff
  memory.json          decisions and notes
  features/<key>.md    why, rules, decisions, walks (code links derived, never stored)
  evidence/<feature>/  walk proof: screenshots, logs, responses
  HANDOFF.md           generated, gitignored, regenerated from plan.json
  scripts/             prepare/verify/teardown for this project
```

## Development

```bash
npm install
npm run verify     # typecheck + build + tests
npm run build      # emits dist/ (binaries: aigentmap-mcp, aigentmap)
```

Requires Node ≥ 20.
