import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { createApp } from '../src/create-app.js';
import { User, State, City, Shop } from '../src/models.js';
import { hashPassword } from '../src/passwords.js';

let mongo, app, admin, jeweller, customer, owner;
const origin = 'http://localhost:3000';
before(async () => {
  mongo = await MongoMemoryServer.create({ binary: { version: '7.0.24' } });
  await mongoose.connect(mongo.getUri('locations_test'));
  await Promise.all([User.init(), State.init(), City.init(), Shop.init()]);
  const passwordHash = await hashPassword('LocationTest123!');
  const users = await User.create(['admin', 'jeweller', 'customer'].map(role => ({ name: role, email: `${role}@example.test`, role, passwordHash })));
  owner = users[1]; app = createApp({ origins: [origin], production: false });
  const agents = [];
  for (const user of users) { const agent = request.agent(app); await agent.post('/api/v1/auth/login').set('Origin', origin).send({ email: user.email, password: 'LocationTest123!' }).expect(200); agents.push(agent); }
  [admin, jeweller, customer] = agents;
});
after(async () => { await mongoose.disconnect(); await mongo?.stop(); });

test('only platform super admin can read or mutate management locations', async () => {
  await request(app).get('/api/v1/manage/locations/states').expect(401);
  for (const agent of [jeweller, customer]) {
    await agent.get('/api/v1/manage/locations/states').expect(403);
    await agent.post('/api/v1/manage/locations/import-india').set('Origin', origin).expect(403);
    await agent.post('/api/v1/manage/locations/cities').set('Origin', origin).send({}).expect(403);
  }
});
test('India import contains every state and is repeatable without overwriting administrator edits', async () => {
  const first = await admin.post('/api/v1/manage/locations/import-india').set('Origin', origin).expect(200);
  assert.equal(first.body.data.statesAdded, 36); assert.equal(first.body.data.citiesAdded, 78);
  assert.equal(await State.countDocuments({ kind: 'state' }), 28);
  const city = await City.findOne({ name: 'Kolkata' });
  await admin.put(`/api/v1/manage/locations/cities/${city.id}`).set('Origin', origin).send({ name: 'Kolkata Central', stateId: String(city.stateId), active: true, latitude: 22.57, longitude: 88.36 }).expect(200);
  const second = await admin.post('/api/v1/manage/locations/import-india').set('Origin', origin).expect(200);
  assert.deepEqual(second.body.data, { statesAdded: 0, citiesAdded: 0 });
  assert.equal((await City.findById(city.id)).name, 'Kolkata Central');
  const directory = (await request(app).get('/api/v1/locations').expect(200)).body.data;
  assert.equal(directory.filter(s => s.kind === 'state').length, 28);
  assert.ok(directory.find(s => s.name === 'West Bengal').cities.some(c => c.name === 'Kolkata Central' && c.location.coordinates[0] === 88.36));
});
test('strict CRUD supports visibility, disabled parents, coordinates and safe deletion', async () => {
  const region = (await admin.post('/api/v1/manage/locations/states').set('Origin', origin).send({ name: 'Test Region', code: 'test-region', kind: 'state' }).expect(201)).body.data;
  await admin.post('/api/v1/manage/locations/cities').set('Origin', origin).send({ stateId: region.id, name: 'Invalid', latitude: 22 }).expect(400);
  await admin.post('/api/v1/manage/locations/cities').set('Origin', origin).send({ stateId: region.id, name: 'Invalid', latitude: 95, longitude: 88 }).expect(400);
  const city = (await admin.post('/api/v1/manage/locations/cities').set('Origin', origin).send({ stateId: region.id, name: 'Test City', latitude: 22, longitude: 88 }).expect(201)).body.data;
  await admin.delete(`/api/v1/manage/locations/states/${region.id}`).set('Origin', origin).expect(409);
  await admin.put(`/api/v1/manage/locations/states/${region.id}`).set('Origin', origin).send({ name: region.name, code: region.code, kind: region.kind, active: false }).expect(200);
  assert.equal((await request(app).get(`/api/v1/cities?stateId=${region.id}`)).body.data.length, 0);
  assert.ok(!(await request(app).get('/api/v1/locations')).body.data.some(s => s.id === region.id));
  await admin.delete(`/api/v1/manage/locations/cities/${city.id}`).set('Origin', origin).expect(204);
  await admin.delete(`/api/v1/manage/locations/states/${region.id}`).set('Origin', origin).expect(204);
  assert.ok(!(await admin.get('/api/v1/manage/locations/states')).body.data.some(s => s.id === region.id));
});
test('shop references block deletion and follow state and city renames', async () => {
  const region = await State.findOne({ name: 'Maharashtra' }), city = await City.findOne({ stateId: region._id, name: 'Mumbai' });
  const shop = await Shop.create({ jewellerId: owner.id, shopName: 'Gold', slug: 'gold', state: region.name, city: city.name });
  await admin.delete(`/api/v1/manage/locations/cities/${city.id}`).set('Origin', origin).expect(409);
  await admin.put(`/api/v1/manage/locations/cities/${city.id}`).set('Origin', origin).send({ stateId: region.id, name: 'Mumbai Central', latitude: 19.07, longitude: 72.87 }).expect(200);
  assert.equal((await Shop.findById(shop.id)).city, 'Mumbai Central');
  await admin.put(`/api/v1/manage/locations/states/${region.id}`).set('Origin', origin).send({ name: 'Maharashtra State', code: region.code, kind: 'state' }).expect(200);
  assert.equal((await Shop.findById(shop.id)).state, 'Maharashtra State');
});
