import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createSign, createHmac } from 'node:crypto';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { createApp } from '../src/create-app.js';
import { User, WebhookEvent, Product, Shop } from '../src/models.js';
import { synchronizeIdentity, createIdentityResolver } from '../src/services/identity.js';
import { readConfig } from '../src/config.js';
import { hashPassword } from '../src/passwords.js';
import { verifyToken } from '@clerk/express';

const origin = 'http://localhost:5173';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const signingSecret = 'whsec_' + Buffer.from('isolated-test-webhook-secret-32-bytes').toString('base64');
const config = { origins: [origin], production: false, authProvider: 'clerk', clerk: {
  secretKey: 'sk_test_isolated', publishableKey: 'pk_test_' + Buffer.from('test.clerk.accounts.dev$').toString('base64'),
  signingSecret, authorizedParties: [origin], jwtKey: publicKey.export({ type: 'spki', format: 'pem' }),
} };
let mongo, app, owner, other;
function token(subject, override = {}) {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'isolated-key', cat: 'cl_B7d4PD111AAA' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sub: subject, sid: 'sess_isolated', iss: 'https://test.clerk.accounts.dev', azp: origin, iat: now, nbf: now - 1, exp: now + 300, ...override })).toString('base64url');
  const message = `${header}.${payload}`;
  return `${message}.${createSign('RSA-SHA256').update(message).sign(privateKey, 'base64url')}`;
}
const profile = (id, email, extra = {}) => ({ id, first_name: 'Customer', last_name: 'Example', updated_at: Date.now(), primary_email_address_id: 'email_primary', email_addresses: [{ id: 'email_primary', email_address: email, verification: { status: 'verified' } }], public_metadata: { role: 'admin' }, ...extra });
async function webhook(eventId, type, data, valid = true) {
  const body = JSON.stringify({ type, data, timestamp: data.updated_at || Date.now() });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', Buffer.from(signingSecret.slice(6), 'base64')).update(`${eventId}.${timestamp}.${body}`).digest('base64');
  return request(app).post('/api/v1/webhooks/clerk').set('Content-Type', 'application/json').set('svix-id', eventId).set('svix-timestamp', timestamp).set('svix-signature', `v1,${valid ? signature : 'invalid'}`).send(body);
}
before(async () => {
  mongo = await MongoMemoryServer.create({ binary: { version: '7.0.24' } });
  await mongoose.connect(mongo.getUri('identity_test'));
  await Promise.all([User.createIndexes(), WebhookEvent.createIndexes()]);
  owner = await User.create({ name: 'Owner', email: 'owner@example.test', clerkUserId: 'user_owner', role: 'jeweller' });
  other = await User.create({ name: 'Other', email: 'other@example.test', clerkUserId: 'user_other', role: 'jeweller' });
  await User.create({ name: 'Disabled', email: 'disabled@example.test', clerkUserId: 'user_disabled', status: 'inactive' });
  app = createApp(config);
});
after(async () => { await mongoose.disconnect(); if (mongo) await mongo.stop(); });

test('official Clerk SDK verifies local signed JWTs; invalid, expired and unauthorized-party sessions fail', async () => {
  await verifyToken(token(owner.clerkUserId), { jwtKey: config.clerk.jwtKey, authorizedParties: [origin] });
  const response = await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${token(owner.clerkUserId)}`).expect(200);
  assert.equal(response.body.data.id, owner.id);
  await request(app).get('/api/v1/manage/users').set('Authorization', `Bearer ${token(owner.clerkUserId)}`).expect(403);
  await request(app).get('/api/v1/auth/me').expect(401);
  await request(app).get('/api/v1/auth/me').set('Authorization', 'Bearer invalid').expect(401);
  await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${token(owner.clerkUserId, { exp: 1 })}`).expect(401);
  await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${token(owner.clerkUserId, { azp: 'https://untrusted.example' })}`).expect(401);
  await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${token('user_disabled')}`).expect(403);
  await request(app).post('/api/v1/auth/login').set('Origin', origin).send({ email: 'ignored', password: 'ignored' }).expect(410);
});

test('Clerk-authenticated resource writes enforce MongoDB ownership', async () => {
  await Shop.create({ jewellerId: owner.id, shopName: 'Test shop', slug: 'identity-shop' });
  const product = await Product.create({ jewellerId: owner.id, name: 'Owned ring', category: 'Rings', actualPrice: 1000 });
  await request(app).patch(`/api/v1/manage/products/${product.id}`).set('Origin', origin).set('Authorization', `Bearer ${token(other.clerkUserId)}`).send({ name: 'Stolen' }).expect(403);
});

test('first-login synchronization creates only customers and refuses email-only linking', async () => {
  const resolve = createIdentityResolver(async subject => profile(subject, 'new@example.test'));
  const customer = await resolve('user_customer');
  assert.equal(customer.role, 'customer');
  assert.equal(customer.emailVerified, true);
  assert.equal(customer.passwordHash, undefined);
  await assert.rejects(synchronizeIdentity(profile('user_impersonator', owner.email)), { status: 409 });
  assert.equal((await User.findById(owner.id)).clerkUserId, 'user_owner');
  const sdkFallback = createIdentityResolver(async id => ({ id, firstName: 'SDK', lastName: 'Customer', primaryEmailAddressId: 'email_sdk', emailAddresses: [{ id: 'email_sdk', emailAddress: 'sdk@example.test', verification: { status: 'verified' } }], updatedAt: new Date() }));
  assert.equal((await sdkFallback('user_sdk')).emailVerified, true);
});

