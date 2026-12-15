import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { User, Shop, Category, Product } from '../src/models.js';
import { previewBrowserImport, applyBrowserImport } from '../src/migrations/browser.js';

let mongo, owner, other;
before(async () => {
  mongo = await MongoMemoryServer.create({ binary: { version: '7.0.24' } });
  await mongoose.connect(mongo.getUri('browser_import_test'));
  await Promise.all([User.createIndexes(), Shop.createIndexes(), Product.createIndexes()]);
  owner = await User.create({ name: 'Owner', email: 'owner@example.test', clerkUserId: 'user_owner', role: 'jeweller' });
  other = await User.create({ name: 'Other', email: 'other@example.test', clerkUserId: 'user_other', role: 'jeweller' });
  await Shop.create({ jewellerId: owner.id, shopName: 'Gold house', slug: 'gold-house' });
  await Category.create({ name: 'Rings', active: true });
});
after(async () => { await mongoose.disconnect(); if (mongo) await mongo.stop(); });
const input = () => ({ sourceJewellerId: 'legacy-owner', products: [{ id: 'legacy-product', jewellerId: 'legacy-owner', name: 'Imported ring', category: 'Rings', actualPrice: 1000, role: 'admin', password: 'never-persist-this', images: ['https://untrusted.example/image.jpg'] }], images: [] });

test('browser imports require a reviewed scope/hash and preserve source records without privileged fields', async () => {
  const preview = await previewBrowserImport(owner, input());
  assert.equal(preview.report.validProducts, 1);
  assert.equal(await Product.countDocuments(), 0);
  await assert.rejects(applyBrowserImport(owner, input(), 'invalid-review-hash'), { status: 409 });
  const first = await applyBrowserImport(owner, input(), preview.report.sourceHash);
  assert.equal(first.inserted.length, 1);
  const product = await Product.findById(first.mapping[0].productId);
  assert.equal(product.status, 'draft'); assert.equal(product.isDemo, true);
  assert.equal(product.toObject().role, undefined); assert.equal(product.toObject().password, undefined);
  assert.deepEqual([...product.images], []);
  product.description = 'Preserve an operator edit'; await product.save();
  const second = await applyBrowserImport(owner, input(), preview.report.sourceHash);
  assert.equal(second.inserted.length, 0); assert.equal(second.skipped.length, 1);
  assert.equal((await Product.findById(product.id)).description, 'Preserve an operator edit');
});

test('another jeweller cannot select an arbitrary target owner or silently import unrelated source ownership', async () => {
  await assert.rejects(previewBrowserImport(other, { ...input(), targetJewellerId: owner.id }), { status: 409 });
  const preview = await previewBrowserImport(owner, { ...input(), sourceJewellerId: 'wrong-source-owner' });
  assert.equal(preview.report.validProducts, 0); assert.equal(preview.report.rejected.length, 1);
});
