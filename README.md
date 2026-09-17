# Workforce Clarity — Attendance SaaS

A multi-tenant attendance and workforce management SaaS built with **Node.js + Express + PostgreSQL (Neon-compatible) + JWT + Socket.io** and a server-served HTML frontend.

## Current modules

- Dashboard
- Employees
- Shifts
- Attendance & corrections
- Leave management
- Devices / biometric integration
- Reports
- Payroll / attendance-based salary calculation
- Company settings
- Team & access
- Subscription plans
- Branches
- SaaS SuperAdmin APIs

## Architecture

```text
Browser
  ↓
public/*.html + public/js/*
  ↓
Express REST API
  ↓
PostgreSQL
  ↓
Neon (production)
```

The backend uses tenant-scoped queries so each company operates on its own employees, attendance, devices, shifts, leave, payroll and related records.

## Local setup

### 1. Install dependencies

```bash
npm install
```

### 2. Configure environment

Create `.env.local` (or `.env`) with at least:

```env
DATABASE_URL=your-postgresql-connection-string
JWT_SECRET=your-long-random-secret
JWT_EXPIRES_IN=7d
PORT=3000
```

Do **not** commit real database URLs, JWT secrets, passwords, or device API keys.

### 3. Apply the database schema

```bash
npm run migrate
```

### 4. Seed data — development/testing only

```bash
npm run seed
```

> **Warning:** the current seed script intentionally deletes existing application records before rebuilding its demo dataset. Never run `npm run seed` against a production database.

### 5. Start the server

```bash
npm start
```

Then open:

```text
http://localhost:3000/login.html
```

## Testing

Available test commands are listed in `package.json`:

```bash
npm run test:phase1
npm run test:phase2
npm run test:phase3
npm run test:phase4
npm run test:phase5
npm run test:phase6
npm run test:saas
```

The `test:saas` suite uses the destructive seed and is therefore explicitly guarded against running when `DATABASE_URL` or `DATABASE_URL_UNPOOLED` is configured. It should be treated as a local isolated verification suite, not a production test.

The phase tests are primarily regression checks and pure-logic/static checks. They do not by themselves prove that every browser workflow or production database operation works correctly.

## Authentication and authorization

JWT authentication is required for tenant-scoped APIs. Tokens include the user, role, tenant and authentication version. The backend rechecks the current user record, account status, role, tenant assignment and authentication version on protected requests.

Roles currently include:

- **Owner** — full access, including subscription management
- **Admin** — day-to-day administration and team access
- **Manager** — employee, attendance, leave and payroll management
- **Viewer** — read-only access
- **SuperAdmin** — platform-level SaaS administration

## Attendance

Attendance is based on employee shifts and biometric/manual punches. The system supports:

- shift-aware start/end times
- grace periods
- late detection
- half days
- overnight shifts
- overtime calculation
- leave synchronization
- attendance correction requests
- biometric punch ingestion
- duplicate external punch protection

## Biometric devices

Devices authenticate with a device serial plus API key rather than a human user's JWT. API keys are stored hashed and can be rotated. Punch ingestion supports single and batch events and includes duplicate-event protection.

A real hardware integration still requires a device-specific connector/agent or a machine protocol supported by the chosen hardware.

## Payroll scope

Payroll currently provides **attendance-based salary calculation**. It is not yet a complete Indian statutory payroll engine. PF, ESI, professional tax, TDS and other statutory rules must be implemented and validated before marketing the module as statutory payroll.

## SaaS / subscription scope

The application contains tenant plans, workforce/device limits, subscriptions and branch management. The current plan-change endpoint updates the stored plan and limits; a production billing provider/webhook flow still needs to be integrated before accepting real subscription payments.

## Production checklist

Before onboarding real customers:

- [ ] Remove/replace all development seed credentials and device keys.
- [ ] Ensure production `JWT_SECRET` is a strong secret stored only in the hosting environment.
- [ ] Never run the destructive seed script against production.
- [ ] Complete API and browser workflow testing.
- [ ] Verify tenant isolation with production-like PostgreSQL tests.
- [ ] Verify role permissions for every protected endpoint.
- [ ] Harden browser authentication/session storage and XSS protections.
- [ ] Add/verify production security headers and CORS policy.
- [ ] Make multi-step leave and payroll operations transactional where required.
- [ ] Finish payroll/statutory requirements if statutory payroll is offered.
- [ ] Integrate real billing provider webhooks before taking payments.
- [ ] Pilot with one real business before broad rollout.
