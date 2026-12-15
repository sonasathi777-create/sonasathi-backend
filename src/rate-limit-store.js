import { createHash } from 'node:crypto';
import { model } from './model-utils.js';

export const RateLimitBucket = model('RateLimitBucket', { key: { type: String, required: true, unique: true }, hits: { type: Number, default: 0 }, expiresAt: { type: Date, required: true, expires: 0 } });
export class MongoRateLimitStore {
  localKeys = false;
  constructor(prefix) { this.prefix = prefix; }
  init(options) { this.windowMs = options.windowMs; }
  key(value) { return `${this.prefix}:${Math.floor(Date.now() / this.windowMs)}:${createHash('sha256').update(value).digest('hex')}`; }
  async increment(value) {
    const key = this.key(value), expiresAt = new Date((Math.floor(Date.now() / this.windowMs) + 1) * this.windowMs);
    let record;
    try { record = await RateLimitBucket.findOneAndUpdate({ key }, { $inc: { hits: 1 }, $setOnInsert: { expiresAt } }, { upsert: true, returnDocument: 'after' }); }
    catch (error) { if (error.code !== 11000) throw error; record = await RateLimitBucket.findOneAndUpdate({ key }, { $inc: { hits: 1 } }, { returnDocument: 'after' }); }
    return { totalHits: record.hits, resetTime: record.expiresAt };
  }
  async decrement(value) { await RateLimitBucket.updateOne({ key: this.key(value), hits: { $gt: 0 } }, { $inc: { hits: -1 } }); }
  async resetKey(value) { await RateLimitBucket.deleteOne({ key: this.key(value) }); }
}
