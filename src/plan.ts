/**
 * The plan: structured items with acceptance criteria. An item with criteria
 * reaches `done` only with one evidence line per criterion — the gate lives in
 * the tool, and the CI check repeats it at merge time as the backstop.
 */
import { join } from 'node:path';
import { Problem } from './errors.js';
import { nowIso, readJson, recordsDir, updateJson } from './store.js';

export type PlanStatus = 'planned' | 'in-progress' | 'blocked' | 'done' | 'dropped';

export interface PlanItem {
  key: string;
  title: string;
  status: PlanStatus;
  feature?: string;
  /** Workspace repository this item belongs to (undefined = primary / shared). */
  repository?: string;
  criteria: string[];
  evidence: string[];
  handoff?: string;
  dependsOn: string[];
  createdAt: string;
  updatedAt: string;
}

export interface PlanFile {
  format: 2;
  items: PlanItem[];
}

const KEY = /^[a-z0-9][a-z0-9-]*$/;

export function planPath(root: string): string {
  return join(recordsDir(root), 'plan.json');
}

export function loadPlan(root: string): PlanFile {
  return readJson<PlanFile>(planPath(root), () => ({ format: 2, items: [] }));
}

export interface AddItemInput {
  key: string;
  title: string;
  feature?: string;
  repository?: string;
  criteria?: string[];
  dependsOn?: string[];
}

export async function addItem(root: string, input: AddItemInput): Promise<PlanItem> {
  if (!KEY.test(input.key)) {
    throw new Problem('invalid-key', `Plan key "${input.key}" must be lowercase words joined by hyphens.`, 'Rename it, for example "discount-codes".');
  }
  let created: PlanItem | undefined;
  await updateJson<PlanFile>(planPath(root), () => ({ format: 2, items: [] }), (plan) => {
    if (plan.items.some((i) => i.key === input.key)) {
      throw new Problem('item-exists', `A plan item "${input.key}" already exists.`, 'Use plan_show to read it or choose another key.');
    }
    for (const dep of input.dependsOn ?? []) {
      if (!plan.items.some((i) => i.key === dep)) {
        throw new Problem('unknown-dependency', `Item "${input.key}" depends on "${dep}", which is not in the plan.`, 'Add that item first or drop the dependency.');
      }
    }
    const at = nowIso();
    created = {
      key: input.key,
      title: input.title,
      status: 'planned',
      ...(input.feature !== undefined ? { feature: input.feature } : {}),
      ...(input.repository !== undefined ? { repository: input.repository } : {}),
      criteria: input.criteria ?? [],
      evidence: [],
      dependsOn: input.dependsOn ?? [],
      createdAt: at,
      updatedAt: at,
    };
    plan.items.push(created);
  });
  return created as PlanItem;
}

export interface UpdateItemPatch {
  status?: PlanStatus;
  title?: string;
  criteria?: string[];
  evidence?: string[];
  handoff?: string;
  feature?: string | null;
  repository?: string | null;
}

export async function updateItem(root: string, key: string, patch: UpdateItemPatch): Promise<PlanItem> {
  let updated: PlanItem | undefined;
  await updateJson<PlanFile>(planPath(root), () => ({ format: 2, items: [] }), (plan) => {
    const item = plan.items.find((i) => i.key === key);
    if (item === undefined) {
      throw new Problem('item-unknown', `No plan item "${key}".`, 'Call plan_list to see the keys that exist.');
    }
    const nextCriteria = patch.criteria ?? item.criteria;
    const nextEvidence = patch.evidence ?? item.evidence;
    if (patch.status === 'done' && nextCriteria.length > 0 && nextEvidence.length < nextCriteria.length) {
      throw new Problem(
        'evidence-required',
        `Item "${key}" has ${nextCriteria.length} criteria but only ${nextEvidence.length} evidence line(s).`,
        'Add one evidence line per criterion with plan_update (what you ran or saw), then set status to done.',
        nextCriteria.map((c, i) => `criterion ${i + 1}: ${c} — evidence so far: ${nextEvidence[i] ?? '(none)'}`),
      );
    }
    if (patch.status !== undefined) item.status = patch.status;
    if (patch.title !== undefined) item.title = patch.title;
    if (patch.criteria !== undefined) item.criteria = patch.criteria;
    if (patch.evidence !== undefined) item.evidence = patch.evidence;
    if (patch.handoff !== undefined) item.handoff = patch.handoff;
    if (patch.feature === null) delete item.feature;
    else if (patch.feature !== undefined) item.feature = patch.feature;
    if (patch.repository === null) delete item.repository;
    else if (patch.repository !== undefined) item.repository = patch.repository;
    item.updatedAt = nowIso();
    updated = item;
  });
  return updated as PlanItem;
}

export interface ListFilter {
  status?: PlanStatus[];
  feature?: string;
  repository?: string;
  contains?: string;
}

export function listItems(root: string, filter: ListFilter): PlanItem[] {
  const { items } = loadPlan(root);
  return items.filter((i) => {
    if (filter.status !== undefined && filter.status.length > 0 && !filter.status.includes(i.status)) return false;
    if (filter.feature !== undefined && i.feature !== filter.feature) return false;
    if (filter.repository !== undefined && i.repository !== filter.repository) return false;
    if (filter.contains !== undefined && !`${i.key} ${i.title}`.toLowerCase().includes(filter.contains.toLowerCase())) return false;
    return true;
  });
}

export function showItem(root: string, key: string): PlanItem {
  const item = loadPlan(root).items.find((i) => i.key === key);
  if (item === undefined) {
    throw new Problem('item-unknown', `No plan item "${key}".`, 'Call plan_list to see the keys that exist.');
  }
  return item;
}
