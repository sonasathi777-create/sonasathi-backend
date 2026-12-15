import mongoose from 'mongoose';
import { Product, Shop, User, VisitingHours, HolidayException, BookingSlot, Visit, NotificationOutbox } from '../models.js';
import { ApiError, assertOwner } from '../middleware.js';
import { calculatePrice } from './pricing.js';
import { effectiveGoldRate } from './gold-rates.js';

export const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const minutes = value => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
const hhmm = value => `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
export function validateIntervals(intervals) {
  const ordered = [...intervals].sort((a, b) => a.open.localeCompare(b.open));
  if (ordered.some((v, i) => v.open >= v.close || (i > 0 && ordered[i - 1].close > v.open))) throw new ApiError(400, 'Opening intervals must be ordered, nonempty and nonoverlapping');
}
export async function availability(shop, date, now = new Date(), session = null) {
  const hours = await VisitingHours.findOne({ shopId: shop._id }).session(session);
  if (!hours?.slotDuration || !hours.capacity || hours.leadTime === undefined || !hours.horizon) return { slots: [], configured: false };
  const midnight = new Date(`${date}T00:00:00+05:30`);
  if (!Number.isFinite(midnight.getTime()) || midnight > new Date(now.getTime() + hours.horizon * 86400000)) return { slots: [], configured: true };
  const special = await HolidayException.findOne({ shopId: shop._id, localDate: date }).session(session);
  const weekly = hours.week.find(d => d.day === weekdays[new Date(`${date}T12:00:00+05:30`).getUTCDay()]);
  const intervals = special ? special.closed ? [] : special.intervals : weekly?.closed ? [] : weekly?.intervals || [];
  const claims = await BookingSlot.find({ shopId: shop._id, start: { $gte: midnight, $lt: new Date(midnight.getTime() + 86400000) } }).session(session);
  const slots = [];
  for (const interval of intervals) {
    for (let minute = minutes(interval.open); minute + hours.slotDuration <= minutes(interval.close); minute += hours.slotDuration) {
      const time = hhmm(minute), start = new Date(`${date}T${time}:00+05:30`);
      if (start <= new Date(now.getTime() + hours.leadTime * 60000)) continue;
      const reserved = claims.find(c => c.start.getTime() === start.getTime())?.reserved || 0;
      if (reserved < hours.capacity) slots.push({ date, time, start: start.toISOString(), end: new Date(start.getTime() + hours.slotDuration * 60000).toISOString(), available: hours.capacity - reserved });
    }
  }
  return { slots, configured: true, timezone: 'Asia/Kolkata', cancellationLeadTime: hours.cancellationLeadTime, capacity: hours.capacity, version: hours.version };
}
export async function visibleShop(slug, { demoDataVisible = false } = {}) {
  const shop = await Shop.findOne({ slug, status: 'active', ...(demoDataVisible ? {} : { isDemo: { $ne: true } }) });
  if (!shop || !await User.exists({ _id: shop.jewellerId, role: 'jeweller', status: 'active', deletedAt: { $exists: false }, ...(demoDataVisible ? {} : { isDemo: { $ne: true } }) })) throw new ApiError(404, 'Shop not found');
  return shop;
}
async function transaction(work) {
  const session = await mongoose.startSession();
  try { return await session.withTransaction(() => work(session)); }
  catch (error) { if (error.code === 20 || error.codeName === 'IllegalOperation') throw new ApiError(503, 'Booking requires a MongoDB replica set'); throw error; }
  finally { await session.endSession(); }
}
export async function requestVisit(user, input, idempotencyKey) {
  if (!/^[a-zA-Z0-9_-]{8,100}$/.test(idempotencyKey || '')) throw new ApiError(400, 'A valid Idempotency-Key header is required');
  const duplicate = await Visit.findOne({ customerId: user._id, idempotencyKey });
  if (duplicate) {
    if (String(duplicate.productId) !== input.productId || duplicate.date !== input.date || duplicate.time !== input.time) throw new ApiError(409, 'Idempotency key was already used for another booking');
    return duplicate;
  }
  const product = await Product.findOne({ _id: input.productId, status: 'published', availability: { $ne: 'unavailable' }, isDemo: { $ne: true } });
  const candidates = product ? await Shop.find({ ...(product.shopId ? { _id: product.shopId } : {}), jewellerId: product.jewellerId }).limit(2) : [];
  const shop = candidates.length === 1 && candidates[0].status === 'active' && !candidates[0].isDemo ? candidates[0] : null;
  if (!shop) throw new ApiError(404, 'Product not found');
  await visibleShop(shop.slug);
  const current = await availability(shop, input.date), slot = current.slots.find(s => s.time === input.time);
  if (!slot) throw new ApiError(409, 'This visit slot is unavailable or not configured');
  const snapshot = calculatePrice(product, product.pricingMode === 'breakdown' ? await effectiveGoldRate(product.jewellerId, product.purity) : null);
  try { await BookingSlot.updateOne({ shopId: shop._id, start: new Date(slot.start) }, { $setOnInsert: { end: new Date(slot.end), capacity: current.capacity, reserved: 0 } }, { upsert: true, runValidators: true }); }
  catch (error) { if (error.code !== 11000) throw error; }
  return transaction(async session => {
    const repeated = await Visit.findOne({ customerId: user._id, idempotencyKey }).session(session);
    if (repeated) {
      if (String(repeated.productId) !== input.productId || repeated.date !== input.date || repeated.time !== input.time) throw new ApiError(409, 'Idempotency key was already used for another booking');
      return repeated;
    }
    const latest = await availability(shop, input.date, new Date(), session);
    if (!latest.slots.some(s => s.time === input.time && s.start === slot.start && s.end === slot.end)) throw new ApiError(409, 'Availability changed; choose a current slot');
    if (!await User.exists({ _id: product.jewellerId, status: 'active' }).session(session) || !await User.exists({ _id: user._id, status: 'active' }).session(session) || !await Product.exists({ _id: product._id, status: 'published', availability: { $ne: 'unavailable' } }).session(session) || !await Shop.exists({ _id: shop._id, status: 'active' }).session(session)) throw new ApiError(409, 'The product or account changed; refresh availability');
    const claim = await BookingSlot.findOneAndUpdate({ shopId: shop._id, start: new Date(slot.start), reserved: { $lt: latest.capacity } }, { $inc: { reserved: 1 }, $set: { capacity: latest.capacity, end: new Date(slot.end) } }, { session, returnDocument: 'after' });
    if (!claim) throw new ApiError(409, 'This visit slot was just reserved');
    const [visit] = await Visit.create([{ ...input, customerId: user._id, jewellerId: product.jewellerId, shopId: shop._id, slotStart: new Date(slot.start), slotEnd: new Date(slot.end), idempotencyKey, priceSnapshot: snapshot, status: 'New', history: [{ status: 'New', at: new Date(), actorId: user._id }] }], { session, ordered: true });
    await NotificationOutbox.create([{ dedupeKey: `visit-requested:${visit.id}:jeweller:v1`, eventType: 'visit.requested', recipientId: product.jewellerId, aggregateId: visit._id, templateVersion: 'v1', payload: { visitId: visit.id, productName: product.name, date: input.date, time: input.time } },
      { dedupeKey: `visit-requested:${visit.id}:customer:v1`, eventType: 'visit.requested', recipientId: user._id, aggregateId: visit._id, templateVersion: 'v1', payload: { visitId: visit.id, productName: product.name, date: input.date, time: input.time } }], { session, ordered: true });
    return visit;
  });
}
const transitions = { New: ['Contacted', 'Confirmed', 'Cancelled'], Contacted: ['Confirmed', 'Cancelled'], Confirmed: ['Visited', 'Cancelled'], Visited: ['Completed'], Completed: [], Cancelled: [] };
export async function transitionVisit(user, visitId, status, { reason = '', expectedVersion } = {}) {
  return transaction(async session => {
    const visit = await Visit.findById(visitId).session(session);
    if (!visit) throw new ApiError(404, 'Visit not found');
    if (user.role === 'customer') {
      if (String(visit.customerId) !== user.id || status !== 'Cancelled') throw new ApiError(403, 'You cannot change this visit');
      const hours = await VisitingHours.findOne({ shopId: visit.shopId }).session(session);
      if (hours?.cancellationLeadTime === undefined || !visit.slotStart || visit.slotStart <= new Date(Date.now() + hours.cancellationLeadTime * 60000)) throw new ApiError(409, 'This visit is no longer eligible for customer cancellation');
    } else assertOwner(user, visit.jewellerId);
    if (expectedVersion !== undefined && expectedVersion !== visit.statusVersion) throw new ApiError(409, 'Visit changed; refresh before updating');
    if (!transitions[visit.status]?.includes(status)) throw new ApiError(409, 'Invalid visit status transition');
    if (status === 'Cancelled' && visit.slotStart) {
      await BookingSlot.updateOne({ shopId: visit.shopId, start: visit.slotStart, reserved: { $gt: 0 } }, { $inc: { reserved: -1 } }, { session });
      visit.cancelledAt = new Date(); visit.cancellationReason = reason;
    }
    visit.status = status; visit.statusVersion++;
    visit.history.push({ status, at: new Date(), actorId: user._id });
    await visit.save({ session });
    await NotificationOutbox.create([{ dedupeKey: `visit-status:${visit.id}:${visit.statusVersion}:v1`, eventType: 'visit.updated', recipientId: visit.customerId, aggregateId: visit._id, templateVersion: 'v1', payload: { visitId: visit.id, status, date: visit.date, time: visit.time } }], { session, ordered: true });
    return visit;
  });
}
