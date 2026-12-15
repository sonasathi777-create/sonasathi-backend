import { GoldRate, GoldRateOverride, GoldRateFetchRun, AuditLog } from '../models.js';
import { ApiError } from '../middleware.js';
import { purities } from './pricing.js';

export async function effectiveGoldRate(jewellerId, purity, at = new Date()) {
  if (!purities.includes(purity)) throw new ApiError(400, 'Unsupported gold purity');
  const override = jewellerId && await GoldRateOverride.findOne({ jewellerId, purity, status: 'active', startsAt: { $lte: at }, expiresAt: { $gt: at } }).sort({ startsAt: -1, _id: -1 });
  if (override) return { ratePaise: override.ratePaise, purity, source: 'Jeweller custom rate', providerAt: override.startsAt, expiresAt: override.expiresAt, estimated: false, overridden: true, stale: false };
  const reference = await GoldRate.findOne({ authority: { $in: ['ibja', 'manual'] }, effectiveAt: { $lte: at } }).sort({ providerAt: -1, _id: -1 });
  if (!reference) throw new ApiError(503, 'No gold rate is available');
  const karat = BigInt(purity.replace('K', ''));
  const baseKarat = BigInt(reference.purity.replace('K', ''));
  const ratePaise = Number((BigInt(reference.ratePaise) * karat + baseKarat / 2n) / baseKarat);
  return { ratePaise, purity, source: reference.source, providerAt: reference.providerAt, retrievedAt: reference.retrievedAt, estimated: reference.estimated || purity !== reference.purity, overridden: false, stale: at >= reference.staleAfter };
}
export function createGoldRateService(provider, { staleMs = 24 * 60 * 60 * 1000 } = {}) {
  return { async refresh(executionKey, actorId) {
    let run;
    try { run = await GoldRateFetchRun.create({ executionKey }); }
    catch (error) {
      if (error.code !== 11000) throw error;
      const previous = await GoldRateFetchRun.findOne({ executionKey });
      if (previous.status === 'succeeded') return { duplicate: true };
      run = previous;
    }
    const now = new Date();
    const claim = await GoldRateFetchRun.findOneAndUpdate({ _id: run._id, status: { $ne: 'succeeded' }, nextAttemptAt: { $lte: now }, $or: [{ leaseUntil: { $exists: false } }, { leaseUntil: { $lte: now } }] }, { $set: { status: 'processing', leaseUntil: new Date(now.getTime() + 60000), startedAt: now }, $inc: { attempts: 1 } }, { returnDocument: 'after' });
    if (!claim) throw new ApiError(409, 'Gold rate fetch is already in progress or waiting for retry');
    try {
      const rate = await provider.fetchRate();
      if (rate.providerAt > new Date(Date.now() + 5 * 60000)) throw new ApiError(502, 'Provider rate timestamp is invalid');
      await GoldRate.updateOne({ authority: rate.authority, purity: rate.purity, providerAt: rate.providerAt }, { $setOnInsert: { ...rate, retrievedAt: now, effectiveAt: rate.providerAt, staleAfter: new Date(rate.providerAt.getTime() + staleMs) } }, { upsert: true, runValidators: true });
      await GoldRateFetchRun.updateOne({ _id: run._id }, { $set: { status: 'succeeded', completedAt: new Date(), ratePaise: rate.ratePaise, source: rate.source, providerAt: rate.providerAt }, $unset: { leaseUntil: 1, lastError: 1 } });
      await AuditLog.create({ actorId, action: 'gold-rate.refreshed', targetType: 'GoldRateFetchRun', targetId: run._id });
      return rate;
    } catch {
      await GoldRateFetchRun.updateOne({ _id: run._id }, { $set: { status: 'failed', lastError: 'Provider fetch failed', nextAttemptAt: new Date(Date.now() + Math.min(3600000, 60000 * 2 ** claim.attempts)) }, $unset: { leaseUntil: 1 } });
      throw new ApiError(502, 'Gold rate fetch failed; last successful quotation is retained');
    }
  } };
}
