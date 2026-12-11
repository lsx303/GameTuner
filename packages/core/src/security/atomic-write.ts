import { promises as fs } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';

const RETRY_DELAYS_MS = [20, 60, 150, 350, 700];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTransientRenameError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES' || code === 'EAGAIN';
}

export async function ensureDir(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
}

export async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

/**
 * Write a file atomically.
 *
 * The payload is written and fsynced in the same directory, then renamed over
 * the destination. On Windows the rename replaces the existing file and is
 * retried while antivirus or the indexer briefly holds the target open.
 */
export async function writeFileAtomic(
  target: string,
  data: Buffer,
  options: { mode?: number } = {},
): Promise<void> {
  const dir = path.dirname(target);
  const temp = path.join(dir, `.gt-tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  let handle: FileHandle | null = null;
  try {
    handle = await fs.open(temp, 'wx', options.mode ?? 0o664);
    await handle.writeFile(data);
    await handle.sync();
    await handle.close();
    handle = null;

    for (let attempt = 0; ; attempt += 1) {
      try {
        await fs.rename(temp, target);
        break;
      } catch (error) {
        if (attempt >= RETRY_DELAYS_MS.length || !isTransientRenameError(error)) throw error;
        await sleep(RETRY_DELAYS_MS[attempt] as number);
      }
    }
  } catch (error) {
    if (handle) {
      try {
        await handle.close();
      } catch {
        /* ignore */
      }
    }
    try {
      await fs.unlink(temp);
    } catch {
      /* temp may not exist */
    }
    throw error;
  }
}

/** Remove stale temp files this tool may have left behind in a directory. */
export async function cleanupTempFiles(dir: string, olderThanMs = 60_000): Promise<string[]> {
  const removed: string[] = [];
  let entries: string[] = [];
  try {
    entries = await fs.readdir(dir);
  } catch {
    return removed;
  }
  const now = Date.now();
  for (const entry of entries) {
    if (!entry.startsWith('.gt-tmp-')) continue;
    const full = path.join(dir, entry);
    try {
      const stat = await fs.stat(full);
      if (now - stat.mtimeMs > olderThanMs) {
        await fs.unlink(full);
        removed.push(full);
      }
    } catch {
      /* ignore */
    }
  }
  return removed;
}
