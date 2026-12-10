/**
 * Project memory: decisions and notes worth surviving a compaction. One flat
 * list — kind says what a record is (decision, note, directive), nothing more.
 */
import { join } from 'node:path';
import { Problem } from './errors.js';
import { nowIso, readJson, recordsDir, updateJson } from './store.js';

export type MemoryKind = 'decision' | 'note' | 'directive';

export interface MemoryEntry {
  key: string;
  text: string;
  kind: MemoryKind;
  at: string;
}

export interface MemoryFile {
  format: 2;
  entries: MemoryEntry[];
}

export function memoryPath(root: string): string {
  return join(recordsDir(root), 'memory.json');
}

export function loadMemory(root: string): MemoryFile {
  return readJson<MemoryFile>(memoryPath(root), () => ({ format: 2, entries: [] }));
}

export async function remember(root: string, key: string, text: string, kind: MemoryKind): Promise<{ replaced: boolean }> {
  let replaced = false;
  await updateJson<MemoryFile>(memoryPath(root), () => ({ format: 2, entries: [] }), (mem) => {
    const at = nowIso();
    const existing = mem.entries.find((e) => e.key === key);
    if (existing !== undefined) {
      existing.text = text;
      existing.kind = kind;
      existing.at = at;
      replaced = true;
    } else {
      mem.entries.push({ key, text, kind, at });
    }
  });
  return { replaced };
}

export async function forget(root: string, key: string, reason: string): Promise<void> {
  if (reason.trim() === '') {
    throw new Problem('reason-required', 'Forgetting a record needs a reason.', 'Call forget again with a reason saying why it no longer holds.');
  }
  await updateJson<MemoryFile>(memoryPath(root), () => ({ format: 2, entries: [] }), (mem) => {
    const before = mem.entries.length;
    mem.entries = mem.entries.filter((e) => e.key !== key);
    if (mem.entries.length === before) {
      throw new Problem('memory-unknown', `Nothing is remembered under "${key}".`, 'Call recall to list the keys that exist.');
    }
  });
}

export interface RecallQuery {
  key?: string;
  contains?: string;
  kind?: MemoryKind;
}

export function recall(root: string, query: RecallQuery): MemoryEntry[] {
  const { entries } = loadMemory(root);
  if (query.key !== undefined) {
    const hit = entries.find((e) => e.key === query.key);
    return hit === undefined ? [] : [hit];
  }
  return entries.filter((e) => {
    if (query.kind !== undefined && e.kind !== query.kind) return false;
    if (query.contains !== undefined && !`${e.key} ${e.text}`.toLowerCase().includes(query.contains.toLowerCase())) return false;
    return true;
  });
}
