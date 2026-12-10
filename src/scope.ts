/**
 * Import-graph scoping for verify: from changed files, walk the reverse
 * import graph (who imports this?) to the transitive set of test files
 * that can observe the change. Only relative specifiers are followed —
 * package imports are the runner's business. When the graph cannot be
 * built for every changed file, callers fall back to the full command:
 * a wrong green is worse than a slow one.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];
const TEST_HINT = /(?:\.test\.|\.spec\.|-test\.|__tests__)/;
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.aigentmap', 'vendor', 'target', '.venv', '__pycache__']);

function isSourceFile(name: string): boolean {
  return SOURCE_EXTENSIONS.some((ext) => name.endsWith(ext));
}

function isTestFile(relPath: string): boolean {
  return TEST_HINT.test(relPath);
}

function listSourceFiles(root: string): string[] {
  const out: string[] = [];
  const visit = (dir: string): void => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names.sort()) {
      if (name.startsWith('.') && name !== '.') continue;
      const full = join(dir, name);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (!SKIP_DIRS.has(name)) visit(full);
      } else if (isSourceFile(name) && st.size <= 524288) {
        out.push(relative(root, full));
      }
    }
  };
  visit(root);
  return out;
}

const IMPORT_RE = /(?:from\s+|import\s*\(|require\s*\()\s*['"]([^'"]+)['"]/g;

function specifiersOf(text: string): string[] {
  const out: string[] = [];
  for (const match of text.matchAll(IMPORT_RE)) {
    const spec = match[1];
    if (spec !== undefined && spec.startsWith('.')) out.push(spec);
  }
  return out;
}

function resolveSpecifier(root: string, fromFile: string, spec: string): string | undefined {
  const base = resolve(root, dirname(fromFile), spec);
  const candidates = [
    base,
    ...SOURCE_EXTENSIONS.map((ext) => `${base}${ext}`),
    ...SOURCE_EXTENSIONS.map((ext) => join(base, `index${ext}`)),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return relative(root, candidate);
    }
  }
  return undefined;
}

export interface ScopedTests {
  /** Test files reachable from the changed set, sorted. Empty when nothing changed. */
  readonly tests: string[];
  /** True when every changed file entered the graph; false means "fall back to full". */
  readonly complete: boolean;
  readonly unscoped: string[];
}

/**
 * Computes the test files affected by `changedFiles` (project-relative).
 * A changed test file is always included. A changed file that no graph
 * edge reaches and that is not itself a test marks the result incomplete.
 */
export function scopedTests(root: string, changedFiles: string[]): ScopedTests {
  const files = listSourceFiles(root);
  const importers = new Map<string, Set<string>>();
  for (const file of files) {
    let text: string;
    try {
      text = readFileSync(join(root, file), 'utf8');
    } catch {
      continue;
    }
    for (const spec of specifiersOf(text)) {
      const target = resolveSpecifier(root, file, spec);
      if (target === undefined) continue;
      const set = importers.get(target) ?? new Set<string>();
      set.add(file);
      importers.set(target, set);
    }
  }

  const reached = new Set<string>();
  const queue: string[] = [];
  const unscoped: string[] = [];
  for (const changed of changedFiles) {
    if (!files.includes(changed) && !existsSync(join(root, changed))) {
      unscoped.push(changed);
      continue;
    }
    queue.push(changed);
  }
  while (queue.length > 0) {
    const current = queue.shift() as string;
    if (reached.has(current)) continue;
    reached.add(current);
    for (const importer of importers.get(current) ?? []) {
      if (!reached.has(importer)) queue.push(importer);
    }
  }
  const tests = [...reached].filter(isTestFile).sort();
  // A changed source file that reached no test and is not itself a test
  // leaves the scope unknown for that file.
  for (const changed of changedFiles) {
    if (!reached.has(changed)) continue;
    if (isTestFile(changed)) continue;
    const covered = tests.some((t) => t === changed);
    if (!covered) {
      const importersOfChanged = importers.get(changed);
      if (importersOfChanged === undefined || importersOfChanged.size === 0) {
        if (!unscoped.includes(changed)) unscoped.push(changed);
      }
    }
  }
  return { tests, complete: unscoped.length === 0, unscoped };
}
