import { mkdtempSync, existsSync, readFileSync, writeFileSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { initProject, checkProject, statusProject, diffProblems, detectDefaultBranch, detectStack, INIT_CLIENTS, parseClientSelection } from '../src/cli.js';
import { resolveVerifyCommand, runVerify } from '../src/verify.js';
import { scopedTests } from '../src/scope.js';
import { convertFeature, convertLegacyPlan, migrateProject } from '../src/migrate.js';
import { findWorkspacePrimary, loadWorkspace, repoDir } from '../src/workspace.js';
import { planPromote } from '../src/promote.js';
import { writeSubagents } from '../src/subagents.js';
import { listFeatures, openFeature, parseFrontmatter, parseWalks, readFeature, recordWalk, renderFeature } from '../src/feature.js';
import { regenerateHandoff, renderHandoff } from '../src/handoff.js';
import { forget, recall, remember } from '../src/memory.js';
import { addItem, listItems, showItem, updateItem } from '../src/plan.js';
import { entryBasename, findProjectRoot } from '../src/store.js';
import { buildTools } from '../src/tools.js';

function tmpProject(): string {
  const dir = mkdtempSync(join(tmpdir(), 'aigentmap-test-'));
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'src', 'cart.ts'), 'export function discountTotal() { return 0; }\n');
  return dir;
}

describe('init', () => {
  it('creates the skeleton, AGENTS block, CLAUDE import and is idempotent', () => {
    const root = tmpProject();
    // An empty leftover skill directory must not count as installed.
    mkdirSync(join(root, '.agents', 'skills', 'feature'), { recursive: true });
    const first = initProject(root);
    expect(first.actions.length).toBeGreaterThan(0);
    expect(existsSync(join(root, '.agents', 'skills', 'feature', 'SKILL.md'))).toBe(true);
    expect(existsSync(join(root, '.aigentmap', 'plan.json'))).toBe(true);
    expect(existsSync(join(root, '.aigentmap', 'hooks', 'commit-msg'))).toBe(true);
    expect(readFileSync(join(root, 'AGENTS.md'), 'utf8')).toContain('aigentmap:start');
    expect(readFileSync(join(root, 'CLAUDE.md'), 'utf8')).toContain('@AGENTS.md');
    expect(findProjectRoot(join(root, 'src'))).toBe(root);
    const second = initProject(root);
    expect(second.actions).toEqual([]);
  });

  it('refreshes a stale AGENTS block and stale skill copies without touching outside content', () => {
    const root = tmpProject();
    writeFileSync(join(root, 'AGENTS.md'), 'before\n<!-- aigentmap:start -->\nOLD WORDING\n<!-- aigentmap:end -->\nafter\n');
    mkdirSync(join(root, '.agents', 'skills', 'feature'), { recursive: true });
    writeFileSync(join(root, '.agents', 'skills', 'feature', 'SKILL.md'), 'stale');
    initProject(root);
    const agents = readFileSync(join(root, 'AGENTS.md'), 'utf8');
    expect(agents).toContain('before');
    expect(agents).toContain('after');
    expect(agents).toContain('Working agreement');
    expect(agents).not.toContain('OLD WORDING');
    expect(readFileSync(join(root, '.agents', 'skills', 'feature', 'SKILL.md'), 'utf8')).toContain('name: feature');
  });
});

