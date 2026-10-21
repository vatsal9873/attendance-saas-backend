# Salary Sathi Payroll Engine — Source-of-Truth Guide

**Scope:** testing repository branch fix/payroll-engine-audit-2026-10. This document describes the code on this branch, not production. Read it with MIND_SMART.md before changing payroll. Code, schema, and test output override this documentation if they disagree.

## 1. Purpose and invariants

Payroll is an authenticated, tenant-scoped calculation and approval workflow. It computes a preview from employee salary profiles, shifts, daily attendance, approved leave, holidays, company rule versions, overtime approvals, and salary advances. Owner/Admin users review employee rows, mark rows Ready, then finalize a closed month into a saved snapshot.

Critical invariants:
- Never remove tenant_id filters from payroll, leave, attendance, holiday, approval, advance, or history queries.
- Browser authentication uses the existing HttpOnly session cookie. Do not add bearer-token persistence or change the shared API client.
- A preview is a calculation, not a payment. Finalization saves a payroll snapshot; the app does not transfer money.
- Finalized history must come from payroll_runs.summary, not recalculation from current employee or attendance rows.
- Ready means the computed pay values were explicitly approved. Any pay-relevant change after approval invalidates that approval.
- Company payroll rules are effective-dated. Payroll selects the rule version in force on the first day of the selected month.
- New schema changes must be additive and repeatable. Do not reset, drop, or rewrite tenant data to deploy payroll updates.

## 2. Source map

| Area | Source |
|---|---|
| Payroll screen, table, payslip, CSV, approval actions, advances | public/payroll.html |
| Calculation functions, API routes, validations, transactions, snapshots | server/routes/payroll_routes.js |
| Rules editor and setting defaults | public/rules.html |
| Rules API and policy validation | server/routes/rules_routes.js |
| Effective-dated rule selection | server/services/rules_service.js |
| Leave request/approval, balance and per-day paid status | server/routes/leave_routes.js |
| Attendance correction and overtime approval actions | server/routes/attendance_routes.js |
| Finalized-period edit check | server/services/payroll_lock_service.js |
| Main schema and additive payroll schema | server/db/schema.sql |
| Salary structure and applicability fields | server/db/employee_profile_schema.sql and employee routes |
| Formula regressions | tests/payroll_critical.test.js |
| HTTP and multi-tenant regressions | tests/test_saas_backend.js and test_integration.sh |
| API mount point | server/index.js, under /api/v1/payroll |

## 3. Browser flow

1. The page chooses the current month using Asia/Kolkata time. The month picker sends YYYY-MM.
2. load() calls GET /api/v1/payroll?month=YYYY-MM. The API response supplies rows, totals, approval status, flagged counts, lock state, and the rule snapshot for the preview.
3. The page separately calls GET /api/v1/payroll/runs for saved history and GET /api/v1/payroll/advances for the advance register. Failure to load these secondary sections does not discard the main payroll response.
4. Search matches employee name, employee code, department, or approval status. All, Pending, and Flagged filters change the visible list. Selection is used for bulk approval.
5. Summary cards show Ready-only net payroll, pending review count, flagged-row count, and period status. The table shows scheduled/present/half/absent/leave/incomplete counts, gross, deductions, overtime pay, net salary, status, and actions.
6. Payslip shows salary unit/basis, component structure, CTC, payable days/hours, attendance deductions, employee statutory items, advances, overtime, net salary, employer contributions/cost, and structure warning.
7. CSV export offers Ready rows only (default), all rows, or the current filter. The filename includes the selected scope.
8. Owner/Admin users can mark selected rows Ready or Pending, manage advances, and finalize payroll. UI hiding is for usability only; backend authorization is authoritative.
9. Before finalization the page calls GET /api/v1/payroll/checks?month=YYYY-MM. Hard blockers stop the action. If warnings remain, the user must acknowledge them. The page submits month plus acknowledgeWarnings to POST /api/v1/payroll/run.
10. If a Ready row changed after approval, the API returns 409 with employee names and approved/current net values. The page shows the response and refreshes; the row must be reviewed and marked Ready again.

