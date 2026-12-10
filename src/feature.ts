/**
 * A feature record: one Markdown file per feature. The frontmatter carries the
 * birth note (`why`, optional `source`); the body carries rules, decisions and
 * walks. Code links are NOT stored — `feature_show` derives them from the tree,
 * so the record can never go stale about files.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { Problem } from './errors.js';
import { atomicWrite, readText, today, recordsDir } from './store.js';

export const FEATURE_SHOW_BUDGET_CHARS = 4000;
const FEATURE_FULL_CAP_CHARS = 16000;

export interface FeatureFrontmatter {
  status: string;
  why: string;
  source: string;
  aliases: string[];
}

export interface FeatureRecord {
  key: string;
  frontmatter: FeatureFrontmatter;
  body: string;
  path: string;
}

export function featuresDir(root: string): string {
  return join(recordsDir(root), 'features');
}

export function featurePath(root: string, key: string): string {
  return join(featuresDir(root), `${key}.md`);
}

function parseList(raw: string): string[] {
  const trimmed = raw.trim().replace(/^\[/, '').replace(/\]$/, '');
  if (trimmed === '') return [];
  return trimmed.split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter((s) => s !== '');
}

function unquote(raw: string): string {
  const t = raw.trim();
  if (t.startsWith('"') && t.endsWith('"')) {
    try { return JSON.parse(t) as string; } catch { return t.slice(1, -1); }
  }
  return t.replace(/^'|'$/g, '');
}

/** Parses the flat `key: value` frontmatter; unknown keys are ignored, missing ones default empty. */
export function parseFrontmatter(text: string): { frontmatter: FeatureFrontmatter; body: string } {
  const frontmatter: FeatureFrontmatter = { status: 'idea', why: '', source: '', aliases: [] };
  if (!text.startsWith('---\n')) return { frontmatter, body: text };
  const end = text.indexOf('\n---', 4);
  if (end === -1) return { frontmatter, body: text };
  const head = text.slice(4, end);
  const body = text.slice(end + 4).replace(/^\n/, '');
  for (const line of head.split('\n')) {
    const m = /^([a-zA-Z]+):\s*(.*)$/.exec(line);
    if (m === null) continue;
    const field = m[1] as string;
    const value = m[2] as string;
    if (field === 'status') frontmatter.status = unquote(value) || 'idea';
    else if (field === 'why') frontmatter.why = unquote(value);
    else if (field === 'source') frontmatter.source = unquote(value);
    else if (field === 'aliases') frontmatter.aliases = parseList(value);
  }
  return { frontmatter, body };
}

export function readFeature(root: string, key: string): FeatureRecord {
  const path = featurePath(root, key);
  const text = readText(path);
  if (text === undefined) {
    throw new Problem('feature-unknown', `No feature "${key}".`, 'Call feature_list to see the keys that exist, or feature_open to start it.');
  }
  const { frontmatter, body } = parseFrontmatter(text);
  return { key, frontmatter, body, path };
}

export function listFeatures(root: string): FeatureRecord[] {
  const dir = featuresDir(root);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((f) => readFeature(root, f.slice(0, -3)));
}

export interface OpenFeatureInput {
  key: string;
  why: string;
  source?: string;
  aliases?: string[];
}

export async function openFeature(root: string, input: OpenFeatureInput): Promise<FeatureRecord> {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(input.key)) {
    throw new Problem('invalid-key', `Feature key "${input.key}" must be lowercase words joined by hyphens.`, 'Rename it, for example "checkout-flow".');
  }
  const path = featurePath(root, input.key);
  if (existsSync(path)) {
    throw new Problem('feature-exists', `Feature "${input.key}" already exists.`, 'Read it with feature_show instead of opening it again.');
  }
  const aliases = input.aliases ?? [];
  const head = [
    '---',
    'status: idea',
    `why: ${JSON.stringify(input.why)}`,
    `source: ${JSON.stringify(input.source ?? '')}`,
    `aliases: [${aliases.join(', ')}]`,
    '---',
    `# ${input.key}`,
    '',
    '## Rules',
    '',
    '## Decisions',
    '',
    '## Walks',
    '',
  ].join('\n');
  atomicWrite(path, head);
  return readFeature(root, input.key);
}

export interface WalkInput {
  key: string;
  summary: string;
  evidencePath: string;
}

