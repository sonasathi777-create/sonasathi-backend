import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { User, Shop, Product, VisitingHours, HolidayException, Visit, BookingSlot, NotificationOutbox } from '../src/models.js';
import { requestVisit, availability, transitionVisit, validateIntervals } from '../src/services/bookings.js';

let mongo, owner, customer, secondCustomer, shop, product;
const date = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
const payload = () => ({ productId: product.id, customerName: 'Test Customer', email: 'customer@example.test', mobile: '+919000000000', date, time: '11:00', message: '' });
before(async () => {
  mongo = await MongoMemoryReplSet.create({ binary: { version: '7.0.24' }, replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await mongoose.connect(mongo.getUri('bookings_test'));
  await Promise.all([User.createIndexes(), Shop.createIndexes(), Visit.createIndexes(), BookingSlot.createIndexes(), NotificationOutbox.createIndexes(), HolidayException.createIndexes()]);
  owner = await User.create({ name: 'Owner', email: 'owner@example.test', clerkUserId: 'user_owner', role: 'jeweller' });
  customer = await User.create({ name: 'Customer', email: 'customer@example.test', clerkUserId: 'user_customer' });
  secondCustomer = await User.create({ name: 'Second', email: 'second@example.test', clerkUserId: 'user_second' });
  shop = await Shop.create({ jewellerId: owner.id, shopName: 'Gold house', slug: 'gold-house' });
  product = await Product.create({ jewellerId: owner.id, shopId: shop.id, name: 'Ring', category: 'Rings', actualPrice: 1000, status: 'published' });
  await VisitingHours.create({ shopId: shop.id, jewellerId: owner.id, week: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map(day => ({ day, closed: false, intervals: [{ open: '10:00', close: '12:00' }] })), slotDuration: 30, capacity: 1, leadTime: 0, horizon: 10, cancellationLeadTime: 60 });
});
after(async () => { await mongoose.disconnect(); if (mongo) await mongo.stop(); });

test('availability respects IST, full slot duration, holidays and configured horizon', async () => {
  const result = await availability(shop, date);
  assert.deepEqual(result.slots.map(s => s.time), ['10:00', '10:30', '11:00', '11:30']);
  assert.ok(result.slots[0].start.endsWith('04:30:00.000Z'));
  assert.equal((await availability(shop, '2099-01-01')).slots.length, 0);
  assert.throws(() => validateIntervals([{ open: '10:00', close: '12:00' }, { open: '11:00', close: '13:00' }]), { status: 400 });
  const holiday = await HolidayException.create({ shopId: shop.id, jewellerId: owner.id, localDate: date, closed: true, intervals: [] });
  assert.equal((await availability(shop, date)).slots.length, 0);
  await assert.rejects(requestVisit(customer, payload(), 'holiday-test-key'), { status: 409 });
  await holiday.deleteOne();
});

test('concurrent bookings cannot exceed capacity; visit, price snapshot and outbox commit together', async () => {
  const results = await Promise.allSettled([requestVisit(customer, payload(), 'customer-booking-key'), requestVisit(secondCustomer, payload(), 'second-booking-key')]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.status, 409);
  assert.equal(await Visit.countDocuments(), 1);
  assert.equal((await BookingSlot.findOne({ shopId: shop.id, start: new Date(`${date}T11:00:00+05:30`) })).reserved, 1);
  const visit = await Visit.findOne();
  assert.equal(visit.priceSnapshot.finalPricePaise, 100000);
  assert.equal(await NotificationOutbox.countDocuments({ aggregateId: visit._id }), 2);
  const actor = String(visit.customerId) === customer.id ? customer : secondCustomer;
  const again = await requestVisit(actor, payload(), visit.idempotencyKey);
  assert.equal(again.id, visit.id);
  await assert.rejects(requestVisit(actor, { ...payload(), time: '11:30' }, visit.idempotencyKey), { status: 409 });
});

test('only eligible owners can cancel; cancellation releases capacity once and terminal states reject edits', async () => {
  const visit = await Visit.findOne();
  const actor = String(visit.customerId) === customer.id ? customer : secondCustomer;
  const stranger = actor.id === customer.id ? secondCustomer : customer;
  await assert.rejects(transitionVisit(stranger, visit.id, 'Cancelled'), { status: 403 });
  await assert.rejects(transitionVisit(owner, visit.id, 'Completed'), { status: 409 });
  const cancelled = await transitionVisit(actor, visit.id, 'Cancelled', { expectedVersion: 0 });
  assert.equal(cancelled.statusVersion, 1);
  assert.equal((await BookingSlot.findOne({ shopId: shop.id, start: visit.slotStart })).reserved, 0);
  await assert.rejects(transitionVisit(actor, visit.id, 'Cancelled'), { status: 409 });
  assert.equal(await NotificationOutbox.countDocuments({ aggregateId: visit._id }), 3);
});