Shared infrastructure: public/js/api.js sends same-origin requests with credentials and relies on the HttpOnly session. It redirects to login on 401. Do not add JWT storage in localStorage/sessionStorage as a payroll shortcut. public/js/ui.js, shell.js, and salary-sathi-modern.css provide shared layout and formatting.

## 4. API contract and authorization

All routes are mounted at /api/v1/payroll and use verifyToken plus tenantContext. SQL reads/writes must remain constrained to req.tenantId. Owner/Admin authorization belongs in the route, not just in the UI.

| Method + path | Permission | Behavior |
|---|---|---|
| GET /?month=YYYY-MM | Owner/Admin | Preview rows, or return the finalized stored snapshot |
| GET /checks?month=YYYY-MM | Owner/Admin | Return hard blockers and soft warnings |
| PUT /approve | Owner/Admin | Set active employee rows to Ready or Pending for a valid non-future month |
| POST /run | Owner/Admin | Finalize a closed month after checks, acknowledgement and freshness verification |
| GET /runs | Owner/Admin | Recent saved payroll runs (up to 24) and employee counts |
| GET /advances[?employeeId=UUID] | Owner/Admin | Salary advance register |
| POST /advances | Owner/Admin | Create advance for an active employee |
| PUT /advances/:id | Owner/Admin | Change monthly deduction/notes or close/reactivate under balance rules |
| DELETE /advances/:id | Owner/Admin | Close an advance without deleting history |

Important validations:
- Month input must be a real YYYY-MM with month 01–12. Finalization refuses a month whose exclusive end date has not arrived in IST.
- Approval requires a non-empty list of unique valid employee UUIDs and status Ready or Pending. Each employee must be Active and belong to the current tenant. Future-month approvals are rejected.
- A finalized month cannot be finalized again. A month with no Ready rows cannot be finalized.
- Hard preflight blockers return 409 and include hardBlocks plus warnings. Missing warning acknowledgement returns 409. Stale approvals return 409 with changedSinceApproval and do not finalize the period.
- Advance amounts/monthly deductions must be positive and have at most two decimals; monthly deduction cannot exceed original or remaining balance. New advances require Active employee status. Queries include tenant_id.
- Role middleware behavior for platform SuperAdmin is inherited from the shared auth middleware. Review that middleware if the platform-admin salary-visibility model changes.

## 5. Data model and calculation inputs

- employees: tenant, identity, base_salary, date_joined, status, branch_id and shift_id.
- shifts: current JSON schedule including working days, start/end times and off-week configuration. Shift history is not implemented.
- employee_profiles: monthly_ctc, basic_salary, hra, special_allowance, variable_pay, overtime_rate and PF/ESIC/PT/TDS applicability flags.
- daily_attendance: per-employee/work-date status, first_in, last_out, effective_minutes, overtime_minutes, weekly-off/holiday flags and correction fields.
- leave_requests: request dates, days_count, status, policy reference and legacy is_paid/balance fields.
- leave_policies: paid flag, balance-deduction behavior, annual allowance, applicability and effective dates.
- leave_day_allocations: new per-request/per-date units and is_paid classification. Schema permits units above zero up to one, but leave submission currently rejects fractional days.
- company_holidays: tenant/date/name, paid flag, overtime_enabled and optional branch.
- company_rules and company_rule_versions: tenant settings and effective dates. Payroll reads salary, overtime, attendance, break and compliance rules for the first day of the month.
- overtime_approvals: employee/date approval state and overtime.
- payroll_approvals: tenant/employee/month status plus approved_net and approved_hash.
- salary_advances: original_amount, remaining_balance, monthly_deduction, start_month and Active/Closed status.
- payroll_runs: unique tenant/period row with status, total_payout, finalized_at and JSON summary snapshot containing finalized rows, rule snapshot, pending employees, warning acknowledgement and stale-row details.
- audit_logs: payroll approval, finalization and advance operations must remain auditable.

Schema additions in this branch are guarded by IF NOT EXISTS: approved_net and approved_hash on payroll_approvals, plus leave_day_allocations and indexes. Do not roll back by dropping these objects; an application rollback can leave additive schema in place safely.

## 6. Month and schedule handling

