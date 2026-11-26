<script setup>
import { ref } from 'vue';
import snapshotData from '../../src/data.json';
import {
  VIEW_CONFIGS,
  OG_IMAGE_URL,
  getCompleteModels,
  buildHomeJsonLd
} from '../utils/seoData';

const props = defineProps({
  viewKey: {
    type: String,
    default: 'home'
  }
});

const cfg = VIEW_CONFIGS[props.viewKey] || VIEW_CONFIGS.home;
const completeCount = getCompleteModels(snapshotData.models || []).length;
const jsonLdGraph = buildHomeJsonLd(snapshotData, completeCount, cfg.canonical);

useHead({
  title: cfg.title,
  meta: [
    { name: 'description', content: cfg.description },
    { property: 'og:title', content: cfg.title },
    { property: 'og:description', content: cfg.description },
    { property: 'og:url', content: cfg.canonical },
    { property: 'og:image', content: OG_IMAGE_URL },
    { name: 'twitter:title', content: cfg.title },
    { name: 'twitter:description', content: cfg.description },
    { name: 'twitter:image', content: OG_IMAGE_URL }
  ],
  link: [
    { rel: 'canonical', href: cfg.canonical }
  ],
  script: jsonLdGraph.map((schema, idx) => ({
    key: `ld-json-${idx}`,
    type: 'application/ld+json',
    innerHTML: JSON.stringify(schema)
  }))
});

const chartRef = ref(null);

function handleLocateModel(slug) {
  if (typeof window !== 'undefined') {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  chartRef.value?.locateModelBySlug?.(slug);
}
</script>

<template>
  <main>
    <div class="chart-hero">
      <ClientOnly>
        <ModelChart
          ref="chartRef"
          :initial-view="cfg.initialView"
          :initial-pareto="cfg.initialPareto"
          :initial-weights="cfg.initialWeights"
          :embed-mode="false"
          :show-scroll-cta="true"
        />
        <template #fallback>
          <div class="chart-ssr-placeholder" aria-hidden="true">
            <p>Loading interactive 3D LLM benchmark chart…</p>
          </div>
        </template>
      </ClientOnly>
    </div>

    <LeaderboardContent
      :heading="cfg.h1"
      :intro="cfg.intro"
      :active-route="cfg.path"
      :filter-pareto="cfg.initialPareto"
      :filter-weights="cfg.initialWeights"
      :pareto-view="cfg.initialView"
      @locate-model="handleLocateModel"
    />
  </main>
</template>

<style scoped>
.chart-ssr-placeholder {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--muted);
  font-size: 13px;
}
</style>
