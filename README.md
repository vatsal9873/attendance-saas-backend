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
Express REST API + Socket.io
  ↓
PostgreSQL
  ↓
Neon (production)
```

All tenant-facing queries are scoped to the authenticated organization.

## Project context for AI/developers

See **[MIND.md](./MIND.md)** for the deep system model, file structure, module relationships, business invariants, security rules, employee/privacy architecture, attendance/leave/payroll behavior, testing workflow, known limitations, and rules for safely modifying the system.

`README.md` is the human-facing setup/production overview. `MIND.md` is the detailed AI/developer context and should be updated whenever major architecture or business rules change.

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
npm run test:phase7
npm run test:phase8
npm run test:saas
```

The SaaS suite is guarded against configured PostgreSQL/Neon databases and exercises the isolated pg-mem fixture end to end: cookie authentication, tenant isolation, employee quotas, biometric punches, Socket.IO events, leave approval/balance effects and payroll approval/finalization.

GitHub Actions runs all regression phases on pushes and pull requests to `main`. The CI job preserves the SaaS test log as an artifact when that stage fails without masking the real test exit code.

## Authentication and authorization

Browser sessions use the `wc_session` **HttpOnly + SameSite=Strict** cookie. Browser JavaScript does not store JWTs in localStorage/sessionStorage. Bearer JWTs remain available for non-browser integrations and Socket/API clients.

Tokens include the user, role, tenant and authentication version. Protected requests recheck the current user record, account status, role, tenant assignment and authentication version.

Roles: **Owner**, **Admin**, **Manager**, **Viewer**, and platform **SuperAdmin**.

## Security hardening

The API sets CSP, frame denial, `nosniff`, Referrer-Policy, Permissions-Policy, COOP, DNS prefetch controls and production HSTS. Login and password-change flows are rate-limited and audit IP information is captured by security-sensitive routes.

The rate limiter is intentionally process-local for the current single-instance architecture. A shared store is needed before horizontal scaling.

## Attendance

Attendance supports shift-aware start/end times, grace periods, late detection, half days, overnight shifts, overtime, leave synchronization, correction requests, biometric punches and duplicate-event protection.

Attendance corrections persist the requester and reviewer and enforce separation of duties so a requester cannot approve their own correction.

## Biometric devices

Devices authenticate with a device serial plus API key. API keys are stored hashed and can be rotated. Punch ingestion supports single/batch events, timestamp validation and duplicate-event protection.

A real hardware integration still requires a device-specific connector/agent or a machine protocol supported by the selected hardware.

## Leave

Leave requests use strict calendar-date ranges. The requested day count must exactly match the inclusive date range, and approval updates leave balances and `On Leave` attendance atomically.

Half-day leave through the leave-calendar API is intentionally not supported yet; half-day attendance remains a separate attendance state.

## Payroll scope

Payroll currently provides **attendance-based salary calculation**. It is not a complete Indian statutory payroll engine. PF, ESI, professional tax, TDS and other statutory rules must be implemented and validated before marketing it as statutory payroll.

Payroll approval validates tenant ownership, locks employee rows during approval, audits the action, and finalization locks the tenant payroll operation and month state.

## SaaS / subscription scope

The application contains tenant plans, workforce/device limits, subscriptions and branches. Plan changes are transaction-protected. A production billing provider/webhook flow is still required before accepting real subscription payments.

## Dependency baseline

The runtime/test dependency baseline has been refreshed and locked in `package-lock.json`. CI verified the refreshed dependency set with `npm ci` and reported zero npm audit vulnerabilities in the successful regression run.

## Production checklist

Before onboarding real customers:

- [ ] Replace all development/demo credentials and device keys.
- [ ] Ensure production `JWT_SECRET` is a strong secret stored only in the hosting environment.
- [ ] Never run the destructive seed in production.
- [ ] Complete live API and browser workflow testing after every major deployment.
- [ ] Verify tenant isolation with production-like PostgreSQL tests.
- [ ] Verify role permissions for every protected endpoint.
- [ ] Keep browser authentication on the hardened cookie session path and continue XSS/CSP testing.
- [ ] Verify the production reverse-proxy/trust-proxy configuration before relying on `req.ip`.
- [ ] Use a shared rate-limit store when running multiple application instances.
- [ ] Finish statutory payroll requirements if statutory payroll is offered.
- [ ] Integrate real billing provider webhooks before taking payments.
- [ ] Pilot with one real business before broad rollout.