monthRange validates YYYY-MM and produces inclusive start plus exclusive next-month end. Dates are normalized as ISO calendar dates. Business dates use Asia/Kolkata helpers.

For a live/current-month preview:
- evaluation dates stop at today's IST date; future dates are not treated as absences yet.
- denominator dates still cover the entire month. Early-month previews keep the monthly base stable and include only observable past absences/incomplete punches.
- finalized periods return stored snapshots, not a recalculation from today's data.

A day is scheduled when the shift marks its weekday working and offWeeks does not include the week number. Week-of-month is floor((day-1)/7)+1. Expected minutes are shift span minus configured break minutes; overnight shifts wrap past midnight. Holidays remove work expectations for the day. Branch-specific holidays apply only to employees of that branch; tenant-wide holidays apply to all tenant employees.

For salaryBasis=scheduled_days, the denominator counts dates the schedule treats as working, excluding off-weeks/weekly offs and unpaid holidays, while retaining paid holidays that fall on a working day. calendar_days uses actual dates in the month. fixed_days uses fixedDays (fallback 26). The denominator never falls below one.

## 7. Salary plan selection

salaryPlanFor chooses a plan per employee.

### Monthly unit
- Basic Salary, HRA and Special Allowance must all be present. Variable Pay is optional and defaults to zero.
- If the structure is complete: monthly regular rate = Basic + HRA + Special Allowance + Variable Pay. Do not add Base Salary or Monthly CTC again.
- If Monthly CTC exists but required components are missing, use the full Base Salary field temporarily and flag a structure warning.
- If some components are present but incomplete, also use full Base Salary and warn. Never add partial components to Base Salary.
- If no component structure exists, Base Salary is the full monthly amount.
- Monthly CTC is a reconciliation reference, not extra earnings. If it differs from components plus employer contributions by more than max(₹1, 1% of CTC), a structure review warning is produced.

### Day and hour unit
- Base Salary is treated as the selected per-day or per-hour rate.
- Monthly CTC and monthly components are not added to day/hour earnings. If monthly fields are also populated, a warning asks the operator to review wage configuration.

Invalid salary_unit is marked invalid while preview fallback behavior permits inspection. Preflight hard-blocks finalization for an invalid unit.

## 8. Attendance, leave, holidays and payable units

The engine walks evaluation dates after the employee joining date and looks up attendance and approved leave. Approved leave allocations are preferred where present. For legacy requests without day allocations, fallback is request-level is_paid, then the leave policy paid flag; leave-type labels are not used as the pay rule.

Payroll applies leave only to scheduled dates. Paid leave contributes a payable day (or expected minutes for hourly salary) and no absence deduction. Unpaid leave increments leave counts and, when unpaidLeaveDeduction is enabled, creates one monthly deduction unit. Current leave submission accepts whole days only; half-day leave is not supported end-to-end.

Attendance status behavior:
- Present, Late, Early Leave, and Late + Early Leave with last_out count as present. Late/early status alone does not create a direct monetary penalty; a late/early deduction policy is not implemented.
- Those statuses without last_out are incomplete. If missingPunchDeduction is true, monthly salary receives one deduction unit and day/hour employees do not receive incomplete-day/minute pay. New default is true; a tenant explicitly saving false retains false.
- Half Day with last_out creates the configured half-day deduction unit (default 0.5); payable day units are 1 minus that unit. Missing last_out follows incomplete-punch handling.
- Incomplete / Missing Punch is flagged. Hourly employees receive logged minutes only when the punch is complete or the configured rule allows it; default is unpaid until corrected.
- Absent increments absence count. If absenceDeduction is enabled, monthly pay receives one deduction unit; otherwise the day is treated as payable.
- On Leave receives paid/unpaid treatment only when approved leave covers the date. Status-only On Leave is treated as absence and flagged.
- Paid holidays do not reduce monthly base salary. For day/hour plans, paid holiday units/minutes are credited by the implemented holiday branch. Missing/unpaid holidays can produce deductions according to absence settings.
- Weekly offs are not ordinary absence dates. Attendance with valid last_out on a weekly off may receive separately categorized overtime.

