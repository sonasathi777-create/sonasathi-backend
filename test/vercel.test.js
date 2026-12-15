import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';

test('Vercel entry serves existing API paths through the managed proxy', async t => {
  const mongo = await MongoMemoryReplSet.create({ binary: { version: '7.0.24' }, replSet: { count: 1 } });
  t.after(async () => { await mongoose.disconnect(); await mongo.stop(); });
  Object.assign(process.env, {
    MONGODB_URI: mongo.getUri(), NODE_ENV: 'test', AUTH_PROVIDER: 'legacy',
    ALLOWED_ORIGINS: 'https://shop.example', EMAIL_ENABLED: 'false', GOLD_RATE_SCHEDULER_ENABLED: 'false',
  });
  const { default: app } = await import('../src/app.js');
  assert.equal(typeof app, 'function');
  assert.equal((await import('../index.js')).default, app);
  const api = request(app);
  const results = await Promise.all(['health', 'ready'].map(path =>
    api.get('/api/v1/' + path).set('X-Forwarded-For', '192.0.2.1').expect(200)));
  assert.equal(results[0].body.data.status, 'ok');
  assert.equal(results[1].body.data.ready, true);
  await api.post('/api/v1/auth/login').set('Origin', 'https://other.example').expect(403);
});
