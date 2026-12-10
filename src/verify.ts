/**
 * Verification: run the project's own test command, answer with counts and
 * failing names while the full output stays out of the session.
 *
 * The command is resolved from the project itself, most explicit first:
 * `.aigentmap/scripts/verify.mjs` (the project's own recipe — handles Docker,
 * Sail, env, ports), then the stack's conventional entry (package.json
 * scripts, composer scripts, Makefile/justfile targets, go test, cargo
 * test, pytest). Nothing found is a refusal, never a guess: a wrong green
 * is worse than no green.
 *
 * Import-graph scoping of paths is a later phase; paths passed by the caller
 * are forwarded where the project's command accepts them.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { Problem } from './errors.js';
import { scopedTests } from './scope.js';
import { readText, recordsDir } from './store.js';

export interface VerifyResult {
  command: string;
  exitCode: number;
  durationMs: number;
  tail: string;
  failedNames: string[];
}

export interface ResolvedCommand {
  readonly command: string;
  readonly args: string[];
  readonly cwd: string;
  readonly display: string;
  readonly source: string;
}

function packageManager(root: string): string {
  if (existsSync(join(root, 'pnpm-lock.yaml'))) return 'pnpm';
  if (existsSync(join(root, 'yarn.lock'))) return 'yarn';
  if (existsSync(join(root, 'bun.lockb')) || existsSync(join(root, 'bun.lock'))) return 'bun';
  return 'npm';
}

function jsonScript(root: string, file: string, names: string[]): string | undefined {
  const text = readText(join(root, file));
  if (text === undefined) return undefined;
  try {
    const data = JSON.parse(text) as { scripts?: Record<string, unknown> };
    for (const name of names) {
      if (typeof data.scripts?.[name] === 'string') return name;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function hasTarget(root: string, file: string, target: string): boolean {
  const text = readText(join(root, file));
  return text !== undefined && new RegExp(`^${target}\\s*:`, 'm').test(text);
}

/** Resolves the project's verify command. Throws a named Problem when none is found. */
export function resolveVerifyCommand(root: string, paths?: string[]): ResolvedCommand {
  const suffix = paths !== undefined && paths.length > 0 ? paths : [];
  const done = (command: string, args: string[], source: string): ResolvedCommand => ({
    command,
    args,
    cwd: root,
    display: [command === process.execPath ? 'node' : command, ...args].join(' '),
    source,
  });

  // 1. The project's own recipe — knows its Docker/Sail/env story. A stub
  // still containing the init placeholder is not a recipe: fall through to
  // the stack's conventional command instead of running the placeholder.
  const script = join(recordsDir(root), 'scripts', 'verify.mjs');
  const scriptText = readText(script);
  if (existsSync(script) && scriptText !== undefined && !scriptText.includes('<your test command>')) {
    return done(process.execPath, [script, ...suffix], relative(root, script));
  }

  // 2. Node: package.json scripts.verify, else scripts.test.
  const nodeScript = jsonScript(root, 'package.json', ['verify', 'test']);
  if (nodeScript !== undefined) {
    const pm = packageManager(root);
    const args =
      pm === 'npm'
        ? nodeScript === 'verify'
          ? ['run', 'verify']
          : ['test']
        : ['run', nodeScript];
    if (suffix.length > 0) args.push('--', ...suffix);
    return done(pm, args, `package.json scripts.${nodeScript}`);
  }

  // 3. PHP: composer scripts; Laravel Sail when vendored.
  const composerScript = jsonScript(root, 'composer.json', ['verify', 'test']);
  if (composerScript !== undefined) {
    if (existsSync(join(root, 'vendor', 'bin', 'sail'))) {
      return done(join(root, 'vendor', 'bin', 'sail'), ['test'], 'composer.json scripts + Laravel Sail (vendor/bin/sail)');
    }
    return done('composer', [composerScript === 'verify' ? 'run' : 'test', ...(composerScript === 'verify' ? ['verify'] : [])], `composer.json scripts.${composerScript}`);
  }

  // 4. Make / just targets.
  if (hasTarget(root, 'Makefile', 'verify') || hasTarget(root, 'makefile', 'verify')) {
    return done('make', ['verify'], 'Makefile verify target');
  }
  if (hasTarget(root, 'Makefile', 'test') || hasTarget(root, 'makefile', 'test')) {
    return done('make', ['test'], 'Makefile test target');
  }
  if (hasTarget(root, 'justfile', 'verify') || hasTarget(root, 'Justfile', 'verify')) {
    return done('just', ['verify'], 'justfile verify recipe');
  }

  // 5. Go / Rust / Python conventions.
  if (existsSync(join(root, 'go.mod'))) {
    return done('go', ['test', './...'], 'go.mod (go test ./...)');
  }
  if (existsSync(join(root, 'Cargo.toml'))) {
    return done('cargo', ['test'], 'Cargo.toml (cargo test)');
  }
  if (existsSync(join(root, 'pyproject.toml')) || existsSync(join(root, 'pytest.ini')) || existsSync(join(root, 'setup.cfg'))) {
    return done('python3', ['-m', 'pytest'], 'pyproject.toml/pytest.ini (pytest)');
  }

  throw new Problem(
    'no-verify-command',
    'This project has no discoverable verify command (no .aigentmap/scripts/verify.mjs, package.json/composer script, Makefile target, go.mod, Cargo.toml, or Python config).',
    'Run `aigentmap init` to scaffold scripts/verify.mjs for this stack, or add the conventional entry point above.',
  );
}

