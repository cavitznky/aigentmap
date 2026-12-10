/**
 * Workspace: several git repositories as one project. The primary repo
 * holds the records (plan, memory, features); members are listed in
 * `.aigentmap/workspace.json` with their path relative to the primary's
 * parent directory. A session started inside a member resolves to the
 * primary, so every tool sees the same records.
 */
import { existsSync, readdirSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { readJson, recordsDir } from './store.js';

export interface WorkspaceRepository {
  readonly name: string;
  /** Path relative to the primary's parent (workspace root). */
  readonly path: string;
  readonly remote?: string;
  readonly role?: 'primary' | 'member';
}

export interface WorkspaceFile {
  format: 2;
  repositories: WorkspaceRepository[];
}

export function workspacePath(root: string): string {
  return join(recordsDir(root), 'workspace.json');
}

/** The workspace as recorded in the primary, or undefined for a single-repo project. */
export function loadWorkspace(root: string): WorkspaceFile | undefined {
  const path = workspacePath(root);
  if (!existsSync(path)) return undefined;
  return readJson<WorkspaceFile>(path, () => ({ format: 2, repositories: [] }));
}

/** The primary repository entry (role primary, else the first). */
export function primaryRepository(ws: WorkspaceFile): WorkspaceRepository {
  return ws.repositories.find((r) => r.role === 'primary') ?? (ws.repositories[0] as WorkspaceRepository);
}

/** Absolute directory of a workspace repository. */
export function repoDir(primaryRoot: string, repo: WorkspaceRepository): string {
  return resolve(dirname(primaryRoot), repo.path);
}

/**
 * Finds the primary root from any directory inside a workspace member:
 * walk up looking for `.aigentmap/` (primary itself), else a sibling
 * workspace.json whose repository paths contain this directory.
 */
export function findWorkspacePrimary(startDir: string): string | undefined {
  let dir = startDir;
  for (;;) {
    if (existsSync(join(recordsDir(dir), 'workspace.json'))) return dir;
    // Member? Check siblings of every ancestor for a primary holding us.
    const siblings = parentSiblings(dir);
    for (const candidate of siblings) {
      const ws = loadWorkspace(candidate);
      if (ws === undefined) continue;
      const primary = primaryRepository(ws);
      const primaryDir = repoDir(candidate, primary);
      const memberDirs = ws.repositories.map((r) => repoDir(candidate, r));
      if (memberDirs.some((m) => startDir === m || startDir.startsWith(`${m}/`))) return primaryDir;
    }
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

function parentSiblings(dir: string): string[] {
  const parent = dirname(dir);
  if (parent === dir) return [];
  try {
    return readdirSync(parent)
      .map((name) => join(parent, name))
      .filter((p) => existsSync(join(recordsDir(p), 'workspace.json')));
  } catch {
    return [];
  }
}

export function repoNameFromPath(path: string): string {
  return basename(path);
}

export function relativeRepoPath(primaryRoot: string, repoAbsPath: string): string {
  return relative(dirname(primaryRoot), repoAbsPath);
}
