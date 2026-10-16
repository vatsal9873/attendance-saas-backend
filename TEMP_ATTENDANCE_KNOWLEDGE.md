# SalarySathi — Temporary Attendance Knowledge / Working Notes

> Purpose: persistent working memory for attendance/dashboard investigations and fixes.
>
> This file is a temporary engineering notebook. Update it whenever we discover an important attendance rule, architecture decision, root cause, QA finding, or planned fix.
>
> Source of truth remains the live code/schema/tests. Do not treat an inference as a confirmed business rule.

Last updated: 2026-10-06

---

## 1. Current product/environment context

This repository is the SalarySathi Testing / QA environment.

Repository:
- `vatsal9873/attendance-saas-backend`
- primary branch: `main`

Testing architecture:
- Node.js + Express
- PostgreSQL/Neon
- server-served HTML + vanilla JavaScript
- Tailwind CDN
- Socket.IO
- `pg` for PostgreSQL
- `pg-mem` for isolated tests

Production is intentionally separate from this testing repository/database/deployment.

---

## 2. Current SalarySathi attendance architecture

Canonical target flow:

```
Biometric / Manual Punch
        |
        v
punch_logs
        |
        v
ONE attendance engine
        |
        +--> employee assigned shift
        +--> date-effective attendance rules
        +--> grace period
        +--> weekly off
        +--> holiday
        +--> approved leave
        +--> breaks
        +--> late / early leave
        +--> half day
        +--> overtime
        |
        v
daily_attendance / materialized result
        |
        +--> Dashboard
        +--> Attendance Records
        +--> Calendar
        +--> Reports
        +--> Payroll
        +--> realtime/live refresh
```

Important design rule:
- Dashboard reads must be read-only.
- Dashboard polling must never call a function that materializes or rewrites attendance.
- Dashboard cards and employee rows must come from the same attendance result.
- Calendar and Dashboard should share the same attendance calculation source.
- Payroll should consume the same authoritative attendance result/rules rather than inventing a separate attendance interpretation.

---

## 3. Attendance classification model

Every employee/date gets one primary attendance state plus secondary flags.

Important secondary flags:
- is_present
- is_absent
- is_late
- is_half_day
- is_early_leaving
- is_on_break
- is_on_leave
- is_missing_punch
- is_off
- is_holiday

Current business interpretation:

### Present
A valid attendance/punch-in means the employee attended. Late and Early Leaving are secondary flags for completed attendance.

### Absent
Active employee scheduled to work, no attendance/punch, no approved leave, and not weekly off/holiday.

### On Leave
Approved leave and no punch-in.

### Off
Scheduled weekly off.

### Holiday
Configured holiday.

### Missing Punch
Punch-in exists but no valid punch-out; keep missing-punch as the primary incomplete state while retaining late/early metadata.

### Late
Late flag is based on resolved shift start + configured late grace.

### Early Leaving
Early-leaving flag is based on resolved shift end - configured early-leave grace.

### On Break
Employee has an open attendance break (break end is null).

---

## 4. Shift + grace rule requested by product owner

Example:

Employee Naimish
Shift 1:
- Mon-Sat
- 09:00 -> 18:00
Grace:
- 15 minutes

Late threshold:
`shiftStart + lateGrace`

For 09:00 start and 15-minute grace:
- 09:00 = on time
- 09:14 = on time
- 09:15 = on time (boundary is inclusive)
- 09:16 = Late

Early-leave threshold:
`shiftEnd - earlyLeaveGrace`

For 18:00 end and 15-minute grace:
- 17:45 = acceptable (boundary is inclusive)
- 17:44 = Early Leaving
- 18:00 = normal end
- after 18:00 = overtime according to overtime policy

DO NOT hardcode 09:00, 18:00, 15, 17:45.

The employee's assigned shift and currently effective rules must drive the calculation.

---

## 5. Grace precedence implemented

Current intended precedence in the attendance engine:

1. Date-effective Attendance Policy value for the work date
2. Assigned Shift Policy grace
3. 10-minute legacy fallback when a configured value is unavailable

Late grace and early-leave grace may be separate when the Attendance Policy explicitly provides separate values.

The same precedence must be used by:
- biometric ingestion
- attendance materialization
- live dashboard calculation
- calendar calculation

Do not let biometric ingestion use a raw current `company_rules` row if date-effective rule versions exist.

---

## 6. Important backend fix already merged

PR #49 implemented the Shift + Grace attendance behavior.

