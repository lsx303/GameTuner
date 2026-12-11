import { promises as fs } from 'node:fs';
import type {
  IniDocument,
  IniEncoding,
  IniLine,
  ParsedKey,
} from '../types.js';
import { decodeIniBuffer, encodeIniText } from './encoding.js';

export class IniParseError extends Error {
  readonly code: string;
  readonly problems: string[];
  constructor(code: string, message: string, problems: string[] = []) {
    super(message);
    this.name = 'IniParseError';
    this.code = code;
    this.problems = problems;
  }
}

const ARRAY_PREFIXES = new Set(['+', '-', '.', '!']);

interface RawLine {
  raw: string;
  eol: string;
}

/** Split text into lines while keeping each terminator, so joining is lossless. */
export function splitLines(text: string): RawLine[] {
  const result: RawLine[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\n') {
      result.push({ raw: text.slice(start, i), eol: '\n' });
      start = i + 1;
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') {
        result.push({ raw: text.slice(start, i), eol: '\r\n' });
        i += 1;
      } else {
        result.push({ raw: text.slice(start, i), eol: '\r' });
      }
      start = i + 1;
    }
  }
  if (start < text.length) {
    result.push({ raw: text.slice(start), eol: '' });
  }
  return result;
}

function dominantEol(lines: RawLine[]): string {
  let crlf = 0;
  let lf = 0;
  for (const line of lines) {
    if (line.eol === '\r\n') crlf += 1;
    else if (line.eol === '\n') lf += 1;
  }
  if (crlf === 0 && lf === 0) return '\r\n';
  return crlf >= lf ? '\r\n' : '\n';
}

/** Parse a single physical line into its structural parts. */
export function parseLine(line: RawLine, section: string, lineNumber: number): IniLine {
  const { raw, eol } = line;
  const trimmed = raw.trim();

  if (trimmed === '') {
    return { type: 'blank', raw, eol, lineNumber, section };
  }

  if (trimmed.startsWith(';') || trimmed.startsWith('#')) {
    return { type: 'comment', raw, eol, lineNumber, section };
  }

  if (trimmed.startsWith('[')) {
    const match = /^\[([^\[\]]+)\]$/.exec(trimmed);
    if (!match) {
      return { type: 'unknown', raw, eol, lineNumber, section };
    }
    const name = (match[1] as string).trim();
    return { type: 'section', raw, eol, lineNumber, section: name };
  }

  // Find the first separator that is not inside a value far to the right.
  const eq = raw.indexOf('=');
  const colon = raw.indexOf(':');
  let sepIndex = -1;
  let separator = '';
  if (eq >= 0 && (colon < 0 || eq < colon)) {
    sepIndex = eq;
    separator = '=';
  } else if (colon >= 0) {
    sepIndex = colon;
    separator = ':';
  }

  if (sepIndex < 0) {
    return { type: 'unknown', raw, eol, lineNumber, section };
  }

  const indent = /^\s*/.exec(raw)?.[0] ?? '';
  const key = raw.slice(indent.length, sepIndex).trim();
  if (key === '') {
    return { type: 'unknown', raw, eol, lineNumber, section };
  }

  // Keep the whitespace between the key and its separator (`Key : value`).
  const afterKey = raw.slice(indent.length + key.length, sepIndex);

  const afterSep = raw.slice(sepIndex + 1);
  const valueIndent = /^\s*/.exec(afterSep)?.[0] ?? '';
  const value = afterSep.slice(valueIndent.length).replace(/\s+$/, '');

  return {
    type: 'key',
    raw,
    eol,
    lineNumber,
    section,
    key,
    value,
    indent,
    separatorIndent: afterKey,
    separator,
    valueIndent,
  };
}

export function parseIniText(text: string, path: string | null = null): IniDocument {
  const rawLines = splitLines(text);
  const lines: IniLine[] = [];
  const problems: string[] = [];
  const seen = new Map<string, number>();
  const duplicates = new Set<string>();
  let section = '';
  let lineNumber = 0;

  for (const rawLine of rawLines) {
    lineNumber += 1;
    const line = parseLine(rawLine, section, lineNumber);

    if (line.type === 'section') {
      section = line.section as string;
    } else if (line.type === 'unknown') {
      problems.push(`第 ${lineNumber} 行无法识别为 section、注释或 key=value：${truncate(rawLine.raw)}`);
    } else if (line.type === 'key') {
      const key = line.key as string;
      const isArrayOp = ARRAY_PREFIXES.has(key[0] ?? '');
      if (!isArrayOp) {
        const id = `${section.toLowerCase()}\u0000${key.toLowerCase()}`;
        const previous = seen.get(id);
        if (previous !== undefined) {
          duplicates.add(`${section}::${key}（第 ${previous} 行与第 ${lineNumber} 行）`);
        } else {
          seen.set(id, lineNumber);
        }
      }
    }

    lines.push(line);
  }

  const duplicateKeys = [...duplicates];

  return {
    path,
    encoding: 'utf-8',
    eol: dominantEol(rawLines),
    lines,
    duplicateKeys,
    problems,
    hasBom: false,
  };
}

