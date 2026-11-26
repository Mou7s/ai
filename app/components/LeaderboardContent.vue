<script setup>
import { ref, computed, onMounted } from 'vue';
import snapshotData from '../../src/data.json';
import {
  canPlot,
  computeParetoIds,
  formatMetric,
  formatReleaseDate
} from '../utils/chartFilters';
import {
  VIEW_NAV_LIST,
  FAQ_ITEMS,
  SOURCE_URL,
  METHODOLOGY_URL,
  formatUtcTimestamp,
  getCompleteModels,
  getIncompleteModels,
  computeFrontierHighlights
} from '../utils/seoData';

const props = defineProps({
  heading: { type: String, required: true },
  intro: { type: String, required: true },
  activeRoute: { type: String, default: '/' },
  filterPareto: { type: Boolean, default: false },
  filterWeights: { type: String, default: 'all' },
  paretoView: { type: String, default: '4' }
});

const emit = defineEmits(['locate-model']);

const snapshot = ref(snapshotData);

onMounted(async () => {
  try {
    const res = await fetch('/api/data', { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return;
    const latest = await res.json();
    if (Array.isArray(latest?.models) && latest.models.length >= 100) {
      snapshot.value = latest;
    }
  } catch {
    // Keep SSR snapshot on network error.
  }
});

const formattedSnapshotTime = computed(() => formatUtcTimestamp(snapshot.value?.retrievedAt));
const completeModels = computed(() => getCompleteModels(snapshot.value?.models || []));
const incompleteModels = computed(() => getIncompleteModels(snapshot.value?.models || []));
const highlights = computed(() => computeFrontierHighlights(completeModels.value));

const tableQuery = ref('');
const tableWeights = ref(props.filterWeights);
const tableParetoOnly = ref(props.filterPareto);
const sortBy = ref('intelligence');
const sortDir = ref('desc');

function toggleSort(column) {
  if (sortBy.value === column) {
    sortDir.value = sortDir.value === 'asc' ? 'desc' : 'asc';
  } else {
    sortBy.value = column;
    sortDir.value = column === 'cost' || column === 'timeSeconds' || column === 'name' || column === 'creator' ? 'asc' : 'desc';
  }
}

const activeParetoIds = computed(() => {
  const pool = completeModels.value.filter(m => {
    if (tableWeights.value === 'open' && !m.openWeights) return false;
    if (tableWeights.value === 'proprietary' && m.openWeights) return false;
    return true;
  });
  return computeParetoIds(pool, props.paretoView);
});

const filteredTableModels = computed(() => {
  const q = tableQuery.value.trim().toLowerCase();
  let list = completeModels.value.filter(m => {
    if (tableWeights.value === 'open' && !m.openWeights) return false;
    if (tableWeights.value === 'proprietary' && m.openWeights) return false;
    if (tableParetoOnly.value && !activeParetoIds.value.has(m.id)) return false;
    if (q) {
      const hay = `${m.name} ${m.creator} ${m.slug || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const dir = sortDir.value === 'asc' ? 1 : -1;
  return list.slice().sort((a, b) => {
    const key = sortBy.value;
    if (key === 'name' || key === 'creator' || key === 'releaseDate') {
      return dir * String(a[key] || '').localeCompare(String(b[key] || ''));
    }
    if (key === 'openWeights') {
      return dir * (Number(Boolean(a.openWeights)) - Number(Boolean(b.openWeights)));
    }
    if (key === 'pareto') {
      return dir * (Number(highlights.value.pareto3dIds.has(a.id)) - Number(highlights.value.pareto3dIds.has(b.id)));
    }
    const va = typeof a[key] === 'number' ? a[key] : -Infinity;
    const vb = typeof b[key] === 'number' ? b[key] : -Infinity;
    return dir * (va - vb);
  });
});

function sortIndicator(column) {
  if (sortBy.value !== column) return '';
  return sortDir.value === 'asc' ? ' ↑' : ' ↓';
}
</script>

<template>
  <section id="leaderboard-content" class="content-shell" aria-label="LLM Benchmark Leaderboard and Methodology">
    <header class="content-header">
      <h1>{{ heading }}</h1>
      <p class="content-intro">{{ intro }}</p>
      <div class="meta-bar">
        <span class="meta-item">
          Data snapshot:
          <time :datetime="snapshot.retrievedAt">{{ formattedSnapshotTime }}</time>
        </span>
        <span class="meta-sep">·</span>
        <span class="meta-item">{{ completeModels.length }} complete-metric models plotted</span>
        <span class="meta-sep">·</span>
        <span class="meta-item">
          Source:
          <a :href="SOURCE_URL" target="_blank" rel="noopener noreferrer">Artificial Analysis</a>
        </span>
      </div>
      <nav class="view-pills" aria-label="Benchmark views">
        <NuxtLink
          v-for="item in VIEW_NAV_LIST"
          :key="item.key"
          :to="item.path"
          class="view-pill"
          :class="{ active: activeRoute === item.path }"
        >
          {{ item.navLabel }}
        </NuxtLink>
      </nav>
    </header>

    <section class="section-block" aria-labelledby="frontier-heading">
      <div class="section-head">
        <h2 id="frontier-heading">Pareto Frontier Highlights</h2>
        <p class="section-sub">Non-dominated models across Intelligence Index, Cost per Task, and Time per Task.</p>
      </div>
      <div class="frontier-grid">
        <article class="frontier-card">
          <h3>3D Pareto Frontier ({{ highlights.pareto3d.length }})</h3>
          <p class="card-desc">Best overall trade-offs across intelligence, cost, and speed.</p>
          <ul class="frontier-list">
            <li v-for="m in highlights.pareto3d.slice(0, 6)" :key="m.id">
              <div class="frontier-row">
                <NuxtLink :to="`/models/${m.slug}`" class="model-link">{{ m.name }}</NuxtLink>
                <button type="button" class="locate-chip" title="Locate in 3D chart" @click="emit('locate-model', m.slug)">3D</button>
              </div>
              <small>{{ m.creator }} · Intel {{ formatMetric(m.intelligence) }} · {{ formatMetric(m.cost, 4, '$') }} · {{ formatMetric(m.timeSeconds / 60, 2, '', 'm') }}</small>
            </li>
          </ul>
        </article>

        <article class="frontier-card">
          <h3>Best Intelligence vs Cost ({{ highlights.bestValue.length }})</h3>
          <p class="card-desc">Highest intelligence for every dollar spent per task.</p>
          <ul class="frontier-list">
            <li v-for="m in highlights.bestValue.slice(0, 6)" :key="m.id">
              <div class="frontier-row">
                <NuxtLink :to="`/models/${m.slug}`" class="model-link">{{ m.name }}</NuxtLink>
                <button type="button" class="locate-chip" title="Locate in 3D chart" @click="emit('locate-model', m.slug)">3D</button>
              </div>
              <small>{{ m.creator }} · Intel {{ formatMetric(m.intelligence) }} · {{ formatMetric(m.cost, 4, '$') }}</small>
            </li>
          </ul>
        </article>

        <article class="frontier-card">
          <h3>Fastest High-Intelligence ({{ highlights.fastestSmart.length }})</h3>
          <p class="card-desc">Pareto-optimal models for intelligence versus decoding time.</p>
          <ul class="frontier-list">
            <li v-for="m in highlights.fastestSmart.slice(0, 6)" :key="m.id">
              <div class="frontier-row">
                <NuxtLink :to="`/models/${m.slug}`" class="model-link">{{ m.name }}</NuxtLink>
                <button type="button" class="locate-chip" title="Locate in 3D chart" @click="emit('locate-model', m.slug)">3D</button>
              </div>
              <small>{{ m.creator }} · Intel {{ formatMetric(m.intelligence) }} · {{ formatMetric(m.timeSeconds / 60, 2, '', ' min') }}</small>
            </li>
          </ul>
        </article>

        <article class="frontier-card">
          <h3>Open-Weights Frontier ({{ highlights.openWeightsFrontier.length }})</h3>
          <p class="card-desc">Top non-dominated open-weights models in 3D.</p>
          <ul class="frontier-list">
            <li v-for="m in highlights.openWeightsFrontier.slice(0, 6)" :key="m.id">
              <div class="frontier-row">
                <NuxtLink :to="`/models/${m.slug}`" class="model-link">{{ m.name }}</NuxtLink>
                <button type="button" class="locate-chip" title="Locate in 3D chart" @click="emit('locate-model', m.slug)">3D</button>
              </div>
              <small>{{ m.creator }} · Intel {{ formatMetric(m.intelligence) }} · {{ formatMetric(m.cost, 4, '$') }} · {{ formatMetric(m.timeSeconds / 60, 2, '', 'm') }}</small>
            </li>
          </ul>
        </article>
      </div>
    </section>

    <section class="section-block" aria-labelledby="table-heading">
      <div class="section-head">
        <h2 id="table-heading">Complete-Metric LLM Benchmark Table</h2>
        <p class="section-sub">Showing {{ filteredTableModels.length }} of {{ completeModels.length }} models with full Intelligence, Cost, and Time measurements.</p>
      </div>

      <div class="table-controls">
        <input
          v-model="tableQuery"
          type="search"
          class="table-search"
          placeholder="Filter models or providers..."
          aria-label="Filter benchmark table"
        />
        <div class="filter-group" role="group" aria-label="Weights filter">
          <button type="button" class="filter-btn" :class="{ active: tableWeights === 'all' }" @click="tableWeights = 'all'">All</button>
          <button type="button" class="filter-btn" :class="{ active: tableWeights === 'open' }" @click="tableWeights = 'open'">Open-Weights</button>
          <button type="button" class="filter-btn" :class="{ active: tableWeights === 'proprietary' }" @click="tableWeights = 'proprietary'">Proprietary</button>
        </div>
        <button type="button" class="filter-btn" :class="{ active: tableParetoOnly }" @click="tableParetoOnly = !tableParetoOnly">
          Pareto Frontier Only
        </button>
      </div>

      <div class="table-wrap">
        <table class="benchmark-table">
          <thead>
            <tr>
              <th><button type="button" class="th-btn" @click="toggleSort('name')">Model{{ sortIndicator('name') }}</button></th>
              <th><button type="button" class="th-btn" @click="toggleSort('creator')">Provider{{ sortIndicator('creator') }}</button></th>
              <th><button type="button" class="th-btn" @click="toggleSort('openWeights')">Weights{{ sortIndicator('openWeights') }}</button></th>
              <th class="num"><button type="button" class="th-btn" @click="toggleSort('intelligence')">Intelligence Index{{ sortIndicator('intelligence') }}</button></th>
              <th class="num"><button type="button" class="th-btn" @click="toggleSort('cost')">Cost per Task (USD){{ sortIndicator('cost') }}</button></th>
              <th class="num"><button type="button" class="th-btn" @click="toggleSort('timeSeconds')">Time per Task (min){{ sortIndicator('timeSeconds') }}</button></th>
              <th><button type="button" class="th-btn" @click="toggleSort('pareto')">Pareto{{ sortIndicator('pareto') }}</button></th>
              <th><button type="button" class="th-btn" @click="toggleSort('releaseDate')">Release Date{{ sortIndicator('releaseDate') }}</button></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="m in filteredTableModels" :key="m.id">
              <td class="model-cell">
                <NuxtLink :to="`/models/${m.slug}`" class="model-link">{{ m.name }}</NuxtLink>
                <button type="button" class="locate-chip" :title="`Locate ${m.name} in 3D chart`" @click="emit('locate-model', m.slug)">3D</button>
              </td>
              <td>{{ m.creator }}</td>
              <td>
                <span class="badge" :class="m.openWeights ? 'badge-open' : 'badge-prop'">
                  {{ m.openWeights ? 'Open' : 'Proprietary' }}
                </span>
              </td>
              <td class="num">{{ formatMetric(m.intelligence, 2) }}</td>
              <td class="num">{{ formatMetric(m.cost, 4, '$') }}</td>
              <td class="num">{{ formatMetric(typeof m.timeSeconds === 'number' ? m.timeSeconds / 60 : null, 2) }}</td>
              <td>
                <span v-if="highlights.pareto3dIds.has(m.id)" class="badge badge-pareto">3D Frontier</span>
                <span v-else class="muted-dash">—</span>
              </td>
              <td class="nowrap">{{ formatReleaseDate(m.releaseDate) }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <details v-if="incompleteModels.length" class="incomplete-archive">
        <summary>
          Models missing one or more benchmark metrics ({{ incompleteModels.length }} archived models)
        </summary>
        <p class="archive-note">
          These models appear in the upstream leaderboard snapshot without all three measurements (Intelligence Index, Cost per Task, and Time per Task). Missing values are shown as <code>—</code>.
        </p>
        <div class="table-wrap">
          <table class="benchmark-table compact">
            <thead>
              <tr>
                <th>Model</th>
                <th>Provider</th>
                <th>Weights</th>
                <th class="num">Intelligence Index</th>
                <th class="num">Cost per Task (USD)</th>
                <th class="num">Time per Task (min)</th>
                <th>Release Date</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="m in incompleteModels" :key="m.id">
                <td>{{ m.name }}</td>
                <td>{{ m.creator }}</td>
                <td>{{ m.openWeights ? 'Open' : 'Proprietary' }}</td>
                <td class="num">{{ formatMetric(m.intelligence, 2) }}</td>
                <td class="num">{{ formatMetric(m.cost, 4, '$') }}</td>
                <td class="num">{{ formatMetric(typeof m.timeSeconds === 'number' ? m.timeSeconds / 60 : null, 2) }}</td>
                <td class="nowrap">{{ formatReleaseDate(m.releaseDate) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </details>
    </section>

    <section id="methodology-faq" class="section-block" aria-labelledby="faq-heading">
      <div class="section-head">
        <h2 id="faq-heading">Methodology &amp; FAQ</h2>
        <p class="section-sub">
          Metrics follow the
          <a :href="METHODOLOGY_URL" target="_blank" rel="noopener noreferrer">Artificial Analysis evaluation methodology</a>.
        </p>
      </div>
      <div class="faq-list">
        <article v-for="(item, idx) in FAQ_ITEMS" :key="idx" class="faq-item">
          <h3>{{ item.question }}</h3>
          <p>{{ item.answer }}</p>
        </article>
      </div>
    </section>

    <footer class="content-footer">
      <p>
        Data sourced from
        <a :href="SOURCE_URL" target="_blank" rel="noopener noreferrer">Artificial Analysis</a>.
        Snapshot updated <time :datetime="snapshot.retrievedAt">{{ formattedSnapshotTime }}</time>.
      </p>
    </footer>
  </section>
</template>

<style scoped>
.content-shell {
  max-width: 1180px;
  margin: 0 auto;
  padding: 48px 20px 72px;
  border-top: 1px solid var(--border);
}
.content-header h1 {
  margin: 0 0 12px;
  font-size: clamp(24px, 3vw, 34px);
  line-height: 1.2;
  color: var(--heading);
  letter-spacing: -0.02em;
}
.content-intro {
  margin: 0 0 16px;
  max-width: 78ch;
  font-size: 15px;
  line-height: 1.65;
  color: var(--text);
}
.meta-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  font-size: 13px;
  color: var(--muted);
  margin-bottom: 20px;
}
.meta-bar a {
  color: var(--accent);
  text-decoration: none;
}
.meta-bar a:hover {
  text-decoration: underline;
}
.view-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.view-pill {
  display: inline-flex;
  align-items: center;
  padding: 6px 13px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text);
  text-decoration: none;
  font-size: 13px;
  font-weight: 500;
  transition: border-color 0.15s ease, background 0.15s ease;
}
.view-pill:hover {
  border-color: var(--accent);
  color: var(--accent-text);
}
.view-pill.active {
  background: var(--accent-bg);
  border-color: var(--accent-border);
  color: var(--accent-text);
}
.section-block {
  margin-top: 44px;
}
.section-head h2 {
  margin: 0 0 6px;
  font-size: 21px;
  color: var(--heading);
}
.section-sub {
  margin: 0 0 18px;
  font-size: 14px;
  color: var(--muted);
}
.section-sub a {
  color: var(--accent);
  text-decoration: none;
}
.section-sub a:hover {
  text-decoration: underline;
}
.frontier-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(250px, 1fr));
  gap: 16px;
}
.frontier-card {
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--surface);
  padding: 16px;
}
.frontier-card h3 {
  margin: 0 0 4px;
  font-size: 15px;
  color: var(--heading);
}
.card-desc {
  margin: 0 0 12px;
  font-size: 12.5px;
  color: var(--muted);
}
.frontier-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.frontier-list li {
  padding-top: 8px;
  border-top: 1px solid var(--border);
}
.frontier-list li:first-child {
  padding-top: 0;
  border-top: 0;
}
.frontier-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.frontier-list small {
  display: block;
  margin-top: 2px;
  font-size: 11.5px;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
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
.locate-chip {
  flex-shrink: 0;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--muted);
  font: inherit;
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 5px;
  cursor: pointer;
}
.locate-chip:hover {
  border-color: var(--accent-border);
  background: var(--accent-bg);
  color: var(--accent-text);
}
.table-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-bottom: 14px;
}
.table-search {
  flex: 1 1 220px;
  max-width: 340px;
  padding: 8px 12px;
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  background: var(--bg);
  color: var(--text);
  font: inherit;
  font-size: 13.5px;
}
.filter-group {
  display: inline-flex;
  gap: 6px;
}
.filter-btn {
  padding: 7px 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface);
  color: var(--text);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.filter-btn:hover {
  border-color: var(--accent);
}
.filter-btn.active {
  background: var(--accent-bg);
  border-color: var(--accent-border);
  color: var(--accent-text);
  font-weight: 500;
}
.table-wrap {
  overflow-x: auto;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg);
}
.benchmark-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13.5px;
  font-variant-numeric: tabular-nums;
}
.benchmark-table th,
.benchmark-table td {
  padding: 10px 12px;
  text-align: left;
  border-bottom: 1px solid var(--border);
}
.benchmark-table tbody tr:last-child td {
  border-bottom: 0;
}
.benchmark-table tbody tr:hover {
  background: var(--surface-hover);
}
.benchmark-table th {
  background: var(--surface);
  color: var(--muted);
  font-weight: 600;
  font-size: 12px;
  white-space: nowrap;
}
.th-btn {
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  padding: 0;
  cursor: pointer;
}
.th-btn:hover {
  color: var(--heading);
}
.num {
  text-align: right !important;
}
.nowrap {
  white-space: nowrap;
}
.model-cell {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 200px;
}
.badge {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 500;
  white-space: nowrap;
}
.badge-open {
  background: var(--badge-open-bg);
  color: var(--badge-open-text);
}
.badge-prop {
  background: var(--badge-prop-bg);
  color: var(--badge-prop-text);
}
.badge-pareto {
  background: var(--badge-pareto-bg);
  color: var(--badge-pareto-text);
}
.muted-dash {
  color: var(--muted);
}
.incomplete-archive {
  margin-top: 20px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--surface);
  padding: 12px 16px;
}
.incomplete-archive summary {
  cursor: pointer;
  font-size: 14px;
  font-weight: 500;
  color: var(--heading);
}
.archive-note {
  margin: 10px 0 12px;
  font-size: 13px;
  color: var(--muted);
}
.benchmark-table.compact th,
.benchmark-table.compact td {
  padding: 7px 10px;
  font-size: 12.5px;
}
.faq-list {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
  gap: 16px;
}
.faq-item {
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 18px;
  background: var(--surface);
}
.faq-item h3 {
  margin: 0 0 8px;
  font-size: 15px;
  color: var(--heading);
}
.faq-item p {
  margin: 0;
  font-size: 13.5px;
  line-height: 1.6;
  color: var(--text);
}
.content-footer {
  margin-top: 48px;
  padding-top: 20px;
  border-top: 1px solid var(--border);
  font-size: 13px;
  color: var(--muted);
}
.content-footer a {
  color: var(--accent);
  text-decoration: none;
}
.content-footer a:hover {
  text-decoration: underline;
}
</style>
