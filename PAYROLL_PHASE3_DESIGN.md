# Salary Sathi Payroll Phase 3 — Design Only

**Status: proposal only. Nothing in this document is implemented by the current payroll-fix branch. Do not code Phase 3 until the product owner confirms the design.**

## Design constraints

Keep tenant-scoped queries, Owner/Admin authorization, audit events, IST work-date handling, HttpOnly sessions, additive/backward-compatible migrations and immutable finalized `payroll_runs.summary` snapshots. Never recalculate or rewrite an older finalized snapshot from current employee/attendance data.

## P3.1 Supplementary payroll for Pending employees (V14)

**Goal:** after run 1 is finalized, pay a previously Pending employee in a separate run without paying any employee twice for the same tenant/month.

**Migration proposal**
- Add `run_no INTEGER NOT NULL DEFAULT 1 CHECK (run_no > 0)` to `payroll_runs`; replace its tenant/month uniqueness with tenant/month/run_no uniqueness. The migration must verify the exact existing constraint name, backfill existing runs as run 1 and preserve all summary JSON.
- Add `run_no INTEGER NOT NULL DEFAULT 1` to `payroll_approvals`; update its unique key to tenant/employee/month/run_no. Existing approvals remain run 1.
- Add `payroll_run_employees`: tenant_id, period_month, employee_id, payroll_run_id, run_no, net_amount, immutable row_snapshot and created_at. Enforce `UNIQUE(tenant_id, period_month, employee_id)` to prevent the same employee appearing in two finalized runs for one period.
- Backfill the new row table from existing finalized `payroll_runs.summary.rows`, using `ON CONFLICT DO NOTHING`; validate backfill counts before rollout.
- Store pending employees' full row snapshots at the first run, not just their names. Earlier run records and snapshots remain immutable.

**API proposal**
- `GET /api/v1/payroll/supplementary/candidates?month=YYYY-MM`: Owner/Admin list of unpaid pending snapshots.
- `PUT /api/v1/payroll/supplementary/approve`: Owner/Admin body `{month, employeeIds}`; approve snapshot-backed amounts for run N.
- `POST /api/v1/payroll/supplementary/run`: Owner/Admin body `{month, employeeIds, acknowledgeWarnings}`; create next run_no transactionally and insert only employees without a finalized payroll_run_employees row for that period.
- Extend `GET /api/v1/payroll/runs` to return run_no, counts and saved summaries.

**Open risk:** advances and statutory settings can change after run 1. The supplementary run should use saved pay and rule context, not live salary/attendance. Confirm how to handle any balance reconciliation before implementation.

## P3.2 Payroll adjustments

**Migration proposal:** `payroll_adjustments` with tenant_id, employee_id, source_period, effective_period, kind (earning/deduction), category, positive NUMERIC(14,2) amount, required reason, status (Pending/Approved/Voided), created_by, approved_by, optional source_adjustment_id for carry-forward, and timestamps. Add tenant/effective_period/employee indexes. Void records instead of deleting them.

Only Approved adjustments enter preview and the finalized row snapshot, with the adjustment IDs and reasons. An adjustment to a locked period must not change that run; it should be explicitly carried into the next open month and record both source and effective periods.

**API proposal:** `GET /api/v1/payroll/adjustments?month=YYYY-MM`, `POST /api/v1/payroll/adjustments`, `PUT /api/v1/payroll/adjustments/:id/approve`, `POST /api/v1/payroll/adjustments/:id/void`.

**Open decision:** whether each earning/deduction category contributes to PF/ESI/TDS bases and its ordering relative to statutory deductions. This requires payroll-professional review, not a generic assumption.

## P3.3 Exit date and final settlement (V9)

**Migration proposal:** add nullable `exit_date DATE` and optional `exit_reason` to the authoritative employee/employment profile, plus a tenant/date index. Do not rewrite employee statuses.

