import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { refresh } from '../worker/index.mjs';
import fallbackData from '../src/data.json' with { type: 'json' };

class MockHTMLRewriter {
  constructor() {
    this.handlers = [];
  }
  on(selector, handler) {
    this.handlers.push({ selector, handler });
    return this;
  }
  async transform(response) {
    let html = await response.text();
    for (const { selector, handler } of this.handlers) {
      if (selector === 'title') {
        html = html.replace(/<title>[\s\S]*?<\/title>/i, match => {
          let nextContent = null;
          handler.element({
            setInnerContent(val) {
              nextContent = val;
            }
          });
          return nextContent !== null ? `<title>${nextContent}</title>` : match;
        });
      } else {
        const attrMatch = selector.match(/^meta\[(property|name)="([^"]+)"\]$/i);
        if (attrMatch) {
          const [, attrName, attrVal] = attrMatch;
          const re = new RegExp(`<meta\\b[^>]*\\b${attrName}="${attrVal}"[^>]*>`, 'i');
          html = html.replace(re, tag => {
            let nextVal = null;
            handler.element({
              setAttribute(name, val) {
                if (name === 'content') nextVal = val;
              }
            });
            if (nextVal === null) return tag;
            return tag.replace(/\bcontent="[^"]*"/i, `content="${nextVal}"`);
          });
        }
      }
    }
    return new Response(html, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers
    });
  }
}

const SAMPLE_HTML = [
  '<!doctype html>',
  '<html lang="en"><head>',
  '<title>Default Title</title>',
  '<meta property="og:title" content="Default OG Title">',
  '<meta property="og:description" content="Default OG Description">',
  '<meta name="twitter:title" content="Default Twitter Title">',
  '<meta name="twitter:description" content="Default Twitter Description">',
  '</head><body><h1>Benchmark</h1></body></html>'
].join('');

test('GET /sitemap.xml outputs valid XML with live KV snapshot, semantic routes, and complete-metric models only', async () => {
  const snapshot = {
    retrievedAt: '2026-11-20T12:34:56.000Z',
    models: [
      { id: '1', slug: 'complete-alpha', name: 'Alpha', intelligence: 50.2, cost: 1.5, timeSeconds: 90, openWeights: true },
      { id: '2', slug: 'missing-cost', name: 'NoCost', intelligence: 45.0, cost: null, timeSeconds: 60, openWeights: false },
      { id: '3', slug: 'missing-time', name: 'NoTime', intelligence: 40.0, cost: 0.5, timeSeconds: null, openWeights: true },
      { id: '4', slug: 'missing-intel', name: 'NoIntel', intelligence: null, cost: 0.2, timeSeconds: 30, openWeights: false },
      { id: '5', slug: 'complete-beta', name: 'Beta', intelligence: 38.4, cost: 0.3, timeSeconds: 45, openWeights: false }
    ]
  };
  const env = { MODEL_DATA: { get: async () => JSON.stringify(snapshot) } };

  const res = await worker.fetch(new Request('https://ai.mou7s.com/sitemap.xml'), env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/xml; charset=utf-8');
  assert.equal(res.headers.get('cache-control'), 'public, max-age=300');

  const xml = await res.text();
  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.ok(xml.includes('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'));
  assert.ok(xml.includes('<loc>https://ai.mou7s.com/</loc>'));
  for (const path of ['/pareto', '/open-weights', '/intelligence-vs-cost', '/intelligence-vs-time', '/cost-vs-time']) {
    assert.ok(xml.includes(`<loc>https://ai.mou7s.com${path}</loc>`), `missing ${path}`);
  }
  assert.ok(xml.includes('<loc>https://ai.mou7s.com/models/complete-alpha</loc>'));
  assert.ok(xml.includes('<loc>https://ai.mou7s.com/models/complete-beta</loc>'));
  assert.ok(!xml.includes('missing-cost'));
  assert.ok(!xml.includes('missing-time'));
  assert.ok(!xml.includes('missing-intel'));
  assert.ok(xml.includes('<lastmod>2026-11-20T12:34:56.000Z</lastmod>'));

  const headRes = await worker.fetch(new Request('https://ai.mou7s.com/sitemap.xml', { method: 'HEAD' }), env);
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get('content-type'), 'application/xml; charset=utf-8');
  assert.equal(await headRes.text(), '');

  const postRes = await worker.fetch(new Request('https://ai.mou7s.com/sitemap.xml', { method: 'POST' }), env);
  assert.equal(postRes.status, 405);
});

