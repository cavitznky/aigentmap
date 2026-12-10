/**
 * Subagent profiles: one body per role, wrapped thinly per host.
 *
 * The bodies in `templates/subagents/` are the product; host formats are
 * adapters and differ only in frontmatter:
 * - Claude Code: `.claude/agents/<name>.md` with name/description/tools.
 * - OpenCode: `.opencode/agents/<name>.md` with description.
 * - Antigravity: `.agents/agents/<name>.md`, body as-is.
 * - Codex: `.codex/agents/<name>.toml` with developer_instructions.
 *
 * init writes all four; a profile the user already edited is refreshed to
 * the current body (the user's own additions inside the body are their
 * responsibility — templates are the shipped starting point).
 */
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { atomicWrite } from './store.js';

export interface SubagentProfile {
  readonly name: string;
  readonly description: string;
  readonly bodyFile: string;
  readonly tools: string;
  readonly antigravityFile?: string;
}

export const SUBAGENT_PROFILES: readonly SubagentProfile[] = [
  {
    name: 'reviewer',
    description: 'Review one change for correctness and security. Writes only the verdict file.',
    bodyFile: 'reviewer.md',
    tools: 'Read, Grep, Glob, Bash',
    antigravityFile: 'reviewer-antigravity.md',
  },
  {
    name: 'researcher',
    description: 'Research one question across several sources. Writes only the sourced brief.',
    bodyFile: 'researcher.md',
    tools: 'Read, Grep, Glob, WebSearch, WebFetch',
    antigravityFile: 'researcher-antigravity.md',
  },
];

function readBody(packageRoot: string, file: string): string {
  return readFileSync(join(packageRoot, 'templates', 'subagents', file), 'utf8').trim();
}

export function claudeAgent(profile: SubagentProfile, body: string): string {
  return [
    '---',
    `name: ${profile.name}`,
    `description: ${profile.description}`,
    `tools: ${profile.tools}`,
    '---',
    '',
    body,
    '',
  ].join('\n');
}

export function opencodeAgent(profile: SubagentProfile, body: string): string {
  return [
    '---',
    `description: ${profile.description}`,
    'mode: subagent',
    '---',
    '',
    body,
    '',
  ].join('\n');
}

export function codexAgentToml(profile: SubagentProfile, body: string): string {
  const escaped = body.replace(/\\/g, '\\\\').replace(/"""/g, '\\"\\"\\"').replace(/\n/g, '\\n');
  return [
    `name = "${profile.name}"`,
    `description = "${profile.description}"`,
    'developer_instructions = """',
    body,
    '"""',
    '',
  ].join('\n');
}

export function antigravityAgent(_profile: SubagentProfile, body: string): string {
  return `${body}\n`;
}

export interface SubagentWrite {
  readonly path: string;
  readonly updated: boolean;
}

/** Writes every profile in every host format under the project root. */
export function writeSubagents(root: string, packageRootDir: string): SubagentWrite[] {
  const written: SubagentWrite[] = [];
  const write = (relPath: string, content: string): void => {
    const target = join(root, relPath);
    const existed = existsSync(target);
    const current = existed ? readFileSync(target, 'utf8') : undefined;
    if (current === content) return;
    mkdirSync(dirname(target), { recursive: true });
    atomicWrite(target, content);
    written.push({ path: relPath, updated: existed });
  };
  for (const profile of SUBAGENT_PROFILES) {
    const body = readBody(packageRootDir, profile.bodyFile);
    write(join('.claude', 'agents', `${profile.name}.md`), claudeAgent(profile, body));
    write(join('.opencode', 'agents', `${profile.name}.md`), opencodeAgent(profile, body));
    write(join('.codex', 'agents', `${profile.name}.toml`), codexAgentToml(profile, body));
    const agBody = profile.antigravityFile !== undefined
      ? readBody(packageRootDir, profile.antigravityFile)
      : body;
    write(join('.agents', 'agents', `${profile.name}.md`), antigravityAgent(profile, agBody));
  }
  return written;
}

export function listSubagentTemplates(packageRootDir: string): string[] {
  const dir = join(packageRootDir, 'templates', 'subagents');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).sort();
}

export function subagentRelPath(root: string, rel: string): string {
  return relative(root, join(root, rel));
}
