# SplitEasy missing-feature implementation

Base: `14fb5e5` (merged UX review). Implement the eight product gaps from the previous audit on a reviewable feature branch without changing the existing stack. No external messages or live data are needed for verification.

- **CSV and sharing**: export every expense and settlement with native/base amounts, dates, split and payer details; show a user-copyable settlement summary. Verify CSV escaping, data fidelity, browser download.
- **Invitations**: owner-created, revocable links expire after seven days; signed-in recipients explicitly join. Verify join and revoke through independent local test accounts.
- **Reminders**: opt-in in-app inbox; group creditors can manually remind a debtor using the current authoritative debt; 24-hour per-pair/group cooldown; read/unread state. Verify from both accounts.
- **Recurring**: immutable expense template snapshot, weekly/monthly/yearly cadence, next date, pause/resume/delete; bounded DB-backed scheduler and occurrence markers prevent duplicates across restarts. Verify calendar boundaries, PostgreSQL generation and browser scheduling.
- **Receipt attachments**: authenticated group-member upload/download/delete for small supported PNG/JPEG/PDF files stored in the ledger DB; clear new/edit expense workflow. Verify metadata and file bytes, limits and group access.
- **Multiple payers**: `expense_payers` records exact contributions; legacy single-payer rows backfilled, balances/chart/export include all actual contributors and conversions. Verify cent arithmetic with PostgreSQL and browser flows.
- **Archive**: reversible owner-managed group-wide archive, active/archived dashboard views; preserve transactions and balances; revoke invites and pause recurring schedules. Verify restore and no data loss.
- **Appearance**: system/light/dark preference saved locally; theme covers responsive controls, dialogs and charts. Verify modes and persistence.
- **Integration**: transactional versioned migrations 006–010, run before server readiness; protect new group-associated data with membership checks and enable test identities only for explicit local/CI testing. Run complete Jest/Vitest/typecheck/build/Playwright against isolated local data. Open PR and merge only after checks pass.
