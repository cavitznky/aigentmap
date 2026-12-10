/**
 * The tool surface: 13 tools over the store. Every answer is one short text;
 * every refusal is one sentence — message, then next action — plus the same
 * problem as structured content. Schemas are strict objects, so an argument
 * the caller misspells is refused by name instead of silently dropped.
 */
import { z } from 'zod';
import { Problem, isProblem, toProblem } from './errors.js';
import { derivedHits, featurePath, listFeatures, openFeature, readFeature, recordWalk, renderFeature } from './feature.js';
import { regenerateHandoff } from './handoff.js';
import { addItem, listItems, showItem, updateItem, type PlanItem } from './plan.js';
import { forget, recall, remember } from './memory.js';
import { findProjectRoot, today } from './store.js';
import { runVerify } from './verify.js';
import { findWorkspacePrimary, loadWorkspace } from './workspace.js';

function resolveRoot(ctx: ToolContext): string {
  if (ctx.root !== undefined) return ctx.root;
  const byWalk = findProjectRoot(process.cwd());
  if (byWalk !== undefined) return byWalk;
  const primary = findWorkspacePrimary(process.cwd());
  if (primary !== undefined) return primary;
  throw new Problem('not-initialized', 'This project has no .aigentmap/ directory yet.', 'Ask the user to run `aigentmap init` (or run it yourself), then call again.');
}

export interface ToolContext {
  /** Project root holding `.aigentmap/`, or undefined in an uninitialized project. */
  readonly root: string | undefined;
}

export interface ToolResult {
  readonly text: string;
  readonly structured?: Record<string, unknown>;
}

export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly schema: z.ZodType;
  readonly handler: (args: unknown, ctx: ToolContext) => Promise<ToolResult>;
}

function ok(text: string): ToolResult {
  return { text };
}

function refuse(problem: Problem): ToolResult {
  return { text: problem.sentence(), structured: problem.structured() };
}

function requireRoot(ctx: ToolContext): string {
  // Resolved per call: a session that starts before `aigentmap init` must
  // start working right after init, without an MCP restart.
  return resolveRoot(ctx);
}

function define(
  name: string,
  description: string,
  schema: z.ZodType,
  run: (args: never, root: string) => Promise<string>,
): ToolDefinition {
  return {
    name,
    description,
    schema,
    handler: async (args, ctx) => {
      try {
        const root = requireRoot(ctx);
        const parsed = schema.parse(args) as never;
        return ok(await run(parsed, root));
      } catch (error) {
        return refuse(toProblem(error));
      }
    },
  };
}

const keySchema = z.string().min(1).max(80);

function renderItem(item: PlanItem, full: boolean): string {
  const lines = [`${item.key} (${item.status})${item.feature !== undefined ? ` [${item.feature}]` : ''}${item.repository !== undefined ? ` @${item.repository}` : ''}: ${item.title}`];
  if (full) {
    if (item.criteria.length > 0) {
      lines.push('criteria:');
      item.criteria.forEach((c, i) => lines.push(`  ${i + 1}. ${c}`));
      lines.push('evidence:');
      item.evidence.forEach((e, i) => lines.push(`  ${i + 1}. ${e}`));
      if (item.evidence.length < item.criteria.length) lines.push(`  (${item.criteria.length - item.evidence.length} criteria still without evidence)`);
    }
    if (item.handoff !== undefined) lines.push(`handoff: ${item.handoff}`);
    if (item.dependsOn.length > 0) lines.push(`depends on: ${item.dependsOn.join(', ')}`);
  }
  return lines.join('\n');
}

