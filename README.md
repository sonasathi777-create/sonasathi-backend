# Current implementation

See [current setup and commands](../docs/OPERATIONS.md) and [verification / remaining work](../PROGRESS.md). The original pages use the shared API by default; provider sandbox smoke and production release remain pending. Older descriptions below are retained baseline documentation.

# Sonasathi API

Node.js 22+, Express 5 and MongoDB via Mongoose. Keep the Next.js admin: it already uses React, and changing it to Vite would not improve API security or database access.

## Architecture

Customer React/Vite app -> /api/v1 -> Express -> MongoDB
Next.js admin -> /api/v1 rewrite -> Express -> MongoDB

Both apps use same-origin requests. Only Express accesses MongoDB. Next.js rewrites proxy requests to BACKEND_URL; Vite proxies requests during development. Cookies are HttpOnly, SameSite=Lax, and Secure in production. No password or session token is stored in browser storage. Sessions expire after eight hours, are stored as hashes, and are revoked on logout. Every protected request reloads the account and checks its status and role. Jewellers cannot access another jeweller's products, shop or visits. Public registration always creates customers; only an admin can create jewellers.

## Local setup (PowerShell)

1. Start a local MongoDB instance, or use a MongoDB Atlas connection URI with a database name, restricted database user and network access configured.
2. In backend: `Copy-Item .env.example .env`, then set MONGODB_URI and ALLOWED_ORIGINS. Never put credentials in source files.
3. Run `npm install`.
4. Set ADMIN_NAME, ADMIN_EMAIL and a strong ADMIN_PASSWORD in backend/.env, then run `npm run bootstrap-admin` once. This refuses to overwrite an existing account. Remove ADMIN_PASSWORD afterwards.
5. Run `npm run dev` (port 4000).
6. In sonasathi-admin: copy .env.example to .env.local (merge with any existing settings), run `npm install`, then `npm run dev`. Open http://localhost:3000/manage and sign in with the admin you created.
7. Create a jeweller account, save its shop profile, create a product and publish it. For jeweller access, sign out and sign in using that account.
8. In frontend: run `npm install` and `npm run dev`. Open http://localhost:5173/register to create a customer, then /live to see published products and request a visit. The jeweller sees that request in /manage and can update its status. The customer sees updates at /live.

Allow the actual browser origins in ALLOWED_ORIGINS. localhost and 127.0.0.1 are different origins. Every write requires an exact allowed Origin header, including through proxies; scripts must set this header too. Do not add a wildcard. Different localhost ports share cookie scope; use separate browser profiles to test simultaneous admin/customer accounts locally.

## API

Responses use `{ data: ... }`. Lists include `{ pagination: { page, limit, total } }`. Errors use `{ error: { message, requestId, details? } }`. Lists default to 20 rows, maximum 100. Use `page` and `limit` for subsequent pages. Invalid IDs, unknown body fields, negative prices and invalid statuses return 400. Duplicate emails/slugs return 409. Images accept HTTPS URLs, not uploads or browser blob URLs.

| Method | Path (prefix /api/v1) | Access |
| --- | --- | --- |
| GET | /health | Public; 503 when MongoDB is unavailable |
| POST | /auth/register | Public; name, email, password; customer only |
| POST | /auth/login | Public; email, password |
| GET | /auth/me | Signed in |
| POST | /auth/logout | Revokes current session |
| GET | /products, /products/:id | Public; published products from active jewellers with active shops |
| GET | /shops, /categories | Public |
| POST | /visits | Customer; productId, customerName, mobile, email, date (YYYY-MM-DD), time (HH:mm), message |
| GET | /visits | Customer's own visits |
| GET, POST | /manage/products | Jeweller's own records; admin can access all |
| PATCH, DELETE | /manage/products/:id | Owner or admin |
| GET | /manage/shops | Owner or admin |
| PUT | /manage/shops/:jewellerId | Owner or admin; shopName, slug, city and optional profile fields |
| GET | /manage/visits | Owner or admin |
| PATCH | /manage/visits/:id | Owner or admin; status |
| GET | /manage/users | Admin |
| POST | /manage/jewellers | Admin; name, email, password |
| PATCH | /manage/users/:id | Admin; active/inactive status; cannot disable self |
| POST | /manage/categories | Admin; name, description, active |
| PATCH | /manage/categories/:id | Admin |

GET /products accepts category, jewellerId and city filters. MongoDB IDs are strings, exposed as id. Existing numeric demo IDs are not MongoDB IDs. Admin product creation requires jewellerId; jeweller product creation always uses the authenticated account. Product bodies use name, category, actualPrice, offerAmount, status, purity, weight, description, images and the optional jewellery fields in src/schemas.js. Partial product updates preserve unspecified fields. No account password hashes are returned in API responses.

