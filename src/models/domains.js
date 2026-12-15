import { Schema, model, ref, money, point } from '../model-utils.js';

const requiredText = { type: String, required: true };
const positive = { type: Number, min: 0, required: true };
export const State = model('State', { name: requiredText, code: requiredText, deletedAt: Date, kind: { type: String, enum: ['state', 'unionTerritory'], required: true }, active: { type: Boolean, default: true } }, [[{ code: 1 }, { unique: true }], [{ name: 1 }, { unique: true }]], true);
export const City = model('City', { deletedAt: Date, stateId: ref('State'), name: requiredText, slug: requiredText, location: { type: point, default: undefined }, approximate: { type: Boolean, default: true }, active: { type: Boolean, default: true } }, [[{ stateId: 1, slug: 1 }, { unique: true }], [{ name: 1 }, {}], [{ location: '2dsphere' }, {}]], true);
export const MediaAsset = model('MediaAsset', {
  jewellerId: ref('User', false), ownerType: { type: String, enum: ['product', 'shop', 'profile', 'category', 'platform'], required: true }, ownerId: { type: Schema.Types.ObjectId, required: true }, targetKind: String,
  productId: ref('Product', false), assetId: requiredText, publicId: requiredText, secureUrl: requiredText, assetFolder: requiredText,
  resourceType: { type: String, enum: ['image'], default: 'image' }, format: requiredText, width: positive, height: positive, bytes: positive, version: positive,
  altText: String, isPrimary: { type: Boolean, default: false }, sortOrder: { type: Number, min: 0, default: 0 },
  status: { type: String, enum: ['pending', 'active', 'deleting', 'failed'], default: 'pending' }, uploadedBy: ref('User'), hash: String, deletionError: String,
  operation: { type: String, enum: ['upload', 'delete'], default: 'upload' },
}, [[{ assetId: 1 }, { unique: true }], [{ publicId: 1 }, { unique: true }], [{ jewellerId: 1, status: 1, sortOrder: 1 }, {}], [{ ownerType: 1, ownerId: 1, isPrimary: 1 }, { unique: true, partialFilterExpression: { isPrimary: true } }]], true);
export const MediaLease = model('MediaLease', { key: { type: String, required: true, unique: true }, token: String, until: Date });
export const GoldRate = model('GoldRate', {
  authority: requiredText, currency: { type: String, enum: ['INR'], default: 'INR' }, unit: { type: String, enum: ['g'], default: 'g' }, purity: requiredText,
  ratePaise: money(true), providerAt: { type: Date, required: true }, retrievedAt: { type: Date, required: true }, effectiveAt: { type: Date, required: true },
  source: requiredText, estimated: { type: Boolean, default: false }, staleAfter: { type: Date, required: true },
}, [[{ authority: 1, purity: 1, providerAt: 1 }, { unique: true }], [{ effectiveAt: -1 }, {}]]);
export const GoldRateOverride = model('GoldRateOverride', {
  jewellerId: ref('User'), purity: requiredText, ratePaise: money(true), startsAt: { type: Date, required: true }, expiresAt: { type: Date, required: true },
  status: { type: String, enum: ['active', 'expired', 'replaced', 'cancelled'], default: 'active' }, endedAt: Date, endReason: String, createdBy: ref('User'),
}, [[{ jewellerId: 1, purity: 1, expiresAt: 1 }, {}]]);
export const GoldRateSchedule = model('GoldRateSchedule', {
  key: { type: String, default: 'platform', unique: true }, times: { type: [String], validate: v => new Set(v).size === v.length && v.every(t => /^([01]\d|2[0-3]):[0-5]\d$/.test(t)) },
  timezone: { type: String, enum: ['Asia/Kolkata'], default: 'Asia/Kolkata' }, enabled: { type: Boolean, default: false }, version: { type: Number, default: 1 }, updatedBy: ref('User', false), nextDueAt: Date,
});
const job = {
  status: { type: String, enum: ['pending', 'processing', 'succeeded', 'failed', 'uncertain', 'suppressed'], default: 'pending' },
  attempts: { type: Number, min: 0, default: 0 }, nextAttemptAt: { type: Date, default: Date.now }, leaseOwner: String, leaseUntil: Date, lastError: String,
};
export const GoldRateFetchRun = model('GoldRateFetchRun', { ...job, executionKey: { ...requiredText, unique: true }, scheduledAt: Date, startedAt: Date, completedAt: Date, providerStatus: String, ratePaise: money(), source: String, providerAt: Date }, [[{ status: 1, nextAttemptAt: 1, leaseUntil: 1 }, {}]]);
const interval = new Schema({ open: { type: String, required: true, match: /^([01]\d|2[0-3]):[0-5]\d$/ }, close: { type: String, required: true, match: /^([01]\d|2[0-3]):[0-5]\d$/ } }, { _id: false });
export const VisitingHours = model('VisitingHours', {
  shopId: { ...ref('Shop'), unique: true }, jewellerId: ref('User'), timezone: { type: String, enum: ['Asia/Kolkata'], default: 'Asia/Kolkata' },
  week: [{ day: String, closed: Boolean, intervals: [interval] }], slotDuration: { type: Number, min: 5, max: 240 }, capacity: { type: Number, min: 1, max: 100 },
  leadTime: { type: Number, min: 0 }, horizon: { type: Number, min: 1, max: 365 }, cancellationLeadTime: { type: Number, min: 0 }, version: { type: Number, default: 1 },
}, [], true);
export const HolidayException = model('HolidayException', { shopId: ref('Shop'), jewellerId: ref('User'), localDate: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ }, label: String, closed: { type: Boolean, required: true }, intervals: [interval] }, [[{ shopId: 1, localDate: 1 }, { unique: true }]]);
export const BookingSlot = model('BookingSlot', { shopId: ref('Shop'), start: { type: Date, required: true }, end: { type: Date, required: true }, capacity: { type: Number, min: 1, required: true }, reserved: { type: Number, min: 0, default: 0 } }, [[{ shopId: 1, start: 1 }, { unique: true }]]);
export const Wishlist = model('Wishlist', { customerId: ref('User'), productId: ref('Product') }, [[{ customerId: 1, productId: 1 }, { unique: true }]]);
export const Cart = model('Cart', { customerId: { ...ref('User'), unique: true }, items: { type: [{ productId: ref('Product'), quantity: { type: Number, min: 1, max: 100, default: 1 }, addedAt: { type: Date, default: Date.now } }], validate: v => v.length <= 100 && new Set(v.map(i => String(i.productId))).size === v.length }, version: { type: Number, default: 0 } });
export const Notification = model('Notification', { recipientId: ref('User'), eventKey: requiredText, type: requiredText, templateVersion: requiredText, data: Schema.Types.Mixed, readAt: Date, deliveryStatus: String }, [[{ recipientId: 1, eventKey: 1, type: 1 }, { unique: true }], [{ recipientId: 1, createdAt: -1 }, {}]]);
export const EmailLog = model('EmailLog', { outboxId: ref('NotificationOutbox'), providerId: String, recipientId: ref('User'), status: requiredText, attempts: Number, providerAt: Date, failure: String }, [[{ providerId: 1 }, { sparse: true }], [{ outboxId: 1, createdAt: -1 }, {}]]);
export const NotificationOutbox = model('NotificationOutbox', { ...job, dedupeKey: { ...requiredText, unique: true }, eventType: requiredText, aggregateId: Schema.Types.ObjectId, recipientId: ref('User'), templateVersion: requiredText, payload: { type: Schema.Types.Mixed, required: true }, sentAt: Date, providerId: String }, [[{ status: 1, nextAttemptAt: 1, leaseUntil: 1 }, {}]]);
export const AuditLog = model('AuditLog', { actorId: ref('User', false), action: requiredText, targetType: requiredText, targetId: Schema.Types.ObjectId, requestId: String, changes: Schema.Types.Mixed, occurredAt: { type: Date, default: Date.now } }, [[{ actorId: 1, occurredAt: -1 }, {}], [{ targetType: 1, targetId: 1, occurredAt: -1 }, {}]]);
export const WebhookEvent = model('WebhookEvent', { ...job, provider: requiredText, eventId: requiredText, eventType: requiredText, entityId: String, providerAt: { type: Date, required: true }, receivedAt: { type: Date, default: Date.now }, processedAt: Date, payloadHash: requiredText }, [[{ provider: 1, eventId: 1 }, { unique: true }]]);
export const PlatformSetting = model('PlatformSetting', { key: { ...requiredText, unique: true }, value: { type: Schema.Types.Mixed, required: true }, version: { type: Number, default: 1 }, updatedBy: ref('User', false) });
export const MigrationRun = model('MigrationRun', { migrationKey: requiredText, runId: { ...requiredText, unique: true }, version: { type: Number, required: true }, mode: { type: String, enum: ['dry-run', 'apply', 'verify'], required: true }, sourceHash: requiredText, startedAt: { type: Date, default: Date.now }, endedAt: Date, status: { type: String, enum: ['running', 'succeeded', 'failed', 'needs-review'], default: 'running' }, report: Schema.Types.Mixed }, [[{ migrationKey: 1, createdAt: -1 }, {}]]);
