#!/usr/bin/env node
/**
 * aigentmap CLI: `init` (set a project up), `status` (read its records),
 * `check` (the CI gate). Host-agnostic by design: init writes the shared
 * AGENTS.md block plus per-host config snippets; it never overwrites a file
 * the user already has — it appends inside markers or reports the conflict.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, basename } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { listFeatures, parseFrontmatter, parseWalks } from './feature.js';
import { regenerateHandoff } from './handoff.js';
import { migrateProject } from './migrate.js';
import { loadMemory } from './memory.js';
import { loadPlan } from './plan.js';
import { applyPromote, planPromote } from './promote.js';
import { writeSubagents } from './subagents.js';
import { findWorkspacePrimary, workspacePath } from './workspace.js';
import { atomicWrite, entryBasename, findProjectRoot, hasRecordsDir, readText, today, recordsDir } from './store.js';

export const AGENTS_MARKER_START = '<!-- aigentmap:start -->';
export const AGENTS_MARKER_END = '<!-- aigentmap:end -->';

export const AGENTS_BLOCK = `${AGENTS_MARKER_START}
## Working agreement (aigentmap)
- Before exploring code or changing anything, load the aigentmap tools — your first calls are the tool load and \`feature_list\`; do not grep or read code before \`feature_list\` returns. Then read the matching file under \`.aigentmap/features/\` (\`feature_show\`); if none exists, \`feature_open\` one with a single-line \`why\`. Before designing, \`recall\` the decisions and directives touching the area. Never invent evidence.
- Frame the work with \`plan_add\`: scope, touchpoints, acceptance criteria. An item with criteria is not done without evidence.
- Run tests only through \`verify\` — never shell the test runner yourself. Omit paths to auto-scope from your git changes (or pass the changed paths); the full suite is promote's job. Fix the verify.mjs stub first if it is still a placeholder. When done, walk the feature end to end (browser for UI, real calls for APIs), save the proof under \`.aigentmap/evidence/\`, and record it with \`feature_walk\` — a code-side walk (saved verify output) counts for \`feature_walk\` and the commit; only a browser/live walk additionally waits for the boss's explicit request and never blocks the commit. Run \`aigentmap check\` (\`npx -y -p aigentmap-mcp aigentmap check\` if the CLI is not installed globally) and commit code, records and init-generated files (.gitignore, AGENTS.md, host dirs, .mcp.json/opencode.json) together (the commit message names the feature key).
- Work on the work branch (\`develop\`), never on the default branch. The default branch moves only through promote/merge when the boss asks; never push it directly.
- Record decisions with \`remember\`. At session end call \`handoff_set\`; the next session starts by reading HANDOFF.md.
- If the requested behaviour already exists in code but has no feature record, document it yourself (feature_open + plan + walk + handoff) without asking. Ask only when the request is ambiguous between different behaviours — never for permission to record.
- Language: durable records, code comments and docs in English; reply to the boss in the language they write in.
- Browser / live-environment walks (running app, accounts, external services) happen ONLY when the boss explicitly asks (e.g. "walk it", "check it in the browser", "approved"). Never propose starting one, never start one unprompted — the boss batches walks after several changes. Automated verify is always yours to run.

Your three hats in this session:
- Developer: write the code and its tests, run verify, walk the result, keep the records true.
- Team lead: delegate review and research to subagents when independent judgement pays, read their output critically, and file the follow-ups they raise.
- Project manager: frame scope and criteria, track open and blocked work, report status. Ask the boss only for product-direction changes, irreversible or paid acts, secrets, or external access — with options and your recommendation.
${AGENTS_MARKER_END}`;

export type ClientId = 'claude' | 'codex' | 'opencode' | 'antigravity';

export const INIT_CLIENTS: readonly ClientId[] = ['claude', 'codex', 'opencode', 'antigravity'];

const CLIENT_LABELS: Record<ClientId, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  antigravity: 'Antigravity',
};

const CLIENT_SNIPPETS: Record<ClientId, string> = {
  claude: 'Claude Code (.mcp.json):        { "mcpServers": { "aigentmap": { "command": "npx", "args": ["-y", "aigentmap-mcp"] } } }',
  antigravity: 'Antigravity (mcp_config.json):  { "mcpServers": { "aigentmap": { "command": "npx", "args": ["-y", "aigentmap-mcp"] } } }',
  codex: 'Codex (~/.codex/config.toml):  [mcp_servers.aigentmap] command = "npx" args = ["-y", "aigentmap-mcp"]',
  opencode: 'OpenCode (opencode.json):       { "mcp": { "aigentmap": { "type": "local", "command": ["npx", "-y", "aigentmap-mcp"] } } }',
};

function hostSnippets(clients: readonly ClientId[]): string {
  return INIT_CLIENTS.filter((c) => clients.includes(c)).map((c) => CLIENT_SNIPPETS[c]).join('\n');
}

/**
 * Parses a client selection: comma/space-separated names or 1-based numbers
 * in INIT_CLIENTS order; empty input or "all" selects every client. Returns
 * clients in canonical order without duplicates; throws on unknown tokens.
 */
