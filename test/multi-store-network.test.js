import { featureDemoShops } from '../src/migrations/featured-shops.js';
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { cataloguePhotos } from './helpers/catalogue-photos.js';
import mongoose from 'mongoose';
import { createHash } from 'node:crypto';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { readConfig } from '../src/config.js';
import { createApp } from '../src/create-app.js';
import { User, Shop, Product, Category, State, City, VisitingHours } from '../src/models.js';
import { hashPassword } from '../src/passwords.js';
import { importIndiaLocations } from '../src/services/locations.js';
import { buildDemoNetwork, insertDemoNetwork, allowMultipleShops, demoTarget, validateDemoRecords } from '../src/migrations/demo-network.js';

let mongo, app, admin, owner, other, customer, a, b, category;
const origin = 'http://localhost:3000';
before(async () => {
  mongo = await MongoMemoryReplSet.create({ binary: { version: '7.0.24' }, replSet: { count: 1 } });
  await mongoose.connect(mongo.getUri('multistore_test'));
  await Promise.all([User.init(), Shop.init(), Product.init(), Category.init(), State.init(), City.init()]);
  const passwordHash = await hashPassword('MultiStore123!');
  const users = await User.create(['admin','jeweller','jeweller','customer'].map((role, i) => ({ role, name: `User ${i}`, email: `user${i}@example.test`, passwordHash, emailVerified: true })));
  [, owner, other, customer] = users;
  app = createApp({ origins: [origin], production: false }); admin = request.agent(app);
  await admin.post('/api/v1/auth/login').set('Origin', origin).send({ email: users[0].email, password: 'MultiStore123!' }).expect(200);
  category = await Category.create({ name: 'Rings', slug: 'rings' });
  a = await Shop.create({ jewellerId: owner.id, shopName: 'Kolkata Branch', slug: 'kolkata-branch', state: 'West Bengal', city: 'Kolkata' });
  b = await Shop.create({ jewellerId: owner.id, shopName: 'Mumbai Branch', slug: 'mumbai-branch', state: 'Maharashtra', city: 'Mumbai' });
});
after(async () => { await mongoose.disconnect(); await mongo?.stop(); });

