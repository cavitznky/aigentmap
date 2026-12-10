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
  ? 'aigentmap tools resolve the project .aigentmap/ directory automatically. If a tool refuses with not-initialized, the project is not set up yet: ask the user to run `npx -y -p aigentmap-mcp aigentmap init` (or run it yourself), then call again — no restart needed. When initialized: read the matching feature record before changing its code, plan work with plan_add, verify with verify, and record walks with feature_walk.'
  : 'You are working in an aigentmap project. Before changing code, check feature_list and read the matching feature with feature_show; start work as a plan item naming its feature. Verify with the verify tool, walk the finished feature end to end and record it with feature_walk, and keep the handoff current with handoff_set so the next session resumes from HANDOFF.md.';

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