export function parseClientSelection(input: string): ClientId[] {
  const tokens = input.trim().toLowerCase().split(/[\s,]+/).filter((t) => t !== '');
  if (tokens.length === 0 || tokens.includes('all')) return [...INIT_CLIENTS];
  const picked = new Set<ClientId>();
  for (const token of tokens) {
    const byNumber = /^[1-4]$/.test(token) ? INIT_CLIENTS[Number(token) - 1] : undefined;
    const byName = token === 'claude-code' ? 'claude' : (INIT_CLIENTS.find((c) => c === token));
    const client = byNumber ?? byName;
    if (client === undefined) {
      throw new Error(`Unknown client "${token}". Valid: claude, codex, opencode, antigravity, all — or numbers 1-4.`);
    }
    picked.add(client);
  }
  return INIT_CLIENTS.filter((c) => picked.has(c));
}

/**
 * Asks which clients to set up when init runs interactively in a terminal.
 * Non-TTY runs (agents, CI, pipes) never prompt and default to all clients.
 * Called before initProject writes anything, so Ctrl+C aborts cleanly.
 */
async function promptClients(): Promise<ClientId[]> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return [...INIT_CLIENTS];
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log('Which clients should aigentmap set up? (core records are always written)');
    INIT_CLIENTS.forEach((client, i) => console.log(`  ${i + 1}) ${CLIENT_LABELS[client]}`));
    for (;;) {
      const answer = await rl.question('Enter numbers/names comma-separated, or Enter for all: ');
      try {
        return parseClientSelection(answer);
      } catch (error) {
        console.log(`  ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  } finally {
    rl.close();
  }
}

function packageRoot(): string {
  // dist/cli.js -> package root is one level up; src/cli.ts (tests) the same.
  return join(dirname(fileURLToPath(import.meta.url)), '..');
}

function copySkills(root: string, actions: string[], clients: readonly ClientId[]): void {
  const source = join(packageRoot(), 'templates', 'skills');
  if (!existsSync(source)) return;
  // Claude reads .claude/skills; Codex, OpenCode and Antigravity read the
  // shared .agents/skills (written once when any of them is selected).
  const destBases: string[] = [];
  if (clients.some((c) => c === 'codex' || c === 'opencode' || c === 'antigravity')) destBases.push(join(root, '.agents', 'skills'));
  if (clients.includes('claude')) destBases.push(join(root, '.claude', 'skills'));
  for (const destBase of destBases) {
    for (const skill of readdirSync(source)) {
      const from = join(source, skill);
      const to = join(destBase, skill);
      // An empty leftover directory (skills removed by hand) is not a skill:
      // only an existing SKILL.md counts as installed. A stale copy is
      // refreshed, so re-running init upgrades skill wording too.
      const destFile = join(to, 'SKILL.md');
      const fresh = readFileSync(join(from, 'SKILL.md'), 'utf8');
      if (existsSync(destFile) && readFileSync(destFile, 'utf8') === fresh) continue;
      const existed = existsSync(destFile);
      mkdirSync(dirname(to), { recursive: true });
      cpSync(from, to, { recursive: true });
      actions.push(`${existed ? 'skill updated' : 'skill copied'}: ${relative(root, to)}`);
    }
  }
}

function sameJsonValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Project-scope MCP registration for Claude Code: writes/merges `.mcp.json`
 * at the repo root so `claude mcp list` sees the aigentmap server. Existing
 * servers are preserved; an existing aigentmap entry with a different
 * command, or a config that is not valid JSON, is left untouched and said.
 */
function writeClaudeMcpConfig(root: string, actions: string[]): void {
  const path = join(root, '.mcp.json');
  const desired = { command: 'npx', args: ['-y', 'aigentmap-mcp'] };
  const existing = readText(path);
  if (existing === undefined) {
    atomicWrite(path, `${JSON.stringify({ mcpServers: { aigentmap: desired } }, null, 2)}\n`);
    actions.push('.mcp.json created (aigentmap server)');
    return;
  }
  let parsed: Record<string, unknown>;
  try {
    const value: unknown = JSON.parse(existing);
    if (!isPlainRecord(value)) throw new Error('top level is not an object');
    parsed = value;
  } catch {
    actions.push('.mcp.json is not valid JSON — left untouched; add the aigentmap server manually');
    return;
  }
  const servers = isPlainRecord(parsed['mcpServers']) ? parsed['mcpServers'] : {};
  const current = servers['aigentmap'];
  if (current !== undefined) {
    if (!sameJsonValue(current, desired)) {
      actions.push('.mcp.json already defines aigentmap differently — left untouched');
    }
    return;
  }
  parsed['mcpServers'] = { ...servers, aigentmap: desired };
  atomicWrite(path, `${JSON.stringify(parsed, null, 2)}\n`);
  actions.push('.mcp.json: aigentmap server added');
}

/**
 * Project-scope MCP registration for OpenCode: writes/merges `opencode.json`
 * (or an existing `opencode.jsonc`) with the aigentmap local server. Same
 * preservation rules as the Claude writer.
 */
function writeOpencodeMcpConfig(root: string, actions: string[]): void {
  const jsonPath = join(root, 'opencode.json');
  const jsoncPath = join(root, 'opencode.jsonc');
  const path = existsSync(jsonPath) ? jsonPath : (existsSync(jsoncPath) ? jsoncPath : jsonPath);
  const fileName = basename(path);
  const desired = { type: 'local', command: ['npx', '-y', 'aigentmap-mcp'] };
  const existing = readText(path);
  if (existing === undefined) {
    atomicWrite(path, `${JSON.stringify({ mcp: { aigentmap: desired } }, null, 2)}\n`);
    actions.push(`${fileName} created (aigentmap server)`);
    return;
  }
  let parsed: Record<string, unknown>;
  try {
    const value: unknown = JSON.parse(existing);
    if (!isPlainRecord(value)) throw new Error('top level is not an object');
    parsed = value;
  } catch {
    actions.push(`${fileName} is not valid JSON — left untouched; add the aigentmap server manually`);
    return;
  }
  const mcp = isPlainRecord(parsed['mcp']) ? parsed['mcp'] : {};
  const current = mcp['aigentmap'];
  if (current !== undefined) {
    if (!sameJsonValue(current, desired)) {
      actions.push(`${fileName} already defines aigentmap differently — left untouched`);
    }
    return;
  }
  parsed['mcp'] = { ...mcp, aigentmap: desired };
  atomicWrite(path, `${JSON.stringify(parsed, null, 2)}\n`);
  actions.push(`${fileName}: aigentmap server added`);
}

/**
 * Writes project-scope MCP configs for the selected clients. Claude and
 * OpenCode have project config files; Codex and Antigravity keep using
 * global config snippets (printed by init, never written from a project).
 */
function writeMcpConfigs(root: string, actions: string[], clients: readonly ClientId[]): void {
  if (clients.includes('claude')) writeClaudeMcpConfig(root, actions);
  if (clients.includes('opencode')) writeOpencodeMcpConfig(root, actions);
}

function appendOnce(path: string, marker: string, block: string, actions: string[], label: string): void {
  const existing = readText(path);
  if (existing !== undefined && existing.includes(marker)) return;
  const next = existing === undefined ? `${block}\n` : `${existing.replace(/\n*$/, '\n')}\n${block}\n`;
  atomicWrite(path, next);
  actions.push(label);
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Refreshes the marker-delimited block in place: re-running init upgrades a
 * project to the current wording without touching anything outside the
 * markers. An up-to-date block is left alone (no action recorded).
 */
function refreshBlock(path: string, block: string, actions: string[], label: string): void {
  const existing = readText(path);
  if (existing === undefined) {
    atomicWrite(path, `${block}\n`);
    actions.push(label);
    return;
  }
  const pattern = new RegExp(`${escapeRegExp(AGENTS_MARKER_START)}[\\s\\S]*?${escapeRegExp(AGENTS_MARKER_END)}`);
  if (!pattern.test(existing)) {
    const next = `${existing.replace(/\n*$/, '\n')}\n${block}\n`;
    atomicWrite(path, next);
    actions.push(label);
    return;
  }
  const next = existing.replace(pattern, block);
  if (next !== existing) {
    atomicWrite(path, next);
    actions.push(label);
  }
}

export interface InitOptions {
  /** Work branch to switch to (created from the default branch when missing). Default: develop. */
  workBranch?: string;
  /** Switch to the work branch during init. Default: true when git is present. */
  switchBranch?: boolean;
  /** Skip writing the init files onto the default branch too. Default: write (records exist on every branch). */
  writeOnDefault?: boolean;
  /** Additional workspace repositories (paths or git urls); written to .aigentmap/workspace.json. */
  addRepositories?: string[];
  /** Host clients to write adapters for. Default: all clients. Core records and the AGENTS block are always written. */
  clients?: readonly ClientId[];
}

export function detectStack(root: string): { label: string; verifySuggestion: string; prepareSuggestion?: string; composeService?: string } {
  const has = (f: string) => existsSync(join(root, f));
  if (has('vendor/bin/sail') || (has('docker-compose.yml') && has('artisan'))) {
    return { label: 'Laravel (Sail)', verifySuggestion: "['run', 'test'] via vendor/bin/sail (edit stub)", composeService: 'laravel.test' };
  }
  // A Node project with its own verify/test script verifies on the host
  // even when a compose file exists just to run the app (the Sail case
  // above is PHP-specific and already returned).
  if (has('package.json')) {
    const pkgText = readText(join(root, 'package.json'));
    if (pkgText !== undefined) {
      try {
        const pkg = JSON.parse(pkgText) as { scripts?: Record<string, unknown> };
        if (typeof pkg.scripts?.['verify'] === 'string') return { label: 'Node', verifySuggestion: "['run', 'verify']" };
        if (typeof pkg.scripts?.['test'] === 'string') return { label: 'Node', verifySuggestion: "['test']" };
      } catch { /* not valid JSON: fall through to the compose heuristic */ }
    }
  }
  if (has('docker-compose.yml') || has('compose.yaml') || has('compose.yml')) {
    return { label: 'Docker Compose', verifySuggestion: "run the test command inside the app service (docker compose exec <svc> ...)", composeService: 'app' };
  }
  if (has('package.json')) {
    const pm = existsSync(join(root, 'pnpm-lock.yaml')) ? 'pnpm' : existsSync(join(root, 'yarn.lock')) ? 'yarn' : 'npm';
    return { label: 'Node', verifySuggestion: pm === 'npm' ? "['test']" : "['run', 'verify']" };
  }
  if (has('composer.json')) return { label: 'PHP', verifySuggestion: "['run', 'test'] via composer" };
  if (has('go.mod')) return { label: 'Go', verifySuggestion: "go test ./..." };
  if (has('Cargo.toml')) return { label: 'Rust', verifySuggestion: 'cargo test' };
  if (has('pyproject.toml') || has('pytest.ini')) return { label: 'Python', verifySuggestion: 'python3 -m pytest' };
  return { label: 'unknown', verifySuggestion: "['test'] (edit stub)" };
}

export interface InitResult {
  actions: string[];
  snippets: string;
  defaultBranch: string;
  workBranch: string;
  onDefaultBranch: boolean;
}

export function initProject(root: string, options: InitOptions = {}): InitResult {
  const actions: string[] = [];
  const requested = options.clients ?? INIT_CLIENTS;
  const clients = INIT_CLIENTS.filter((c) => requested.includes(c));
  const selectedClients: readonly ClientId[] = clients.length > 0 ? clients : INIT_CLIENTS;
  const dir = recordsDir(root);
  for (const sub of ['features', 'evidence', 'scripts']) {
    mkdirSync(join(dir, sub), { recursive: true });
  }
  const planFile = join(dir, 'plan.json');
  if (!existsSync(planFile)) {
    atomicWrite(planFile, `${JSON.stringify({ format: 2, items: [] }, null, 2)}\n`);
    actions.push('.aigentmap/plan.json created');
  }
  const memoryFile = join(dir, 'memory.json');
  if (!existsSync(memoryFile)) {
    atomicWrite(memoryFile, `${JSON.stringify({ format: 2, entries: [] }, null, 2)}\n`);
    actions.push('.aigentmap/memory.json created');
  }
  const verifyStub = join(dir, 'scripts', 'verify.mjs');
  if (!existsSync(verifyStub)) {
    const stack = detectStack(root);
    let base = "['test', ...(process.argv.length > 2 ? ['--', ...process.argv.slice(2)] : [])]";
    let label = 'npm test';
    if (stack.label === 'Laravel (Sail)') {
      base = "['test']";
      label = 'vendor/bin/sail test';
    } else if (stack.label === 'Docker Compose') {
      base = `['exec', '${stack.composeService ?? 'app'}', 'sh', '-lc', "<your test command>"]`;
      label = `docker compose exec ${stack.composeService ?? 'app'} <command> (edit stub)`;
    } else {
      try {
        const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
        if (typeof pkg.scripts?.['verify'] === 'string') {
          // Scoped runs (paths forwarded by the verify tool) go to the test
          // script only; no paths means the project's full verify command.
          base = typeof pkg.scripts['test'] === 'string'
            ? "process.argv.length > 2 ? ['run', 'test', '--', ...process.argv.slice(2)] : ['run', 'verify']"
            : "['run', 'verify']";
          label = 'npm run verify';
        }
      } catch { /* no Node manifest: keep the generic stub */ }
    }
    atomicWrite(verifyStub, [
      `// Project check command (${label}) — ${stack.label}. Edit to your runner (vitest, pytest, go test, cargo test, sail test, ...).`,
      '// aigentmap verify runs: node .aigentmap/scripts/verify.mjs [paths...]',
      "import { spawnSync } from 'node:child_process';",
      stack.label === 'Laravel (Sail)'
        ? "const r = spawnSync('vendor/bin/sail', ['test'], { stdio: 'inherit' });"
        : stack.label === 'Docker Compose'
          ? `const r = spawnSync('docker', ['compose', ...${base}], { stdio: 'inherit' });`
          : `const r = spawnSync('npm', ${base}, { stdio: 'inherit' });`,
      'process.exit(r.status ?? 1);',
      '',
    ].join('\n'));
    actions.push(`.aigentmap/scripts/verify.mjs stub created (${label}; ${stack.label} — edit to your test command)`);
  }
  if (options.addRepositories !== undefined && options.addRepositories.length > 0) {
    const primaryName = basename(root);
    const entries: Array<{ name: string; path: string; remote?: string; role: 'primary' | 'member' }> = [
      { name: primaryName, path: primaryName, role: 'primary' },
    ];
    for (const raw of options.addRepositories) {
      const abs = resolve(root, raw);
      const name = basename(abs);
      const remote = gitOut(abs, ['remote', 'get-url', 'origin']);
      entries.push({
        name,
        path: relative(dirname(root), abs),
        ...(remote !== '' ? { remote } : {}),
        role: 'member',
      });
    }
    const ws = { format: 2 as const, repositories: entries };
    atomicWrite(workspacePath(root), `${JSON.stringify(ws, null, 2)}\n`);
    actions.push(`workspace: ${entries.length} repositories (${entries.map((e) => e.name).join(', ')})`);
  }
  const defaultBranchEarly = detectDefaultBranch(root);
  const workBranchEarly = options.workBranch ?? 'develop';
  const onWorkEarly = gitOut(root, ['branch', '--show-current']) === workBranchEarly;
  if (options.writeOnDefault !== false && !onWorkEarly) {
    try {
      const before = gitOut(root, ['branch', '--show-current']);
      if (before === defaultBranchEarly) {
        execFileSync('git', ['-C', root, 'update-ref', `refs/heads/${workBranchEarly}`, 'HEAD']);
        actions.push(`work branch ${workBranchEarly} created from ${defaultBranchEarly} (init records land on both branches)`);
      }
    } catch { /* not a git repo yet */ }
  }
  // The hook must exist on every branch, including the default: writing the
  // file only on the work branch leaves the default branch unprotected after
  // a switch. Install it into .git/hooks too — that copy is branch-independent.
  try {
    const gitHooksDir = gitOut(root, ['rev-parse', '--git-path', 'hooks']);
    if (gitHooksDir !== '') {
      const localHook = join(root, gitHooksDir, 'commit-msg');
      if (readText(localHook) !== COMMIT_MSG_HOOK) {
        mkdirSync(dirname(localHook), { recursive: true });
        atomicWrite(localHook, COMMIT_MSG_HOOK);
        chmodSync(localHook, 0o755);
        actions.push('.git/hooks/commit-msg installed (branch-independent copy)');
      }
    }
  } catch { /* not a git repo yet */ }
  refreshBlock(join(root, 'AGENTS.md'), AGENTS_BLOCK, actions, 'AGENTS.md aigentmap block written');
  if (selectedClients.includes('claude')) {
    const claudeMd = join(root, 'CLAUDE.md');
    if (!existsSync(claudeMd)) {
      atomicWrite(claudeMd, '@AGENTS.md\n');
      actions.push('CLAUDE.md created (@AGENTS.md import)');
    } else if (!(readText(claudeMd) ?? '').includes('@AGENTS.md')) {
      atomicWrite(claudeMd, `${(readText(claudeMd) as string).replace(/\n*$/, '\n')}\n@AGENTS.md\n`);
      actions.push('CLAUDE.md: @AGENTS.md import appended');
    }
  }
  copySkills(root, actions, selectedClients);
  for (const w of writeSubagents(root, packageRoot(), selectedClients)) {
    actions.push(`${w.updated ? 'subagent updated' : 'subagent written'}: ${w.path}`);
  }
  writeMcpConfigs(root, actions, selectedClients);
  appendOnce(join(root, '.gitignore'), '.aigentmap/HANDOFF.md', '.aigentmap/HANDOFF.md', actions, '.gitignore: HANDOFF.md ignored');
  const hookPath = join(dir, 'hooks', 'commit-msg');
  if (readText(hookPath) !== COMMIT_MSG_HOOK) {
    mkdirSync(join(dir, 'hooks'), { recursive: true });
    atomicWrite(hookPath, COMMIT_MSG_HOOK);
    chmodSync(hookPath, 0o755);
    actions.push('.aigentmap/hooks/commit-msg written (records must travel with code; default branch protected)');
  }
  try {
    let current = '';
    try {
      current = execFileSync('git', ['-C', root, 'config', '--get', 'core.hooksPath'], { encoding: 'utf8' }).trim();
    } catch { current = ''; }
    if (current === '' || current === '.aigentmap/hooks') {
      execFileSync('git', ['-C', root, 'config', 'core.hooksPath', '.git/hooks']);
      if (current === '') actions.push('git core.hooksPath set to .git/hooks (local config)');
      else if ((current as string) !== '.git/hooks') actions.push('git core.hooksPath updated to .git/hooks (local config)');
    }
  } catch { /* not a git repo yet: hook file is ready when git is */ }
  const defaultBranch = detectDefaultBranch(root);
  const workBranch = options.workBranch ?? 'develop';
  const currentBranch = gitOut(root, ['branch', '--show-current']);
  const onDefaultBranch = currentBranch === defaultBranch;
  try {
    const configured = gitConfigValue(root, 'defaultBranch');
    if (configured !== defaultBranch) {
      execFileSync('git', ['-C', root, 'config', 'aigentmap.defaultBranch', defaultBranch]);
      actions.push(`git config aigentmap.defaultBranch set to ${defaultBranch} (local config)`);
    }
  } catch { /* not a git repo yet */ }
  try {
    const workConfigured = gitConfigValue(root, 'workBranch');
    // The user's current branch IS the work branch when it is neither the
    // default branch nor named otherwise (--work-branch wins explicitly).
    const effectiveWorkBranch = options.workBranch ?? (
      currentBranch !== '' && currentBranch !== defaultBranch ? currentBranch : workBranch
    );
    if (workConfigured !== effectiveWorkBranch) {
      execFileSync('git', ['-C', root, 'config', 'aigentmap.workBranch', effectiveWorkBranch]);
      actions.push(`git config aigentmap.workBranch set to ${effectiveWorkBranch} (local config)`);
    }
  } catch { /* not a git repo yet */ }
  const shouldSwitch = options.switchBranch !== false;
  const wanted = options.workBranch; // explicit --work-branch only; otherwise stay put
  if (shouldSwitch && wanted !== undefined && wanted !== '' && currentBranch !== wanted) {
    const exists = gitOut(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${wanted}`]) !== '';
    if (exists) {
      try {
        execFileSync('git', ['-C', root, 'switch', wanted]);
        actions.push(`switched to work branch ${wanted}`);
      } catch {
        actions.push(`could not switch to ${wanted}; run: git switch ${wanted}`);
      }
    } else if (onDefaultBranch) {
      try {
        execFileSync('git', ['-C', root, 'switch', '-c', wanted]);
        actions.push(`created and switched to work branch ${wanted} (from ${defaultBranch})`);
      } catch {
        actions.push(`could not create ${wanted}; run: git switch -c ${wanted}`);
      }
    } else {
      actions.push(`on branch ${currentBranch}; work happens here — pass --work-branch ${wanted} to move, default branch ${defaultBranch} stays protected by the hook`);
    }
  } else if (shouldSwitch && onDefaultBranch && currentBranch === defaultBranch) {
    // On the default branch with no explicit work branch named: develop.
    const target = workBranch;
    const exists = gitOut(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${target}`]) !== '';
    if (exists) {
      try {
        execFileSync('git', ['-C', root, 'switch', target]);
        actions.push(`switched to work branch ${target}`);
      } catch {
        actions.push(`could not switch to ${target}; run: git switch ${target}`);
      }
    } else {
      try {
        execFileSync('git', ['-C', root, 'switch', '-c', target]);
        actions.push(`created and switched to work branch ${target} (from ${defaultBranch})`);
      } catch {
        actions.push(`could not create ${target}; run: git switch -c ${target}`);
      }
    }
  } else if (shouldSwitch && currentBranch !== '' && currentBranch !== defaultBranch) {
    actions.push(`on branch ${currentBranch}; work happens here — recorded as the work branch (default branch ${defaultBranch} stays protected by the hook)`);
  }
  regenerateHandoff(root, today());
  const afterBranch = gitOut(root, ['branch', '--show-current']);
  const finalWork = gitConfigValue(root, 'workBranch');
  return { actions, snippets: hostSnippets(selectedClients), defaultBranch, workBranch: finalWork !== '' ? finalWork : workBranch, onDefaultBranch: afterBranch === defaultBranch };
}

