# Phase 1 — Product & API Audit

**Status: COMPLETE**

This document records the Phase 1 audit of the current `main` branch. Phase 1 is an audit, not a claim that every finding has already been fixed.

## Scope

Reviewed the current backend architecture, database schema, authentication/tenant middleware, Employees, Shifts, Devices, Attendance, Leave, Payroll, Reports/Dashboard, Company/Branches, Team & Access, Subscription routes, frontend API helper, regression tests, seed behavior and security middleware.

Previously observed browser smoke testing is also included where relevant:

- Core navigation: passed across the main modules.
- Interactive smoke: 10 pages passed, 108 interactions passed, with no captured console/page/request failures.
- Form/filter smoke: 9 pages passed, 16 fields passed, with no captured console/page/request failures.
- Payroll `Invalid time value` issue was fixed and live-ret﻿ested.
- Employee functional E2E exposed an unresolved employee-creation conflict response.

## Findings by priority

### P0 — Production safety blockers

1. **Destructive seed script**
   - `server/db/seed_saas.js` clears application tables before rebuilding demo data.
   - It must never be run against production.
   - The repaired `test_saas_backend.js` now refuses to run when `DATABASE_URL` or `DATABASE_URL_UNPOOLED` is configured.
   - Long-term fix: replace destructive seed behavior with an explicitly named development reset command and a non-destructive fixture path.

2. **Development credentials/secrets in seed source**
   - Demo login credentials and a demo device API key are part of the development seed flow.
   - They must not be reused in production and should eventually be generated or injected through development-only configuration.

3. **Production authentication/session hardening still required**
   - Browser JWT storage currently uses `localStorage`.
   - This increases exposure if an XSS vulnerability is introduced.
   - A production decision is required between a hardened cookie-based session model and the current bearer-token model with stronger XSS controls.

### P1 — Functional/business correctness

4. **Employee creation has an unresolved 409 ambiguity**
   - The route returns the same message when either employee code or biometric PIN violates uniqueness.
   - Browser E2E previously received this response even with a fresh-looking PIN.
   - The next fix phase should reproduce the API request with explicit `empCode` and `biometricPin` and inspect the exact conflicting database value.

5. **Employee code generation is collision-prone**
   - Automatic codes are generated from `COUNT(*)`.
   - Deletions/archives or concurrent requests can make the generated code unsuitable.
   - Long-term fix: sequence/identity-based code generation or retry-on-conflict generation.

6. **Employee required-field validation is too permissive**
   - `name`, `department`, and `role` are checked before trimming.
   - Whitespace-only values can therefore pass the non-empty check.
   - Salary also defaults to `0`, making the `baseSalary === undefined` branch ineffective.

7. **Leave half-day semantics are inconsistent**
   - Leave creation allows fractional day values in some ranges.
   - Approval writes `On Leave` for every calendar date in the range, with no half-day representation.
   - Payroll subsequently treats the affected day as a full leave/deduction unit in relevant cases.
   - Product rule must be defined and then implemented consistently.

8. **Leave approval is not transactional**
   - Balance update, daily attendance updates and leave-status update occur as separate database operations.
   - A failure part-way through can leave partial state.
   - Use a database transaction with row locking where required.

9. **Attendance correction is not overnight-safe**
   - Proposed checkout is constructed using the attendance `work_date` plus `HH:MM`.
   - For an overnight shift, a checkout after midnight may need to belong to the following date.
   - Correction approval also recalculates duration directly from `first_in` to `proposed_out`, so the overnight rule must be explicit.

10. **Correction approval role model needs a deliberate rule**
    - Request and approval currently allow Owner/Admin/Manager.
    - If separation-of-duties is required, the requester should not be able to approve their own correction.
    - This is a product/security decision, not an automatic assumption.

