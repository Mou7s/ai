import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  SITE_ORIGIN,
  VIEW_CONFIGS,
  VIEW_NAV_LIST,
  FAQ_ITEMS,
  formatUtcTimestamp,
  getCompleteModels,
  getIncompleteModels,
  getModelBySlug,
  computeFrontierHighlights,
  buildHomeJsonLd,
  buildModelMeta,
  buildModelBreadcrumbJsonLd
} from '../app/utils/seoData.js';

const snapshot = JSON.parse(readFileSync(new URL('../src/data.json', import.meta.url), 'utf8'));

test('formatUtcTimestamp formats ISO dates in explicit UTC', () => {
  assert.equal(formatUtcTimestamp('2026-11-04T05:39:11.952Z'), '2026-11-04 05:39 UTC');
  assert.equal(formatUtcTimestamp('invalid'), 'Unknown');
  assert.equal(formatUtcTimestamp(null), 'Unknown');
});

test('complete and incomplete models partition snapshot cleanly with unique slugs', () => {
  const complete = getCompleteModels(snapshot.models);
  const incomplete = getIncompleteModels(snapshot.models);
  assert.equal(complete.length + incomplete.length, snapshot.models.length);
  assert.ok(complete.length >= 80, `Expected 80+ complete models, got ${complete.length}`);
  const slugs = new Set(complete.map(m => m.slug));
  assert.equal(slugs.size, complete.length);
  for (const m of complete) {
    assert.equal(getModelBySlug(complete, m.slug)?.id, m.id);
  }
  assert.equal(getModelBySlug(complete, 'non-existent-model-slug'), null);
});

test('VIEW_CONFIGS follow URL contract and contain English-only copy', () => {
  const cjkRegex = /[\u4e00-\u9fff]/;
  assert.equal(VIEW_CONFIGS.home.canonical, `${SITE_ORIGIN}/`);
  for (const cfg of VIEW_NAV_LIST) {
    if (cfg.key !== 'home') {
      assert.ok(!cfg.canonical.endsWith('/'), `Subpage canonical must not end with slash: ${cfg.canonical}`);
    }
    assert.ok(!cjkRegex.test(cfg.title));
    assert.ok(!cjkRegex.test(cfg.description));
    assert.ok(!cjkRegex.test(cfg.h1));
    assert.ok(!cjkRegex.test(cfg.intro));
  }
  for (const faq of FAQ_ITEMS) {
    assert.ok(!cjkRegex.test(faq.question));
    assert.ok(!cjkRegex.test(faq.answer));
  }
});

test('computeFrontierHighlights returns non-empty Pareto sets', () => {
  const complete = getCompleteModels(snapshot.models);
  const h = computeFrontierHighlights(complete);
  assert.ok(h.pareto3d.length > 0);
  assert.ok(h.bestValue.length > 0);
  assert.ok(h.fastestSmart.length > 0);
  assert.ok(h.openWeightsFrontier.length > 0);
  assert.ok(h.openWeightsFrontier.every(m => m.openWeights));
});

test('buildHomeJsonLd produces valid WebApplication, Dataset, and FAQPage schemas', () => {
  const complete = getCompleteModels(snapshot.models);
  const schemas = buildHomeJsonLd(snapshot, complete.length);
  assert.equal(schemas.length, 3);
  assert.equal(schemas[0]['@type'], 'WebApplication');
  assert.ok(schemas[0].browserRequirements.includes('Canvas 2D'));
  assert.equal(schemas[1]['@type'], 'Dataset');
  assert.equal(schemas[1].isBasedOn, 'https://artificialanalysis.ai/models/');
  assert.equal(schemas[1].dateModified, snapshot.retrievedAt);
  assert.equal(schemas[2]['@type'], 'FAQPage');
  assert.equal(schemas[2].mainEntity.length, FAQ_ITEMS.length);
});

test('buildModelMeta and BreadcrumbList produce canonical URLs without trailing slash', () => {
  const complete = getCompleteModels(snapshot.models);
  const sample = complete[0];
  const meta = buildModelMeta(sample);
  assert.equal(meta.canonical, `${SITE_ORIGIN}/models/${sample.slug}`);
  assert.ok(meta.title.includes(sample.name));
  assert.ok(meta.description.includes(sample.creator));

  const crumb = buildModelBreadcrumbJsonLd(sample);
  assert.equal(crumb['@type'], 'BreadcrumbList');
  assert.equal(crumb.itemListElement.length, 2);
  assert.equal(crumb.itemListElement[1].item, `${SITE_ORIGIN}/models/${sample.slug}`);
});