export function statusProject(root: string): string {
  const plan = loadPlan(root);
  const features = listFeatures(root);
  const memory = loadMemory(root);
  const open = plan.items.filter((i) => i.status !== 'done' && i.status !== 'dropped');
  const branch = gitOut(root, ['branch', '--show-current']);
  const def = detectDefaultBranch(root);
  const lines = [
    `aigentmap project at ${root}`,
    branch !== '' ? `branch: ${branch}${branch === def ? ' (DEFAULT — commits need aigentmap:promote)' : ''}` : 'branch: (detached or no git)',
    `plan: ${plan.items.length} items (${open.length} open)`,
    ...open.map((i) => `  ${i.key} (${i.status})${i.feature !== undefined ? ` [${i.feature}]` : ''}: ${i.title}`),
    `features: ${features.length}`,
    ...features.map((f) => `  ${f.key} (${f.frontmatter.status}): ${f.frontmatter.why || '(no why recorded)'}`),
    `memory: ${memory.entries.length} records`,
  ];
  return lines.join('\n');
}

export interface CheckResult {
  problems: string[];
  warnings: string[];
}

const SOURCE_FILE = /\.(ts|tsx|js|jsx|mjs|cjs|py|rb|go|php|rs|java|cs)$/;

/**
 * The records-travel rule over a commit range: a change that touches source
 * files must update `.aigentmap/` in the same range, name a feature key in a
 * commit message, or carry the explicit `aigentmap:skip` escape in a message.
 * Pure over its inputs so the CI check and tests share one definition; the
 * commit-msg hook shell script below mirrors it at commit time.
 */
