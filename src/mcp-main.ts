#!/usr/bin/env node
/**
 * aigentmap-mcp: the stdio MCP server. One binary for every host (Claude Code,
 * Codex, OpenCode, Antigravity); the host difference is only its config file.
 * The project root is found by walking up from the session's directory to the
 * first `.aigentmap/`; `--project <dir>` overrides it.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { AnySchema } from '@modelcontextprotocol/sdk/server/zod-compat.js';
import { buildTools, type ToolContext } from './tools.js';
import { findProjectRoot } from './store.js';

/** Package version from package.json (dist/mcp-main.js and src/mcp-main.ts sit one level below the root). */
function packageVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8')) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function projectArg(argv: string[]): string | undefined {
  const at = argv.indexOf('--project');
  return at >= 0 && at + 1 < argv.length ? argv[at + 1] : undefined;
}

const explicit = projectArg(process.argv.slice(2));
const root = explicit ?? findProjectRoot(process.cwd());
const ctx: ToolContext = { root };

const instructions = root === undefined
  ? 'aigentmap tools resolve the project .aigentmap/ directory automatically. If a tool refuses with not-initialized, the project is not set up yet: ask the user to run `npx -y -p aigentmap-mcp aigentmap init` (or run it yourself), then call again — no restart needed. When initialized: load the aigentmap tools, call feature_list before exploring code, read the matching feature (feature_open if none), recall relevant decisions, plan with plan_add, verify with the verify tool (never shell the test runner yourself), walk and record with feature_walk, run `npx -y -p aigentmap-mcp aigentmap check` (or `aigentmap check` when installed), and commit code, records and init files together.'
  : 'You are working in an aigentmap project. Before exploring code or changing anything: load the aigentmap tools (feature_list, feature_show, feature_open, recall, plan_list, plan_add, plan_update, verify, feature_walk, remember, handoff_set) and call feature_list first — do not grep or read code before it returns. Read the matching feature with feature_show (open one with feature_open if none matches), and recall decisions/notes touching the area. Start work as a plan item naming its feature. Run tests only through the verify tool — never shell the test runner yourself. Omit paths to auto-scope small changes from git (or pass the changed paths); the full suite is promote\'s job. Fix .aigentmap/scripts/verify.mjs first if it is still a placeholder. Walk the finished feature end to end, save proof under .aigentmap/evidence/ and record it with feature_walk (a code-side walk with saved verify output counts and lets you commit; a browser walk additionally waits for the boss\'s explicit request), then run `aigentmap check` (`npx -y -p aigentmap-mcp aigentmap check` if the CLI is not installed globally) and commit code, records and init-generated files (.gitignore, AGENTS.md, host dirs, .mcp.json/opencode.json) together (message names the feature key). Keep the handoff current with handoff_set so the next session resumes from HANDOFF.md.';

const server = new McpServer({ name: 'aigentmap', version: packageVersion() }, { instructions });
for (const tool of buildTools()) {
  server.registerTool(
    tool.name,
    { description: tool.description, inputSchema: tool.schema as AnySchema },
    async (args: Record<string, unknown>) => {
      const result = await tool.handler(args, ctx);
      if (result.structured !== undefined) {
        return {
          content: [{ type: 'text' as const, text: result.text }],
          structuredContent: result.structured,
          isError: true,
        };
      }
      return { content: [{ type: 'text' as const, text: result.text }] };
    },
  );
}

const transport = new StdioServerTransport(process.stdin, process.stdout);
await server.connect(transport);
process.stdin.once('end', () => void server.close());
