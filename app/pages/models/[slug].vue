<script setup>
import snapshotData from '../../../src/data.json';
import { computeParetoIds, formatMetric, formatReleaseDate } from '../../utils/chartFilters';
import {
  OG_IMAGE_URL,
  SOURCE_URL,
  formatUtcTimestamp,
  getCompleteModels,
  getModelBySlug,
  buildModelMeta,
  buildModelBreadcrumbJsonLd
} from '../../utils/seoData';

const route = useRoute();
const slug = String(route.params.slug || '');

const completeModels = getCompleteModels(snapshotData.models || []);
const model = getModelBySlug(completeModels, slug);

if (!model) {
  throw createError({ statusCode: 404, statusMessage: 'Model not found' });
}

const meta = buildModelMeta(model);
const breadcrumbJsonLd = buildModelBreadcrumbJsonLd(model);
const snapshotTimeLabel = formatUtcTimestamp(snapshotData.retrievedAt);

const pareto3d = computeParetoIds(completeModels, '4').has(model.id);
const paretoIntelCost = computeParetoIds(completeModels, '3').has(model.id);
const paretoIntelTime = computeParetoIds(completeModels, '1').has(model.id);
const paretoCostTime = computeParetoIds(completeModels, '2').has(model.id);

const sameProviderModels = completeModels
  .filter(m => m.creator === model.creator && m.id !== model.id)
  .slice(0, 8);

const nearestPeers = completeModels
  .filter(m => m.id !== model.id)
  .slice()
  .sort((a, b) => Math.abs(a.intelligence - model.intelligence) - Math.abs(b.intelligence - model.intelligence))
  .slice(0, 8);

const rankIntelligence = completeModels.findIndex(m => m.id === model.id) + 1;
const rankCost = completeModels.slice().sort((a, b) => a.cost - b.cost).findIndex(m => m.id === model.id) + 1;
const rankSpeed = completeModels.slice().sort((a, b) => a.timeSeconds - b.timeSeconds).findIndex(m => m.id === model.id) + 1;

useHead({
  title: meta.title,
  meta: [
    { name: 'description', content: meta.description },
    { property: 'og:title', content: meta.title },
    { property: 'og:description', content: meta.description },
    { property: 'og:url', content: meta.canonical },
    { property: 'og:image', content: OG_IMAGE_URL },
    { name: 'twitter:title', content: meta.title },
    { name: 'twitter:description', content: meta.description },
    { name: 'twitter:image', content: OG_IMAGE_URL }
  ],
  link: [
    { rel: 'canonical', href: meta.canonical }
  ],
  script: [
    {
      key: 'ld-json-breadcrumb',
      type: 'application/ld+json',
      innerHTML: JSON.stringify(breadcrumbJsonLd)
    }
  ]
});
</script>

