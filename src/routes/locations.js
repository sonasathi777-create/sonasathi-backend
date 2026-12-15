import express from 'express';
import { z } from 'zod';
import { State, City, Shop, AuditLog } from '../models.js';
import { ApiError, roles, validate } from '../middleware.js';
import { objectId } from '../schemas.js';
import { importIndiaLocations, locationSlug } from '../services/locations.js';

const text = z.string().trim().min(1).max(120);
export const stateInput = z.object({ name: text, code: z.string().trim().min(2).max(100).regex(/^[a-zA-Z0-9-]+$/).transform(s => s.toLowerCase()), kind: z.enum(['state', 'unionTerritory']), active: z.boolean().default(true) }).strict();
export const cityInput = z.object({ stateId: objectId, name: text, active: z.boolean().default(true), latitude: z.number().min(-90).max(90).optional(), longitude: z.number().min(-180).max(180).optional() }).strict().refine(v => (v.latitude === undefined) === (v.longitude === undefined), 'Provide both latitude and longitude');
const live = { deletedAt: { $exists: false } };
export function locationManagementRoutes() {
  const router = express.Router();
  // The existing platform-wide admin role is presented as Super Admin in the UI.
  router.use(roles('admin'));
  const audit = (req, action, target) => AuditLog.create({ actorId: req.user._id, action: `location.${action}`, targetType: target.constructor.modelName, targetId: target._id });
  router.get('/states', async (_req, res) => res.json({ data: await State.find(live).sort({ name: 1 }) }));
  router.get('/cities', async (req, res) => {
    const stateId = objectId.parse(req.query.stateId);
    res.json({ data: await City.find({ stateId, ...live }).sort({ name: 1 }) });
  });
  router.post('/import-india', async (req, res) => {
    const data = await importIndiaLocations();
    await AuditLog.create({ actorId: req.user._id, action: 'location.import-india', targetType: 'State', changes: data });
    res.json({ data });
  });
  router.post('/states', validate(stateInput), async (req, res) => {
    const state = await State.create(req.body); await audit(req, 'state.created', state); res.status(201).json({ data: state });
  });
  router.put('/states/:id', validate(stateInput), async (req, res) => {
    const state = await State.findOne({ _id: objectId.parse(req.params.id), ...live });
    if (!state) throw new ApiError(404, 'State not found');
    const oldName = state.name;
    Object.assign(state, req.body); await state.save();
    if (oldName !== state.name) await Shop.updateMany({ $or: [{ stateId: state._id }, { state: oldName }] }, { $set: { state: state.name } });
    await audit(req, 'state.updated', state); res.json({ data: state });
  });
  router.delete('/states/:id', async (req, res) => {
    const state = await State.findOne({ _id: objectId.parse(req.params.id), ...live });
    if (!state) throw new ApiError(404, 'State not found');
    if (await City.exists({ stateId: state._id, ...live }) || await Shop.exists({ $or: [{ stateId: state._id }, { state: state.name }] })) throw new ApiError(409, 'Remove this state’s cities and reassign its shops before deleting it. You can disable it instead.');
    state.active = false; state.deletedAt = new Date(); await state.save(); await audit(req, 'state.deleted', state); res.status(204).end();
  });
  const saveCity = async (req, res) => {
    const state = await State.findOne({ _id: req.body.stateId, ...live });
    if (!state) throw new ApiError(400, 'Choose an existing state');
    const city = req.params.id ? await City.findOne({ _id: objectId.parse(req.params.id), ...live }) : new City();
    if (!city) throw new ApiError(404, 'City not found');
    const previousState = city.stateId && await State.findById(city.stateId), oldName = city.name;
    const { latitude, longitude, ...body } = req.body;
    Object.assign(city, body, { slug: locationSlug(body.name), location: latitude === undefined ? undefined : { type: 'Point', coordinates: [longitude, latitude] }, approximate: true });
    if (!city.slug) throw new ApiError(400, 'City name must contain a letter or number');
    await city.save();
    if (oldName && (oldName !== city.name || String(previousState?._id) !== String(state._id))) await Shop.updateMany({ $or: [{ cityId: city._id }, { city: oldName, state: previousState?.name }] }, { $set: { city: city.name, state: state.name, cityId: city._id, stateId: state._id } });
    await audit(req, req.params.id ? 'city.updated' : 'city.created', city); res.status(req.params.id ? 200 : 201).json({ data: city });
  };
  router.post('/cities', validate(cityInput), saveCity);
  router.put('/cities/:id', validate(cityInput), saveCity);
  router.delete('/cities/:id', async (req, res) => {
    const city = await City.findOne({ _id: objectId.parse(req.params.id), ...live });
    if (!city) throw new ApiError(404, 'City not found');
    const state = await State.findById(city.stateId);
    if (await Shop.exists({ $or: [{ cityId: city._id }, { city: city.name, state: state?.name }] })) throw new ApiError(409, 'Reassign this city’s shops before deleting it. You can disable it instead.');
    city.active = false; city.deletedAt = new Date(); await city.save(); await audit(req, 'city.deleted', city); res.status(204).end();
  });
  return router;
}
export async function publicLocationDirectory(_req, res) {
  const states = await State.find({ ...live, active: true }).sort({ name: 1 });
  const cities = await City.find({ ...live, active: true, stateId: { $in: states.map(s => s._id) } }).select('name stateId location').sort({ name: 1 });
  res.json({ data: states.map(state => ({ id: state.id, name: state.name, code: state.code, kind: state.kind, cities: cities.filter(c => String(c.stateId) === state.id) })) });
}
