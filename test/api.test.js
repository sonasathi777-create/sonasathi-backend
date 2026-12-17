import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { createApp } from '../src/create-app.js';
import { User, Shop, Product, Session, VisitingHours, BookingSlot, Visit, NotificationOutbox, Category } from '../src/models.js';
import { hashPassword } from '../src/passwords.js';
const origin = 'http://localhost:3000';
let mongo, app, admin, jeweller, other, customer, owner;
const payload = { name: 'Gold ring', category: 'Rings', actualPrice: 20000, status: 'published' };
async function login(email) {
  const agent = request.agent(app);
  const response = await agent.post('/api/v1/auth/login').set('Origin', origin).send({ email, password: 'TestPassword123!' }).expect(200);
  assert.equal(response.body.data.passwordHash, undefined);
  assert.match(response.headers['set-cookie'][0], /HttpOnly/);
  return agent;
}
before(async () => {
  mongo = await MongoMemoryReplSet.create({ binary: { version: '7.0.24' }, replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await mongoose.connect(mongo.getUri());
  await Promise.all([User.init(), Session.init(), Shop.init()]);
  app = createApp({ origins: [origin], production: false });
  const passwordHash = await hashPassword('TestPassword123!');
  for (const role of ['admin', 'jeweller', 'customer']) await User.create({ name: role, email: `${role}@example.com`, passwordHash, role });
  await User.create({ name: 'Other', email: 'other@example.com', passwordHash, role: 'jeweller' });
  owner = await User.findOne({ role: 'jeweller' });
  await Category.create({ name: 'Rings', active: true });
  const shop = await Shop.create({ jewellerId: owner.id, shopName: 'Gold House', city: 'Kolkata', slug: 'gold-house' });
  await VisitingHours.create({ shopId: shop.id, jewellerId: owner.id, week: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map(day => ({ day, closed: false, intervals: [{ open: '10:00', close: '19:00' }] })), slotDuration: 30, capacity: 1, leadTime: 0, horizon: 365, cancellationLeadTime: 60 });
  await Promise.all([BookingSlot.createIndexes(), Visit.createIndexes(), NotificationOutbox.createIndexes()]);
  admin = await login('admin@example.com'); jeweller = await login('jeweller@example.com'); other = await login('other@example.com'); customer = await login('customer@example.com');
});
after(async () => { await mongoose.disconnect(); if (mongo) await mongo.stop(); });
test('authentication and role checks enforce access', async () => {
  await request(app).get('/api/v1/manage/users').expect(401);
  await customer.get('/api/v1/manage/products').expect(403);
  await jeweller.get('/api/v1/manage/users').expect(403);
  const users = await admin.get('/api/v1/manage/users').expect(200);
  assert.ok(users.body.data.every(user => !('passwordHash' in user)));
  await request(app).post('/api/v1/auth/register').set('Origin', origin).send({ name: 'Escalate', email: 'bad@example.com', password: 'TestPassword123!', role: 'admin' }).expect(400);
});
test('origin protection, validation and not-found return JSON errors', async () => {
  await admin.post('/api/v1/manage/categories').set('Origin', 'https://untrusted.example').send({ name: 'Rings' }).expect(403);
  await admin.post('/api/v1/manage/categories').send({ name: 'Rings' }).expect(403);
  const invalid = await jeweller.post('/api/v1/manage/products').set('Origin', origin).send({ ...payload, actualPrice: -1 }).expect(400);
  assert.ok(invalid.body.error.details);
  await request(app).get('/api/v1/products/invalid').expect(400);
  const missing = await request(app).get('/does-not-exist').expect(404);
  assert.ok(missing.body.error.requestId);
});
test('product ownership, publication and pagination', async () => {
  const created = await jeweller.post('/api/v1/manage/products').set('Origin', origin).send(payload).expect(201);
  const id = created.body.data.id;
  await jeweller.patch(`/api/v1/manage/products/${id}`).set('Origin', origin).send({ offerAmount: 500, images: ['https://example.com/ring.jpg'] }).expect(200);
  const summary = (await admin.get('/api/v1/manage/dashboard').expect(200)).body.data;
  assert.equal(summary.productsByJeweller[owner.id], 1);
  assert.equal(summary.images, 1);
  const options = await admin.get('/api/v1/manage/products').query({ q: 'GOLD', status: 'published', view: 'options', limit: 1 }).expect(200);
  assert.equal(options.body.data[0].id, id);
  assert.equal(options.body.data[0].description, undefined);
  assert.equal((await admin.get('/api/v1/manage/products').query({ q: '.*' }).expect(200)).body.pagination.total, 0);
  assert.equal((await admin.get('/api/v1/manage/products').query({ q: id.slice(-7) }).expect(200)).body.pagination.total, 1);
  assert.equal((await other.get('/api/v1/manage/products').query({ jewellerId: owner.id, view: 'options' }).expect(200)).body.pagination.total, 0);
  await admin.get('/api/v1/manage/products?status=invalid').expect(400);
  await jeweller.get('/api/v1/manage/categories?include=counts').expect(403);
  const categories = (await admin.get('/api/v1/manage/categories?include=counts').expect(200)).body.data;
  assert.equal(categories.find(category => category.name === 'Rings').productCount, 1);
  const profiles = (await admin.get('/api/v1/manage/users?role=jeweller&include=shops').expect(200)).body.data;
  assert.ok(profiles.every(user => user.role === 'jeweller' && !('passwordHash' in user)));
  assert.equal(profiles.find(user => user.id === owner.id).shops[0].shopName, 'Gold House');
  assert.equal(summary.jewellers, await User.countDocuments({ role: 'jeweller' }));
  assert.equal((await other.get('/api/v1/manage/dashboard').expect(200)).body.data.productsByJeweller, undefined);
  await other.patch(`/api/v1/manage/products/${id}`).set('Origin', origin).send({ name: 'Stolen' }).expect(403);
  await other.delete(`/api/v1/manage/products/${id}`).set('Origin', origin).expect(403);
  await jeweller.patch(`/api/v1/manage/products/${id}`).set('Origin', origin).send({ jewellerId: new mongoose.Types.ObjectId().toString() }).expect(400);
  const publicList = await request(app).get('/api/v1/products?city=Kolkata&limit=1').expect(200);
  assert.equal(publicList.body.data[0].id, id);
  assert.equal(publicList.body.pagination.limit, 1);
  await jeweller.patch(`/api/v1/manage/products/${id}`).set('Origin', origin).send({ status: 'draft' }).expect(200);
  const persisted = await Product.findById(id);
  assert.equal(persisted.offerAmount, 500);
  assert.deepEqual([...persisted.images], ['https://example.com/ring.jpg']);
  await request(app).get(`/api/v1/products/${id}`).expect(404);
});
test('visits derive owner from product and isolate customer and jeweller data', async () => {
  const product = await Product.create({ ...payload, jewellerId: owner.id });
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + 2 * 86400000));
  const created = await customer.post('/api/v1/visits').set('Origin', origin).set('Idempotency-Key', 'original-visit-test').send({ productId: product.id, customerName: 'Customer', mobile: '+919999999999', email: 'customer@example.com', date, time: '11:30' }).expect(201);
  assert.equal(created.body.data.jewellerId, owner.id);
  await other.patch(`/api/v1/manage/visits/${created.body.data.id}`).set('Origin', origin).send({ status: 'Confirmed' }).expect(403);
  await jeweller.patch(`/api/v1/manage/visits/${created.body.data.id}`).set('Origin', origin).send({ status: 'Confirmed' }).expect(200);
  assert.equal((await other.get('/api/v1/manage/visits')).body.data.length, 0);
  assert.equal((await customer.get('/api/v1/visits')).body.data.length, 1);
});
test('public catalogue limits previews, filters before paging and excludes hidden inventory', async () => {
  const shop = await Shop.findOne({ slug: 'gold-house' });
  const base = { ...payload, jewellerId: owner.id, shopId: shop.id, category: 'Test collection' };
  await Product.insertMany([
    ...Array.from({ length: 26 }, (_, i) => ({ ...base, name: 'Preview ' + i, offerAmount: i })),
    { ...base, name: 'Private', status: 'draft' },
    { ...base, name: 'Demo', isDemo: true },
  ]);
  const get = query => request(app).get('/api/v1/catalogue').query(query);
  const home = await get({ view: 'home', city: 'Kolkata' }).expect(200);
  assert.equal(home.body.data.products.length, 6);
  assert.equal(home.body.data.products[0].store.slug, shop.slug);
  assert.equal(home.body.data.shops.length, 1);
  const filters = { view: 'listing', category: base.category, sort: 'price-low' };
  const first = await get(filters).expect(200);
  assert.equal(first.body.pagination.total, 26);
  assert.equal(first.body.data.products.length, 24);
  assert.equal(first.body.data.products[0].offerAmount, 25);
  const last = await get({ ...filters, page: 2 }).expect(200);
  assert.equal(last.body.data.products.length, 2);
  assert.equal((await get({ ...filters, city: 'Mumbai' }).expect(200)).body.pagination.total, 0);
  assert.equal((await get({ view: 'directory', q: 'gold' }).expect(200)).body.data.products.length, 0);
  await get({ view: 'listing', page: -1 }).expect(400);
  await get({ view: 'listing', extra: 'unknown' }).expect(400);
});
test('logout revokes session and disabled accounts lose access immediately', async () => {
  const agent = await login('customer@example.com');
  await agent.post('/api/v1/auth/logout').set('Origin', origin).expect(204);
  await agent.get('/api/v1/auth/me').expect(401);
  await admin.patch(`/api/v1/manage/users/${owner.id}`).set('Origin', origin).send({ status: 'inactive' }).expect(200);
  await jeweller.get('/api/v1/manage/products').expect(401);
  const list = await request(app).get('/api/v1/products').expect(200);
  assert.equal(list.body.data.length, 0);
  const home = await request(app).get('/api/v1/catalogue?view=home').expect(200);
  assert.equal(home.body.data.products.length, 0);
  assert.equal(home.body.data.shops.length, 0);
});
