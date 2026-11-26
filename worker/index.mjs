import fallbackData from '../src/data.json' with { type: 'json' };
import { fetchSnapshot } from '../lib/model-data.mjs';

const SNAPSHOT_KEY = 'models:latest';
const SITE_ORIGIN = 'https://ai.mou7s.com';
const SITE_HOST = 'ai.mou7s.com';
const NOINDEX_HEADER = 'noindex, nofollow';
const SEMANTIC_VIEW_PATHS = [
  '/pareto',
  '/open-weights',
  '/intelligence-vs-cost',
  '/intelligence-vs-time',
  '/cost-vs-time'
];
const AI_MODELS = [
  '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  '@cf/meta/llama-3.1-8b-instruct-fast',
  '@cf/meta/llama-3.1-8b-instruct'
];

function hasAllThreeMetrics(m) {
  return Boolean(
    m &&
    typeof m === 'object' &&
    typeof m.intelligence === 'number' && Number.isFinite(m.intelligence) &&
    typeof m.cost === 'number' && Number.isFinite(m.cost) &&
    typeof m.timeSeconds === 'number' && Number.isFinite(m.timeSeconds)
  );
}

function getCompleteModelSlugs(snapshot) {
  const models = Array.isArray(snapshot?.models) ? snapshot.models : [];
  const slugs = new Set();
  for (const m of models) {
    if (hasAllThreeMetrics(m) && typeof m.slug === 'string' && m.slug.trim()) {
      slugs.add(m.slug.trim());
    }
  }
  return slugs;
}

function getPareto3DSlugs(snapshot) {
  const models = (Array.isArray(snapshot?.models) ? snapshot.models : [])
    .filter(m => hasAllThreeMetrics(m) && typeof m.slug === 'string' && m.slug.trim());
  const paretoSlugs = new Set();
  for (const m of models) {
    let dominated = false;
    for (const o of models) {
      if (o.id === m.id) continue;
      if (
        o.intelligence >= m.intelligence &&
        o.cost <= m.cost &&
        o.timeSeconds <= m.timeSeconds &&
        (o.intelligence > m.intelligence || o.cost < m.cost || o.timeSeconds < m.timeSeconds)
      ) {
        dominated = true;
        break;
      }
    }
    if (!dominated) paretoSlugs.add(m.slug.trim());
  }
  return paretoSlugs;
}

function setSymmetricDiff(a, b) {
  const diff = new Set();
  for (const v of a) if (!b.has(v)) diff.add(v);
  for (const v of b) if (!a.has(v)) diff.add(v);
  return diff;
}

async function notifyIndexNowIfChanged(env, prevSnapshot, nextSnapshot) {
  const key = typeof env?.INDEXNOW_KEY === 'string' ? env.INDEXNOW_KEY.trim() : '';
  if (!key) return;
  try {
    const prevSlugs = getCompleteModelSlugs(prevSnapshot);
    const nextSlugs = getCompleteModelSlugs(nextSnapshot);
    const prevPareto = getPareto3DSlugs(prevSnapshot);
    const nextPareto = getPareto3DSlugs(nextSnapshot);

    const slugDiff = setSymmetricDiff(prevSlugs, nextSlugs);
    const paretoDiff = setSymmetricDiff(prevPareto, nextPareto);
    if (!slugDiff.size && !paretoDiff.size) return;

    const urlSet = new Set([`${SITE_ORIGIN}/`]);
    if (paretoDiff.size) urlSet.add(`${SITE_ORIGIN}/pareto`);
    for (const slug of slugDiff) urlSet.add(`${SITE_ORIGIN}/models/${encodeURIComponent(slug)}`);
    for (const slug of paretoDiff) urlSet.add(`${SITE_ORIGIN}/models/${encodeURIComponent(slug)}`);

    await fetch('https://api.indexnow.org/indexnow', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        host: SITE_HOST,
        key,
        urlList: [...urlSet]
      })
    });
  } catch (error) {
    console.error('IndexNow notification failed', error);
  }
}

