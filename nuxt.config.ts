import { readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const SITE_ORIGIN = 'https://ai.mou7s.com';
const DEFAULT_TITLE = 'LLM Benchmark Chart: Intelligence, Cost & Time | Pareto 3D';
const DEFAULT_DESCRIPTION = 'Compare 86+ LLMs in an interactive 3D & 2D chart by Intelligence Index, Cost per Task (USD), and Time per Task. Filter Pareto frontier & open-weight models.';
const OG_IMAGE_URL = `${SITE_ORIGIN}/og-image.png`;

const snapshot = JSON.parse(readFileSync(new URL('./src/data.json', import.meta.url), 'utf8'));
const completeModelRoutes = (snapshot.models || [])
  .filter(m =>
    typeof m.slug === 'string' && m.slug.length > 0 &&
    typeof m.intelligence === 'number' && Number.isFinite(m.intelligence) && m.intelligence >= 0 &&
    typeof m.cost === 'number' && Number.isFinite(m.cost) && m.cost >= 0 &&
    typeof m.timeSeconds === 'number' && Number.isFinite(m.timeSeconds) && m.timeSeconds >= 0
  )
  .map(m => `/models/${m.slug}`);

export default defineNuxtConfig({
  compatibilityDate: '2026-10-15',
  devtools: { enabled: false },
  // The production Worker is worker/index.mjs; Nuxt only generates static assets.
  nitro: {
    preset: 'static',
    cloudflare: { deployConfig: false },
    prerender: {
      crawlLinks: false,
      routes: [
        '/',
        '/pareto',
        '/open-weights',
        '/intelligence-vs-cost',
        '/intelligence-vs-time',
        '/cost-vs-time',
        '/embed',
        '/404',
        ...completeModelRoutes
      ]
    },
    hooks: {
      'prerender:done'(ctx) {
        // Ensure static /404.html is the SSR 404 page with noindex, nofollow (not Nuxt's SPA shell).
        const publicDir = join(process.cwd(), '.output', 'public');
        const rendered404 = join(publicDir, '404', 'index.html');
        const target404 = join(publicDir, '404.html');
        if (existsSync(rendered404)) {
          const html = readFileSync(rendered404, 'utf8')
            .replace(/<link[^>]+rel="canonical"[^>]*>/gi, '');
          writeFileSync(target404, html, 'utf8');
          rmSync(join(publicDir, '404'), { recursive: true, force: true });
        }
      }
    }
  },
  css: ['~/assets/main.css'],
  app: {
    head: {
      htmlAttrs: { lang: 'en' },
      title: DEFAULT_TITLE,
      meta: [
        { name: 'description', content: DEFAULT_DESCRIPTION },
        { name: 'theme-color', content: '#ffffff', media: '(prefers-color-scheme: light)' },
        { name: 'theme-color', content: '#101722', media: '(prefers-color-scheme: dark)' },
        { property: 'og:type', content: 'website' },
        { property: 'og:site_name', content: 'AI Model Benchmark' },
        { property: 'og:title', content: DEFAULT_TITLE },
        { property: 'og:description', content: DEFAULT_DESCRIPTION },
        { property: 'og:url', content: `${SITE_ORIGIN}/` },
        { property: 'og:image', content: OG_IMAGE_URL },
        { property: 'og:image:width', content: '1200' },
        { property: 'og:image:height', content: '630' },
        { property: 'og:image:alt', content: '3D LLM Benchmark Chart comparing Intelligence Index, Cost per Task, and Time per Task' },
        { property: 'og:locale', content: 'en_US' },
        { name: 'twitter:card', content: 'summary_large_image' },
        { name: 'twitter:title', content: DEFAULT_TITLE },
        { name: 'twitter:description', content: DEFAULT_DESCRIPTION },
        { name: 'twitter:image', content: OG_IMAGE_URL }
      ],
      link: [
        { rel: 'canonical', href: `${SITE_ORIGIN}/` },
        { rel: 'icon', href: '/favicon.ico', sizes: 'any' },
        { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' },
        { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' },
        { rel: 'manifest', href: '/site.webmanifest' }
      ]
    }
  }
});
