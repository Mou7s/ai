import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { refresh } from '../worker/index.mjs';
import { extract } from '../lib/model-data.mjs';
import { computeParetoIds, linkifyModelsInText, searchModels } from '../app/utils/chartFilters.js';

test('API serves stored snapshot and falls back when KV is unavailable', async () => {
  const request = new Request('https://example.com/api/data');
  const response = await worker.fetch(request, { MODEL_DATA: { get: async () => '{"models":["stored"]}' } });
  assert.deepEqual(await response.json(), { models: ['stored'] });
  const fallback = await worker.fetch(request, { MODEL_DATA: { get: async () => null } });
  assert.ok((await fallback.json()).models.length >= 100);
});

test('failed source fetch never overwrites last good snapshot; valid data is published', async () => {
  const originalFetch = globalThis.fetch;
  const writes = [];
  const env = { MODEL_DATA: { put: async (...args) => writes.push(args) } };
  try {
    globalThis.fetch = async () => new Response('Unavailable', { status: 503 });
    await assert.rejects(refresh(env), /503/);
    assert.equal(writes.length, 0);
    globalThis.fetch = async () => new Response('page structure changed');
    await assert.rejects(refresh(env), /initialData missing/);
    assert.equal(writes.length, 0);
    const models = Array.from({ length: 100 }, (_, i) => ({ id: String(i), name: `Model ${i}`, creator: { name: 'Test' }, intelligenceIndex: 10, intelligenceIndexCostPerTask: { cost: { total: 1 } }, intelligenceIndexTimePerTask: 60, releaseDate:'2026-10-01' }));
    models[1].release_date='2026-10-02';delete models[1].releaseDate;
    // Source metric coverage can shrink after a benchmark update.
    for (const model of models.slice(71)) model.intelligenceIndex = null;
    const flight = `"initialData":${JSON.stringify(models)}`;
    globalThis.fetch = async () => new Response(`self.__next_f.push([1,${JSON.stringify(flight)}])`);
    await refresh(env);
    assert.equal(writes.length, 1);
    assert.equal(JSON.parse(writes[0][1]).models.length, 100);
    assert.equal(JSON.parse(writes[0][1]).models.filter(model => model.intelligence !== null).length, 71);
    assert.equal(JSON.parse(writes[0][1]).models[0].releaseDate, '2026-10-01');
    assert.equal(JSON.parse(writes[0][1]).models[1].releaseDate, '2026-10-02');
  } finally { globalThis.fetch = originalFetch; }
});

test('/api/chat injects matched model data into Cloudflare Workers AI prompt', async () => {
  let capturedModel = null;
  let capturedInput = null;
  const env = {
    MODEL_DATA: {
      get: async () => JSON.stringify({
        retrievedAt: '2026-10-28T00:00:00.000Z',
        models: [
          { id: '1', name: 'Alpha-1', creator: 'OpenAI', intelligence: 45.5, cost: 1.2, timeSeconds: 30, openWeights: false, releaseDate: '2026-09-01' },
          { id: '2', name: 'Beta-2', creator: 'Anthropic', intelligence: 42.0, cost: 0.5, timeSeconds: 15, openWeights: true, releaseDate: '2026-09-15' }
        ]
      })
    },
    AI: {
      run: async (model, input) => {
        capturedModel = model;
        capturedInput = input;
        return { response: 'Alpha-1 has higher intelligence while Beta-2 is cheaper and faster.' };
      }
    }
  };

  const req = new Request('https://example.com/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'compare Alpha-1 and Beta-2' }] })
  });
  const res = await worker.fetch(req, env);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.reply, 'Alpha-1 has higher intelligence while Beta-2 is cheaper and faster.');
  assert.ok(capturedModel.startsWith('@cf/'));
  assert.ok(capturedInput.messages[0].content.includes('Alpha-1'));
  assert.ok(capturedInput.messages[0].content.includes('Beta-2'));
});

test('/api/chat returns SSE stream when stream=true and Workers AI returns ReadableStream', async () => {
  const env = {
    MODEL_DATA: { get: async () => JSON.stringify({ retrievedAt: '2026-10-28T00:00:00.000Z', models: [] }) },
    AI: {
      run: async (_model, input) => {
        assert.equal(input.stream, true);
        return new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('data: {"response":"Hello"}\n\n'));
            controller.close();
          }
        });
      }
    }
  };
  const req = new Request('https://example.com/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }], stream: true })
  });
  const res = await worker.fetch(req, env);
  assert.equal(res.status, 200);
  assert.ok(res.headers.get('content-type').includes('text/event-stream'));
  const text = await res.text();
  assert.ok(text.includes('"response":"Hello"'));
});

