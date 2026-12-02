import mongoose from 'mongoose';
const { Schema } = mongoose;
const options = { timestamps: true, toJSON: { transform(_doc, ret) { ret.id = ret._id.toString(); delete ret._id; delete ret.__v; delete ret.passwordHash; return ret; } } };
const ref = (model, required = true) => ({ type: Schema.Types.ObjectId, ref: model, required });
export const User = mongoose.model('User', new Schema({
  name: { type: String, required: true }, email: { type: String, required: true, unique: true, lowercase: true },
  passwordHash: { type: String, required: true, select: false }, role: { type: String, enum: ['customer', 'jeweller', 'admin'], default: 'customer' },
  status: { type: String, enum: ['active', 'inactive'], default: 'active' },
}, options));
export const Session = mongoose.model('Session', new Schema({ tokenHash: { type: String, unique: true, required: true }, user: ref('User'), expiresAt: { type: Date, expires: 0 } }));
export const Shop = mongoose.model('Shop', new Schema({
  jewellerId: { ...ref('User'), unique: true }, shopName: { type: String, required: true }, slug: { type: String, required: true, unique: true },
  ownerName: String, address: String, city: String, state: String, pin: String, phone: String, whatsapp: String, email: String,
  description: String, logoUrl: String, bannerUrl: String, status: { type: String, enum: ['active', 'inactive'], default: 'active' },
}, options));
export const Product = mongoose.model('Product', new Schema({
  jewellerId: ref('User'), name: { type: String, required: true }, category: { type: String, required: true }, purity: String,
  weight: Number, actualPrice: { type: Number, min: 0, required: true }, offerAmount: { type: Number, min: 0, default: 0 },
  status: { type: String, enum: ['draft', 'published', 'unpublished'], default: 'draft' }, description: String, images: [String],
  huid: String, huid2: String, netGoldWeight: Number, grossWeight: Number, stoneName: String, stoneDetails: String,
  stoneCharges: Number, fixedDiscount: Number, makingChargePercentage: Number, makingChargeDiscountPercentage: Number,
  breakdownDiscount: Number, gstPercentage: Number, pricingMode: { type: String, enum: ['manual'], default: 'manual' },
  productAttributes: { type: Map, of: Schema.Types.Mixed },
}, options));
Product.schema.index({ status: 1, jewellerId: 1, category: 1, createdAt: -1 });
export const Visit = mongoose.model('Visit', new Schema({
  customerId: ref('User'), productId: ref('Product'), jewellerId: ref('User'), customerName: String, mobile: String, email: String,
  date: String, time: String, message: String, status: { type: String, enum: ['New', 'Contacted', 'Confirmed', 'Visited', 'Completed', 'Cancelled'], default: 'New' },
}, options));
export const Category = mongoose.model('Category', new Schema({ name: { type: String, required: true, unique: true }, description: String, active: { type: Boolean, default: true } }, options));