Per-day allocations record each approved request's paid flag. For paid balance-consuming policies, approval re-evaluates approved leave requests for the employee, policy and leave year in date order, oldest day first, and reassigns paid/unpaid flags when an older request is approved later. Leave balances and request-level is_paid are synchronized in the same transaction. The chronology regression approves a later request first and an earlier request second. The current schema and submission API are whole-day centric.

## 9. Monthly day-rate denominator

Let R be regular monthly rate and D be the selected salary-basis denominator. Day rate is R / D.

- calendar_days: D = dates in the month.
- scheduled_days: D = eligible scheduled dates, including paid holidays on scheduled workdays and excluding weekly offs/off-weeks and unpaid holidays.
- fixed_days: D = company-configured fixedDays, normally 26.

Monthly absence, half-day, unpaid-leave, missing-punch deductions, pre-joining proration and derived hourly rate use the same denominator. Pre-join units use calendar dates for calendar_days, eligible scheduled dates before joining for scheduled_days, and pre-join date count for fixed_days. Attendance deductions are capped at monthly regular earnings.

    dayRate = regularMonthlyRate / D
    preJoinUnits = datesBeforeJoiningInChosenBasis
    totalDeductionUnits = absenceUnits + halfDayUnits + unpaidLeaveUnits + incompletePunchUnits + preJoinUnits
    attendanceDeduction = min(regularMonthlyRate, roundToPaise(totalDeductionUnits * dayRate))
    payableBaseEarnings = max(0, regularMonthlyRate - attendanceDeduction)

For monthly employees, derived overtime hourly rate is dayRate / hoursPerDay. hoursPerDay is the positive Salary & Payroll Policy setting; when zero, it is derived from schedule minutes after breaks. Employee overtime_rate overrides the derived rate. Day/hour employees use configured Base Salary and payable day/minute units.

## 10. Overtime algorithm

For each eligible attendance row:
1. Read non-negative overtime_minutes.
2. Return zero if overtime or its normal/weekly-off/holiday category is disabled.
3. For a holiday, also respect that holiday's overtime_enabled flag.
4. If requiresApproval=true and autoApprove=false, require overtime_approvals status Approved.
5. If raw minutes are below minimumMinutes, count zero.
6. Apply maximumMinutesPerDay when greater than zero.
7. Round down to a multiple of roundingMinutes.
8. Convert minutes to hours and apply hourly rate and the type-specific multiplier.

Default without a saved overtime rule: enabled; normal 1.5x, weekly-off 1.5x, holiday 2x; minimum 15 minutes; round-down step 15 minutes; max 240 minutes/day; all categories enabled; requiresApproval false; autoApprove true.

    overtimePay =
      normalHours * overtimeHourlyRate * normalMultiplier
      + weeklyOffHours * overtimeHourlyRate * weeklyOffMultiplier
      + holidayHours * overtimeHourlyRate * holidayMultiplier

Total overtime pay is rounded to paise. Pending approval minutes and more than ten overtime hours per row create review flags.

## 11. Statutory arithmetic

This is arithmetic using tenant-configured settings and employee applicability flags, not a complete statutory or income-tax engine.

- PF: when enabled and employee pf_applicable is true, compute the configured wage-base percentage, then employee and employer PF rates.
- ESI: same structure using esiEnabled, esic_applicable, esiBasePercent and employee/employer rates.
- Default statutory base is Basic Salary if present; otherwise Base Salary. Monthly statutory base is prorated by day-rate denominator and deduction units. Day/hour units use payable regular earnings.
- Professional tax uses configured fixed amount.
- TDS fixed mode uses configured fixed amount. Percentage mode uses payable base earnings plus overtime, not an unprorated monthly gross.
- Each statutory contribution currently uses JavaScript Math.round to round to whole rupees independently. PF, ESI, PT and TDS can round differently from a calculation retaining paise. This current rule is tested.
- Employer PF/ESI are reported separately and are not deducted from employee net.
- Wage ceilings, eligibility, state PT slabs, legal rates and statutory exceptions require validation by a qualified payroll professional. Do not hardcode legal rates or present these settings as legal advice.

## 12. Advances and net pay

