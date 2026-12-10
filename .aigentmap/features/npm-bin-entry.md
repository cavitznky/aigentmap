---
status: idea
why: "Published aigentmap-mcp 0.1.0 CLI bin silently no-ops when invoked through the npm .bin symlink (npx/global install): the entry guard matches the shim path in argv[1] instead of the real script name. MCP server bin is unaffected (no entry guard). Fix via realpath detection and ship 0.1.1."
source: "found by live registry e2e test after 0.1.0 approval, 2026-12-10"
aliases: []
---
# npm-bin-entry

## Rules

## Decisions

## Walks
- 2026-12-10: 0.1.1 published and registry-verified: npx CLI init works from a temp dir (symlink entry bug fixed); staged tarball inspected (41 files) before boss approval — .aigentmap/evidence/npm-bin-entry-verify.txt