test('multiple stores require explicit product assignment and keep public collections/city filters separate', async () => {
  const input = { name: 'Branch Ring', category: category.name, actualPrice: 1000, jewellerId: owner.id, status: 'published' };
  await admin.post('/api/v1/manage/products').set('Origin', origin).send(input).expect(409);
  const first = (await admin.post('/api/v1/manage/products').set('Origin', origin).send({ ...input, shopId: a.id }).expect(201)).body.data;
  const second = (await admin.post('/api/v1/manage/products').set('Origin', origin).send({ ...input, shopId: b.id }).expect(201)).body.data;
  const listed = (await request(app).get('/api/v1/shops/kolkata-branch/products').expect(200)).body.data;
  assert.deepEqual(listed.map(p => p.id), [first.id]);
  const city = (await request(app).get('/api/v1/products?city=Mumbai').expect(200)).body.data;
  assert.deepEqual(city.map(p => p.id), [second.id]);
  await Shop.updateOne({ _id: a._id }, { $set: { status: 'inactive' } });
  await request(app).get(`/api/v1/products/${first.id}`).expect(404);
  await request(app).get('/api/v1/shops/kolkata-branch').expect(404);
  await request(app).get(`/api/v1/products/${second.id}`).expect(200);
  await Shop.updateOne({ _id: a._id }, { $set: { status: 'active' } });
});
test('legacy owner updates reject ambiguity and shop/product/hour ownership is enforced', async () => {
  await admin.put(`/api/v1/manage/shops/${owner.id}`).set('Origin', origin).send({ shopName: a.shopName, slug: a.slug, city: a.city }).expect(409);
  const agent = request.agent(app);
  await agent.post('/api/v1/auth/login').set('Origin', origin).send({ email: other.email, password: 'MultiStore123!' }).expect(200);
  await agent.patch(`/api/v1/manage/shops/by-id/${a.id}`).set('Origin', origin).send({ city: 'Changed' }).expect(403);
  await agent.post('/api/v1/manage/products').set('Origin', origin).send({ name: 'Ring', category: 'Rings', actualPrice: 100, shopId: a.id }).expect(400);
  await agent.get(`/api/v1/manage/visiting-hours?shopId=${a.id}`).expect(403);
  await admin.get(`/api/v1/manage/holiday-exceptions?jewellerId=${owner.id}`).expect(409);
});
test('booking uses the product branch and its hours rather than another store owned by the same jeweller', async () => {
  const week = ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'].map(day => ({ day, closed: false, intervals: [{ open: '10:00', close: '18:00' }] }));
  await VisitingHours.create({ shopId: b._id, jewellerId: owner._id, week, slotDuration: 30, capacity: 1, leadTime: 0, horizon: 30, cancellationLeadTime: 0 });
  const product = await Product.findOne({ shopId: b._id });
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + 2 * 86400000));
  const agent = request.agent(app);
  await agent.post('/api/v1/auth/login').set('Origin', origin).send({ email: customer.email, password: 'MultiStore123!' }).expect(200);
  const visit = await agent.post('/api/v1/visits').set('Origin', origin).set('Idempotency-Key', 'correct-branch-001').send({ productId: product.id, customerName: customer.name, email: customer.email, mobile: '9999999999', date, time: '11:00' }).expect(201);
  assert.equal(visit.body.data.shopId, b.id);
});
test('demo network is deterministic, complete, illustrated and repeatable without operator overwrite', async () => {
  await importIndiaLocations();
  const plan = await buildDemoNetwork();
  await validateDemoRecords(plan);
  assert.equal(plan.manifestHash, (await buildDemoNetwork()).manifestHash);
  assert.deepEqual(plan.counts, { User: 156, Shop: 312, Product: 3120, Category: 13 });
  assert.equal(plan.portraits, 156); assert.equal(plan.cityCoverage.length, 78);
  assert.ok(plan.records.User.every(u => u.isDemo && !u.passwordHash && !u.clerkUserId && u.email.endsWith('@example.invalid')));
  assert.ok(plan.records.Shop.every(s => plan.records.Product.filter(p => p.shopId.equals(s._id)).length === 10));
  const urls = new Map(plan.entries.map(e => [e.key, `https://res.cloudinary.com/test/image/upload/${e.key}.png`]));
  const first = await insertDemoNetwork(plan, urls, cataloguePhotos);
  assert.equal(first.inserted.User, 156); assert.equal(first.inserted.Shop, 312); assert.equal(first.inserted.Product, 3120);
  assert.equal((await featureDemoShops()).complete, 78);
  const legacy = plan.records.Shop.filter(s => s.featured).slice(0, 2);
  await Shop.collection.updateMany({ _id: { $in: legacy.map(s => s._id) } }, { $unset: { featured: 1 } });
  assert.equal((await featureDemoShops()).planned, 2);
  assert.equal((await featureDemoShops(true)).verified.complete, 78);
  assert.equal((await featureDemoShops(true)).planned, 0);
  assert.equal((await Shop.findById(a._id)).featured, false);
  const importedCategories = await Category.find({ source: 'demo-network-v1' }).lean();
  assert.ok(importedCategories.every(c => c.artwork?.startsWith('https://res.cloudinary.com/')));
  const bangles = importedCategories.find(c => c.name === 'Bangles');
  assert.equal(bangles.artwork, urls.get(plan.records.Product.find(p => p.category === 'Bangles').imageKeys[0]));
  const edited = plan.records.Product[0];
  await Product.updateOne({ _id: edited._id }, { $set: { name: 'Operator edit' } });
  const second = await insertDemoNetwork(plan, urls, cataloguePhotos);
  assert.equal(second.inserted.User, 0); assert.equal(second.inserted.Shop, 0); assert.equal(second.inserted.Product, 0);
  assert.equal((await Product.findById(edited._id)).name, 'Operator edit');
  const demoOwnerId = String(plan.records.User[0]._id);
  await admin.patch(`/api/v1/manage/users/${demoOwnerId}`).set('Origin', origin).send({ status: 'inactive' }).expect(200);
  await admin.patch(`/api/v1/manage/users/${demoOwnerId}`).set('Origin', origin).send({ status: 'active' }).expect(200);
  assert.equal((await request(app).get(`/api/v1/products/${edited._id}`)).status, 404);
  const hosted = {
    NODE_ENV: 'production', MONGODB_URI: mongo.getUri('multistore_test'), ALLOWED_ORIGINS: origin,
    CLERK_SECRET_KEY: 'sk_test_isolated', CLERK_WEBHOOK_SIGNING_SECRET: 'isolated',
    CLERK_PUBLISHABLE_KEY: 'pk_test_' + Buffer.from('test.clerk.accounts.dev$').toString('base64'),
    CLOUDINARY_CLOUD_NAME: 'isolated', CLOUDINARY_API_KEY: 'isolated', CLOUDINARY_API_SECRET: 'isolated',
  };
  const hidden = createApp(readConfig(hosted));
  await request(hidden).get('/api/v1/products/' + edited._id).expect(404);
  const noDemo = await request(hidden).get('/api/v1/catalogue?view=home').expect(200);
  assert.deepEqual(noDemo.body.data.featuredShops, []);
  const preview = createApp(readConfig({ ...hosted, DEMO_DATA_VISIBLE: 'true' }));
  const ready = await request(preview).get('/api/v1/ready').expect(200);
  assert.equal(ready.body.data.demoDataVisible, true);
  for (const view of ['home', 'listing', 'directory']) {
    const page = await request(preview).get('/api/v1/catalogue').query({ view, state: 'West Bengal', city: 'Kolkata' }).expect(200);
    assert.ok(page.body.data.storeCount > 0);
    if (view !== 'listing') assert.ok(page.body.data.shops.some(shop => shop.isDemo && shop.city === 'Kolkata'));
    if (view !== 'directory') assert.ok(page.body.data.products.some(product => product.isDemo && product.store.city === 'Kolkata'));
  }
  for (const [state, city] of [['West Bengal', 'Kolkata'], ['Maharashtra', 'Mumbai']]) {
    const { body } = await request(preview).get('/api/v1/catalogue').query({ view: 'home', state, city }).expect(200);
    const picks = body.data.featuredShops;
    assert.equal(picks.length, 2);
    assert.equal(new Set(picks.map(shop => shop.jewellerId)).size, 2);
    assert.ok(picks.every(shop => shop.city === city && shop.state === state && shop.featured));
  }
  const empty = await request(preview).get('/api/v1/catalogue?view=home&state=Maharashtra&city=Kolkata').expect(200);
  assert.deepEqual(empty.body.data.featuredShops, []);
  const demoApp = createApp({ origins: [origin], production: false, demoDataVisible: true });
  await request(demoApp).get(`/api/v1/products/${edited._id}`).expect(200);
  await Shop.updateOne({ _id: plan.records.Shop[0]._id }, { $set: { status: 'inactive' } });
  await request(demoApp).get(`/api/v1/products/${edited._id}`).expect(404);
});
test('demo importer cannot inherit application URI or use an unapproved target', () => {
  assert.throws(() => demoTarget({ MONGODB_URI: 'mongodb://localhost/test' }), /environment/);
  const env = { SEED_ENVIRONMENT: 'development', SEED_MONGODB_URI: 'mongodb://localhost:27017/test', DEMO_DATABASE_NAME: 'test' };
  assert.throws(() => demoTarget(env), /approval/);
  const approved = { ...env, APPROVED_DEMO_TARGET: createHash('sha256').update('localhost/test').digest('hex').slice(0,16) };
  assert.equal(demoTarget(approved).dbName, 'test');
  assert.throws(() => demoTarget({ ...approved, NODE_ENV: 'production' }), /environment/);
  assert.throws(() => demoTarget({ ...approved, DEMO_DATABASE_NAME: 'another' }), /differs/);
});
test('existing owner uniqueness is changed only after explicit approval', async () => {
  // A separate collection index simulation is unnecessary: the real owner constraint is tested on this isolated DB.
  await Shop.deleteMany({});
  await Shop.collection.createIndex({ jewellerId: 1 }, { unique: true, name: 'legacy_owner_unique' });
  await assert.rejects(allowMultipleShops(), /Explicit approval/);
  await allowMultipleShops({ approved: true });
  assert.ok(!(await Shop.collection.indexes()).some(i => i.unique && i.key.jewellerId));
});
