import express from 'express';
import mongoose from 'mongoose';
import { configureApp } from './create-app.js';
import { readConfig } from './config.js';

// Vercel reuses this module and its connection pool across warm requests.
const config = readConfig();
const app = express();
configureApp(app, config);
// Only the Vercel entry point runs behind its managed proxy.
app.set('trust proxy', 1);
await mongoose.connect(config.mongoUri, {
  serverSelectionTimeoutMS: 10000,
  maxPoolSize: 5,
  maxIdleTimeMS: 60000,
  autoIndex: false,
  autoCreate: false,
});

export default app;
