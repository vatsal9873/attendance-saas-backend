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

All tenant-facing queries are scoped to the authenticated organization.

## Local setup

```bash
npm install
```

Create `.env.local` (or `.env`) with at least:

```env
DATABASE_URL=your-postgresql-connection-string
JWT_SECRET=your-long-random-secret
JWT_EXPIRES_IN=7d
PORT=3000
```

Never commit real database URLs, JWT secrets, passwords, or device API keys.

Apply the schema:

```bash
npm run migrate
```

### Development seed safety

The SaaS seed is **destructive** and is disabled by default. It refuses to run in production and refuses to run when a PostgreSQL/Neon database URL is configured.

Only use it with the isolated in-memory development/test database by explicitly setting:

```text
ALLOW_DESTRUCTIVE_SEED=true
```

Never set that flag on a production service.

Start locally:

```bash
npm start
```

## Testing

Phase regression checks:

```bash
npm run test:phase1
npm run test:phase2
npm run test:phase3
npm run test:phase4
npm run test:phase5
npm run test:phase6
```

The isolated SaaS suite is:

```bash
npm run test:saas
```

It is guarded against configured PostgreSQL/Neon databases and requires explicit destructive-seed opt-in for local fixture use.

GitHub Actions also runs the phase regression suite on pushes and pull requests to `main`.

These tests complement, but do not replace, live browser and production-database verification.

## Authentication and authorization

JWT authentication is required for tenant-scoped APIs. Tokens include the user, role, tenant and authentication version. Protected requests recheck the current user record, account status, role, tenant assignment and authentication version.

Roles: **Owner**, **Admin**, **Manager**, **Viewer**, and platform **SuperAdmin**.

## Attendance

Attendance supports shift-aware start/end times, grace periods, late detection, half days, overnight shifts, overtime, leave synchronization, correction requests, biometric punches and duplicate external-event protection.

Attendance corrections persist the requester and reviewer and enforce separation of duties so a requester cannot approve their own correction.

## Biometric devices

Devices authenticate with a device serial plus API key. API keys are stored hashed and can be rotated. Punch ingestion supports single/batch events, timestamp validation and duplicate-event protection.

A real hardware integration still requires a device-specific connector/agent or a machine protocol supported by the selected hardware.

## Payroll scope

Payroll currently provides **attendance-based salary calculation**. It is not a complete Indian statutory payroll engine. PF, ESI, professional tax, TDS and other statutory rules must be implemented and validated before marketing it as statutory payroll.

## SaaS / subscription scope

The application contains tenant plans, workforce/device limits, subscriptions and branches. Plan changes are transaction-protected. A production billing provider/webhook flow is still required before accepting real subscription payments.

## Production checklist

Before onboarding real customers:

- [ ] Replace all development/demo credentials and device keys.
- [ ] Ensure production `JWT_SECRET` is a strong secret stored only in the hosting environment.
- [ ] Never run the destructive seed in production.
- [ ] Complete live API and browser workflow testing.
- [ ] Verify tenant isolation with production-like PostgreSQL tests.
- [ ] Verify role permissions for every protected endpoint.
- [ ] Harden browser authentication/session storage and XSS protections.
- [ ] Add/verify production CORS policy and a tested Content-Security-Policy.
- [ ] Use a shared rate-limit store when running multiple application instances.
- [ ] Finish statutory payroll requirements if statutory payroll is offered.
- [ ] Integrate real billing provider webhooks before taking payments.
- [ ] Pilot with one real business before broad rollout.
