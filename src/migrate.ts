/**
 * Legacy migration: `.aigent/` (devlead v1) → `.aigentmap/` (aigentmap).
 *
 * Pure per-file transforms plus file moves; nothing is deleted and the old
 * tree stays until the user removes it. The mapping is structural, not
 * lossless-by-luck: plan criteria objects become text lines with their
 * evidence preserved as a trailing note, feature JSON fields become
 * Markdown sections, the charter's objective/users/constraints become the
 * AGENTS.md working block, and the environment recipe becomes script stubs
 * the user then edits.
 */
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Problem } from './errors.js';
import { RECORDS_DIR, atomicWrite, readJson, readText, today } from './store.js';

export interface LegacyPlanItem {
  key: string;
  title: string;
  status: string;
  feature?: string;
  risk?: string;
  note?: string;
  handoff?: string | { text?: string; at?: number } | null;
  dependsOn?: string[];
  waitsOn?: string | { kind?: string; what?: string } | null;
  criteria?: Array<{ text: string; evidence?: string } | string>;
  updatedAt?: string;
}

export interface LegacyPlanFile {
  version?: number;
  items: LegacyPlanItem[];
}

function mapStatus(status: string): 'planned' | 'in-progress' | 'blocked' | 'done' | 'dropped' {
  switch (status) {
    case 'in-progress': return 'in-progress';
    case 'blocked': return 'blocked';
    case 'done': return 'done';
    case 'dropped': return 'dropped';
    default: return 'planned';
  }
}

function handoffText(item: LegacyPlanItem): string {
  const h = item.handoff;
  if (h === undefined || h === null) return '';
  if (typeof h === 'string') return h;
  return typeof h.text === 'string' ? h.text : '';
}

function waitsOnText(item: LegacyPlanItem): string {
  const w = item.waitsOn;
  if (w === undefined || w === null || w === '') return '';
  if (typeof w === 'string') return w;
  const what = typeof w.what === 'string' ? w.what : '';
  const kind = typeof w.kind === 'string' ? `${w.kind}: ` : '';
  return kind + what;
}

function criteriaTexts(item: LegacyPlanItem): string[] {
  return (item.criteria ?? []).map((c) => (typeof c === 'string' ? c : c.text));
}

function criteriaEvidence(item: LegacyPlanItem): string[] {
  const out: string[] = [];
  for (const c of item.criteria ?? []) {
    if (typeof c !== 'string' && typeof c.evidence === 'string' && c.evidence.trim() !== '') out.push(c.evidence);
  }
  return out;
}

/** One legacy plan item → one aigentmap plan item. */
export function convertPlanItem(item: LegacyPlanItem): Record<string, unknown> {
  const out: Record<string, unknown> = {
    key: item.key,
    title: item.title,
    status: mapStatus(item.status),
    criteria: criteriaTexts(item),
    evidence: criteriaEvidence(item),
    dependsOn: item.dependsOn ?? [],
    createdAt: item.updatedAt ?? today(),
    updatedAt: item.updatedAt ?? today(),
  };
  if (item.feature !== undefined) out['feature'] = item.feature;
  const handoffParts: string[] = [];
  const handoff = handoffText(item);
  if (handoff.trim() !== '') handoffParts.push(handoff);
  if (item.note !== undefined && item.note.trim() !== '') handoffParts.push(`note: ${item.note}`);
  if (item.risk !== undefined) handoffParts.push(`risk: ${item.risk}`);
  const waits = waitsOnText(item);
  if (waits !== '') handoffParts.push(`waits on: ${waits}`);
  if (handoffParts.length > 0) out['handoff'] = handoffParts.join(' · ');
  return out;
}

export function convertLegacyPlan(legacy: LegacyPlanFile): { format: 2; items: Record<string, unknown>[] } {
  return { format: 2, items: legacy.items.map(convertPlanItem) };
}

export interface LegacyMemoryEntry {
  key: string;
  kind: string;
  summary?: string;
  text?: string;
  updatedAt?: string;
}

export function convertMemoryEntry(entry: LegacyMemoryEntry): { key: string; text: string; kind: string; at: string } {
  const kind = entry.kind === 'decision' || entry.kind === 'note' || entry.kind === 'directive' ? entry.kind : 'note';
  const text = entry.text !== undefined && entry.text.trim() !== '' ? entry.text : (entry.summary ?? '');
  return { key: entry.key, text, kind, at: entry.updatedAt ?? today() };
}

