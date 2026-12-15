import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import express from 'express';
import request from 'supertest';
import { createHmac } from 'node:crypto';
import { User, NotificationOutbox, Notification, EmailLog, WebhookEvent } from '../src/models.js';
import { createNotificationWorker, notificationMessage } from '../src/services/notifications.js';
import { createResendProvider } from '../src/providers/resend.js';
import { resendWebhook } from '../src/routes/notifications.js';
import { errorHandler } from '../src/middleware.js';

let mongo, user;
before(async () => {
  mongo = await MongoMemoryServer.create({ binary: { version: '7.0.24' } });
  await mongoose.connect(mongo.getUri('notifications_test'));
  await Promise.all([User.createIndexes(), NotificationOutbox.createIndexes(), Notification.createIndexes(), WebhookEvent.createIndexes()]);
  user = await User.create({ name: 'Customer', email: 'customer@example.test', clerkUserId: 'user_mail', emailVerified: true });
});
after(async () => { await mongoose.disconnect(); if (mongo) await mongo.stop(); });
const options = { emailEnabled: true, production: false, testAllowlist: ['customer@example.test'], frontendUrl: 'https://customer.example.test', adminUrl: 'https://admin.example.test' };
async function enqueue(key) { return NotificationOutbox.create({ dedupeKey: key, eventType: 'visit.updated', recipientId: user.id, templateVersion: 'v1', payload: { status: 'Confirmed', date: '2027-01-01', time: '11:00' } }); }

test('concurrent workers send a durable event once and sanitize template content', async () => {
  await enqueue('concurrent-mail'); let sent = 0;
  const provider = { async send(_message, key) { assert.equal(key, 'concurrent-mail'); sent++; return { id: 'email_concurrent' }; } };
  const worker = createNotificationWorker(provider, options);
  await Promise.all([worker.processOne(), worker.processOne()]);
  assert.equal(sent, 1);
  assert.equal(await Notification.countDocuments({ eventKey: 'concurrent-mail' }), 1);
  assert.equal(await EmailLog.countDocuments({ providerId: 'email_concurrent' }), 1);
  assert.equal((await NotificationOutbox.findOne({ dedupeKey: 'concurrent-mail' })).status, 'succeeded');
  const message = notificationMessage({ eventType: 'jeweller.onboarded', payload: { name: '<script>bad</script>' } }, options);
  assert.ok(!message.html.includes('<script>'));
});

test('transient retries reuse the provider key; demo/unallowlisted recipients are suppressed', async () => {
  const job = await enqueue('retry-mail'); let count = 0; const keys = [];
  const worker = createNotificationWorker({ async send(_message, key) { keys.push(key); if (++count === 1) throw new Error('Timeout'); return { id: 'email_retry' }; } }, options);
  assert.equal((await worker.processOne()).failed, true);
  await NotificationOutbox.updateOne({ _id: job._id }, { $set: { nextAttemptAt: new Date() } });
  assert.equal((await worker.processOne()).sent, true);
  assert.deepEqual(keys, ['retry-mail', 'retry-mail']);
  await enqueue('not-allowlisted');
  const restricted = createNotificationWorker({ async send() { throw new Error('Must not send'); } }, { ...options, testAllowlist: [] });
  assert.equal((await restricted.processOne()).suppressed, true);
});

test('uncertain sends outside the provider idempotency window require reconciliation', async () => {
  const old = await enqueue('old-uncertain');
  await NotificationOutbox.collection.updateOne({ _id: old._id }, { $set: { attempts: 1, createdAt: new Date(Date.now() - 25 * 3600000) } });
  const worker = createNotificationWorker({ async send() { throw new Error('Must not send'); } }, options);
  assert.equal((await worker.processOne()).uncertain, true);
});

test('official Resend webhook verification rejects forgery, deduplicates events and ignores older status', async () => {
  const signingSecret = 'whsec_' + Buffer.from('isolated-resend-webhook-secret').toString('base64');
  const app = express(); app.use('/webhook', resendWebhook(createResendProvider({ RESEND_API_KEY: 're_test_isolated', RESEND_WEBHOOK_SECRET: signingSecret }))); app.use(errorHandler);
  async function send(id, type, created_at, valid = true) {
    const payload = JSON.stringify({ type, created_at, data: { email_id: 'email_concurrent' } }), timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac('sha256', Buffer.from(signingSecret.slice(6), 'base64')).update(`${id}.${timestamp}.${payload}`).digest('base64');
    return request(app).post('/webhook').set('Content-Type', 'application/json').set('svix-id', id).set('svix-timestamp', timestamp).set('svix-signature', `v1,${valid ? signature : 'invalid'}`).send(payload);
  }
  assert.equal((await send('evt_bad', 'email.delivered', '2026-12-14T05:00:00Z', false)).status, 400);
  assert.equal((await send('evt_delivery', 'email.delivered', '2026-12-14T05:00:00Z')).status, 200);
  assert.equal((await send('evt_delivery', 'email.delivered', '2026-12-14T05:00:00Z')).body.data.duplicate, true);
  await send('evt_old_sent', 'email.sent', '2026-12-14T04:00:00Z');
  assert.equal((await EmailLog.findOne({ providerId: 'email_concurrent' })).status, 'delivered');
});