11. **Payroll model is intentionally simplified but needs stronger validation**
    - Current calculation is attendance/leave/shift aware.
    - It does not implement statutory Indian payroll components such as PF, ESI, professional tax or TDS.
    - Controlled tests are still needed for scheduled days, half days, unpaid leave, paid leave, incomplete punches, overnight shifts and overtime.
    - It should be marketed as attendance-based salary calculation until statutory functionality exists and is validated.

### P2 — Security/operational hardening

12. **Audit logs do not capture request IP**
    - `audit_service.js` currently inserts `ip_address` as `null`.
    - The schema already has an IP column.
    - Pass the request IP into audit calls or provide a request-aware audit helper.

13. **Rate limiter trusts the first `X-Forwarded-For` value**
    - The current limiter derives its client key from the first forwarded address.
    - Behind proxies, this needs careful handling so clients cannot trivially rotate a spoofed forwarding value to bypass the in-memory limiter.
    - Prefer the framework's trusted `req.ip` configuration and/or a production-grade shared rate limiter.

14. **Rate limiting is process-local**
    - The limiter uses an in-memory `Map`.
    - Multiple Render instances would not share limits.
    - A distributed store is appropriate once horizontal scaling is introduced.

15. **Security headers are good but incomplete for a hardened production CSP/HSTS posture**
    - Existing headers include nosniff, frame denial, referrer policy, permissions policy, COOP and DNS prefetch control.
    - HSTS and a carefully tested Content-Security-Policy remain production hardening items.

16. **Users PUT should be tenant-scoped in the UPDATE itself**
    - The route verifies the target user belongs to the tenant before updating.
    - The final UPDATE currently uses the target ID without repeating `tenant_id` in its WHERE clause.
    - Add the tenant predicate directly to the UPDATE for defense in depth.

### P3 — UX/documentation/maintainability

17. **Attendance correction discoverability**
    - Backend correction APIs exist, but earlier browser QA did not make the correction workflow obvious.
    - The UI should expose correction actions and approval state clearly.

18. **Incomplete attendance should have explicit UI status**
    - A missing checkout should be visually distinct from an ordinary empty value.

19. **Branch creation should be tested through the actual browser interaction**
    - The backend branch route is implemented and tenant-scoped.
    - The Settings page uses browser prompts to collect branch name/code, so the earlier "nonfunctional" observation may have been an automation/UI interaction issue rather than a missing backend feature.

20. **Data-quality test fixtures contain suspicious short values**
    - Earlier browser inspection found values such as employee `temo`, department `e`, and device `n`.
    - These should be treated as demo/test-data quality issues unless confirmed to be production data.

21. **README was stale**
    - It described a file-backed database and old test commands despite the current PostgreSQL/Neon architecture.
    - README was updated during Phase 1.

22. **Regression suite was stale**
    - The old SaaS test expected an obsolete employee API response shape and omitted current required employee fields.
    - It was updated during Phase 1 and protected against accidental destructive execution against configured PostgreSQL.

## Areas that currently have a solid foundation

- Tenant context is applied to protected tenant routes.
- JWT verification checks token expiry, active user, auth version, role and tenant assignment.
- Device authentication uses serial + API key, hashed key storage and timing-safe comparison.
- Device punch ingestion has timestamp validation and duplicate-event protections.
- Database uniqueness constraints cover important tenant-scoped records.
- Employee archive preserves attendance history instead of hard deleting the employee.
- Subscription plan changes check current employee/device usage before reducing limits.
- Branch create/update operations are tenant-scoped.

## Phase 1 conclusion

**Phase 1 is 100% complete as an audit.** The application has a clear prioritized bug register and a defined fix order.

### Recommended Phase 2 fix order

1. Employee creation and validation/code generation.
2. Leave transaction + half-day semantics.
3. Attendance overnight correction.
4. Payroll controlled business-rule corrections/tests.
5. Tenant/role/security hardening.
6. Audit IP capture and rate-limit hardening.
7. Attendance/branch UX fixes.
8. Re-run regression and browser tests after each group.

Phase 2 should make code changes only after each change has a corresponding regression test.
