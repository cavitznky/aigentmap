/**
 * HANDOFF.md: a projection of the in-progress items, never an append log.
 * The plan item's one-line `handoff` field is the source; this file is
 * regenerated from it, capped hard, and gitignored — deleting it loses nothing.
 */
import { join } from 'node:path';
import type { PlanItem } from './plan.js';
import { loadPlan } from './plan.js';
import { HANDOFF_BUDGET_CHARS, atomicWrite, recordsDir } from './store.js';

export function handoffPath(root: string): string {
  return join(recordsDir(root), 'HANDOFF.md');
}

export function renderHandoff(items: readonly PlanItem[], date: string): string {
  const active = items.filter((i) => i.status === 'in-progress' || i.status === 'blocked').slice(0, 3);
  const lines = [`# Handoff — ${date}`, ''];
  if (active.length === 0) {
    lines.push('Nothing in progress.');
  } else {
    for (const item of active) {
      const where = item.feature !== undefined ? ` [${item.feature}]` : '';
      const state = item.status === 'blocked' ? 'BLOCKED' : 'in-progress';
      lines.push(`- ${item.key}${where} (${state}): ${item.handoff ?? '(no handoff line yet)'}`);
    }
  }
  const text = `${lines.join('\n')}\n`;
  return text.length <= HANDOFF_BUDGET_CHARS ? text : `${text.slice(0, HANDOFF_BUDGET_CHARS - 2)}…\n`;
}

/** Regenerates HANDOFF.md from the plan on disk. Returns the rendered text. */
export function regenerateHandoff(root: string, date: string): string {
  const text = renderHandoff(loadPlan(root).items, date);
  atomicWrite(handoffPath(root), text);
  return text;
}