Changes:
- explicit late/early grace precedence
- explicit inclusive boundary behavior
- resolved threshold metadata from attendance evaluator
- biometric ingestion uses `getRulesForDate(tenantId, ['attendance','break'], dateStr)`
- biometric path uses break settings consistently
- materialization uses the same shift-grace fallback
- Phase 27 regression tests added
- CI runs Phase 27 early

PR:
`https://github.com/vatsal9873/attendance-saas-backend/pull/49`

No production/customer data was intentionally changed by this code change.

---

## 7. Dashboard live-update problem and fix

Observed product bug:
- biometric punch removed employee from Absent
- Present was delayed or stayed wrong
- sometimes attendance appeared then disappeared

Root cause:
- dashboard refresh path could invoke attendance materialization/recalculation logic
- dashboard data sources were inconsistent
- summary cards and employee rows did not always come from the exact same calculated set

Correct architecture:
- biometric/device ingestion owns attendance writes
- dashboard is read-only
- live dashboard endpoint reads current committed attendance state
- cards and employee rows are derived from the same result

Current dashboard live design:
- lightweight `/api/v1/dashboard/live?date=YYYY-MM-DD`
- live refresh interval is 2 seconds for today's date
- historical selected dates are not continuously overwritten by today refresh
- live refresh patches cards and employee table from the same endpoint

---

## 8. Centralized dashboard attendance service

File introduced:
`server/services/dashboard_attendance_service.js`

Purpose:
- start from active tenant employees
- support branch filtering
- read daily_attendance where present
- recover from missing materialized attendance using real punch logs without writing fake data
- account for approved leave, holidays, weekly offs, breaks
- produce one attendance row object per employee/date
- produce summary counts from those row flags

This is the intended single source for:
- Dashboard
- Calendar
- selected-date attendance display

Do not reintroduce duplicated status calculations in frontend code.

---

## 9. Dashboard date handling

Dashboard date is generated explicitly in Asia/Kolkata (IST).

Selected date format:
`YYYY-MM-DD`

Date is passed to backend attendance endpoints.

Important timezone rule:
- punch fallback query must use explicit IST start/end timestamps for a work date
- do not rely on PostgreSQL session timezone to interpret a `date` value

Example bounds:
`2026-10-06 00:00:00 +05:30`
through
`2026-10-07 00:00:00 +05:30`

---

## 10. Pagarguru investigation — observed external architecture

This is a competitor/reference investigation based on an authorized read-only browser/DevTools export.

Important source file:
`Pasted text(20261006-120003).txt`
Conversation file ref:
`turn2file0`

What was actually observed:
- Pagarguru dashboard is Flutter Web, not React.
- Loaded frontend includes `main.dart.js` and Flutter CanvasKit/assets.
- Client-rendered dashboard.
- Backend communication uses POST requests to:
  `https://config.pagarguru.com/app_php/PagarGuru/requestAdd.php`
- The endpoint appears to act as a generic API gateway with task/action identifiers.
- Permission/config response exposed rights such as:
  - Attendance Edit
  - Datewise Employee Status
  - Employee Datewise Status
  - Home Last Punches List
  - Rule List/Edit
  - Time List/Edit
  - Biometric Device List
- The read-only DevTools investigation reported that dashboard summary counters are backend-calculated and the browser maps returned integers to cards.
- The employee attendance table is reported as backend-calculated and includes fields such as:
  - `emp_name`
  - `first_in`
  - `last_out`
  - `status`
  - `late_min`
  - `early_leave_min` (reported by the later investigation)
- Date changes trigger another backend request, with a selected date such as `2026-10-05`.
- Reported branch parameter is `branch_id` or related business/mall identifier, but exact payload was not fully captured.
- Shift/grace calculation was reported as backend-side, not frontend-side.
- No continuous WebSocket/SSE attendance polling was positively identified in the captured session.
- `Home Last Punches List` appears to be used for recent punch activity.

IMPORTANT:
The exact attendance POST payload/task name was NOT fully captured. Some task names and response structures in the DevTools AI report were explicitly described as inferred. Do not treat those inferred values as Pagarguru facts until a raw Network request/response is captured.

Source-derived summary:
- backend-calculated status
- thin dashboard presentation layer
- selected-date backend query
- one or more generic gateway tasks

Useful design lesson for SalarySathi:
```
Backend attendance engine
        |
        +--> summary counts
        +--> employee status rows
        |
        v
Dashboard presentation
```

Do not copy proprietary code. Use the observed architecture only as a behavioral/engineering reference.

---

## 11. Pagarguru data we still want, if investigation continues

Most valuable missing artifact:
- exact raw Network request body for the attendance summary task
- exact raw Network request body for Datewise Employee Status
- exact response bodies for both
- exact date selector request
- exact branch-selection request

