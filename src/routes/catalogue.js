import { z } from 'zod';
import { Types } from 'mongoose';
import { Product, Shop } from '../models.js';
import { objectId } from '../schemas.js';

const text = z.string().trim().min(1).max(200);
const slug = text.regex(/^[a-z0-9-]+$/);
const queryInput = z.object({
  view: z.enum(['home', 'listing', 'product', 'shop', 'directory', 'cards', 'pins']),
  area: text.optional(), collections: z.string().max(1000).optional(),
  state: text.optional(), city: text.optional(), category: text.optional(),
  shop: slug.optional(), product: z.union([objectId, text.regex(/^\d+$/)]).optional(),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  metal: text.optional(), purity: text.optional(), q: text.optional(),
  budget: z.enum(['under-25000', '25000-50000', 'over-50000']).optional(),
  sort: z.enum(['price-low', 'price-high', 'newest']).optional(),
  ids: z.string().max(5000).transform(value => value.split(',')).pipe(z.array(objectId).max(200)).optional(),
}).strict()
  .refine(q => q.view !== 'product' || q.product, 'Missing product')
  .refine(q => q.view !== 'shop' || q.shop, 'Missing shop')
  .refine(q => q.view !== 'cards' || (q.ids && q.ids.length <= 12), 'Supply up to 12 shop IDs');

const cardFields = 'name category jewellerId shopId purity weight actualPrice offerAmount metal featured legacyId isDemo';

