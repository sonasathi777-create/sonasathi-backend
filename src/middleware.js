import { createHash } from 'node:crypto';
import { Session, User } from './models.js';
import { getAuth } from '@clerk/express';
export class ApiError extends Error { constructor(status, message) { super(message); this.status = status; } }
export const hashToken = token => createHash('sha256').update(token).digest('hex');
export const passwordAdminFilter = { role: 'admin', status: 'active', isDemo: { $ne: true }, deletedAt: { $exists: false }, clerkUserId: { $exists: false } };
export const adminTokenHash = token => hashToken('admin:' + token);
export const validate = schema => (req, _res, next) => { req.body = schema.parse(req.body); next(); };
export async function authenticate(req, _res, next) {
  if (req.app.locals.authProvider === 'clerk') {
    const auth = getAuth(req);
    if (!auth.userId || !auth.sessionId) throw new ApiError(401, 'Sign in required');
    req.user = await req.app.locals.resolveIdentity(auth.userId);
    return next();
  }
  const adminOnly = req.app.locals.authProvider === 'admin-password';
  const token = adminOnly ? req.cookies.sonasathi_admin_session : req.cookies.sonasathi_session;
  if (!token || typeof token !== 'string') throw new ApiError(401, 'Sign in required');
  const session = await Session.findOne({ tokenHash: adminOnly ? adminTokenHash(token) : hashToken(token), expiresAt: { $gt: new Date() } });
  const user = session && await User.findOne({ _id: session.user, ...(adminOnly ? passwordAdminFilter : {}) });
  if (!user || user.status !== 'active' || user.deletedAt || user.isDemo) throw new ApiError(401, 'Session expired or account inactive');
  req.user = user;
  next();
}
export const roles = (...allowed) => (req, _res, next) => {
  if (!allowed.includes(req.user.role)) throw new ApiError(403, 'Insufficient permissions');
  next();
};
export function assertOwner(user, ownerId) {
  if (user.role !== 'admin' && user.id !== String(ownerId)) throw new ApiError(403, 'This record belongs to another account');
}
export function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);
  let status = err.status || 500;
  let message = err.message;
  if (err.type === 'entity.parse.failed') { status = 400; message = 'Malformed JSON body'; }
  if (err.type === 'entity.too.large') { status = 413; message = 'Request body too large'; }
  if (err.name === 'ZodError') { status = 400; message = 'Invalid request'; }
  if (['ValidationError', 'CastError'].includes(err.name)) { status = 400; message = 'Invalid data or identifier'; }
  if (err.code === 11000) { status = 409; message = 'A record with these details already exists'; }
  if (status >= 500) { console.error({ requestId: req.id, error: err.name }); message = 'Internal server error'; }
  res.status(status).json({ error: { message, requestId: req.id, ...(err.name === 'ZodError' ? { details: err.issues.map(i => ({ path: i.path.join('.'), message: i.message })) } : {}) } });
}