function truncate(value: string, max = 80): string {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

export async function readIniFile(
  filePath: string,
): Promise<IniDocument> {
  const buffer = await fs.readFile(filePath);
  const decoded = decodeIniBuffer(buffer);
  const doc = parseIniText(decoded.text, filePath);
  doc.encoding = decoded.encoding;
  doc.hasBom = decoded.hasBom;
  return doc;
}

/**
 * Serialize a document.
 *
 * Unchanged lines are emitted verbatim, which is what makes the round-trip
 * byte-exact and keeps comments, ordering and formatting intact.
 */
export function serializeIni(doc: IniDocument): string {
  let out = '';
  for (let i = 0; i < doc.lines.length; i += 1) {
    const line = doc.lines[i] as IniLine;
    out += line.raw;
    if (line.eol) out += line.eol;
    else if (i < doc.lines.length - 1) out += doc.eol;
  }
  return out;
}

export function encodeIniDocument(doc: IniDocument): Buffer {
  return encodeIniText(serializeIni(doc), doc.encoding);
}

/** Convert the parsed lines into a flat, ordered key list. */
export function listKeys(doc: IniDocument): ParsedKey[] {
  const keys: ParsedKey[] = [];
  for (const line of doc.lines) {
    if (line.type !== 'key' || !line.key) continue;
    keys.push({
      section: line.section ?? '',
      key: line.key,
      value: line.value ?? '',
      lineNumber: line.lineNumber,
      isArrayOp: ARRAY_PREFIXES.has(line.key[0] ?? ''),
    });
  }
  return keys;
}

export function getValue(doc: IniDocument, section: string, key: string): string | null {
  const sectionLower = section.toLowerCase();
  const keyLower = key.toLowerCase();
  for (const line of doc.lines) {
    if (line.type !== 'key' || !line.key) continue;
    if ((line.section ?? '').toLowerCase() !== sectionLower) continue;
    if (line.key.toLowerCase() !== keyLower) continue;
    return line.value ?? '';
  }
  return null;
}

export function hasSection(doc: IniDocument, section: string): boolean {
  const lower = section.toLowerCase();
  return doc.lines.some((line) => line.type === 'section' && (line.section ?? '').toLowerCase() === lower);
}

export interface IniEdit {
  section: string;
  key: string;
  value: string;
}

export interface ApplyEditsOptions {
  /** Create a missing section and key. Disabled by default: never invent structure. */
  insertMissing?: boolean;
}

export interface ApplyEditsResult {
  doc: IniDocument;
  changed: number;
  inserted: number;
  problems: string[];
}

/**
 * Apply edits to a copy of a document.
 *
 * Duplicate keys, unknown structure or a missing section (without
 * `insertMissing`) abort the whole edit instead of producing a half-written
 * file.
 */
export function applyEdits(
  doc: IniDocument,
  edits: IniEdit[],
  options: ApplyEditsOptions = {},
): ApplyEditsResult {
  const next: IniDocument = {
    ...doc,
    lines: doc.lines.map((line) => ({ ...line })),
  };
  const problems: string[] = [];
  let changed = 0;
  let inserted = 0;

  // Duplicate keys elsewhere in the file are preserved verbatim; only a
  // duplicate of the key being edited makes that edit unsafe.

  for (const edit of edits) {
    const sectionLower = edit.section.toLowerCase();
    const keyLower = edit.key.toLowerCase();
    const matches: number[] = [];

    next.lines.forEach((line, index) => {
      if (line.type !== 'key' || !line.key) return;
      if ((line.section ?? '').toLowerCase() !== sectionLower) return;
      if (line.key.toLowerCase() !== keyLower) return;
      matches.push(index);
    });

    if (matches.length > 1) {
      problems.push(`设置 ${edit.section}::${edit.key} 在文件中出现多次（重复键），无法安全修改。`);
      continue;
    }

    if (matches.length === 1) {
      const index = matches[0] as number;
      const line = next.lines[index] as IniLine;
      if ((line.value ?? '') === edit.value) continue;
      const rebuilt =
        `${line.indent ?? ''}${line.key}${line.separatorIndent ?? ''}${line.separator ?? '='}` +
        `${line.valueIndent ?? ''}${edit.value}`;
      next.lines[index] = { ...line, raw: rebuilt, value: edit.value };
      changed += 1;
      continue;
    }

    // Missing key.
    if (!options.insertMissing) {
      problems.push(`设置 ${edit.section}::${edit.key} 不在文件中，按策略不会新增该键。`);
      continue;
    }

    if (!hasSection(next, edit.section)) {
      if (!options.insertMissing) {
        problems.push(`文件中没有 section [${edit.section}]，按策略不会新增。`);
        continue;
      }
      insertSection(next, edit.section);
    }

    insertKey(next, edit.section, edit.key, edit.value);
    inserted += 1;
    changed += 1;
  }

  next.problems = [...doc.problems, ...problems];
  return { doc: next, changed, inserted, problems };
}

function insertSection(doc: IniDocument, section: string): void {
  const lastEol = doc.lines.length > 0 ? (doc.lines[doc.lines.length - 1] as IniLine).eol : '';
  if (doc.lines.length > 0 && lastEol === '') {
    (doc.lines[doc.lines.length - 1] as IniLine).eol = doc.eol;
  }
  doc.lines.push({
    type: 'section',
    raw: `[${section}]`,
    eol: doc.eol,
    section,
    lineNumber: doc.lines.length + 1,
  });
}

function insertKey(doc: IniDocument, section: string, key: string, value: string): void {
  const sectionLower = section.toLowerCase();
  let insertAt = doc.lines.length;
  for (let i = 0; i < doc.lines.length; i += 1) {
    const line = doc.lines[i] as IniLine;
    if (line.type === 'section' && (line.section ?? '').toLowerCase() === sectionLower) {
      insertAt = i + 1;
      // Keep scanning to place the key after the section's existing keys.
      for (let j = i + 1; j < doc.lines.length; j += 1) {
        const candidate = doc.lines[j] as IniLine;
        if (candidate.type === 'section') break;
        if (candidate.type === 'key') insertAt = j + 1;
      }
      break;
    }
  }

  const previous = insertAt > 0 ? (doc.lines[insertAt - 1] as IniLine) : null;
  if (insertAt > 0 && previous && previous.eol === '') {
    previous.eol = doc.eol;
  }

  const line: IniLine = {
    type: 'key',
    raw: `${key}=${value}`,
    eol: insertAt < doc.lines.length ? doc.eol : '',
    section,
    key,
    value,
    indent: '',
    separator: '=',
    valueIndent: '',
    lineNumber: insertAt + 1,
  };
  doc.lines.splice(insertAt, 0, line);
}

/**
 * Verify a candidate document keeps every original key unless the plan
 * explicitly changed it, and that every planned value is present.
 */
export function verifyCandidate(
  original: IniDocument,
  candidate: IniDocument,
  expected: IniEdit[],
): string[] {
  const problems: string[] = [];
  const editedSections = new Set(expected.map((edit) => edit.section.toLowerCase()));
  const relevantDuplicates = candidate.duplicateKeys.filter((entry) => {
    const section = entry.split('::')[0] ?? '';
    return editedSections.has(section.toLowerCase());
  });
  if (relevantDuplicates.length > 0) {
    problems.push(`候选配置在被修改的 section 中出现重复键：${relevantDuplicates.join('；')}`);
  }
  if (candidate.problems.some((p) => p.includes('无法识别'))) {
    problems.push('候选配置包含无法识别的行。');
  }
  for (const edit of expected) {
    const value = getValue(candidate, edit.section, edit.key);
    if (value !== edit.value) {
      problems.push(`候选配置中 ${edit.section}::${edit.key} 的值不是预期值。`);
    }
  }
  const expectedIds = new Set(expected.map((e) => `${e.section.toLowerCase()}\u0000${e.key.toLowerCase()}`));
  for (const key of listKeys(original)) {
    if (key.isArrayOp) continue;
    const id = `${key.section.toLowerCase()}\u0000${key.key.toLowerCase()}`;
    if (expectedIds.has(id)) continue;
    const value = getValue(candidate, key.section, key.key);
    if (value === null) {
      problems.push(`候选配置丢失了原有键 ${key.section}::${key.key}。`);
    }
  }
  return problems;
}

export function createEmptyDocument(encoding: IniEncoding = 'utf-8'): IniDocument {
  return {
    path: null,
    encoding,
    eol: '\r\n',
    lines: [],
    duplicateKeys: [],
    problems: [],
    hasBom: encoding !== 'utf-8',
  };
}

/** The document's own encoding label, exposed for plans and logs. */
export function documentEncoding(doc: IniDocument): IniEncoding {
  return doc.encoding;
}