export interface LegacyFeature {
  key: string;
  summary?: string;
  purpose?: string;
  flow?: string[];
  rules?: string[];
  decisions?: Array<{ text?: string; summary?: string; at?: string } | string>;
  notes?: Array<{ text?: string } | string>;
  walks?: Array<{ key?: string; title?: string; steps?: string[]; expect?: string | string[]; features?: string[] } | string>;
  entryPoints?: Array<{ file?: string; symbol?: string; route?: string } | string>;
  parts?: Array<{ file?: string; symbols?: string[]; role?: string } | string>;
  shownIn?: Array<{ file?: string; symbols?: string[]; why?: string } | string>;
  aliases?: string[];
  updatedAt?: string;
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value !== null && typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    if (typeof rec['text'] === 'string') return rec['text'];
    if (typeof rec['summary'] === 'string') return rec['summary'];
    if (typeof rec['path'] === 'string') return rec['path'];
  }
  return '';
}

/** One legacy feature JSON → one aigentmap feature Markdown file. */
export function convertFeature(feature: LegacyFeature): string {
  const purpose = (feature.purpose ?? '').trim();
  const why = (purpose !== '' ? purpose : (feature.summary ?? '')).trim();
  const lines: string[] = [
    '---',
    'status: active',
    `why: ${JSON.stringify(why)}`,
    'source: ""',
    `aliases: [${(feature.aliases ?? []).join(', ')}]`,
    '---',
    `# ${feature.key}`,
    '',
  ];
  if (feature.summary !== undefined && feature.summary.trim() !== '') {
    lines.push(`> ${feature.summary.trim()}`, '');
  }
  lines.push('## Rules', '');
  for (const rule of feature.rules ?? []) lines.push(`- ${textOf(rule)}`);
  lines.push('', '## Decisions', '');
  for (const d of feature.decisions ?? []) {
    const text = textOf(d);
    if (text !== '') lines.push(`- ${text}`);
  }
  lines.push('', '## Walks', '');
  lines.push('(walk scenarios migrated from the legacy feature map; each is a flow to run, not a proof)', '');
  for (const w of feature.walks ?? []) {
    if (typeof w === 'string') {
      lines.push(`- ${w}`);
      continue;
    }
    const title = w.title ?? w.key ?? 'walk';
    lines.push(`### ${title}`);
    for (const step of w.steps ?? []) lines.push(`- ${step}`);
    const expects = w.expect === undefined ? [] : Array.isArray(w.expect) ? w.expect : [w.expect];
    for (const e of expects) lines.push(`- expect: ${e}`);
    lines.push('');
  }
  lines.push('', '## Notes (migrated)', '');
  for (const n of feature.notes ?? []) {
    const text = textOf(n);
    if (text !== '') lines.push(`- ${text}`);
  }
  lines.push('', '## Code places (migrated, derived at runtime)', '');
  const places: string[] = [];
  for (const e of feature.entryPoints ?? []) {
    if (typeof e === 'string') places.push(e);
    else if (e.file !== undefined) places.push(e.symbol !== undefined ? `${e.file}::${e.symbol}` : e.file);
  }
  for (const p of feature.parts ?? []) {
    if (typeof p === 'string') places.push(p);
    else if (p.file !== undefined) places.push(p.file);
  }
  for (const s of feature.shownIn ?? []) {
    if (typeof s === 'string') places.push(s);
    else if (s.file !== undefined) places.push(s.file);
  }
  for (const place of [...new Set(places.filter((p) => p !== ''))].slice(0, 30)) lines.push(`- ${place}`);
  lines.push('');
  return lines.join('\n');
}

export interface LegacyCharter {
  objective?: string;
  users?: string[];
  constraints?: string[];
  principles?: string[];
  techStack?: unknown;
  definitionOfDone?: unknown;
  criticalScope?: unknown;
}

function bulletList(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  return values.map((v) => (typeof v === 'string' ? v : JSON.stringify(v)));
}

