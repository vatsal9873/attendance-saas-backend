# Workforce Clarity — Attendance, Leave & Payroll App

A real, working full-stack version of the attendance/workforce dashboard: Express backend,
file-based database (easy to swap for Postgres), JWT auth, and a connected multi-page
frontend where every button actually does something.

## Quick start

```bash
npm install
npm run seed      # creates server/data.json with demo employees, devices, attendance, leave
npm start         # starts the server at http://localhost:3000
```

Open `http://localhost:3000/login.html` and log in with:

- **Email:** `elena@workforceclarity.demo`
- **Password:** `demo1234`

Every page (Dashboard, Employees, Attendance Records, Devices, Leave Management, Payroll,
Reports, Settings) is real — real navigation between pages, real login, real data pulled
from the backend, real writes that persist.

## Running the tests

Four test suites cover this end to end:

```bash
npm run test:api           # 60+ checks: every REST endpoint incl. shifts, payroll, team access
npm run test:pages         # loads every page headlessly and confirms it renders with no JS errors
npm run test:interactions  # simulates real clicks/form submits (add employee, approve leave, run payroll, create+assign shifts...)
npm run test:login         # login form: wrong password rejected, correct password creates a session
```

Run `npm run seed` again afterward if you want to reset back to clean demo data (the tests
write real records, same as a real user would).

## How it's structured

```
server/
  index.js   — Express app + all API routes
  db.js      — tiny file-backed database (reads/writes server/data.json)
  seed.js    — generates realistic demo data
  logic.js   — payroll/attendance calculations (pure functions, easy to unit test)
  auth.js    — JWT sign/verify middleware
public/
  *.html     — one real page per module, each fetching live data
  js/api.js  — fetch wrapper (attaches auth token, redirects to login on 401)
  js/shell.js— shared sidebar/topbar, wires up real navigation
tests/       — the 4 suites above
```

**Data storage:** `server/db.js` is a minimal JSON-file datastore — real persistence, zero
native dependencies, easy to read. It is intentionally swappable: every route calls
`db.all()`, `db.findById()`, `db.insert()`, `db.update()`, `db.remove()`. Rewrite those five
functions against Postgres/MySQL later and no route code has to change. **Do this before
you have more than a handful of real paying customers** — a single JSON file will not hold
up under concurrent writes from multiple businesses.

## Adding new companies later (if you ever want it back)

Open self-signup was built and tested earlier in this project but has been deliberately
removed — anyone finding the URL could otherwise create an account with no approval step.
If you want multiple companies on this platform later, the safer pattern is **you** (or an
internal admin panel) creating new companies manually — by invite, after a sales
conversation — rather than a public form. That's a smaller, more controlled version of the
multi-tenancy work than what open self-signup would need.

## Giving other people access (Team & Access)

Go to **Settings → Team & Access** while logged in as Elena (Owner). "+ Add Team Member"
creates a real login — pick a role and a temporary password, share that password with
them directly, and they can log in immediately at `/login.html` with it.

Roles, enforced by the backend (not just hidden in the UI):

- **Owner** — full access, including billing and removing other logins
- **Admin** — full day-to-day access, can also add/remove team logins
- **Manager** — employees, attendance, leave, payroll — cannot add/remove logins
- **Viewer** — read-only

Only Owners and Admins can add or revoke logins. You can't revoke your own access, and the
last remaining Owner can't be removed (so you can never accidentally lock yourself out).

Current limitation worth knowing: new logins are created with a password you set and hand
over directly — there's no "email an invite link" flow yet. Fine for a small team you're
onboarding personally; worth adding a proper invite-by-email flow before this scales past
people you know directly.

## Shifts (custom time slots)

Employees aren't all on one fixed schedule anymore. Go to **Shifts** to create custom slots
— for each day of the week, mark it working or off, set start/end times, and optionally
mark it a half-day. Two are seeded as examples:

- **Slot 1** — Mon–Sat full day (09:00–18:00), Sunday off
- **Slot 2** — Mon–Fri full day, Saturday half-day (09:00–13:00), Sunday off

Assign a shift to each employee from a dropdown right on the **Employees** page — no need
to open a separate form. This isn't cosmetic: the whole attendance/payroll pipeline is
shift-aware —

- A day an employee's shift marks "off" never generates an absence — no record, no
  deduction, nothing to review.
- **Late** detection compares a real punch against *that employee's* shift start time (with
  a 10-minute grace period), not a hardcoded 9am for everyone.
- **Overtime** is calculated against each day's actual expected length — a half-day's
  overtime baseline is shorter than a full day's, correctly.
- If someone punches in on a day their shift says is off, it's recorded as worked with 0
  expected minutes, so all of that time counts as overtime rather than skewing their "late"
  status.

A shift can't be deleted while employees are still assigned to it — reassign them first.

## Connecting a real biometric machine

Right now, `POST /api/devices/:id/punch` is what a real device hits when someone clocks in
— the Devices page's "Simulate Punch" button calls this exact endpoint to demonstrate it.
To go from simulated to real:

1. Most Indian biometric machines (ZKTeco, eSSL, Mantra, Realtime) either push logs to a
   local push-server protocol (ADMS/WDMS over TCP) or expose an SDK you poll periodically.
2. Write a small "device agent" (can be a lightweight Node/Python script running on-site,
   or the machine's own push config if it supports HTTP push) that translates a real punch
   event into a call to `POST /api/devices/:id/punch` with `{ employeeId }`.
3. You'll need a mapping table from the device's internal user ID to your `employees.id` —
   add an `externalDeviceUserId` field to the employee record for this.
4. Add a device-level API key (separate from user JWTs) so the on-site agent authenticates
   without needing a human login — don't reuse the owner's JWT for this.

## Payroll — what's real vs. what's still simplified

The calculation in `server/logic.js` is real (computed from actual attendance + leave
records, not hardcoded), but it's a simplified model: per-day rate deductions and a flat
1.5x overtime multiplier. It does **not** yet handle PF, ESI, professional tax, or TDS —
don't market it as full statutory payroll until that's added. Treat it as "attendance-based
salary calculation" for now.

## Before you sell this to a real business

- [ ] Swap `server/db.js` for a real database (Postgres recommended) — see above
- [ ] If you ever want multiple companies on the platform, add controlled (admin-created, not public-signup) multi-tenancy — every table would need a `companyId`, every query filtered by it
- [ ] Move `JWT_SECRET` out of the code default and into a real environment variable (see `.env.example`)
- [ ] Add real password reset / invite flow (right now there's one seeded login, plus whoever an Owner/Admin adds via Team & Access)
- [ ] Decide on and wire up subscription billing (Razorpay is the common choice in India)
- [ ] Get one real biometric device talking to `/api/devices/:id/punch` (see above)
- [ ] Pilot with one real business before deciding whether/how to onboard more

## Deploying somewhere real

This sandbox can't stay running after this conversation — to keep it live:

- **Backend:** Render, Railway, or Fly.io all run a Node/Express app like this directly
  from a git repo with minimal config. If you move to Postgres, all three also offer a
  managed Postgres instance you can attach.
- **Frontend:** it's already served by the same Express app (`public/` is served as static
  files), so it deploys together with the backend — no separate hosting needed.
- Set `JWT_SECRET` as a real environment variable on whichever platform you pick — don't
  ship the default in `auth.js` to production.
