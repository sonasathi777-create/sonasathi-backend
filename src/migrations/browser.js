import { createHash } from 'node:crypto';
import { z } from 'zod';
import { User, Shop, Product, Category } from '../models.js';
import { ApiError, assertOwner } from '../middleware.js';
import { productInput, objectId } from '../schemas.js';
import { stableId } from './catalogue.js';
import { calculatePrice } from '../services/pricing.js';

const envelope = z.object({ sourceJewellerId: z.string().min(1).max(100), targetJewellerId: objectId.optional(), products: z.array(z.record(z.string(), z.unknown())).max(250), images: z.array(z.object({ productId: z.string().max(100), name: z.string().max(200), bytes: z.number().int().min(1).max(10 * 1024 * 1024), sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict()).max(2500) }).strict();
export async function previewBrowserImport(user, input) {
  const body = envelope.parse(input), targetId = user.role === 'admin' ? body.targetJewellerId : user.id;
  if (!targetId) throw new ApiError(400, 'Select a target jeweller');
  assertOwner(user, targetId);
  const target = await User.findOne({ _id: targetId, role: 'jeweller' }), shop = await Shop.findOne({ jewellerId: targetId });
  if (!target || !shop) throw new ApiError(409, 'Create the target jeweller and shop first');
  const sourceHash = createHash('sha256').update(JSON.stringify(body)).digest('hex'), records = [], rejected = [], seen = new Set();
  for (const raw of body.products) {
    if (raw.jewellerId !== body.sourceJewellerId) { rejected.push({ legacyId: String(raw.id || ''), reason: 'Source owner does not match selected owner' }); continue; }
    if (typeof raw.id !== 'string' || raw.id.length > 100 || seen.has(raw.id)) { rejected.push({ legacyId: String(raw.id || ''), reason: 'Invalid or duplicated source product ID' }); continue; }
    seen.add(raw.id);
    const fields = Object.keys(productInput.shape).filter(key => !['images','mediaAssetIds','slug','status','taxConfig'].includes(key));
    const values = Object.fromEntries(fields.filter(key => raw[key] !== undefined).map(key => [key, raw[key]]));
    const result = productInput.safeParse({ ...values, pricingMode: 'manual', status: 'draft', images: [] });
    if (!result.success) { rejected.push({ legacyId: raw.id, reason: 'Product fields do not meet current strict validation' }); continue; }
    const category = await Category.findOne({ active: true, $or: [{ name: result.data.category }, { aliases: result.data.category }] });
    if (!category) { rejected.push({ legacyId: raw.id, reason: 'Map or create the category before import' }); continue; }
    const key = `browser:${target.id}:product:${raw.id}`, snapshot = calculatePrice(result.data);
    records.push({ ...result.data, _id: stableId(key), seedKey: key, source: 'browser-migration', legacyId: `${target.id}:${raw.id}`, isDemo: true, migratedAt: new Date(), jewellerId: target._id, shopId: shop._id, categoryId: category._id, category: category.name,
      actualPrice: snapshot.actualPricePaise / 100, offerAmount: snapshot.sellingDiscountPaise / 100, priceSnapshot: snapshot, sourceProductId: raw.id });
  }
  return { body, records, report: { sourceHash, targetJewellerId: target.id, sourceJewellerId: body.sourceJewellerId, validProducts: records.length, rejected, imageCount: body.images.length, publication: 'Imported as demo drafts for explicit review; no identities or emails created', credentialsImported: false } };
}
export async function applyBrowserImport(user, body, approvedHash) {
  const preview = await previewBrowserImport(user, body);
  if (preview.report.sourceHash !== approvedHash) throw new ApiError(409, 'Preview hash does not match this import');
  const mapping = [], inserted = [], skipped = [];
  for (const record of preview.records) {
    const { sourceProductId, ...data } = record;
    const existing = await Product.findById(data._id);
    if (existing && (existing.seedKey !== data.seedKey || String(existing.jewellerId) !== String(data.jewellerId))) throw new ApiError(409, 'Import conflicts with an existing record; nothing is overwritten');
    if (!existing) { await Product.create(data); inserted.push(sourceProductId); } else skipped.push(sourceProductId);
    mapping.push({ sourceId: sourceProductId, productId: String(data._id), jewellerId: String(data.jewellerId) });
  }
  return { ...preview.report, inserted, skipped, mapping };
}
