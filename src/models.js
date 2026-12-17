import mongoose from 'mongoose';
import { Schema, options, ref, migrationFields, migrationIndexes, point } from './model-utils.js';
export const User = mongoose.model('User', new Schema({
  ...migrationFields,
  name: { type: String, required: true }, email: { type: String, required: true, unique: true, lowercase: true },
  passwordHash: { type: String, required() { return !this.isDemo && !this.clerkUserId && this.provisioningStatus !== 'pending'; }, select: false }, role: { type: String, enum: ['customer', 'jeweller', 'admin'], default: 'customer' },
  status: { type: String, enum: ['active', 'inactive'], default: 'active' },
  clerkUserId: String, firstName: String, lastName: String, displayName: String, phone: String, profileImage: String,
  emailVerified: { type: Boolean, default: false }, lastLoginAt: Date, deletedAt: Date, identityUpdatedAt: Date,
  provisioningStatus: { type: String, enum: ['pending', 'ready', 'failed'] }, cloudinaryFolder: String,
  clerkInvitationId: String, provisioningSteps: { type: Map, of: String }, provisioningError: { type: String, select: false },
  provisioningLeaseUntil: Date, provisioningLeaseToken: { type: String, select: false },
}, options));
User.schema.index({ clerkUserId: 1 }, { unique: true, partialFilterExpression: { clerkUserId: { $type: 'string' } } });
User.schema.index({ role: 1, status: 1 });
migrationIndexes(User.schema);
export const Session = mongoose.model('Session', new Schema({ tokenHash: { type: String, unique: true, required: true }, user: ref('User'), expiresAt: { type: Date, expires: 0 } }));
export const Shop = mongoose.model('Shop', new Schema({
  featured: { type: Boolean, default: false },
  ...migrationFields,
  jewellerId: ref('User'), shopName: { type: String, required: true }, slug: { type: String, required: true, unique: true },
  ownerName: String, address: String, city: String, state: String, pin: String, phone: String, whatsapp: String, email: String,
  description: String, logoUrl: String, bannerUrl: String, ownerPortraitUrl: String, portraitIsIllustration: Boolean, stationLandmark: String, status: { type: String, enum: ['active', 'inactive'], default: 'active' },
  cityId: ref('City', false), stateId: ref('State', false), location: { type: point, default: undefined },
  coordinateAccuracy: { type: String, enum: ['approximate', 'verified'] }, area: String, specialty: String,
  productCategories: [String],
  gallery: [ref('MediaAsset')], logoAssetId: ref('MediaAsset', false), coverAssetId: ref('MediaAsset', false),
}, options));
Shop.schema.index({ jewellerId: 1 }, { name: 'shop_owner_lookup' });
Shop.schema.index({ state: 1, city: 1, status: 1 });
Shop.schema.index({ location: '2dsphere' });
migrationIndexes(Shop.schema);
export const Product = mongoose.model('Product', new Schema({
  ...migrationFields,
  jewellerId: ref('User'), name: { type: String, required: true }, category: { type: String, required: true }, purity: String,
  weight: Number, actualPrice: { type: Number, min: 0, required: true }, offerAmount: { type: Number, min: 0, default: 0 },
  status: { type: String, enum: ['draft', 'published', 'unpublished'], default: 'draft' }, description: String, images: [String],
  huid: String, huid2: String, netGoldWeight: Number, grossWeight: Number, stoneName: String, stoneDetails: String,
  stoneCharges: Number, fixedDiscount: Number, makingChargePercentage: Number, makingChargeDiscountPercentage: Number,
  breakdownDiscount: Number, gstPercentage: Number, pricingMode: { type: String, enum: ['manual', 'breakdown'], default: 'manual' },
  productAttributes: { type: Map, of: Schema.Types.Mixed },
  sourceProductRef: String, slug: String, shopId: ref('Shop', false), categoryId: ref('Category', false), sku: String, metal: String,
  featured: { type: Boolean, default: false }, availability: { type: String, enum: ['available', 'unavailable'], default: 'available' },
  mediaAssetIds: [ref('MediaAsset')], archivedAt: Date, stoneWeight: { type: Number, min: 0 }, stoneQuantity: { type: Number, min: 0 },
  makingChargeType: { type: String, enum: ['percentage', 'fixed'] }, makingChargeValue: { type: Number, min: 0 },
  additionalCharges: { type: Number, min: 0 }, taxConfig: { enabled: Boolean, estimated: Boolean, percentage: Number, label: String },
  priceSnapshot: Schema.Types.Mixed,
}, options));
Product.schema.index({ status: 1, jewellerId: 1, category: 1, createdAt: -1 });
Product.schema.index({ slug: 1 }, { unique: true, partialFilterExpression: { slug: { $type: 'string' } } });
Product.schema.index({ categoryId: 1, status: 1, actualPrice: 1 });
Product.schema.index({ purity: 1, actualPrice: 1 });
migrationIndexes(Product.schema);
export const Visit = mongoose.model('Visit', new Schema({
  ...migrationFields,
  customerId: ref('User'), productId: ref('Product'), jewellerId: ref('User'), customerName: String, mobile: String, email: String,
  date: String, time: String, message: String, status: { type: String, enum: ['New', 'Contacted', 'Confirmed', 'Visited', 'Completed', 'Cancelled'], default: 'New' },
  shopId: ref('Shop', false), slotStart: Date, slotEnd: Date, idempotencyKey: String,
  statusVersion: { type: Number, default: 0 }, priceSnapshot: Schema.Types.Mixed, cancelledAt: Date,
  cancellationReason: String, history: [{ status: String, at: Date, actorId: ref('User', false) }],
}, options));
Visit.schema.index({ jewellerId: 1, status: 1, date: 1 });
Visit.schema.index({ customerId: 1, createdAt: -1 });
Visit.schema.index({ customerId: 1, idempotencyKey: 1 }, { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } });
migrationIndexes(Visit.schema);
export const Category = mongoose.model('Category', new Schema({ ...migrationFields, name: { type: String, required: true, unique: true }, slug: String, aliases: [String], artwork: String, mediaAssetId: ref('MediaAsset', false), sortOrder: { type: Number, default: 0 }, description: String, active: { type: Boolean, default: true } }, options));
Category.schema.index({ slug: 1 }, { unique: true, partialFilterExpression: { slug: { $type: 'string' } } });
migrationIndexes(Category.schema);
export * from './models/domains.js';