export async function runResolved(
  resolved: ResolvedCommand,
  options: { timeoutMs?: number } = {},
): Promise<VerifyResult> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const child = spawn(resolved.command, resolved.args, { cwd: resolved.cwd, env: process.env });
    let out = '';
    child.stdout.on('data', (chunk: Buffer) => { out += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk: Buffer) => { out += chunk.toString('utf8'); });
    const timer = setTimeout(() => child.kill('SIGKILL'), options.timeoutMs ?? 10 * 60 * 1000);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new Problem('verify-spawn', `Could not start the verify command: ${err.message}`, 'Check that the test runner named by the project is installed.'));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const failedNames = out.split('\n').map((l) => l.trim()).filter((l) => /^(FAIL|✗|×)\b/.test(l)).slice(0, 20);
      resolve({
        command: resolved.display,
        exitCode: code ?? 1,
        durationMs: Date.now() - started,
        tail: out.slice(-3000),
        failedNames,
      });
    });
  });
}

export async function runVerify(root: string, options: { paths?: string[]; full?: boolean }): Promise<VerifyResult> {
  let paths = options.paths;
  if (options.full !== true) {
    try {
      let candidates = paths;
      if (candidates === undefined) {
        const { execFileSync } = await import('node:child_process');
        const diffOut = execFileSync('git', ['-C', root, 'diff', '--name-only', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
        const untrackedOut = execFileSync('git', ['-C', root, 'ls-files', '--others', '--exclude-standard'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
        const changed = [...new Set([...diffOut.split('\n'), ...untrackedOut.split('\n')])]
          .map((s) => s.trim()).filter(Boolean)
          .filter((f) => SOURCE_EXTENSIONS_FOR_SCOPE.has(f.slice(f.lastIndexOf('.'))));
        if (changed.length > 0) candidates = changed;
      }
      // Provided or changed source paths become the related test files via
      // the import graph; that is what makes a scoped run actually scoped.
      // Incomplete scope keeps the caller's paths (or falls back to full).
      if (candidates !== undefined && candidates.length > 0) {
        const scope = scopedTests(root, candidates);
        if (scope.complete && scope.tests.length > 0) paths = scope.tests;
      }
    } catch {
      // Not a git repo or git missing: run the command as given.
    }
  }
  const resolved = resolveVerifyCommand(root, paths);
  return runResolved(resolved);
}

const SOURCE_EXTENSIONS_FOR_SCOPE = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);