export function diffProblems(changedFiles: string[], messages: string[], featureKeys: string[]): string[] {
  const source = changedFiles.filter((f) => SOURCE_FILE.test(f));
  if (source.length === 0) return [];
  const record = (f: string) =>
    f.startsWith('.aigentmap/features/') ||
    f.startsWith('.aigentmap/evidence/') ||
    f === '.aigentmap/plan.json' ||
    f === '.aigentmap/memory.json';
  if (changedFiles.some(record)) return [];
  const joined = messages.join('\n');
  if (joined.includes('aigentmap:skip')) return [];
  if (featureKeys.some((k) => joined.includes(k))) return [];
  return [`code changed (${source.length} source file(s) in range) without a .aigentmap/ record update. Update the records in the same commit, name a feature key in the commit message, or add aigentmap:skip to the message for a change that truly touches no record.`];
}

const COMMIT_MSG_HOOK = `#!/bin/sh
# aigentmap commit gate: source changes travel with their records, and the
# default branch only moves through an explicit promote (tag or merge).
# Mirrors aigentmap check --base (src/cli.ts diffProblems).
msg_file="$1"
branch=$(git symbolic-ref --short HEAD 2>/dev/null || echo detached)
msg=$(cat "$msg_file" 2>/dev/null)
defbranch=$(git symbolic-ref refs/remotes/origin/HEAD 2>/dev/null | sed 's#.*/##' || echo "")
[ -z "$defbranch" ] && defbranch=$(git config aigentmap.defaultBranch 2>/dev/null || echo "")
if [ -n "$defbranch" ] && [ "$branch" = "$defbranch" ]; then
  case "$msg" in
    *aigentmap:promote*) ;;
    *) echo "aigentmap: on default branch '$branch'. Work on a work branch; move this branch only via promote (commit tagged aigentmap:promote by the boss) or a merge of a work branch." >&2; exit 1 ;;
  esac
fi
files=$(git diff --cached --name-only)
src=$(printf '%s\n' "$files" | grep -E '\\.(ts|tsx|js|jsx|mjs|cjs|py|rb|go|php|rs|java|cs)$' || true)
[ -z "$src" ] && exit 0
printf '%s\n' "$files" | grep -E '^\.aigentmap/(plan\.json|memory\.json|features/|evidence/)' >/dev/null && exit 0
case "$msg" in *aigentmap:skip*) exit 0 ;; esac
if [ -d .aigentmap/features ]; then
  for f in .aigentmap/features/*.md; do
    [ -e "$f" ] || continue
    key=$(basename "$f" .md)
    case "$msg" in *"$key"*) exit 0 ;; esac
  done
fi
echo "aigentmap: source files changed without a .aigentmap/ record update." >&2
echo "Update the records in this commit, name a feature key in the message, or add aigentmap:skip to the message." >&2
exit 1
`;

