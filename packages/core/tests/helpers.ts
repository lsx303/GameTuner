import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const created: string[] = [];

export async function makeTempDir(prefix = 'game-tuner-test-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  created.push(dir);
  return dir;
}

export async function writeText(file: string, content: string): Promise<string> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content, 'utf8');
  return file;
}

export async function readText(file: string): Promise<string> {
  return fs.readFile(file, 'utf8');
}

export async function removeAll(): Promise<void> {
  while (created.length > 0) {
    const dir = created.pop() as string;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export function planId(): string {
  return `plan-${randomUUID()}`;
}

export async function fileExists(file: string): Promise<boolean> {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}
