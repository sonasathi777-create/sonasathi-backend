import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { calculatePrice, scaled } from '../src/services/pricing.js';
import { createMetalsProvider } from '../src/providers/metals.js';
import { createGoldRateService, effectiveGoldRate } from '../src/services/gold-rates.js';
import { GoldRate, GoldRateOverride, GoldRateFetchRun, GoldRateSchedule } from '../src/models.js';
import { runGoldSchedule, istDateTime } from '../src/workers/gold-scheduler.js';

let mongo;
before(async () => {
  mongo = await MongoMemoryServer.create({ binary: { version: '7.0.24' } });
  await mongoose.connect(mongo.getUri('rates_test'));
  await Promise.all([GoldRate.createIndexes(), GoldRateFetchRun.createIndexes(), GoldRateSchedule.createIndexes()]);
});
after(async () => { await mongoose.disconnect(); if (mongo) await mongo.stop(); });

test('decimal pricing preserves paise, explicit tax and applies the selling discount once', () => {
  const result = calculatePrice({ pricingMode: 'breakdown', purity: '22K', netGoldWeight: 10, makingChargePercentage: 15, makingChargeDiscountPercentage: 10, stoneCharges: 1000, breakdownDiscount: 100, fixedDiscount: 500, offerAmount: 500, taxConfig: { enabled: true, percentage: 3, estimated: true } }, { ratePaise: 700000, source: 'isolated test' });
  assert.equal(result.goldValuePaise, 7000000);
  assert.equal(result.makingChargePaise, 1050000);
  assert.equal(result.makingDiscountPaise, 105000);
  assert.equal(result.subtotalPaise, 8035000);
  assert.equal(result.taxPaise, 241050);
  assert.equal(result.finalPricePaise, 8226050);
  const fixed = calculatePrice({ pricingMode: 'breakdown', purity: '20K', netGoldWeight: 1, makingChargeType: 'fixed', makingChargeValue: 5000, taxConfig: { enabled: false, estimated: true } }, { ratePaise: 100000 });
  assert.equal(fixed.actualPricePaise, 600000);
  assert.throws(() => calculatePrice({ pricingMode: 'breakdown', purity: '22K', weight: 1 }, { ratePaise: 700000 }), /explicit tax/);
  assert.throws(() => calculatePrice({ actualPrice: 10, offerAmount: 11 }), /exceeds/);
  assert.throws(() => scaled(1.001), /decimal places/);
  assert.equal(scaled('1.005', 2, 'test', true), 101n);
});

test('Metals adapter accepts only actual IBJA INR/g data and preserves the provider timestamp', async () => {
  let requested;
  const provider = createMetalsProvider('isolated-key', '24K', async url => { requested = url; return { ok: true, async json() { return { status: 'success', authority: 'ibja', currency: 'INR', unit: 'g', timestamp: '2026-12-14T04:30:00Z', rates: { ibja_gold: 7500.125 } }; } }; });
  const rate = await provider.fetchRate();
  assert.equal(rate.ratePaise, 750013);
  assert.equal(rate.providerAt.toISOString(), '2026-12-14T04:30:00.000Z');
  assert.equal(requested.searchParams.get('unit'), 'g');
  await assert.rejects(createMetalsProvider('test', '24K', async () => ({ ok: true, async json() { return { status: 'success', rates: { gold: 7500 } }; } })).fetchRate(), { status: 502 });
  await assert.rejects(createMetalsProvider('test', undefined).fetchRate(), { status: 503 });
});

test('read-time override expiry and ownership fall back to labelled purity-adjusted rates', async () => {
  const at = new Date(), owner = new mongoose.Types.ObjectId();
  await GoldRate.create({ authority: 'ibja', purity: '24K', ratePaise: 720000, providerAt: at, retrievedAt: at, effectiveAt: at, source: 'test', staleAfter: new Date(at.getTime() + 3600000) });
  await GoldRateOverride.create({ jewellerId: owner, purity: '20K', ratePaise: 650000, startsAt: new Date(at.getTime() - 1000), expiresAt: new Date(at.getTime() + 1000), createdBy: owner });
  assert.equal((await effectiveGoldRate(owner, '20K', at)).ratePaise, 650000);
  const expired = await effectiveGoldRate(owner, '20K', new Date(at.getTime() + 1000));
  assert.equal(expired.ratePaise, 600000); assert.equal(expired.estimated, true); assert.equal(expired.overridden, false);
  assert.equal((await effectiveGoldRate(new mongoose.Types.ObjectId(), '20K', at)).ratePaise, 600000);
});

test('scheduler uses IST durable execution keys and prevents duplicate paid fetches', async () => {
  assert.deepEqual(istDateTime(new Date('2026-12-14T04:31:00Z')), { date: '2026-12-14', time: '10:01' });
  const now = new Date();
  let calls = 0;
  const service = createGoldRateService({ async fetchRate() { calls++; return { authority: 'ibja', purity: '24K', ratePaise: 750000, providerAt: now, currency: 'INR', unit: 'g', source: 'test' }; } });
  await GoldRateSchedule.create({ key: 'platform', times: ['00:00'], enabled: true, version: 1 });
  await runGoldSchedule(service, now);
  await runGoldSchedule(service, now);
  assert.equal(calls, 1);
  await service.refresh('unique-manual-run');
  await service.refresh('unique-manual-run');
  assert.equal(calls, 2);
  const failing = createGoldRateService({ async fetchRate() { throw new Error('Provider timeout'); } });
  await assert.rejects(failing.refresh('failed-run'), { status: 502 });
  assert.ok(await GoldRate.exists({ ratePaise: 750000 }));
  assert.equal((await GoldRateFetchRun.findOne({ executionKey: 'failed-run' })).status, 'failed');
});
