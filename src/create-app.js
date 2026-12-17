import { locationManagementRoutes, publicLocationDirectory } from './routes/locations.js';
import express from 'express';
import { cataloguePage } from './routes/catalogue.js';
import helmet from 'helmet';
import morgan from 'morgan';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { rateLimit } from 'express-rate-limit';
import { randomBytes, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { User, Session, Product, Shop, Visit, Category, State, City, MediaAsset, AuditLog, NotificationOutbox, PlatformSetting } from './models.js';
import { ApiError, authenticate, roles, assertOwner, errorHandler, hashToken, adminTokenHash, passwordAdminFilter, validate } from './middleware.js';
import { hashPassword, verifyPassword } from './passwords.js';
import * as schemas from './schemas.js';
import { clerkMiddleware, createClerkClient } from '@clerk/express';
import { verifyWebhook } from '@clerk/express/webhooks';
import { clerkWebhook } from './routes/clerk-webhook.js';
import { createIdentityResolver } from './services/identity.js';
import { createCloudinaryProvider } from './providers/cloudinary.js';
import { createClerkProvisioner } from './providers/clerk.js';
import { createProvisioningService } from './services/provisioning.js';
import { mediaRoutes } from './routes/media.js';
import { z } from 'zod';
import { createMetalsProvider } from './providers/metals.js';
import { createGoldRateService, effectiveGoldRate } from './services/gold-rates.js';
import { calculatePrice } from './services/pricing.js';
import { goldRateRoutes, pricingPreview } from './routes/gold-rates.js';
import { visitingHoursRoutes } from './routes/visiting-hours.js';
import { availability, visibleShop, requestVisit, transitionVisit } from './services/bookings.js';
import { createResendProvider } from './providers/resend.js';
import { resendWebhook, notificationRoutes, notificationManagementRoutes } from './routes/notifications.js';
import { collectionRoutes } from './routes/collections.js';
import { MongoRateLimitStore } from './rate-limit-store.js';
import { browserMigrationRoutes } from './routes/browser-migration.js';

export function createApp(config, providers = {}) {
  return configureApp(express(), config, providers);
}

export function configureApp(app, config, providers = {}) {
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    // No proxy trust is configured by this application. Do not let an arbitrary
    // caller supply the host/protocol used by session verification.
    for (const header of ['x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-port', 'forwarded']) delete req.headers[header];
    req.id = randomUUID(); res.setHeader('X-Request-Id', req.id); next();
  });
  app.use(morgan((tokens, req, res) => {
    // Use the route template so path parameters and query strings stay private.
    const route = req.route?.path ?? '[unmatched]';
    return `${req.method} ${route} ${tokens.status(req, res) ?? '-'} ${tokens['response-time'](req, res) ?? '-'} ms requestId=${req.id}`;
  }));
  app.use(helmet());
  app.use(cors({ origin: config.origins, credentials: true }));
  const limiter = (prefix, windowMs, limit) => rateLimit({ windowMs, limit, standardHeaders: 'draft-8', legacyHeaders: false,
    ...(config.production ? { store: new MongoRateLimitStore(prefix) } : {}),
    handler: (req, res) => res.status(429).json({ error: { message: 'Too many requests; try again later', requestId: req.id } }),
  });
  app.use('/api/v1/webhooks', limiter('webhooks', 60000, 1000));
  app.locals.authProvider = config.authProvider || (config.production ? 'clerk' : 'legacy');
  const adminPasswordEnabled = app.locals.authProvider === 'admin-password';
  const sessionCookie = adminPasswordEnabled ? 'sonasathi_admin_session' : 'sonasathi_session';
  const sessionHash = adminPasswordEnabled ? adminTokenHash : hashToken;
  app.locals.demoDataVisible = config.demoDataVisible === true;
  const media = providers.media || createCloudinaryProvider(config.cloudinary || process.env);
  const rates = createGoldRateService(providers.metals || createMetalsProvider(process.env.METALS_DEV_API_KEY, process.env.METALS_DEV_REFERENCE_PURITY));
  const email = providers.email || createResendProvider(config.email || process.env);
  app.use('/api/v1/webhooks/resend', resendWebhook(email));
  let provision;
  if (app.locals.authProvider === 'clerk') {
    if (!config.clerk?.secretKey || !config.clerk.publishableKey || !config.clerk.signingSecret) throw new Error('Clerk configuration is required');
    const identityClient = createClerkClient({ secretKey: config.clerk.secretKey, publishableKey: config.clerk.publishableKey });
    provision = createProvisioningService({ media, identity: providers.identity || createClerkProvisioner(identityClient), rootFolder: config.rootFolder || 'sonasathi' });
    app.use(clerkMiddleware({ clerkClient: identityClient, secretKey: config.clerk.secretKey, publishableKey: config.clerk.publishableKey, jwtKey: config.clerk.jwtKey, authorizedParties: config.clerk.authorizedParties || config.origins }));
    app.locals.resolveIdentity = createIdentityResolver(id => identityClient.users.getUser(id));
    // Signed external webhooks intentionally precede browser Origin and JSON parsing.
    app.use('/api/v1/webhooks/clerk', clerkWebhook(req => verifyWebhook(req, { signingSecret: config.clerk.signingSecret })));
    app.use(['/api/v1/auth/register', '/api/v1/auth/login', '/api/v1/auth/logout'], (_req, _res, next) => next(new ApiError(410, 'Use Clerk account access and session management')));
  } else if (adminPasswordEnabled) {
    app.use('/api/v1/auth/register', (_req, _res, next) => next(new ApiError(403, 'Public registration is disabled')));
  } else if (config.production) throw new Error('Legacy authentication is disabled in production');
  // Browser writes must come from a configured application, including requests through proxies.
  app.use((req, _res, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !config.origins.includes(req.get('origin'))) throw new ApiError(403, 'Untrusted request origin');
    next();
  });
  app.use(express.json({ limit: '256kb' }));
  app.use(cookieParser());
  app.use('/api', limiter('api', 60000, config.production ? 200 : (config.testApiRateLimit || 200)));
  const authLimit = limiter('auth', 15 * 60000, 20);
  const cookie = { httpOnly: true, secure: config.production, sameSite: 'lax', path: '/api/v1' };
  async function startSession(res, user, oldToken) {
    if (oldToken) await Session.deleteOne({ tokenHash: sessionHash(oldToken) });
    const token = randomBytes(32).toString('hex');
    const maxAge = 8 * 60 * 60 * 1000;
    await Session.create({ tokenHash: sessionHash(token), user: user.id, expiresAt: new Date(Date.now() + maxAge) });
    res.cookie(sessionCookie, token, { ...cookie, maxAge });
  }
  app.get('/api/v1/health', (_req, res) => res.json({ data: { status: 'ok' } }));
  app.use('/api/v1/auth', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  app.post('/api/v1/auth/register', authLimit, validate(schemas.registration), async (req, res) => {
    const { password, ...data } = req.body;
    const user = await User.create({ ...data, role: 'customer', passwordHash: await hashPassword(password) });
    await startSession(res, user, req.cookies.sonasathi_session);
    res.status(201).json({ data: user });
  });
  app.post('/api/v1/auth/login', authLimit, validate(schemas.credentials), async (req, res) => {
    const user = await User.findOne({ email: req.body.email, ...(adminPasswordEnabled ? passwordAdminFilter : {}) }).select('+passwordHash');
    if (!user || !(await verifyPassword(req.body.password, user.passwordHash)) || user.status !== 'active') throw new ApiError(401, 'Invalid email or password');
    await startSession(res, user, req.cookies[sessionCookie]);
    res.json({ data: user });
  });
  app.get('/api/v1/auth/me', authenticate, (req, res) => res.json({ data: req.user }));
  app.use('/api/v1/users/me/notifications', authenticate, notificationRoutes());
  app.use('/api/v1', (req, res, next) => {
    if (req.path === '/wishlist' || req.path.startsWith('/wishlist/') || req.path === '/cart' || req.path.startsWith('/cart/')) return authenticate(req, res, () => roles('customer')(req, res, next));
    next();
  }, collectionRoutes());
  app.get('/api/v1/users/me', authenticate, (req, res) => res.json({ data: req.user }));
  app.patch('/api/v1/users/me', authenticate, validate(z.object({ displayName: z.string().trim().min(1).max(200).optional(), phone: z.string().trim().max(30).optional() }).strict()), async (req, res) => {
    Object.assign(req.user, req.body); await req.user.save(); res.json({ data: req.user });
  });
  app.post('/api/v1/auth/logout', async (req, res) => {
    if (req.cookies[sessionCookie]) await Session.deleteOne({ tokenHash: sessionHash(req.cookies[sessionCookie]) });
    res.clearCookie(sessionCookie, cookie).status(204).end();
  });
  const demoFilter = app.locals.demoDataVisible ? {} : { isDemo: { $ne: true } };
  const activeShops = async () => {
    const users = await User.find({ role: 'jeweller', status: 'active', deletedAt: { $exists: false }, ...demoFilter }).distinct('_id');
    return Shop.find({ status: 'active', jewellerId: { $in: users }, ...demoFilter }).distinct('_id');
  };
  const publicProductScope = async () => {
    const shops = await activeShops();
    const owners = await Shop.find({ _id: { $in: shops } }).distinct('jewellerId');
    // Legacy records without shopId are exposed only for an unambiguous single store.
    const singleOwners = await Shop.aggregate([{ $match: { jewellerId: { $in: owners } } }, { $group: { _id: '$jewellerId', count: { $sum: 1 } } }, { $match: { count: 1 } }]);
    return { $or: [{ shopId: { $in: shops } }, { shopId: { $exists: false }, jewellerId: { $in: singleOwners.map(o => o._id) } }] };
  };
  const publicProductFields = 'name slug category categoryId jewellerId shopId purity weight actualPrice offerAmount description images mediaAssetIds huid huid2 netGoldWeight grossWeight stoneName stoneDetails stoneCharges productAttributes metal featured availability legacyId source isDemo priceSnapshot createdAt updatedAt';
  const publicShopFields = 'featured ownerPortraitUrl portraitIsIllustration stationLandmark shopName slug jewellerId description address city state pin phone whatsapp email logoUrl bannerUrl gallery location coordinateAccuracy area specialty isDemo createdAt updatedAt';
  app.get('/api/v1/catalogue', cataloguePage({ activeShops, demoFilter, publicShopFields, publicProductFields }));
  async function list(Model, query, req, res, projection, enrich) {
    const { page, limit, sort } = schemas.pageInput.parse(req.query);
    const ordering = sort === 'price-asc' ? { actualPrice: 1, _id: 1 } : sort === 'price-desc' ? { actualPrice: -1, _id: 1 } : sort === 'name' ? { name: 1, _id: 1 } : { createdAt: -1, _id: -1 };
    const [data, total] = await Promise.all([Model.find(query).select(projection || '').sort(ordering).skip((page - 1) * limit).limit(limit), Model.countDocuments(query)]);
    res.json({ data: enrich ? await enrich(data) : data, pagination: { page, limit, total } });
  }
  app.get('/api/v1/products', async (req, res) => {
    const filters = schemas.pageInput.parse(req.query);
    const query = { status: 'published', ...await publicProductScope(), ...demoFilter };
    if (filters.category) query.category = filters.category;
    if (filters.category) {
      const category = await Category.findOne({ $or: [{ slug: filters.category }, { name: filters.category }, { aliases: filters.category }], active: true });
      if (category) query.category = category.name;
    }
    if (filters.metal) query.metal = filters.metal;
    if (filters.purity) query.purity = filters.purity;
    if (filters.featured !== undefined) query.featured = filters.featured;
    if (filters.minPrice !== undefined || filters.maxPrice !== undefined) query.actualPrice = { ...(filters.minPrice !== undefined ? { $gte: filters.minPrice } : {}), ...(filters.maxPrice !== undefined ? { $lte: filters.maxPrice } : {}) };
    if (filters.q) query.name = { $regex: filters.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
    if (filters.jewellerId) query.jewellerId = filters.jewellerId;
    if (filters.city || filters.state) {
      const shops = await Shop.find({ _id: { $in: await activeShops() }, ...(filters.city ? { city: filters.city } : {}), ...(filters.state ? { state: filters.state } : {}) }).distinct('_id');
      query.shopId = { $in: shops };
    }
    await list(Product, query, req, res, publicProductFields);
  });
  app.get('/api/v1/products/:id', async (req, res) => {
    const identifier = /^\d+$/.test(req.params.id) ? { source: 'storefront', legacyId: req.params.id } : { _id: schemas.objectId.parse(req.params.id) };
    const product = await Product.findOne({ ...identifier, status: 'published', ...await publicProductScope(), ...demoFilter }).select(publicProductFields);
    if (!product) throw new ApiError(404, 'Product not found');
    res.json({ data: product });
  });
  app.get('/api/v1/products/:id/related', async (req, res) => {
    const identifier = /^\d+$/.test(req.params.id) ? { source: 'storefront', legacyId: req.params.id } : { _id: schemas.objectId.parse(req.params.id) };
    const product = await Product.findOne({ ...identifier, status: 'published', ...await publicProductScope(), ...demoFilter });
    if (!product) throw new ApiError(404, 'Product not found');
    await list(Product, { _id: { $ne: product._id }, category: product.category, status: 'published', ...await publicProductScope(), ...demoFilter }, req, res, publicProductFields);
  });
  app.get('/api/v1/shops', async (req, res) => {
    const { city, state } = schemas.pageInput.parse(req.query);
    await list(Shop, { _id: { $in: await activeShops() }, ...(city ? { city } : {}), ...(state ? { state } : {}), ...demoFilter }, req, res, publicShopFields);
  });
  app.get('/api/v1/shops/:slug', async (req, res) => {
    const slug = z.string().regex(/^[a-z0-9-]+$/).max(200).parse(req.params.slug);
    const shop = await Shop.findOne({ slug, _id: { $in: await activeShops() }, ...demoFilter }).select(publicShopFields);
    if (!shop) throw new ApiError(404, 'Shop not found');
    res.json({ data: shop });
  });
  app.get('/api/v1/shops/:slug/availability', async (req, res) => {
    const date = z.iso.date().parse(req.query.date);
    const shop = await visibleShop(req.params.slug, { demoDataVisible: app.locals.demoDataVisible });
    res.json({ data: await availability(shop, date) });
  });
  app.get('/api/v1/shops/:slug/products', async (req, res) => {
    const shop = await visibleShop(req.params.slug, { demoDataVisible: app.locals.demoDataVisible });
    const scope = await Shop.countDocuments({ jewellerId: shop.jewellerId }) === 1 ? { $or: [{ shopId: shop._id }, { shopId: { $exists: false } }] } : { shopId: shop._id };
    await list(Product, { jewellerId: shop.jewellerId, ...scope, status: 'published', ...demoFilter }, req, res, publicProductFields);
  });
  app.get('/api/v1/categories', async (_req, res) => res.json({ data: await Category.find({ active: true }).select('name slug description active artwork aliases sortOrder').sort({ sortOrder: 1, name: 1 }) }));
  app.get('/api/v1/locations', publicLocationDirectory);
  app.get('/api/v1/states', async (_req, res) => res.json({ data: await State.find({ active: true, deletedAt: { $exists: false } }).select('name code kind').sort({ name: 1 }) }));
  app.get('/api/v1/cities', async (req, res) => {
    const state = schemas.objectId.parse(req.query.stateId);
    if (!await State.exists({ _id: state, active: true, deletedAt: { $exists: false } })) return res.json({ data: [] });
    res.json({ data: await City.find({ stateId: state, active: true, deletedAt: { $exists: false } }).select('name slug stateId location approximate').sort({ name: 1 }).limit(500) });
  });
  app.get('/api/v1/ready', (_req, res) => res.status(mongoose.connection.readyState === 1 ? 200 : 503).json({ data: { ready: mongoose.connection.readyState === 1, authProvider: app.locals.authProvider, adminPasswordEnabled, demoDataVisible: app.locals.demoDataVisible } }));
  app.get('/api/v1/gold-rates/current', async (req, res) => {
    const purity = z.enum(['9K','10K','14K','18K','20K','22K','24K']).default('24K').parse(req.query.purity);
    res.json({ data: await effectiveGoldRate(undefined, purity) });
  });

  const manage = express.Router();
  manage.use('/locations', locationManagementRoutes());
  app.use('/api/v1/manage', authenticate, roles('admin', 'jeweller'), (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }, manage);
  const ownerFilter = req => req.user.role === 'admin' ? {} : { jewellerId: req.user.id };
  manage.use('/media', mediaRoutes(media, { rootFolder: config.rootFolder || 'sonasathi' }));
  manage.use('/gold-rates', goldRateRoutes(rates));
  manage.use(visitingHoursRoutes());
  manage.use('/notifications', notificationManagementRoutes());
  manage.use('/migrations', browserMigrationRoutes());
  manage.post('/pricing/preview', pricingPreview);
  manage.get('/dashboard', async (req, res) => {
    const scope = ownerFilter(req);
    const admin = req.user.role === 'admin';
    const [products, published, shops, visits, pendingVisits, owners, jewellers] = await Promise.all([
      Product.countDocuments(scope), Product.countDocuments({ ...scope, status: 'published' }), Shop.countDocuments(scope), Visit.countDocuments(scope), Visit.countDocuments({ ...scope, status: 'New' }),
      admin ? Product.aggregate([{ $group: {
        _id: '$jewellerId', count: { $sum: 1 }, images: { $sum: { $size: { $ifNull: ['$images', []] } } },
      } }]) : [],
      admin ? User.countDocuments({ role: 'jeweller' }) : undefined,
    ]);
    const totals = admin ? {
      jewellers, images: owners.reduce((sum, row) => sum + row.images, 0),
      productsByJeweller: Object.fromEntries(owners.map(row => [String(row._id), row.count])),
    } : {};
    res.json({ data: { products, published, shops, visits, pendingVisits, ...totals } });
  });
  manage.get('/audit-logs', roles('admin'), (req, res) => list(AuditLog, {}, req, res));
  manage.get('/settings', async (req, res) => {
    const key = req.user.role === 'admin' ? 'platform.preferences' : `jeweller.${req.user.id}.preferences`;
    res.json({ data: (await PlatformSetting.findOne({ key }))?.value || {} });
  });
  manage.patch('/settings', validate(z.object({ currency: z.literal('INR').optional(), timezone: z.literal('Asia/Kolkata').optional(), compactTables: z.boolean().optional(), notifications: z.boolean().optional() }).strict()), async (req, res) => {
    const key = req.user.role === 'admin' ? 'platform.preferences' : `jeweller.${req.user.id}.preferences`;
    const settings = await PlatformSetting.findOneAndUpdate({ key }, { $set: Object.fromEntries(Object.entries(req.body).map(([k, v]) => [`value.${k}`, v]).concat([['updatedBy', req.user._id]])), $inc: { version: 1 } }, { upsert: true, returnDocument: 'after', runValidators: true });
    res.json({ data: settings.value });
  });
  manage.get('/categories', (req, res) => {
    const { include } = schemas.pageInput.extend({ include: z.literal('counts').optional() }).strict().parse(req.query);
    if (include && req.user.role !== 'admin') throw new ApiError(403, 'Administrator access required');
    return list(Category, {}, req, res, undefined, include && (async categories => {
      const rows = await Product.aggregate([
        { $match: { category: { $in: categories.map(c => c.name) } } },
        { $group: { _id: '$category', count: { $sum: 1 } } },
      ]);
      const counts = new Map(rows.map(row => [row._id, row.count]));
      return categories.map(c => ({ ...c.toJSON(), productCount: counts.get(c.name) || 0 }));
    }));
  });
  manage.get('/products/:id', async (req, res) => {
    const product = await Product.findById(schemas.objectId.parse(req.params.id));
    if (!product) throw new ApiError(404, 'Product not found');
    assertOwner(req.user, product.jewellerId); res.json({ data: product });
  });
  manage.post('/products/:id/duplicate', async (req, res) => {
    const original = await Product.findById(schemas.objectId.parse(req.params.id));
    if (!original) throw new ApiError(404, 'Product not found');
    assertOwner(req.user, original.jewellerId);
    const fields = Object.keys(schemas.productInput.shape).filter(key => !['images','mediaAssetIds','slug'].includes(key));
    const data = Object.fromEntries(fields.filter(key => original[key] !== undefined).map(key => [key, original[key]]));
    const product = await Product.create({ ...data, name: `${original.name.slice(0, 190)} (copy)`, jewellerId: original.jewellerId, categoryId: original.categoryId, shopId: original.shopId, isDemo: original.isDemo, status: 'draft', images: [], mediaAssetIds: [] });
    res.status(201).json({ data: product });
  });
  async function validateMedia(ownerId, ids) {
    if (ids && await MediaAsset.countDocuments({ _id: { $in: ids }, jewellerId: ownerId, status: 'active' }) !== new Set(ids).size) throw new ApiError(403, 'Image ownership or availability is invalid');
  }
  async function productRelationships(product) {
    const category = await Category.findOne({ $or: [{ name: product.category }, { slug: product.category }, { aliases: product.category }] });
    if (!category || product.status === 'published' && !category.active) throw new ApiError(400, 'Choose an existing active category before publication');
    const candidates = product.shopId ? await Shop.find({ _id: product.shopId, jewellerId: product.jewellerId }) : await Shop.find({ jewellerId: product.jewellerId }).limit(2);
    if (!candidates.length) throw new ApiError(400, 'Choose a shop belonging to this jeweller');
    if (candidates.length !== 1) throw new ApiError(409, 'This jeweller has multiple stores. Choose a shop for the product.');
    const shop = candidates[0];
    product.categoryId = category._id; product.category = category.name; product.shopId = shop._id;
  }
  // Literal substring search keeps punctuation in names and IDs safe.
  function searchFields(q, fields) {
    if (!q) return {};
    const pattern = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return { $expr: { $regexMatch: {
      input: { $concat: fields.flatMap(field => [{ $ifNull: [{ $toString: field }, ''] }, ' ']) },
      regex: { $literal: pattern }, options: 'i',
    } } };
  }
  const productList = schemas.pageInput.extend({
    shopId: schemas.objectId.optional(), status: z.enum(['draft', 'published', 'unpublished']).optional(),
    view: z.literal('options').optional(),
  }).strict();
  manage.get('/products', (req, res) => {
    const { q, status, shopId, jewellerId, view } = productList.parse(req.query);
    const query = { ...ownerFilter(req), ...searchFields(q, ['$name', '$category', '$_id']) };
    if (status) query.status = status;
    if (shopId) query.shopId = shopId;
    if (jewellerId && req.user.role === 'admin') query.jewellerId = jewellerId;
    return list(Product, query, req, res, view ? 'name jewellerId' : undefined);
  });
  manage.post('/products', validate(schemas.productInput.extend({ jewellerId: schemas.objectId.optional() })), async (req, res) => {
    const jewellerId = req.user.role === 'admin' ? req.body.jewellerId : req.user.id;
    if (!jewellerId || !(await User.exists({ _id: jewellerId, role: 'jeweller', status: 'active' }))) throw new ApiError(400, 'An active jeweller is required');
    if ((req.body.offerAmount || 0) > req.body.actualPrice) throw new ApiError(400, 'Offer cannot exceed price');
    await validateMedia(jewellerId, req.body.mediaAssetIds);
    const data = { ...req.body, jewellerId };
    await productRelationships(data);
    const snapshot = calculatePrice(req.body, req.body.pricingMode === 'breakdown' ? await effectiveGoldRate(jewellerId, req.body.purity) : null);
    res.status(201).json({ data: await Product.create({ ...data, actualPrice: snapshot.actualPricePaise / 100, offerAmount: snapshot.sellingDiscountPaise / 100, priceSnapshot: snapshot }) });
  });
  manage.patch('/products/:id', validate(schemas.productInput.partial()), async (req, res) => {
    const product = await Product.findById(schemas.objectId.parse(req.params.id));
    if (!product) throw new ApiError(404, 'Product not found');
    assertOwner(req.user, product.jewellerId);
    await validateMedia(product.jewellerId, req.body.mediaAssetIds);
    if (req.body.mediaAssetIds) req.body.images = (await MediaAsset.find({ _id: { $in: req.body.mediaAssetIds } })).map(a => a.secureUrl);
    Object.assign(product, req.body);
    await productRelationships(product);
    const snapshot = calculatePrice(product, product.pricingMode === 'breakdown' ? await effectiveGoldRate(product.jewellerId, product.purity) : null);
    product.actualPrice = snapshot.actualPricePaise / 100; product.offerAmount = snapshot.sellingDiscountPaise / 100; product.priceSnapshot = snapshot;
    if (product.offerAmount > product.actualPrice) throw new ApiError(400, 'Offer cannot exceed price');
    await product.save(); res.json({ data: product });
  });
  manage.delete('/products/:id', async (req, res) => {
    const product = await Product.findById(schemas.objectId.parse(req.params.id));
    if (!product) throw new ApiError(404, 'Product not found');
    assertOwner(req.user, product.jewellerId);
    if (await Visit.exists({ productId: product._id })) { product.status = 'unpublished'; product.archivedAt = new Date(); await product.save(); }
    else await product.deleteOne();
    res.status(204).end();
  });
  manage.get('/shops', (req, res) => list(Shop, ownerFilter(req), req, res));
  manage.post('/shops', validate(schemas.shopInput.extend({ jewellerId: schemas.objectId.optional() })), async (req, res) => {
    const owner = req.user.role === 'admin' ? req.body.jewellerId : req.user.id;
    if (!owner || !await User.exists({ _id: owner, role: 'jeweller' })) throw new ApiError(400, 'Choose a jeweller');
    const shop = await Shop.create({ ...req.body, jewellerId: owner });
    res.status(201).json({ data: shop });
  });
  manage.patch('/shops/by-id/:id', validate(schemas.shopInput.partial()), async (req, res) => {
    const shop = await Shop.findById(schemas.objectId.parse(req.params.id));
    if (!shop) throw new ApiError(404, 'Shop not found');
    assertOwner(req.user, shop.jewellerId);
    Object.assign(shop, req.body); await shop.save(); res.json({ data: shop });
  });
  manage.put('/shops/:jewellerId', validate(schemas.shopInput), async (req, res) => {
    const jewellerId = schemas.objectId.parse(req.params.jewellerId);
    assertOwner(req.user, jewellerId);
    if (!(await User.exists({ _id: jewellerId, role: 'jeweller' }))) throw new ApiError(404, 'Jeweller not found');
    if (await Shop.countDocuments({ jewellerId }) > 1) throw new ApiError(409, 'Multiple stores exist; update a specific shop by ID');
    res.json({ data: await Shop.findOneAndUpdate({ jewellerId }, { $set: req.body }, { upsert: true, returnDocument: 'after', runValidators: true }) });
  });
  const visitList = schemas.pageInput.extend({
    status: z.enum(['New', 'Contacted', 'Confirmed', 'Visited', 'Completed', 'Cancelled']).optional(),
    include: z.literal('product').optional(),
  }).strict();
  manage.get('/visits', (req, res) => {
    const { q, status, include } = visitList.parse(req.query);
    const query = { ...ownerFilter(req), ...searchFields(q, ['$customerName', '$mobile', '$email']) };
    if (status) query.status = status;
    return list(Visit, query, req, res, undefined, include && (async visits => {
      const products = await Product.find({ ...ownerFilter(req), _id: { $in: visits.map(v => v.productId) } }).select('name');
      const names = new Map(products.map(p => [p.id, p.name]));
      return visits.map(v => ({ ...v.toJSON(), productName: names.get(String(v.productId)) }));
    }));
  });
  manage.post('/visits', validate(schemas.visitInput), async (req, res) => {
    const product = await Product.findById(req.body.productId);
    if (!product) throw new ApiError(404, 'Product not found');
    assertOwner(req.user, product.jewellerId);
    const customer = await User.findOne({ email: req.body.email.toLowerCase(), role: 'customer', status: 'active', emailVerified: true, isDemo: { $ne: true } });
    if (!customer) throw new ApiError(409, 'An existing verified customer account is required; ask the customer to register first');
    res.status(201).json({ data: await requestVisit(customer, req.body, req.get('Idempotency-Key')) });
  });
  manage.patch('/visits/:id', validate(schemas.visitStatusInput), async (req, res) => {
    res.json({ data: await transitionVisit(req.user, schemas.objectId.parse(req.params.id), req.body.status, req.body) });
  });
  manage.get('/users', roles('admin'), (req, res) => {
    const { role, include } = schemas.pageInput.extend({
      role: z.literal('jeweller').optional(), include: z.literal('shops').optional(),
    }).strict().parse(req.query);
    if (include && !role) throw new ApiError(400, 'Select the jeweller role to include shops');
    return list(User, role ? { role } : {}, req, res, undefined, include && (async users => {
      const shops = await Shop.find({ jewellerId: { $in: users.map(user => user._id) } }).sort({ createdAt: -1, _id: -1 });
      const byOwner = new Map();
      for (const shop of shops) {
        const id = String(shop.jewellerId);
        if (!byOwner.has(id)) byOwner.set(id, []);
        byOwner.get(id).push(shop);
      }
      return users.map(user => ({ ...user.toJSON(), shops: byOwner.get(user.id) || [] }));
    }));
  });
  if (adminPasswordEnabled) manage.post('/jewellers', roles('admin'), (_req, _res, next) => next(new ApiError(503, 'Jeweller provisioning requires Clerk')));
  manage.post('/jewellers', roles('admin'), validate(app.locals.authProvider === 'clerk' ? z.object({ name: z.string().trim().min(1).max(200), email: z.email().transform(v => v.toLowerCase()), phone: z.string().max(30).optional() }).strict() : schemas.jewellerInput), async (req, res) => {
    if (app.locals.authProvider === 'clerk') {
      const user = await User.create({ ...req.body, role: 'jeweller', status: 'inactive', provisioningStatus: 'pending' });
      return res.status(201).json({ data: await provision(user.id, req.user._id) });
    }
    const { password, ...data } = req.body;
    res.status(201).json({ data: await User.create({ ...data, role: 'jeweller', passwordHash: await hashPassword(password) }) });
  });
  manage.post('/jewellers/:id/retry-provisioning', roles('admin'), async (req, res) => {
    if (!provision) throw new ApiError(503, 'Clerk provisioning is not enabled');
    res.json({ data: await provision(schemas.objectId.parse(req.params.id), req.user._id) });
  });
  manage.patch('/users/:id', roles('admin'), validate(schemas.statusInput), async (req, res) => {
    const id = schemas.objectId.parse(req.params.id);
    if (id === req.user.id) throw new ApiError(400, 'Cannot disable your own account');
    const existingUser = await User.findById(id);
    if (req.body.status === 'active' && !existingUser?.isDemo && existingUser?.provisioningStatus && existingUser.provisioningStatus !== 'ready') throw new ApiError(409, 'Complete jeweller provisioning before activation');
    const user = await User.findByIdAndUpdate(id, { $set: req.body }, { returnDocument: 'after', runValidators: true });
    if (!user) throw new ApiError(404, 'User not found');
    if (user.status === 'inactive') await Session.deleteMany({ user: id });
    res.json({ data: user });
  });
  manage.post('/categories', roles('admin'), validate(schemas.categoryInput), async (req, res) => res.status(201).json({ data: await Category.create(req.body) }));
  manage.patch('/categories/:id', roles('admin'), validate(schemas.categoryInput.partial()), async (req, res) => {
    const category = await Category.findByIdAndUpdate(schemas.objectId.parse(req.params.id), { $set: req.body }, { returnDocument: 'after', runValidators: true });
    if (!category) throw new ApiError(404, 'Category not found');
    res.json({ data: category });
  });
  app.post('/api/v1/visits', authenticate, roles('customer'), validate(schemas.visitInput), async (req, res) => {
    res.status(201).json({ data: await requestVisit(req.user, req.body, req.get('Idempotency-Key')) });
  });
  app.get(['/api/v1/visits', '/api/v1/visits/my'], authenticate, roles('customer'), (req, res) => { res.set('Cache-Control', 'no-store'); return list(Visit, { customerId: req.user.id }, req, res); });
  app.get('/api/v1/visits/:id', authenticate, roles('customer'), async (req, res) => {
    const visit = await Visit.findOne({ _id: schemas.objectId.parse(req.params.id), customerId: req.user._id });
    if (!visit) throw new ApiError(404, 'Visit not found');
    res.json({ data: visit });
  });
  app.patch('/api/v1/visits/:id/cancel', authenticate, roles('customer'), validate(z.object({ reason: z.string().max(500).optional(), expectedVersion: z.number().int().min(0).optional() }).strict()), async (req, res) => {
    res.json({ data: await transitionVisit(req.user, schemas.objectId.parse(req.params.id), 'Cancelled', req.body) });
  });
  app.use((_req, _res, next) => next(new ApiError(404, 'Route not found')));
  app.use(errorHandler);
  return app;
}
