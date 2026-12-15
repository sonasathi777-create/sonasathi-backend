import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { User, Product, Shop, State, City, Category, Wishlist, GoldRate, WebhookEvent, NotificationOutbox } from '../src/models.js';
import { catalogueReport, applyCatalogue, verifyCatalogue, ensureSeedIndexes, validateSeedTarget } from '../src/migrations/runner.js';
import { stableId } from '../src/migrations/catalogue.js';

let mongo;
before(async () => {
  mongo = await MongoMemoryServer.create({ binary: { version: '7.0.24' } });
  await mongoose.connect(mongo.getUri('catalogue_migration_test'));
  await ensureSeedIndexes();
  await Promise.all([Wishlist.createIndexes(), GoldRate.createIndexes(), WebhookEvent.createIndexes(), NotificationOutbox.createIndexes()]);
});
after(async () => { await mongoose.disconnect(); if (mongo) await mongo.stop(); });

test('source dry run is complete, deterministic and never writes or provisions identities', async () => {
  const a = await catalogueReport(), b = await catalogueReport();
  assert.equal(a.report.sourceHash, b.report.sourceHash);
  assert.deepEqual(a.records, b.records);
  assert.deepEqual(a.report.planned, { State: 36, City: 78, Category: 13, User: 162, Shop: 162, Product: 2108, VisitingHours: 2, Visit: 0 });
  assert.equal(a.records.State.filter(s => s.kind === 'state').length, 28);
  assert.equal(a.records.State.filter(s => s.kind === 'unionTerritory').length, 8);
  assert.equal(a.report.quarantined.length, 7);
  assert.equal(a.report.quarantined.filter(q => q.reason.includes('mismatch')).length, 3);
  assert.deepEqual(a.report.failed, []);
  assert.deepEqual(a.report.missingImages, []);
  assert.ok(a.records.User.every(u => u.status === 'inactive' && u.isDemo && !u.passwordHash && !u.clerkUserId));
  assert.equal(await Product.countDocuments(), 0);
});

test('two seed executions preserve existing real data and do not duplicate or overwrite imported records', async () => {
  const real = await User.create({ name: 'Existing operator', email: 'operator@example.test', role: 'admin', passwordHash: 'legacy-hash-preserved' });
  const first = await applyCatalogue();
  assert.equal(first.inserted.Product, 2108);
  assert.equal(first.status, 'needs-review');
  const imported = await Product.findOne({ source: 'storefront', legacyId: '1' });
  imported.description = 'Operator edit must survive reruns'; await imported.save();
  const second = await applyCatalogue();
  assert.deepEqual(second.inserted, {});
  assert.equal(second.skipped.Product, 2108);
  assert.equal(await User.countDocuments(), 163);
  assert.equal(await Shop.countDocuments(), 162);
  assert.equal(await State.countDocuments(), 36);
  assert.equal(await City.countDocuments(), 78);
  assert.equal(await Category.countDocuments(), 13);
  assert.equal((await Product.findById(imported.id)).description, 'Operator edit must survive reruns');
  assert.equal((await User.findById(real.id).select('+passwordHash')).passwordHash, 'legacy-hash-preserved');
  const verification = await verifyCatalogue();
  assert.deepEqual(verification.missingRecords, []);
  assert.deepEqual(verification.invalidRelationships, []);
  assert.equal(verification.migrated.Product, 2108);
});

test('migration refuses an unrelated document at a deterministic ID', async () => {
  const target = await User.findOne({ source: 'storefront' });
  const savedKey = target.seedKey;
  await User.updateOne({ _id: target._id }, { $unset: { seedKey: 1, source: 1 } });
  await assert.rejects(applyCatalogue({ group: 'jewellers' }), /identity collision/);
  assert.equal((await User.findById(target.id)).seedKey, undefined);
  await User.updateOne({ _id: target._id }, { $set: { seedKey: savedKey, source: 'storefront' } });
});

test('new identities, migrations and customer memberships have database-enforced uniqueness', async () => {
  const customer = await User.create({ name: 'Clerk customer', email: 'clerk@example.test', clerkUserId: 'user_unique', role: 'customer' });
  await assert.rejects(User.create({ name: 'Duplicate', email: 'other@example.test', clerkUserId: 'user_unique' }), { code: 11000 });
  const product = await Product.findOne();
  await Wishlist.create({ customerId: customer.id, productId: product.id });
  await assert.rejects(Wishlist.create({ customerId: customer.id, productId: product.id }), { code: 11000 });
  await assert.rejects(new GoldRate({ authority: 'ibja', purity: '24K', ratePaise: 1.2, providerAt: new Date(), retrievedAt: new Date(), effectiveAt: new Date(), source: 'test', staleAfter: new Date() }).validate(), { name: 'ValidationError' });
  const unknown = new User({ name: 'No credentials', email: 'missing@example.test' });
  await assert.rejects(unknown.validate(), { name: 'ValidationError' });
  assert.equal(stableId('same').toString(), stableId('same').toString());
});

test('seed target cannot fall back to application database or production', () => {
  assert.throws(() => validateSeedTarget({ NODE_ENV: 'production', SEED_ENVIRONMENT: 'development' }));
  assert.throws(() => validateSeedTarget({ SEED_ENVIRONMENT: 'test', MONGODB_URI: 'mongodb://localhost/real_production' }));
  assert.throws(() => validateSeedTarget({ SEED_ENVIRONMENT: 'test', SEED_MONGODB_URI: 'mongodb://localhost/production', SEED_DATABASE_NAME: 'production' }));
  assert.equal(validateSeedTarget({ SEED_ENVIRONMENT: 'test', SEED_MONGODB_URI: 'mongodb://localhost/migration_test', SEED_DATABASE_NAME: 'migration_test' }), 'mongodb://localhost/migration_test');
});