describe('init client selection', () => {
  it('parses numbers, names, all and empty; refuses unknown clients', () => {
    expect(parseClientSelection('')).toEqual([...INIT_CLIENTS]);
    expect(parseClientSelection('all')).toEqual([...INIT_CLIENTS]);
    expect(parseClientSelection('1,codex')).toEqual(['claude', 'codex']);
    expect(parseClientSelection('4')).toEqual(['antigravity']);
    expect(parseClientSelection('opencode, claude')).toEqual(['claude', 'opencode']);
    expect(() => parseClientSelection('bogus')).toThrow(/Unknown client/);
  });

  it('claude-only init writes only Claude host files beside the core records', () => {
    const root = tmpProject();
    const result = initProject(root, { clients: ['claude'] });
    expect(existsSync(join(root, '.claude', 'skills', 'feature', 'SKILL.md'))).toBe(true);
    expect(existsSync(join(root, '.claude', 'agents', 'reviewer.md'))).toBe(true);
    expect(existsSync(join(root, '.aigentmap', 'plan.json'))).toBe(true);
    expect(existsSync(join(root, 'AGENTS.md'))).toBe(true);
    expect(existsSync(join(root, '.agents'))).toBe(false);
    expect(existsSync(join(root, '.codex'))).toBe(false);
    expect(existsSync(join(root, '.opencode'))).toBe(false);
    expect(readFileSync(join(root, 'CLAUDE.md'), 'utf8')).toContain('@AGENTS.md');
    const agentsBlock = readFileSync(join(root, 'AGENTS.md'), 'utf8');
    expect(agentsBlock).toContain('recall');
    expect(agentsBlock).toContain('aigentmap check');
    expect(agentsBlock).toContain('commit code, records and init-generated files');
    expect(agentsBlock).toContain('do not grep or read code before');
    expect(agentsBlock).toContain('never shell the test runner yourself');
    expect(agentsBlock).toContain('npx -y -p aigentmap-mcp aigentmap check');
    expect(agentsBlock).toContain('init-generated files');
    expect(result.snippets).toContain('Claude Code');
    expect(result.snippets).not.toContain('Codex (~');
    expect(result.snippets).not.toContain('OpenCode (');
    const mcp = JSON.parse(readFileSync(join(root, '.mcp.json'), 'utf8')) as { mcpServers: Record<string, { command: string; args: string[] }> };
    expect(mcp.mcpServers['aigentmap']?.command).toBe('npx');
    expect(mcp.mcpServers['aigentmap']?.args).toEqual(['-y', 'aigentmap-mcp']);
  });

  it('codex-only init writes shared .agents skills and Codex agents, no Claude files', () => {
    const root = tmpProject();
    const result = initProject(root, { clients: ['codex'] });
    expect(existsSync(join(root, '.agents', 'skills', 'feature', 'SKILL.md'))).toBe(true);
    expect(existsSync(join(root, '.codex', 'agents', 'reviewer.toml'))).toBe(true);
    expect(existsSync(join(root, '.claude'))).toBe(false);
    expect(existsSync(join(root, 'CLAUDE.md'))).toBe(false);
    expect(result.snippets).toContain('Codex (~');
    expect(result.snippets).not.toContain('Claude Code');
    expect(existsSync(join(root, '.mcp.json'))).toBe(false);
  });

  it('merges .mcp.json preserving other servers; invalid JSON is left untouched', () => {
    const root = tmpProject();
    writeFileSync(join(root, '.mcp.json'), `${JSON.stringify({ mcpServers: { other: { command: 'x', args: [] } } }, null, 2)}\n`);
    initProject(root, { clients: ['claude'] });
    const merged = JSON.parse(readFileSync(join(root, '.mcp.json'), 'utf8')) as { mcpServers: Record<string, { command: string }> };
    expect(merged.mcpServers['other']?.command).toBe('x');
    expect(merged.mcpServers['aigentmap']?.command).toBe('npx');

    const broken = tmpProject();
    writeFileSync(join(broken, '.mcp.json'), '{broken');
    const result = initProject(broken, { clients: ['claude'] });
    expect(readFileSync(join(broken, '.mcp.json'), 'utf8')).toBe('{broken');
    expect(result.actions.some((a) => a.includes('left untouched'))).toBe(true);
  });
});

describe('bin entry detection', () => {
  it('resolves the real script name through an npm-style bin symlink', () => {
    const root = tmpProject();
    const target = join(root, 'dist', 'cli.js');
    mkdirSync(join(root, 'dist'), { recursive: true });
    writeFileSync(target, '');
    const link = join(root, 'aigentmap');
    symlinkSync(target, link);
    expect(entryBasename(link)).toBe('cli.js');
    expect(entryBasename(target)).toBe('cli.js');
    expect(entryBasename('/somewhere/vitest')).not.toBe('cli.js');
  });
});

