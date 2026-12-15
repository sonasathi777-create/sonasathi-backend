import { GoldRateSchedule, GoldRateFetchRun } from '../models.js';

export function istDateTime(at = new Date()) {
  const iso = new Date(at.getTime() + 330 * 60000).toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
}
export async function runGoldSchedule(service, now = new Date()) {
  const schedule = await GoldRateSchedule.findOne({ key: 'platform', enabled: true });
  if (!schedule) return [];
  const { date, time } = istDateTime(now), result = [];
  // Bounded catch-up for today's due slots only; do not replay months of paid work.
  for (const slot of [...schedule.times].sort()) {
    if (slot > time) continue;
    const key = `schedule:${schedule.version}:${date}:${slot}`;
    if (await GoldRateFetchRun.exists({ executionKey: key, status: 'succeeded' })) continue;
    try { result.push(await service.refresh(key)); } catch { result.push({ executionKey: key, failed: true }); }
  }
  // Failed manual/schedule runs retain their original key, backoff and lease.
  const retries = await GoldRateFetchRun.find({ status: { $in: ['failed', 'processing'] }, nextAttemptAt: { $lte: now }, $or: [{ leaseUntil: { $lte: now } }, { leaseUntil: { $exists: false } }] }).limit(12);
  for (const run of retries) { try { result.push(await service.refresh(run.executionKey)); } catch { result.push({ executionKey: run.executionKey, failed: true }); } }
  return result;
}
