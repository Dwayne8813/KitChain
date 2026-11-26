# KitChain

Unified restaurant system: POS, reservations, online ordering, HR/payroll, and inventory in one Express + Sequelize app.

## Setup

MySQL is running locally on **port 3306** (the instance phpMyAdmin uses). Update `.env` with a working MySQL user/password, then:

```powershell
npm install
npm run migrate
npm run seed
npm start
```

Default local admin (from `.env`): `admin@kitchain.local` / `ChangeMe123!`. Change both values before any non-local deployment.

## Implemented modules

- `/` — landing page, login, registration, email verification, password reset
- `/dashboard` — module launcher
- `/pos` — counter checkout, receipt, void, receiving, sales reports
- `/reservations` — public booking/lookup/cancel, staff schedule, status workflow, reports
- `/menu`, `/cart`, `/checkout`, `/orders`, `/requests` — storefront, cart, GCash receipts, service requests
- `/hr` — employees, attendance, payroll generation/release, deductions, staff self-service
- `/inventory` — stock, add/edit, adjustments, archive, waste log, movement ledger
- `/admin` — storefront settings, user roles/status, GCash QR upload
- `/audit` — filterable audit log with CSV export
- `/notifications` — user notifications

## Checks

```powershell
npm test
npm run check:templates
```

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