describe('plan', () => {
  it('adds, filters and refuses a done without evidence per criterion', async () => {
    const root = tmpProject();
    initProject(root);
    await addItem(root, { key: 'discount-codes', title: 'Percentage discount code', feature: undefined, criteria: ['valid code discounts', 'invalid code errors'] });
    expect(listItems(root, {})).toHaveLength(1);
    expect(listItems(root, { status: ['done'] })).toHaveLength(0);
    await expect(updateItem(root, 'discount-codes', { status: 'done' })).rejects.toMatchObject({ code: 'evidence-required' });
    await updateItem(root, 'discount-codes', { status: 'in-progress', handoff: 'implementing service' });
    const done = await updateItem(root, 'discount-codes', { status: 'done', evidence: ['vitest cart.test.ts green', 'browser walk screenshot'] });
    expect(done.status).toBe('done');
    expect(showItem(root, 'discount-codes').handoff).toBe('implementing service');
  });

  it('refuses duplicate keys and unknown dependencies', async () => {
    const root = tmpProject();
    initProject(root);
    await addItem(root, { key: 'a-item', title: 'A' });
    await expect(addItem(root, { key: 'a-item', title: 'again' })).rejects.toMatchObject({ code: 'item-exists' });
    await expect(addItem(root, { key: 'b-item', title: 'B', dependsOn: ['nope'] })).rejects.toMatchObject({ code: 'unknown-dependency' });
  });
});

describe('memory', () => {
  it('remembers, replaces, recalls and forgets with a reason', async () => {
    const root = tmpProject();
    initProject(root);
    await remember(root, 'stack', 'Node 20, vitest', 'decision');
    const replaced = await remember(root, 'stack', 'Node 22, vitest', 'decision');
    expect(replaced.replaced).toBe(true);
    expect(recall(root, { key: 'stack' })[0]?.text).toContain('Node 22');
    expect(recall(root, { contains: 'vitest', kind: 'decision' })).toHaveLength(1);
    await expect(forget(root, 'stack', '')).rejects.toMatchObject({ code: 'reason-required' });
    await forget(root, 'stack', 'moved to AGENTS.md');
    expect(recall(root, { key: 'stack' })).toEqual([]);
  });
});

describe('feature', () => {
  it('opens, lists, shows bounded with derived hits, and records walks', async () => {
    const root = tmpProject();
    initProject(root);
    await openFeature(root, { key: 'checkout-flow', why: 'user asked for discount codes', aliases: ['discount'] });
    writeFileSync(join(root, 'src', 'discount.ts'), 'export const discountRate = 0.1;\n');
    const features = listFeatures(root);
    expect(features).toHaveLength(1);
    expect(features[0]?.frontmatter.why).toContain('discount codes');
    const shown = renderFeature(root, readFeature(root, 'checkout-flow'), {});
    expect(shown).toContain('checkout-flow');
    expect(shown).toContain('discount.ts');
    expect(shown.length).toBeLessThanOrEqual(4100);
    const evidence = join(root, '.aigentmap', 'evidence', 'checkout-flow', 'walk-1');
    mkdirSync(evidence, { recursive: true });
    writeFileSync(join(evidence, 'note.txt'), 'walked in browser');
    await recordWalk(root, { key: 'checkout-flow', summary: 'valid code applied', evidencePath: '.aigentmap/evidence/checkout-flow/walk-1' });
    expect(readFeature(root, 'checkout-flow').body).toContain('valid code applied');
    await expect(recordWalk(root, { key: 'checkout-flow', summary: 'x', evidencePath: '.aigentmap/evidence/nope' })).rejects.toMatchObject({ code: 'evidence-missing' });
  });
});

