import express from 'express';
import { createHash } from 'node:crypto';
import { NotificationOutbox, Notification, EmailLog, WebhookEvent } from '../models.js';
import { objectId, pageInput } from '../schemas.js';
import { ApiError, roles } from '../middleware.js';

export function resendWebhook(provider) {
  const router = express.Router();
  router.post('/', express.raw({ type: 'application/json', limit: '256kb' }), async (req, res) => {
    let event;
    try { event = await provider.verify(req.body.toString('utf8'), { id: req.get('svix-id'), timestamp: req.get('svix-timestamp'), signature: req.get('svix-signature') }); }
    catch { throw new ApiError(400, 'Invalid email webhook signature'); }
    const eventId = req.get('svix-id'), providerAt = new Date(event.created_at);
    if (!eventId || !event.data?.email_id || !Number.isFinite(providerAt.getTime())) throw new ApiError(400, 'Invalid email webhook event');
    let record;
    try { record = await WebhookEvent.create({ provider: 'resend', eventId, eventType: event.type, entityId: event.data.email_id, providerAt, payloadHash: createHash('sha256').update(req.body).digest('hex') }); }
    catch (error) {
      if (error.code !== 11000) throw error;
      record = await WebhookEvent.findOne({ provider: 'resend', eventId });
      if (record.status === 'succeeded') return res.json({ data: { received: true, duplicate: true } });
    }
    const deliveryStatuses = { 'email.sent': 'sent', 'email.delivered': 'delivered', 'email.delivery_delayed': 'delayed', 'email.bounced': 'bounced', 'email.complained': 'complained', 'email.failed': 'failed' };
    if (deliveryStatuses[event.type] && !await EmailLog.exists({ providerId: event.data.email_id })) throw new ApiError(503, 'Email correlation is not ready; retry delivery');
    if (deliveryStatuses[event.type]) await EmailLog.updateMany({ providerId: event.data.email_id, $or: [{ providerAt: { $lte: providerAt } }, { providerAt: { $exists: false } }] }, { $set: { status: deliveryStatuses[event.type], providerAt } });
    record.status = 'succeeded'; record.processedAt = new Date(); await record.save();
    res.json({ data: { received: true } });
  });
  return router;
}
export function notificationRoutes() {
  const router = express.Router();
  router.get('/', async (req, res) => {
    const { page, limit } = pageInput.parse(req.query), query = { recipientId: req.user._id };
    res.json({ data: await Notification.find(query).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit), pagination: { page, limit, total: await Notification.countDocuments(query) } });
  });
  router.patch('/:id', async (req, res) => {
    const data = await Notification.findOneAndUpdate({ _id: objectId.parse(req.params.id), recipientId: req.user._id }, { $set: { readAt: new Date() } }, { returnDocument: 'after' });
    if (!data) throw new ApiError(404, 'Notification not found'); res.json({ data });
  });
  return router;
}
export function notificationManagementRoutes() {
  const router = express.Router();
  router.use(roles('admin'));
  router.get('/', async (req, res) => {
    const { page, limit } = pageInput.parse(req.query);
    res.json({ data: await NotificationOutbox.find().sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit), pagination: { page, limit, total: await NotificationOutbox.countDocuments() } });
  });
  router.get('/:id', async (req, res) => {
    const item = await NotificationOutbox.findById(objectId.parse(req.params.id));
    if (!item) throw new ApiError(404, 'Notification not found');
    res.json({ data: { ...item.toJSON(), deliveries: await EmailLog.find({ outboxId: item._id }) } });
  });
  router.post('/:id/retry', async (req, res) => {
    const item = await NotificationOutbox.findById(objectId.parse(req.params.id));
    if (!item) throw new ApiError(404, 'Notification not found');
    if (!['failed', 'pending'].includes(item.status) || Date.now() - item.createdAt.getTime() >= 23 * 3600000) throw new ApiError(409, 'This send requires reconciliation or has already completed');
    item.nextAttemptAt = new Date(); await item.save(); res.json({ data: item });
  });
  return router;
}
