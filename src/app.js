import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { rateLimit } from 'express-rate-limit';
import { randomBytes, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { User, Session, Product, Shop, Visit, Category } from './models.js';
import { ApiError, authenticate, roles, assertOwner, errorHandler, hashToken, validate } from './middleware.js';
import { hashPassword, verifyPassword } from './passwords.js';
import * as schemas from './schemas.js';

export function createApp(config) {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => { req.id = randomUUID(); res.setHeader('X-Request-Id', req.id); next(); });
  app.use(helmet());
  app.use(cors({ origin: config.origins, credentials: true }));
  // Browser writes must come from a configured application, including requests through proxies.
  app.use((req, _res, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !config.origins.includes(req.get('origin'))) throw new ApiError(403, 'Untrusted request origin');
    next();
  });
  app.use(express.json({ limit: '256kb' }));
  app.use(cookieParser());
  app.use('/api', rateLimit({ windowMs: 60_000, limit: 200, standardHeaders: 'draft-8', legacyHeaders: false, message: { error: { message: 'Too many requests' } } }));
  const authLimit = rateLimit({ windowMs: 15 * 60_000, limit: 20, standardHeaders: 'draft-8', legacyHeaders: false, message: { error: { message: 'Too many authentication attempts; try again later' } } });
  const cookie = { httpOnly: true, secure: config.production, sameSite: 'lax', path: '/api/v1' };
  async function startSession(res, user, oldToken) {
    if (oldToken) await Session.deleteOne({ tokenHash: hashToken(oldToken) });
    const token = randomBytes(32).toString('hex');
    const maxAge = 8 * 60 * 60 * 1000;
    await Session.create({ tokenHash: hashToken(token), user: user.id, expiresAt: new Date(Date.now() + maxAge) });
    res.cookie('sonasathi_session', token, { ...cookie, maxAge });
  }
  app.get('/api/v1/health', (_req, res) => res.status(mongoose.connection.readyState === 1 ? 200 : 503).json({ data: { status: mongoose.connection.readyState === 1 ? 'ok' : 'unavailable' } }));
  app.use('/api/v1/auth', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  app.post('/api/v1/auth/register', authLimit, validate(schemas.registration), async (req, res) => {
    const { password, ...data } = req.body;
    const user = await User.create({ ...data, role: 'customer', passwordHash: await hashPassword(password) });
    await startSession(res, user, req.cookies.sonasathi_session);
    res.status(201).json({ data: user });
  });
  app.post('/api/v1/auth/login', authLimit, validate(schemas.credentials), async (req, res) => {
    const user = await User.findOne({ email: req.body.email }).select('+passwordHash');
    if (!user || !(await verifyPassword(req.body.password, user.passwordHash)) || user.status !== 'active') throw new ApiError(401, 'Invalid email or password');
    await startSession(res, user, req.cookies.sonasathi_session);
    res.json({ data: user });
  });
  app.get('/api/v1/auth/me', authenticate, (req, res) => res.json({ data: req.user }));
  app.post('/api/v1/auth/logout', async (req, res) => {
    if (req.cookies.sonasathi_session) await Session.deleteOne({ tokenHash: hashToken(req.cookies.sonasathi_session) });
    res.clearCookie('sonasathi_session', cookie).status(204).end();
  });
  const activeOwners = async () => {
    const users = await User.find({ role: 'jeweller', status: 'active' }).distinct('_id');
    return Shop.find({ status: 'active', jewellerId: { $in: users } }).distinct('jewellerId');
  };
  async function list(Model, query, req, res) {
    const { page, limit } = schemas.pageInput.parse(req.query);
    const [data, total] = await Promise.all([Model.find(query).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit), Model.countDocuments(query)]);
    res.json({ data, pagination: { page, limit, total } });
  }
  app.get('/api/v1/products', async (req, res) => {
    const filters = schemas.pageInput.parse(req.query);
    const query = { status: 'published', jewellerId: { $in: await activeOwners() } };
    if (filters.category) query.category = filters.category;
    if (filters.jewellerId) query.jewellerId.$eq = filters.jewellerId;
    if (filters.city) {
      const owners = await Shop.find({ city: filters.city, jewellerId: query.jewellerId }).distinct('jewellerId');
      query.jewellerId = { $in: owners };
    }
    await list(Product, query, req, res);
  });
  app.get('/api/v1/products/:id', async (req, res) => {
    const product = await Product.findOne({ _id: schemas.objectId.parse(req.params.id), status: 'published', jewellerId: { $in: await activeOwners() } });
    if (!product) throw new ApiError(404, 'Product not found');
    res.json({ data: product });
  });
  app.get('/api/v1/shops', async (req, res) => {
    const { city } = schemas.pageInput.parse(req.query);
    await list(Shop, { jewellerId: { $in: await activeOwners() }, ...(city ? { city } : {}) }, req, res);
  });
  app.get('/api/v1/categories', async (_req, res) => res.json({ data: await Category.find({ active: true }).sort({ name: 1 }) }));

  const manage = express.Router();
  app.use('/api/v1/manage', authenticate, roles('admin', 'jeweller'), (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }, manage);
  const ownerFilter = req => req.user.role === 'admin' ? {} : { jewellerId: req.user.id };
  manage.get('/products', (req, res) => list(Product, ownerFilter(req), req, res));
  manage.post('/products', validate(schemas.productInput.extend({ jewellerId: schemas.objectId.optional() })), async (req, res) => {
    const jewellerId = req.user.role === 'admin' ? req.body.jewellerId : req.user.id;
    if (!jewellerId || !(await User.exists({ _id: jewellerId, role: 'jeweller', status: 'active' }))) throw new ApiError(400, 'An active jeweller is required');
    if ((req.body.offerAmount || 0) > req.body.actualPrice) throw new ApiError(400, 'Offer cannot exceed price');
    res.status(201).json({ data: await Product.create({ ...req.body, jewellerId }) });
  });
  manage.patch('/products/:id', validate(schemas.productInput.partial()), async (req, res) => {
    const product = await Product.findById(schemas.objectId.parse(req.params.id));
    if (!product) throw new ApiError(404, 'Product not found');
    assertOwner(req.user, product.jewellerId);
    Object.assign(product, req.body);
    if (product.offerAmount > product.actualPrice) throw new ApiError(400, 'Offer cannot exceed price');
    await product.save(); res.json({ data: product });
  });
  manage.delete('/products/:id', async (req, res) => {
    const product = await Product.findById(schemas.objectId.parse(req.params.id));
    if (!product) throw new ApiError(404, 'Product not found');
    assertOwner(req.user, product.jewellerId);
    await product.deleteOne(); res.status(204).end();
  });
  manage.get('/shops', (req, res) => list(Shop, ownerFilter(req), req, res));
  manage.put('/shops/:jewellerId', validate(schemas.shopInput), async (req, res) => {
    const jewellerId = schemas.objectId.parse(req.params.jewellerId);
    assertOwner(req.user, jewellerId);
    if (!(await User.exists({ _id: jewellerId, role: 'jeweller' }))) throw new ApiError(404, 'Jeweller not found');
    res.json({ data: await Shop.findOneAndUpdate({ jewellerId }, { $set: req.body }, { upsert: true, new: true, runValidators: true }) });
  });
  manage.get('/visits', (req, res) => list(Visit, ownerFilter(req), req, res));
  manage.patch('/visits/:id', validate(schemas.visitStatusInput), async (req, res) => {
    const visit = await Visit.findById(schemas.objectId.parse(req.params.id));
    if (!visit) throw new ApiError(404, 'Visit not found');
    assertOwner(req.user, visit.jewellerId);
    visit.status = req.body.status; await visit.save(); res.json({ data: visit });
  });
  manage.get('/users', roles('admin'), (req, res) => list(User, {}, req, res));
  manage.post('/jewellers', roles('admin'), validate(schemas.jewellerInput), async (req, res) => {
    const { password, ...data } = req.body;
    res.status(201).json({ data: await User.create({ ...data, role: 'jeweller', passwordHash: await hashPassword(password) }) });
  });
  manage.patch('/users/:id', roles('admin'), validate(schemas.statusInput), async (req, res) => {
    const id = schemas.objectId.parse(req.params.id);
    if (id === req.user.id) throw new ApiError(400, 'Cannot disable your own account');
    const user = await User.findByIdAndUpdate(id, { $set: req.body }, { new: true, runValidators: true });
    if (!user) throw new ApiError(404, 'User not found');
    if (user.status === 'inactive') await Session.deleteMany({ user: id });
    res.json({ data: user });
  });
  manage.post('/categories', roles('admin'), validate(schemas.categoryInput), async (req, res) => res.status(201).json({ data: await Category.create(req.body) }));
  manage.patch('/categories/:id', roles('admin'), validate(schemas.categoryInput.partial()), async (req, res) => {
    const category = await Category.findByIdAndUpdate(schemas.objectId.parse(req.params.id), { $set: req.body }, { new: true, runValidators: true });
    if (!category) throw new ApiError(404, 'Category not found');
    res.json({ data: category });
  });
  app.post('/api/v1/visits', authenticate, roles('customer'), validate(schemas.visitInput), async (req, res) => {
    const product = await Product.findOne({ _id: req.body.productId, status: 'published', jewellerId: { $in: await activeOwners() } });
    if (!product) throw new ApiError(404, 'Product not found');
    res.status(201).json({ data: await Visit.create({ ...req.body, customerId: req.user.id, jewellerId: product.jewellerId }) });
  });
  app.get('/api/v1/visits', authenticate, roles('customer'), (req, res) => { res.set('Cache-Control', 'no-store'); return list(Visit, { customerId: req.user.id }, req, res); });
  app.use((_req, _res, next) => next(new ApiError(404, 'Route not found')));
  app.use(errorHandler);
  return app;
}