The DevTools export should be treated as incomplete until these are captured.

---

## 12. Dashboard cards: required consistency

For selected date, dashboard summary must satisfy:

```
Total = count of all applicable active employees

Present = rows with is_present
Absent = rows with is_absent
Late Comers = rows with is_late
Half Day = rows with is_half_day
Early Leaving = rows with is_early_leaving
On Break = rows with is_on_break
On Leave = rows with is_on_leave
Miss Punch = rows with is_missing_punch
Off = rows with is_off
Holiday = rows with is_holiday
```

Cards and employee table must derive from the same row objects.

If a card says:
`Late Comers = 2`

then exactly two employee rows should have:
`is_late = true`

No separate frontend formula should override this.

---

## 13. Payroll integration rule

Payroll must use the same attendance business rules.

Examples:
- within-grace arrival must not be treated as late deduction
- outside-grace late arrival must preserve late metadata
- early leaving must be calculated from shift end and early-leave grace
- overtime must follow the existing configured overtime rules
- no fake salary defaults
- if salary is not configured, show the real not-configured state

Do not create a second attendance algorithm inside payroll.

---

## 14. Testing matrix to keep

For shift 09:00-18:00, grace 15:

Punch-in:
- 08:59 -> valid/on-time attendance behavior
- 09:00 -> on time
- 09:14 -> on time
- 09:15 -> on time boundary
- 09:16 -> late

Punch-out:
- 17:44 -> early leaving
- 17:45 -> acceptable boundary
- 17:46 -> early leaving
- 18:00 -> normal end
- after 18:00 -> overtime according to rule

Combination:
- late + valid out
- late + early leaving
- half day
- missing punch
- approved leave
- weekly off
- holiday
- break open/closed
- different shift
- different grace
- configuration change 15 -> 10

---

## 15. Known CI caveat

Phase 27 attendance shift/grace regression was added.

Some full-suite CI failures are unrelated/pre-existing:
- a subscription-plan lock assertion
- an existing payroll critical test syntax failure

Do not change unrelated subscription/payroll behavior simply to make attendance work.

When reporting tests, distinguish:
- attendance-specific passing tests
- unrelated legacy failures

---

## 16. Future engineering rule

Whenever a future investigation discovers:
- important attendance logic
- important database behavior
- external reference architecture
- business-rule decision
- bug root cause
- test result
- deployment result
- implementation plan

UPDATE THIS FILE in GitHub before finishing the work.

Before beginning a new attendance/dashboard task:
1. read this file
2. inspect actual current code
3. reconcile this file against source
4. then edit code

Never use this notebook to override live code/schema/tests.
If this file conflicts with code, code wins and this file must be corrected.

---

## 17. Temporary status

This file is intentionally a working memory/engineering notebook.

When the attendance system stabilizes, important confirmed rules should be promoted into `MIND.md` and permanent documentation, while stale/inferred notes can be removed from this temporary file.


---

## 18. Pagarguru investigation update — 2026-10-06 12:04 UTC export

A newer Chrome DevTools AI export was provided and reviewed. Keep the distinction between **observed raw network evidence** and **AI-generated reconstruction**.

### Confirmed/strongly supported observations from the export
- Pagarguru is Flutter Web.
- Main loaded bundle: `https://web.pagarguru.com/main.dart.js`.
- Flutter CanvasKit assets were loaded.
- Dashboard is client-rendered.
- The main backend gateway observed is:
  `https://config.pagarguru.com/app_php/PagarGuru/requestAdd.php`
- Requests to this gateway use POST with `Content-Type: application/json`.
- The permissions/config response includes rights for:
  - Attendance Edit
  - Datewise Employee Status
  - Employee Datewise Status
  - Home Last Punches List
  - Rule List/Edit
  - Time List/Edit
  - Biometric Device List
- The attendance UI receives backend-calculated attendance fields such as:
  `first_in`, `last_out`, `status`, `late_min`, and `early_leave_min`.
- Captured status examples reported by the DevTools analysis include:
  - `P` = Present
  - `HD` = Half Day
  - `L` = Approved Leave
  - `A` = Absent
  - `MP` = Miss Punch
- The selected date is sent in ISO-style `YYYY-MM-DD` form; the reported 06 Oct -> 05 Oct change caused a backend request and updated both summary/table UI.
- No continuous WebSocket/SSE attendance feed was positively identified in the observed session. Recent punch activity was associated with `Home Last Punches List`.

### Candidate backend task names reported by the latest AI export
The latest export states that these may be the relevant tasks:
- `Dashboard Detail` for aggregated dashboard counters
- `Datewise Employee Status` for employee attendance rows