describe('handoff', () => {
  it('renders only in-progress items and regeneration respects the budget', async () => {
    const root = tmpProject();
    initProject(root);
    await addItem(root, { key: 'one', title: 'One' });
    await updateItem(root, 'one', { status: 'in-progress', handoff: 'next: write service' });
    const text = regenerateHandoff(root, '2026-12-10');
    expect(text).toContain('one');
    expect(text).toContain('next: write service');
    const long = renderHandoff([{ key: 'x', title: 'X', status: 'in-progress', criteria: [], evidence: [], dependsOn: [], createdAt: '', updatedAt: '', handoff: 'y'.repeat(5000) }], '2026-12-10');
    expect(long.length).toBeLessThanOrEqual(1500);
  });
});

describe('dynamic root', () => {
  it('a server started before init resolves the project on the next call, no restart', async () => {
    const root = tmpProject();
    const previous = process.cwd();
    try {
      process.chdir(root);
      const planList = buildTools().find((t) => t.name === 'plan_list');
      if (planList === undefined) throw new Error('plan_list missing');
      const before = await planList.handler({}, { root: undefined });
      const problem = before.structured?.['problem'] as { code?: string } | undefined;
      expect(problem?.code).toBe('not-initialized');
      initProject(root);
      const after = await planList.handler({}, { root: undefined });
      expect(after.text).toContain('No plan items match');
    } finally {
      process.chdir(previous);
    }
  });
});

describe('legacy migration', () => {
  it('converts plan, memory, features and environment; leaves .aigent untouched', () => {
    const root = tmpProject();
    mkdirSync(join(root, '.aigent', 'features'), { recursive: true });
    mkdirSync(join(root, '.aigent', 'memory'), { recursive: true });
    writeFileSync(join(root, '.aigent', 'plan.json'), JSON.stringify({
      version: 1,
      items: [
        { key: 'discount-codes', title: 'Percentage discount code', status: 'done', feature: 'checkout-flow', risk: 'critical', criteria: [{ text: 'valid code discounts', evidence: 'vitest cart green' }, 'invalid code errors'], dependsOn: [], updatedAt: '2026-12-10T00:00:00Z' },
        { key: 'later', title: 'Later work', status: 'planned', criteria: [], dependsOn: ['discount-codes'] },
        { key: 'obj-handoff', title: 'Object handoff', status: 'in-progress', handoff: { text: 'next: ship it', at: 1796000000000 }, waitsOn: { kind: 'human', what: 'boss merges' }, criteria: [] },
      ],
    }));
    writeFileSync(join(root, '.aigent', 'memory', 'memory.json'), JSON.stringify({
      version: 1,
      entries: [
        { key: 'stack', kind: 'decision', text: 'Node 22 with vitest', summary: 'stack', updatedAt: '2026-12-10T00:00:00Z' },
        { key: 'old-note', kind: 'decision', summary: 'only a summary survives', updatedAt: '2026-12-10T00:00:00Z' },
      ],
    }));
    writeFileSync(join(root, '.aigent', 'features', 'checkout-flow.json'), JSON.stringify({
      version: 2, key: 'checkout-flow', summary: 'Cart discounts', purpose: 'Users asked for discount codes at checkout',
      rules: ['Codes are single-use'], decisions: [{ text: 'percentage first' }],
      walks: [{ key: 'apply-code', title: 'Apply a code at checkout', steps: ['Open cart', 'Enter code HAPPY10', 'Total drops'], expect: 'discounted total' }],
      entryPoints: [{ file: 'src/cart.ts', symbol: 'applyCode' }], parts: [{ file: 'src/discounts.ts', symbols: ['rateFor'] }],
      shownIn: [{ file: 'src/checkout.tsx', symbols: ['Checkout'] }],
    }));
    writeFileSync(join(root, '.aigent', 'environment.json'), JSON.stringify({ name: 'node-npm', verify: { run: ['npm', 'run', 'verify'], scoped: { run: ['npm', 'run', 'verify', '--', '{tests}'] } }, steps: [{ id: 'install', run: ['npm', 'ci'], description: 'from lockfile' }] }));
    writeFileSync(join(root, '.aigent', 'charter.json'), JSON.stringify({ objective: 'Sell things simply.', users: ['shoppers'], constraints: ['No card data on our servers'], principles: ['boring tech'] }));

    const result = migrateProject(root);
    expect(result.planItems).toBe(3);
    expect(result.memoryEntries).toBe(2);
    expect(result.features).toBe(1);

    const plan = JSON.parse(readFileSync(join(root, '.aigentmap', 'plan.json'), 'utf8')) as { items: Array<Record<string, unknown>> };
    expect(plan.items[0]?.['status']).toBe('done');
    expect(plan.items[0]?.['criteria']).toEqual(['valid code discounts', 'invalid code errors']);
    expect(plan.items[0]?.['evidence']).toEqual(['vitest cart green']);
    expect(plan.items[0]?.['feature']).toBe('checkout-flow');

    const featureMd = readFileSync(join(root, '.aigentmap', 'features', 'checkout-flow.md'), 'utf8');
    expect(featureMd).toContain('why: "Users asked for discount codes at checkout"');
    expect(featureMd).toContain('Codes are single-use');
    expect(featureMd).toContain('percentage first');
    expect(featureMd).toContain('### Apply a code at checkout');
    expect(featureMd).toContain('expect: discounted total');
    expect(featureMd).toContain('src/cart.ts::applyCode');
    expect(featureMd).toContain('src/discounts.ts');
    expect(featureMd).toContain('src/checkout.tsx');

    expect(readFileSync(join(root, '.aigentmap', 'scripts', 'verify.mjs'), 'utf8')).toContain('npm run verify');
    expect(readFileSync(join(root, '.aigentmap', 'scripts', 'prepare.mjs'), 'utf8')).toContain('npm ci');
    expect(readFileSync(join(root, 'AGENTS.md'), 'utf8')).toContain('Sell things simply.');
    expect(readFileSync(join(root, 'AGENTS.md'), 'utf8')).toContain('aigentmap-charter:start');
    expect(existsSync(join(root, '.aigent', 'plan.json'))).toBe(true);

    const converted = convertLegacyPlan({ items: [{ key: 'x', title: 'X', status: 'in-progress', criteria: [] }] });
    expect(converted.items[0]?.['status']).toBe('in-progress');
    expect(convertFeature({ key: 'k', purpose: 'why text' })).toContain('why text');
  });
});