test('extract handles manifest objects regardless of key order', () => {
  const flightReversed = '"manifest":{"key":"abc12345","path":"/data/sample.txt"}';
  const html = `self.__next_f.push([1,${JSON.stringify(flightReversed)}])`;
  const result = extract(html);
  assert.equal(result.manifests?.length, 1);
  assert.equal(result.manifests[0].path, '/data/sample.txt');
  assert.equal(result.manifests[0].key, 'abc12345');
});

test('computeParetoIds filters dominated models across views', () => {
  const candidates = [
    { id: 'smart-expensive', intelligence: 60, cost: 10, timeSeconds: 60 },
    { id: 'dominated-all', intelligence: 50, cost: 12, timeSeconds: 80 },
    { id: 'cheap-fast', intelligence: 45, cost: 1, timeSeconds: 15 },
    { id: 'mid-smart-slow', intelligence: 55, cost: 2, timeSeconds: 120 }
  ];
  const pareto3d = computeParetoIds(candidates, '4');
  assert.ok(pareto3d.has('smart-expensive'));
  assert.ok(pareto3d.has('cheap-fast'));
  assert.ok(pareto3d.has('mid-smart-slow'));
  assert.ok(!pareto3d.has('dominated-all'));

  // In view '1' (Intelligence vs Time), mid-smart-slow is dominated by smart-expensive (60 >= 55 and 60s < 120s)
  const paretoView1 = computeParetoIds(candidates, '1');
  assert.ok(paretoView1.has('smart-expensive'));
  assert.ok(paretoView1.has('cheap-fast'));
  assert.ok(!paretoView1.has('mid-smart-slow'));
});

test('linkifyModelsInText turns mentioned plottable models into interactive tokens', () => {
  const models = [
    { id: '1', name: 'DeepSeek R1', shortName: 'DeepSeek R1', intelligence: 50, cost: 1, timeSeconds: 30 },
    { id: '2', name: 'Claude 4.5 Sonnet', shortName: 'Claude 4.5', intelligence: 55, cost: 3, timeSeconds: 20 }
  ];
  const segments = linkifyModelsInText('Between DeepSeek R1 and Claude 4.5 Sonnet, both are strong.', models);
  const modelTokens = segments.filter(s => s.type === 'model');
  assert.equal(modelTokens.length, 2);
  assert.equal(modelTokens[0].model.id, '1');
  assert.equal(modelTokens[1].model.id, '2');
});

test('searchModels places plottable models before unplottable ones and sorts by releaseDate desc', () => {
  const catalog = [
    { id: 'gray-newest', name: 'Qwen Next Preview', creator: 'Alibaba', intelligence: null, cost: null, timeSeconds: null, releaseDate: '2026-10-01' },
    { id: 'plot-older', name: 'Qwen 3.5 Mini', creator: 'Alibaba', intelligence: 12, cost: 0.5, timeSeconds: 20, releaseDate: '2026-08-01' },
    { id: 'gray-missing-date', name: 'Qwen Legacy', creator: 'Alibaba', intelligence: null, cost: 1, timeSeconds: 10, releaseDate: null },
    { id: 'plot-same-low', name: 'Qwen 3.8 Low', creator: 'Alibaba', intelligence: 15, cost: 1, timeSeconds: 30, releaseDate: '2026-09-01' },
    { id: 'plot-same-high', name: 'Qwen 3.8 Xhigh', creator: 'Alibaba', intelligence: 25, cost: 2, timeSeconds: 40, releaseDate: '2026-09-01' },
    { id: 'gray-older', name: 'Qwen 2.5 Turbo', creator: 'Alibaba', intelligence: null, cost: null, timeSeconds: null, releaseDate: '2025-11-18' },
    { id: 'other-vendor', name: 'DeepSeek 4.1', creator: 'DeepSeek', intelligence: 30, cost: 1.5, timeSeconds: 25, releaseDate: '2026-09-10' }
  ];

  const qwenResults = searchModels(catalog, 'qwen');
  assert.deepEqual(
    qwenResults.map(m => m.id),
    ['plot-same-high', 'plot-same-low', 'plot-older', 'gray-newest', 'gray-older', 'gray-missing-date']
  );

  // Letter/number boundary matching still works.
  assert.deepEqual(searchModels(catalog, 'deep4.1').map(m => m.id), ['other-vendor']);
  assert.deepEqual(searchModels(catalog, '   '), []);
});
