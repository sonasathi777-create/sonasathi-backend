import mongoose from 'mongoose';
import { registration } from '../src/schemas.js';
import { User } from '../src/models.js';
import { hashPassword } from '../src/passwords.js';
import { readConfig } from '../src/config.js';
const config = readConfig();
const { password, ...data } = registration.parse({ name: process.env.ADMIN_NAME, email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD });
try {
  await mongoose.connect(config.mongoUri);
  if (await User.exists({ email: data.email })) throw new Error('Account already exists; refusing to overwrite it');
  await User.create({ ...data, role: 'admin', passwordHash: await hashPassword(password) });
  console.log('Admin created. Remove ADMIN_PASSWORD from .env now.');
} finally { await mongoose.disconnect(); }