export async function refresh(env) {
  let prevSnapshot = null;
  try {
    const rawPrev = await env.MODEL_DATA?.get?.(SNAPSHOT_KEY);
    if (rawPrev) prevSnapshot = JSON.parse(rawPrev);
  } catch (error) {
    console.error('Previous snapshot read failed', error);
  }
  // Only replace the previous snapshot after the complete fetch passes validation.
  const data = await fetchSnapshot();
  await env.MODEL_DATA.put(SNAPSHOT_KEY, JSON.stringify(data));
  console.log(JSON.stringify({ event: 'data-refreshed', retrievedAt: data.retrievedAt, models: data.models.length }));
  await notifyIndexNowIfChanged(env, prevSnapshot, data);
  return data;
}

async function loadSnapshotData(env) {
  try {
    const raw = await env.MODEL_DATA?.get?.(SNAPSHOT_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.models)) return parsed;
    }
  } catch (error) {
    console.error('Snapshot read failed', error);
  }
  return fallbackData;
}

function withNoIndex(response) {
  const headers = new Headers(response.headers);
  headers.set('X-Robots-Tag', NOINDEX_HEADER);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

function escapeXml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

async function handleSitemap(request, env) {
  if (!['GET', 'HEAD'].includes(request.method)) {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
  }
  const snapshot = await loadSnapshotData(env);
  const lastmod = (typeof snapshot?.retrievedAt === 'string' && snapshot.retrievedAt.trim())
    ? snapshot.retrievedAt.trim()
    : fallbackData.retrievedAt;

  const urls = [
    { loc: `${SITE_ORIGIN}/`, priority: '1.0' },
    ...SEMANTIC_VIEW_PATHS.map(path => ({ loc: `${SITE_ORIGIN}${path}`, priority: '0.9' })),
    ...[...getCompleteModelSlugs(snapshot)].map(slug => ({
      loc: `${SITE_ORIGIN}/models/${encodeURIComponent(slug)}`,
      priority: '0.8'
    }))
  ];

  const escapedLastmod = escapeXml(lastmod);
  const body = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls.map(
      ({ loc, priority }) =>
        `  <url><loc>${escapeXml(loc)}</loc><lastmod>${escapedLastmod}</lastmod><priority>${priority}</priority></url>`
    ),
    '</urlset>'
  ].join('\n');

  return new Response(request.method === 'HEAD' ? null : body, {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=300'
    }
  });
}

function findModelByParam(snapshot, param) {
  const needle = param.trim().toLowerCase();
  if (!needle) return null;
  const models = Array.isArray(snapshot?.models) ? snapshot.models : [];
  return models.find(
    m =>
      m &&
      typeof m === 'object' &&
      ((typeof m.slug === 'string' && m.slug.toLowerCase() === needle) ||
        (m.id != null && String(m.id).toLowerCase() === needle))
  ) || null;
}

function buildModelMeta(model) {
  const intel = typeof model.intelligence === 'number' && Number.isFinite(model.intelligence)
    ? model.intelligence.toFixed(1)
    : 'N/A';
  const cost = typeof model.cost === 'number' && Number.isFinite(model.cost)
    ? (model.cost > 0 && model.cost < 0.01 ? `$${model.cost.toFixed(4)}` : `$${model.cost.toFixed(2)}`)
    : 'N/A';
  const time = typeof model.timeSeconds === 'number' && Number.isFinite(model.timeSeconds)
    ? `${(model.timeSeconds / 60).toFixed(2)} min`
    : 'N/A';
  const weights = model.openWeights ? 'Open-Weights' : 'Proprietary';
  const creatorPart = model.creator ? ` (${model.creator})` : '';
  return {
    title: `${model.name} Benchmark: Intelligence, Cost & Time | AI Model 3D Chart`,
    description: `${model.name}${creatorPart} — Intelligence Index: ${intel}, Cost per Task: ${cost}, Time per Task: ${time} (${weights}). Explore on the 3D LLM Pareto Frontier.`
  };
}

