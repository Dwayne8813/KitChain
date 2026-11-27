# KitChain System Design

**Version:** 1.0  
**Status:** Code implemented; live database migration pending a working MySQL credential.  
**Scope:** One restaurant, one Express process, one MySQL database, server-rendered Handlebars (`.xian`).

---

## 1. Goals and non-goals

### Goals

- Replace five separate apps with one coherent restaurant system.
- One identity and RBAC model across POS, reservations, storefront, HR, and inventory.
- One product catalogue and one stock ledger.
- Preserve the familiar server-rendered UI instead of building a SPA.
- Clean data start: import master data only, skip transactional history.
- Audit every meaningful mutation.

### Non-goals for v1

- Multi-branch / multi-restaurant scoping.
- Electron desktop packaging.
- Machine-learning reservation prediction — the legacy `reservation_predilla` app had none.
- Google OAuth and reservation email delivery are configured/abstracted but not yet enabled end-to-end.
- Administrative dining-table UI is currently seeded/imported; it is on the near-term roadmap.

---

## 2. System context

```mermaid
flowchart LR
    Customer["Customer / Guest"] --> Browser["Web Browser"]
    Cashier["Cashier"] --> Browser
    Staff["Staff / Manager / Admin"] --> Browser

    Browser --> App["KitChain Express App"]

    App --> DB[("MySQL: KitChain")]
    App --> SMTP["SMTP Mailer"]
    App --> Storage["Local storage: receipts + GCash QR"]

    Legacy["Legacy DBs: RestoPOS, restoflowreservation, ServeSync, RestoFlowPayroll, StockCare"] --> Import["scripts/import-master.js"]
    Import --> DB
```

The browser is the only client. There is no separate mobile or desktop client in v1.

---

## 3. Container view

```mermaid
flowchart TB
    subgraph BrowserLayer["Browser"]
        XianViews["Handlebars .xian views + Tailwind CSS"]
    end

    subgraph KitChainProcess["KitChain Node.js Process"]
        Express["Express 4 app"]
        Session["express-session + connect-flash"]
        Guards["CSRF + auth/RBAC + rate limits"]
        Routers["Module routers"]
        Services["Shared services"]
        Models["Sequelize models + associations"]
        Utils["Audit + notifications + mail + tokens"]
        Express --> Session --> Guards --> Routers --> Services --> Models
        Services --> Utils
    end

    MySQL[("MySQL 8 on port 3306")]
    Storage["storage/payment-receipts, storage/payment-assets"]
    SMTP["External SMTP provider"]

    XianViews --> Express
    Models --> MySQL
    Routers --> Storage
    Utils --> SMTP
```

### Layer responsibilities

| Layer | Responsibility |
|---|---|
| `views/` | Server-rendered UI, shared layout, module templates |
| `routes/index.js` | Global auth routes and module mounting |
| `modules/*/routes.js` | HTTP adapters: parse input, call services, render/redirect |
| `services/*` | Business rules and transactional use cases |
| `models/*` | Schema, associations, validation |
| `middleware/*` | Cross-cutting request concerns |
| `utils/*` | Audit, notifications, mail, token utilities |
| `scripts/*` | Migration, seed, template checks, one-time imports |

The important boundary is that **routers do not own business rules**. Stock, checkout, reservation scheduling, and payroll calculations live in services.

---

## 4. Module map

| Module | Mount path | Primary access | Responsibility |
|---|---|---|---|
| Auth | `/login`, `/register`, `/forgot-password` | Public / authenticated | Session login, registration, email verification, OTP password reset |
| Dashboard | `/dashboard` | Authenticated | Module launcher |
| POS | `/pos` | Cashier+ | Counter cart, checkout, receipt, void, purchase receiving, sales reports |
| Reservations | `/reservations` | Public + staff | Booking form, lookup/cancel, staff schedule, status workflow, reports |
| Storefront | `/menu`, `/cart`, `/checkout`, `/orders`, `/requests` | Public + authenticated | Menu, session cart, online/delivery orders, GCash receipts, service requests |
| Storefront admin | `/admin/orders`, `/admin/payments` | Staff / manager | Order queue, status transitions, payment verification, private receipt serving |
| HR | `/hr` | Manager+ / authenticated | Employees, attendance, payroll, deductions, staff self-service |
| Inventory | `/inventory` | Staff+ / manager+ | Product catalogue, adjustments, archive, waste, movement ledger |
| Admin | `/admin` | Admin | Storefront settings, user roles/status, GCash QR upload |
| Audit | `/audit` | Admin | Filterable audit log and CSV export |
| Notifications | `/notifications` | Authenticated | User notifications created by order/status workflows |

