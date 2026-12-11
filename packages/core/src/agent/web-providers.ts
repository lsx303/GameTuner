import type { WebPort, WebSearchHit } from './types.js';
import { fetchPageText, stripHtml } from './web-utils.js';

interface TavilyResult {
  title?: string;
  url?: string;
  content?: string;
}

/** Tavily search backend (https://tavily.com). */
export class TavilyWebPort implements WebPort {
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;

  constructor(apiKey: string, fetchImpl: typeof fetch = fetch) {
    if (!apiKey) throw new Error('缺少 TAVILY_API_KEY。');
    this.apiKey = apiKey;
    this.fetchImpl = fetchImpl;
  }

  async search(query: string, maxResults: number): Promise<WebSearchHit[]> {
    const response = await this.fetchImpl('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        api_key: this.apiKey,
        query,
        max_results: Math.min(8, Math.max(1, maxResults)),
        search_depth: 'basic',
      }),
    });
    if (!response.ok) throw new Error(`Tavily HTTP ${response.status}`);
    const payload = (await response.json()) as { results?: TavilyResult[] };
    return (payload.results ?? [])
      .filter((entry) => typeof entry.url === 'string')
      .map((entry) => ({
        title: entry.title ?? entry.url ?? '',
        url: entry.url as string,
        snippet: entry.content ?? '',
      }));
  }

  async fetch(url: string): Promise<{ status: number; url: string; text: string }> {
    return fetchPageText(url, { fetchImpl: this.fetchImpl });
  }
}

interface BraveResult {
  title?: string;
  url?: string;
  description?: string;
}

/** Brave Search backend (https://brave.com/search/api/). */
export class BraveWebPort implements WebPort {
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;

  constructor(apiKey: string, fetchImpl: typeof fetch = fetch) {
    if (!apiKey) throw new Error('缺少 BRAVE_API_KEY。');
    this.apiKey = apiKey;
    this.fetchImpl = fetchImpl;
  }

  async search(query: string, maxResults: number): Promise<WebSearchHit[]> {
    const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${Math.min(8, Math.max(1, maxResults))}`;
    const response = await this.fetchImpl(url, {
      headers: { 'x-subscription-token': this.apiKey, accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`Brave HTTP ${response.status}`);
    const payload = (await response.json()) as { web?: { results?: BraveResult[] } };
    return (payload.web?.results ?? [])
      .filter((entry) => typeof entry.url === 'string')
      .map((entry) => ({
        title: entry.title ?? entry.url ?? '',
        url: entry.url as string,
        snippet: entry.description ?? '',
      }));
  }

  async fetch(url: string): Promise<{ status: number; url: string; text: string }> {
    return fetchPageText(url, { fetchImpl: this.fetchImpl });
  }
}

/** A fetch-only port: no search backend, but page retrieval still works. */
export class FetchOnlyWebPort implements WebPort {
  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  async search(): Promise<WebSearchHit[]> {
    throw new Error('未配置搜索后端（GAME_TUNER_SEARCH_PROVIDER=tavily|brave）。');
  }

  async fetch(url: string): Promise<{ status: number; url: string; text: string }> {
    return fetchPageText(url, { fetchImpl: this.fetchImpl });
  }
}

/** Parse PCGamingWiki's MediaWiki search API response. */
export function parsePcgamingWikiSearch(json: string, maxResults = 5): WebSearchHit[] {
  let payload: { query?: { search?: Array<{ title?: string; snippet?: string }> } };
  try {
    payload = JSON.parse(json) as typeof payload;
  } catch {
    return [];
  }
  return (payload.query?.search ?? [])
    .filter((entry) => typeof entry.title === 'string')
    .slice(0, maxResults)
    .map((entry) => ({
      title: entry.title as string,
      url: `https://www.pcgamingwiki.com/wiki/${encodeURIComponent((entry.title as string).replace(/ /g, '_'))}`,
      snippet: stripHtml(entry.snippet ?? ''),
    }));
}

/** Parse DuckDuckGo's HTML result page (no API key required). */
export function parseDuckDuckGoResults(html: string, maxResults = 5): WebSearchHit[] {
  const hits: WebSearchHit[] = [];
  const linkPattern = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = linkPattern.exec(html)) !== null && hits.length < maxResults) {
    let url = match[1] ?? '';
    const title = stripHtml(match[2] ?? '');
    const decoded = /[?&]uddg=([^&]+)/.exec(url);
    if (decoded) {
      try {
        url = decodeURIComponent(decoded[1] as string);
      } catch {
        /* keep the redirect URL */
      }
    }
    if (!url.startsWith('http')) continue;
    if (hits.some((hit) => hit.url === url)) continue;
    hits.push({ title, url, snippet: '' });
  }
  return hits;
}

/**
 * Keyless search fallback used when no search provider is configured.
 *
 * It tries PCGamingWiki's MediaWiki API first (highly relevant for game config
 * paths) and DuckDuckGo's HTML endpoint second. Both use only ordinary page
 * fetches, so they work wherever `ctx.web.fetch` or plain HTTP works.
 */
export class PublicWebPort implements WebPort {
  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  async search(query: string, maxResults: number): Promise<WebSearchHit[]> {
    const limit = Math.min(8, Math.max(1, maxResults));

    try {
      const api = `https://www.pcgamingwiki.com/w/api.php?action=query&list=search&format=json&srlimit=${limit}&srsearch=${encodeURIComponent(query)}`;
      const page = await fetchPageText(api, { fetchImpl: this.fetchImpl, maxBytes: 256 * 1024 });
      const hits = parsePcgamingWikiSearch(page.text, limit);
      if (hits.length > 0) return hits;
    } catch {
      /* try the next backend */
    }

    try {
      const page = await fetchPageText(
        `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
        { fetchImpl: this.fetchImpl, maxBytes: 512 * 1024, raw: true },
      );
      return parseDuckDuckGoResults(page.text, limit);
    } catch {
      return [];
    }
  }

  async fetch(url: string): Promise<{ status: number; url: string; text: string }> {
    return fetchPageText(url, { fetchImpl: this.fetchImpl });
  }
}

/** Build a keyless web port (search fallback + fetch). */
export function createPublicWebPort(fetchImpl: typeof fetch = fetch): WebPort {
  return new PublicWebPort(fetchImpl);
}

/**
 * Build the CLI web port from environment variables.
 *
 * A configured Tavily/Brave backend wins. Otherwise the keyless public fallback
 * (PCGamingWiki + DuckDuckGo) is used, so discovery can still research the web
 * without any search key. `GAME_TUNER_SEARCH_PROVIDER=none` disables it.
 */
export function createWebPortFromEnv(env: NodeJS.ProcessEnv = process.env): WebPort | null {
  const provider = (env.GAME_TUNER_SEARCH_PROVIDER ?? '').toLowerCase();
  if (provider === 'none') return null;
  if (provider === 'tavily' && env.TAVILY_API_KEY) return new TavilyWebPort(env.TAVILY_API_KEY);
  if (provider === 'brave' && env.BRAVE_API_KEY) return new BraveWebPort(env.BRAVE_API_KEY);
  return createPublicWebPort();
}