async function handleHomeWithModelParam(request, env, url) {
  const modelParam = url.searchParams.get('model')?.trim();
  if (request.method !== 'GET' || !modelParam) {
    return env.ASSETS.fetch(request);
  }
  const assetResponse = await env.ASSETS.fetch(request);
  const contentType = assetResponse.headers.get('content-type') || '';
  if (!assetResponse.ok || !contentType.includes('text/html') || typeof globalThis.HTMLRewriter !== 'function') {
    return assetResponse;
  }
  const snapshot = await loadSnapshotData(env);
  const model = findModelByParam(snapshot, modelParam);
  if (!model) return assetResponse;

  const { title, description } = buildModelMeta(model);
  return new globalThis.HTMLRewriter()
    .on('title', {
      element(el) {
        el.setInnerContent(title);
      }
    })
    .on('meta[property="og:title"]', {
      element(el) {
        el.setAttribute('content', title);
      }
    })
    .on('meta[property="og:description"]', {
      element(el) {
        el.setAttribute('content', description);
      }
    })
    .on('meta[name="twitter:title"]', {
      element(el) {
        el.setAttribute('content', title);
      }
    })
    .on('meta[name="twitter:description"]', {
      element(el) {
        el.setAttribute('content', description);
      }
    })
    .transform(assetResponse);
}

function formatModelLine(m) {
  const intel = typeof m.intelligence === 'number' && Number.isFinite(m.intelligence) ? m.intelligence.toFixed(2) : 'N/A';
  const cost = typeof m.cost === 'number' && Number.isFinite(m.cost) ? `$${m.cost.toFixed(4)}` : 'N/A';
  const time = typeof m.timeSeconds === 'number' && Number.isFinite(m.timeSeconds) ? `${(m.timeSeconds / 60).toFixed(2)} min (${m.timeSeconds.toFixed(1)}s)` : 'N/A';
  const weights = m.openWeights ? 'Open-weights' : 'Proprietary';
  const date = m.releaseDate ? m.releaseDate.slice(0, 10) : 'Unknown';
  return `- ${m.name} (Creator: ${m.creator} | Intelligence Index: ${intel} | Cost per Task: ${cost} | Time per Task: ${time} | ${weights} | Released: ${date})`;
}

function buildModelContext(snapshot, messages) {
  const allModels = Array.isArray(snapshot?.models) ? snapshot.models : [];
  const userText = messages.map(m => m.content || '').join(' ').normalize('NFKC').toLowerCase();
  const rawTokens = userText.match(/\p{L}+|\d+(?:\.\d+)*/gu) || [];
  const stopWords = new Set(['compare', 'vs', 'versus', 'and', 'or', 'the', 'model', 'models', 'which', 'is', 'better', 'best', 'between', 'what', 'how', 'cost', 'price', 'fast', 'faster', 'speed', 'intelligence', 'smart', 'for', 'with', 'in', 'to', 'of', 'a', 'an']);
  const tokens = [...new Set(rawTokens.filter(t => (t.length >= 2 || /\d/.test(t)) && !stopWords.has(t)))];

  const scored = [];
  for (const m of allModels) {
    if (!m || typeof m !== 'object' || !m.name) continue;
    const hay = `${m.name} ${m.shortName || ''} ${m.slug || ''} ${m.creator || ''}`.normalize('NFKC').toLowerCase();
    let score = 0;
    for (const token of tokens) {
      if (hay.includes(token)) {
        score += token.length >= 4 ? 3 : 1.5;
      }
    }
    if (score > 0) scored.push({ model: m, score });
  }
  scored.sort((a, b) => b.score - a.score || (b.model.intelligence ?? -1) - (a.model.intelligence ?? -1));

  const matched = scored.slice(0, 35).map(s => s.model);
  const completeModels = allModels.filter(m => m && typeof m.intelligence === 'number' && typeof m.cost === 'number' && typeof m.timeSeconds === 'number');
  const topByIntel = [...completeModels].sort((a, b) => b.intelligence - a.intelligence).slice(0, 20);
  const seen = new Set(matched.map(m => m.id));
  const topExtra = topByIntel.filter(m => !seen.has(m.id)).slice(0, 15);

  return [
    `Snapshot updated at: ${snapshot?.retrievedAt || 'Unknown'} (Total models in leaderboard: ${allModels.length})`,
    matched.length ? `Matched models from query:\n${matched.map(formatModelLine).join('\n')}` : '',
    topExtra.length ? `Top leaderboard reference models (by Intelligence Index):\n${topExtra.map(formatModelLine).join('\n')}` : ''
  ].filter(Boolean).join('\n\n');
}

