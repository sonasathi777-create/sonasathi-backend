import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import sharp from 'sharp';
import { createApp } from '../src/create-app.js';
import { User, Product, MediaAsset, MediaLease, NotificationOutbox } from '../src/models.js';
import { hashPassword } from '../src/passwords.js';
import { createProvisioningService } from '../src/services/provisioning.js';
import { authorizeMediaTarget } from '../src/services/media.js';

const origin = 'http://localhost:3000';
let mongo, app, owner, other, customer, product, agent, otherAgent, customerAgent, uploads = 0;
const provider = {
  async ensureFolder() {},
  async upload(_path, { publicId, folder }) {
    uploads++;
    return { asset_id: `asset-${uploads}`, public_id: publicId, secure_url: `https://res.cloudinary.com/test/${uploads}.png`, asset_folder: folder, resource_type: 'image', format: 'png', width: 20, height: 20, bytes: 100, version: 1 };
  },
  async remove() { return { result: 'ok' }; },
};
before(async () => {
  mongo = await MongoMemoryServer.create({ binary: { version: '7.0.24' } });
  await mongoose.connect(mongo.getUri('media_test'));
  await Promise.all([User.createIndexes(), MediaAsset.createIndexes(), MediaLease.createIndexes(), NotificationOutbox.createIndexes()]);
  const passwordHash = await hashPassword('TestPassword123!');
  owner = await User.create({ name: 'Owner', email: 'owner@example.test', role: 'jeweller', passwordHash });
  other = await User.create({ name: 'Other', email: 'other@example.test', role: 'jeweller', passwordHash });
  customer = await User.create({ name: 'Customer', email: 'customer@example.test', role: 'customer', passwordHash });
  product = await Product.create({ name: 'Owned ring', category: 'Rings', actualPrice: 1000, jewellerId: owner._id });
  app = createApp({ origins: [origin], production: false }, { media: provider });
  async function login(user) { const a = request.agent(app); await a.post('/api/v1/auth/login').set('Origin', origin).send({ email: user.email, password: 'TestPassword123!' }).expect(200); return a; }
  agent = await login(owner); otherAgent = await login(other); customerAgent = await login(customer);
});
after(async () => { await mongoose.disconnect(); if (mongo) await mongo.stop(); });

test('validated multipart upload uses an immutable owner folder and persists Cloudinary metadata', async () => {
  const png = await sharp({ create: { width: 20, height: 20, channels: 3, background: '#d0a050' } }).png().toBuffer();
  const response = await agent.post(`/api/v1/manage/media/upload?kind=product&targetId=${product.id}`).set('Origin', origin).attach('images', png, { filename: 'ring.png', contentType: 'image/png' }).expect(201);
  const asset = response.body.data[0];
  assert.equal(asset.jewellerId, owner.id);
  assert.equal(asset.assetFolder, `sonasathi/jewellers/${owner.id}/products/${product.id}`);
  assert.ok(asset.publicId.startsWith(asset.assetFolder + '/'));
  assert.equal(asset.status, 'active');
  assert.equal((await Product.findById(product.id)).mediaAssetIds[0].toString(), asset.id);
  await otherAgent.get(`/api/v1/manage/media/${asset.id}`).expect(403);
  await otherAgent.patch(`/api/v1/manage/media/${asset.id}`).set('Origin', origin).send({ altText: 'Stolen' }).expect(403);
  await otherAgent.delete(`/api/v1/manage/media/${asset.id}`).set('Origin', origin).expect(403);
  assert.equal((await otherAgent.get('/api/v1/manage/media')).body.data.length, 0);
  await agent.delete(`/api/v1/manage/media/${asset.id}`).set('Origin', origin).expect(409);
});

test('invalid file bytes, SVG, arbitrary target fields, customers and cross-owner uploads are rejected before provider calls', async () => {
  const before = uploads;
  const url = `/api/v1/manage/media/upload?kind=product&targetId=${product.id}`;
  await agent.post(url).set('Origin', origin).attach('images', Buffer.from('not a PNG'), { filename: 'bad.png', contentType: 'image/png' }).expect(400);
  await agent.post(url).set('Origin', origin).attach('images', Buffer.from('<svg></svg>'), { filename: 'bad.svg', contentType: 'image/svg+xml' }).expect(400);
  await agent.post(url + '&folder=someone-else').set('Origin', origin).expect(400);
  await otherAgent.post(url).set('Origin', origin).expect(403);
  await customerAgent.post(url).set('Origin', origin).expect(403);
  assert.equal(uploads, before);
  await assert.rejects(authorizeMediaTarget(other, 'product', product.id), { status: 403 });
});

test('provisioning failure stays inactive; retry reuses folder and identity and enqueues onboarding once', async () => {
  const pending = await User.create({ name: 'New jeweller', email: 'new@example.test', role: 'jeweller', status: 'inactive', provisioningStatus: 'pending' });
  const folders = []; let failure = true, identityCalls = 0;
  const service = createProvisioningService({ media: { async ensureFolder(folder) { folders.push(folder); if (failure) throw new Error('Simulated provider outage'); } }, identity: { async ensureUser() { identityCalls++; return { id: 'user_provisioned' }; } } });
  await assert.rejects(service(pending.id, owner._id), { status: 502 });
  assert.equal((await User.findById(pending.id)).status, 'inactive');
  failure = false;
  const active = await service(pending.id, owner._id);
  assert.equal(active.status, 'active');
  assert.equal(active.clerkUserId, 'user_provisioned');
  await service(pending.id, owner._id);
  assert.equal(identityCalls, 1);
  assert.equal(new Set(folders).size, 1);
  assert.equal(await NotificationOutbox.countDocuments({ dedupeKey: `onboarding:${pending.id}:v1` }), 1);
});