---

## 5. Request lifecycle

```mermaid
flowchart TB
    A["Incoming request"] --> B["express.json / urlencoded"]
    B --> C["express.static(public)"]
    C --> D["express-session: kitchain.sid"]
    D --> E["connect-flash"]
    E --> F["CSRF protection"]
    F --> G["loadCurrentUser: DB recheck"]
    G --> H["Flash locals"]
    H --> I["Module router"]
    I --> J["Service call + transaction"]
    J --> K["Render .xian or redirect"]
    I --> L["404 handler"]
    J --> M["Error handler"]
```

Notes:

- `loadCurrentUser` reads the user from the database on every request, so a deactivated account loses access immediately.
- CSRF accepts the token from `req.body._csrf`, `req.query._csrf`, or `x-csrf-token`. The query fallback exists because native `multipart/form-data` bodies are not parsed before the global CSRF middleware; the cleaner long-term fix is to parse uploads before CSRF.
- `asyncRoute` forwards rejected promises to the shared error handler.
- API-style paths under `/api/` get JSON errors; everything else gets the shared error view.

---

## 6. Domain model

```mermaid
erDiagram
    USERS ||--o| EMPLOYEES : "linked by user_id / employee_id"
    USERS ||--o{ ATTENDANCE : "records"
    USERS ||--o{ ATTENDANCE_LOGS : "performs"
    USERS ||--o{ PASSWORD_RESETS : "requests"
    USERS ||--o{ ORDERS : "cashier"
    USERS ||--o{ PAYMENTS : "verifies"
    USERS ||--o{ REQUEST_STATUS_HISTORY : "changes"
    USERS ||--o{ NOTIFICATIONS : "receives"
    USERS ||--o{ AUDIT_LOGS : "performs"

    EMPLOYEES ||--o{ ATTENDANCE : "has"
    EMPLOYEES ||--o{ ATTENDANCE_LOGS : "has"
    EMPLOYEES ||--o{ PAYROLL : "receives"
    EMPLOYEES ||--o{ DEDUCTIONS : "has"
    PAYROLL ||--o{ DEDUCTIONS : "includes"

    CATEGORIES ||--o{ PRODUCTS : "groups"
    PRODUCTS ||--o{ STOCK_MOVEMENTS : "ledger"
    PRODUCTS ||--o{ ORDER_ITEMS : "sold as"

    CUSTOMERS ||--o{ RESERVATIONS : "books"
    DINING_TABLES ||--o{ RESERVATIONS : "assigned to"
    CUSTOMERS ||--o{ ORDERS : "places"
    CUSTOMERS ||--o{ SERVICE_REQUESTS : "submits"

    ORDERS ||--|{ ORDER_ITEMS : "contains"
    ORDERS ||--o| PAYMENTS : "paid by"
    ORDERS ||--o| DINING_TABLES : "uses"

    SERVICE_REQUESTS ||--o{ REQUEST_STATUS_HISTORY : "tracks"

    USERS {
        int id PK
        string email UK
        string username UK
        string full_name
        string password_hash
        enum role
        enum status
        int employee_id UK
    }
    EMPLOYEES {
        int id PK
        string employee_code UK
        string first_name
        string last_name
        string position
        decimal daily_rate
        int user_id UK
    }
    CATEGORIES {
        int id PK
        string name UK
        enum status
    }
    PRODUCTS {
        int id PK
        string sku UK
        int category_id FK
        string name
        decimal price
        decimal cost
        decimal stock
        decimal reorder_level
        date expiry_date
        enum status
        boolean availability
    }
    STOCK_MOVEMENTS {
        int id PK
        int product_id FK
        enum movement_type
        decimal quantity
        string reference_type
        int reference_id
    }
    CUSTOMERS {
        int id PK
        string phone UK
        string name
        string email
        int user_id UK
    }
    DINING_TABLES {
        int id PK
        string table_number UK
        int capacity
        enum status
    }
    RESERVATIONS {
        int id PK
        int customer_id FK
        int table_id FK
        date reservation_date
        time reservation_time
        int party_size
        int duration_minutes
        enum status
    }
    ORDERS {
        int id PK
        string order_number UK
        int customer_id FK
        int cashier_id FK
        enum channel
        enum order_type
        decimal total_amount
        enum status
    }
    ORDER_ITEMS {
        int id PK
        int order_id FK
        int product_id FK
        string product_name
        decimal unit_price
        decimal quantity
        decimal subtotal
    }
    PAYMENTS {
        int id PK
        int order_id UK
        enum method
        decimal amount
        string reference_code UK
        enum status
    }
    SERVICE_REQUESTS {
        int id PK
        int customer_id FK
        enum request_type
        enum status
    }
    AUDIT_LOGS {
        int id PK
        int user_id FK
        string action
        string entity_type
        int entity_id
        json details
        string ip_address
    }
```