**Behavior/API:** payroll eligibility should use employment-date overlap with the period, not only current status Active. For the exit month, payable dates stop at the confirmed exit/last-working date; use the configured salary basis, attendance and leave policy. Prevent the same employee/period from being included twice. Employee create/update exposes `exitDate`; add Owner/Admin `GET /api/v1/payroll/settlement-preview?month=YYYY-MM&employeeId=...` after settlement policy is confirmed.

**Open decisions:** whether exit_date means last employed or last payable working day; leave encashment, gratuity, notice pay and other settlement terms. Do not invent legal/payroll rules.

## P3.4 Effective-dated salary and shift history (V10)

**Migration proposal:** add `employee_salary_history` and `employee_shift_assignments` tables with tenant_id, employee_id, valid_from, nullable valid_to, relevant salary fields or shift_id, change reason, actor and timestamps. Add date indexes. Backfill the current values only after overlap/duplicate validation. Enforce non-overlapping ranges in a transaction.

**Behavior/API:** salary or shift edits create new effective-dated rows rather than overwriting history. Split the month on a revision date. For historical days, prefer reliable `daily_attendance.expected_minutes`; otherwise resolve the shift effective on that date. Flag missing history. Historical changes must not mutate locked snapshots. Add `GET /employees/:id/salary-history` and `GET /employees/:id/shift-history`.

**Open decisions:** the exact proration rule for mid-month salary changes and approval requirements for backdated changes.

## P3.5 Optional late/early deductions

Extend the versioned company rules with a default-off mode: `none`, `per_minute`, or `N_lates_half_day`; include grace minutes and configurable rate/threshold. Define precedence so absence, half-day, late and early penalties cannot double-charge the same interval. Keep existing tenants off unless they opt in. Block retroactive effects on finalized months. Add boundary tests for exactly-at-grace, one minute over, incomplete punches, and mixed Late/Early Leave.

## P3.6 Record payment date and method (no money transfer)

**Migration proposal:** `payroll_employee_payments` tied to one finalized payroll_run_employees row, with tenant_id, paid amount, paid_at, method (bank/cash/UPI/cheque/other), reference, actor and timestamps. If partial payments are allowed, use multiple payment entries and reconciliation rather than overwriting the paid amount.

**API proposal:** Owner/Admin `POST /api/v1/payroll/run-employees/:id/mark-paid` and `GET /api/v1/payroll/payments?month=YYYY-MM`. Audited status recording is only the company's assertion; this does not transfer funds.

**Open decision:** whether partial payment and reversal records are required.

## P3.7 Configurable statutory module

Model jurisdiction-specific, effective-dated configuration with state/region, wage base definition, eligibility, ceilings, employee/employer rates, effective_from/to, source/reference and reviewer. Reuse existing rules where practical but retain an exact rule-version snapshot for finalized rows. Do not hardcode legal percentages or represent this as full compliance without qualified payroll-professional validation.

## P3.8 Half-day/fractional leave (V8)

Current submission rejects fractional days. Proposed request for initial scope: one date only with `daysCount: 0.5` and `halfDaySession: 'AM'|'PM'`. Use existing `leave_day_allocations.units NUMERIC` for 0.5, validate balance in half-day units, and propagate leave units by date into payroll. Paid half-day leave credits half a payable day; unpaid half-day leave deducts half a normal day unit. Reconcile with an attendance Half Day so there is no double deduction. Add UI/API and regression coverage before enabling.

## P3.9 Overtime approval defaults for new tenants (V12)

Leave all existing rule versions and tenants unchanged. In the tenant-provisioning path only, create an explicit initial overtime rule with `requiresApproval=true` and `autoApprove=false` for new tenants. Keep other multipliers/caps unchanged unless approved separately. Test existing tenants with no saved rule, with saved values, and newly provisioned tenants.

## Cross-cutting rollout and rollback

Keep Phase 3 in a separate PR after written confirmation. Each migration must be additive/idempotent, backfills reconciled, and new write paths tenant-scoped, authorized, transactional and audited. Roll back application code while leaving compatible additive schema in place; never delete data. Every correction after finalization must be represented by an adjustment/future run, never by editing historical summaries.
