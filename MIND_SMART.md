# MIND_SMART — Salary Sathi Project Context

Last updated: 2026-10-22
Scope: payroll audit/fix work in the testing repository. Code and schema are the source of truth; this file and PAYROLL_ENGINE.md are navigation/context, not proof that a feature works.

## 1. Project summary

Salary Sathi is a multi-tenant attendance, leave and payroll SaaS. Core backend technology is Node.js + Express and PostgreSQL through the existing pg layer. The frontend is vanilla JavaScript/HTML with shared API/UI/shell helpers and Tailwind CSS. Hosted environments have used Render and Neon; do not change hosting architecture or add an ORM/framework for a routine bug fix.

Important product constraints:
- Tenant isolation on every database query and every action.
- Existing authentication uses an HttpOnly session design; do not move credentials to localStorage/sessionStorage.
- Audit sensitive changes and payroll finalization.
- Preserve finalized payroll snapshots rather than recalculating history.
- Dates/work dates follow existing IST helpers.
- Additive schema changes only. Do not reset or drop data.
- No Salary Sathi branding should use the trademark symbol.

## 2. Repositories and environment boundaries

- Testing repository: https://github.com/vatsal9873/attendance-saas-backend
- Production repository: https://github.com/salarysathi/salary-sathi
- Production site: https://salarysathi.co.in

**Testing is the only writable environment for this task.** The active development branch for the payroll audit is fix/payroll-engine-audit-2026-10, targeting testing main via PR #64. Never write to production repo, production Render service, or production database; no promotion/deployment is authorized by this task. If promotion is later requested, first review diffs, tests, CI and pay impact explicitly.

The baseline inspected before changes had successful runs for CI Regression and Payroll Critical Verification on testing main commit 9a913361ac5fcdd823328101828374784704d9f6. This is historical baseline evidence only. Always inspect the latest head SHA and workflow results before saying the updated branch passed.

## 3. Payroll source map — read this first for salary changes

- Detailed source-of-truth guide: PAYROLL_ENGINE.md
- Phase 3 migration/API proposals (design-only): PAYROLL_PHASE3_DESIGN.md
- Frontend: public/payroll.html
- Calculation/API backend: server/routes/payroll_routes.js
- Rules UI/API: public/rules.html and server/routes/rules_routes.js
- Effective-dated rules: server/services/rules_service.js
- Leave approval/balances/day allocations: server/routes/leave_routes.js
- Attendance and overtime corrections: server/routes/attendance_routes.js
- Finalized period guard: server/services/payroll_lock_service.js
- Schema: server/db/schema.sql and server/db/employee_profile_schema.sql
- Formula tests: tests/payroll_critical.test.js
- Multi-tenant HTTP regression: tests/test_saas_backend.js
- HTTP smoke test: test_integration.sh
- CI workflow: .github/workflows/ci.yml

## 4. Payroll architecture in one page

The preview is calculated from active employees, current salary/profile fields, current shift schedules, daily attendance, approved leave, holidays, company rule versions, overtime approvals, and active advances.

Payroll unit handling:
- Month: complete Basic + HRA + Special Allowance + optional Variable Pay is the regular rate. Do not add Base Salary or CTC again. Incomplete component structure falls back to full Base Salary and shows a warning.
- Day/hour: Base Salary is the selected rate. Monthly CTC/components are not added.
- Monthly attendance deductions, pre-join proration, and derived monthly OT hourly rate use one configured day denominator: calendar days, scheduled days, or fixed days. Default salary basis is scheduled_days.
- Missing punch-out defaults to unpaid until corrected. A tenant's explicitly saved false setting remains false.
- Percent-mode TDS uses payable base earnings plus overtime. PF/ESI/PT/TDS use owner-configured formula settings and applicability flags; this is not a full statutory/tax engine.
- Attendance deduction is capped at monthly regular earnings. Statutory items are independently rounded to whole rupees using Math.round. Other money lines are handled in paise; final net defaults to nearest rupee.
- Advance recovery comes after attendance and employee statutory deductions, and is capped to net available. Finalization reduces outstanding balances by the amount actually recovered; preview is pure.
- Status-only On Leave without approved leave is an absence and is flagged.
- Ready rows have approved net/hash fingerprints. If pay-relevant values change, finalization refuses to finalize and returns stale rows to Pending.
- Finalization runs after the selected month is closed, rechecks in a REPEATABLE READ transaction using the same DB client, requires hard checks to clear and warnings to be acknowledged, writes a saved row/rule snapshot and audit event, then locks the period.
- Finalized GET preview reads the saved snapshot, not recalculated current data. Finalization does not transfer money.

Refer to PAYROLL_ENGINE.md for formulas, endpoints, row statuses, database relationships, salary examples, permissions, and edge cases.

## 5. Payroll audit work in the testing branch