## Error handling and protection

Express 5 forwards rejected async route handlers into the final error middleware. Validation, casting, duplicate-key, JSON parsing and missing-route errors produce JSON responses. Unexpected errors return a generic message with a request ID. Helmet, request size limits, per-process rate limiting, strict input schemas and origin checks cover the API boundary. Database queries use explicit fields instead of accepting raw query objects from clients. Shutdown closes the HTTP server and database connection.

## Migration boundaries

The original admin dashboard, gold rate tools, browser image storage, visiting-hours tools and customer sample catalogue remain local demos. Their browser session checks do not authorize API access. Use /manage for real management and /live for the real customer catalogue and visits. Existing /jewellery, /product/:id and BookingModal continue to use demo products and must not be treated as database-backed flows. Customer login/register are connected to Express.

The live management screen provides core account/shop/product creation, publication and visit status changes. Product editing beyond publication, categories, user status and deletion have protected API endpoints but are not all exposed in this screen. Accounts and visit lists there show the latest 100 entries; product lists paginate.

Pricing is manual for now: the API stores actualPrice and offerAmount and rejects breakdown pricing mode. It does not certify or calculate a live gold quote from browser-supplied breakdown fields. Visit dates are validated, but requests are pending confirmation; there is no opening-hours capacity enforcement. Email verification, password recovery, managed image uploads, persistent audit logs, wishlist/cart sync, notifications and live gold-rate scheduling require subsequent implementation. No demo data is imported automatically.

## Deployment

Use HTTPS, NODE_ENV=production, a private MongoDB connection, exact production ALLOWED_ORIGINS, and BACKEND_URL pointing to Express from Next.js. Route customer /api/v1 requests through a production reverse proxy on the customer's origin; Vite's development proxy does not ship in dist. Serve the SPA with history fallback. Keep /api/v1 proxy rules ahead of that fallback.

Do not expose MongoDB or put its URI in NEXT_PUBLIC_* or VITE_* variables. Secure cookies require HTTPS. Same-origin proxying avoids third-party cookie requirements even when Express is hosted separately. If deploying multiple Express instances, use a shared rate-limit store; defaults here are per process. Configure trusted proxy hops explicitly for your host before enabling Express trust proxy. Restrict direct backend network access as appropriate. Validate the production proxy, cookies and origin headers before release.

The previous backend README contained credentials. That text has been removed. Rotate those credentials with the database provider; deleting a local file does not revoke a credential or erase previous copies.

## Checks

`npm test` runs integration tests against an isolated temporary MongoDB downloaded by mongodb-memory-server. It never uses MONGODB_URI or modifies your database. Internet access may be needed on the first test run to download MongoDB. Tests exercise role and ownership restrictions, strict validation, origin checks, public visibility, visit isolation, logout and disabled-account revocation.

## Vercel API hosting

After deployment approval, use the backend repository root (./), Express preset, Node 24.x and default build/output settings. For a local preview from this directory use `npx vercel` with a staging project and isolated credentials. Git imports may deploy immediately, so check the release gates before connecting Git. Keep local development on `npm run dev`. Only expose index.js behind Vercel's managed proxy because it trusts one hop.

Set these in Vercel Project Settings for each environment separately. Keep preview isolated from production. Use production mode on hosted deployments.

- MONGODB_URI for a reachable replica set with reviewed collections and indexes already provisioned. Restrict database access to approved network paths. Budget five pool connections per server per warm instance plus monitoring connections.
- ALLOWED_ORIGINS as comma-separated exact HTTPS storefront and admin origins without trailing slashes. CLERK_AUTHORIZED_PARTIES defaults to these origins.
- AUTH_PROVIDER=clerk, CLERK_SECRET_KEY, CLERK_PUBLISHABLE_KEY, CLERK_WEBHOOK_SIGNING_SECRET.
- CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET and the intended CLOUDINARY_ROOT_FOLDER.
- Review .env.example and src/config.js for email and gold scheduler settings. Leave optional services disabled until configured.

Rotate previously exposed credentials before publishing. Never upload local env files. Run npm run worker separately on a persistent worker host for provisioning, reminders, notifications, media cleanup and scheduled rates. Vercel Functions limit the entire request or response to 4.5 MB, including multipart overhead. Larger photo batches need a separate upload solution.

Verify /api/v1/health and /api/v1/ready, then check proxy client IPs, allowed origins, Clerk sessions, signed webhooks and uploads in staging before switching UI proxies. Roll back via the previous verified deployment if needed.
