import mongoose from 'mongoose';

export const { Schema } = mongoose;
export const ref = (model, required = true) => ({ type: Schema.Types.ObjectId, ref: model, required });
export const money = (required = false) => ({ type: Number, min: 0, max: Number.MAX_SAFE_INTEGER, required, validate: Number.isSafeInteger });
export const options = { timestamps: true, strict: 'throw', toJSON: { transform(_doc, ret) {
  ret.id = String(ret._id); delete ret._id; delete ret.__v; delete ret.passwordHash; return ret;
} } };
export const migrationFields = {
  legacyId: String, seedKey: String, source: String, isDemo: { type: Boolean, default: false }, migratedAt: Date,
};
export function migrationIndexes(schema) {
  schema.index({ source: 1, legacyId: 1 }, { unique: true, partialFilterExpression: { source: { $type: 'string' }, legacyId: { $type: 'string' } } });
  schema.index({ seedKey: 1 }, { unique: true, partialFilterExpression: { seedKey: { $type: 'string' } } });
}
export const point = new Schema({ type: { type: String, enum: ['Point'], default: 'Point' }, coordinates: {
  type: [Number], required: true, validate: value => value.length === 2 && value.every(Number.isFinite) && Math.abs(value[0]) <= 180 && Math.abs(value[1]) <= 90,
} }, { _id: false });
export function model(name, fields, indexes = [], migrate = false) {
  const schema = new Schema({ ...fields, ...(migrate ? migrationFields : {}) }, options);
  for (const [keys, config] of indexes) schema.index(keys, config);
  if (migrate) migrationIndexes(schema);
  return mongoose.model(name, schema);
}
