/**
 * The store: `.aigentmap/` inside the project, found by walking up from the
 * session's directory. Files are the source of truth; writes are atomic
 * (tmp + rename) and serialized per file with a lock file, so two sessions
 * cannot interleave a read-modify-write.
 */
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { Problem } from './errors.js';

export const RECORDS_DIR = '.aigentmap';
export const HANDOFF_BUDGET_CHARS = 1500;

/** True when the directory holds an `.aigentmap/` records directory. */
export function hasRecordsDir(dir: string): boolean {
  return existsSync(join(dir, RECORDS_DIR));
}

/** The project root: the first ancestor (including start) holding `.aigentmap/`. */
export function findProjectRoot(startDir: string): string | undefined {
  let dir = startDir;
  for (;;) {
    if (hasRecordsDir(dir)) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** The records directory of a project: `.aigentmap/` under its root. */
export function recordsDir(root: string): string {
  return join(root, RECORDS_DIR);
}

/**
 * Basename of the entry script with symlinks resolved. npm bin shims
 * (`.bin/aigentmap` -> `dist/cli.js`) hide the real filename from
 * `process.argv[1]`, so entry guards must look through the symlink —
 * matching the raw shim path makes the CLI exit silently when installed.
 */
export function entryBasename(entry: string): string {
  try {
    return basename(realpathSync(entry));
  } catch {
    return basename(entry);
  }
}

export function atomicWrite(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  writeFileSync(tmp, content, 'utf8');
  renameSync(tmp, path);
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/** Runs `fn` while holding `<path>.lock`; a lock older than 10s is treated as abandoned. */
export async function withFileLock<T>(path: string, fn: () => Promise<T> | T): Promise<T> {
  mkdirSync(dirname(path), { recursive: true });
  const lock = `${path}.lock`;
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      const fd = openSync(lock, 'wx');
      closeSync(fd);
      break;
    } catch {
      let stale = false;
      try {
        stale = Date.now() - statSync(lock).mtimeMs > 10_000;
      } catch {
        stale = false;
      }
      if (stale) {
        try { unlinkSync(lock); } catch { /* another holder took it first */ }
        continue;
      }
      if (Date.now() > deadline) {
        throw new Problem('store-locked', `Another session is writing ${path} and did not finish.`, 'Wait a moment and call again.');
      }
      await sleep(25);
    }
  }
  try {
    return await fn();
  } finally {
    try { unlinkSync(lock); } catch { /* already gone */ }
  }
}

export function readText(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

export function readJson<T>(path: string, fallback: () => T): T {
  const text = readText(path);
  if (text === undefined || text.trim() === '') return fallback();
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Problem('record-unreadable', `${path} is not valid JSON and was left untouched.`, 'Fix the file by hand or restore it from git, then call again.');
  }
}

/** Read-modify-write one JSON record under its lock; the write itself is atomic. */
export async function updateJson<T>(path: string, initial: () => T, mutate: (value: T) => void): Promise<T> {
  return withFileLock(path, () => {
    const value = readJson<T>(path, initial);
    mutate(value);
    atomicWrite(path, `${JSON.stringify(value, null, 2)}\n`);
    return value;
  });
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function today(): string {
  return nowIso().slice(0, 10);
}
