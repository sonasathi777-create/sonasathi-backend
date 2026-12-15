import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readCloudinaryConfig } from '../src/cloudinary-config.js';

test('production Cloudinary configuration never falls back to the development template', () => {
  const config = readCloudinaryConfig({ NODE_ENV: 'production', CLOUDINARY_CLOUD_NAME: 'explicit-cloud' });
  assert.equal(config.CLOUDINARY_CLOUD_NAME, 'explicit-cloud');
  assert.equal(config.CLOUDINARY_API_KEY, undefined);
  assert.equal(config.CLOUDINARY_API_SECRET, undefined);
});
test('development Cloudinary overrides are scoped and environment values take precedence', () => {
  const config = readCloudinaryConfig({ NODE_ENV: 'development', CLOUDINARY_CLOUD_NAME: 'explicit-cloud', CLOUDINARY_API_KEY: 'test-key', CLOUDINARY_API_SECRET: 'test-secret', MONGODB_URI: 'ignored', RESEND_API_KEY: 'ignored' });
  assert.equal(config.CLOUDINARY_CLOUD_NAME, 'explicit-cloud');
  assert.equal(config.CLOUDINARY_API_SECRET, 'test-secret');
  assert.ok(Object.keys(config).every(k => k.startsWith('CLOUDINARY_')));
  assert.ok(!('MONGODB_URI' in config));
  assert.ok(!('RESEND_API_KEY' in config));
});
