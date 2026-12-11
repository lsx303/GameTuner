import { describe, expect, it } from 'vitest';
import {
  applyEdits,
  getValue,
  listKeys,
  parseIniText,
  serializeIni,
  splitLines,
  verifyCandidate,
} from '../src/ini/parser.js';

const SAMPLE = [
  '[/Script/Engine.GameUserSettings]',
  'bUseVSync=False',
  'FrameRateLimit=120.000000',
  'sg.TextureQuality=2',
  '',
  '; a comment',
  'sg.ShadowQuality=1',
  '[/Script/Engine.Engine]',
  'SomeKey=SomeValue',
].join('\r\n');

describe('splitLines', () => {
  it('keeps CRLF, LF and a missing final newline', () => {
    const lines = splitLines('a\r\nb\nc');
    expect(lines).toEqual([
      { raw: 'a', eol: '\r\n' },
      { raw: 'b', eol: '\n' },
      { raw: 'c', eol: '' },
    ]);
  });
});

describe('parseIniText', () => {
  it('parses sections, keys, comments and blank lines', () => {
    const doc = parseIniText(SAMPLE);
    expect(doc.problems).toEqual([]);
    expect(doc.duplicateKeys).toEqual([]);
    expect(doc.eol).toBe('\r\n');

    const keys = listKeys(doc);
    expect(keys.map((key) => key.key)).toContain('sg.TextureQuality');
    expect(keys.find((key) => key.key === 'FrameRateLimit')?.section).toBe(
      '/Script/Engine.GameUserSettings',
    );
    expect(getValue(doc, '/script/engine.gameusersettings', 'sg.texturequality')).toBe('2');
  });

  it('round-trips byte-exactly when nothing is edited', () => {
    const doc = parseIniText(SAMPLE);
    expect(serializeIni(doc)).toBe(SAMPLE);

    const lf = 'a=1\nb=2\n';
    expect(serializeIni(parseIniText(lf))).toBe(lf);

    const noTrailing = 'a=1';
    expect(serializeIni(parseIniText(noTrailing))).toBe(noTrailing);
  });

  it('detects duplicate keys but allows duplicates across sections', () => {
    const doc = parseIniText('[A]\nKey=1\nKey=2\n[B]\nKey=3\n');
    expect(doc.duplicateKeys).toHaveLength(1);
    expect(doc.duplicateKeys[0]).toContain('Key');
  });

  it('does not treat Unreal array operations as duplicates', () => {
    const doc = parseIniText('[A]\n+Key=1\n+Key=2\n');
    expect(doc.duplicateKeys).toEqual([]);
    expect(listKeys(doc).every((key) => key.isArrayOp)).toBe(true);
  });

  it('records unknown structure instead of guessing', () => {
    const doc = parseIniText('[Broken\nthis line has no separator\n');
    expect(doc.problems.length).toBe(2);
    expect(doc.lines[0]?.type).toBe('unknown');
  });

  it('supports colon separators when there is no equals sign', () => {
    const doc = parseIniText('[A]\nKey:Value\n');
    expect(getValue(doc, 'A', 'Key')).toBe('Value');
  });
});

describe('applyEdits', () => {
  it('only changes the targeted line and preserves the rest verbatim', () => {
    const doc = parseIniText(SAMPLE);
    const result = applyEdits(doc, [
      { section: '/Script/Engine.GameUserSettings', key: 'sg.TextureQuality', value: '3' },
    ]);
    expect(result.problems).toEqual([]);
    expect(result.changed).toBe(1);

    const text = serializeIni(result.doc);
    expect(text).toContain('sg.TextureQuality=3');
    expect(text).toContain('; a comment');
    expect(text).toContain('bUseVSync=False');
    expect(text.endsWith('SomeKey=SomeValue')).toBe(true);
  });

  it('keeps indentation and the original separator', () => {
    const doc = parseIniText('[A]\n  Key : 1\n');
    const result = applyEdits(doc, [{ section: 'A', key: 'Key', value: '2' }]);
    expect(serializeIni(result.doc)).toBe('[A]\n  Key : 2\n');
  });

  it('refuses to add a missing key by default', () => {
    const doc = parseIniText('[A]\nKey=1\n');
    const result = applyEdits(doc, [{ section: 'A', key: 'Missing', value: '2' }]);
    expect(result.problems).toHaveLength(1);
    expect(serializeIni(result.doc)).toBe('[A]\nKey=1\n');
  });

  it('can insert a missing key when explicitly allowed', () => {
    const doc = parseIniText('[A]\nKey=1\n');
    const result = applyEdits(doc, [{ section: 'A', key: 'NewKey', value: '2' }], {
      insertMissing: true,
    });
    expect(result.problems).toEqual([]);
    expect(result.inserted).toBe(1);
    expect(serializeIni(doc).includes('NewKey')).toBe(false);
    const text = serializeIni(result.doc);
    expect(text).toContain('NewKey=2');
    expect(text.indexOf('Key=1')).toBeLessThan(text.indexOf('NewKey=2'));
  });

  it('aborts entirely when the file has duplicate keys', () => {
    const doc = parseIniText('[A]\nKey=1\nKey=2\n');
    const result = applyEdits(doc, [{ section: 'A', key: 'Key', value: '3' }]);
    expect(result.changed).toBe(0);
    expect(result.problems[0]).toContain('重复键');
  });

  it('reports when a setting appears more than once despite no duplicate flag', () => {
    const doc = parseIniText('[A]\nKey=1\n[B]\nKey=2\n');
    const result = applyEdits(doc, [{ section: 'A', key: 'Key', value: '3' }]);
    expect(result.problems).toEqual([]);
    expect(getValue(result.doc, 'A', 'Key')).toBe('3');
    expect(getValue(result.doc, 'B', 'Key')).toBe('2');
  });
});

describe('verifyCandidate', () => {
  it('detects a lost key', () => {
    const original = parseIniText('[A]\nKey=1\nOther=2\n');
    const candidate = parseIniText('[A]\nKey=9\n');
    const problems = verifyCandidate(original, candidate, [
      { section: 'A', key: 'Key', value: '9' },
    ]);
    expect(problems.join(' ')).toContain('丢失');
  });

  it('detects a wrong value', () => {
    const original = parseIniText('[A]\nKey=1\n');
    const candidate = parseIniText('[A]\nKey=1\n');
    const problems = verifyCandidate(original, candidate, [
      { section: 'A', key: 'Key', value: '3' },
    ]);
    expect(problems.join(' ')).toContain('不是预期值');
  });
});
