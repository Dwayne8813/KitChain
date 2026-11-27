# KitChain

Unified restaurant system: POS, reservations, online ordering, HR/payroll, and inventory in one Express + Sequelize app.

## Setup

Start MySQL first and ensure it accepts connections on **port 3306** (the instance phpMyAdmin uses). Run `npm run setup:env` to create an ignored `.env` with a fresh random `SESSION_SECRET`, then review the database settings in `.env`. The command refuses to overwrite an existing `.env`.

```powershell
npm install
npm run setup:env
npm run migrate
npm run seed
npm run xian
```

The first `npm run seed` prompts in the terminal for a masked admin password (minimum 12 characters). No default password is installed. Use `npm run admin:reset` to interactively reset or recreate the configured admin (`ADMIN_EMAIL`); it also prompts for a new password. If `npm run migrate` reports `ECONNREFUSED`, start MySQL and verify `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, and `DB_PASSWORD` in `.env`.

POS configuration:

| Variable | Default | Purpose |
|---|---|---|
| `POS_TAX_RATE` | `0.12` | Tax rate as a decimal fraction |
| `APP_TIMEZONE` | `Asia/Manila` | Business timezone for daily and weekly reporting |
| `SESSION_SECRET` | required | Session signing secret; no default |
| `ADMIN_EMAIL` | `admin@kitchain.local` | Initial/reset admin account identifier |

### Online ordering configuration

The app uses a MySQL-backed session store. Apply all migrations before serving traffic; production startup requires `SESSION_SECRET` and an HTTPS `APP_URL`. If TLS terminates at a reverse proxy, configure the proxy and preserve the original protocol so secure cookies are sent only over HTTPS.

| Variable | Default | Purpose |
|---|---|---|
| `APP_URL` | `http://localhost:3000` | Canonical app URL; must be HTTPS in production |
| `ECOMMERCE_TAX_RATE` | `POS_TAX_RATE` or `0.12` | Online order tax rate |
| `DELIVERY_FEE` | `0.00` | Configured delivery fee |
| `SERVICE_CHARGE` | `0.00` | Configured service charge |

Login failures are locked per account after five attempts for 15 minutes; the route also applies an IP request limit. Sessions and login lockouts are stored in MySQL and expire automatically.

Set `APP_URL` to the canonical HTTPS origin in production. Configure `MAIL_HOST`, `MAIL_PORT`, `MAIL_SECURE`, `MAIL_USER`, `MAIL_PASSWORD`, `MAIL_FROM_NAME`, and `MAIL_FROM_ADDRESS` for verification, order, payment, and request messages. Google sign-in is intentionally deferred; its `.env.example` values are unused.

Customers must register and verify their email before checkout. Their active carts, order submissions, payment reference, and cart rollover are persisted in MySQL. GCash references are unique; receipt images and the GCash QR are served only through authenticated no-store endpoints. Online tax and delivery/service fees are recalculated server-side in integer cents. Cash on delivery remains due until an administrator records collection.

### POS roles

| Role | POS, checkout, dashboard, reports | Inventory and purchases | Product/master-data editing, archive, void/restore, user administration |
|---|---|---|---|
| Admin | Yes | Yes | Yes |
| Manager | Yes | Yes | View only |
| Cashier | Yes | No | No |
| Staff | Yes | No | No |
| Customer | No staff POS access | No | No |

New staff accounts are created by an administrator. Passwords are hashed with bcrypt; changing a role or deleting an account is audited. All write routes use the app's CSRF and server-side authorization middleware.

Inventory status is `Out` at zero, `Low` at or below the reorder level, `High` above twice the reorder level, and `In stock` in between. Archived products and master data are hidden from operating lists and managed through the admin-only archive center.

The online menu shows only active, available products with positive stock that are assigned to an active category. Create a category in Master data and assign it to products in Inventory.

Run the focused checks with:

```powershell
npm test
npm run check:templates
```

## Implemented modules

- `/` — landing page, login, registration, email verification, password reset
- `/dashboard` — sales overview, low-stock alerts, and module navigation
- `/pos` — counter checkout, modal receipt, sales reports and CSV export
- `/purchases` — multi-line purchase orders and receiving
- `/master-data` — categories, customers, suppliers, and archive center
- `/reservations` — public booking/lookup/cancel, staff schedule, status workflow, reports
- `/menu`, `/cart`, `/checkout`, `/orders`, `/requests` — customer storefront, persistent carts, verified checkout, payment and request workflows
- `/hr` — employees, attendance, payroll generation/release, deductions, staff self-service
- `/inventory` — stock, add/edit, adjustments, archive, waste log, movement ledger
- `/admin` — storefront settings, user creation/profile/password-reset links, role/status management, safe deletion, GCash QR upload
- `/audit` — filterable audit log with CSV export
- `/notifications` — user notifications

## Data migration

`npm run import:master` imports only master data (users, categories, products, tables, employees) from the five legacy databases. Transactional history is intentionally skipped for a clean start. Run it after `migrate` and before/after `seed` as needed.

## Layout

- `config/` — environment-driven configuration
- `migrations/` — versioned SQL migrations
- `models/` — unified Sequelize schema
- `middleware/` — auth/RBAC, CSRF, uploads, rate limits, error handling
- `services/` — shared checkout, stock, reservation, payroll, waste, and cart logic
- `modules/` — feature routers
- `views/` — server-rendered Handlebars (`.xian`) templates
- `scripts/` — migrate, seed, template checks, master-data import
- `storage/` — private payment receipts and assets

## Principles

- One database, one Express process, one identity/RBAC model.
- Money uses `DECIMAL`, never `FLOAT`.
- All stock changes write to `stock_movements`.
- No `sequelize.sync()` in runtime code; schema changes go through migrations.
- Every mutation is CSRF-protected and audit-logged.
- Administrators cannot demote or permanently delete another administrator; archived products require an active category before restoration.
