/** URL validation and HTML-to-text helpers shared by web tools and providers. */

const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.0\.0\.0|::1|\[::1\])/i;
const PRIVATE_172 = /^172\.(1[6-9]|2\d|3[01])\./;

/** Reject anything that is not a public http(s) URL. */
export function isPublicHttpUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  const host = url.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local')) return false;
  if (PRIVATE_HOST.test(host) || PRIVATE_172.test(host)) return false;
  return true;
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/** Strip scripts/styles/tags and collapse whitespace; enough for reading docs. */
export function stripHtml(html: string): string {
  const withoutBlocks = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');
  const text = withoutBlocks
    .replace(/<[^>]+>/g, ' ')
    .replace(/&([a-zA-Z]+);/g, (match, name: string) => ENTITIES[name.toLowerCase()] ?? match)
    .replace(/&#(\d+);/g, (_match, code: string) => String.fromCharCode(Number(code)))
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n');
  return text.trim();
}

export interface FetchedPage {
  status: number;
  url: string;
  text: string;
}

/** Fetch a public page and decode it to text. Never throws for a non-2xx. */
export async function fetchPageText(
  rawUrl: string,
  options: { maxBytes?: number; timeoutMs?: number; fetchImpl?: typeof fetch; raw?: boolean } = {},
): Promise<FetchedPage> {
  if (!isPublicHttpUrl(rawUrl)) throw new Error('拒绝抓取该地址（仅允许公开 http/https）。');
  const fetchImpl = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(new Error('抓取超时。')), options.timeoutMs ?? 15_000);
  try {
    const response = await fetchImpl(rawUrl, {
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'user-agent': 'GameTuner/0.2 (+local config discovery)' },
    });
    const buffer = Buffer.from(await response.arrayBuffer());
    const maxBytes = options.maxBytes ?? 512 * 1024;
    const sliced = buffer.subarray(0, maxBytes);
    const contentType = response.headers.get('content-type') ?? '';
    const raw = sliced.toString('utf8');
    if (options.raw === true) return { status: response.status, url: response.url || rawUrl, text: raw };
    const text = contentType.includes('html') || raw.trimStart().startsWith('<') ? stripHtml(raw) : raw;
    return { status: response.status, url: response.url || rawUrl, text };
  } finally {
    clearTimeout(timeout);
  }
}
