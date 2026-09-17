# Phase 1 — Product & API Audit

**Status: CLOSED WITH RESIDUAL PRODUCTION ITEMS DOCUMENTED**

This document started as the Phase 1 audit of the attendance SaaS. The major Phase 2 hardening items identified by that audit have now been implemented and protected with regression checks. Remaining items are intentionally documented as product/compliance decisions or infrastructure work rather than left as silent defects.

## What was fixed

### P0 — Production safety and session security

1. **Destructive seed is guarded**
   - `server/db/seed_saas.js` refuses production execution.
   - It requires `ALLOW_DESTRUCTIVE_SEED=true`.
   - It refuses to run when `DATABASE_URL` or `DATABASE_URL_UNPOOLED` is configured.
   - The isolated SaaS regression suite also refuses configured PostgreSQL connections.

2. **Browser session hardening**
   - Browser authentication now uses the `wc_session` HttpOnly, SameSite=Strict cookie.
   - Password changes revoke existing sessions through `auth_version`.
   - Browser code no longer persists JWTs in localStorage/sessionStorage.
   - Bearer JWT support remains available for non-browser integrations and Socket/API clients.

3. **Security headers/CSP**
   - Production security middleware emits CSP, frame denial, nosniff, Referrer-Policy, Permissions-Policy, COOP, DNS prefetch controls and production HSTS.

### P1 — Business correctness

4. **Employee creation validation**
   - Required fields are trimmed before validation.
   - Email/PIN/name/department/role lengths and formats are validated.
   - Duplicate employee code and biometric PIN conflicts return targeted 409 responses.

5. **Employee code generation**
   - Automatic codes are derived from the highest existing `EMP-<number>` code for the current tenant and use insert retry handling for unique conflicts.
   - The code path is tenant-scoped and no longer depends on `COUNT(*)`.

6. **Leave calendar semantics**
   - Leave uses strict `YYYY-MM-DD` dates.
   - `daysCount` must exactly equal the inclusive calendar range; fractional calendar leave is rejected explicitly.
   - Overlap checks are tenant-scoped.

7. **Leave approval transactionality**
   - Approval uses `BEGIN`, row locks, balance checks, balance update, attendance materialization and final status update inside one transaction with rollback handling.
   - Leave balances are normalized across PostgreSQL JSONB and pg-mem test representations.

8. **Attendance corrections**
   - Correction requests persist requester identity.
   - Approval rejects self-approval and persists reviewer identity/time.
   - Overnight correction handling is covered by the hardened attendance logic.

9. **Payroll validation and finalization**
   - Payroll is schedule-aware, IST-aware, leave-aware and deterministic.
   - Paid leave does not create an absence deduction; unpaid leave does.
   - Approval validates UUIDs, rejects duplicate IDs, scopes employees to the tenant and locks the rows in a transaction.
   - Payroll finalization locks the tenant row, prevents finalized-month overwrite, persists finalization state and writes audit events.
   - Integration regression covers preview, leave effects, approval, finalization and month locking.

### P2 — Security/operations

10. **Audit IP capture**
    - The audit helper accepts and sanitizes the request IP.
    - Authentication, user-management, subscription, attendance-correction and payroll security events now pass request IP where the route owns the request context.

11. **Rate limiting**
    - The limiter uses Express' trusted `req.ip` path rather than manually trusting arbitrary forwarded headers.
    - It returns `Retry-After` and standard rate-limit response headers.
    - It remains intentionally process-local; a shared store is required before horizontal scaling.

12. **Tenant scoping**
    - Users, branches, employees, leave, attendance, devices, shifts, subscriptions and payroll operations perform tenant-aware reads/writes.
    - Payroll approval now validates all requested employee IDs inside the current tenant and row-locks them before mutation.

### P3 — UX and maintainability

13. **Attendance correction visibility**
    - Correction request/approval controls are present in the attendance UI with an approval filter.

14. **Leave UI consistency**
    - The UI requests whole calendar days and explains the exact date-range rule enforced by the API.

15. **Regression hygiene**
    - Obsolete local browser QA scripts were removed from the repository.
    - The CI workflow runs Phase 1–6 regression plus the isolated SaaS integration suite.
    - SaaS failures preserve an artifact log without masking the actual test exit code.
    - The SaaS integration suite covers cookie auth, tenant isolation, employee quotas, biometric punches, Socket.IO events, leave approval/balance effects and payroll finalization.

16. **Dependency refresh**
    - Runtime/test dependencies were refreshed to the current compatible versions recorded in `package.json` and `package-lock.json`.
    - CI currently installs the dependency set with zero reported npm audit vulnerabilities in the verified run.

## Remaining deliberate production work

These are not hidden defects; they are explicitly outside the current attendance-core hardening milestone:

- **Statutory Indian payroll:** PF, ESI, professional tax, TDS, payslip compliance and statutory filings are not implemented. Current payroll should be presented as attendance-based salary calculation rather than a statutory payroll engine.
- **Distributed rate limiting:** required before running multiple app instances behind a load balancer.
- **Production secret management:** development fixture credentials/device keys remain source-controlled only inside the guarded seed path. Production credentials must come from deployment secrets and must never reuse these fixtures.
- **Business subscription billing:** current subscription transitions are database/manual-plan operations; a payment-provider workflow is not yet part of this milestone.
- **Full live browser E2E:** repository CI is green; a live Render interactive browser smoke test could not be executed in this session because the available browser automation wallet had insufficient funds.

## Verification state

The latest verified GitHub Actions regression run completed successfully across:

- Phase 1 regression
- Phase 2 regression
- Phase 3 regression
- Phase 4 security regression
- Phase 5 device/integration regression
- Phase 6 tenant/branch/subscription regression
- Isolated SaaS backend regression

The isolated SaaS suite specifically verified HttpOnly cookie authentication, tenant isolation, quota enforcement, biometric attendance, leave approval and balance consumption, approved-leave attendance, payroll approval and payroll finalization/locking.