export function cataloguePage({ activeShops, demoFilter, publicShopFields, publicProductFields }) {
  return async (req, res) => {
    const input = queryInput.parse(req.query);
    const { view, page } = input;
    const limit = view === 'home' ? 6 : view === 'directory' ? 12 : 24;
    const filter = { _id: { $in: await activeShops() }, ...demoFilter };
    if (input.state && view !== 'directory') filter.state = input.state;
    if (input.city && view !== 'directory') filter.city = input.city;
    if (view === 'cards') filter._id.$in = filter._id.$in.filter(id => input.ids?.includes(String(id))).slice(0, 12);
    const fields = 'jewellerId slug shopName city state featured' + (['directory', 'pins'].includes(view) ? ' area address location' : '');
    const stores = await Shop.find(filter).select(fields).sort({ createdAt: -1, _id: -1 });
    const byId = new Map(stores.map(s => [s.id, s]));
    // Products predating shopId are safe to associate only with single-store owners.
    const owners = await Shop.aggregate([
      { $match: { jewellerId: { $in: stores.map(s => s.jewellerId) } } },
      { $group: { _id: '$jewellerId', count: { $sum: 1 } } }, { $match: { count: 1 } },
    ]);
    const singles = new Set(owners.map(row => String(row._id)));
    const byOwner = new Map(stores.filter(s => singles.has(String(s.jewellerId))).map(s => [String(s.jewellerId), s]));
    const storeFor = row => row.shopId ? byId.get(String(row.shopId)) : byOwner.get(String(row.jewellerId));
    const scope = { status: 'published', ...demoFilter, $or: [
      { shopId: { $in: stores.map(s => s._id) } },
      { shopId: { $exists: false }, jewellerId: { $in: owners.map(o => o._id) } },
    ] };
    const selected = stores.find(s => s.slug === input.shop);
    const match = { ...scope };
    if (view === 'shop' || input.shop) {
      match.$or = [{ shopId: { $in: selected ? [selected._id] : [] } }];
      if (selected && byOwner.has(String(selected.jewellerId))) match.$or.push({ shopId: { $exists: false }, jewellerId: selected.jewellerId });
    }
    const summaries = new Map();
    if (view !== 'product') {
      const rows = await Product.aggregate([
        { $match: view === 'listing' && input.category ? { ...scope, category: input.category } : scope },
        { $group: { _id: { shopId: '$shopId', jewellerId: '$jewellerId' }, categories: { $addToSet: '$category' }, count: { $sum: 1 }, image: { $first: { $arrayElemAt: ['$images', 0] } } } },
      ]);
      for (const row of rows) {
        const shop = storeFor(row._id);
        if (!shop) continue;
        const previous = summaries.get(shop.id);
        summaries.set(shop.id, { previewImage: row.image, count: (previous?.count || 0) + row.count, categories: [...new Set([...(previous?.categories || []), ...row.categories])] });
      }
    }
    if (view === 'pins') {
      // Keep visitor coordinates in the browser for distance filtering.
      return res.json({ data: { shops: stores.map(s => ({ ...s.toJSON(), categories: summaries.get(s.id)?.categories })), products: [] } });
    }
    const directory = {};
    let visible = [];
    let products = [], total = 0;
    if (view === 'directory') {
      const counts = new Map();
      for (const s of stores) counts.set(s.city, (counts.get(s.city) || 0) + 1);
      directory.cityCounts = Object.fromEntries(counts);
      const local = stores.filter(s => (!input.state || input.state === s.state) && (!input.city || input.city === s.city));
      directory.areas = [...new Set(local.map(s => s.area).filter(Boolean))].sort();
      const categories = input.collections?.split(',');
      const term = (input.q || '').toLowerCase().replace(/midnapore|medinipure/g, 'medinipur').replace(/burdwan/g, 'bardhaman');
      const matches = local.filter(s => (!input.area || input.area === s.area)
        && (!categories || categories.some(c => summaries.get(s.id)?.categories.includes(c)))
        && [s.shopName, s.city, s.area, s.address].join(' ').toLowerCase().includes(term));
      matches.sort((a, b) => a.shopName.localeCompare(b.shopName));
      total = matches.length;
      visible = matches.slice((page - 1) * limit, page * limit);
    } else if (view === 'product') {
      const key = objectId.safeParse(input.product).success ? { _id: input.product } : { source: 'storefront', legacyId: text.parse(input.product) };
      const item = await Product.findOne({ ...scope, ...key }).select(publicProductFields);
      if (item) products = [item, ...await Product.find({ ...scope, category: item.category, _id: { $ne: item._id } }).select(publicProductFields).limit(3)];
    } else if (view !== 'cards') {
      if (input.category) match.category = input.category;
      if (input.metal) match.metal = input.metal;
      if (input.purity) match.purity = input.purity;
      if (input.ids) match._id = { $in: input.ids.map(id => new Types.ObjectId(id)) };
      const price = { $subtract: ['$actualPrice', { $ifNull: ['$offerAmount', 0] }] };
      if (input.budget) match.$expr = input.budget === 'under-25000' ? { $lt: [price, 25000] }
        : input.budget === 'over-50000' ? { $gt: [price, 50000] } : { $and: [{ $gte: [price, 25000] }, { $lte: [price, 50000] }] };
      if (input.q) {
        const pattern = new RegExp(input.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
        const found = stores.filter(s => pattern.test(s.shopName));
        match.$and = [{ $or: [{ name: pattern }, { category: pattern }, { shopId: { $in: found.map(s => s._id) } },
          { shopId: { $exists: false }, jewellerId: { $in: found.map(s => s.jewellerId) } }] }];
      }
      const sort = input.sort?.startsWith('price-') ? { salePrice: input.sort === 'price-low' ? 1 : -1, _id: 1 } : { createdAt: -1, _id: -1 };
      const projection = Object.fromEntries(cardFields.split(' ').map(key => [key, 1]));
      projection.images = { $slice: [{ $ifNull: ['$images', []] }, 2] };
      const [result] = await Product.aggregate([
        { $match: match },
        ...(sort.salePrice ? [{ $addFields: { salePrice: price } }] : []),
        { $sort: sort },
        { $facet: { items: [{ $skip: (page - 1) * limit }, { $limit: limit }, { $project: projection }], count: [{ $count: 'total' }] } },
      ]);
      total = result.count[0]?.total || 0;
      products = result.items.map(({ _id, ...fields }) => ({ ...fields, id: String(_id) }));
    }
    if (view === 'home') visible = stores.slice(0, 3);
    if (view === 'cards') visible = stores;
    if (view === 'shop' && selected) visible = [selected, ...stores.filter(s => s !== selected).slice(0, 3)];
    if (view === 'product') visible = [...new Set(products.map(storeFor).filter(Boolean))];
    const featured = view === 'home' ? stores.filter(shop => shop.featured).slice(0, 2) : [];
    const ids = [...new Set([...visible, ...featured].map(shop => shop.id))];
    const details = ids.length ? await Shop.find({ ...filter, _id: { $in: ids } }).select(publicShopFields) : [];
    const cards = rows => rows.map(s => details.find(d => d.id === s.id)).filter(Boolean)
      .map(s => ({ ...s.toJSON(), ...summaries.get(s.id) }));
    const shops = cards(visible);
    if (view === 'home') directory.featuredShops = cards(featured);
    if (view === 'home' || view === 'listing') {
      for (const row of products) {
        const store = storeFor(row);
        if (store) row.store = { slug: store.slug, name: store.shopName, state: store.state, city: store.city };
      }
    }
    const options = view === 'listing' ? stores.filter(s => summaries.has(s.id)).map(s => ({ slug: s.slug, name: s.shopName })) : [];
    res.json({ data: { ...directory, shops, products, options, storeCount: stores.length, categories: [...new Set([...summaries.values()].flatMap(s => s.categories))] }, pagination: { page, total, limit } });
  };
}