describe('import-graph scoping', () => {
  it('finds transitive tests and reports unreachable files as incomplete', () => {
    const root = tmpProject();
    mkdirSync(join(root, 'src', 'lib'), { recursive: true });
    writeFileSync(join(root, 'src', 'lib', 'a.ts'), 'export const a = 1;\n');
    writeFileSync(join(root, 'src', 'lib', 'b.ts'), "import { a } from './a';\nexport const b = a;\n");
    writeFileSync(join(root, 'src', 'lib', 'a.test.ts'), "import { a } from './a';\nconsole.log(a);\n");
    writeFileSync(join(root, 'src', 'lib', 'b.test.ts'), "import { b } from './b';\nconsole.log(b);\n");
    writeFileSync(join(root, 'src', 'orphan.ts'), 'export const orphan = 1;\n');

    const fromA = scopedTests(root, ['src/lib/a.ts']);
    expect(fromA.complete).toBe(true);
    expect(fromA.tests).toEqual(['src/lib/a.test.ts', 'src/lib/b.test.ts']);

    const fromB = scopedTests(root, ['src/lib/b.ts']);
    expect(fromB.tests).toEqual(['src/lib/b.test.ts']);

    const orphan = scopedTests(root, ['src/orphan.ts']);
    expect(orphan.complete).toBe(false);
    expect(orphan.unscoped).toContain('src/orphan.ts');
  });
});

