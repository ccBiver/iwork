import { spawnSync } from 'node:child_process';
import type { SessionDiff } from '@iwork/shared';

const DIFF_LIMIT = 100_000;

function git(workdir: string, args: string[]): { ok: boolean; stdout: string } {
  const result = spawnSync('git', ['-C', workdir, ...args], {
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
    timeout: 10_000,
  });
  return { ok: result.status === 0, stdout: result.stdout ?? '' };
}

export function isGitRepo(dir: string): boolean {
  const probe = git(dir, ['rev-parse', '--is-inside-work-tree']);
  return probe.ok && probe.stdout.trim() === 'true';
}

export function createWorktree(repoDir: string, destDir: string, branch: string): boolean {
  const result = spawnSync('git', ['-C', repoDir, 'worktree', 'add', destDir, '-b', branch], {
    encoding: 'utf8',
    timeout: 15_000,
  });
  return result.status === 0;
}

export function captureDiff(workdir: string): SessionDiff {
  if (!workdir) {
    return { workdir, isGitRepo: false, diff: '', untracked: [] };
  }
  const probe = git(workdir, ['rev-parse', '--is-inside-work-tree']);
  if (!probe.ok || probe.stdout.trim() !== 'true') {
    return { workdir, isGitRepo: false, diff: '', untracked: [] };
  }
  const diff = git(workdir, ['diff', 'HEAD']);
  const status = git(workdir, ['status', '--porcelain']);
  const untracked = status.stdout
    .split('\n')
    .filter((line) => line.startsWith('??'))
    .map((line) => line.slice(3).trim());
  const text = diff.stdout.length > DIFF_LIMIT ? `${diff.stdout.slice(0, DIFF_LIMIT)}\n… (diff 已截断)` : diff.stdout;
  return { workdir, isGitRepo: true, diff: text, untracked };
}
