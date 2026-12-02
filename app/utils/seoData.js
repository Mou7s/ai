import { canPlot, computeParetoIds, formatMetric, formatReleaseDate } from './chartFilters.js';

export const SITE_ORIGIN = 'https://ai.mou7s.com';
export const SITE_NAME = 'AI Model Benchmark';
export const OG_IMAGE_URL = `${SITE_ORIGIN}/og-image.png`;
export const SOURCE_URL = 'https://artificialanalysis.ai/models/';
export const METHODOLOGY_URL = 'https://artificialanalysis.ai/methodology';

export function formatUtcTimestamp(isoString) {
  if (!isoString) return 'Unknown';
  const date = new Date(isoString);
  if (!Number.isFinite(date.getTime())) return 'Unknown';
  const yyyy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const min = String(date.getUTCMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${min} UTC`;
}

export function getCompleteModels(models = []) {
  return models
    .filter(canPlot)
    .slice()
    .sort((a, b) => {
      if (b.intelligence !== a.intelligence) return b.intelligence - a.intelligence;
      if (a.cost !== b.cost) return a.cost - b.cost;
      return a.timeSeconds - b.timeSeconds;
    });
}

export function getIncompleteModels(models = []) {
  return models
    .filter(m => !canPlot(m))
    .slice()
    .sort((a, b) => {
      const da = a.releaseDate || '';
      const db = b.releaseDate || '';
      if (db !== da) return db.localeCompare(da);
      return (a.name || '').localeCompare(b.name || '');
    });
}

export function getModelBySlug(models = [], slug = '') {
  if (!slug) return null;
  return models.find(m => canPlot(m) && m.slug === slug) || null;
}

export function computeFrontierHighlights(completeModels = []) {
  const sortByIntel = list => list.slice().sort((a, b) => b.intelligence - a.intelligence || a.cost - b.cost);
  const pareto3dIds = computeParetoIds(completeModels, '4');
  const intelCostIds = computeParetoIds(completeModels, '3');
  const intelTimeIds = computeParetoIds(completeModels, '1');
  const openModels = completeModels.filter(m => m.openWeights);
  const openParetoIds = computeParetoIds(openModels, '4');

  return {
    pareto3dIds,
    intelCostIds,
    intelTimeIds,
    openParetoIds,
    pareto3d: sortByIntel(completeModels.filter(m => pareto3dIds.has(m.id))),
    bestValue: sortByIntel(completeModels.filter(m => intelCostIds.has(m.id))),
    fastestSmart: sortByIntel(completeModels.filter(m => intelTimeIds.has(m.id))),
    openWeightsFrontier: sortByIntel(openModels.filter(m => openParetoIds.has(m.id)))
  };
}

export const VIEW_CONFIGS = {
  home: {
    key: 'home',
    path: '/',
    navLabel: 'All Models (3D)',
    canonical: `${SITE_ORIGIN}/`,
    title: 'LLM Benchmark Chart: Intelligence, Cost & Time | Pareto 3D',
    description: 'Compare 86+ LLMs in an interactive 3D & 2D chart by Intelligence Index, Cost per Task (USD), and Time per Task. Filter Pareto frontier & open-weight models.',
    h1: 'Interactive LLM Benchmark: Intelligence, Cost & Time per Task',
    intro: 'Explore frontier and open-weight large language models across three practical dimensions: Intelligence Index, total Cost per Task (USD), and end-to-end Time per Task (minutes). Rotate the 3D chart above, switch to 2D planes, or filter the complete benchmark table below.',
    initialView: '4',
    initialPareto: false,
    initialWeights: 'all'
  },
  pareto: {
    key: 'pareto',
    path: '/pareto',
    navLabel: 'Pareto Frontier',
    canonical: `${SITE_ORIGIN}/pareto`,
    title: 'LLM Pareto Frontier: Non-Dominated AI Models | Intelligence, Cost & Speed',
    description: 'Explore the 3D and 2D Pareto frontier of LLMs—models not beaten on Intelligence Index, Cost per Task, and Time per Task simultaneously.',
    h1: 'LLM Pareto Frontier: Non-Dominated AI Models',
    intro: 'A model lies on the 3D Pareto frontier if no other model achieves higher intelligence while being simultaneously cheaper and faster per task. These non-dominated models represent the best trade-offs currently available.',
    initialView: '4',
    initialPareto: true,
    initialWeights: 'all'
  },
  'open-weights': {
    key: 'open-weights',
    path: '/open-weights',
    navLabel: 'Open-Weights',
    canonical: `${SITE_ORIGIN}/open-weights`,
    title: 'Open-Weights LLM Benchmark: Intelligence, Cost & Speed Chart',
    description: 'Compare open-weights AI models by Intelligence Index, Cost per Task (USD), and Time per Task in an interactive 3D chart and sortable table.',
    h1: 'Open-Weights LLM Benchmark: Intelligence, Cost & Time',
    intro: 'Compare open-weights language models—including DeepSeek, Qwen, Llama, GLM, and Mistral families—by Intelligence Index, Cost per Task, and Time per Task to evaluate self-hostable and open-weight API options.',
    initialView: '4',
    initialPareto: false,
    initialWeights: 'open'
  },
  'intelligence-vs-cost': {
    key: 'intelligence-vs-cost',
    path: '/intelligence-vs-cost',
    navLabel: 'Intelligence vs Cost',
    canonical: `${SITE_ORIGIN}/intelligence-vs-cost`,
    title: 'LLM Intelligence vs Cost per Task Chart | Best Value AI Models',
    description: 'Compare LLM Intelligence Index against total Cost per Task (USD) in an interactive 2D chart. Identify the highest-value AI models on the cost-efficiency frontier.',
    h1: 'LLM Intelligence vs Cost per Task',
    intro: 'Compare reasoning quality against total dollar cost per evaluation task. Unlike raw per-million-token pricing, Cost per Task accounts for output verbosity and hidden reasoning tokens.',
    initialView: '3',
    initialPareto: false,
    initialWeights: 'all'
  },
  'intelligence-vs-time': {
    key: 'intelligence-vs-time',
    path: '/intelligence-vs-time',
    navLabel: 'Intelligence vs Time',
    canonical: `${SITE_ORIGIN}/intelligence-vs-time`,
    title: 'LLM Intelligence vs Time per Task Chart | Fastest Smart AI Models',
    description: 'Compare LLM Intelligence Index against Time per Task (minutes) in an interactive 2D chart to find the fastest high-intelligence AI models.',
    h1: 'LLM Intelligence vs Time per Task',
    intro: 'Evaluate the speed-intelligence trade-off across LLMs. Time per Task measures total decoding duration required to complete the benchmark suite, capturing both throughput and reasoning verbosity.',
    initialView: '1',
    initialPareto: false,
    initialWeights: 'all'
  },
  'cost-vs-time': {
    key: 'cost-vs-time',
    path: '/cost-vs-time',
    navLabel: 'Cost vs Time',
    canonical: `${SITE_ORIGIN}/cost-vs-time`,
    title: 'LLM Cost vs Time per Task Chart | Fast & Cheap AI Models',
    description: 'Compare LLM Cost per Task (USD) against Time per Task (minutes) in an interactive 2D chart to find the cheapest and fastest AI models.',
    h1: 'LLM Cost vs Time per Task',
    intro: 'Compare total task cost against total completion time to identify the fastest and most economical LLMs for high-volume workflows, agents, and latency-sensitive applications.',
    initialView: '2',
    initialPareto: false,
    initialWeights: 'all'
  }
};

export const VIEW_NAV_LIST = [
  VIEW_CONFIGS.home,
  VIEW_CONFIGS.pareto,
  VIEW_CONFIGS['open-weights'],
  VIEW_CONFIGS['intelligence-vs-cost'],
  VIEW_CONFIGS['intelligence-vs-time'],
  VIEW_CONFIGS['cost-vs-time']
];

export const FAQ_ITEMS = [
  {
    question: 'What is the Intelligence Index?',
    answer: 'The Intelligence Index is a composite benchmark score published by Artificial Analysis that aggregates model performance across reasoning, coding, mathematics, and knowledge evaluations into a single comparable metric.'
  },
  {
    question: 'Why compare Cost per Task (USD) instead of price per 1M tokens?',
    answer: 'Per-token pricing can be misleading for reasoning models that generate thousands of hidden chain-of-thought tokens. Cost per Task measures the actual dollar cost to complete the full benchmark suite, reflecting both token price and output verbosity.'
  },
  {
    question: 'What does Time per Task measure?',
    answer: 'Time per Task reports the total decoding time (in minutes) needed to generate responses across the benchmark tasks, excluding time-to-first-token (TTFT) network overhead. Models with long reasoning chains take more time even at high tokens-per-second.'
  },
  {
    question: 'What is the LLM Pareto Frontier?',
    answer: 'A model is on the Pareto frontier if no other model is simultaneously better or equal on all active objectives (higher Intelligence Index, lower Cost per Task, and shorter Time per Task) and strictly better on at least one. Filtering to the Pareto frontier isolates the most efficient trade-offs.'
  },
  {
    question: 'Where does the benchmark data come from and how often is it updated?',
    answer: 'All model metrics are sourced from the public Artificial Analysis leaderboard (https://artificialanalysis.ai/models/). Automated scheduled refreshes update the dataset, and every page displays the exact UTC timestamp of the underlying data snapshot.'
  },
  {
    question: 'Does the interactive 3D chart require WebGL or a dedicated GPU?',
    answer: 'No. The 3D scatter chart and 2D orthographic plane views are rendered with a lightweight pure HTML5 Canvas 2D engine with Retina scaling, so it works smoothly across modern desktop and mobile browsers—including Safari and environments where WebGL is disabled.'
  }
];

export function buildHomeJsonLd(snapshot, completeCount, canonicalUrl = `${SITE_ORIGIN}/`) {
  const retrievedAt = snapshot?.retrievedAt || undefined;
  return [
    {
      '@context': 'https://schema.org',
      '@type': 'WebApplication',
      name: 'LLM Benchmark 3D Chart',
      url: canonicalUrl,
      applicationCategory: 'DeveloperApplication',
      operatingSystem: 'Any',
      browserRequirements: 'Requires JavaScript and HTML5 Canvas 2D (no WebGL required)',
      inLanguage: 'en',
      description: VIEW_CONFIGS.home.description,
      image: OG_IMAGE_URL,
      offers: {
        '@type': 'Offer',
        price: '0',
        priceCurrency: 'USD'
      }
    },
    {
      '@context': 'https://schema.org',
      '@type': 'Dataset',
      name: 'AI Model Benchmark Snapshot (Intelligence, Cost & Time per Task)',
      description: `Benchmark comparison dataset of ${completeCount} complete-metric LLMs with Intelligence Index, Cost per Task (USD), and Time per Task (seconds).`,
      url: canonicalUrl,
      isBasedOn: SOURCE_URL,
      dateModified: retrievedAt,
      inLanguage: 'en',
      creator: {
        '@type': 'Organization',
        name: 'Artificial Analysis',
        url: 'https://artificialanalysis.ai/'
      },
      variableMeasured: [
        'Intelligence Index',
        'Cost per Task (USD)',
        'Time per Task (seconds)'
      ]
    },
    {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: FAQ_ITEMS.map(item => ({
        '@type': 'Question',
        name: item.question,
        acceptedAnswer: {
          '@type': 'Answer',
          text: item.answer
        }
      }))
    }
  ];
}

export function buildModelMeta(model) {
  const intel = formatMetric(model.intelligence, 2);
  const cost = formatMetric(model.cost, 4, '$');
  const mins = formatMetric(typeof model.timeSeconds === 'number' ? model.timeSeconds / 60 : null, 2, '', ' min');
  const weights = model.openWeights ? 'Open-Weights' : 'Proprietary';
  const canonical = `${SITE_ORIGIN}/models/${model.slug}`;
  const title = `${model.name} Benchmark: Intelligence ${intel}, Cost ${cost}, Time ${mins} | AI Model Chart`;
  const description = `${model.name} by ${model.creator} (${weights}, released ${formatReleaseDate(model.releaseDate)}): Intelligence Index ${intel}, Cost per Task ${cost} USD, Time per Task ${mins}. Compare against peer LLMs in 3D.`;
  return { title, description, canonical, intel, cost, mins, weights };
}

export function buildModelBreadcrumbJsonLd(model) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      {
        '@type': 'ListItem',
        position: 1,
        name: 'LLM Benchmark Chart',
        item: `${SITE_ORIGIN}/`
      },
      {
        '@type': 'ListItem',
        position: 2,
        name: model.name,
        item: `${SITE_ORIGIN}/models/${model.slug}`
      }
    ]
  };
}
