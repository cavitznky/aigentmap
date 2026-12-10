/**
 * Promote: move the work branch onto the default branch, but only behind a
 * green full verify and a green check. Order matters: branch state, check
 * (records), then the project's own full test command in an isolated
 * worktree (prepared by .aigentmap/scripts/prepare.mjs when present), and
 * only then the fast-forward merge. Nothing is pushed.
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';
import { checkProject, detectDefaultBranch } from './cli.js';
import { Problem } from './errors.js';
import { recordsDir } from './store.js';
import { resolveVerifyCommand, runResolved, type VerifyResult } from './verify.js';
import { loadWorkspace, primaryRepository, repoDir, type WorkspaceRepository } from './workspace.js';

export interface PromoteRepoPlan {
  readonly repo: string;
  readonly root: string;
  readonly from: string;
  readonly to: string;
  readonly commits: number;
  readonly verifyCommand: string;
  readonly verifySource: string;
  readonly prepared: boolean;
}

export interface PromotePlan {
  readonly root: string;
  readonly repos: PromoteRepoPlan[];
  readonly checkProblems: string[];
  readonly checkWarnings: string[];
}

export interface PromoteOutcome {
  readonly plan: PromotePlan;
  readonly verifyByRepo: Record<string, VerifyResult>;
  readonly merged: string[];
  readonly pushed: string;
}

function git(root: string, ...args: string[]): string {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
}

function gitOrEmpty(root: string, ...args: string[]): string {
  try {
    return git(root, ...args);
  } catch {
    return '';
  }
}

export function workBranchFor(root: string, override?: string): string {
  const fromConfig = gitOrEmpty(root, 'config', '--get', 'aigentmap.workBranch');
  return override ?? (fromConfig !== '' ? fromConfig : 'develop');
}

export function planPromote(root: string, fromBranch?: string): PromotePlan {
  const ws = loadWorkspace(root);
  const repos = ws !== undefined
    ? ws.repositories.map((r) => ({ repo: r, dir: repoDir(root, r) }))
    : [{ repo: undefined as WorkspaceRepository | undefined, dir: root }];
  const plans: PromoteRepoPlan[] = [];
  for (const { repo, dir } of repos) {
    const name = repo?.name ?? basename(dir);
    const to = detectDefaultBranch(dir);
    const work = workBranchFor(dir, fromBranch);
    const workExists = gitOrEmpty(dir, 'rev-parse', '--verify', '--quiet', `refs/heads/${work}`) !== '';
    if (!workExists) {
      throw new Problem('branch-missing', `Work branch "${work}" does not exist in ${name}.`, 'Create it from the default branch first (git switch -c ' + work + '), or pass another branch.');
    }
    const current = gitOrEmpty(dir, 'branch', '--show-current');
    if (current === to) {
      throw new Problem('on-default-branch', `You are on the default branch "${to}" in ${name}.`, 'Promote runs from a work branch; switch to ' + work + ' first.');
    }
    const ahead = gitOrEmpty(dir, 'rev-list', '--count', `${to}..${work}`);
    const resolved = resolveVerifyCommand(dir);
    plans.push({
      repo: name,
      root: dir,
      from: work,
      to,
      commits: Number.parseInt(ahead, 10) || 0,
      verifyCommand: resolved.display,
      verifySource: resolved.source,
      prepared: existsSync(join(recordsDir(dir), 'scripts', 'prepare.mjs')),
    });
  }
  const check = checkProject(root);
  return { root, repos: plans, checkProblems: check.problems, checkWarnings: check.warnings };
}

async function runScript(scriptPath: string, cwd: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath], { cwd, env: process.env, stdio: 'inherit' });
    child.on('error', (err) => reject(err));
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Problem('prepare-failed', `Prepare script exited ${code ?? 'unknown'} in ${cwd}.`, `Fix ${relative(cwd, scriptPath)}, then promote again.`));
    });
  });
}

/**
 * Full promote: check → per-repo isolated worktree (prepared when the
 * project asks) → per-repo full verify → per-repo fast-forward merge.
 * Every repo must be green before any merge runs; nothing is pushed.
 */
export async function applyPromote(root: string, plan: PromotePlan): Promise<PromoteOutcome> {
  if (plan.checkProblems.length > 0) {
    throw new Problem(
      'check-red',
      `Check has ${plan.checkProblems.length} problem(s); promote refused.`,
      'Fix the problems listed, then promote again.',
      plan.checkProblems,
    );
  }
  const verifyByRepo: Record<string, VerifyResult> = {};
  for (const repoPlan of plan.repos) {
    if (repoPlan.commits === 0) continue;
    const headSha = git(repoPlan.root, 'rev-parse', repoPlan.from);
    const tmpRoot = mkdtempSync(join(tmpdir(), `aigentmap-promote-${repoPlan.repo}-`));
    const worktree = join(tmpRoot, 'wt');
    let verify: VerifyResult | undefined;
    try {
      git(repoPlan.root, 'worktree', 'add', '--detach', worktree, headSha);
      if (repoPlan.prepared) {
        await runScript(join(recordsDir(worktree), 'scripts', 'prepare.mjs'), worktree);
      }
      const resolved = resolveVerifyCommand(worktree);
      verify = await runResolved(resolved, { timeoutMs: 30 * 60 * 1000 });
    } finally {
      try { git(repoPlan.root, 'worktree', 'remove', '--force', worktree); } catch { /* already gone */ }
      try { rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* best effort */ }
    }
    if (verify === undefined || verify.exitCode !== 0) {
      const failing = verify?.failedNames ?? [];
      throw new Problem(
        'verify-red',
        `Full verify failed in ${repoPlan.repo} (exit ${verify?.exitCode ?? 'unknown'}); promote refused, no branch moved.`,
        'Fix the failures on ' + repoPlan.from + ' in ' + repoPlan.repo + ', then promote again.',
        failing,
      );
    }
    verifyByRepo[repoPlan.repo] = verify;
  }
  const merged: string[] = [];
  for (const repoPlan of plan.repos) {
    if (repoPlan.commits === 0) continue;
    try {
      git(repoPlan.root, 'switch', repoPlan.to);
      git(repoPlan.root, 'merge', '--ff-only', repoPlan.from);
    } catch {
      try { git(repoPlan.root, 'switch', repoPlan.from); } catch { /* best effort */ }
      throw new Problem(
        'merge-refused',
        `"${repoPlan.to}" in ${repoPlan.repo} cannot fast-forward to "${repoPlan.from}" (diverged). Already-merged repos stay merged; reconcile this one deliberately, then promote again.`,
        'Reconcile the branches by hand in ' + repoPlan.repo + ', then promote again. Nothing was forced.',
      );
    }
    git(repoPlan.root, 'switch', repoPlan.from);
    merged.push(`${repoPlan.repo}: ${repoPlan.from} -> ${repoPlan.to} (${repoPlan.commits})`);
  }
  const pushLines = plan.repos
    .filter((r) => r.commits > 0)
    .map((r) => `git -C ${r.root} push origin ${r.to}`)
    .join('\n');
  return { plan, verifyByRepo, merged, pushed: pushLines };
}