/** Appends one walk line under `## Walks`; the evidence path must exist in the project. */
export async function recordWalk(root: string, input: WalkInput): Promise<void> {
  const record = readFeature(root, input.key);
  const evidenceAbs = join(root, input.evidencePath);
  if (!existsSync(evidenceAbs)) {
    throw new Problem('evidence-missing', `Evidence path "${input.evidencePath}" does not exist in this project.`, 'Walk the feature first and save its output (screenshot, log, response) under .aigentmap/evidence/, then record the walk.');
  }
  const original = readText(record.path) as string;
  const line = `- ${today()}: ${input.summary} — ${input.evidencePath}`;
  const marker = '## Walks';
  const at = original.indexOf(marker);
  let next: string;
  if (at === -1) {
    next = `${original.replace(/\n*$/, '\n')}\n## Walks\n${line}\n`;
  } else {
    const after = at + marker.length;
    next = `${original.slice(0, after)}\n${line}${original.slice(after)}`;
  }
  atomicWrite(record.path, next);
}

export interface WalkRecord {
  readonly date: string;
  readonly summary: string;
  readonly evidencePath: string;
}

/** Parses the `## Walks` section lines written by recordWalk: `- <date>: <summary> — <evidencePath>`. */
export function parseWalks(body: string): WalkRecord[] {
  const walks: WalkRecord[] = [];
  const start = body.indexOf('## Walks');
  if (start === -1) return walks;
  const section = body.slice(start + '## Walks'.length);
  const end = section.search(/^## /m);
  const lines = (end === -1 ? section : section.slice(0, end)).split('\n');
  for (const line of lines) {
    const m = /^- (\d{4}-\d{2}-\d{2}): (.+?) — (\S+)\s*$/.exec(line.trim());
    if (m !== null) walks.push({ date: m[1] as string, summary: m[2] as string, evidencePath: m[3] as string });
  }
  return walks;
}

const SCAN_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.py', '.rb', '.go', '.php', '.md']);
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.aigentmap', 'vendor', '.venv', 'target']);

/** Code places naming the feature's key or aliases — derived, capped, never stored. */
export function derivedHits(root: string, record: FeatureRecord, maxHits = 20): string[] {
  const terms = [record.key, ...record.frontmatter.aliases].filter((t) => t.length >= 3);
  if (terms.length === 0) return [];
  const hits: string[] = [];
  const visit = (dir: string): void => {
    if (hits.length >= maxHits) return;
    let names: string[];
    try { names = readdirSync(dir); } catch { return; }
    for (const name of names.sort()) {
      if (hits.length >= maxHits) return;
      if (name.startsWith('.') && name !== '.') continue;
      const full = join(dir, name);
      let st;
      try { st = statSync(full); } catch { continue; }
      if (st.isDirectory()) {
        if (!SKIP_DIRS.has(name)) visit(full);
        continue;
      }
      const ext = name.slice(name.lastIndexOf('.'));
      if (!SCAN_EXTENSIONS.has(ext) || st.size > 262144) continue;
      let text: string;
      try { text = readFileSync(full, 'utf8'); } catch { continue; }
      const lines = text.split('\n');
      for (let i = 0; i < lines.length && hits.length < maxHits; i++) {
        const line = lines[i] as string;
        if (terms.some((t) => line.includes(t))) {
          hits.push(`${relative(root, full)}:${i + 1}: ${line.trim().slice(0, 160)}`);
        }
      }
    }
  };
  visit(root);
  return hits;
}

/** The bounded view a session gets by default; `full` raises the cap, a `section` names one section. */
export function renderFeature(root: string, record: FeatureRecord, options: { full?: boolean; section?: string }): string {
  const cap = options.full === true ? FEATURE_FULL_CAP_CHARS : FEATURE_SHOW_BUDGET_CHARS;
  const head = [
    `feature ${record.key} (${record.frontmatter.status})`,
    `why: ${record.frontmatter.why || '(none recorded)'}`,
    ...(record.frontmatter.source !== '' ? [`source: ${record.frontmatter.source}`] : []),
    ...(record.frontmatter.aliases.length > 0 ? [`aliases: ${record.frontmatter.aliases.join(', ')}`] : []),
    '',
  ].join('\n');
  let body = record.body;
  if (options.section !== undefined) {
    const wanted = options.section.toLowerCase();
    const sections = body.split(/^## /m).slice(1);
    const hit = sections.find((s) => (s.split('\n')[0] ?? '').toLowerCase().includes(wanted));
    body = hit === undefined ? `(no section matching "${options.section}")` : `## ${hit}`;
  }
  const hits = derivedHits(root, record);
  const hitBlock = hits.length > 0 ? `\n\nplaces naming it in code (derived):\n${hits.map((h) => `- ${h}`).join('\n')}` : '';
  const text = `${head}${body}${hitBlock}`;
  if (text.length <= cap) return text;
  return `${text.slice(0, cap - 80)}\n… (cut at ${cap} chars; pass full:true or section to read the rest)\n`;
}