An advance qualifies when Active and start_month is not after the payroll month. Each scheduled deduction is min(monthly_deduction, remaining_balance).

Order of deduction:
1. Attendance/unpaid-day deduction.
2. Employee statutory deductions.
3. Salary advance repayment, capped by net available after steps one and two.

    netBeforeAdvance = max(0, grossSalary - attendanceDeduction - employeeStatutoryTotal)
    actualAdvanceDeduction = min(sum(scheduledAdvanceDeductions), netBeforeAdvance)
    totalDeductions = attendanceDeduction + employeeStatutoryTotal + actualAdvanceDeduction
    finalNet = configuredRounding(max(0, grossSalary - totalDeductions))

If actual recovery is below scheduled recovery, advanceRecoveryReduced is true and the row is flagged. Preview never changes advance balances. On finalization, actual recovery is distributed across eligible advances in creation order and each balance drops only by the recovered amount. Fully repaid advances become Closed.

## 13. Paise precision and final rounding

Money line items use integer-paise helper conversions before sums/subtractions. Attendance deductions and overtime are rounded to paise; payroll totals are summed in paise; final net is rounded according to finalRounding.

Rules UI and engine fallback default is nearest rupee (1). Supported choices: nearest ₹1, ₹5, ₹10, or 0 to retain paise. Existing tenants' explicitly saved settings remain effective. Exception: each statutory line is independently rounded to whole rupees using Math.round before final net calculation.

Examples for a ₹26,000 monthly rate in a 30-calendar-day month with 26 eligible scheduled dates:
- Calendar denominator: one absence costs ₹866.67.
- Scheduled denominator: one absence costs ₹1,000.
- Fixed denominator 26: one absence costs ₹1,000; fixed denominator 30 costs ₹866.67.
- Half-day: ₹433.33 calendar basis or ₹500 scheduled basis.
- Joined on the 11th with calendar basis: ten pre-join units cost ₹8,666.67.
- Deduction units are capped at monthly regular rate; all-scheduled-day absence cannot deduct more than ₹26,000.
- 20 OT minutes with 15-minute down-rounding yields 15 minutes. At ₹125/hour and 1.5x, pay is ₹46.88; at ₹108.33/hour, pay is ₹40.63.

## 14. Approval freshness and preflight

Ready approval:
- PUT /approve calculates rows using the transaction client and stores finalSalary in approved_net plus SHA-256 of pay-relevant row data in approved_hash.
- The hash covers salary basis/rate, components and CTC, payable units, attendance counts/deduction units, attendance/statutory/advance deductions, overtime, gross, total deductions and final net.
- At finalization, rows are recalculated in a REPEATABLE READ transaction and compared with approved net/hash. If any Ready row differs, affected rows are returned to Pending and their fingerprints cleared. The full finalization attempt aborts with 409 and shows changedSinceApproval so the operator can review/reapprove and retry.

GET /checks returns:

Hard blockers:
- missing/zero computed regular salary;
- invalid salary unit.

Warnings:
- incomplete/missing punches;
- pending leave requests overlapping the month;
- pending attendance corrections;
- pending OT approvals when approval is required and auto-approval is off;
- salary structure/CTC warnings, status-only On Leave without an approved request, and other flagged payroll rows.

Finalization cannot proceed with hard blockers. Any warnings require acknowledgeWarnings=true. The warning list and acknowledgement are recorded in the finalized snapshot and audit event.

## 15. Transaction and finalization sequence

POST /run:
1. Validates month and ensures it has fully closed under IST.
2. Gets a PostgreSQL client and begins REPEATABLE READ.
3. Locks tenant and selected tenant/month run row.
4. Recomputes employees, attendance, leave, holidays, advances, approvals and effective-date rules using the same transaction client/executor.
5. Runs preflight checks; aborts on hard blockers or missing warning acknowledgement.
6. Compares Ready-row approval hashes/net. If any are stale, marks them Pending and aborts without finalizing the month.
7. Requires at least one fresh Ready row.
8. Saves Finalized payroll_runs with payout, employee-row snapshot, rules snapshot, pending employees and warning acknowledgement.
9. Decrements advances by actual recovered amounts only.
10. Commits, records the audit event, and returns included/pending employee counts.