describe('subagents', () => {
  it('writes reviewer and researcher in all four host formats, idempotently', () => {
    const root = tmpProject();
    const first = writeSubagents(root, join(process.cwd()));
    expect(first).toHaveLength(8);
    expect(existsSync(join(root, '.claude', 'agents', 'reviewer.md'))).toBe(true);
    expect(readFileSync(join(root, '.claude', 'agents', 'reviewer.md'), 'utf8')).toContain('name: reviewer');
    expect(readFileSync(join(root, '.opencode', 'agents', 'researcher.md'), 'utf8')).toContain('mode: subagent');
    expect(readFileSync(join(root, '.codex', 'agents', 'reviewer.toml'), 'utf8')).toContain('developer_instructions');
    expect(readFileSync(join(root, '.agents', 'agents', 'researcher.md'), 'utf8')).toContain('Researcher');
    const second = writeSubagents(root, join(process.cwd()));
    expect(second).toEqual([]);
  });
});

describe('verify command resolution', () => {
  it('prefers the project recipe, then package.json, and refuses to guess', () => {
    const root = tmpProject();
    expect(() => resolveVerifyCommand(root)).toThrow(/no discoverable verify command/);
    writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { test: 'vitest run' } }));
    expect(resolveVerifyCommand(root).display).toBe('npm test');
    writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { verify: 'tsc && vitest', test: 'vitest run' } }));
    expect(resolveVerifyCommand(root).display).toBe('npm run verify');
    mkdirSync(join(root, '.aigentmap', 'scripts'), { recursive: true });
    writeFileSync(join(root, '.aigentmap', 'scripts', 'verify.mjs'), '// recipe');
    expect(resolveVerifyCommand(root).source).toBe('.aigentmap/scripts/verify.mjs');
    // A placeholder stub must not shadow the discoverable command.
    writeFileSync(join(root, '.aigentmap', 'scripts', 'verify.mjs'), "// stub\nconst r = spawnSync('docker', ['compose', 'exec', 'app', 'sh', '-lc', \"<your test command>\"]);\n");
    expect(resolveVerifyCommand(root).source).toBe('package.json scripts.verify');
  });

  it('resolves PHP, Go, Rust and Makefile stacks', () => {
    const php = tmpProject();
    writeFileSync(join(php, 'composer.json'), JSON.stringify({ scripts: { test: 'phpunit' } }));
    expect(resolveVerifyCommand(php).display).toBe('composer test');
    const go = tmpProject();
    writeFileSync(join(go, 'go.mod'), 'module example.com/x\n');
    expect(resolveVerifyCommand(go).display).toBe('go test ./...');
    const rust = tmpProject();
    writeFileSync(join(rust, 'Cargo.toml'), '[package]\nname="x"\n');
    expect(resolveVerifyCommand(rust).display).toBe('cargo test');
    const mk = tmpProject();
    writeFileSync(join(mk, 'Makefile'), 'test:\n\tgo test ./...\n');
    expect(resolveVerifyCommand(mk).display).toBe('make test');
  });

  it('generated Node verify stub forwards scoped paths to the test script', () => {
    const root = tmpProject();
    writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { verify: 'tsc && vitest', test: 'vitest run' } }));
    initProject(root, { clients: ['claude'] });
    const stub = readFileSync(join(root, '.aigentmap', 'scripts', 'verify.mjs'), 'utf8');
    expect(stub).toContain("process.argv.length > 2");
    expect(stub).toContain("['run', 'test', '--'");
    expect(stub).toContain("['run', 'verify']");
  });

  it('detectStack prefers a Node verify script over a decorative compose file', () => {
    const root = tmpProject();
    writeFileSync(join(root, 'docker-compose.yml'), 'services: {}\n');
    writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { verify: 'tsc && vitest' } }));
    expect(detectStack(root).label).toBe('Node');
  });

  it('runVerify converts provided paths to related test files only', async () => {
    const root = tmpProject();
    mkdirSync(join(root, 'src', 'lib'), { recursive: true });
    writeFileSync(join(root, 'src', 'lib', 'a.ts'), 'export const a = 1;\n');
    writeFileSync(join(root, 'src', 'lib', 'a.test.ts'), "import { a } from './a';\nconsole.log(a);\n");
    writeFileSync(join(root, 'src', 'lib', 'other.test.ts'), 'console.log(1);\n');
    mkdirSync(join(root, '.aigentmap', 'scripts'), { recursive: true });
    writeFileSync(join(root, '.aigentmap', 'scripts', 'verify.mjs'), "console.log(process.argv.slice(2).join(' '));\n");
    git(root, 'init', '-q', '-b', 'main');
    git(root, 'config', 'user.email', 't@t');
    git(root, 'config', 'user.name', 't');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'seed');

    const result = await runVerify(root, { paths: ['src/lib/a.ts'] });
    expect(result.exitCode).toBe(0);
    expect(result.command).toContain('a.test.ts');
    expect(result.command).not.toContain('other.test');
  });
});

