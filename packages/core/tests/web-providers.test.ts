import { describe, expect, it } from 'vitest';
import {
  PublicWebPort,
  createWebPortFromEnv,
  parseDuckDuckGoResults,
  parsePcgamingWikiSearch,
} from '../src/agent/web-providers.js';

function fakeResponse(body: string, contentType = 'application/json', status = 200): Response {
  const bytes = new TextEncoder().encode(body);
  return {
    status,
    url: 'https://example.com/',
    headers: new Headers({ 'content-type': contentType }),
    arrayBuffer: async () => bytes.buffer,
  } as unknown as Response;
}

function fakeFetch(handler: (url: string) => Response | Promise<Response>): typeof fetch {
  return (async (input: RequestInfo | URL) => handler(String(input))) as unknown as typeof fetch;
}

describe('parsePcgamingWikiSearch', () => {
  it('turns MediaWiki results into citeable hits', () => {
    const json = JSON.stringify({
      query: {
        search: [
          { title: 'Hogwarts Legacy', snippet: '<span>config</span> file location' },
          { title: 'Engine:Unreal Engine 4', snippet: 'Saved/Config' },
        ],
      },
    });
    const hits = parsePcgamingWikiSearch(json);
    expect(hits).toHaveLength(2);
    expect(hits[0]?.url).toBe('https://www.pcgamingwiki.com/wiki/Hogwarts_Legacy');
    expect(hits[0]?.snippet).toBe('config file location');
  });

  it('returns an empty list for invalid JSON', () => {
    expect(parsePcgamingWikiSearch('not json')).toEqual([]);
  });
});

describe('parseDuckDuckGoResults', () => {
  it('decodes redirect links and strips markup', () => {
    const html = `
      <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fguide&amp;rut=1">Config <b>guide</b></a>
      <a rel="nofollow" class="result__a" href="https://second.example/page">Second result</a>
    `;
    const hits = parseDuckDuckGoResults(html);
    expect(hits).toHaveLength(2);
    expect(hits[0]?.url).toBe('https://example.com/guide');
    expect(hits[0]?.title).toBe('Config guide');
    expect(hits[1]?.url).toBe('https://second.example/page');
  });
});

describe('PublicWebPort', () => {
  it('uses the PCGamingWiki API when it answers', async () => {
    const port = new PublicWebPort(
      fakeFetch(() =>
        fakeResponse(JSON.stringify({ query: { search: [{ title: 'Hogwarts Legacy', snippet: 'config' }] } })),
      ),
    );
    const hits = await port.search('Hogwarts Legacy config', 5);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.url).toContain('pcgamingwiki.com');
  });

  it('falls back to DuckDuckGo when the wiki API fails', async () => {
    let calls = 0;
    const port = new PublicWebPort(
      fakeFetch(() => {
        calls += 1;
        if (calls === 1) throw new Error('blocked');
        return fakeResponse(
          '<a class="result__a" href="https://example.org/guide">Example guide</a>',
          'text/html',
        );
      }),
    );
    const hits = await port.search('game config', 5);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.url).toBe('https://example.org/guide');
  });
});

describe('createWebPortFromEnv', () => {
  it('defaults to the keyless public port', () => {
    expect(createWebPortFromEnv({} as NodeJS.ProcessEnv)).toBeInstanceOf(PublicWebPort);
  });

  it('can be disabled explicitly', () => {
    expect(createWebPortFromEnv({ GAME_TUNER_SEARCH_PROVIDER: 'none' } as NodeJS.ProcessEnv)).toBeNull();
  });
});
