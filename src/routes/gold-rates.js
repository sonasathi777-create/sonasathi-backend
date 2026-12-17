import express from 'express';
import { z } from 'zod';
import { GoldRate, GoldRateOverride, GoldRateSchedule, GoldRateFetchRun, User, AuditLog } from '../models.js';
import { ApiError, assertOwner, roles } from '../middleware.js';
import { objectId, pageInput, productInput } from '../schemas.js';
import { calculatePrice, purities, scaled } from '../services/pricing.js';
import { effectiveGoldRate } from '../services/gold-rates.js';

export function goldRateRoutes(service) {
  const router = express.Router();
  router.get('/', async (_req, res) => {
    const rate = await GoldRate.findOne().sort({ providerAt: -1 });
    res.json({ data: rate ? { ...rate.toJSON(), stale: new Date() >= rate.staleAfter } : null });
  });
  router.get('/history', roles('admin'), async (req, res) => {
    const { page, limit } = pageInput.parse(req.query);
    res.json({ data: await GoldRateFetchRun.find().sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit), pagination: { page, limit, total: await GoldRateFetchRun.countDocuments() } });
  });
  router.post('/reference', roles('admin'), async (req, res) => {
    const body = z.object({ ratePerGram: z.number().positive().max(1e8), purity: z.enum(purities) }).strict().parse(req.body);
    const now = new Date();
    const rate = await GoldRate.create({ authority: 'manual', purity: body.purity, ratePaise: Number(scaled(body.ratePerGram)), providerAt: now, retrievedAt: now, effectiveAt: now, staleAfter: new Date(now.getTime() + 86400000), source: 'Administrator manual indicative reference', estimated: true });
    await AuditLog.create({ actorId: req.user._id, action: 'gold-rate.manual-reference', targetType: 'GoldRate', targetId: rate._id });
    res.status(201).json({ data: rate });
  });
  router.post('/refresh', roles('admin'), async (req, res) => {
    const key = req.get('Idempotency-Key');
    if (key && !/^[a-zA-Z0-9_-]{8,100}$/.test(key)) throw new ApiError(400, 'Invalid idempotency key');
    // A server time bucket caps provider usage even when the caller rotates keys.
    const executionKey = `manual:${Math.floor(Date.now() / 60000)}`;
    res.json({ data: await service.refresh(executionKey, req.user._id) });
  });
  router.get('/schedules', roles('admin'), async (_req, res) => res.json({ data: await GoldRateSchedule.findOne({ key: 'platform' }) }));
  router.put('/schedules', roles('admin'), async (req, res) => {
    const body = z.object({ times: z.array(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)).min(1).max(12).refine(v => new Set(v).size === v.length), enabled: z.boolean() }).strict().parse(req.body);
    res.json({ data: await GoldRateSchedule.findOneAndUpdate({ key: 'platform' }, { $set: { ...body, timezone: 'Asia/Kolkata', updatedBy: req.user._id }, $inc: { version: 1 } }, { upsert: true, runValidators: true, returnDocument: 'after' }) });
  });
  router.get('/overrides', async (req, res) => {
    const { page, limit, active } = pageInput.extend({ active: z.literal('true').optional() }).strict().parse(req.query);
    const query = req.user.role === 'admin' ? {} : { jewellerId: req.user._id };
    if (active) Object.assign(query, { status: 'active', expiresAt: { $gt: new Date() } });
    const data = await GoldRateOverride.find(query).sort({ startsAt: -1 }).skip((page - 1) * limit).limit(limit);
    res.json({ data: data.map(d => ({ ...d.toJSON(), expired: new Date() >= d.expiresAt })), pagination: { page, limit, total: await GoldRateOverride.countDocuments(query) } });
  });
  router.post('/overrides', async (req, res) => {
    const body = z.object({ jewellerId: objectId.optional(), purity: z.enum(purities), ratePerGram: z.number().positive().max(1e8) }).strict().parse(req.body);
    const jewellerId = req.user.role === 'admin' ? body.jewellerId : req.user.id;
    if (!jewellerId || !await User.exists({ _id: jewellerId, role: 'jeweller', status: 'active', isDemo: { $ne: true } })) throw new ApiError(400, 'Active jeweller required');
    const startsAt = new Date();
    res.status(201).json({ data: await GoldRateOverride.create({ jewellerId, purity: body.purity, ratePaise: Number(scaled(body.ratePerGram)), startsAt, expiresAt: new Date(startsAt.getTime() + 86400000), createdBy: req.user._id }) });
  });
  router.delete('/overrides/:id', async (req, res) => {
    const override = await GoldRateOverride.findById(objectId.parse(req.params.id));
    if (!override) throw new ApiError(404, 'Override not found');
    assertOwner(req.user, override.jewellerId); override.status = 'cancelled'; override.endedAt = new Date(); await override.save(); res.status(204).end();
  });
  return router;
}
export async function pricingPreview(req, res) {
  const body = productInput.extend({ jewellerId: objectId.optional() }).parse(req.body);
  const jewellerId = req.user.role === 'admin' ? body.jewellerId : req.user.id;
  if (!jewellerId) throw new ApiError(400, 'Jeweller required');
  const rate = body.pricingMode === 'breakdown' ? await effectiveGoldRate(jewellerId, body.purity) : null;
  res.json({ data: calculatePrice(body, rate) });
}