/** Charter → the AGENTS.md working block (objective, users, constraints, principles). */
export function charterToAgentsBlock(charter: LegacyCharter, markerStart: string, markerEnd: string): string {
  const lines: string[] = [markerStart, '## Project charter (migrated from .aigent/charter.json)', ''];
  if (charter.objective !== undefined && charter.objective.trim() !== '') lines.push(charter.objective.trim(), '');
  if (charter.users !== undefined && charter.users.length > 0) {
    lines.push('Users:');
    for (const u of bulletList(charter.users)) lines.push(`- ${u}`);
    lines.push('');
  }
  if (charter.principles !== undefined && charter.principles.length > 0) {
    lines.push('Principles:');
    for (const p of bulletList(charter.principles)) lines.push(`- ${p}`);
    lines.push('');
  }
  if (charter.constraints !== undefined && charter.constraints.length > 0) {
    lines.push('Constraints:');
    for (const c of bulletList(charter.constraints)) lines.push(`- ${c}`);
    lines.push('');
  }
  lines.push(markerEnd, '');
  return lines.join('\n');
}

export interface LegacyEnvironment {
  name?: string;
  verify?: { run?: string[]; scoped?: { run?: string[] } } | string;
  steps?: Array<{ id?: string; description?: string; run?: string[]; argv?: string[]; name?: string }>;
  envFile?: string;
}

function argvJoin(argv: string[]): string {
  return argv.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ');
}

/** Environment recipe → verify.mjs / prepare.mjs stubs. */
export function environmentToScripts(env: LegacyEnvironment): { verify: string; prepare: string } {
  let verifyCmd = 'npm test';
  if (env.verify !== undefined && typeof env.verify === 'object') {
    const full = env.verify.scoped?.run ?? env.verify.run;
    if (full !== undefined && full.length > 0) {
      // Prefer the full run over the scoped form.
      const runArgv = env.verify.run ?? full;
      verifyCmd = argvJoin(runArgv);
    }
  } else if (typeof env.verify === 'string') {
    verifyCmd = env.verify;
  }
  const verify = [
    `// Migrated from .aigent/environment.json (recipe: ${env.name ?? 'unknown'}). Edit to your runner.`,
    "import { spawnSync } from 'node:child_process';",
    `const cmd = ${JSON.stringify(verifyCmd)};`,
    'const [bin, ...rest] = cmd.split(/\\s+/);',
    "const r = spawnSync(bin, [...rest, ...(process.argv.length > 2 ? ['--', ...process.argv.slice(2)] : [])], { stdio: 'inherit', shell: false });",
    'process.exit(r.status ?? 1);',
    '',
  ].join('\n');
  const stepLines = (env.steps ?? []).map((s) => {
    const argv = s.run ?? s.argv ?? [];
    return argv.length > 0 ? `// ${s.name ?? s.id ?? 'step'}: ${argvJoin(argv)}${s.description !== undefined ? ` — ${s.description}` : ''}` : '';
  }).filter((l) => l !== '').join('\n');
  const prepare = [
    `// Migrated from .aigent/environment.json (recipe: ${env.name ?? 'unknown'}).`,
    '// Run inside a fresh worktree before verify: installs deps, writes env.',
    stepLines !== '' ? stepLines : '// (no steps recorded in the legacy recipe)',
    env.envFile !== undefined ? `// env file: ${env.envFile}` : '',
    "import { spawnSync } from 'node:child_process';",
    "// TODO: implement prepare steps for this project (see steps above).",
    "console.log('prepare: implement steps for this project');",
    '',
  ].filter((l) => l !== '').join('\n');
  return { verify, prepare };
}

export interface MigrateResult {
  readonly actions: string[];
  readonly planItems: number;
  readonly memoryEntries: number;
  readonly features: number;
}

function planHoldsRecords(planPath: string): boolean {
  if (!existsSync(planPath)) return false;
  const text = readText(planPath) ?? '';
  return text.trim() !== '' && !text.includes('"items": []') && !text.includes('"items":[]');
}

/**
 * Runs the migration: converts a devlead v1 `.aigent/` tree into new-format
 * files under `.aigentmap/`. The legacy tree is left untouched. Refuses
 * before writing anything when `.aigent/` is missing or `.aigentmap/`
 * already holds records (re-running would clobber live data).
 */