function gitOut(root: string, args: string[]): string {
  try {
    return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

/** Reads an `aigentmap.*` git-config value (empty string when unset). */
function gitConfigValue(root: string, name: string): string {
  return gitOut(root, ['config', '--get', `aigentmap.${name}`]);
}

export function detectDefaultBranch(root: string): string {
  const originHead = gitOut(root, ['symbolic-ref', 'refs/remotes/origin/HEAD']);
  const fromOrigin = originHead.split('/').pop();
  if (fromOrigin !== undefined && fromOrigin !== '') return fromOrigin;
  const configured = gitConfigValue(root, 'defaultBranch');
  if (configured !== '') return configured;
  for (const candidate of ['main', 'master']) {
    if (gitOut(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${candidate}`]) !== '') return candidate;
  }
  return 'main';
}

/**
 * The CI gate: records-level checks, plus — with a base ref — the
 * records-travel rule over the commit range (the same rule the commit-msg
 * hook enforces locally). `aigentmap check --base origin/main` in CI.
 */
export function checkProject(root: string, base?: string): CheckResult {
  const problems: string[] = [];
  const warnings: string[] = [];
  const def = detectDefaultBranch(root);
  const current = gitOut(root, ['branch', '--show-current']);
  if (current === def) {
    warnings.push(`on the default branch (${def}): commits there need an aigentmap:promote tag (boss-requested promote)`);
  }
  for (const item of loadPlan(root).items) {
    if (item.status === 'done' && item.criteria.length > item.evidence.length) {
      problems.push(`plan item "${item.key}" is done with ${item.criteria.length} criteria but ${item.evidence.length} evidence line(s)`);
    }
    if ((item.status === 'in-progress' || item.status === 'blocked') && (item.handoff === undefined || item.handoff.trim() === '')) {
      warnings.push(`plan item "${item.key}" is ${item.status} without a handoff line`);
    }
  }
  const unwalkedActive: string[] = [];
  for (const feature of listFeatures(root)) {
    const raw = readText(feature.path);
    if (raw !== undefined) {
      const { frontmatter } = parseFrontmatter(raw);
      if (frontmatter.status === 'active' && frontmatter.why.trim() === '') {
        problems.push(`feature "${feature.key}" is active without a why line`);
      }
      const walks = parseWalks(feature.body);
      const isDoneFeature = frontmatter.status === 'done' ||
        loadPlan(root).items.some((i) => i.feature === feature.key && i.status === 'done');
      if (isDoneFeature && walks.length === 0) {
        problems.push(`feature "${feature.key}" is done without any walk record; walk it end to end and record proof with feature_walk`);
      }
      for (const walk of walks) {
        if (!existsSync(join(root, walk.evidencePath))) {
          problems.push(`feature "${feature.key}" walk (${walk.date}) points to missing evidence "${walk.evidencePath}"; restore the proof or remove the walk line`);
        }
      }
      if (frontmatter.status === 'active' && walks.length === 0) {
        unwalkedActive.push(feature.key);
      }
    }
  }
  if (unwalkedActive.length > 0) {
    warnings.push(`${unwalkedActive.length} active feature(s) with no walk recorded yet: ${unwalkedActive.join(', ')}`);
  }
  if (base !== undefined) {
    try {
      const changed = execFileSync('git', ['diff', '--name-only', `${base}...HEAD`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
        .split('\n').map((s) => s.trim()).filter(Boolean);
      const messages = execFileSync('git', ['log', '--format=%B%x1e', `${base}..HEAD`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
        .split('\x1e').map((s) => s.trim()).filter(Boolean);
      problems.push(...diffProblems(changed, messages, listFeatures(root).map((f) => f.key)));
    } catch {
      problems.push(`could not compute the diff against "${base}" (git missing, shallow clone, or unknown ref). Fetch with full history in CI.`);
    }
  }
  return { problems, warnings };
}

function argValue(argv: string[], flag: string): string | undefined {
  const at = argv.indexOf(flag);
  return at >= 0 && at + 1 < argv.length ? argv[at + 1] : undefined;
}

function argValues(argv: string[], flag: string): string[] {
  const values: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const next = argv[i + 1];
    if (argv[i] === flag && next !== undefined) values.push(next);
  }
  return values;
}

async function runPromote(project: string | undefined, rest: string[]): Promise<number> {
  const root = project !== undefined ? resolve(project) : (findProjectRoot(process.cwd()) ?? resolve(process.cwd()));
  const dryRun = rest.includes('--dry-run');
  const fromFlag = argValue(rest, '--from');
  let plan;
  try {
    plan = planPromote(root, fromFlag);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`promote refused: ${message}`);
    return 1;
  }
  for (const repoPlan of plan.repos) {
    console.log(`promote ${repoPlan.repo}: ${repoPlan.from} -> ${repoPlan.to}: ${repoPlan.commits} commit(s)`);
    console.log(`  verify: ${repoPlan.verifyCommand} (${repoPlan.verifySource})${repoPlan.prepared ? ' + prepare.mjs in a temp worktree' : ''}`);
  }
  for (const w of plan.checkWarnings) console.log(`warning: ${w}`);
  for (const p of plan.checkProblems) console.log(`problem: ${p}`);
  if (dryRun) {
    console.log('dry-run: nothing moved, nothing tested. Run without --dry-run to verify and merge.');
    return plan.checkProblems.length === 0 ? 0 : 1;
  }
  if (plan.checkProblems.length > 0) {
    console.error('promote refused: check is red (see problems above).');
    return 1;
  }
  try {
    const outcome = await applyPromote(root, plan);
    for (const [repo, v] of Object.entries(outcome.verifyByRepo)) {
      console.log(`verify passed in ${repo} (${v.command}, ${(v.durationMs / 1000).toFixed(1)}s)`);
    }
    for (const line of outcome.merged) console.log(`merged ${line} (fast-forward).`);
    console.log(`push yourself when ready:\n${outcome.pushed}`);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`promote refused: ${message}`);
    return 1;
  }
}

export async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  const project = argValue(rest, '--project');
  if (command === 'promote') {
    return runPromote(project, rest);
  }
  if (command === 'migrate') {
    const root = project !== undefined ? resolve(project) : resolve(process.cwd());
    try {
      const result = migrateProject(root);
      for (const action of result.actions) console.log(`- ${action}`);
      console.log(`\nNext: run \`aigentmap init\` here to add skills/hooks, review the converted records, then delete .aigent/ when satisfied.`);
      return 0;
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      return 1;
    }
  }
  if (command === 'init') {
    const root = resolve(project ?? process.cwd());
    // Client selection happens before initProject writes anything: an
    // explicit --client/--all wins, a TTY prompts, otherwise all clients.
    let clients: ClientId[];
    try {
      const clientArgs = argValues(rest, '--client');
      if (rest.includes('--all')) clients = [...INIT_CLIENTS];
      else if (clientArgs.length > 0) clients = parseClientSelection(clientArgs.join(','));
      else clients = await promptClients();
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      return 2;
    }
    const result = initProject(root, {
      clients,
      ...(argValue(rest, '--work-branch') !== undefined ? { workBranch: argValue(rest, '--work-branch') as string } : {}),
      ...(rest.includes('--on-current-branch') ? { switchBranch: false } : {}),
      ...(argValue(rest, '--add-repository') !== undefined
        ? { addRepositories: [argValue(rest, '--add-repository') as string] }
        : {}),
    });
    for (const action of result.actions) console.log(`- ${action}`);
    if (result.actions.length === 0) console.log('already initialized; nothing written');
    console.log('\nMCP config for your CLI (add once):\n' + result.snippets);
    console.log(result.onDefaultBranch
      ? `note: still on ${result.defaultBranch} — work branch is ${result.workBranch}; run: git switch ${result.workBranch}`
      : `on branch ${result.workBranch} (default: ${result.defaultBranch})`);
    console.log('Next: commit the new files, then open your CLI in the project.');
    return 0;
  }
  const rootArg = project !== undefined ? resolve(project) : findProjectRoot(process.cwd());
  const root = rootArg === undefined
    ? findWorkspacePrimary(process.cwd())
    : (hasRecordsDir(rootArg) ? rootArg : (findWorkspacePrimary(rootArg) ?? rootArg));
  if (root === undefined) {
    console.error('No .aigentmap/ found. Run `aigentmap init` here first.');
    return 2;
  }
  if (command === 'status') {
    console.log(statusProject(root));
    return 0;
  }
  if (command === 'check') {
    const result = checkProject(root, argValue(rest, '--base'));
    for (const w of result.warnings) console.log(`warning: ${w}`);
    for (const p of result.problems) console.log(`problem: ${p}`);
    console.log(result.problems.length === 0 ? 'check ok' : `check failed: ${result.problems.length} problem(s)`);
    return result.problems.length === 0 ? 0 : 1;
  }
  console.error('Usage: aigentmap init|status|check|promote|migrate [--project <dir>] [--client <claude,codex,opencode,antigravity> for init] [--base <ref> for check] [--dry-run|--from <branch> for promote] [--add-repository <path> for init]');
  return 2;
}

// Resolve through symlinks: when installed, argv[1] is the npm .bin shim
// name (aigentmap), not cli.js — the raw-path check silently never ran.
const entry = entryBasename(process.argv[1] ?? '');
if (entry === 'cli.js' || entry === 'cli.ts') {
  const code = await main(process.argv.slice(2));
  process.exit(code);
}
