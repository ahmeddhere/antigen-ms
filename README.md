# Banadir EPI Stock

Vaccine stock for Banadir Region: receive, request, transfer, daily usage, wastage, monthly reports.

- root: Next.js 16 app (App Router, shadcn/ui), web + mobile PWA: `app/`, `components/`, `hooks/`, `lib/`, `public/`
- `supabase/` PostgreSQL schema, stock engine, RPCs, RLS, seed (Supabase CLI)
- `docs/` plan, implementation plan, database design v2

## Run locally

Requirements: Docker Desktop running, Node 20+.

1. Start the database (first run downloads images, a few minutes):

       npx supabase start

   Studio (tables, SQL editor): http://127.0.0.1:54323

2. Create `.env.local` (values from `npx supabase status -o env`):

       NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321
       NEXT_PUBLIC_SUPABASE_ANON_KEY=<PUBLISHABLE_KEY or ANON_KEY>

3. Start the app:

       npm install
       npm run dev -- -p 3100

   Open http://localhost:3100

## First sign-in

The seed creates no accounts. Make the first administrator by hand, with your own email and password:

1. Supabase Studio > Authentication > Users > Add user. Tick "Auto Confirm User".
2. Studio > SQL editor, with the same email in lowercase:

       insert into public.profiles (id, email, full_name, role, location_id)
       select u.id, u.email, 'Administrator', 'ADMIN', l.id
       from auth.users u, public.locations l
       where u.email = '<your email>' and l.level = 'REGION';

Every other account is created in Admin > Users.

## Database

- Reset to an empty system: `npx supabase db reset` (runs every migration and `supabase/seed.sql`)
- Ledger check: `select * from app.check_invariants();` must return no rows
- Clients only read (RLS). Every change goes through `public.rpc_*`, every stock change through `app.stock_post()`.

## Status

- Done: schema v2, stock engine, RPCs, RLS, seed, real email login and route protection.
- Live data: after sign-in `lib/live.ts` loads everything the user may see (RLS) into the shapes the screens read, so Dashboard, Stock and the other screens show database data.
- Writes wired to the database: wastage, usage (save, DCC late entry, one correction within 2 hours), transfers (confirm with differences, request create/approve/reject, send, redistribution, monthly distribution, receive, resolve differences).
- Administration (ADMIN and REGION roles, enforced in the database by `app.require_admin()`): locations, items, lots, users, month closing and reopening, audit log. Accounts (create, email, password, delete) go through `app/api/admin/users` with the server-only `SUPABASE_SERVICE_ROLE_KEY`. Delete works only for records without history; otherwise deactivate.
- Reports R1-R4 read the database (`rpc_report_stock`, `rpc_report_distribution`).
- Loading: every list is read page by page (`lib/paging.ts`). A change reloads only its own part, and the ledger only its new rows (`lib/live.ts`). Transfers, requests and receipts cover the last 12 months, plus older ones still open.

## Tests

    npm test

Runs the checks in `tests/` (no database needed). The SQL tests in `supabase/tests/` each need their own empty throwaway database with every migration applied; never run them on the real project.

## Credits

Menu and action icons: [Solar Bold Duotone](https://icon-sets.iconify.design/solar/) by 480 Design, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