A finalized GET /payroll returns the saved snapshot instead of recomputing. GET /runs reads saved summaries. No endpoint in this workflow transfers money or confirms payment.

## 16. Finalized-period locks

The lock helper checks payroll_runs for the tenant/date's month with status Finalized. This branch guards manual attendance corrections, correction requests/approvals, break corrections, overtime approvals, leave approval, and holiday create/date change/update/delete if affected dates fall in a locked month. Blocked edits return 409.

Rules are versioned and payroll snapshots remain immutable. Any rule change that would affect a finalized period should be treated as historical correction, not as a reason to silently recompute the saved snapshot. Recheck every new write path that can change attendance, approved leave allocation, overtime, holiday, salary profile, shift, or policy. Edits that race a finalization check are a remaining reason to consider stronger shared locks or database constraints.

## 17. Known gaps — do not claim implemented

- Supplementary payroll for employees left Pending is not implemented. After a run finalizes and locks the month, a pending employee cannot be added to the same period. Proposed schema/API shape is in PAYROLL_PHASE3_DESIGN.md; this remains design-only pending product-owner confirmation.
- Payroll adjustments for bonuses, deductions, arrears, fines and post-lock corrections are not implemented. Do not mutate finalized snapshots to simulate them.
- Employee exit/termination date and final settlement are not implemented. Payroll selects status Active employees only.
- Effective-dated salary profile and shift history are not implemented. Current employee salary/profile and current shift are used for selected month; expected_minutes is not a complete shift-history source.
- Leave submission is whole-day only. Allocation schema allows fractions, but UI/API approval/balance policy has not been verified end-to-end for half days.
- Chronological leave allocation is implemented across approved requests for an employee, policy and leave year; keep the later-approved/earlier-date regression and legacy balance synchronization covered. Fractional/half-day allocation remains unsupported end-to-end.
- A late/early monetary deduction policy (per minute or N lates to half day) is not implemented.
- Paid date/mode is not recorded; finalization is not payment execution.
- Compliance settings are configurable formulas, not a complete Indian statutory payroll engine.
- Do not hardcode legal rates. Qualified payroll-professional validation is required.
- Test scheduled_days with branch holidays and every schedule edge case before broad tenant rollout.

## 18. Tests and required verification

Primary calculation command: npm run test:payroll (tests/payroll_critical.test.js). Full repository verification is defined in .github/workflows/ci.yml and the Payroll Critical Verification workflow.

Regression coverage on this branch includes:
- complete/incomplete salary structure and no double-add of Base Salary/CTC;
- partial/current-month preview with full denominator;
- all salary bases, one absence, half day, pre-join proration, maximum deduction cap;
- normal, weekly-off, holiday and disabled-holiday overtime; minute threshold, cap and down-rounding;
- advance recovery capped by outstanding balance and available net; preview remains pure;
- missing-punch unpaid behavior across month/day/hour salary units;
- percentage TDS after absence and whole-rupee statutory rounding;
- unapproved On Leave treated as absence and flagged;
- leap/non-leap and 28/30/31-day denominator tests;
- route guards for transactions, stale approval fingerprints, privacy, preflight and additive schema;
- HTTP tests for roles, stale approval, saved snapshots, finalized-period edit guards and premature finalization.

Never report tests passing without inspecting actual workflow/job output. An artifact-storage quota warning is not a code test result. Distinguish passing tests from workflows stopped before the relevant test step.

## 19. Before editing payroll — AI checklist

1. Read MIND_SMART.md and this guide, then inspect current code/schema/tests; documentation is a map, not authority.
2. Check testing/production drift first. This task is testing-repo-only. Never deploy or promote automatically.
3. Add a regression that fails before a pay-affecting fix.
4. Show a pay-impact table with numerical before/after examples for every changed rule.
5. Preserve tenant-scoped parameterized SQL, Owner/Admin gates and audit events.
6. Use additive, idempotent schema. Never reset/drop data.
7. Run payroll-critical tests, the full suite and CI. Read logs for failed jobs and fix the underlying cause.
8. Keep Phase 3 feature gaps design-only until explicitly approved.
