import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { cataloguePhotos } from './helpers/catalogue-photos.js';
import { jewelleryPhotographs, planJewelleryPhotoRepair } from '../src/migrations/jewellery-photos.js';

test('existing real photography covers every jewellery category without vector placeholders', async () => {
  const photos = await cataloguePhotos();
  if (existsSync(new URL('../../frontend/', import.meta.url))) {
    assert.deepEqual(await jewelleryPhotographs(), photos);
  }
  assert.equal(photos.length, 50);
  assert.equal(new Set(photos.map(p => p.category)).size, 13);
  assert.ok(photos.every(p => p.photos.length === 2 && p.photos.every(image => /\.(jpg|png|webp)$/i.test(image.path) && image.hash.length === 64)));
});
test('repair chooses matching category photos, preserves photographs and excludes real records', async () => {
  const photos = await cataloguePhotos();
  const assets = photos.flatMap(p => p.photos.map(photo => ({ hash: photo.hash, secureUrl: `https://res.cloudinary.com/test/${photo.hash}.jpg`, format: 'jpg', status: 'active' })));
  assets.push({ hash: 'vector', secureUrl: 'https://res.cloudinary.com/test/category.svg', format: 'svg', status: 'active' });
  const products = [...new Set(photos.map(p => p.category))].map((category, i) => ({ _id: String(i), category, images: [assets.at(-1).secureUrl], source: 'demo-network-v1', isDemo: true }));
  products.push({ _id: 'real', category: 'Rings', images: [assets.at(-1).secureUrl], isDemo: false });
  products.push({ _id: 'already-photo', category: 'Rings', images: [assets[0].secureUrl], source: 'demo-network-v1', isDemo: true });
  const result = planJewelleryPhotoRepair(products, [], assets, photos);
  assert.equal(result.productChanges.length, 13);
  assert.equal(result.uploadsRequired, 0);
  for (const change of result.productChanges) {
    assert.equal(photos.find(p => p.sourceRef === change.photoSourceRef).category, change.category);
    assert.equal(change.after.length, 2);
    assert.ok(change.after.every(url => !url.endsWith('.svg')));
  }
  assert.throws(() => planJewelleryPhotoRepair([{ _id: 'missing', category: 'Unknown', images: [], source: 'demo-network-v1', isDemo: true }], [], assets, photos), /No existing jewellery/);
});