export function buildTools(): ToolDefinition[] {
  return [
    define(
      'feature_open',
      'Start a feature record: why it exists. One line of why; source link optional. Read it back with feature_show.',
      z.strictObject({
        key: keySchema,
        why: z.string().min(1).max(300),
        source: z.string().max(500).optional(),
        aliases: z.array(z.string().min(1).max(60)).max(10).optional(),
      }),
      async (args: { key: string; why: string; source?: string; aliases?: string[] }, root) => {
        const record = await openFeature(root, args);
        return `ok ${record.key} (${record.frontmatter.status}). Recorded at .aigentmap/features/${record.key}.md`;
      },
    ),
    define(
      'feature_list',
      'List features: key, status, one-line why. Read this before exploring the code for a change.',
      z.strictObject({}),
      async (_args: Record<string, never>, root) => {
        const features = listFeatures(root);
        if (features.length === 0) return 'No features recorded yet. Start one with feature_open when this work belongs to a feature.';
        return features.map((f) => `${f.key} (${f.frontmatter.status}): ${f.frontmatter.why || '(no why recorded)'}`).join('\n');
      },
    ),
    define(
      'feature_show',
      'Read one feature: birth note, rules, decisions, walks, and code places derived from the tree. Bounded by default.',
      z.strictObject({
        key: keySchema,
        full: z.boolean().optional(),
        section: z.string().min(1).max(60).optional(),
      }),
      async (args: { key: string; full?: boolean; section?: string }, root) => {
        const record = readFeature(root, args.key);
        return renderFeature(root, record, { ...(args.full !== undefined ? { full: args.full } : {}), ...(args.section !== undefined ? { section: args.section } : {}) });
      },
    ),
    define(
      'feature_walk',
      'Record that a feature was walked end to end: summary plus the evidence path saved under .aigentmap/evidence/.',
      z.strictObject({
        key: keySchema,
        summary: z.string().min(1).max(300),
        evidencePath: z.string().min(1).max(300),
      }),
      async (args: { key: string; summary: string; evidencePath: string }, root) => {
        await recordWalk(root, args);
        return `ok ${args.key} walked recorded (${args.evidencePath})`;
      },
    ),
    define(
      'plan_add',
      'Add one plan item with acceptance criteria. Name its feature when the work belongs to one.',
      z.strictObject({
        key: keySchema,
        title: z.string().min(1).max(200),
        feature: keySchema.optional(),
        repository: keySchema.optional(),
        criteria: z.array(z.string().min(1).max(300)).max(20).optional(),
        dependsOn: z.array(keySchema).max(10).optional(),
      }),
      async (args: { key: string; title: string; feature?: string; repository?: string; criteria?: string[]; dependsOn?: string[] }, root) => {
        if (args.feature !== undefined) readFeature(root, args.feature);
        const item = await addItem(root, args);
        regenerateHandoff(root, today());
        return `ok ${item.key} planned${item.feature !== undefined ? ` under ${item.feature}` : ''}${item.repository !== undefined ? ` in ${item.repository}` : ''}`;
      },
    ),
    define(
      'plan_update',
      'Update one item: status, title, criteria, evidence (one line per criterion), handoff, feature. null feature unlinks.',
      z.strictObject({
        key: keySchema,
        status: z.enum(['planned', 'in-progress', 'blocked', 'done', 'dropped']).optional(),
        title: z.string().min(1).max(200).optional(),
        criteria: z.array(z.string().min(1).max(300)).max(20).optional(),
        evidence: z.array(z.string().min(1).max(500)).max(20).optional(),
        handoff: z.string().max(1200).optional(),
        feature: keySchema.nullable().optional(),
        repository: keySchema.nullable().optional(),
      }),
      async (args: { key: string; status?: PlanItem['status']; title?: string; criteria?: string[]; evidence?: string[]; handoff?: string; feature?: string | null; repository?: string | null }, root) => {
        if (args.feature !== undefined && args.feature !== null) readFeature(root, args.feature);
        const item = await updateItem(root, args.key, args);
        regenerateHandoff(root, today());
        return `ok ${item.key} is ${item.status}`;
      },
    ),
    define(
      'plan_list',
      'List plan items, one line each. Filter by status, feature or words in key/title.',
      z.strictObject({
        status: z.array(z.enum(['planned', 'in-progress', 'blocked', 'done', 'dropped'])).optional(),
        feature: keySchema.optional(),
        repository: keySchema.optional(),
        contains: z.string().min(1).max(120).optional(),
      }),
      async (args: { status?: PlanItem['status'][]; feature?: string; repository?: string; contains?: string }, root) => {
        const items = listItems(root, args);
        if (items.length === 0) return 'No plan items match. Add one with plan_add when work starts.';
        return items.map((i) => renderItem(i, false)).join('\n');
      },
    ),
    define(
      'plan_show',
      'Show one plan item: criteria and evidence lines. full:true also lists dependencies and the handoff.',
      z.strictObject({ key: keySchema, full: z.boolean().optional() }),
      async (args: { key: string; full?: boolean }, root) => renderItem(showItem(root, args.key), args.full === true),
    ),
    define(
      'remember',
      'Record a durable decision or note under a key. Rewriting the same key replaces it.',
      z.strictObject({
        key: keySchema,
        text: z.string().min(1).max(2000),
        kind: z.enum(['decision', 'note', 'directive']).optional(),
      }),
      async (args: { key: string; text: string; kind?: 'decision' | 'note' | 'directive' }, root) => {
        const result = await remember(root, args.key, args.text, args.kind ?? 'note');
        return `ok${result.replaced ? ' (replaced)' : ''}`;
      },
    ),
    define(
      'recall',
      'Read memory: one key whole, or search by words and kind. Answers with the newest first.',
      z.strictObject({
        key: keySchema.optional(),
        contains: z.string().min(1).max(120).optional(),
        kind: z.enum(['decision', 'note', 'directive']).optional(),
      }),
      async (args: { key?: string; contains?: string; kind?: 'decision' | 'note' | 'directive' }, root) => {
        const hits = recall(root, args);
        if (hits.length === 0) return 'Nothing remembered matches. Record it with remember if it should survive this session.';
        if (hits.length === 1 && args.key !== undefined) {
          const hit = hits[0] as (typeof hits)[number];
          return `${hit.key} (${hit.kind}, ${hit.at}): ${hit.text}`;
        }
        return hits.slice(0, 20).map((h) => `${h.key} (${h.kind}): ${h.text.slice(0, 160)}`).join('\n');
      },
    ),
    define(
      'forget',
      'Delete one memory record. A reason is required so the deletion itself is explained.',
      z.strictObject({ key: keySchema, reason: z.string().min(1).max(300) }),
      async (args: { key: string; reason: string }, root) => {
        await forget(root, args.key, args.reason);
        return 'ok';
      },
    ),
    define(
      'verify',
      'Run the project test command scoped to changed/provided paths; omit paths to auto-scope from git changes, full:true runs everything (promote). Prefer this over shelling the test runner. Answers with the verdict and failing names only.',
      z.strictObject({
        paths: z.array(z.string().min(1).max(300)).max(20).optional(),
        full: z.boolean().optional(),
      }),
      async (args: { paths?: string[]; full?: boolean }, root) => {
        const result = await runVerify(root, { ...(args.full !== undefined ? { full: args.full } : {}), ...(args.paths !== undefined ? { paths: args.paths } : {}) });
        const verdict = result.exitCode === 0 ? 'passed' : `FAILED (${result.exitCode})`;
        const seconds = (result.durationMs / 1000).toFixed(1);
        const failing = result.failedNames.length > 0 ? `\nfailing:\n${result.failedNames.map((f) => `- ${f}`).join('\n')}` : '';
        const tail = result.exitCode === 0 ? '' : `\noutput tail:\n${result.tail.slice(-1200)}`;
        return `verify ${verdict} — ${result.command} in ${seconds}s${failing}${tail}`;
      },
    ),
    define(
      'handoff_set',
      'Set the in-progress item\'s one-line handoff (next step and open threads), then regenerate HANDOFF.md.',
      z.strictObject({ key: keySchema, text: z.string().min(1).max(1200) }),
      async (args: { key: string; text: string }, root) => {
        const item = await updateItem(root, args.key, { handoff: args.text });
        regenerateHandoff(root, today());
        return `ok ${item.key} handoff recorded`;
      },
    ),
  ];
}

export { derivedHits, featurePath, findProjectRoot };
export { isProblem };