test('GET /sitemap.xml falls back to bundled src/data.json when KV is unavailable', async () => {
  const env = { MODEL_DATA: { get: async () => null } };
  const res = await worker.fetch(new Request('https://ai.mou7s.com/sitemap.xml'), env);
  assert.equal(res.status, 200);
  const xml = await res.text();
  assert.ok(xml.includes(`<lastmod>${fallbackData.retrievedAt}</lastmod>`));
  const modelUrls = xml.match(/<loc>https:\/\/ai\.mou7s\.com\/models\/[^<]+<\/loc>/g) || [];
  assert.ok(modelUrls.length >= 86, `expected >=86 model URLs, got ${modelUrls.length}`);
});

test('/api/data and /api/chat include X-Robots-Tag: noindex, nofollow', async () => {
  const env = {
    MODEL_DATA: { get: async () => JSON.stringify({ retrievedAt: '2026-11-20T00:00:00.000Z', models: [] }) },
    AI: { run: async () => ({ response: 'Test reply' }) }
  };

  const dataGet = await worker.fetch(new Request('https://ai.mou7s.com/api/data'), env);
  assert.equal(dataGet.status, 200);
  assert.equal(dataGet.headers.get('x-robots-tag'), 'noindex, nofollow');

  const dataPost = await worker.fetch(new Request('https://ai.mou7s.com/api/data', { method: 'POST' }), env);
  assert.equal(dataPost.status, 405);
  assert.equal(dataPost.headers.get('x-robots-tag'), 'noindex, nofollow');

  const chatGet = await worker.fetch(new Request('https://ai.mou7s.com/api/chat', { method: 'GET' }), env);
  assert.equal(chatGet.status, 405);
  assert.equal(chatGet.headers.get('x-robots-tag'), 'noindex, nofollow');

  const chatPost = await worker.fetch(
    new Request('https://ai.mou7s.com/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'hello' }] })
    }),
    env
  );
  assert.equal(chatPost.status, 200);
  assert.equal(chatPost.headers.get('x-robots-tag'), 'noindex, nofollow');
});

