import { Shop, User } from '../models.js';
import { stableId, slugify } from './catalogue.js';
import { networkSource } from './demo-network.js';

export async function featureDemoShops(apply = false) {
  const scope = { source: networkSource, isDemo: true, status: 'active' };
  const owners = await User.distinct('_id', { ...scope, role: 'jeweller', deletedAt: { $exists: false } });
  const shops = await Shop.find({ ...scope, jewellerId: { $in: owners } })
    .select('state city seedKey legacyId featured jewellerId').lean();
  const groups = new Map();
  for (const shop of shops) {
    const key = JSON.stringify([shop.state, shop.city]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(shop);
  }
  const writes = [];
  let complete = 0;
  for (const rows of groups.values()) {
    const selected = rows.filter(s => s.featured === true);
    if (selected.length === 2) complete++;
    if (selected.length > 2) throw new Error('Existing selection exceeds two. Review manually.');
    const owners = new Set(selected.map(s => String(s.jewellerId)));
    const available = rows.filter(s => !Object.hasOwn(s, 'featured')).sort((a, b) => a.seedKey.localeCompare(b.seedKey));
    for (const s of available) {
      if (selected.length === 2) break;
      if (owners.has(String(s.jewellerId))) continue;
      const prefix = 'shop:' + slugify(s.state) + '/' + slugify(s.city) + '/';
      if (!s.legacyId?.startsWith(prefix) || !/^[12]\/[12]$/.test(s.legacyId.slice(prefix.length))
          || s.seedKey !== networkSource + ':' + s.legacyId || !stableId(s.seedKey).equals(s._id)) continue;
      owners.add(String(s.jewellerId));
      selected.push(s);
      writes.push({ updateOne: {
        filter: { ...scope, _id: s._id, seedKey: s.seedKey, legacyId: s.legacyId, state: s.state, city: s.city,
          jewellerId: s.jewellerId, featured: { $exists: false } },
        update: { $set: { featured: true } }, upsert: false,
      } });
    }
    if (selected.length !== 2) throw new Error('Insufficient eligible branches. Existing flags preserved.');
  }
  const report = { shops: shops.length, locations: groups.size, complete, planned: writes.length };
  if (!apply || !writes.length) return report;
  const result = await Shop.bulkWrite(writes, { timestamps: false });
  return { ...report, modified: result.modifiedCount, verified: await featureDemoShops() };
}
