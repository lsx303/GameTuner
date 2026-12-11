import { promises as fs } from 'node:fs';
import path from 'node:path';

export interface PathIssue {
  code: string;
  message: string;
}

export interface PathCheck {
  ok: boolean;
  /** Resolved absolute path. */
  resolved: string;
  /** Real path resolved by the OS; differs when a reparse point is involved. */
  realPath: string | null;
  issues: PathIssue[];
}

export function normalizePath(input: string): string {
  if (typeof input !== 'string' || input.trim() === '') {
    throw new Error('路径为空。');
  }
  return path.resolve(input);
}

/** Case-insensitive comparison key for Windows path equality. */
export function pathKey(input: string): string {
  const resolved = path.resolve(input);
  const normalized = resolved.replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

export function isPathInside(child: string, parent: string): boolean {
  const childKey = pathKey(child);
  const parentKey = pathKey(parent);
  if (childKey === parentKey) return true;
  return childKey.startsWith(`${parentKey}${path.sep}`);
}

/** Reject UNC paths: they can point at a network share we cannot secure. */
export function isUncPath(input: string): boolean {
  return /^\\\\[^\\]/.test(input) || /^\/\/[^/]/.test(input);
}

export function isPathInsideAny(child: string, parents: string[]): boolean {
  return parents.some((parent) => isPathInside(child, parent));
}

interface StatLike {
  isSymbolicLink(): boolean;
  isFile(): boolean;
  isDirectory(): boolean;
}

async function lstatOrNull(target: string): Promise<StatLike | null> {
  try {
    return await fs.lstat(target);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw error;
  }
}

/**
 * Inspect a candidate config file for path escapes.
 *
 * Checks: absolute path, UNC rejection, containment in an allowed root, no
 * symbolic link in the chain, and a real path that still equals the requested
 * path (a junction or reparse point would resolve elsewhere). Missing files are
 * reported, not treated as safety failures.
 */
export async function inspectPathSafety(
  filePath: string,
  allowedRoots: string[],
): Promise<PathCheck> {
  const issues: PathIssue[] = [];
  let resolved: string;
  try {
    resolved = normalizePath(filePath);
  } catch (error) {
    return {
      ok: false,
      resolved: filePath,
      realPath: null,
      issues: [{ code: 'EMPTY_PATH', message: (error as Error).message }],
    };
  }

  if (isUncPath(resolved)) {
    issues.push({ code: 'UNC_PATH', message: `拒绝 UNC 网络路径：${resolved}` });
    return { ok: false, resolved, realPath: null, issues };
  }

  if (!allowedRoots.some((root) => isPathInside(resolved, root))) {
    issues.push({
      code: 'OUTSIDE_ROOTS',
      message: `路径不在允许的配置根目录内：${resolved}`,
    });
  }

  // Walk from the file up to the deepest allowed root, checking each component.
  const matchingRoots = allowedRoots
    .filter((root) => isPathInside(resolved, root))
    .sort((a, b) => b.length - a.length);
  const stopAt = matchingRoots[0] ? pathKey(matchingRoots[0]) : null;

  let cursor = resolved;
  let realPath: string | null = null;
  for (let depth = 0; depth < 64; depth += 1) {
    const stat = await lstatOrNull(cursor);
    if (stat && stat.isSymbolicLink()) {
      issues.push({
        code: 'SYMLINK',
        message: `路径链中存在符号链接/重解析点：${cursor}`,
      });
      break;
    }
    if (stopAt && pathKey(cursor) === stopAt) break;
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }

  try {
    realPath = await fs.realpath(resolved);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') {
      issues.push({ code: 'REALPATH_FAILED', message: `无法解析真实路径：${(error as Error).message}` });
    }
  }

  if (realPath) {
    const realKey = pathKey(realPath);
    if (realKey !== pathKey(resolved)) {
      issues.push({
        code: 'REPARSE_ESCAPE',
        message: `路径经重解析点指向了其他位置（${realPath}），为避免越界写入已拒绝。`,
      });
    }
    if (!allowedRoots.some((root) => isPathInside(realPath as string, root))) {
      issues.push({
        code: 'REALPATH_OUTSIDE',
        message: `真实路径不在允许的配置根目录内：${realPath}`,
      });
    }
  }

  return { ok: issues.length === 0, resolved, realPath, issues };
}