describe('records-travel rule (diffProblems)', () => {  it('flags source changes without records, allows records/key/skip/docs-only', () => {
    expect(diffProblems(['src/a.ts'], ['work'], ['checkout-flow'])).toHaveLength(1);
    expect(diffProblems(['src/a.ts', '.aigentmap/hooks/commit-msg'], ['work'], ['checkout-flow'])).toHaveLength(1);
    expect(diffProblems(['src/a.ts', '.aigentmap/plan.json'], ['work'], ['checkout-flow'])).toEqual([]);
    expect(diffProblems(['src/a.ts'], ['feat(checkout-flow): x'], ['checkout-flow'])).toEqual([]);
    expect(diffProblems(['src/a.ts'], ['chore aigentmap:skip'], ['checkout-flow'])).toEqual([]);
    expect(diffProblems(['README.md', 'docs/x.md'], ['docs'], ['checkout-flow'])).toEqual([]);
  });
});

function git(root: string, ...args: string[]): string {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
}

describe('default-branch protection', () => {
  it('detects the default branch and init switches to a work branch', () => {
    const root = tmpProject();
    git(root, 'init', '-q', '-b', 'main');
    git(root, 'config', 'user.email', 't@t');
    git(root, 'config', 'user.name', 't');
    writeFileSync(join(root, 'a.txt'), 'x');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'seed');
    expect(detectDefaultBranch(root)).toBe('main');
    const result = initProject(root);
    expect(result.defaultBranch).toBe('main');
    expect(result.workBranch).toBe('develop');
    expect(result.onDefaultBranch).toBe(false);
    expect(git(root, 'branch', '--show-current')).toBe('develop');
    expect(git(root, 'config', '--get', 'aigentmap.workBranch')).toBe('develop');
    expect(git(root, 'config', '--get', 'aigentmap.defaultBranch')).toBe('main');
    expect(statusProject(root)).toContain('branch: develop');
    expect(checkProject(root).warnings.join(' ')).not.toContain('default branch');
  });
});

describe('branch handling in init', () => {
  it('stays on a feature branch and records it as the work branch', () => {
    const root = tmpProject();
    git(root, 'init', '-q', '-b', 'main');
    git(root, 'config', 'user.email', 't@t');
    git(root, 'config', 'user.name', 't');
    writeFileSync(join(root, 'a.txt'), 'x');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'seed');
    git(root, 'switch', '-c', 'feature/login');
    const result = initProject(root);
    expect(git(root, 'branch', '--show-current')).toBe('feature/login');
    expect(result.workBranch).toBe('feature/login');
    expect(result.onDefaultBranch).toBe(false);
    expect(result.actions.some((a) => a.includes('work happens here'))).toBe(true);
  });
});