### Schema rules

- All money is `DECIMAL(12,2)` or `DECIMAL(10,2)` — never `FLOAT`.
- Stock quantities are `DECIMAL(12,3)`.
- Status fields are enums, not free text.
- Unique indexes protect `users.email`, `users.username`, `products.sku`, `customers.phone`, `dining_tables.table_number`, `orders.order_number`, and payroll periods.
- Foreign keys are defined in `migrations/001_initial.sql`; runtime code never calls `sequelize.sync()`.
- `stock_movements` is the single source of truth for stock changes.

---

## 7. Shared services

| Service | Key exports | Used by | Guarantee |
|---|---|---|---|
| `services/checkout.js` | `createOrder`, `findOrCreateCustomer` | POS, storefront | Prices read from DB, products locked, order items + payment + stock movement + audit created atomically |
| `services/stock.js` | `applyStockMovement` | Checkout, receiving, waste, adjustment, void | Product row locked; product stock and ledger update in one transaction |
| `services/reservation.js` | `validateBooking`, `findFreeTable`, `canTransition`, `changeReservationStatus`, `getReservationReports` | Reservations | 90-minute slots, opening hours, table locks, explicit status state machine |
| `services/payroll.js` | `calculatePayrollRecord`, `generatePayroll`, `releasePayroll` | HR | Pure calculation, unique pay period, transactional generation/release |
| `services/waste.js` | `stockStatus`, `inventoryMetrics`, `logWaste` | Inventory | Expiry-aware status, cent-accurate totals, negative stock movement |
| `services/cart.js` | Session-cart helpers | Storefront | Session stores IDs/quantities only; all prices come from products |

---

## 8. Core workflows

### 8.1 Counter checkout

```mermaid
sequenceDiagram
    actor Cashier
    participant POS as /pos
    participant Service as createOrder
    participant DB as MySQL
    Cashier->>POS: Submit productId[] and quantity[]
    POS->>Service: createOrder(channel=pos, paymentMethod, cashierId)
    Service->>DB: BEGIN
    Service->>DB: Lock product rows
    Service->>DB: Create Order + OrderItems
    Service->>DB: applyStockMovement(sale, negative quantity)
    Service->>DB: Create Payment (verified)
    Service->>DB: Write AUDIT_LOGS
    Service->>DB: COMMIT
    Service-->>POS: order + payment
    POS-->>Cashier: Redirect to receipt
```

Client-supplied prices are never accepted. Voiding an order reverses stock through `movement_type = void` and writes `ORDER_VOIDED`.

### 8.2 Online / delivery checkout with GCash

```mermaid
sequenceDiagram
    actor Customer
    participant Store as /checkout
    participant Service as createOrder
    participant DB as MySQL
    participant Admin as Staff admin
    Customer->>Store: Cart + details + terms + receipt
    Store->>DB: Validate cart products
    Store->>Service: createOrder(channel=online/delivery, initialStatus=pending)
    Service->>DB: Order pending, Payment pending, stock movement sale
    Service->>DB: Notify linked user if customer has account
    Store->>DB: Attach private receipt filename to Payment
    Admin->>DB: Verify or reject payment
    Admin->>DB: Move order through approved -> preparing -> ready -> completed
```

Receipts are stored under `storage/payment-receipts/` and served only through a protected manager route.

### 8.3 Reservation booking

```mermaid
sequenceDiagram
    actor Guest
    participant Res as /reservations
    participant Service as reservationService
    participant DB as MySQL
    Guest->>Res: Date, time, party size, phone
    Res->>Service: validateBooking()
    Service->>DB: BEGIN
    Service->>DB: Lock candidate dining_tables FOR UPDATE
    Service->>DB: Lock active reservations for overlap check
    Service->>DB: Find/create customer by normalized phone
    Service->>DB: Create reservation
    Service->>DB: Write RESERVATION_CREATED audit
    Service->>DB: COMMIT
    Service-->>Res: Reservation
    Res-->>Guest: Success + reference number
```

