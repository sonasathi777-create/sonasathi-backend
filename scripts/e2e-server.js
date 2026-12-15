// Isolated browser-test fixture. Never connects to the application's database.
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { createApp } from '../src/create-app.js';
import { User } from '../src/models.js';
import { hashPassword } from '../src/passwords.js';
const mongo = await MongoMemoryReplSet.create({ binary: { version: '7.0.24' }, replSet: { count: 1, storageEngine: 'wiredTiger' } });
await mongoose.connect(mongo.getUri());
await User.init();
await User.create({ name: 'Test Admin', email: 'admin@example.test', role: 'admin', passwordHash: await hashPassword('BrowserTest123!') });
await User.create({ name: 'Test Customer', email: 'customer@example.test', role: 'customer', emailVerified: true, passwordHash: await hashPassword('BrowserTest123!') });
const server = createApp({ origins: ['http://127.0.0.1:3010', 'http://127.0.0.1:3011'], production: false, testApiRateLimit: 2000 }).listen(4011, '127.0.0.1', () => console.log('E2E_API_READY'));
const shutdown = () => server.close(async () => { await mongoose.disconnect(); await mongo.stop(); process.exit(0); });
process.on('SIGTERM', shutdown);
process.on('message', message => { if (message === 'shutdown') shutdown(); });