describe('workspace (multiple repositories)', () => {
  it('member resolves to the primary, plan carries a repository, promote plans per repo', async () => {
    const parent = tmpProject();
    const primary = join(parent, 'feedkit-laravel');
    const member = join(parent, 'feedkit-remix');
    mkdirSync(join(primary, 'src'), { recursive: true });
    mkdirSync(join(member, 'src'), { recursive: true });
    writeFileSync(join(member, 'package.json'), JSON.stringify({ scripts: { test: 'node -e "console.log(1)"' } }));
    git(primary, 'init', '-q', '-b', 'main');
    git(primary, 'config', 'user.email', 't@t');
    git(primary, 'config', 'user.name', 't');
    writeFileSync(join(primary, 'a.txt'), 'x');
    git(primary, 'add', '-A');
    git(primary, 'commit', '-q', '-m', 'seed');
    git(member, 'init', '-q', '-b', 'main');
    git(member, 'config', 'user.email', 't@t');
    git(member, 'config', 'user.name', 't');
    writeFileSync(join(member, 'a.txt'), 'y');
    git(member, 'add', '-A');
    git(member, 'commit', '-q', '-m', 'seed');

    initProject(primary, { addRepositories: ['../feedkit-remix'], switchBranch: false });
    git(primary, 'switch', 'develop');
    git(primary, 'config', 'aigentmap.workBranch', 'develop');
    git(member, 'switch', '-c', 'develop');
    git(member, 'config', 'aigentmap.workBranch', 'develop');
    const ws = loadWorkspace(primary);
    expect(ws?.repositories).toHaveLength(2);
    expect(ws?.repositories[1]?.name).toBe('feedkit-remix');
    expect(findWorkspacePrimary(join(member, 'src'))).toBe(primary);

    await addItem(primary, { key: 'remix-item', title: 'Remix work', repository: 'feedkit-remix', criteria: ['done ok'] });
    expect(listItems(primary, { repository: 'feedkit-remix' })).toHaveLength(1);
    expect(listItems(primary, { repository: 'feedkit-laravel' })).toHaveLength(0);

    const plan = planPromote(primary);
    expect(plan.repos.map((r) => r.repo).sort()).toEqual(['feedkit-laravel', 'feedkit-remix']);
    expect(repoDir(primary, ws?.repositories[1] as never)).toBe(member);
  });
});

describe('walk evidence gate', () => {
  it('flags a done feature without walks and a walk pointing at missing evidence', async () => {
    const root = tmpProject();
    initProject(root);
    await openFeature(root, { key: 'checkout-flow', why: 'user asked for discount codes' });
    const path = join(root, '.aigentmap', 'features', 'checkout-flow.md');
    writeFileSync(path, readFileSync(path, 'utf8').replace('status: idea', 'status: done'));
    expect(checkProject(root).problems.some((p) => p.includes('done without any walk'))).toBe(true);
    const evidence = join(root, '.aigentmap', 'evidence', 'checkout-flow', 'w1');
    mkdirSync(evidence, { recursive: true });
    writeFileSync(join(evidence, 'note.txt'), 'walked');
    await recordWalk(root, { key: 'checkout-flow', summary: 'valid code applied', evidencePath: '.aigentmap/evidence/checkout-flow/w1' });
    expect(checkProject(root).problems.some((p) => p.includes('done without any walk'))).toBe(false);
    expect(parseWalks(readFeature(root, 'checkout-flow').body)).toHaveLength(1);
    rmSync(join(root, '.aigentmap', 'evidence'), { recursive: true, force: true });
    expect(checkProject(root).problems.some((p) => p.includes('missing evidence'))).toBe(true);
  });
});

describe('status and check', () => {  it('status reads records; check flags a done item missing evidence', async () => {
    const root = tmpProject();
    initProject(root);
    await addItem(root, { key: 'rigged', title: 'Rigged done', criteria: ['c1'] });
    const planPath = join(root, '.aigentmap', 'plan.json');
    const plan = JSON.parse(readFileSync(planPath, 'utf8')) as { items: { status: string }[] };
    (plan.items[0] as { status: string }).status = 'done';
    writeFileSync(planPath, JSON.stringify(plan));
    expect(statusProject(root)).toContain('1 items (0 open)');
    const result = checkProject(root);
    expect(result.problems.some((p) => p.includes('rigged'))).toBe(true);
  });
});