test('verified webhooks work without browser Origin, reject forgery and deduplicate deliveries', async () => {
  const created = profile('user_hook', 'hook@example.test', { updated_at: 2000 });
  assert.equal((await webhook('evt_forged', 'user.created', created, false)).status, 400);
  assert.equal(await WebhookEvent.countDocuments({ eventId: 'evt_forged' }), 0);
  assert.equal((await webhook('evt_created', 'user.created', created)).status, 200);
  assert.equal((await webhook('evt_created', 'user.created', created)).body.data.duplicate, true);
  const user = await User.findOne({ clerkUserId: 'user_hook' });
  assert.equal(user.role, 'customer');
  assert.equal(await User.countDocuments({ clerkUserId: 'user_hook' }), 1);
  await webhook('evt_updated', 'user.updated', { ...created, first_name: 'Newest', updated_at: 4000 });
  await webhook('evt_older', 'user.updated', { ...created, first_name: 'Stale', updated_at: 3000 });
  assert.equal((await User.findById(user.id)).firstName, 'Newest');
  await webhook('evt_deleted', 'user.deleted', { id: 'user_hook', updated_at: 5000 });
  await webhook('evt_delayed_create', 'user.created', { ...created, updated_at: 1000 });
  assert.equal((await User.findById(user.id)).status, 'inactive');
  await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${token('user_hook')}`).expect(403);
});

test('deletion delivered before creation is a terminal tombstone; provider metadata cannot reassign roles', async () => {
  await webhook('evt_tombstone', 'user.deleted', { id: 'user_deleted_first', updated_at: 1000 });
  await webhook('evt_late_create', 'user.created', profile('user_deleted_first', 'deleted-first@example.test', { updated_at: 500 }));
  assert.equal(await User.countDocuments({ clerkUserId: 'user_deleted_first' }), 0);
  await webhook('evt_owner_metadata', 'user.updated', profile('user_owner', owner.email));
  assert.equal((await User.findById(owner.id)).role, 'jeweller');
});

test('production defaults to Clerk and rejects legacy mode', () => {
  const env = { NODE_ENV: 'production', MONGODB_URI: 'mongodb://127.0.0.1/test', ALLOWED_ORIGINS: origin };
  assert.throws(() => readConfig(env), /Clerk/);
  assert.throws(() => readConfig({ ...env, AUTH_PROVIDER: 'legacy' }), /Production requires/);
});

test('explicit production admin-password mode starts without Clerk and rechecks admin access', async () => {
  const api = createApp(readConfig({
    NODE_ENV: 'production', AUTH_PROVIDER: 'admin-password', MONGODB_URI: mongo.getUri('identity_test'),
    ALLOWED_ORIGINS: origin, CLOUDINARY_CLOUD_NAME: 'isolated', CLOUDINARY_API_KEY: 'isolated', CLOUDINARY_API_SECRET: 'isolated',
  }));
  await request(api).get('/api/v1/health').expect(200);
  const ready = await request(api).get('/api/v1/ready').expect(200);
  assert.equal(ready.body.data.adminPasswordEnabled, true);
  const credentials = { email: 'password-admin@example.test', password: 'IsolatedPassword91!' };
  const passwordHash = await hashPassword(credentials.password);
  const admin = await User.create({ name: 'Admin', email: credentials.email, role: 'admin', passwordHash });
  const login = (data, from = origin) => request(api).post('/api/v1/auth/login').set('Origin', from).send(data);
  await request(api).post('/api/v1/auth/register').set('Origin', origin).send(credentials).expect(403);
  await login(credentials, 'https://untrusted.example').expect(403);
  await login({ ...credentials, password: 'Incorrect91!' }).expect(401);
  for (const [i, attrs] of [{ role: 'customer' }, { role: 'jeweller' }, { clerkUserId: 'user_linked_admin' }, { isDemo: true }, { status: 'inactive' }].entries()) {
    const email = 'excluded-' + i + '@example.test';
    await User.create({ email, name: 'Excluded', role: 'admin', passwordHash, ...attrs });
    await login({ ...credentials, email }).expect(401);
  }
  const result = await login(credentials).expect(200);
  const cookie = result.headers['set-cookie'][0];
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.equal(result.body.data.passwordHash, undefined);
  const session = cookie.split(';')[0];
  const users = () => request(api).get('/api/v1/manage/users').set('Cookie', session);
  await users().expect(200);
  await User.updateOne({ _id: admin.id }, { role: 'customer' });
  await users().expect(401);
  await User.updateOne({ _id: admin.id }, { role: 'admin' });
  await request(api).post('/api/v1/auth/logout').set('Origin', origin).set('Cookie', session).expect(204);
  await users().expect(401);
});