test('GET / passes through untouched without ?model= and rewrites OG/title with HTMLRewriter when ?model= matches', async () => {
  const originalRewriter = globalThis.HTMLRewriter;
  globalThis.HTMLRewriter = MockHTMLRewriter;
  try {
    const snapshot = {
      retrievedAt: '2026-11-20T00:00:00.000Z',
      models: [
        {
          id: 'model-uuid-42',
          slug: 'deepseek-r2',
          name: 'DeepSeek R2',
          creator: 'DeepSeek',
          intelligence: 54.6,
          cost: 0.42,
          timeSeconds: 150,
          openWeights: true
        }
      ]
    };
    const env = {
      MODEL_DATA: { get: async () => JSON.stringify(snapshot) },
      ASSETS: {
        fetch: async () =>
          new Response(SAMPLE_HTML, {
            headers: { 'Content-Type': 'text/html; charset=utf-8' }
          })
      }
    };

    // 1. Plain GET / passes straight through
    const plainRes = await worker.fetch(new Request('https://ai.mou7s.com/'), env);
    const plainHtml = await plainRes.text();
    assert.ok(plainHtml.includes('<title>Default Title</title>'));
    assert.ok(plainHtml.includes('content="Default OG Title"'));

    // 2. GET /?model=<slug> rewrites title, OG, and Twitter tags
    const slugRes = await worker.fetch(new Request('https://ai.mou7s.com/?model=deepseek-r2'), env);
    const slugHtml = await slugRes.text();
    assert.ok(slugHtml.includes('<title>DeepSeek R2 Benchmark: Intelligence, Cost & Time | AI Model 3D Chart</title>'));
    assert.ok(slugHtml.includes('property="og:title" content="DeepSeek R2 Benchmark: Intelligence, Cost & Time | AI Model 3D Chart"'));
    assert.ok(slugHtml.includes('property="og:description" content="DeepSeek R2 (DeepSeek) — Intelligence Index: 54.6, Cost per Task: $0.42, Time per Task: 2.50 min (Open-Weights). Explore on the 3D LLM Pareto Frontier."'));
    assert.ok(slugHtml.includes('name="twitter:title" content="DeepSeek R2 Benchmark: Intelligence, Cost & Time | AI Model 3D Chart"'));
    assert.ok(slugHtml.includes('name="twitter:description" content="DeepSeek R2 (DeepSeek) — Intelligence Index: 54.6, Cost per Task: $0.42, Time per Task: 2.50 min (Open-Weights). Explore on the 3D LLM Pareto Frontier."'));

    // 3. GET /?model=<id> also matches
    const idRes = await worker.fetch(new Request('https://ai.mou7s.com/?model=model-uuid-42'), env);
    const idHtml = await idRes.text();
    assert.ok(idHtml.includes('DeepSeek R2 Benchmark'));

    // 4. GET /?model=unknown passes through untouched
    const unknownRes = await worker.fetch(new Request('https://ai.mou7s.com/?model=does-not-exist'), env);
    const unknownHtml = await unknownRes.text();
    assert.ok(unknownHtml.includes('<title>Default Title</title>'));
  } finally {
    globalThis.HTMLRewriter = originalRewriter;
  }
});

test('refresh(env) notifies IndexNow on slug/Pareto changes and swallows IndexNow errors', async () => {
  const originalFetch = globalThis.fetch;
  const indexNowCalls = [];
  const prevSnapshot = {
    retrievedAt: '2026-11-19T00:00:00.000Z',
    models: Array.from({ length: 100 }, (_, i) => ({
      id: String(i),
      slug: `model-${i}`,
      name: `Model ${i}`,
      creator: 'Test',
      intelligence: i < 75 ? 10 : null,
      cost: 1,
      timeSeconds: 60
    }))
  };
  const env = {
    INDEXNOW_KEY: 'test-indexnow-key',
    MODEL_DATA: {
      get: async () => JSON.stringify(prevSnapshot),
      put: async () => {}
    }
  };

  try {
    const nextRawModels = Array.from({ length: 100 }, (_, i) => ({
      id: String(i),
      slug: i === 0 ? 'model-new-0' : `model-${i}`,
      name: `Model ${i}`,
      creator: { name: 'Test' },
      intelligenceIndex: i < 75 ? (i === 0 ? 99 : 10) : null,
      intelligenceIndexCostPerTask: { cost: { total: 1 } },
      intelligenceIndexTimePerTask: 60,
      releaseDate: '2026-11-20'
    }));
    const flight = `"initialData":${JSON.stringify(nextRawModels)}`;

    globalThis.fetch = async (url, init) => {
      if (String(url).includes('api.indexnow.org')) {
        indexNowCalls.push({ url: String(url), body: JSON.parse(init.body) });
        throw new Error('simulated network error');
      }
      return new Response(`self.__next_f.push([1,${JSON.stringify(flight)}])`);
    };

    const result = await refresh(env);
    assert.equal(result.models.length, 100);
    assert.equal(indexNowCalls.length, 1);
    assert.equal(indexNowCalls[0].body.host, 'ai.mou7s.com');
    assert.equal(indexNowCalls[0].body.key, 'test-indexnow-key');
    assert.ok(indexNowCalls[0].body.urlList.includes('https://ai.mou7s.com/'));
    assert.ok(indexNowCalls[0].body.urlList.includes('https://ai.mou7s.com/pareto'));
    assert.ok(indexNowCalls[0].body.urlList.includes('https://ai.mou7s.com/models/model-new-0'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});
