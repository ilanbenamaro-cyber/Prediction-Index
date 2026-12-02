// test/calibration-category.test.js — calibration config (owner-knob tripwire) + tag -> category.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG, categoryOfTags, ownerKnobs } from '../core/calibration/category.js';

test('categoryOfTags maps labels with precedence and case-insensitivity', () => {
  assert.deepEqual(categoryOfTags(['NBA', 'Sports']), { category: 'sports', matched: 'NBA' });
  assert.equal(categoryOfTags(['Politics', 'Elections']).category, 'politics');
  assert.equal(categoryOfTags(['Politics', 'Sports']).category, 'sports'); // precedence, not tag order
  assert.equal(categoryOfTags(['bitcoin']).category, 'crypto');
  assert.deepEqual(categoryOfTags([]), { category: 'other', matched: null });
  assert.deepEqual(categoryOfTags(undefined), { category: 'other', matched: null });
  assert.equal(categoryOfTags([{ label: 'Crypto', slug: 'crypto' }]).category, 'crypto');
  assert.equal(categoryOfTags(['Weather']).category, 'other');
  assert.equal(categoryOfTags(['Trade War', 'Politics']).category, 'finance_econ');
});

test('config constants equal the approved design (owner-only knobs)', () => {
  assert.equal(CONFIG.startDate, '2023-01-01T00:00:00Z');
  assert.equal(CONFIG.splitDate, '2025-07-01T00:00:00Z');
  assert.equal(CONFIG.minN, 200);
  assert.equal(CONFIG.historyMinVolume, 10000);
  assert.equal(CONFIG.openMinVolume, 10000);
  assert.equal(CONFIG.minHoursToEnd, 24);
  assert.equal(CONFIG.z, 1.96);
  assert.deepEqual(CONFIG.horizons.map((h) => [h.id, h.anchorDays]), [['H1', 2], ['H2', 7], ['H3', 30]]);
  assert.deepEqual(CONFIG.bands, [0, 0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95, 1]);
  assert.deepEqual(CONFIG.categories.map((c) => c.id), ['sports', 'crypto', 'finance_econ', 'politics', 'culture_tech']);
  assert.equal(CONFIG.prefilterMargin, 0.01);
  assert.equal(CONFIG.maxLevels, 10);
});

test('ownerKnobs changes when a tag list changes', () => {
  const a = JSON.stringify(ownerKnobs(CONFIG));
  const cfg2 = structuredClone(CONFIG);
  cfg2.categories[0].tags.push('Curling');
  assert.notEqual(JSON.stringify(ownerKnobs(cfg2)), a);
  assert.equal(categoryOfTags(['curling'], cfg2).category, 'sports');
});
