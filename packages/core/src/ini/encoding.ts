import type { IniEncoding } from '../types.js';

export class UnsupportedEncodingError extends Error {
  readonly code = 'UNSUPPORTED_ENCODING';
  constructor(message: string) {
    super(message);
    this.name = 'UnsupportedEncodingError';
  }
}

export interface DecodedIni {
  text: string;
  encoding: IniEncoding;
  hasBom: boolean;
}

const UTF8_BOM = [0xef, 0xbb, 0xbf] as const;
const UTF16LE_BOM = [0xff, 0xfe] as const;
const UTF16BE_BOM = [0xfe, 0xff] as const;

function startsWith(buffer: Buffer, bytes: readonly number[]): boolean {
  if (buffer.length < bytes.length) return false;
  for (let i = 0; i < bytes.length; i += 1) {
    if (buffer[i] !== bytes[i]) return false;
  }
  return true;
}

/**
 * Decode an INI buffer.
 *
 * Only byte-order-marked UTF-16 and UTF-8 (with or without BOM) are accepted.
 * Anything else - legacy ANSI code pages in particular - is refused, because a
 * silent re-encode would corrupt text the tool cannot read.
 */
export function decodeIniBuffer(buffer: Buffer): DecodedIni {
  const decoder = new TextDecoder('utf-8', { fatal: true });

  if (startsWith(buffer, UTF16LE_BOM)) {
    const body = buffer.subarray(2);
    if (body.length % 2 !== 0) {
      throw new UnsupportedEncodingError('UTF-16LE 文件的字节数为奇数，无法安全解码。');
    }
    return {
      text: new TextDecoder('utf-16le').decode(body),
      encoding: 'utf-16le',
      hasBom: true,
    };
  }

  if (startsWith(buffer, UTF16BE_BOM)) {
    const body = buffer.subarray(2);
    if (body.length % 2 !== 0) {
      throw new UnsupportedEncodingError('UTF-16BE 文件的字节数为奇数，无法安全解码。');
    }
    return {
      text: new TextDecoder('utf-16be').decode(body),
      encoding: 'utf-16be',
      hasBom: true,
    };
  }

  if (startsWith(buffer, UTF8_BOM)) {
    const body = buffer.subarray(3);
    try {
      return { text: decoder.decode(body), encoding: 'utf-8-bom', hasBom: true };
    } catch {
      throw new UnsupportedEncodingError('文件带有 UTF-8 BOM，但内容不是合法的 UTF-8。');
    }
  }

  // BOM-less: require strict UTF-8 so a legacy ANSI file is refused, not mangled.
  try {
    const text = decoder.decode(buffer);
    return { text, encoding: 'utf-8', hasBom: false };
  } catch {
    throw new UnsupportedEncodingError(
      '文件既没有 BOM，也不是合法 UTF-8（可能是 ANSI/GBK 编码）。为避免损坏配置，已拒绝解析。',
    );
  }
}

/** Encode text back to the exact byte representation it was decoded from. */
export function encodeIniText(text: string, encoding: IniEncoding): Buffer {
  switch (encoding) {
    case 'utf-8':
      return Buffer.from(text, 'utf-8');
    case 'utf-8-bom':
      return Buffer.concat([Buffer.from(UTF8_BOM), Buffer.from(text, 'utf-8')]);
    case 'utf-16le':
      return Buffer.concat([Buffer.from(UTF16LE_BOM), Buffer.from(text, 'utf16le')]);
    case 'utf-16be': {
      const le = Buffer.from(text, 'utf16le');
      const be = Buffer.alloc(le.length);
      for (let i = 0; i + 1 < le.length; i += 2) {
        be[i] = le[i + 1] as number;
        be[i + 1] = le[i] as number;
      }
      return Buffer.concat([Buffer.from(UTF16BE_BOM), be]);
    }
    default: {
      const exhaustive: never = encoding;
      throw new UnsupportedEncodingError(`未知编码: ${String(exhaustive)}`);
    }
  }
}

/** True when encoding then decoding the buffer reproduces the same bytes. */
export function checkRoundTrip(buffer: Buffer): { ok: boolean; reason?: string } {
  let decoded: DecodedIni;
  try {
    decoded = decodeIniBuffer(buffer);
  } catch (error) {
    return { ok: false, reason: (error as Error).message };
  }
  const again = encodeIniText(decoded.text, decoded.encoding);
  if (!again.equals(buffer)) {
    return { ok: false, reason: '解码后再编码无法得到完全相同的字节，存在编码损失风险。' };
  }
  return { ok: true };
}
