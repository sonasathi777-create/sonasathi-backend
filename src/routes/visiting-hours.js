import express from 'express';
import { z } from 'zod';
import { Shop, VisitingHours, HolidayException } from '../models.js';
import { objectId } from '../schemas.js';
import { ApiError, assertOwner } from '../middleware.js';
import { validateIntervals, weekdays } from '../services/bookings.js';

const interval = z.object({ open: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), close: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/) }).strict();
const hoursInput = z.object({ shopId: objectId.optional(), jewellerId: objectId.optional(), week: z.array(z.object({ day: z.enum(weekdays), closed: z.boolean(), intervals: z.array(interval).max(4) }).strict()).length(7).refine(v => new Set(v.map(d => d.day)).size === 7), slotDuration: z.number().int().min(5).max(240), capacity: z.number().int().min(1).max(100), leadTime: z.number().int().min(0).max(10080), horizon: z.number().int().min(1).max(365), cancellationLeadTime: z.number().int().min(0).max(10080) }).strict();
async function ownShop(req) {
  const shopId = req.body?.shopId || req.query.shopId;
  if (shopId) {
    const shop = await Shop.findById(objectId.parse(shopId));
    if (!shop) throw new ApiError(404, 'Shop not found');
    assertOwner(req.user, shop.jewellerId); return shop;
  }
  const owner = req.user.role === 'admin' ? objectId.parse(req.body?.jewellerId || req.query.jewellerId) : req.user.id;
  assertOwner(req.user, owner);
  const shops = await Shop.find({ jewellerId: owner }).limit(2);
  if (shops.length > 1) throw new ApiError(409, 'Select a specific shop');
  const shop = shops[0];
  if (!shop) throw new ApiError(404, 'Shop not found');
  return shop;
}
export function visitingHoursRoutes() {
  const router = express.Router();
  router.get('/visiting-hours', async (req, res) => {
    if (!req.query.jewellerId && !req.query.shopId) return res.json({ data: await VisitingHours.find(req.user.role === 'admin' ? {} : { jewellerId: req.user._id }).limit(1000) });
    const shop = await ownShop(req); res.json({ data: await VisitingHours.findOne({ shopId: shop._id }) });
  });
  router.put('/visiting-hours', async (req, res) => {
    const body = hoursInput.parse(req.body), shop = await ownShop(req);
    for (const day of body.week) { validateIntervals(day.intervals); if (day.closed && day.intervals.length) throw new ApiError(400, 'Closed days cannot have opening intervals'); }
    delete body.jewellerId; delete body.shopId;
    res.json({ data: await VisitingHours.findOneAndUpdate({ shopId: shop._id }, { $set: { ...body, jewellerId: shop.jewellerId, timezone: 'Asia/Kolkata' }, $inc: { version: 1 } }, { upsert: true, runValidators: true, returnDocument: 'after' }) });
  });
  router.get('/holiday-exceptions', async (req, res) => {
    if (!req.query.shopId && !req.query.jewellerId) return res.json({ data: await HolidayException.find(req.user.role === 'admin' ? {} : { jewellerId: req.user._id }).sort({ localDate: 1 }).limit(5000) });
    const shop = await ownShop(req); res.json({ data: await HolidayException.find({ shopId: shop._id }).sort({ localDate: 1 }).limit(366) });
  });
  router.post('/holiday-exceptions', async (req, res) => {
    const body = z.object({ shopId: objectId.optional(), jewellerId: objectId.optional(), localDate: z.iso.date(), label: z.string().max(200).optional(), closed: z.boolean(), intervals: z.array(interval).max(4) }).strict().parse(req.body);
    validateIntervals(body.intervals);
    if (body.closed && body.intervals.length) throw new ApiError(400, 'Closed holidays cannot have opening intervals');
    const shop = await ownShop(req); delete body.jewellerId; delete body.shopId;
    res.status(201).json({ data: await HolidayException.create({ ...body, shopId: shop._id, jewellerId: shop.jewellerId }) });
  });
  router.patch('/holiday-exceptions/:id', async (req, res) => {
    const body = z.object({ label: z.string().max(200).optional(), closed: z.boolean().optional(), intervals: z.array(interval).max(4).optional() }).strict().parse(req.body);
    const holiday = await HolidayException.findById(objectId.parse(req.params.id));
    if (!holiday) throw new ApiError(404, 'Holiday exception not found');
    assertOwner(req.user, holiday.jewellerId);
    Object.assign(holiday, body); validateIntervals(holiday.intervals);
    if (holiday.closed && holiday.intervals.length) throw new ApiError(400, 'Closed holidays cannot have intervals');
    await holiday.save(); res.json({ data: holiday });
  });
  router.delete('/holiday-exceptions/:id', async (req, res) => {
    const holiday = await HolidayException.findById(objectId.parse(req.params.id));
    if (!holiday) throw new ApiError(404, 'Holiday exception not found');
    assertOwner(req.user, holiday.jewellerId); await holiday.deleteOne(); res.status(204).end();
  });
  return router;
}
