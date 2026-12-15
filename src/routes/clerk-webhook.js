import express from 'express';
import { createHash } from 'node:crypto';
import { WebhookEvent } from '../models.js';
import { ApiError } from '../middleware.js';
import { synchronizeIdentity } from '../services/identity.js';

export function clerkWebhook(verify) {
  const router = express.Router();
  router.post('/', express.raw({ type: 'application/json', limit: '256kb' }), async (req, res) => {
    let event;
    try { event = await verify(req); } catch { throw new ApiError(400, 'Invalid webhook signature'); }
    const eventId = req.get('svix-id');
    if (!eventId || !event?.type || !event.data?.id) throw new ApiError(400, 'Invalid webhook event');
    const providerAt = new Date(event.data.updated_at || event.timestamp || Date.now());
    let record;
    try { record = await WebhookEvent.create({ provider: 'clerk', eventId, entityId: event.data.id, eventType: event.type, providerAt,
      payloadHash: createHash('sha256').update(req.body).digest('hex') }); }
    catch (error) {
      if (error.code !== 11000) throw error;
      record = await WebhookEvent.findOne({ provider: 'clerk', eventId });
      if (record?.status === 'succeeded') return res.json({ data: { received: true, duplicate: true } });
    }
    // Durable lease prevents concurrent duplicate handlers. Failures can be retried.
    const claimed = await WebhookEvent.findOneAndUpdate({ _id: record._id, status: { $ne: 'succeeded' }, $or: [{ leaseUntil: { $exists: false } }, { leaseUntil: { $lte: new Date() } }] },
      { $set: { status: 'processing', leaseUntil: new Date(Date.now() + 60_000) }, $inc: { attempts: 1 } }, { returnDocument: 'after' });
    if (!claimed) throw new ApiError(503, 'Webhook processing is in progress; retry later');
    try {
      if (['user.created', 'user.updated', 'user.deleted'].includes(event.type)) await synchronizeIdentity(event.data, { at: providerAt, deleted: event.type === 'user.deleted' });
      await WebhookEvent.updateOne({ _id: record._id }, { $set: { status: 'succeeded', processedAt: new Date() }, $unset: { leaseUntil: 1, lastError: 1 } });
      return res.json({ data: { received: true } });
    } catch (error) {
      await WebhookEvent.updateOne({ _id: record._id }, { $set: { status: 'failed', lastError: error.status === 409 ? 'Explicit identity linking required' : 'Identity synchronization failed' }, $unset: { leaseUntil: 1 } });
      throw error;
    }
  });
  return router;
}
