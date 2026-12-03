# SplitEasy 🍕

A full-stack **Splitwise clone** for splitting expenses with friends. Built with Docker Compose, Express.js, React, PostgreSQL, Redis, and shadcn/ui.

> **Live demo:** [splitwise.johnathanwwh.com](https://splitwise.johnathanwwh.com)
> **Author:** [@wong-johnathan](https://github.com/wong-johnathan)

---

## Architecture

```
┌─────────────────────────────────────────────────────┐
│                    Docker Compose                    │
│                                                      │
│  Browser ──► frontend:5173 ──► backend:4000         │
│                                  │        │         │
│                                  ├──► postgres:5432 │
│                                  └──► redis:6379    │
└─────────────────────────────────────────────────────┘
```

| Service | Tech | Port |
|---------|------|------|
| **Frontend** | React 19 + Vite + Tailwind CSS + shadcn/ui | `:5173` |
| **Backend** | Express.js + TypeScript | `:4000` |
| **Database** | PostgreSQL 16 | `:5432` |
| **Cache** | Redis 7 (optional — non-fatal if unavailable) | `:6379` |

**Key design decisions:**
- **No Next.js.** Simple SPA + REST API keeps the stack clean and easy to extend.
- **Google OAuth + JWT** — sign in with Google, then use a signed session token.
- **Raw SQL** migrations via `docker-entrypoint-initdb.d` — zero ORM overhead.
- **Debt simplification** algorithm minimises the number of transactions needed to settle a group.

---

## Quick Start

### Prerequisites

- [Docker](https://docs.docker.com/get-docker/) (with Compose v2+)
- Git

### 1. Clone & start

```bash
git clone https://github.com/wong-johnathan/splitwise.git
cd splitwise
docker compose up -d --build
```

On first run this builds the backend and frontend images, pulls PostgreSQL and Redis, runs the migration, and starts everything. Wait ~30 seconds for the database health check to pass.

### 2. Seed demo data (optional)

```bash
docker compose exec backend npm run seed
```

This creates three sample users (`alice@test.com`, `bob@test.com`, `charlie@test.com`) and a shared group with expenses in the local development database. Production sign-in uses Google; these seed accounts are for disposable development/testing, not password login.

### 3. Open the app

Visit **[http://localhost:5173](http://localhost:5173)**

---

## Quick Tour

### 1. Sign in

Use **Sign in with Google**. Configure the Google OAuth client for your deployment before signing in. The dashboard shows what you owe, what you are owed, and your net balance separately for each group base currency. Search groups by name or filter by balance.

### 2. Create a group

Click **New Group** → name it "Trip to Bali" → create. You're automatically added as the first member.

### 3. Add expenses

Click into a group → **Add Expense**.

- **Equal split** (default): select the participating members and divide the amount evenly.
- **Percentages**: assign percentages that add up to 100%.
- **Exact amounts**: manually assign how much each selected person owes.

A live split preview shows each member’s actual share, including rounding to cents. For exact amounts and percentages, choose the **Remaining share** participant; their share adjusts automatically so valid allocations equal the full bill (and percentages total 100.00%). Over-allocated or invalid splits cannot be saved. If an older saved allocation is inconsistent, review the proposed correction before saving. Use **Multiple payers** when more than one person contributes to the bill. Payer contributions must add up to the expense total, independently of each participant’s share. Attach up to five JPEG, PNG or PDF receipts (maximum 5 MiB each) while adding or editing the expense. Multi-currency groups show the transaction currency and its converted base-currency amount.

### 4. View balances

The group detail page shows:
- Your balance and each member’s net balance, with explicit owed/owing labels
- Simplified “who owes whom” debts in the group base currency
- Searchable transaction history (expenses and settlements), per-person splits, category spending, and activity history

### 5. Settle up

Click **Settle Up** → select a debt → record the payment. A preview shows the payment direction, amount, and any remaining or excess balance. Payment history is recorded with its actual settlement date and currency. A creditor can send a manual in-app reminder to a debtor who has opted in. Manage reminder preferences and read notifications from the bell in the navigation. No email or SMS service is required.

### 6. Group tools

- **Export CSV** downloads the complete expense and settlement history, including currency, conversion, payers and split details. **Settlement summary** gives you text to copy and share manually.
- In **Group Settings**, the owner can create a revocable invitation link that expires after seven days. Recipients sign in and explicitly choose to join. The owner can also archive or restore a group; archive preserves its history and balances, revokes its invitation and pauses its recurring schedules. Archived groups appear in the dashboard's Archived view.
- **Recurring expenses**: choose an existing expense as a snapshot, a weekly/monthly/yearly cadence and the next date. The server generates due copies automatically, preserving selected participants, payer contributions and the recorded FX rate. Pause, reschedule or delete a schedule without deleting its generated expenses. Dates are UTC; resume an overdue or archived schedule with a new future date to avoid backdated copies.
- Switch **System / Light / Dark** from the navigation. The preference is stored on your device.

---

## API Reference

All endpoints return JSON. Protected routes require `Authorization: Bearer <token>`.

### Auth

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/api/auth/google` | Sign in with a Google credential — `{ credential }` |
| `GET` | `/api/auth/me` | Get current user profile (protected) |

### Groups

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/groups` | List user's groups (with balances) |
| `POST` | `/api/groups` | Create group — `{ name, description?, memberIds? }` |
| `GET` | `/api/groups/:id` | Group detail with members, balances, and debts |

### Expenses

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/expenses?groupId=X` | List expenses in a group |
| `POST` | `/api/expenses` | Create expense — `{ groupId, description, amount, splitMethod?, paidBy?, splits? }` |
| `DELETE` | `/api/expenses/:id` | Delete expense (only the payer) |

### Payments

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/payments?groupId=X` | List payment history |
| `POST` | `/api/payments` | Record payment — `{ groupId, toUser, amount, note? }` |

### Health

```bash
curl http://localhost:4000/api/health
# → { "status": "ok", "database": "connected" }
```

---

## Project Structure

```
backend/src/
├── index.ts                  # Express app entry point
├── config.ts                 # Environment variable validation (Zod)
├── db/
│   ├── pool.ts               # pg Pool singleton
│   ├── seed.ts               # Demo data seeder
│   └── migrations/init.sql   # Auto-run on postgres init
├── middleware/
│   ├── auth.ts               # JWT verification (requireAuth / optionalAuth)
│   └── validate.ts           # Zod request body validation
├── routes/
│   ├── auth.ts               # /api/auth routes
│   ├── groups.ts             # /api/groups routes
│   ├── expenses.ts           # /api/expenses routes
│   └── payments.ts           # /api/payments routes
└── services/
    ├── auth.ts               # bcrypt hashing + JWT signing
    ├── balance.ts            # Debt simplification algorithm
    └── redis.ts              # Redis caching layer

frontend/src/
├── App.tsx                   # Router config (6 routes)
├── main.tsx                  # React entry point
├── index.css                 # Tailwind + shadcn CSS variables
├── api/client.ts             # Fetch wrapper with JWT injection
├── hooks/use-auth.ts         # Auth context + provider
├── components/
│   ├── ui/                   # shadcn components (Button, Card, Input, etc.)
│   ├── auth/ProtectedRoute.tsx
│   └── layout/Navbar.tsx
└── pages/
    ├── Login.tsx              # Register/Login form with toggle
    ├── Dashboard.tsx          # Groups overview + total balance
    ├── NewGroup.tsx           # Create group form
    ├── GroupDetail.tsx        # Group expenses, balances, debts
    ├── NewExpense.tsx         # Expense creation with split selector
    └── SettleUp.tsx           # Record payments + history
```

---

## Development

### Hot reload

Both backend and frontend use file-watching in development:

- **Backend:** `tsx watch` restarts Express on file changes (mounted via volume)
- **Frontend:** Vite's HMR updates the browser instantly

Edit files in `backend/src/` or `frontend/src/` — changes take effect automatically.

### Running without Docker

```bash
# Backend
cd backend
npm install
# Start postgres and redis manually, then:
DATABASE_URL=postgres://... REDIS_URL=redis://... JWT_SECRET=dev npm run dev

# Frontend (in a separate terminal)
cd frontend
npm install
BACKEND_PROXY_TARGET=http://localhost:4000 npm run dev
```

For local Playwright tests against a disposable database, start the backend with `ENABLE_TEST_AUTH=true`. Never enable test authentication in a real deployment.

### Updating a production deployment

The GitHub Actions pipeline publishes Docker Hub images after a successful merge to `main`. Check that the **Build & Push Docker Images** job passed, not just the tests/build. Its Docker Hub login requires the repository's `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN` Actions secrets (use a valid Docker Hub access token with permission to publish the configured images).

When the new images are published, run on the deployment host from the production Compose directory:

```bash
docker compose -f docker-compose.prod.yml pull backend frontend
docker compose -f docker-compose.prod.yml up -d --no-deps backend frontend
```

This retains the existing PostgreSQL volume. If the host builds from a Git checkout instead of pulling published images, update that checkout to the reviewed revision and use `docker compose -f docker-compose.prod.yml up -d --build backend frontend`. A GitHub merge by itself does not restart a running production container.

### Adding a migration

1. Add a numbered SQL file in `backend/src/db/migrations/`.
2. Migrations 006 and later run transactionally once, before the backend begins listening. Legacy migrations 002–005 are verified on startup. You can apply all migrations manually with the backend command:

```bash
docker compose exec backend npm run migrate
```

---

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `DATABASE_URL` | `postgres://spliteasy:spliteasy_dev@postgres:5432/spliteasy` | PostgreSQL connection string |
| `REDIS_URL` | `redis://redis:6379` | Redis connection string |
| `JWT_SECRET` | `dev-secret-do-not-use-in-production` | JWT signing key (change in production!) |
| `ENABLE_TEST_AUTH` | `false` | Explicitly enable disposable test identities for local browser tests/CI only; unavailable in production |
| `PORT` | `4000` | Backend listen port |

---

## Tech Stack

| Layer | Technology |
|-------|-----------|
| **Orchestration** | Docker Compose |
| **Database** | PostgreSQL 16 |
| **Cache** | Redis 7 |
| **Backend** | Express.js + TypeScript + pg + Zod |
| **Frontend** | React 19 + Vite + TypeScript |
| **UI** | Tailwind CSS + shadcn/ui |
| **Auth** | Google OAuth + JWT (jsonwebtoken) |
| **API** | REST (JSON) |

---

## Database Schema

```
users ──┬── groups (created_by)
         ├── group_members
         ├── expenses (paid_by)
         ├── expense_splits
         └── payments (from_user / to_user)
```

Key tables:
- **users** — Google OAuth identities and profiles
- **groups** — expense-sharing groups
- **group_members** — many-to-many user↔group
- **expenses** — transactions with split method (equal/custom/percentage)
- **expense_splits** — per-person share of each expense
- **payments** — settle-up records

---

## Future Ideas

- [x] Google OAuth
- [x] Real-time updates via WebSockets
- [x] Receipt photo/PDF attachments
- [x] Recurring expenses (rent, subscriptions)
- [x] Spending breakdown charts
- [x] Multi-currency with FX rates
- [x] Search and balance filters, transaction search and settlement filters
- [x] Accurate split and settlement previews
- [x] Expiring, revocable group invitation links
- [x] System/light/dark appearance
- [x] Export to CSV and copyable settlement summaries
- [x] Opt-in in-app payment reminders and inbox
- [x] Group archiving and restoration
- [ ] Non-group expenses
- [x] Flexible multiple-payer expenses

---

## License

MIT
