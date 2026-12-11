import { describe, expect, it } from 'vitest';
import {
  checkRoundTrip,
  decodeIniBuffer,
  encodeIniText,
  UnsupportedEncodingError,
} from '../src/ini/encoding.js';

describe('encoding detection', () => {
  it('detects BOM-less UTF-8', () => {
    const buffer = Buffer.from('Key=值\r\n', 'utf8');
    const decoded = decodeIniBuffer(buffer);
    expect(decoded.encoding).toBe('utf-8');
    expect(decoded.hasBom).toBe(false);
    expect(decoded.text).toBe('Key=值\r\n');
  });

  it('detects UTF-8 with BOM and reproduces the bytes', () => {
    const buffer = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('Key=值', 'utf8')]);
    const decoded = decodeIniBuffer(buffer);
    expect(decoded.encoding).toBe('utf-8-bom');
    expect(decoded.hasBom).toBe(true);
    expect(decoded.text).toBe('Key=值');
    expect(encodeIniText(decoded.text, decoded.encoding).equals(buffer)).toBe(true);
  });

  it('detects UTF-16LE with BOM', () => {
    const buffer = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from('Key=值\r\n', 'utf16le'),
    ]);
    const decoded = decodeIniBuffer(buffer);
    expect(decoded.encoding).toBe('utf-16le');
    expect(decoded.text).toBe('Key=值\r\n');
    expect(encodeIniText(decoded.text, decoded.encoding).equals(buffer)).toBe(true);
  });

  it('detects UTF-16BE with BOM', () => {
    const le = Buffer.from('A=1', 'utf16le');
    const be = Buffer.alloc(le.length);
    for (let i = 0; i < le.length; i += 2) {
      be[i] = le[i + 1] as number;
      be[i + 1] = le[i] as number;
    }
    const buffer = Buffer.concat([Buffer.from([0xfe, 0xff]), be]);
    const decoded = decodeIniBuffer(buffer);
    expect(decoded.encoding).toBe('utf-16be');
    expect(decoded.text).toBe('A=1');
    expect(encodeIniText(decoded.text, decoded.encoding).equals(buffer)).toBe(true);
  });

  it('refuses legacy ANSI bytes instead of mangling them', () => {
    // 0x81 is an invalid UTF-8 continuation byte and common in GBK text.
    const buffer = Buffer.from([0x4b, 0x3d, 0x81, 0x82, 0x0d, 0x0a]);
    expect(() => decodeIniBuffer(buffer)).toThrow(UnsupportedEncodingError);
  });

  it('refuses an odd-length UTF-16 file', () => {
    const buffer = Buffer.from([0xff, 0xfe, 0x41]);
    expect(() => decodeIniBuffer(buffer)).toThrow(/奇数/);
  });
});

describe('checkRoundTrip', () => {
  it('accepts a clean file', () => {
    expect(checkRoundTrip(Buffer.from('A=1\r\n', 'utf8')).ok).toBe(true);
  });

  it('rejects an unreadable encoding', () => {
    const result = checkRoundTrip(Buffer.from([0x81]));
    expect(result.ok).toBe(false);
    expect(result.reason).toBeTruthy();
  });
});