async function handleChat(request, env) {
  if (request.method !== 'POST') {
    return withNoIndex(new Response('Method not allowed', { status: 405, headers: { Allow: 'POST' } }));
  }
  if (!env.AI || typeof env.AI.run !== 'function') {
    return withNoIndex(Response.json(
      { error: 'Cloudflare Workers AI binding (env.AI) is not available in this environment.' },
      { status: 503 }
    ));
  }
  let body;
  try {
    body = await request.json();
  } catch {
    return withNoIndex(Response.json({ error: 'Invalid JSON request body.' }, { status: 400 }));
  }

  const rawMessages = Array.isArray(body?.messages) ? body.messages : [];
  const wantStream = body?.stream === true;
  const sanitized = rawMessages
    .filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .slice(-10)
    .map(m => ({ role: m.role, content: m.content.trim().slice(0, 2000) }));

  if (!sanitized.length || sanitized.at(-1).role !== 'user') {
    return withNoIndex(Response.json({ error: 'A user message is required.' }, { status: 400 }));
  }

  const snapshot = await loadSnapshotData(env);
  const context = buildModelContext(snapshot, sanitized);
  const systemPrompt = [
    'You are the AI Model Leaderboard Assistant integrated into a 3D AI Model Chart (X: Intelligence Index, Y: Cost per Task in USD, Z: Time per Task in minutes; source: Artificial Analysis).',
    'Use the provided real-time leaderboard snapshot data below to accurately answer questions, compare models across Intelligence Index, Cost per Task, Time per Task, release dates, and open-weights status, and recommend trade-offs.',
    'Keep responses concise, structured, and easy to scan in a compact dialog (use short bullet points). Reply in the same language the user used in their question.',
    'If a specific model is missing metrics (N/A) or not in the snapshot, state that clearly rather than guessing numbers.',
    '',
    context
  ].join('\n');

  const aiMessages = [{ role: 'system', content: systemPrompt }, ...sanitized];
  let lastError = null;
  for (const modelId of AI_MODELS) {
    try {
      const result = await env.AI.run(modelId, {
        messages: aiMessages,
        max_tokens: 700,
        temperature: 0.2,
        ...(wantStream ? { stream: true } : {})
      });
      if (wantStream && result instanceof ReadableStream) {
        return new Response(result, {
          headers: {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache',
            'X-AI-Model': modelId,
            'X-Robots-Tag': NOINDEX_HEADER
          }
        });
      }
      const reply = typeof result?.response === 'string'
        ? result.response.trim()
        : result?.choices?.[0]?.message?.content?.trim() || '';
      if (reply) {
        return withNoIndex(Response.json({ reply, model: modelId }));
      }
    } catch (error) {
      lastError = error;
      console.error(`AI model ${modelId} failed`, error);
    }
  }

  return withNoIndex(Response.json(
    { error: lastError?.message || 'Failed to generate a response from Cloudflare Workers AI.' },
    { status: 502 }
  ));
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;
    if (pathname === '/sitemap.xml') return handleSitemap(request, env);
    if (pathname === '/api/chat') return handleChat(request, env);
    if (pathname === '/') return handleHomeWithModelParam(request, env, url);
    if (pathname !== '/api/data') return env.ASSETS.fetch(request);
    if (!['GET', 'HEAD'].includes(request.method)) {
      return withNoIndex(new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } }));
    }
    let data;
    try { data = await env.MODEL_DATA?.get?.(SNAPSHOT_KEY); }
    catch (error) { console.error('Snapshot read failed', error); }
    return new Response(request.method === 'HEAD' ? null : (data || JSON.stringify(fallbackData)), {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=300',
        'X-Robots-Tag': NOINDEX_HEADER
      },
    });
  },
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(refresh(env));
  },
};
