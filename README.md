# POS MVP Starter Code

This is a simple full-stack POS starter based on the flow we discussed:

- PIN login
- category/product management
- POS sales screen
- cart
- hold order
- cash payment
- basic daily sales report
- staff management

## Stack

- Frontend: React + Vite
- Backend: Express
- Database: Supabase PostgreSQL via `pg`

## Run locally

### 1) Backend

```bash
cd backend
npm install
npm run db:schema
npm run dev
```

Backend runs on `http://localhost:4000`

### 2) Frontend

```bash
cd frontend
npm install
npm run dev
```

Frontend runs on `http://localhost:5173`

Set `DATABASE_URL` first. For local development, copy `backend/.env.example` to
`backend/.env` and use the pooled connection string from Supabase Dashboard →
Connect. In Hostinger, add the same variables through the application settings;
do not upload `.env` or commit database credentials.

## Existing SQLite data migration

After applying the schema, copy the existing local data once:

```bash
cd backend
npm run db:migrate:sqlite
```

The migration reads `backend/pos.db` and does not modify it. It creates new UUIDs
for legacy IDs while preserving relationships. Do not run this command repeatedly
against the same production database.

## Shared staff-calculation database

POS tables live in the `pos` PostgreSQL schema. The staff calculator continues to
own its existing tables in `public`.

- `pos.users.staff_id` optionally references `public.staff.id`.
- `pos.tables.branch_id` optionally references `public.branches.id`.
- `pos.shifts.staff_shift_id` can later reference `public.shifts.id`.
- The POS Staff screen can link a POS login to an existing staff-calculator record.

This separation prevents table-name collisions while allowing direct reporting and
foreign-key relationships between the applications.

## Frontend deployment

Set `VITE_API_URL` to the public URL of the deployed Express backend before running
the frontend build. Set backend `FRONTEND_ORIGIN` to the public frontend origin.

## Hostinger single-subdomain deployment

Deploy the repository root as a Node.js Web App. The root `package.json` builds the
React frontend and starts the Express backend; Express serves the built frontend on
the same subdomain.

- Build command: `npm run build`
- Start command: `npm start`
- Entry file, if Hostinger asks for one: `server.js`
- Node.js version: 20 or 22

Required Hostinger environment variables:

- `NODE_ENV=production`
- `DATABASE_URL` — Supabase pooled PostgreSQL connection string
- `DATABASE_SSL=true`
- `JWT_SECRET` — a long, random production secret
- `FRONTEND_ORIGIN=https://your-pos-subdomain.example.com`
- `REPORT_TIMEZONE=Europe/London`
- `DB_POOL_MAX=5`

Do not set `PORT` manually when Hostinger supplies it. After changing variables,
redeploy or restart the application. Verify `https://your-subdomain/health` first.

## Demo login after SQLite migration

- Manager PIN: `1234`
- Staff PIN: `1111`

## Notes

This is an MVP starter, not a production-ready POS.

### Included
- simple cash checkout
- held orders
- basic CRUD for staff, categories, products
- sales summary

### Not included yet
- card terminal integration
- receipt printer driver integration
- barcode scanner support
- inventory deduction
- refunds and voids workflow
- advanced permissions
- kitchen workflow
- tables/dine-in
- offline sync

## Suggested next steps

1. Add edit/delete forms for categories and products.
2. Add receipt template with store information.
3. Add role-based route protection.
4. Add refunds and end-shift balancing.
5. Replace SQLite with PostgreSQL for production.