export function migrateProject(root: string): MigrateResult {
  const legacyDir = join(root, '.aigent');
  const newDir = join(root, RECORDS_DIR);
  const existingPlan = join(newDir, 'plan.json');
  if (planHoldsRecords(existingPlan)) {
    throw new Problem('already-migrated', '.aigentmap/plan.json already holds records.', 'Remove .aigentmap/ (or move it aside) before migrating again; migration never overwrites live records.');
  }
  if (!existsSync(legacyDir)) {
    throw new Problem('legacy-missing', 'No .aigent/ directory in this project.', 'Point --project at a devlead v1 project, or run aigentmap init for a new one.');
  }
  const actions: string[] = [];
  mkdirSync(join(newDir, 'features'), { recursive: true });
  mkdirSync(join(newDir, 'evidence'), { recursive: true });
  mkdirSync(join(newDir, 'scripts'), { recursive: true });
  mkdirSync(join(newDir, 'hooks'), { recursive: true });

  // Plan
  const legacyPlanPath = join(legacyDir, 'plan.json');
  let planItems = 0;
  if (existsSync(legacyPlanPath)) {
    const legacy = readJson<LegacyPlanFile>(legacyPlanPath, () => ({ items: [] }));
    const converted = convertLegacyPlan(legacy);
    planItems = converted.items.length;
    atomicWrite(existingPlan, `${JSON.stringify(converted, null, 2)}\n`);
    actions.push(`plan: ${planItems} items converted`);
  }

  // Memory
  const legacyMemoryPath = join(legacyDir, 'memory', 'memory.json');
  let memoryEntries = 0;
  if (existsSync(legacyMemoryPath)) {
    const legacy = readJson<{ entries: LegacyMemoryEntry[] }>(legacyMemoryPath, () => ({ entries: [] }));
    const entries = legacy.entries.map(convertMemoryEntry);
    memoryEntries = entries.length;
    atomicWrite(join(newDir, 'memory.json'), `${JSON.stringify({ format: 2, entries }, null, 2)}\n`);
    actions.push(`memory: ${memoryEntries} entries converted`);
  }

  // Features
  const legacyFeaturesDir = join(legacyDir, 'features');
  let features = 0;
  if (existsSync(legacyFeaturesDir)) {
    for (const file of readdirSync(legacyFeaturesDir).filter((f) => f.endsWith('.json')).sort()) {
      const legacy = readJson<LegacyFeature>(join(legacyFeaturesDir, file), () => ({ key: file.slice(0, -5) }));
      atomicWrite(join(newDir, 'features', `${legacy.key}.md`), convertFeature(legacy));
      features++;
    }
    actions.push(`features: ${features} records converted`);
  }

  // Charter → AGENTS.md (own markers: init's refresh must never overwrite it)
  const CHARTER_START = '<!-- aigentmap-charter:start -->';
  const CHARTER_END = '<!-- aigentmap-charter:end -->';
  const charterPath = join(legacyDir, 'charter.json');
  if (existsSync(charterPath)) {
    const charter = readJson<LegacyCharter>(charterPath, () => ({}));
    const block = charterToAgentsBlock(charter, CHARTER_START, CHARTER_END);
    const agentsPath = join(root, 'AGENTS.md');
    const existing = readText(agentsPath);
    if (existing === undefined) atomicWrite(agentsPath, block);
    else if (!existing.includes(CHARTER_START)) atomicWrite(agentsPath, `${existing.replace(/\n*$/, '\n')}\n${block}`);
    actions.push('charter: AGENTS.md block written (migrated)');
  }

  // Environment → scripts
  const envPath = join(legacyDir, 'environment.json');
  if (existsSync(envPath)) {
    const legacyEnv = readJson<LegacyEnvironment>(envPath, () => ({}));
    const scripts = environmentToScripts(legacyEnv);
    atomicWrite(join(newDir, 'scripts', 'verify.mjs'), scripts.verify);
    atomicWrite(join(newDir, 'scripts', 'prepare.mjs'), scripts.prepare);
    actions.push('environment: scripts/verify.mjs + prepare.mjs stubs written');
  }

  actions.push('legacy .aigent/ left untouched; remove it by hand when satisfied (git revert undoes this migration)');
  return { actions, planItems, memoryEntries, features };
}