Overlapping active states are `pending`, `confirmed`, and `seated`. Terminal states are `completed`, `cancelled`, and `no_show`.

### 8.4 Payroll generation

```mermaid
sequenceDiagram
    actor Manager
    participant HR as /hr/payroll
    participant Service as payrollService
    participant DB as MySQL
    Manager->>HR: Generate period
    HR->>Service: generatePayroll(startDate, endDate)
    Service->>DB: BEGIN
    Service->>DB: Find employees already generated for exact period
    Service->>DB: Load attendance + pending deductions
    Service->>Service: calculatePayrollRecord()
    Service->>DB: Insert Payroll rows
    Service->>DB: Write PAYROLL_GENERATED audit
    Service->>DB: COMMIT
    HR-->>Manager: Generated / skipped counts
```

Historical payroll is immutable: an existing exact period is skipped, not recalculated.

---

## 9. Authentication and authorization

### Unified roles

`admin | manager | cashier | staff | customer`

Legacy mapping used during master-data import:

| Legacy value | KitChain role |
|---|---|
| `admin` | `admin` |
| `manager` | `manager` |
| `cashier` | `cashier` |
| `staff` | `staff` |
| `client`, `visitor`, `visitors`, `customer` | `customer` |

### Access matrix

| Capability | Public | Customer | Staff | Cashier | Manager | Admin |
|---|:--:|:--:|:--:|:--:|:--:|:--:|
| Browse menu / book a table | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Cart / checkout / own orders | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| POS checkout / receipt / void |  |  |  | ✓ | ✓ | ✓ |
| Purchase receiving |  |  | ✓ |  | ✓ | ✓ |
| Reservations list / status / edit |  |  | ✓ |  | ✓ | ✓ |
| Reservation reports |  |  |  |  |  | ✓ |
| HR management pages |  |  |  |  | ✓ | ✓ |
| Own attendance / payroll |  | ✓ | ✓ | ✓ | ✓ | ✓ |
| Inventory dashboard / waste view |  |  | ✓ |  | ✓ | ✓ |
| Inventory add / edit / adjust |  |  |  |  | ✓ | ✓ |
| Storefront settings / users / audit |  |  |  |  |  | ✓ |
| Order queue / payment verification |  |  | ✓ /  |  | ✓ | ✓ |

### Session security

- Cookie name `kitchain.sid`, `httpOnly`, `sameSite: lax`, `secure` in production.
- Session regenerated on login and registration.
- User re-read from database on every request.
- Passwords hashed with bcrypt cost 12.
- Password reset uses a 6-digit OTP hashed at rest, 10-minute expiry, attempt limit.
- Login failures return a generic message; auth routes are rate-limited.
- All mutating forms require CSRF tokens.

---

## 10. Security design

| Risk | Control |
|---|---|
| Account takeover via tokenless reset | OTP + expiry + attempt limit; no reset code displayed in response |
| Privilege escalation via registration role field | Registration always creates `customer`; role changes admin-only |
| Client price tampering | Checkout always reads price from `products` |
| Double-booking | Row locks + transaction + active-reservation overlap check |
| Double stock mutation | All stock writes go through `applyStockMovement` inside a transaction |
| Duplicate payroll | Unique index on `(employee_id, pay_period_start, pay_period_end)` |
| CSRF | Token required for all non-safe methods |
| Malicious uploads | MIME allowlist plus magic-byte validation; 5 MB limit |
| Private receipt exposure | Stored outside `public/`; served only by protected manager route |
| Hardcoded secrets | Secrets come from `.env`; the app refuses to start without `SESSION_SECRET` |
| Injection | Sequelize parameterized queries everywhere |
| Missing accountability | `audit_logs` for auth, orders, stock, HR, admin, and settings changes |

Known residual items: in-memory session store is acceptable for local development but should move to a DB-backed store in production; `npm audit` still reports advisories in `hbs` and transitive `uuid` with no clean fix in the current dependency set.

---

## 11. Configuration

