import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { createApp } from '../src/create-app.js';
import { User, Shop, Product, Wishlist, Cart } from '../src/models.js';
import { MongoRateLimitStore, RateLimitBucket } from '../src/rate-limit-store.js';
import { hashPassword } from '../src/passwords.js';

let mongo, app, owner, customer, other, product, first, second;
const origin = 'http://localhost:5173';
before(async () => {
  mongo = await MongoMemoryServer.create({ binary: { version: '7.0.24' } });
  await mongoose.connect(mongo.getUri('collections_test'));
  await Promise.all([User.createIndexes(), Shop.createIndexes(), Wishlist.createIndexes(), Cart.createIndexes(), RateLimitBucket.createIndexes()]);
  const passwordHash = await hashPassword('TestPassword123!');
  owner = await User.create({ name: 'Owner', email: 'owner@example.test', role: 'jeweller', passwordHash });
  customer = await User.create({ name: 'Customer', email: 'customer@example.test', passwordHash });
  other = await User.create({ name: 'Other', email: 'other@example.test', passwordHash });
  await Shop.create({ jewellerId: owner.id, shopName: 'Gold House', slug: 'gold-house' });
  product = await Product.create({ jewellerId: owner.id, name: 'Ring', category: 'Rings', actualPrice: 1000, status: 'published' });
  app = createApp({ origins: [origin], production: false });
  async function login(user) { const agent = request.agent(app); await agent.post('/api/v1/auth/login').set('Origin', origin).send({ email: user.email, password: 'TestPassword123!' }).expect(200); return agent; }
  first = await login(customer); second = await login(other);
});
after(async () => { await mongoose.disconnect(); if (mongo) await mongo.stop(); });

test('shared rate-limit store atomically counts requests across API instances', async () => {
  const a = new MongoRateLimitStore('test'), b = new MongoRateLimitStore('test');
  a.init({ windowMs: 60000 }); b.init({ windowMs: 60000 });
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? a : b).increment('shared-client')));
  assert.deepEqual(results.map(r => r.totalHits).sort((x, y) => x - y), Array.from({ length: 20 }, (_, i) => i + 1));
  assert.ok(results.every(r => r.resetTime instanceof Date));
});

test('wishlist memberships are persisted and isolated; unavailable products reveal no private metadata', async () => {
  await first.post('/api/v1/wishlist').set('Origin', origin).send({ productId: product.id }).expect(201);
  await first.post(`/api/v1/wishlist/${product.id}`).set('Origin', origin).expect(201);
  assert.equal((await first.get('/api/v1/wishlist')).body.data.length, 1);
  assert.equal((await second.get('/api/v1/wishlist')).body.data.length, 0);
  await Product.updateOne({ _id: product._id }, { $set: { status: 'draft' } });
  assert.equal((await first.get('/api/v1/wishlist')).body.data[0].product, null);
  await Product.updateOne({ _id: product._id }, { $set: { status: 'published' } });
});

test('cart preserves quantities, rejects client prices and supports only the current customer', async () => {
  await first.post('/api/v1/cart/items').set('Origin', origin).send({ productId: product.id, quantity: 2, actualPrice: 1 }).expect(400);
  await first.post('/api/v1/cart/items').set('Origin', origin).send({ productId: product.id, quantity: 2 }).expect(201);
  await first.patch(`/api/v1/cart/items/${product.id}`).set('Origin', origin).send({ quantity: 3 }).expect(200);
  const response = await first.get('/api/v1/cart').expect(200);
  assert.equal(response.body.data.items[0].quantity, 3);
  assert.equal(response.body.data.items[0].product.actualPrice, 1000);
  assert.equal((await second.get('/api/v1/cart')).body.data.items.length, 0);
  await first.delete('/api/v1/cart').set('Origin', origin).expect(204);
  assert.equal((await first.get('/api/v1/cart')).body.data.items.length, 0);
});
