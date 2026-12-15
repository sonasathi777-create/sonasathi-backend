import { test } from 'node:test';
import assert from 'node:assert/strict';
import { imageManifest } from '../src/migrations/images.js';
import { loadFixture } from '../src/migrations/catalogue.js';

test('reviewed image manifest preserves every local source asset, owner folders and deterministic transfer keys', async () => {
  const a = await imageManifest(), b = await imageManifest();
  assert.equal(a.manifestHash, b.manifestHash);
  assert.equal(new Set(a.entries.map(e => e.seedKey)).size, a.entries.length);
  const { fixture } = await loadFixture();
  assert.ok(fixture.assets.every(asset => a.entries.some(entry => entry.sourceUrl === asset.path)));
  assert.ok(a.entries.filter(e => e.jewellerId).every(e => e.assetFolder.startsWith(`sonasathi/jewellers/${e.jewellerId}/`)));
  assert.ok(a.entries.filter(e => !e.local).every(e => new URL(e.sourceUrl).hostname === 'images.unsplash.com'));
  assert.equal(a.requiresPaidTransferApproval, true);
  await assert.rejects(imageManifest('../outside-folder'));
});