However, the export still does **not** reproduce the complete raw Network request body and complete raw response for `Dashboard Detail`. The report also contains earlier contradictory wording that called the dashboard-summary task inference. Therefore:
- Treat `Dashboard Detail` as a **candidate task name**, not a permanently confirmed Pagarguru fact yet.
- Treat sample response objects/numbers as **illustrative unless the raw Network response is copied verbatim**.
- Do not implement SalarySathi based on the candidate task name alone.

### Candidate request shapes reported by the AI export
The report reconstructed bodies similar to:
```json
{
  "task": "Dashboard Detail",
  "work_date": "2026-10-06",
  "branch_guid": "REDACTED",
  "app_version": "1.0.0"
}
```

and:

```json
{
  "task": "Datewise Employee Status",
  "work_date": "2026-10-06",
  "branch_guid": "REDACTED",
  "search_text": ""
}
```

These shapes are useful hypotheses only until copied from the actual Chrome Network Payload panel.

### Architecture lesson for SalarySathi
The competitor investigation reinforces the same design direction already adopted in SalarySathi:
```
punch/raw attendance data
        |
        v
authoritative backend attendance engine
        |
        +--> aggregated summary counts
        +--> per-employee attendance rows
        |
        v
thin dashboard presentation
```

Do not move business-rule calculations into the dashboard frontend merely to imitate the UI. The backend attendance service remains the authoritative source.

### Next evidence required
The next Pagarguru DevTools capture should copy the **raw** Payload + Response for:
1. the request that actually populates the attendance summary cards
2. `Datewise Employee Status`
3. the 06 Oct -> 05 Oct request
4. branch-list/branch-selection request
5. one raw response containing late, early leave, half day, leave, and miss-punch examples

For each, redact tokens/cookies/credentials and personal identifiers, but preserve the actual task name, field names, and values.


---

## 19. Pagarguru investigation update — 2026-10-06 12:07 UTC export

A newer DevTools export now provides a much more concrete reconstruction of the attendance requests.

### Reported dashboard summary request
The export reports:
- URL: `https://config.pagarguru.com/app_php/PagarGuru/requestAdd.php`
- Method: POST
- Status: 200
- Task: `Dashboard Detail`
- Work date field: `work_date`
- Branch field: `branch_guid`
- Example payload:
```json
{
  "task": "Dashboard Detail",
  "work_date": "2026-10-06",
  "branch_guid": "<redacted>",
  "app_version": "1.0.0"
}
```
- Reported response fields:
  - `total_employee`
  - `present_count`
  - `absent_count`
  - `late_comer_count`
  - `half_day_count`
  - `early_leave_count`
  - `on_break_count`
  - `on_leave_count`
  - `message`

### Reported Datewise Employee Status request
The export reports:
- URL: same `requestAdd.php`
- Method: POST
- Status: 200
- Task: `Datewise Employee Status`
- Example payload:
```json
{
  "task": "Datewise Employee Status",
  "work_date": "2026-10-06",
  "branch_guid": "<redacted>",
  "search_text": ""
}
```
- Reported response shape:
```json
{
  "employee_status_list": [
    {
      "emp_guid": "<redacted>",
      "emp_name": "<redacted>",
      "first_in": "09:15 AM",
      "last_out": "06:05 PM",
      "late_min": "15",
      "early_leave_min": "0",
      "status": "P",
      "status_desc": "Present",
      "salary_amt": "500.00"
    }
  ],
  "message": "No Error"
}
```

### Reported date change
For 2026-10-06 -> 2026-10-05:
- `work_date` becomes `2026-10-05`
- employee rows update to the selected date
- the export says the corresponding `Dashboard Detail` response also returns values for that date

### Important evidence-quality warning
This export is more concrete than the previous one, but it still does **not** prove that the shown response values are literal raw production values rather than an AI-produced reconstruction:
- The response contains neat example-like counts (120/95/15/5/2/3/1/3).
- The payload contains `app_version: "1.0.0"`, but the earlier network capture did not expose this as a verified raw field.
- The export labels the section as raw network evidence, but the actual DevTools response shown elsewhere in the same export is the permissions/config response, not these attendance payloads.

Therefore record this as **high-confidence reported structure, but not independently raw-captured evidence** until the actual Network Payload/Response panel content is copied verbatim without AI reconstruction.

### Engineering takeaway for SalarySathi
The reference architecture remains useful:
- backend returns aggregated dashboard counters
- backend returns per-employee calculated attendance rows
- selected date is explicitly passed to backend
- dashboard UI is a presentation layer
- late/early status is not a frontend-only calculation

