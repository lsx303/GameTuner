import { promises as fs } from 'node:fs';
import path from 'node:path';

export type VdfValue = string | VdfNode;
export interface VdfNode {
  [key: string]: VdfValue;
}

interface Token {
  kind: 'string' | 'open' | 'close';
  value: string;
}

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const length = input.length;

  while (i < length) {
    const ch = input[i] as string;

    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i += 1;
      continue;
    }

    if (ch === '/' && input[i + 1] === '/') {
      while (i < length && input[i] !== '\n') i += 1;
      continue;
    }

    if (ch === '{') {
      tokens.push({ kind: 'open', value: '{' });
      i += 1;
      continue;
    }

    if (ch === '}') {
      tokens.push({ kind: 'close', value: '}' });
      i += 1;
      continue;
    }

    if (ch === '"') {
      i += 1;
      let value = '';
      while (i < length) {
        const current = input[i] as string;
        if (current === '\\' && i + 1 < length) {
          const next = input[i + 1] as string;
          if (next === 'n') value += '\n';
          else if (next === 't') value += '\t';
          else value += next;
          i += 2;
          continue;
        }
        if (current === '"') {
          i += 1;
          break;
        }
        value += current;
        i += 1;
      }
      tokens.push({ kind: 'string', value });
      continue;
    }

    let value = '';
    while (i < length) {
      const current = input[i] as string;
      if (current === ' ' || current === '\t' || current === '\r' || current === '\n' || current === '{' || current === '}') {
        break;
      }
      value += current;
      i += 1;
    }
    if (value !== '') tokens.push({ kind: 'string', value });
  }

  return tokens;
}

/**
 * Parse a Valve KeyValues document (libraryfolders.vdf, appmanifest_*.acf).
 *
 * Only the subset needed for library and app discovery is supported, and
 * malformed input throws instead of guessing.
 */
export function parseVdf(input: string): VdfNode {
  const tokens = tokenize(input);
  let cursor = 0;

  function parseObject(): VdfNode {
    const node: VdfNode = {};
    while (cursor < tokens.length) {
      const token = tokens[cursor] as Token;
      if (token.kind === 'close') {
        cursor += 1;
        return node;
      }
      if (token.kind !== 'string') {
        throw new Error(`VDF 结构异常：位置 ${cursor} 出现意外的 "${token.value}"。`);
      }
      const key = token.value;
      cursor += 1;

      const next = tokens[cursor];
      if (!next) {
        node[key] = '';
        break;
      }
      if (next.kind === 'open') {
        cursor += 1;
        node[key] = parseObject();
        continue;
      }
      if (next.kind === 'close') {
        node[key] = '';
        continue;
      }
      node[key] = next.value;
      cursor += 1;
    }
    throw new Error('VDF 结构异常：对象没有闭合的 "}"。');
  }

  const root: VdfNode = {};
  while (cursor < tokens.length) {
    const token = tokens[cursor] as Token;
    if (token.kind !== 'string') {
      throw new Error(`VDF 顶层结构异常：出现 "${token.value}"。`);
    }
    const key = token.value;
    cursor += 1;
    const next = tokens[cursor];
    if (!next) {
      root[key] = '';
      break;
    }
    if (next.kind === 'open') {
      cursor += 1;
      root[key] = parseObject();
      continue;
    }
    if (next.kind === 'string') {
      root[key] = next.value;
      cursor += 1;
      continue;
    }
    throw new Error('VDF 顶层结构异常。');
  }

  return root;
}

export function asNode(value: VdfValue | undefined): VdfNode | null {
  return value !== null && typeof value === 'object' ? value : null;
}

export function asString(value: VdfValue | undefined): string | null {
  return typeof value === 'string' ? value : null;
}

export async function readVdfFile(filePath: string): Promise<VdfNode> {
  const text = await fs.readFile(filePath, 'utf8');
  return parseVdf(text);
}

export function steamAppsDir(steamRoot: string): string {
  return path.join(steamRoot, 'steamapps');
}

export function acfFile(steamRoot: string, appId: string): string {
  return path.join(steamAppsDir(steamRoot), `appmanifest_${appId}.acf`);
}