<template>
  <main class="model-page">
    <nav class="breadcrumb" aria-label="Breadcrumb">
      <NuxtLink to="/">LLM Benchmark Chart</NuxtLink>
      <span aria-hidden="true">/</span>
      <span>{{ model.name }}</span>
    </nav>

    <header class="model-header">
      <div class="title-row">
        <h1>{{ model.name }}</h1>
        <span class="badge" :class="model.openWeights ? 'badge-open' : 'badge-prop'">
          {{ model.openWeights ? 'Open-Weights' : 'Proprietary' }}
        </span>
      </div>
      <p class="subtitle">
        Provider: <strong>{{ model.creator }}</strong>
        · Release date: <strong>{{ formatReleaseDate(model.releaseDate) }}</strong>
        · Data snapshot: <time :datetime="snapshotData.retrievedAt">{{ snapshotTimeLabel }}</time>
      </p>
      <div class="cta-row">
        <NuxtLink :to="`/?model=${encodeURIComponent(model.slug)}`" class="btn-primary">
          Explore in 3D Chart
        </NuxtLink>
        <NuxtLink to="/pareto" class="btn-secondary">Pareto Frontier</NuxtLink>
        <NuxtLink to="/open-weights" class="btn-secondary">Open-Weights Chart</NuxtLink>
      </div>
    </header>

    <section class="metrics-grid" aria-label="Key benchmark metrics">
      <article class="metric-card">
        <span class="metric-label">Intelligence Index</span>
        <strong class="metric-value">{{ formatMetric(model.intelligence, 2) }}</strong>
        <span class="metric-rank">Rank #{{ rankIntelligence }} of {{ completeModels.length }}</span>
      </article>
      <article class="metric-card">
        <span class="metric-label">Cost per Task (USD)</span>
        <strong class="metric-value">{{ formatMetric(model.cost, 4, '$') }}</strong>
        <span class="metric-rank">Cheapest #{{ rankCost }} of {{ completeModels.length }}</span>
      </article>
      <article class="metric-card">
        <span class="metric-label">Time per Task (min)</span>
        <strong class="metric-value">{{ formatMetric(model.timeSeconds / 60, 2, '', ' min') }}</strong>
        <span class="metric-rank">Fastest #{{ rankSpeed }} of {{ completeModels.length }}</span>
      </article>
    </section>

    <section class="section-block" aria-labelledby="pareto-status-heading">
      <h2 id="pareto-status-heading">Pareto Frontier Status</h2>
      <div class="pareto-grid">
        <div class="pareto-item" :class="{ active: pareto3d }">
          <span class="pareto-title">3D Pareto Frontier</span>
          <span class="pareto-state">{{ pareto3d ? 'On Frontier' : 'Dominated' }}</span>
        </div>
        <div class="pareto-item" :class="{ active: paretoIntelCost }">
          <span class="pareto-title">Intelligence vs Cost</span>
          <span class="pareto-state">{{ paretoIntelCost ? 'On Frontier' : 'Dominated' }}</span>
        </div>
        <div class="pareto-item" :class="{ active: paretoIntelTime }">
          <span class="pareto-title">Intelligence vs Time</span>
          <span class="pareto-state">{{ paretoIntelTime ? 'On Frontier' : 'Dominated' }}</span>
        </div>
        <div class="pareto-item" :class="{ active: paretoCostTime }">
          <span class="pareto-title">Cost vs Time</span>
          <span class="pareto-state">{{ paretoCostTime ? 'On Frontier' : 'Dominated' }}</span>
        </div>
      </div>
    </section>

    <section v-if="sameProviderModels.length" class="section-block" aria-labelledby="provider-models-heading">
      <h2 id="provider-models-heading">Other {{ model.creator }} Models</h2>
      <div class="table-wrap">
        <table class="compare-table">
          <thead>
            <tr>
              <th>Model</th>
              <th>Weights</th>
              <th class="num">Intelligence</th>
              <th class="num">Cost per Task</th>
              <th class="num">Time per Task</th>
              <th>Release Date</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="m in sameProviderModels" :key="m.id">
              <td><NuxtLink :to="`/models/${m.slug}`" class="model-link">{{ m.name }}</NuxtLink></td>
              <td>{{ m.openWeights ? 'Open' : 'Proprietary' }}</td>
              <td class="num">{{ formatMetric(m.intelligence, 2) }}</td>
              <td class="num">{{ formatMetric(m.cost, 4, '$') }}</td>
              <td class="num">{{ formatMetric(m.timeSeconds / 60, 2, '', ' min') }}</td>
              <td>{{ formatReleaseDate(m.releaseDate) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <section class="section-block" aria-labelledby="peers-heading">
      <h2 id="peers-heading">Nearest Intelligence Peers</h2>
      <div class="table-wrap">
        <table class="compare-table">
          <thead>
            <tr>
              <th>Model</th>
              <th>Provider</th>
              <th>Weights</th>
              <th class="num">Intelligence</th>
              <th class="num">Cost per Task</th>
              <th class="num">Time per Task</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="m in nearestPeers" :key="m.id">
              <td><NuxtLink :to="`/models/${m.slug}`" class="model-link">{{ m.name }}</NuxtLink></td>
              <td>{{ m.creator }}</td>
              <td>{{ m.openWeights ? 'Open' : 'Proprietary' }}</td>
              <td class="num">{{ formatMetric(m.intelligence, 2) }}</td>
              <td class="num">{{ formatMetric(m.cost, 4, '$') }}</td>
              <td class="num">{{ formatMetric(m.timeSeconds / 60, 2, '', ' min') }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <footer class="model-footer">
      <p>
        Benchmark source: <a :href="SOURCE_URL" target="_blank" rel="noopener noreferrer">Artificial Analysis</a>.
        Snapshot updated <time :datetime="snapshotData.retrievedAt">{{ snapshotTimeLabel }}</time>.
      </p>
    </footer>
  </main>
</template>

<style scoped>
.model-page {
  max-width: 980px;
  margin: 0 auto;
  padding: 28px 20px 64px;
}
.breadcrumb {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--muted);
  margin-bottom: 18px;
}
.breadcrumb a {
  color: var(--accent);
  text-decoration: none;
}
.breadcrumb a:hover {
  text-decoration: underline;
}
.title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}
.model-header h1 {
  margin: 0;
  font-size: clamp(24px, 3.2vw, 34px);
  color: var(--heading);
  letter-spacing: -0.02em;
}
.subtitle {
  margin: 10px 0 18px;
  font-size: 14px;
  color: var(--muted);
  line-height: 1.6;
}
.subtitle strong {
  color: var(--text);
}
.cta-row {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}
.btn-primary,
.btn-secondary {
  display: inline-flex;
  align-items: center;
  padding: 9px 16px;
  border-radius: 8px;
  text-decoration: none;
  font-size: 14px;
  font-weight: 500;
}
.btn-primary {
  background: var(--accent);
  color: #ffffff;
}
.btn-primary:hover {
  opacity: 0.92;
}
.btn-secondary {
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text);
}
.btn-secondary:hover {
  border-color: var(--accent);
  color: var(--accent-text);
}
.badge {
  display: inline-block;
  padding: 3px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
}
.badge-open {
  background: var(--badge-open-bg);
  color: var(--badge-open-text);
}
.badge-prop {
  background: var(--badge-prop-bg);
  color: var(--badge-prop-text);
}
.metrics-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 14px;
  margin-top: 28px;
}
.metric-card {
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--surface);
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.metric-label {
  font-size: 12.5px;
  color: var(--muted);
}
.metric-value {
  font-size: 26px;
  color: var(--heading);
  font-variant-numeric: tabular-nums;
}
.metric-rank {
  font-size: 12px;
  color: var(--muted);
}
.section-block {
  margin-top: 36px;
}
.section-block h2 {
  margin: 0 0 14px;
  font-size: 19px;
  color: var(--heading);
}
.pareto-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
  gap: 12px;
}
.pareto-item {
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 12px 14px;
  background: var(--surface);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.pareto-item.active {
  border-color: var(--accent-border);
  background: var(--accent-bg);
}
.pareto-title {
  font-size: 12.5px;
  color: var(--muted);
}
.pareto-state {
  font-size: 14px;
  font-weight: 600;
  color: var(--heading);
}
.pareto-item.active .pareto-state {
  color: var(--accent-text);
}
.table-wrap {
  overflow-x: auto;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg);
}
.compare-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13.5px;
  font-variant-numeric: tabular-nums;
}
.compare-table th,
.compare-table td {
  padding: 10px 12px;
  text-align: left;
  border-bottom: 1px solid var(--border);
}
.compare-table tbody tr:last-child td {
  border-bottom: 0;
}
.compare-table th {
  background: var(--surface);
  color: var(--muted);
  font-size: 12px;
  font-weight: 600;
}
.num {
  text-align: right !important;
}
.model-link {
  color: var(--heading);
  text-decoration: none;
  font-weight: 500;
}
.model-link:hover {
  color: var(--accent);
  text-decoration: underline;
}
.model-footer {
  margin-top: 44px;
  padding-top: 18px;
  border-top: 1px solid var(--border);
  font-size: 13px;
  color: var(--muted);
}
.model-footer a {
  color: var(--accent);
  text-decoration: none;
}
.model-footer a:hover {
  text-decoration: underline;
}
</style>