```mermaid
flowchart LR
    Env[".env"] --> Config["config/env.js"]
    Config --> DB["MySQL connection"]
    Config --> Session["Session secret + cookies"]
    Config --> Mail["SMTP transport"]
    Config --> Admin["Admin seed account"]
    Config --> GCash["GCash defaults"]
```

Key variables: `PORT`, `APP_URL`, `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, required `SESSION_SECRET`, `ADMIN_EMAIL`, `POS_TAX_RATE`, `APP_TIMEZONE`, SMTP settings, and GCash settings. The first admin password is entered interactively by `npm run seed` or `npm run admin:reset`; it is never stored in `.env`.

This machine's MySQL listens on **3306**, so `.env` and `.env.example` default to that port.

---

## 12. Data migration strategy

The target database starts empty. `scripts/import-master.js` reads the five legacy databases and imports only master data:

| Legacy source | Imported |
|---|---|
| `RestoPOS` | users, categories, products |
| `reservation_predilla` / `restoflowreservation` | users, dining tables |
| `ServeSync_E-Commerce_Atienza` | users, categories, products |
| `RestoFlowPayroll` | users, employees |
| `StockCare` | no master import unless needed later |

Rules:

- Natural keys: email, SKU, table number, employee code, normalized phone.
- `INSERT IGNORE` plus unique indexes make re-runs safe.
- No sessions, OTPs, password-reset rows, sales, orders, payroll, reservations, waste, or audit history are imported.
- Bcrypt hashes are portable, but the seed admin should be used for the first login.
- `npm run seed` creates the admin, five categories, six tables, and storefront settings row.

---

## 13. Quality strategy

| Check | Command | Purpose |
|---|---|---|
| JavaScript syntax | `node --check` over non-`node_modules` JS | Catch parse errors |
| Smoke tests | `npm test` | Home/login render, CSRF rejection, 404 view |
| Template check | `npm run check:templates` | Compile and render all 47 `.xian` templates |
| Migrations | `npm run migrate` | Apply versioned SQL with `schema_migrations` tracking |
| Seed | `npm run seed` | Idempotent baseline data |

Future test layers to add:

1. Service unit tests for pure payroll, reservation time, waste, and item parsing functions.
2. Integration tests with a disposable MySQL database for checkout, void, booking, and payroll.
3. Browser-level smoke tests for the main staff workflows.

---

## 14. Current state and blockers

### Running without a database

The Express process starts without a DB connection because Sequelize connects lazily. These pages render today:

- `/`
- `/login`
- `/register`
- `/forgot-password`
- `/reset-password`

Any page that reads or writes data will fail until migration credentials are supplied.

### Resolved

MySQL on `127.0.0.1:3306` is now used, with a dedicated `kitchain` database user created through phpMyAdmin. `npm run migrate` and `npm run seed` have completed successfully.

`npm run import:master` currently skips every source because the five legacy database names are not present on the reachable MySQL instance. The seeded baseline data is available, and the importer will pick up master data if those databases are restored later. No legacy system files were modified.

---

## 15. Roadmap

### P0 — unblock

1. Obtain a working MySQL admin credential. ✅
2. Run `npm run migrate`. ✅
3. Run `npm run seed`. ✅
4. Optionally run `npm run import:master`. ✅ (sources currently absent, so it skips safely)
5. Log in as the seeded admin and verify each module against the DB.

### P1 — close functional gaps

- Add `/tables` admin CRUD/service toggle under the reservations module.
- Send reservation confirmation/cancellation emails through the shared mailer.
- Replace the multipart CSRF query fallback with upload-before-CSRF ordering.
- Move sessions to a production store.
- Add DB-backed integration tests.

### P2 — operational maturity

- Backup/restore scripts for the KitChain DB and storage directory.
- Structured request logging and metrics.
- Optional Google OAuth.
- Multi-branch support, only if the business actually needs it.

---

## 16. Key design decisions

| Decision | Rationale |
|---|---|
| Modular monolith over five federated apps | Avoids duplicated auth, product, stock, and UI code; one deployment |
| Fresh DB over reusing a legacy DB | Removes conflicting IDs, roles, and schemas |
| Clean history over full ETL | User accepted a clean start; only master data is imported |
| ServeSync shell as base | Strongest existing auth/RBAC, uploads, checkout, and audit code |
| One stock ledger | Prevents four independent stock mutation paths |
| Server-rendered `.xian` | Fastest path and preserves familiar UI |
| No Electron | Desktop wrapper was not required |
| One restaurant | Removes branch-scoping complexity from v1 |