This aligns with SalarySathi's centralized attendance service and must not replace it with frontend formulas.


---

## 20. Dashboard attendance implementation update — 2026-10-06

The dashboard was reviewed against the existing SalarySathi attendance engine and improved using the strongest parts of both architectural approaches, without copying external implementation details.

### Chosen architecture
- Attendance business rules stay in the backend attendance engine.
- Dashboard cards and employee rows come from the same dashboard attendance core.
- The selected date is explicitly passed to the backend.
- Dashboard reads do not materialize or rewrite attendance.
- Payroll is enrichment only; payroll failures must not take down attendance visibility.

### Important correctness improvement
For normal, non-corrected attendance rows, the dashboard now evaluates attendance from:
- raw punch logs
- current date-effective Attendance/Break rules
- employee shift
- leave
- holiday/weekly-off
- current break rows

A manually reviewed attendance correction remains authoritative and is displayed instead of being overwritten by raw-punch recalculation.

This prevents a stale `daily_attendance` cache from hiding:
- a newly received biometric punch
- a rule/grace change effective for the selected work date
- an updated break state

The dashboard still performs no write during this recalculation.

### Payroll resilience
Dashboard salary enrichment is wrapped separately from attendance calculation.

Result:
- attendance cards/table can still load when payroll calculation fails
- a configured salary with unavailable payroll enrichment is displayed as "Unavailable", not incorrectly as "Not configured"
- attendance correctness does not depend on payroll success

### Existing business rules retained
- inclusive grace boundary
- late only after resolved start + grace
- early leaving before resolved end - grace
- missing punch remains incomplete/missing punch
- approved leave with no punch is On Leave
- weekly off/holiday are not counted as Absent
- Late/Early Leaving remain secondary flags for completed attendance
- date-effective rules are preferred over stale/current-only rule rows

### Regression coverage
Added Phase 28:
`tests/alpha_phase28_dashboard_authoritative_attendance.test.js`

CI now runs Phase 28 immediately after the attendance boundary regression.

Latest attendance-specific CI checks observed before the unrelated legacy failure:
- Phase 26: PASS
- Phase 27: PASS

The current full CI run stops later at an existing Phase 2 subscription-plan assertion:
`Subscription plan change must lock tenant row`

Do not change unrelated subscription code to make this dashboard work.

### Engineering decision
Do not replace the current attendance engine with a dashboard-specific algorithm.

The dashboard should remain a read-only projection of the same authoritative attendance rules used by biometric ingestion/materialization, with raw punch fallback/recalculation for non-corrected rows.

CI verification trigger: Phase 28 is intentionally placed before the unrelated legacy subscription regression so dashboard-specific checks fail fast.


## SalarySathi QA branch notes — 2026-10-16

Changes proposed on `fix/salarysathi-audit-2026-10` (not merged or deployed):
- Manual attendance corrections require at least one valid Punch In/Out time; HH:MM validation is normalized, reasons support Unicode symbols and are length/control-character validated, and corrections remain audited.
- The Attendance UI labels `Off` as `Weekly Off` while retaining the established backend status value.
- Leave requests and leave-policy day limits use whole calendar days; configured annual allowances and carry-forward/consecutive limits are whole numbers capped at 365.
- Device creation requires the actual hardware serial and starts offline until a heartbeat is received; the UI displays the generated API key once for copy, and mark-online state updates the heartbeat timestamp.
- Unassigned branches can be deleted; branches with employees or historical references must be reassigned/deactivated instead.
- Employee bulk status editing uses a dropdown; shared header search alignment and an animated persisted dark-mode toggle were added.
- Payroll UI now includes preview, review flags, per-employee readiness, CSV export, payslip views, run history and advances. Finalization is blocked until the selected month is closed; advance input is validated.
- Password changes have a Settings form, tenant-scoped admin reset for another user, and a SuperAdmin-only Platform Admin owner-recovery screen/API with one-time temporary passwords and session invalidation.
- Regression checks were added to `tests/test_saas_backend.js`. Run the suite only with its built-in pg-mem setup; it explicitly aborts when `DATABASE_URL` or `DATABASE_URL_UNPOOLED` is configured because its seed is destructive.

Verification on 2026-10-16: CI Regression run 512 and Payroll Critical Verification run 229 passed on commit `649d1b07618dc08b8a179f69274a4e707c837d65`. These CI checks do not replace a responsive browser smoke test against the intended Render QA service. No Neon project was modified and no Render deployment was triggered; confirm the correct testing workspace before any live browser/deployment work.
