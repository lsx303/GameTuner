import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { inspectPathSafety, isPathInside, pathKey } from '../src/security/path-guard.js';
import { makeTempDir, removeAll, writeText } from './helpers.js';

afterAll(removeAll);

describe('isPathInside', () => {
  it('accepts the directory itself and children', () => {
    expect(isPathInside('C:\\Games\\A\\x.ini', 'C:\\Games\\A')).toBe(true);
    expect(isPathInside('C:\\Games\\A', 'C:\\Games\\A')).toBe(true);
  });

  it('rejects siblings that share a prefix', () => {
    expect(isPathInside('C:\\Games\\AB\\x.ini', 'C:\\Games\\A')).toBe(false);
    expect(isPathInside('C:\\Games', 'C:\\Games\\A')).toBe(false);
  });

  it('normalises separators and trailing slashes', () => {
    expect(pathKey('C:\\Games\\A\\')).toBe(pathKey('C:/Games/A'));
  });
});

describe('inspectPathSafety', () => {
  it('accepts a regular file inside the allowed root', async () => {
    const root = await makeTempDir();
    const file = await writeText(path.join(root, 'GameUserSettings.ini'), 'A=1\r\n');
    const check = await inspectPathSafety(file, [root]);
    expect(check.ok).toBe(true);
    expect(check.issues).toEqual([]);
  });

  it('rejects a file outside the allowed roots', async () => {
    const root = await makeTempDir();
    const other = await makeTempDir();
    const file = await writeText(path.join(other, 'x.ini'), 'A=1');
    const check = await inspectPathSafety(file, [root]);
    expect(check.ok).toBe(false);
    expect(check.issues.map((issue) => issue.code)).toContain('OUTSIDE_ROOTS');
  });

  it('rejects UNC paths', async () => {
    const check = await inspectPathSafety('\\\\server\\share\\x.ini', ['C:\\Games']);
    expect(check.ok).toBe(false);
    expect(check.issues.map((issue) => issue.code)).toContain('UNC_PATH');
  });

  it('rejects a symlinked directory that escapes the root', async () => {
    const root = await makeTempDir();
    const outside = await makeTempDir();
    await writeText(path.join(outside, 'x.ini'), 'A=1');
    const link = path.join(root, 'link');
    try {
      await fs.symlink(outside, link, 'junction');
    } catch {
      // Creating links may require privileges on some machines; skip in that case.
      return;
    }
    const check = await inspectPathSafety(path.join(link, 'x.ini'), [root]);
    expect(check.ok).toBe(false);
    expect(check.issues.length).toBeGreaterThan(0);
  });

  it('reports a missing file without flagging an escape', async () => {
    const root = await makeTempDir();
    const check = await inspectPathSafety(path.join(root, 'missing.ini'), [root]);
    expect(check.ok).toBe(true);
    expect(check.realPath).toBeNull();
  });
});
