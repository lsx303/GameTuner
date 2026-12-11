/**
 * Adapt DSH's `ctx.web` service to the Game Tuner agent's `WebPort`.
 *
 * DSH owns provider selection, cancellation and error vocabulary. When the
 * configured search provider is unavailable (for example a stopped local
 * gateway), this port falls back to a keyless search through the same fetch
 * path: PCGamingWiki's MediaWiki API first, DuckDuckGo's HTML endpoint second.
 *
 * The file is self-contained on purpose: the plugin is linked from a checkout
 * and must not depend on a freshly reloaded core module generation.
 */

const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.0\.0\.0|::1|\[::1\])/i;
const PRIVATE_172 = /^172\.(1[6-9]|2\d|3[01])\./;

function isPublicHttpUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  const host = url.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local')) return false;
  return !(PRIVATE_HOST.test(host) || PRIVATE_172.test(host));
}

function stripHtml(html) {
  return String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim();
}

function normalizeHits(sources) {
  return (Array.isArray(sources) ? sources : [])
    .map((source) => ({
      title: String(source.title ?? source.name ?? source.url ?? ''),
      url: String(source.url ?? source.link ?? ''),
      snippet: String(source.snippet ?? source.description ?? source.text ?? ''),
    }))
    .filter((hit) => hit.url.startsWith('http'));
}

function parsePcgamingWikiSearch(json, maxResults) {
  let payload;
  try {
    payload = JSON.parse(json);
  } catch {
    return [];
  }
  return (payload?.query?.search ?? [])
    .filter((entry) => typeof entry.title === 'string')
    .slice(0, maxResults)
    .map((entry) => ({
      title: entry.title,
      url: `https://www.pcgamingwiki.com/wiki/${encodeURIComponent(entry.title.replace(/ /g, '_'))}`,
      snippet: stripHtml(entry.snippet ?? ''),
    }));
}

function parseDuckDuckGoResults(html, maxResults) {
  const hits = [];
  const pattern = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = pattern.exec(html)) !== null && hits.length < maxResults) {
    let url = match[1] ?? '';
    const decoded = /[?&]uddg=([^&]+)/.exec(url);
    if (decoded) {
      try {
        url = decodeURIComponent(decoded[1]);
      } catch {
        /* keep redirect url */
      }
    }
    if (!url.startsWith('http')) continue;
    if (hits.some((hit) => hit.url === url)) continue;
    hits.push({ title: stripHtml(match[2] ?? ''), url, snippet: '' });
  }
  return hits;
}

async function directFetch(url, maxBytes = 512 * 1024) {
  if (!isPublicHttpUrl(url)) throw new Error('拒绝抓取该地址（仅允许公开 http/https）。');
  const response = await fetch(url, {
    redirect: 'follow',
    headers: { 'user-agent': 'GameTuner/0.2 (+local config discovery)' },
  });
  const buffer = Buffer.from(await response.arrayBuffer());
  const text = buffer.subarray(0, maxBytes).toString('utf8');
  return {
    status: response.status,
    url: response.url || url,
    text: String(response.headers.get('content-type') ?? '').includes('json')
      ? text
      : stripHtml(text),
  };
}

async function keylessSearch(web, query, maxResults) {
  const limit = Math.min(8, Math.max(1, maxResults));

  try {
    const page = await web.fetch({
      url: `https://www.pcgamingwiki.com/w/api.php?action=query&list=search&format=json&srlimit=${limit}&srsearch=${encodeURIComponent(query)}`,
    });
    const body = String(page?.body ?? page?.text ?? page?.content ?? '');
    const hits = parsePcgamingWikiSearch(body, limit);
    if (hits.length > 0) return hits;
  } catch {
    /* try the next backend */
  }

  try {
    const page = await web.fetch({
      url: `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
    });
    const body = String(page?.body ?? page?.text ?? page?.content ?? '');
    return parseDuckDuckGoResults(body, limit);
  } catch {
    return [];
  }
}

export function createDshWebPort(web) {
  if (!web || typeof web.search !== 'function' || typeof web.fetch !== 'function') {
    return {
      async search(query, maxResults) {
        const limit = Math.min(8, Math.max(1, maxResults));
        try {
          const page = await directFetch(
            `https://www.pcgamingwiki.com/w/api.php?action=query&list=search&format=json&srlimit=${limit}&srsearch=${encodeURIComponent(query)}`,
          );
          const hits = parsePcgamingWikiSearch(page.text, limit);
          if (hits.length > 0) return hits;
        } catch {
          /* fall through */
        }
        try {
          const page = await directFetch(
            `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
          );
          return parseDuckDuckGoResults(page.text, limit);
        } catch {
          return [];
        }
      },
      fetch: directFetch,
    };
  }

  return {
    async search(query, maxResults) {
      try {
        const result = await web.search({ query, maxResults });
        const sources = Array.isArray(result?.sources)
          ? result.sources
          : Array.isArray(result?.results)
            ? result.results
            : [];
        const hits = normalizeHits(sources);
        if (hits.length > 0) return hits;
      } catch {
        /* fall through to the keyless backend */
      }
      return keylessSearch(web, query, maxResults);
    },

    async fetch(url) {
      try {
        const page = await web.fetch({ url });
        const status = page?.status ?? page?.statusCode ?? 0;
        const finalUrl = page?.url ?? page?.finalUrl ?? url;
        const body = page?.body ?? page?.text ?? page?.content ?? '';
        const text = typeof body === 'string' ? body : String(body ?? '');
        if (text.length > 0) {
          return { status: Number(status) || 0, url: String(finalUrl), text };
        }
      } catch {
        /* fall through to a direct fetch */
      }
      return directFetch(url);
    },
  };
}
