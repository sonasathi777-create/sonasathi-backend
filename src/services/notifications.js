import { randomUUID } from 'node:crypto';
import { NotificationOutbox, Notification, EmailLog, User, Visit } from '../models.js';

const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
export function notificationMessage(job, { frontendUrl, adminUrl }) {
  const labels = { 'jeweller.onboarded': 'Your SonaSathi jeweller account is ready', 'visit.requested': 'Your SonaSathi store visit request', 'visit.updated': 'Your SonaSathi store visit update', 'visit.reminder': 'Your upcoming SonaSathi store visit' };
  const subject = labels[job.eventType];
  if (!subject) throw Object.assign(new Error('Unknown notification template'), { retryable: false });
  const url = new URL(job.eventType === 'jeweller.onboarded' ? adminUrl : frontendUrl);
  if (!['https:', 'http:'].includes(url.protocol)) throw new Error('Invalid application URL');
  const details = job.eventType === 'jeweller.onboarded' ? `Hello ${job.payload.name || ''}. Sign in using Clerk to manage your shop.` : [job.payload.productName, job.payload.date, job.payload.time, job.payload.status].filter(Boolean).join(' · ');
  return { subject, text: `${subject}\n${details}\n${url.origin}`, html: `<h1>${escape(subject)}</h1><p>${escape(details)}</p><p><a href="${escape(url.origin)}">Open SonaSathi</a></p>` };
}
export function createNotificationWorker(provider, options) {
  const { emailEnabled = false, testAllowlist = [], production = false } = options;
  return { async processOne(now = new Date()) {
    const token = randomUUID();
    const job = await NotificationOutbox.findOneAndUpdate({ status: { $in: ['pending', 'failed', 'processing'] }, nextAttemptAt: { $lte: now }, $or: [{ leaseUntil: { $exists: false } }, { leaseUntil: { $lte: now } }] },
      { $set: { status: 'processing', leaseOwner: token, leaseUntil: new Date(now.getTime() + 300000) }, $inc: { attempts: 1 } }, { returnDocument: 'after', sort: { nextAttemptAt: 1 } });
    if (!job) return null;
    const update = changes => NotificationOutbox.updateOne({ _id: job._id, leaseOwner: token }, { ...changes, $unset: { leaseUntil: 1, leaseOwner: 1 } });
    const recipient = await User.findById(job.recipientId);
    try {
      if (!recipient || recipient.status !== 'active' || recipient.isDemo || recipient.deletedAt) {
        await update({ $set: { status: 'suppressed', lastError: 'Recipient is unavailable or demo' } }); return { suppressed: true };
      }
      if (job.eventType === 'visit.reminder' && !await Visit.exists({ _id: job.aggregateId, status: 'Confirmed', slotStart: { $gt: now } })) {
        await update({ $set: { status: 'suppressed', lastError: 'Reminder is no longer applicable' } }); return { suppressed: true };
      }
      await Notification.updateOne({ recipientId: job.recipientId, eventKey: job.dedupeKey, type: job.eventType }, { $setOnInsert: { templateVersion: job.templateVersion, data: job.payload } }, { upsert: true, runValidators: true });
      if (!emailEnabled || (!production && !testAllowlist.includes(recipient.email.toLowerCase())) || (!recipient.emailVerified && job.eventType !== 'jeweller.onboarded')) {
        await update({ $set: { status: 'suppressed', lastError: 'Email disabled, unverified or outside test allowlist' } }); return { suppressed: true };
      }
      // Provider idempotency is retained for 24h. Never retry uncertain older jobs
      // automatically after that window; require reconciliation instead.
      if (job.attempts > 1 && now.getTime() - job.createdAt.getTime() >= 23 * 3600000) {
        await update({ $set: { status: 'uncertain', lastError: 'Provider idempotency window requires reconciliation' } }); return { uncertain: true };
      }
      const message = notificationMessage(job, options);
      const delivered = await provider.send({ ...message, to: recipient.email }, job.dedupeKey);
      await EmailLog.create({ outboxId: job._id, providerId: delivered.id, recipientId: recipient._id, status: 'sent', attempts: job.attempts });
      await update({ $set: { status: 'succeeded', sentAt: new Date(), providerId: delivered.id } });
      return { sent: true, id: job.id };
    } catch (error) {
      const terminal = error.retryable === false || job.attempts >= 8;
      await update({ $set: { status: terminal ? 'uncertain' : 'failed', lastError: 'Email send failed or outcome is unknown', nextAttemptAt: new Date(now.getTime() + Math.min(3600000, 60000 * 2 ** job.attempts)) } });
      return { failed: true, id: job.id };
    }
  } };
}
export async function enqueueReminders(now = new Date()) {
  const visits = await Visit.find({ status: 'Confirmed', slotStart: { $gt: now, $lte: new Date(now.getTime() + 24 * 3600000) }, isDemo: { $ne: true } }).limit(100);
  for (const visit of visits) await NotificationOutbox.updateOne({ dedupeKey: `visit-reminder:${visit.id}:v1` }, { $setOnInsert: { recipientId: visit.customerId, aggregateId: visit._id, eventType: 'visit.reminder', templateVersion: 'v1', payload: { visitId: visit.id, date: visit.date, time: visit.time } } }, { upsert: true, runValidators: true });
}
