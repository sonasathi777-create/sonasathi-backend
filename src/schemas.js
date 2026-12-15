import { z } from 'zod';
const text = z.string().trim().min(1).max(200);
const short = z.string().trim().max(200).optional();
const amount = z.number().finite().min(0).max(1e10);
const percentage = z.number().min(0).max(100);
const hallmarkId = z.string().trim().toUpperCase().regex(/^(?:[A-Z0-9]{6})?$/, 'HUID must contain six letters or digits').optional();
export const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid identifier');
export const credentials = z.object({ email: z.email().max(254).transform(v => v.toLowerCase()), password: z.string().min(8).max(128) }).strict();
export const registration = credentials.extend({ name: text });
export const jewellerInput = registration.extend({ role: z.literal('jeweller').default('jeweller') });
export const productInput = z.object({
  shopId: objectId.optional(), name: text, category: text, purity: z.enum(['9K','10K','14K','18K','20K','22K','24K','999','925']).optional(), weight: amount.optional(), actualPrice: amount, offerAmount: amount.optional(),
  status: z.enum(['draft', 'published', 'unpublished']).optional(), description: z.string().max(5000).optional(),
  images: z.array(z.url().refine(v => v.startsWith('https://'), 'Use HTTPS image URLs')).max(10).optional(),
  mediaAssetIds: z.array(objectId).max(10).optional(),
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(200).optional(), metal: short,
  featured: z.boolean().optional(), availability: z.enum(['available', 'unavailable']).optional(),
  huid: hallmarkId, huid2: hallmarkId, netGoldWeight: amount.optional(), grossWeight: amount.optional(), stoneName: short, stoneDetails: short,
  stoneCharges: amount.optional(), fixedDiscount: amount.optional(), makingChargePercentage: percentage.optional(), makingChargeDiscountPercentage: percentage.optional(),
  breakdownDiscount: amount.optional(), gstPercentage: percentage.optional(), pricingMode: z.enum(['manual', 'breakdown']).optional(),
  makingChargeType: z.enum(['percentage', 'fixed']).optional(), makingChargeValue: amount.optional(), additionalCharges: amount.optional(),
  taxConfig: z.object({ enabled: z.boolean(), estimated: z.boolean(), percentage: percentage.optional(), label: z.string().max(100).optional() }).strict().refine(v => !v.enabled || v.percentage !== undefined, 'Enabled tax requires an explicit percentage').optional(),
  productAttributes: z.record(z.string().max(80), z.union([z.string().max(500), z.number().finite(), z.boolean()])).optional(),
}).strict();
export const shopInput = z.object({
  shopName: text, slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(100), ownerName: short, address: short, city: text,
  state: short, pin: short, phone: short, whatsapp: short, email: z.email().optional(), description: z.string().max(5000).optional(),
  status: z.enum(['active', 'inactive']).optional(), productCategories: z.array(z.string().max(100)).max(50).optional(),
  logoUrl: z.url().startsWith('https://').optional(), bannerUrl: z.url().startsWith('https://').optional(),
}).strict();
export const visitInput = z.object({ productId: objectId, customerName: text, mobile: z.string().regex(/^\+?[\d ()-]{7,20}$/), email: z.email(),
  date: z.iso.date().refine(v => v >= new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()), 'Choose today or a future date'),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), message: z.string().max(2000).default(''),
}).strict();
export const categoryInput = z.object({ name: text, description: z.string().max(1000).optional(), active: z.boolean().optional() }).strict();
export const statusInput = z.object({ status: z.enum(['active', 'inactive']).optional(), name: text.optional(), phone: z.string().max(30).optional() }).strict().refine(v => Object.keys(v).length > 0, 'At least one field is required');
export const visitStatusInput = z.object({ status: z.enum(['New', 'Contacted', 'Confirmed', 'Visited', 'Completed', 'Cancelled']), expectedVersion: z.number().int().min(0).optional(), reason: z.string().max(500).optional() }).strict();
export const pageInput = z.object({ page: z.coerce.number().int().min(1).max(10000).default(1), limit: z.coerce.number().int().min(1).max(100).default(20), category: text.optional(), jewellerId: objectId.optional(), city: text.optional(), state: text.optional(), metal: text.optional(), purity: text.optional(), q: z.string().trim().max(200).optional(), minPrice: z.coerce.number().min(0).optional(), maxPrice: z.coerce.number().min(0).optional(), sort: z.enum(['latest', 'price-asc', 'price-desc', 'name']).default('latest'), featured: z.enum(['true', 'false']).transform(v => v === 'true').optional() });