This branch is implementing:
- Basis-aware monthly day rate for deductions, pre-join proration and derived overtime.
- Consistent nearest-rupee rounding default, paise arithmetic helpers and documented statutory rounding.
- Missing-punch default true while preserving explicit company settings.
- Net-available capped advance recovery and actual-balance reduction.
- Prorated percentage TDS.
- Unapproved On Leave treated as absence.
- Per-day approved leave allocations and configured-policy fallback for legacy leave.
- Approved net/hash and stale Ready rejection.
- Transaction-consistent payroll finalization and GET /checks preflight.
- Owner/Admin gates for payroll preview/history/advances.
- Finalized-period guards on attendance corrections, overtime approvals, leave approval and affected holidays.
- Approval month validation, active employee advances, rule effective-date warning, CSV export scope.
- Regression tests, and updated MIND_SMART.md / PAYROLL_ENGINE.md.

Do not assume these changes are merged or deployed. Read the current PR head and CI output first. A workflow that stopped before the payroll test step is not a passing test.

## 6. Tests and safe workflow

Primary payroll formula test: npm run test:payroll.
Other important checks: npm run test:saas, npm run test:integration, npm run test:phase2, plus all checks in .github/workflows/ci.yml and the Payroll Critical Verification workflow.

Required change workflow:
1. Inspect testing branch code/schema/tests and compare relevant files to production only for drift; use production read-only.
2. Capture existing test baseline and exact latest commit SHA.
3. Add a failing regression before making pay-affecting code changes.
4. Make small, focused commits on a testing feature branch.
5. List every pay-impacting behavior change with old/new numeric examples.
6. Run focused payroll tests, role/tenant tests, full CI and integration smoke; inspect job logs on failure.
7. Update this file and PAYROLL_ENGINE.md so they match implemented code. Remove unverified claims.
8. Do not merge/promote/deploy until actual current checks pass and the requested testing-only workflow is clear. Never touch production in this task.

## 7. Security and data invariants

- Every payroll route is authenticated and tenant-scoped.
- Use parameterized SQL; never build SQL with untrusted values.
- Preserve requireRoles checks; backend authorization cannot depend on UI visibility.
- Do not log real employee data, credentials, or secrets. Tests should use synthetic records and generated ephemeral passwords where practical.
- Approval, finalization, leave allocation and advance updates should remain transactional/audited.
- Do not alter saved finalized snapshots or use current employee pay/shift data to rewrite an old run.
- Migrations must be additive/idempotent; rollback by reverting app code and leaving compatible additive schema in place, not by dropping data.

## 8. Known gaps and Phase 3 designs — do not implement without confirmation

Detailed proposed migration and API shapes are recorded in PAYROLL_PHASE3_DESIGN.md. It is a proposal, not implemented behavior.

The audit prompt requests design first for these features. Keep them design-only until separately approved:
1. Supplementary payroll runs for employees left Pending after a period run, with a run_no and uniqueness preventing double payment per employee/period.
2. Payroll adjustments (earnings/deductions, reason, actor, audit, period lock, snapshot) for bonuses, fines, arrears and post-lock corrections.
3. Exit/termination date and final settlement for employees who leave mid-month.
4. Effective-dated salary and shift history, including splitting a month at a revision date.
5. Optional late/early deduction policy.
6. Payment date/mode tracking without transferring funds.
7. A proper statutory module with configurable eligibility, ceilings and region/state PT slabs, verified by payroll professionals.
8. Half-day leave if leave workflow is upgraded end-to-end.
9. Consider OT approval by default for newly provisioned tenants only; never change existing tenants' behavior automatically.

Other currently known limitations:
- Payroll selects Active employees only; exit settlement is absent.
- Current salary profile and current shift are used; history is absent.
- Leave request API is whole-day only.
- Leave approval re-evaluates approved requests for the same employee, policy and leave year in chronological date order, reassigns paid/unpaid allocations and synchronizes balance/request summaries transactionally. Regression coverage proves older dates win even when approved after newer leave. Half-day leave remains unsupported end-to-end.
- A stale row after a finalized run cannot be added through a second run today; this is covered by Phase 3 supplementary payroll design.
- Configurable statutory arithmetic is not a complete Indian statutory/legal payroll engine.
- Rule versions are selected by the first day of the month; a mid-month effective date applies from the next payroll month.

## 9. Final report checklist for the payroll audit

- Phase 0 V1–V14 verification table.
- Testing/production file drift summary, without production writes.
- Changes grouped by phase with commits and regression tests.
- Pay-impact table with before/after amounts.
- Additive migration list and rollback notes.
- Last code verification before this docs update: commit 89bc9775c8b98ae3931c40818be3194c3b66f740 passed [CI Regression](https://github.com/vatsal9873/attendance-saas-backend/actions/runs/39686068315) and [Payroll Critical Verification](https://github.com/vatsal9873/attendance-saas-backend/actions/runs/39686068327). Re-run for the final PR head after docs or code updates.
- Honest remaining risks and Phase 3 proposed migration/API shapes for confirmation.
