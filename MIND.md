# Salary Sathi — MIND

> **Purpose:** This file is the deep system context for humans and AI coding agents working on the Salary Sathi attendance SaaS.
>
> **Important:** `MIND.md` is not a substitute for the source code. Code, database schema, tests, and deployed configuration are the final source of truth. When this document and the implementation disagree, inspect the implementation and update this file.

**Document role:** AI/developer system memory  
**Project:** Salary Sathi — Attendance SaaS  
**Repository:** `vatsal9873/attendance-saas-backend`  
**Primary branch:** `main`  
**Architecture:** Node.js + Express + PostgreSQL/Neon + server-served HTML/JavaScript + Socket.IO

---

## 1. What this product is

Salary Sathi is a multi-tenant SaaS platform for businesses that need to manage:

- Employees
- Attendance
- Shifts
- Biometric devices
- Leave
- Payroll based on attendance
- Branches
- Reports
- Company settings
- Team access and roles
- Subscription plans and tenant quotas
- SaaS-level administration

The intended commercial model is:

```text
Salary Sathi SaaS Platform
            |
            +--------------------+
            |                    |
      Customer Company      SaaS SuperAdmin
            |
      +-----+-----+-------------------+
      |           |                   |
  Employees   Attendance         Payroll/Leave
      |
  +---+--------------------+
  |                        |
Biometric Device      Employee Self-Service
                       (future/expanding)
```

A customer is a **tenant organization**. Tenant data must remain isolated from every other tenant.

The application is intentionally a relatively simple server-served web application instead of a large SPA:

```text
Browser
  |
  | HTML + JavaScript
  v
public/*.html
public/js/*
  |
  | REST /api/v1/*
  v
Express server
  |
  +--> authentication/authorization
  +--> tenant context
  +--> business routes
  +--> business services
  +--> Socket.IO
  |
  v
PostgreSQL
  |
  v
Neon in production
```

The backend is designed to work with real PostgreSQL/Neon and with an isolated `pg-mem` database for regression testing.

---

## 2. The most important mental model

The system is not "just an attendance app."

It is a chain of related business systems:

```text
Tenant
  |
  +--> Users / Roles
  |
  +--> Employees
  |      |
  |      +--> Employee Profile
  |      +--> Sensitive Private Data
  |      +--> Branch
  |      +--> Shift
  |      +--> Biometric identity
  |
  +--> Devices
  |      |
  |      +--> Punches
  |              |
  |              v
  |        Attendance Engine
  |              |
  |              +--> Daily Attendance
  |              +--> Late / Half-day / Overtime
  |              +--> Corrections
  |
  +--> Leave Policies
  |      |
  |      +--> Assignments
  |      +--> Balances
  |      +--> Leave Requests
  |              |
  |              v
  |        On Leave Attendance
  |
  +--> Payroll
  |      |
  |      +--> Attendance
  |      +--> Approved Leave
  |      +--> Salary
  |      +--> Overtime
  |      +--> Approval
  |      +--> Finalization
  |
  +--> Subscription / Plan
  |
  +--> Audit Log
```

When changing one area, always consider the systems downstream from it.

Examples:

- Changing an employee's shift can change attendance calculations and payroll.
- Changing a leave policy can change balances and payroll.
- Changing a biometric PIN can break future device punches.
- Changing tenant subscription limits can affect employee/device creation.
- Changing employee identity fields can affect reports and integrations.
- Changing authentication can affect every protected page and API.

---

## 3. Source-of-truth hierarchy

When documentation, assumptions, and implementation disagree, use this order:

1. Database schema and constraints
2. Backend route/service implementation
3. Automated regression tests
4. Frontend implementation
5. README and other documentation
6. This `MIND.md`

`MIND.md` is intentionally descriptive. It should help an AI understand the system before editing code, but it must not become a fictional specification.

If a feature changes, update code/tests first, then update `MIND.md`.

---

## Attendance working-memory file

For all future attendance, dashboard, shift, grace, biometric, and payroll-attendance investigations, also read:

`TEMP_ATTENDANCE_KNOWLEDGE.md`

This is the current temporary engineering notebook containing discovered attendance rules, root causes, external reference findings, test matrices, and unresolved investigation items. Update it whenever an important attendance finding or plan is discovered. Source code, database schema, and tests remain authoritative if this file ever conflicts with implementation.

---

## 4. AI operating instructions

This section is intended to be read before making code changes.

### 4.1 Understand before editing

Before modifying a feature:

1. Find the frontend page involved.
2. Find the API route involved.
3. Find the service/business logic involved.
4. Inspect the related database tables.
5. Inspect role checks and tenant scoping.
6. Inspect relevant tests.
7. Check whether another module consumes the output.

Do not modify a single file in isolation when the feature crosses database, API, and frontend boundaries.

### 4.2 Never casually rewrite working architecture

Do not replace the current architecture simply because another stack is more fashionable.

The project currently uses:

- Express
- PostgreSQL
- plain server-served HTML
- vanilla browser JavaScript
- Tailwind via CDN
- Socket.IO
- direct PostgreSQL queries through `pg`
- small focused backend services

A refactor to React, Next.js, ORM, Prisma, microservices, or another stack is a separate architectural project. Do not silently introduce one while fixing a normal feature.

### 4.3 Preserve tenant isolation

Every tenant-facing database query must have a tenant boundary.

Typical pattern:

```sql
WHERE tenant_id = $1
```

or an equivalent join/relationship that cannot cross tenants.

Never trust a tenant ID supplied by a normal customer browser. For ordinary users, `req.tenantId` comes from the authenticated user context.

SuperAdmin is the special case: SuperAdmin tenant-scoped operations intentionally require a target tenant ID.

### 4.4 Preserve authorization

Do not remove `verifyToken`, `tenantContext`, or `requireRoles` from protected routes simply to make development easier.

A feature that "works" for the wrong role is a security bug.

### 4.5 Protect sensitive employee data

Sensitive fields include:

- Aadhaar
- PAN
- UAN
- ESIC/IP number
- Bank account number
- IFSC
- Banking identity fields

Sensitive private employee data is stored separately from normal employee profile fields and is encrypted before storage.

Do not:

- put raw Aadhaar/PAN/bank numbers into normal employee list responses
- log sensitive values
- expose sensitive fields to Manager/Viewer by default
- place sensitive data in browser localStorage/sessionStorage
- add sensitive data to analytics or debug logs

Raw fingerprint/face biometric templates are also not meant to be stored in the normal employee table.

### 4.6 Preserve auditability

Security-sensitive or high-impact changes should remain auditable.

Examples:

- Employee creation/archive
- Leave policy changes
- Leave balance adjustments
- Device key rotation
- Payroll approval/finalization
- Attendance correction approval
- Subscription plan changes

### 4.7 Update tests with behavior changes

A backend change without a regression test is incomplete when the behavior is important enough to break production.

At minimum, check the relevant phase test and the SaaS regression suite.

### 4.8 Prefer backward-compatible migrations

Existing production databases matter.

Use additive migrations such as:

```sql
ALTER TABLE ... ADD COLUMN IF NOT EXISTS ...
CREATE TABLE IF NOT EXISTS ...
CREATE INDEX IF NOT EXISTS ...
```

Do not destroy existing attendance, payroll, leave, or employee history merely because a new data model is cleaner.

### 4.9 Do not use production data for destructive testing

The destructive SaaS seed is intentionally guarded.

Never run destructive seed logic against a configured Neon/PostgreSQL database.

### 4.10 Finish the change, do not leave half-connected UI

A feature is not finished if:

- the database exists but the UI cannot use it
- the UI has fields but the API ignores them
- the API works but permissions are wrong
- a field saves but cannot be read back
- a migration works only in pg-mem and fails in PostgreSQL
- tests are updated but production code is not
- a route is added but not registered in `server/index.js`

---

## 5. Repository structure

Current high-level structure:

```text
/
├── .agents/
├── .github/
│   └── workflows/
│       └── ci.yml
│
├── docs/
├── public/
│   ├── *.html
│   └── js/
│
├── server/
│   ├── agent/
│   ├── config/
│   │   └── database.js
│   ├── db/
│   │   ├── schema.sql
│   │   ├── employee_profile_schema.sql
│   │   ├── migrate.js
│   │   └── seed_saas.js
│   ├── middleware/
│   │   ├── auth.js
│   │   ├── device_auth.js
│   │   ├── quota_guard.js
│   │   ├── security.js
│   │   └── tenant_context.js
│   ├── routes/
│   │   ├── attendance_routes.js
│   │   ├── auth_routes.js
│   │   ├── branch_routes.js
│   │   ├── company_routes.js
│   │   ├── dashboard_routes.js
│   │   ├── device_routes.js
│   │   ├── employee_routes.js
│   │   ├── leave_routes.js
│   │   ├── payroll_routes.js
│   │   ├── reports_routes.js
│   │   ├── saas_routes.js
│   │   ├── shift_routes.js
│   │   ├── subscription_routes.js
│   │   └── users_routes.js
│   ├── services/
│   │   ├── attendance_service.js
│   │   ├── audit_service.js
│   │   ├── device_service.js
│   │   ├── employee_privacy_service.js
│   │   ├── leave_policy_service.js
│   │   ├── plan_service.js
│   │   └── realtime_service.js
│   ├── utils/
│   └── index.js
│
├── tests/
│   ├── alpha_phase1.test.js
│   ├── alpha_phase2.test.js
│   ├── alpha_phase3.test.js
│   ├── alpha_phase4.test.js
│   ├── alpha_phase5.test.js
│   ├── alpha_phase6.test.js
│   ├── alpha_phase7.test.js
│   ├── alpha_phase8_employee_profile.test.js
│   └── test_saas_backend.js
│
├── BIOMETRIC_INTEGRATION.md
├── MIND.md
├── README.md
├── .env.example
├── render.yaml
├── package.json
├── package-lock.json
├── neon.ts
└── test_integration.sh
```

Some repository directories contain additional files not exhaustively listed above. When editing, inspect the live directory rather than assuming this list is complete.

---

## 6. Backend startup and request pipeline

`server/index.js` is the application entry point.

Startup roughly follows:

```text
Load environment
      |
Initialize Socket.IO
      |
Security headers
      |
JSON parser
      |
API rate limiter
      |
Static public files
      |
Response camelization
      |
Register API routes
      |
Run database migration
      |
(Optional guarded seed when using pg-mem)
      |
Listen on PORT
```

API routes live under:

```text
/api/v1/*
```

The response layer camelizes database-style snake_case fields before returning JSON.

Example:

```text
employee_id
    ->
employeeId
```

Do not assume all internal code uses camelCase. Database columns intentionally use snake_case while JavaScript models/responses often use camelCase.

---

## 7. Database architecture

The database is PostgreSQL-compatible. Production is designed for Neon.

For local/test operation without a configured database URL, `server/config/database.js` creates a `pg-mem` PostgreSQL emulator.

### Core tables

```text
tenants
subscriptions
users
devices
shifts
employees
punch_logs
daily_attendance
leave_requests
payroll_runs
payroll_approvals
audit_logs
branches
leave_policies
leave_policy_assignments
leave_balances
employee_profiles
employee_private_data
```

### High-value relationships

```text
tenants
  |
  +-- users
  +-- subscriptions
  +-- employees
  +-- devices
  +-- shifts
  +-- branches
  +-- punch_logs
  +-- daily_attendance
  +-- leave_requests
  +-- payroll_runs
  +-- payroll_approvals
  +-- audit_logs
  +-- leave_policies
       |
       +-- leave_policy_assignments
       +-- leave_balances
```

An employee also connects to:

```text
employees
  |
  +-- shift_id -> shifts
  +-- assigned_device_id -> devices
  +-- branch_id -> branches
  +-- reporting_manager_id -> employees
  +-- employee_profiles -> detailed non-secret profile
  +-- employee_private_data -> encrypted sensitive data
```

### Important uniqueness/integrity rules

- Tenant employee code is unique.
- Tenant biometric PIN is unique when present.
- Daily attendance has one row per tenant + employee + work date.
- Device serial is unique per tenant.
- Device external event IDs provide idempotency for punch ingestion.
- Leave policy name is unique per tenant.
- Leave balances are unique per tenant + employee + policy + leave year.
- Payroll run is unique per tenant + payroll period.
- Payroll approval is unique per tenant + employee + payroll period.

Do not weaken these constraints without understanding the business impact.

---

## 8. Tenant and subscription model

A tenant is the customer's organization.

The `tenants` table owns:

- organization name
- slug
- plan tier
- tenant status
- employee quota
- device quota
- billing email

A tenant also has a `subscriptions` record containing:

- plan tier
- subscription status
- billing cycle
- amount
- currency
- current period start/end
- provider information

`tenant_context.js` checks:

1. authenticated user
2. valid tenant assignment
3. tenant exists
4. tenant is not suspended/canceled
5. latest subscription is active
6. subscription period has not expired

Subscription states such as:

```text
canceled
cancelled
unpaid
past_due
expired
```

block tenant access.

### Current billing limitation

The application contains subscription state and plan management, but it does not yet contain a complete production payment provider/webhook system.

Do not claim real payment collection is complete.

---

## 9. Plans and quotas

Current plan catalog is defined in `server/services/plan_service.js`.

Current catalog:

| Plan | Monthly Price (INR) | Employees | Devices |
|---|---:|---:|---:|
| Free | 0 | 25 | 2 |
| Starter | 1499 | 50 | 3 |
| Pro | 4999 | 100 | 5 |
| Enterprise | 9999 | 500 | 25 |

Feature catalogs are also defined there.

Plan changes are owner-controlled and transaction-protected. The system checks current employee/device usage before allowing a downgrade that would violate the target plan's limits.

Important rule:

> A plan change must not leave the tenant with more active employees/devices than the new plan permits.

Creation paths use quota guards where applicable.

---

## 10. Authentication and authorization

### Browser authentication

The browser uses:

```text
wc_session
```

as an HttpOnly, SameSite=Strict cookie.

Browser JavaScript must not store the JWT in localStorage/sessionStorage.

SessionStorage contains only non-sensitive user display data.

### Backend authentication

`server/middleware/auth.js`:

- reads Bearer JWT or browser cookie
- verifies JWT signature
- loads current user from database
- checks `is_active`
- checks `auth_version`
- checks current role
- checks current tenant assignment

This means changing a user's role, tenant assignment, activation state, or authentication version can invalidate an existing token.

### Roles

Customer-facing roles:

```text
owner
admin
manager
viewer
```

Platform role:

```text
superadmin
```

SuperAdmin bypasses normal role checks only where the route explicitly permits the SuperAdmin behavior.

### Role intent

- **Owner**: highest customer organization authority; billing/plan and owner-only settings are appropriate here.
- **Admin**: operational administration.
- **Manager**: operational attendance/employee management where granted.
- **Viewer**: read-only access where routes permit it.
- **SuperAdmin**: platform-wide SaaS operations, not ordinary tenant user management.

Do not infer permissions from UI visibility alone. Backend role checks are authoritative.

---

## 11. Login page and frontend auth behavior

`public/login.html` is the unauthenticated entry page.

Important behavior:

```text
login page
   |
   +--> GET /api/v1/auth/me
   |       |
   |       +--> 401 = remain on login page
   |       +--> authenticated = dashboard
   |
   +--> POST /api/v1/auth/login
           |
           +--> set cookie
           +--> save non-sensitive display user state
           +--> redirect dashboard
```

`public/js/api.js` intentionally has two different behaviors:

- `req()` is for protected APIs and redirects to login on 401.
- `loadCurrentUser()` is a session probe and must **not** redirect on a normal 401.

This distinction exists to prevent the historical login-page redirect loop.

Do not merge these behaviors casually.

---

## 12. Frontend architecture

The frontend is server-served static HTML.

Each page normally loads:

```html
<script src="js/api.js"></script>
<script src="js/ui.js"></script>
<script src="js/shell.js"></script>
```

### Shared browser modules

#### `public/js/api.js`

Responsibilities:

- HTTP helper
- same-origin credentials
- 401 handling
- current user state
- login session probing
- logout
- file downloads

Authentication cookies are intentionally browser-inaccessible.

#### `public/js/ui.js`

Responsibilities:

- HTML escaping
- loading/error states
- action wrapper
- toast notifications
- busy buttons
- unhandled rejection display

#### `public/js/shell.js`

Responsibilities:

- sidebar
- top header
- navigation
- active page
- user display
- logout button
- mobile navigation

### Important frontend security rule

User-controlled values must be HTML escaped before interpolation.

Use the existing UI escaping helper instead of writing unsafe string interpolation.

---

## 13. Frontend pages and purpose

Current primary navigation:

```text
Dashboard
Employees
Attendance Records
Shifts
Devices
Branches
Leave Management
Leave Settings
Reports
Payroll
Settings
```

### Dashboard

Purpose:

- workforce overview
- attendance summary
- operational state

### Employees

Purpose:

- employee directory
- onboarding
- employee profile
- attendance setup
- payroll/compliance profile
- sensitive employee information
- device/shift/branch assignment

This is currently one of the largest pages and should be treated as a central business object.

### Attendance

Purpose:

- daily attendance records
- statistics
- punch history
- attendance corrections
- manual punches
- operational issues

### Shifts

Purpose:

- define working schedules
- grace periods
- working/off days
- half-day schedule rules
- overnight schedules

### Devices

Purpose:

- register biometric terminals
- view online/offline state
- rotate device keys
- simulate/manual device punches
- monitor heartbeat/check-in data

### Branches

Purpose:

- create/manage company branches
- associate employees/devices with branches

### Leave

Purpose:

- submit and review leave
- approval workflow
- leave balance state
- leave calendar/list

### Leave Settings

Owner-focused policy configuration:

- create policy
- edit policy
- disable policy
- annual allowance
- paid/unpaid
- approval requirement
- balance deduction
- carry-forward
- applicability
- employee selection
- effective dates
- balance adjustments
- annual reset/initialization

### Reports

Operational reporting.

### Payroll

Attendance-based salary calculation and approval/finalization workflow.

### Settings

Company and team/access settings.

---

## 14. Employee system — current design

Employee onboarding is a multi-step profile rather than one overloaded small popup.

### Step 1 — Basic information

Includes concepts such as:

- full name
- employee ID/code
- work email
- personal email
- phone
- department
- designation/role
- date of birth
- gender
- employment type
- joining date
- branch
- reporting manager
- status
- profile photo URL

### Step 2 — Attendance and biometric setup

Includes:

- biometric PIN / machine ID
- RFID/card
- device assignment
- shift
- weekly off
- fingerprint enrollment state
- face enrollment state
- attendance policy
- late/early policy

### Step 3 — Government, payroll, and bank

Sensitive fields include:

- Aadhaar
- PAN
- UAN
- ESIC/IP
- bank name
- bank account holder
- account number
- IFSC
- bank branch
- payment mode

Payroll-related fields include:

- monthly CTC
- basic
- HRA
- special allowance
- variable pay
- overtime rate
- PF applicability
- ESIC applicability
- professional tax applicability
- TDS applicability

### Additional profile areas

- current address
- permanent address
- city/state/pincode/country
- emergency contact
- nominee
- document checklist

### Employee private-data architecture

Normal employee data lives in `employees` and `employee_profiles`.

Highly sensitive values live in:

```text
employee_private_data
```

and are encrypted using AES-256-GCM in `employee_privacy_service.js`.

The API can return:

- full private data only to explicitly authorized owner/admin flows
- masked data to less privileged readers

Examples of masking:

```text
Aadhaar  -> XXXX-XXXX-1234
PAN      -> XXXXX1234F
Bank     -> ••••7890
```

Never expose raw sensitive data in employee list endpoints.

---

## 15. Biometric philosophy

The application is vendor-neutral.

The normal application stores:

- biometric PIN / employee identifier
- device assignment
- RFID/card identifier
- fingerprint enrollment status
- face enrollment status

It should not be treated as a biometric-template database.

Actual biometric templates should remain within the supported terminal/vendor workflow unless a future architecture explicitly establishes a secure biometric service with appropriate controls.

See:

```text
BIOMETRIC_INTEGRATION.md
```

for the device protocol.

---

## 16. Device integration

Device authentication uses:

```text
X-Device-Serial
X-Device-Key
```

The raw device API key is not stored in plaintext in the database. The stored value is a hash.

### Single punch

```http
POST /api/v1/devices/punch
```

Typical event:

```json
{
  "biometricPin": "1001",
  "punchTime": "2026-09-16T09:12:00+05:30",
  "punchType": "auto",
  "verifyMode": "fingerprint",
  "externalEventId": "DEVICE123-00004567"
}
```

### Batch punch

The device API accepts up to 500 punches per request for offline synchronization.

### Heartbeat

```http
POST /api/v1/devices/heartbeat
```

The server records the latest heartbeat.

The device list considers a device without a heartbeat for more than five minutes offline.

### Device key rotation

Owner/Admin can rotate a device key.

When rotated:

- new key is returned once
- old key becomes invalid
- action is audited

### Hardware compatibility

Do not claim ZKTeco/eSSL/Hikvision/Suprema/etc. compatibility simply because the generic protocol exists.

A hardware model needs a vendor-specific adapter/agent/protocol bridge.

---

## 17. Attendance engine

The attendance engine is split between:

```text
server/services/attendance_service.js
server/services/device_service.js
server/routes/attendance_routes.js
```

### Basic flow

```text
Punch arrives
   |
Resolve employee by tenant + biometric PIN/employee code
   |
Validate timestamp
   |
Handle overnight-day assignment
   |
Deduplicate punch
   |
Insert punch_logs
   |
Load day's punches
   |
Evaluate shift
   |
Upsert daily_attendance
   |
Emit realtime events
```

### Timestamp behavior

- Past timestamps are accepted for offline sync.
- Timestamps more than five minutes in the future are rejected.
- Attendance day is determined in IST rather than blindly using UTC date.

### Day evaluation

The engine can determine:

```text
Off
Present
Late
Half Day
Absent
```

It calculates:

- first-in
- last-out
- effective minutes
- expected minutes
- overtime minutes
- late minutes
- half-day state

### Shift behavior

Shift schedules are stored as JSON in `shifts.schedule`.

A schedule can describe each day:

```json
{
  "mon": {"working": true, "start": "09:00", "end": "18:00"},
  "sun": {"working": false}
}
```

### Grace period

Late detection uses the configured shift grace period.

### Overnight shifts

The engine has explicit logic for assigning after-midnight punches to the preceding work date when an overnight shift is configured.

Do not rewrite the date logic without testing overnight scenarios.

### Duplicate punches

Preferred device behavior:

```text
stable externalEventId
```

This gives idempotency across device retries.

Safety fallback:

- same tenant
- same device
- same employee
- same punch type
- same verification mode
- within five seconds

can be recognized as a duplicate when no external event ID exists.

---

## 18. Attendance corrections

Correction flow:

```text
Existing attendance
   |
Employee/manager/admin requests proposed checkout
   |
correction_requested = TRUE
   |
Reviewer approves
   |
last_out updated
   |
effective/overtime recomputed
   |
correction_request cleared
```

Important separation-of-duties rule:

> The person who requested an attendance correction cannot approve the same correction.

Requester and reviewer are stored.

Do not remove this rule.

---

## 19. Leave management

Leave is policy-driven.

Current default policies:

| Policy | Paid | Annual allowance | Deduct balance |
|---|---|---:|---|
| Sick Leave | Yes | 12 | Yes |
| Casual Leave | Yes | 10 | Yes |
| Paid Leave | Yes | 15 | Yes |
| Unpaid Leave | No | 0 | No |

These are code defaults, not a statement of statutory employment law.

### Leave policy configuration

Policies support:

- name
- paid/unpaid
- annual allowance
- maximum consecutive days
- approval requirement
- balance deduction
- carry-forward
- carry-forward maximum
- applicability: all or selected employees
- effective-from date
- effective-to date
- active/disabled state

Owner controls policy creation/update/disable and balance adjustments.

### Leave applicability

Two modes:

```text
all
selected
```

For selected policies, employee assignments are stored in:

```text
leave_policy_assignments
```

The selected employee list must not silently disappear when reading settings.

### Leave balances

Current balance structure:

```text
employee
  +
policy
  +
leave year
      |
allocated
used
adjustment
remaining
overdue/overdrawn
```

### Carry forward

For a carry-forward policy:

```text
previous allocation
+ previous adjustment
- previous used
= available previous balance

carry-forward amount
= min(available previous balance, carry_forward_max)
```

Then:

```text
new allocation
= annual allowance + carry-forward amount
```

### Legacy leave balance compatibility

The older `employees.leave_balances` JSON field still exists for compatibility.

The leave policy system uses normalized `leave_balances` records as the newer model while preserving synchronization/compatibility logic for legacy data.

Do not delete legacy support without checking the regression suite and migration strategy.

### Leave approval effects

Approved leave affects:

- leave request status
- leave balance usage where applicable
- attendance status (`On Leave`)
- payroll interpretation

These transitions need to remain consistent.

### Leave date rules

Leave dates are strict calendar dates.

The day count must match the inclusive range.

Example:

```text
01/09 through 03/09 = 3 days
```

### Half-day leave

Current leave-calendar logic does not support half-day leave as a leave request type. Half-day remains an attendance state.

Do not describe half-day leave as complete unless this has actually been implemented.

---

## 20. Payroll

Payroll is currently an **attendance-based salary calculation system**, not a complete statutory Indian payroll engine.

Primary file:

```text
server/routes/payroll_routes.js
```

### Calculation inputs

Payroll looks at:

- active employees
- base salary
- employee shift schedule
- scheduled working days
- attendance
- approved leave
- unpaid leave
- incomplete attendance
- overtime minutes

### Current calculation model

Conceptually:

```text
base salary
- attendance-based deductions
- unpaid absence impact
- incomplete attendance impact
+ overtime pay
= final salary
```

The current implementation uses the employee base salary, working-day count, attendance state, and overtime calculation. Overtime currently uses a simplified multiplier model.

### Payroll flags

Rows can be flagged for issues such as:

- more than two absences
- incomplete attendance
- excessive overtime

### Payroll approval

Approval is owner/admin controlled.

The approval flow uses transaction/row locking to protect concurrency.

### Payroll finalization

Finalization locks the payroll period and prevents casual modification afterward.

### Important limitation

Do not market the current payroll as a complete Indian statutory payroll engine.

Missing/unfinished statutory domains include, depending on product requirements:

- PF rules
- ESI rules
- professional tax by state
- TDS
- statutory ceilings/rates
- returns/challans
- compliance reporting

Those must be implemented and validated separately.

---

## 21. Branch management

Branches are tenant-scoped.

A branch contains:

- name
- code
- address
- active status

Employees and devices can reference a branch.

Branch code is unique inside a tenant.

Inactive branches should not be assignable to new employee/device relationships where validation requires an active branch.

---

## 22. Team and access management

Users are different from employees.

```text
users
=
people who log into the management application
```

```text
employees
=
workers whose attendance/payroll is managed
```

An employee does not automatically become an application user.

Customer user roles are:

```text
Owner
Admin
Manager
Viewer
```

Platform user:

```text
SuperAdmin
```

Owner-only functions include sensitive configuration such as:

- plan changes
- leave policy administration
- leave balance adjustments
- certain team/role operations

Do not assume "Admin" means "Owner."

---

## 23. SaaS SuperAdmin

`/api/v1/saas/*` is protected by:

```text
verifyToken
+
requireSuperAdmin
```

SaaS capabilities include:

- platform-wide stats
- tenant listing
- manual tenant creation
- tenant plan/configuration updates

SuperAdmin is a platform role and does not represent a normal customer organization role.

Tenant-scoped SuperAdmin operations use explicit target tenant selection rather than guessing a tenant from the SuperAdmin account.

---

## 24. Realtime behavior

The application starts Socket.IO through:

```text
server/services/realtime_service.js
```

Important realtime event categories include:

- punch received
- attendance updated
- device status updated

The purpose is to keep operational UI responsive when biometric/device events arrive.

Do not make the business system depend on Socket.IO delivery for correctness.

Database state must remain authoritative.

A reconnecting browser must be able to reconstruct state from normal REST APIs.

---

## 25. Audit logs

Audit records are stored in:

```text
audit_logs
```

Typical fields:

- tenant
- user
- action
- entity type
- entity ID
- metadata
- IP
- timestamp

Audit logs should record important state transitions, not every harmless page view.

When adding a sensitive feature, ask:

> "Would a company administrator need to know who changed this and when?"

If yes, an audit event is probably appropriate.

---

## 26. Security model

Current security layers include:

### HTTP/API

- security headers
- CSP
- frame denial
- `nosniff`
- Referrer-Policy
- Permissions-Policy
- COOP
- DNS prefetch controls
- HSTS in production

### Authentication

- signed JWT
- HttpOnly browser session cookie
- SameSite=Strict
- auth version revocation
- account state checks
- role checks
- tenant checks

### Data

- tenant-scoped queries
- unique constraints
- encrypted sensitive employee data
- hashed device API keys
- audit logging

### Abuse prevention

- API rate limiting
- stricter protection for security-sensitive routes where implemented
- employee/device quota guards

### Current scaling limitation

The rate limiter is intentionally process-local.

This is acceptable for the current single-instance architecture but is not sufficient as the only rate-limiter state when horizontally scaling multiple application instances.

A shared rate-limit store should be introduced before serious horizontal scaling.

---

## 27. Employee privacy and encryption rules

`employee_privacy_service.js` uses AES-256-GCM.

Encryption key source is:

```text
EMPLOYEE_DATA_ENCRYPTION_KEY
```

with existing fallback compatibility to configured authentication/session secrets.

Production design should provide a dedicated encryption secret rather than relying on a broader authentication secret when possible.

Encryption output contains:

```text
IV . authentication tag . ciphertext
```

as base64url parts.

Important AI rule:

> Never replace authenticated encryption with plain Base64, hashing, reversible home-made encoding, or unencrypted JSON just because it makes development easier.

Hashing and encryption are different operations.

---

## 28. Seed and development database behavior

Without `DATABASE_URL` / `DATABASE_URL_UNPOOLED`:

```text
pg-mem
```

is available for local testing.

With a configured Postgres/Neon URL:

```text
real PostgreSQL
```

is used.

The destructive SaaS seed is deliberately blocked when:

- `NODE_ENV=production`
- destructive seed flag is missing
- PostgreSQL/Neon is configured

This protects real databases from accidental demo reset.

Never remove these guards.

---

## 29. Migrations

`npm run migrate` calls:

```text
server/db/migrate.js
```

which invokes the migration function from:

```text
server/config/database.js
```

Migration sources:

```text
server/db/schema.sql
server/db/employee_profile_schema.sql
```

Production PostgreSQL receives the full SQL.

The in-memory path applies compatibility transformations because `pg-mem` does not implement every PostgreSQL feature exactly like real PostgreSQL.

### AI rule

When changing SQL:

- verify PostgreSQL compatibility
- verify pg-mem compatibility if tests depend on it
- avoid PostgreSQL-only constructs in test paths unless the test harness intentionally accounts for them

Do not "fix" a pg-mem issue by weakening real PostgreSQL behavior.

---

## 30. API route map

The Express server registers:

```text
/api/v1/auth
/api/v1/saas
/api/v1/devices
/api/v1/employees
/api/v1/shifts
/api/v1/attendance
/api/v1/leave
/api/v1/payroll
/api/v1/reports
/api/v1/dashboard
/api/v1/company
/api/v1/subscription
/api/v1/branches
/api/v1/users
```

Typical relationships:

```text
auth
  -> establishes authenticated identity

tenant_context
  -> establishes tenant

employees
  -> employee/profile lifecycle

devices
  -> hardware registration + punch intake

attendance
  -> attendance operations/corrections/manual punches

leave
  -> policies + requests + balances

payroll
  -> attendance-to-pay calculation + approval/finalization

subscription
  -> plan and tenant subscription view/change

branches
  -> branch administration

company
  -> company settings

users
  -> team/access

reports
  -> reporting

dashboard
  -> summaries

saas
  -> platform SuperAdmin
```

---

## 31. Important business invariants

These must survive future development.

### Tenant isolation

A user must never retrieve another tenant's employee, attendance, leave, payroll, device, shift, branch, subscription, or audit data.

### Employee identity

Within one tenant:

```text
emp_code unique
biometric_pin unique when set
RFID unique when set
```

### Attendance identity

Within one tenant:

```text
employee + work_date = one daily record
```

Multiple punches are stored separately in `punch_logs`.

### Punch idempotency

A device retry should not create duplicate attendance/punch events when the event ID is stable.

### Date correctness

Attendance day is based on the organization's intended IST behavior.

Do not replace IST calculations with:

```js
new Date().toISOString().slice(0, 10)
```

without checking the business meaning.

### Leave correctness

Approved leave and balance usage must remain consistent.

### Correction separation of duties

Requester cannot approve own correction.

### Payroll finalization

A finalized period must not be silently recalculated or edited by normal CRUD endpoints.

### Subscription enforcement

An expired/canceled/unpaid/past-due tenant must not continue using protected tenant operations.

### Sensitive data

Raw sensitive information must not leak through list endpoints or unauthorized role responses.

---

## 32. Current test architecture

The project uses several regression phases.

### Phase 1

Attendance baseline/regression.

### Phase 2

Integrity/security and cross-feature consistency checks.

### Phase 3

Payroll/leave/attendance regression.

### Phase 4

Security regression, including authentication/session behavior.

### Phase 5

Biometric/device integration regression.

### Phase 6

SaaS foundation regression.

### Phase 7

Leave-policy management and owner controls, including:

- default policies
- balance initialization
- carry-forward
- policy controls

### Phase 8

Employee profile/onboarding regression, including:

- profile schema
- sensitive private data encryption
- masking
- manager relationship
- onboarding UI expectations

### SaaS regression

`tests/test_saas_backend.js` exercises the integrated tenant/fixture workflow and is intentionally isolated from configured production PostgreSQL.

Do not skip the SaaS regression when changing cross-cutting business rules.

---

## 33. CI

GitHub Actions workflow:

```text
.github/workflows/ci.yml
```

The workflow runs regression phases and the isolated SaaS regression on pushes and pull requests to `main`.

Current CI philosophy:

```text
install
  |
phase 1
phase 2
phase 3
phase 4
phase 5
phase 6
phase 7
phase 8
  |
SaaS isolated regression
```

A SaaS regression log is uploaded as an artifact when that stage fails.

The test suite is intentionally fast enough for frequent development feedback.

---

## 34. Deployment

Current deployment definition:

```text
render.yaml
```

Runtime:

```text
Node.js
```

Production expects:

```text
NODE_ENV=production
DATABASE_URL=<production PostgreSQL/Neon URL>
JWT_SECRET=<strong production secret>
```

Do not place real secrets in:

- source code
- README
- MIND.md
- tests
- screenshots
- Git history

Render/hosting environment variables are the correct place for production secrets.

---

## 35. Environment variables

Known configuration includes:

```text
DATABASE_URL
JWT_SECRET
JWT_EXPIRES_IN
PORT
DEBUG_SQL
```

Employee private data may use:

```text
EMPLOYEE_DATA_ENCRYPTION_KEY
```

Additional integration/service-specific variables may exist in future.

Always inspect `.env.example` and source code before adding new configuration.

---

## 36. Important files and what to inspect first

### `server/index.js`

Start here to understand how the application is wired.

### `server/config/database.js`

Understand database connection, pg-mem fallback, and migrations.

### `server/middleware/auth.js`

Understand login token verification and role enforcement.

### `server/middleware/tenant_context.js`

Understand tenant resolution and subscription blocking.

### `server/middleware/security.js`

Understand security headers and rate limiting.

### `server/middleware/quota_guard.js`

Understand employee/device quota enforcement.

### `server/middleware/device_auth.js`

Understand biometric terminal authentication.

### `server/routes/employee_routes.js`

Understand employee CRUD, onboarding/profile, sensitive data, and biometric setup.

### `server/routes/attendance_routes.js`

Understand attendance listing, statistics, manual punches, and correction flow.

### `server/services/attendance_service.js`

Understand the pure shift/attendance evaluation logic.

### `server/services/device_service.js`

Understand the end-to-end punch ingestion pipeline.

### `server/routes/leave_routes.js`

Understand leave request and owner policy behavior.

### `server/services/leave_policy_service.js`

Understand policy defaults, applicability, balances, and carry-forward.

### `server/routes/payroll_routes.js`

Understand salary calculation, approval, and finalization.

### `server/services/employee_privacy_service.js`

Understand employee sensitive-data encryption/masking.

### `server/services/plan_service.js`

Understand product plans and quota limits.

### `server/services/audit_service.js`

Understand audit event persistence.

### `server/services/realtime_service.js`

Understand Socket.IO events.

### `public/js/api.js`

Understand browser authentication and API behavior.

### `public/js/shell.js`

Understand navigation and authenticated page shell.

### `public/js/ui.js`

Understand shared frontend error/loading/escaping behavior.

### `server/db/schema.sql`

Understand the data model.

### `server/db/employee_profile_schema.sql`

Understand the extended employee profile/private-data schema.

### `BIOMETRIC_INTEGRATION.md`

Understand the generic hardware protocol.

### `README.md`

Human-facing setup and production readiness summary.

---

## 37. Feature change workflow

When implementing a meaningful feature, use this sequence.

```text
1. Define the behavior
       |
2. Identify affected tables
       |
3. Identify API route/service
       |
4. Identify frontend page
       |
5. Check permissions
       |
6. Implement database migration
       |
7. Implement backend logic
       |
8. Implement frontend
       |
9. Add regression tests
       |
10. Run targeted tests
       |
11. Run broader SaaS regression
       |
12. Review security/tenant isolation
       |
13. Update README/MIND if architecture changed
       |
14. Commit
```

For complex cross-module features, do not jump directly to frontend work.

---

## 38. How to add a new field safely

For a new employee field, ask:

1. Is it normal profile data or sensitive data?
2. Should it live on `employees` or `employee_profiles`?
3. Does it need encryption?
4. Who can read it?
5. Who can modify it?
6. Does it affect payroll?
7. Does it affect attendance?
8. Does it need a unique constraint?
9. Does it belong in reports?
10. Should it be audit logged?
11. Does the API need list + profile variants?
12. Does the field require a migration?
13. Does CI need a new regression test?

Do not simply add an HTML input and stop.

---

## 39. How to add a new API endpoint

Use the normal pattern:

```text
router.use(verifyToken, tenantContext);
```

Then apply a narrower role rule where appropriate:

```text
requireRoles(...)
```

Then:

1. validate request
2. resolve/validate tenant-owned foreign keys
3. execute tenant-scoped query
4. audit where appropriate
5. return a clear error
6. test both authorized and unauthorized cases

Do not trust client-supplied tenant IDs.

---

## 40. How to add a new database relationship

For relationships such as:

```text
employee -> branch
employee -> manager
employee -> device
```

validate the foreign object belongs to the same tenant.

A valid UUID is not enough.

The correct check is conceptually:

```sql
WHERE id = $1
AND tenant_id = $tenant
```

For branch/device/manager objects, also apply the relevant active/status rule.

---

## 41. Error-handling rules

Errors should be:

- specific enough for UI feedback
- safe enough not to reveal secrets/internal SQL
- consistent with HTTP status semantics

Typical status use:

```text
400 = invalid request
401 = unauthenticated/invalid session
403 = authenticated but forbidden/inactive subscription
404 = tenant-owned object not found
409 = business conflict/duplicate
413 = oversized batch
500 = unexpected server error
```

Do not return raw stack traces or database credentials to browsers.

Server logs may include technical details, but never log sensitive employee credentials/identity values.

---

## 42. Current known limitations / unfinished production areas

These are intentionally documented so an AI does not mistake them for completed work.

### Billing

Real payment provider + webhook lifecycle is still required.

### Statutory payroll

Complete Indian PF/ESI/PT/TDS and statutory payroll behavior is not yet implemented.

### Shared rate limiting

Current rate limiting is process-local. A distributed/shared store is needed before multi-instance horizontal scaling.

### Real biometric hardware

A vendor/model-specific adapter still needs to be implemented and validated for each hardware family.

### Full live browser E2E

Automated live interactive Render browser testing is not the same as the local regression suite. Perform real browser/device workflows before broad customer onboarding.

### Half-day leave

Not a complete leave-request feature. Half-day exists as an attendance state.

### Employee document storage

The employee profile currently has a document checklist/state model; full secure document upload/object-storage lifecycle is a separate capability.

---

## 43. Things an AI must never assume

Do not assume:

- every employee is an application login user
- every employee has a biometric device
- every employee has a shift
- every branch is active
- every leave policy applies to everyone
- leave balance is always stored only in the legacy JSON field
- payroll is statutory payroll
- a device is compatible with a vendor because it can send HTTP
- the current UTC date is the organization's attendance date
- a 401 on every page should redirect to login
- SuperAdmin is equivalent to Owner
- frontend visibility is security
- a UUID proves tenant ownership
- Socket.IO delivery is required for data integrity
- a single-instance in-memory rate limiter is safe for arbitrary horizontal scaling

---

## 44. High-risk change list

Treat these files/areas as high-risk:

```text
server/middleware/auth.js
server/middleware/tenant_context.js
server/middleware/security.js
server/config/database.js
server/db/schema.sql
server/db/employee_profile_schema.sql
server/routes/attendance_routes.js
server/routes/employee_routes.js
server/routes/leave_routes.js
server/routes/payroll_routes.js
server/services/attendance_service.js
server/services/device_service.js
server/services/leave_policy_service.js
server/services/employee_privacy_service.js
public/js/api.js
```

Changes here should normally be accompanied by tests.

---

## 45. Recommended debugging order

When something fails:

### Login failure

Check:

```text
auth_routes.js
auth.js
public/login.html
public/js/api.js
JWT_SECRET
cookie behavior
auth_version
```

### Page redirects to login

Check whether the API really returned 401.

Then inspect:

```text
Api.req()
loadCurrentUser()
verifyToken()
tenantContext()
```

### Employee cannot be created

Check:

```text
quota_guard
employee_routes
foreign-key validation
unique employee code
unique biometric PIN
employee profile initialization
```

### Punch does not appear

Check:

```text
device authentication
device serial/key
biometric PIN
timestamp
duplicate event ID
employee status
device_service
attendance_service
daily_attendance
```

### Attendance date is wrong

Check:

```text
IST conversion
overnight shift detection
work_date
punch timestamp
```

### Leave balance is wrong

Check:

```text
leave policy
selected employee assignment
leave year
carry-forward
legacy leave_balances compatibility
approved usage
balance adjustment
```

### Payroll is wrong

Check:

```text
employee base salary
shift schedule
scheduled days
daily attendance
approved leave
unpaid leave
overtime
payroll approvals
finalization state
```

---

## 46. Documentation strategy

Use documentation for different jobs:

```text
README.md
    |
    +--> setup
    +--> quick architecture overview
    +--> production checklist

MIND.md
    |
    +--> deep system model
    +--> AI coding rules
    +--> invariants
    +--> module relationships
    +--> current limitations

BIOMETRIC_INTEGRATION.md
    |
    +--> hardware protocol
    +--> device authentication
    +--> punch/heartbeat contracts
```

Do not turn README into a thousand-line implementation manual.

Do not turn MIND into a changelog of every tiny bug fix.

---

## 47. Change log policy for this file

Update `MIND.md` when one of these happens:

- new major module
- new database domain/table
- authentication architecture changes
- role/permission changes
- tenant architecture changes
- payroll model changes
- leave balance/policy model changes
- biometric integration architecture changes
- employee privacy architecture changes
- deployment architecture changes
- important production limitation is resolved
- important invariant changes

Do not update it for:

- typo fixes
- button text changes
- CSS polish
- ordinary bug fixes that do not change architecture or business rules

---

## 48. Final AI checklist before committing

Before declaring a significant change complete:

### Architecture

- [ ] Does the implementation fit the existing architecture?
- [ ] Did I accidentally create duplicate business logic?
- [ ] Is the source of truth clear?

### Security

- [ ] Is every tenant query scoped?
- [ ] Are role checks correct?
- [ ] Are sensitive fields protected?
- [ ] Did I avoid logging secrets?
- [ ] Did I preserve authentication behavior?

### Data

- [ ] Is the migration backward-compatible?
- [ ] Are unique/foreign-key constraints correct?
- [ ] Are old records preserved?
- [ ] Does pg-mem still work where required?

### Business logic

- [ ] Did I check attendance effects?
- [ ] Did I check leave effects?
- [ ] Did I check payroll effects?
- [ ] Did I check subscription/quota effects?
- [ ] Did I check audit requirements?

### Frontend

- [ ] Is the UI connected to the real API?
- [ ] Is user data escaped?
- [ ] Are loading/error states handled?
- [ ] Does the correct role see/use the feature?

### Testing

- [ ] Targeted regression passes
- [ ] Relevant phase test passes
- [ ] SaaS regression passes
- [ ] No new failing CI checks

### Documentation

- [ ] README changed when user-facing setup changed
- [ ] MIND changed when architecture/business rules changed
- [ ] No secrets added to documentation

---

## 49. Product direction

The long-term product is intended to become a commercial workforce platform, not a demo.

A mature version should eventually support:

```text
Customer onboarding
      |
Company setup
      |
Branches
      |
Employees
      |
Shift configuration
      |
Biometric device connection
      |
Daily attendance
      |
Leave policies
      |
Payroll
      |
Reports
      |
Employee self-service
      |
Subscription lifecycle
      |
Billing
      |
Compliance
```

Future development should favor:

- correctness
- tenant isolation
- auditability
- secure handling of employee data
- operational reliability
- simple customer workflows
- backward-compatible evolution
- tested business rules

over adding large amounts of superficial UI.

---

## 50. One-sentence system definition

When an AI needs a compact mental model, use this:

> **Salary Sathi is a multi-tenant workforce SaaS where organizations manage employees, shifts and branches; biometric/device events become tenant-scoped attendance; leave policies affect balances and attendance; attendance and approved leave feed an approval-controlled payroll workflow; subscriptions enforce tenant access and quotas; and sensitive employee identity/bank information is protected separately from ordinary employee profile data.**

---

## 51. Final rule

**Do not optimize for "make the change work." Optimize for "make the change work without breaking tenant isolation, security, attendance integrity, leave balances, payroll correctness, biometric idempotency, or existing customer data."**


---

## Phase 9 checkpoint — 2026-09-18

Phase 9 full product audit was completed against the current repository implementation.

### Phase 9 fixes now in source
- Employee list/profile responses sanitize base_salary, biometric_pin, and legacy leave_balances for Manager/Viewer roles.
- Attendance punch-history responses use an explicit safe column projection and do not return punch_logs.raw_payload.
- Employee quota enforcement counts only employees whose status is Active, matching subscription downgrade accounting.
- docs/PHASE9_AUDIT.md records audited modules, resolved findings, and remaining production dependencies.
- tests/alpha_phase9_audit.test.js is part of CI through npm run test:phase9.

### Phase 9 audit limitations carried forward
- Rate limiting remains process-local and needs a shared store before horizontal scaling.
- Real payment provider/webhook integration is not implemented.
- Payroll remains attendance-based rather than a complete Indian statutory payroll engine.
- Vendor-specific biometric adapters are still future work.
- Binary employee document storage/upload is addressed in Phase 10.
- Reliable absent/off attendance materialization is addressed in Phase 11.

This checkpoint reflects the state before Phase 10 changes and is intentionally preserved as a historical phase boundary.


---

## Phase 10 checkpoint — 2026-09-18

Phase 10 employee management hardening is complete.

### Phase 10 changes now in source
- Employee document files have dedicated tenant-scoped storage metadata in employee_documents and are encrypted with AES-256-GCM before database storage.
- Document upload/download/delete APIs enforce Owner/Admin write and download permissions; lower roles can inspect metadata only.
- Document uploads are bounded to 1.5 MB and restricted to approved MIME types.
- Employee onboarding UI can upload one selected document during save and shows stored secure files when editing a profile.
- Employee status history is persisted in employee_status_history and exposed through a tenant-scoped status-history API.
- Employee creation, status changes, and archive transitions write status-history records and audit events.
- Manager employee-update permissions no longer allow salary, joining date, biometric PIN, or status changes.
- Manager basic-profile updates preserve existing financial/payroll fields instead of accepting unauthorized changes.
- Archive is now an Owner/Admin operation.
- The Phase 10 regression suite covers encryption helpers, schema, UI, status history, and document storage and is included in CI.

### Phase 10 data-storage limitation
Employee files are intentionally stored in PostgreSQL as encrypted payloads to avoid relying on Render ephemeral filesystem storage. This is suitable for small HR documents and a bounded implementation; a future object-storage migration can be made without exposing plaintext documents.

This checkpoint is preserved before Phase 11 attendance changes.


---

## Phase 11 checkpoint — 2026-09-18

Phase 11 production-grade attendance hardening is complete.

### Phase 11 changes now in source
- Daily attendance materialization now creates missing Active-employee rows as Absent or Off, while honoring approved leave as On Leave.
- Date-specific attendance list, daily, and stats APIs reconcile missing rows before returning results, so totals no longer depend on a punch existing first.
- Punch evaluation supports explicit IN/OUT sessions while preserving first-to-last behavior for vendor streams that only send auto punches.
- Overnight attendance late calculation now uses the scheduled start/grace window instead of skipping late detection for overnight shifts.
- Overnight continuation punches are assigned to the previous work date even when the current calendar day is itself configured as another overnight-work day.
- Overnight punch query windows now end shortly after the configured shift end instead of using a fixed noon cutoff that could absorb the next shift's punch.
- Punch ingestion writes the punch log and daily attendance update inside one database transaction; failed attendance writes no longer leave an orphan punch insert.
- Device punches validate that a supplied device ID belongs to the current tenant.
- Raw vendor punch payloads are limited to 32 KB before database storage.
- Attendance correction approval now re-evaluates status, expected minutes, late minutes, overtime, and effective minutes using the employee shift rather than only changing last_out.
- Attendance correction reasons are bounded to 1000 characters.
- Phase 11 regression coverage exercises overnight attendance, multi-session IN/OUT, absent materialization, raw-payload limits, overnight work-date assignment, and transactional ingestion wiring.

### Phase 11 remaining scope
- Vendor-specific ZKTeco/eSSL/Hikvision/Suprema adapters remain a separate integration phase.
- Shared distributed rate limiting, payment webhooks, and statutory Indian payroll calculations remain outside Phases 9-11.

Phases 9, 10, and 11 are now represented as historical checkpoints in this file. Source code/tests/deployed configuration remain authoritative.

### CI maintenance note — Phase 11
The existing Phase 2 correction test was updated to validate that a reviewer placeholder is persisted without depending on one specific PostgreSQL parameter number; the implementation now has additional correction-calculation fields and therefore legitimately uses a different parameter index.


## Phase 12 Checkpoint — Desktop Attendance Overview

Phase 12 adds a functional desktop attendance overview to the Dashboard, based on the requested reference layout. The overview is data-driven rather than decorative and exposes Total, Present, Absent, Half Day, Late Comers, Early leaving, On Break, On leave, Miss Punch, plus a Detailed Attendance View link.

### Phase 12 implementation
- Dashboard summary now returns an `attendanceOverview` object for the current IST work date.
- Active employees are the source for Total.
- Present, Late, Half Day, Absent, and On Leave are derived from `daily_attendance` statuses; Half Day also honors `is_half_day`.
- Early leaving compares a completed checkout against the assigned shift's scheduled end, including overnight shifts.
- Miss Punch is a present employee with an IN punch but no OUT punch after the scheduled shift end has passed.
- On Break is backed by a new `attendance_breaks` table with tenant isolation, audit records, and a unique active-break constraint per employee.
- Owner/Admin/Manager users can start/end an employee break from the Attendance page; the dashboard counts active breaks for today.
- Break state is separate from punch attendance so a break does not corrupt first-in/last-out/effective-hours calculations.
- Detailed Attendance View links to the existing Attendance Records page.

### Phase 12 files
- `server/db/schema.sql` — attendance break persistence and indexes.
- `server/routes/dashboard_routes.js` — attendance overview calculation and dashboard response.
- `server/routes/attendance_routes.js` — active-break, start-break, and end-break APIs with audit logging.
- `public/dashboard.html` — desktop attendance overview UI.
- `public/attendance.html` — break controls for current-day attendance.
- `tests/alpha_phase12_dashboard.test.js` — pure metric, overnight, UI, schema, and route regression checks.
- `.github/workflows/ci.yml` — Phase 12 regression added to CI.

### Phase 12 invariants
- Dashboard metrics are tenant-scoped through the existing authentication and tenant middleware.
- Only Active employees are included in Total and active-break counting.
- An employee cannot have more than one active break at a time.
- Break start requires an active attendance session and cannot be started for an absent, on-leave, off-day, or already-clocked-out employee.
- Break start/end actions are role-protected and audited.
- Overnight shift end calculations remain IST-aware.
- Existing attendance/punch calculations remain unchanged by break tracking.

### Phase 12 testing
- Added `npm run test:phase12` regression coverage for the metric categories, early leaving, miss punch, overnight shift-end calculation, dashboard labels/data binding, break APIs, and schema constraints.
- Full CI continues to run Phase 1 through Phase 11, Phase 12, and SaaS isolation regression.

### Next UI direction
Phase 12 is desktop-first. Responsive/mobile redesign is intentionally a separate next step after the desktop attendance overview is verified.


## Phase 13 Checkpoint — Dashboard Cleanup & Attendance Record Fix

Phase 13 removes the duplicate legacy four-card attendance summary that remained underneath the new attendance overview on the desktop Dashboard. The new overview is now the single dashboard attendance summary.

The Attendance Records page was also corrected to consume the actual API response field names. The API returns database-style snake_case fields such as `first_in`, `last_out`, `effective_minutes`, `employee_id`, and `correction_requested`; the UI now normalizes these fields before rendering. This fixes blank/missing First In, Last Out, Hours, correction actions, and break controls caused by camelCase/snake_case mismatch. Half Day and Off now also have explicit status styling.

### Phase 13 regression expectations
- Dashboard contains one attendance overview and no duplicate Present Today / Absent Today / Late Today / Total Employees card grid.
- Attendance records display first-in, last-out, effective hours, and correction state from the real API fields.
- Break controls resolve the real employee ID from the attendance response.
- Half Day and Off statuses render with dedicated status styles.
- Existing attendance calculation and tenant isolation behavior remain unchanged.


## Phase 14 Checkpoint — Attendance Records Direct-Load Fix

The Attendance Records page is now date-driven on every load. The frontend resolves the current IST work date when no date is selected, stores it as the selected date, sends it explicitly to `GET /api/v1/attendance?date=YYYY-MM-DD`, and keeps the date picker synchronized. The backend attendance list route also defaults to the current IST work date and calls `ensureDailyAttendanceForDate` even when the caller omits the date parameter.

This closes a real first-load gap where a user opening Attendance Records directly on a fresh day could receive an empty list because today's `daily_attendance` rows had not yet been materialized by another page. Existing field normalization from Phase 13 remains in place.

### Phase 14 regression expectations
- Direct Attendance Records page load shows today's materialized employee records.
- Date picker changes request and render the selected work date.
- Attendance API remains tenant-scoped and uses IST date semantics.
- Existing first-in, last-out, hours, status, correction, and break UI mappings remain functional.


## Phase 15 Checkpoint — Attendance Date Hardening

The Attendance Records date handling was hardened after a live deployment showed an `Invalid date.` page state. The browser no longer relies on the `en-CA` locale's direct formatted string. It explicitly builds an ISO `YYYY-MM-DD` date from IST `formatToParts` values and validates the resulting candidate before sending it.

The attendance list API also normalizes the incoming date. If a client sends a malformed/locale-specific date, the API falls back to the current IST work date instead of passing the invalid value into daily-attendance materialization. Month-based attendance queries retain their existing month-only behavior.

### Phase 15 regression expectations
- Browser-generated attendance dates are always ISO `YYYY-MM-DD`.
- Direct Attendance Records load cannot fail solely because of browser locale date formatting.
- API date input is normalized defensively.
- Month queries are not accidentally restricted to today's date.


## Phase 16 Checkpoint — Attendance Page Invalid Date Root Cause

A live screenshot showed the Attendance Records page still displaying `Invalid date.` after Phase 15. Source tracing found the exact cause: the Attendance page makes a second request to `/api/v1/attendance/breaks/active?date=...` after loading attendance records. The active-break route contained an incorrectly escaped JavaScript regex (`/^\\\\d{4}-...$/` in source), which matched a literal backslash-plus-`d` rather than numeric date characters. The endpoint therefore rejected every valid ISO date with HTTP 400 `Invalid date.`, and the frontend's shared error handler replaced the whole page with the error state.

Phase 16 changes only that regex to the correct JavaScript digit class (`/^\\d{4}-\\d{2}-\\d{2}$/`). This allows the active-break request to succeed, so the Attendance Records page can finish rendering instead of treating the secondary break request failure as a page-load failure.

### Phase 16 regression
- Added `npm run test:phase16` to assert the active-break endpoint uses the correct ISO date validation and that the page calls it with the same target date.


## Phase 17 Checkpoint — Isolate Optional Break-Service Failures

The Attendance Records page previously treated the active-break lookup as a required dependency. Because the page first loads core attendance and then calls `/api/v1/attendance/breaks/active`, any break-service/database failure could replace the entire Attendance Records table with the generic `Failed to fetch attendance.` error.

Phase 17 changes the frontend so core attendance remains authoritative: the main `/api/v1/attendance` request must succeed for the table to render, while active-break status is an optional enrichment. If the break lookup fails, the page logs the failure, disables break controls for that render, and still shows attendance records, dates, filters, corrections, and CSV export.

The production startup already runs `dbConfig.migrate()`, so the `attendance_breaks` table in `schema.sql` is applied idempotently on startup. Phase 17 does not hide a broken break service; it prevents an optional feature from taking down the core Attendance Records module.

---

## Live verification checkpoint — 2026-09-22

This checkpoint records a read-only reconciliation of the repository and connected production Neon database. It is a snapshot, not a replacement for source code or live inspection.

### Repository state verified

- Repository: `vatsal9873/attendance-saas-backend`
- Primary branch: `main`
- Verified HEAD: `144e007ccf57aad876f576a08b6bbe73e2885eeb`
- HEAD message: `ci: run all attendance regression phases`
- Repository tree contains 100 tracked blob files.
- `package.json` is branded `salary-sathi-app`.
- Regression scripts `test:phase1` through `test:phase19` and `test:saas` are present.
- `.github/workflows/ci.yml` invokes phases 1–19 and the SaaS regression.
- GitHub reported no status checks and no workflow run associated with HEAD `144e007` at verification time. CI must not be described as passed unless an actual workflow run/status is observed.

### Branding / legacy naming note

The product is Salary Sathi. A direct source inspection still found one legacy runtime log string in `server/index.js`:

```text
Workforce Clarity backend running at ...
```

The browser session cookie remains `wc_session` in `server/middleware/auth.js`. Treat this as an internal compatibility identifier and do not rename it casually without auditing authentication and client behavior.

### Current production deployment configuration

`render.yaml` currently defines:

- Render web service: `attendance-saas-backend`
- Node runtime
- Free plan
- Build: `npm install`
- Start: `npm start`
- `NODE_ENV=production`
- generated `JWT_SECRET`
- `DATABASE_URL` supplied externally

This configuration alone does not prove the deployed service is healthy.

### Neon production database verified

- Organization: `attendance-saas`
- Organization plan: Free
- Project: `attendance-saas`
- Project ID: `royal-sound-76877672`
- Region: `aws-ap-southeast-1`
- PostgreSQL version: 18
- Default branch: `production`
- Branch ID: `br-lively-resonance-b30bcu03`
- Branch state: ready
- Database: `neondb`
- Default compute autoscaling: 0.25–2 CU
- Public connections are not blocked
- Connected project permission: ADMIN

Neon also contains `neon_auth` tables. These are Neon-managed authentication infrastructure, not Salary Sathi application tables.

### Salary Sathi application schema verified in live Neon

The live `public` schema contains 21 Salary Sathi application tables:

```text
attendance_breaks
audit_logs
branches
daily_attendance
devices
employee_documents
employee_private_data
employee_profiles
employee_status_history
employees
leave_balances
leave_policies
leave_policy_assignments
leave_requests
payroll_approvals
payroll_runs
punch_logs
shifts
subscriptions
tenants
users
```

The repository represents these as the 17 core tables in `server/db/schema.sql` plus the 4 employee-profile/document/status tables from `server/db/employee_profile_schema.sql`.

### Live production row-count snapshot

| Table | Rows |
|---|---:|
| tenants | 2 |
| users | 4 |
| employees | 7 |
| branches | 2 |
| devices | 3 |
| shifts | 6 |
| punch_logs | 49 |
| daily_attendance | 34 |
| attendance_breaks | 3 |
| leave_policies | 9 |
| leave_policy_assignments | 1 |
| leave_balances | 12 |
| leave_requests | 4 |
| payroll_approvals | 5 |
| payroll_runs | 0 |
| subscriptions | 1 |
| audit_logs | 251 |
| employee_profiles | 2 |
| employee_private_data | 2 |
| employee_documents | 0 |
| employee_status_history | 1 |

### Live tenant snapshot

| Tenant | Plan | Status | Employee quota | Device quota | Users | Employees | Devices | Subscriptions |
|---|---|---|---:|---:|---:|---:|---:|---:|
| Acme Technologies India Pvt. Ltd. | enterprise | active | 500 | 25 | 2 | 6 | 3 | 1 |
| Globex International | starter | active | 1 | 1 | 1 | 1 | 0 | 0 |

Important live-data inconsistency: Globex is active and has a user/employee but currently has no `subscriptions` row. `tenant_context.js` requires an applicable subscription for normal tenant access, so Globex access should be explicitly tested before treating that tenant as operational.

The live Acme tenant is `enterprise` with 500 employee / 25 device limits, while the destructive development seed creates Acme as `pro` with 100 employee / 5 device limits. Seed data is not a mirror of current production.

### Live status snapshot

- Devices: 3 online.
- Daily attendance rows: 9 Present, 8 Late, 8 Absent, 6 On Leave, 2 Half Day, 1 Off.
- Subscription rows: 1 active.

These are diagnostic counts only and require a defined date/tenant scope before being treated as business KPIs.

### Database safety rules confirmed

The current seed implementation refuses destructive seeding when a PostgreSQL/Neon `DATABASE_URL` is configured and refuses production-mode seed execution. Preserve this protection.

### Attendance / biometric architecture confirmed

```text
Biometric terminal
    -> vendor-specific adapter/local agent
    -> POST /api/v1/devices/punch
    -> device authentication
    -> employee lookup by biometric PIN or employee code
    -> punch_logs
    -> attendance calculation
    -> daily_attendance
    -> dashboard/reports/payroll
```

The repository contains the vendor-neutral API contract and local-agent scaffolding, but no completed vendor-specific ZKTeco/eSSL/Hikvision/Suprema adapter.

### Security and data-handling facts confirmed

- Browser authentication uses HttpOnly, SameSite=Strict cookie `wc_session`.
- JWTs are not intended for localStorage/sessionStorage.
- Tenant context and role checks are backend-enforced.
- Sensitive employee information is stored separately and encrypted with AES-256-GCM.
- Small employee documents are encrypted before PostgreSQL storage.
- Punch raw payloads are bounded to 32 KB.
- Biometric device keys are stored hashed and compared with constant-time verification.
- Destructive SaaS seed is guarded against configured PostgreSQL/Neon databases.
- Rate limiting is process-local and needs a shared/distributed store before horizontal scaling.

### Product scope limitations still current

- No complete production payment-provider/webhook billing integration.
- Payroll is attendance-based and not yet a complete Indian statutory payroll engine.
- Vendor-specific biometric adapters are not completed.
- Distributed/shared rate limiting is not implemented.
- Employee documents are stored encrypted in PostgreSQL with a 1.5 MB per-file limit; object storage remains a future scalability option.
- Production CI still needs an observed GitHub Actions run/status before being called green.

### MIND maintenance rule

When repository behavior or production schema changes, update source/tests first and then update this checkpoint. Continue treating live Neon and deployed behavior as authoritative over assumptions in this document.

### Post-checkpoint production update — Shelby tenant

After the 2026-09-22 verification checkpoint, a new production tenant was created through the connected Neon database:

- Tenant: `Shelby`
- Slug: `shelby`
- Owner login: `shelby@privet.ltd`
- Owner role: `owner`
- Tenant status: `active`
- Plan: `starter`
- Employee limit: 10
- Device limit: 1
- Billing email: `shelby@privet.ltd`
- Subscription: `active`, manual monthly, 30-day initial period
- Tenant ID: `a427233b-c60a-4560-97c8-39b21c89d33d`
- User ID: `05c35261-f68e-448b-a653-1aa5c2ab8f8d`

The password is intentionally not stored in MIND.md.

### Employee shift-assignment fix — 2026-09-22

The Employees page previously used the generic `PUT /api/v1/employees/:id` endpoint when assigning a shift. A dedicated endpoint was added:

```text
PUT /api/v1/employees/:id/shift
```

It validates the shift UUID, verifies the shift belongs to the current tenant, updates only `employees.shift_id`, records an audit event, and returns specific errors for invalid IDs or missing shifts. The Employees page now uses this endpoint for the Shift selector.

The production Neon database was also read-only checked for employee/shift tenant ownership and the corresponding PostgreSQL UPDATE statement. The live schema and foreign keys are valid for this operation.

The generic employee update endpoint remains separate and should be exercised independently after the deployment picks up the new commit.

### Customer-readiness QA checkpoint — 2026-09-22

The repository's full CI workflow completed successfully on commit `a28f798f44a72443bca22461e7c7ecd027181594` in GitHub Actions run `35662228583`.

Verified in that run:
- Phase 1 through Phase 19 regressions passed.
- SaaS isolated regression passed.
- Full HTTP integration smoke test passed.
- Integration smoke coverage includes login/authentication, dashboard, employee create/edit, employee shift assign/unassign, devices create/update/key rotation/delete and simulated punch, branches create/update/activate/deactivate, company settings, subscription plan changes, team-login create/update/revoke, leave policy create/update/adjust/reset/disable, attendance breaks, attendance corrections, SuperAdmin tenant create/update/list, role restrictions, payroll preview, forgotten-punch-out handling, off-day overtime, payroll approval and payroll finalization.
- The integration script now exits with status 1 when any check fails, so a red customer-flow check can no longer produce a false-green GitHub Actions result.

Important test-only QA fixes that are now reflected in application behavior:
- Employee core editing works with valid email and biometric PIN values.
- Shift creation/update/delete works across the integration environment.
- Blank leave-policy effective-to dates are accepted.
- Off-day attendance is included in payroll overtime.
- SuperAdmin tenant mutations and listing use the standard Bearer Authorization contract.

### Live Neon interpretation note

Earlier wording about Globex requiring a subscription was too strong. `tenant_context.js` only blocks a tenant when a subscription exists and is inactive/expired; a missing subscription currently does not trigger `subscriptionBlocked()`. Globex therefore remains an active test tenant without a subscription row. Treat missing subscription as a billing/onboarding state to address later, not as an already-proven access failure.

### Deployment verification limitation

The repository and CI are green, but the deployed Render URL could not be fetched by the available web reader during this checkpoint (cache miss). Do not treat that as proof of a runtime outage; it only means external runtime verification was unavailable here.

### Remaining production decisions before a paid customer

- Render is configured on the Free plan; the service should be moved to an always-on production plan before relying on it for customer-critical attendance collection.
- No production payment-provider/webhook integration is implemented yet; manual subscription records remain supported.
- Payroll remains attendance-based and is not a complete Indian statutory payroll engine.
- A real vendor-specific biometric adapter is still required after the exact hardware model/protocol is confirmed.
- Rate limiting is process-local and should move to shared storage before horizontal scaling.




---

## Current reconciliation checkpoint — 2026-09-29

This section supersedes older live-state snapshots where they conflict with the current repository/Neon state. It was prepared by reconciling the GitHub repository, the connected Neon production database, and the deployed Render website.

### Canonical project references

- GitHub repository: `https://github.com/vatsal9873/attendance-saas-backend`
- Primary branch: `main`
- Render application: `https://attendance-saas-backend-c7sb.onrender.com/`
- Login page: `https://attendance-saas-backend-c7sb.onrender.com/login.html`
- Neon project: `attendance-saas`
- Neon project ID: `royal-sound-76877672`
- Neon database: `neondb`
- Neon production branch: `br-lively-resonance-b30bcu03`
- Neon region: `aws-ap-southeast-1`
- PostgreSQL version: 18

### Current source-of-truth interpretation

The repository implementation and live PostgreSQL schema are newer than several historical sections of this document. Do not use old phase snapshots as the current schema specification.

Current source-of-truth order remains:

1. Live PostgreSQL schema/constraints
2. Current backend implementation
3. Automated tests/CI
4. Current frontend implementation
5. Deployment configuration
6. Historical checkpoints in this file

When an older checkpoint says that a table, feature, tenant, count, or deployment state is current, verify it against the live system before relying on it.

### Current live Neon application schema

The connected Neon `public` schema currently contains 26 Salary Sathi application tables:

```text
attendance_breaks
audit_logs
branches
company_holidays
company_rule_versions
company_rules
daily_attendance
devices
employee_documents
employee_private_data
employee_profiles
employee_status_history
employees
leave_balances
leave_policies
leave_policy_assignments
leave_requests
overtime_approvals
payroll_approvals
payroll_runs
punch_logs
salary_advances
shifts
subscriptions
tenants
users
```

Neon-managed `neon_auth` infrastructure is separate from the Salary Sathi application schema.

### Current live row-count snapshot

Read-only query performed against the connected Neon production branch on 2026-09-29:

| Table | Rows |
|---|---:|
| tenants | 5 |
| users | 10 |
| employees | 13 |
| devices | 6 |
| punch_logs | 80 |
| daily_attendance | 127 |
| leave_requests | 6 |
| leave_balances | 40 |
| payroll_runs | 0 |
| payroll_approvals | 6 |
| branches | 5 |
| audit_logs | 447 |
| salary_advances | 0 |
| overtime_approvals | 3 |

These are diagnostic counts, not product KPIs.

### Current tenant/subscription observations

The live database currently contains five tenants. Two active tenants were found without a corresponding subscription row:

- Globex International — active, Starter
- Moon Corp Test — active, Pro

This is a billing/onboarding consistency issue to investigate. Do not state that missing subscriptions automatically block access: the current `tenant_context.js` logic blocks explicitly inactive/expired subscription states, while a missing subscription is not currently treated as an automatic access block.

The live tenant quota values should be treated as tenant-specific configuration. The static commercial catalog in `server/services/plan_service.js` is the product default catalog and is not guaranteed to equal every existing test tenant's manually configured quota.

### Current database integrity checks

The following read-only integrity checks were performed against production:

- Orphan attendance records: 0
- Orphan punch records: 0
- Orphan device records: 0
- Duplicate tenant + employee + work-date daily attendance groups: 0
- Duplicate non-null tenant + device + external-event punch groups: 0

These checks do not replace the automated regression suite or a full database constraint audit.

### Current backend architecture confirmed

The current implementation is a Node.js/Express server with:

- PostgreSQL/Neon via `pg`
- `pg-mem` for isolated regression testing
- server-served HTML
- vanilla browser JavaScript
- Tailwind CDN
- Socket.IO realtime events
- JWT authentication
- HttpOnly SameSite=Strict `wc_session` browser authentication cookie
- tenant middleware
- role middleware
- hashed biometric-device API keys
- AES-256-GCM protection for sensitive employee data
- audit logging
- quota enforcement

The major business areas currently represented in backend routes/services are:

```text
Authentication / Sessions
Tenant / SaaS administration
Company settings
Users and roles
Employees
Employee private data and documents
Branches
Shifts
Devices
Biometric punch ingestion
ADMS/iClock integration
Attendance
Attendance corrections
Attendance breaks
Leave policies
Leave assignments/balances/requests
Company holidays
Configurable company rules
Overtime approvals
Salary advances
Payroll preview/approval/finalization
Reports
Subscriptions and quotas
Realtime device/attendance events
Audit logging
```

### Current attendance data flow

The canonical attendance path is:

```text
Biometric terminal / ADMS
        |
        v
Device authentication / tenant resolution
        |
        v
Punch ingestion
        |
        +--> idempotency / validation
        |
        v
punch_logs
        |
        v
Attendance engine
        |
        +--> shift rules
        +--> IST work date
        +--> holidays
        +--> weekly offs
        +--> breaks
        +--> leave
        +--> late / early leave
        +--> half day
        +--> overtime
        |
        v
daily_attendance
        |
        +--> Dashboard
        +--> Attendance Records
        +--> Reports
        +--> Payroll
        +--> realtime updates
```

The K90 Pro / eSSL-style ADMS work documented elsewhere in this repository is part of the integration path. The device sends iClock-style requests such as `/iclock/cdata.aspx` and `/iclock/getrequest.aspx`; device serial registration and tenant resolution are required before production ingestion.

### Current payroll model

Payroll is implemented as an attendance-driven calculation engine.

The current code considers, depending on configured rules:

- base salary
- allowances
- scheduled/work days
- calendar/fixed/scheduled-day salary basis
- approved paid leave
- unpaid leave
- absence deductions
- half-day deductions
- missing-punch deductions
- overtime by normal day / weekly off / holiday
- overtime approval
- overtime rounding/minimum/maximum rules
- salary advances
- PF
- ESI
- professional tax
- TDS
- employee/employer statutory totals
- payroll employee approval state
- payroll run state
- payroll finalization/locking

Important product limitation:

> Salary Sathi has a functioning configurable attendance-based payroll engine, but it must not yet be described as a complete production-ready Indian statutory payroll/compliance system. Statutory rates, ceilings, state-specific rules, filing/return workflows, and compliance validation require separate production validation.

### Current subscription model

The static default plan catalog in `server/services/plan_service.js` is currently:

| Plan | Monthly price | Employees | Devices |
|---|---:|---:|---:|
| Free | ₹0 | 25 | 2 |
| Starter | ₹1,499 | 50 | 3 |
| Pro | ₹4,999 | 100 | 5 |
| Enterprise | ₹9,999 | 500 | 25 |

Tenant-specific quota values can differ from these defaults. Do not overwrite existing tenant configuration merely to make it match the catalog.

There is currently no complete production payment-provider/webhook billing implementation. Manual subscription state remains supported.

### Deployed website verification

The intended deployed website is:

`https://attendance-saas-backend-c7sb.onrender.com/`

The login page is:

`https://attendance-saas-backend-c7sb.onrender.com/login.html`

A live external fetch was attempted on 2026-09-29. The available web reader received HTTP 503 from the Render service, so this checkpoint records the website as **not externally verified at that moment**.

Do not interpret that 503 alone as proof of an application outage. It means the available external reader could not obtain the deployed page during this verification.

The repository and Neon database therefore remain the stronger sources for implementation/schema facts in this checkpoint.

### Current production-readiness gaps

Before treating Salary Sathi as ready for broad paid-customer deployment, explicitly address:

1. Production payment provider and webhook integration.
2. Complete Indian payroll/statutory compliance validation.
3. Final vendor-specific biometric adapter/protocol validation for each supported hardware model.
4. Always-on production hosting rather than relying on a Render Free service for customer-critical attendance collection.
5. Shared/distributed rate limiting before horizontal scaling.
6. Subscription/onboarding consistency for active tenants without subscription rows.
7. Full live-site smoke testing after the deployed service is reachable.
8. Production monitoring, alerting, backup/restore verification, and operational runbooks.
9. Final privacy/security review before exposing sensitive employee and payroll functionality to paying customers.

### Safe AI development rules for future work

Any future AI agent working on Salary Sathi should:

- read this file before making architectural changes
- inspect the actual route/service/schema before editing
- preserve tenant isolation
- preserve backend role enforcement
- preserve sensitive-data encryption/masking
- preserve punch idempotency
- preserve IST and overnight-shift behavior
- preserve payroll approval/finalization locking
- add regression coverage for meaningful behavior changes
- use additive/backward-compatible migrations
- never run destructive seed operations against production Neon
- never place passwords, JWT secrets, API keys, device keys, or other credentials in `MIND.md`
- update this checkpoint after significant schema or production architecture changes

### Maintenance rule

This section is a dated reconciliation, not a permanent claim that the system will remain unchanged. When code, schema, deployment, or commercial configuration changes, update the current checkpoint rather than silently leaving stale production facts in earlier sections.



---

## Environment separation update — 2026-09-29

### Critical project/environment distinction

The GitHub repository documented by this file is now explicitly a **testing/QA environment**, not the future production/selling environment.

The purpose of this separation is intentional:

> Changes, experiments, bug fixes, migrations, and AI-assisted development should be tested in the isolated testing environment first so that development problems do not directly affect paying customers.

Do not treat the current repository, current Neon project, current Render deployment, or any associated test accounts as the production infrastructure for the commercial SalarySathi service.

### Current testing environment

The existing Salary Sathi test system remains the reference environment for development and QA:

- GitHub repository: `vatsal9873/attendance-saas-backend`
- Existing Neon database/project: the Neon environment documented in the current reconciliation checkpoint
- Existing Render deployment: the Render environment documented in the current reconciliation checkpoint
- Existing test users, tenants, devices, and sample data: testing/QA data only
- Purpose: develop, break, test, repair, regression-test, and validate changes before production rollout

Historical references in this file to Salary Sathi, Workforce Clarity, the existing Render URL, the existing Neon project, and the current test database should be interpreted in this testing/QA context unless a newer section explicitly says otherwise.

### New commercial production identity

The commercial website/product identity is now **SalarySathi**.

The user has purchased the production domain:

`salarysathi.co.in`

This domain is intended for the future **customer-facing production website**, not the current testing deployment.

The production environment will be created separately with new accounts/resources rather than reusing the testing credentials or infrastructure.

Planned production resources:

- New production Gmail/account
- New production GitHub account/repository
- New production Vercel account/project
- New production database account/project
- Production domain: `salarysathi.co.in`
- Separate production secrets, API keys, JWT secrets, database credentials, device credentials, and environment variables

Do not copy production credentials into this repository or MIND.md.

### Intended environment architecture

The preferred separation is:

```text
                  SALARYSATHI
                       |
             +---------+---------+
             |                   |
          TESTING            PRODUCTION
             |                   |
     Existing test stack    New isolated stack
             |                   |
     GitHub / Neon /       GitHub / Vercel /
     Render / test data    production DB / domain
             |                   |
             +---------+---------+
                       |
                 Same product
                 different data
                 different secrets
```

The production frontend is intended to use:

```text
salarysathi.co.in
        |
        v
      Vercel
```

Vercel's Preview and Production deployment model is useful for this separation: preview deployments can be used to test changes before promoting the production branch/domain. This should be used deliberately so customer-facing production is not the place where untested changes are introduced.

### Backend/database separation

Moving the frontend to Vercel does **not** require moving the current PostgreSQL database to Firebase.

The current application is designed around PostgreSQL/Neon and has a relational attendance/payroll model. The testing environment should continue using its existing Neon database unless there is a separate technical reason to migrate it.

For production, create a **new production PostgreSQL database/project** rather than pointing the production application at the testing Neon database.

Likewise, the production backend should be isolated from the testing backend. Do not use the production domain to point at the current test backend.

Recommended logical production topology:

```text
salarysathi.co.in
        |
      Vercel
   Production UI
        |
        v
Production API
(Node/Express or equivalent always-on backend)
        |
        v
Production PostgreSQL
        |
        +--> attendance
        +--> biometric punches
        +--> employees
        +--> leave
        +--> payroll
        +--> audit logs
```

### Deployment rule

The intended workflow is:

```text
Developer change
      |
      v
Local development
      |
      v
Testing GitHub repository
      |
      v
Testing deployment/database
      |
      v
Regression + security + business-flow testing
      |
      v
Production repository
      |
      v
Production deployment
      |
      v
salarysathi.co.in
```

Do not directly experiment on the production repository/database.

### Production data rule

The testing environment must never contain production-only credentials.

The production environment must never be used for destructive testing.

Do not copy real customer employee data, Aadhaar/PAN/bank information, biometric credentials, payroll records, or device secrets into the testing database unless a separately approved anonymization process exists.

### Naming rule for future AI work

When discussing or modifying this repository, AI agents should call it:

**SalarySathi Testing / QA environment**

The future commercial system should be called:

**SalarySathi Production**

Do not assume that changing the product name from Salary Sathi to SalarySathi means the existing testing infrastructure has automatically become production. The infrastructure separation is intentional and must be preserved.

### Recommended next implementation sequence

1. Keep the current repository and Neon database as the testing/QA environment.
2. Finish and stabilize the product in testing.
3. Create the new production GitHub repository/account.
4. Create the new production PostgreSQL/Neon database/project.
5. Create the new production backend hosting service.
6. Create the new production Vercel project for the frontend.
7. Configure production environment variables and secrets independently.
8. Connect `salarysathi.co.in` to the production Vercel project.
9. Run production smoke tests with fresh test/customer accounts.
10. Only then begin onboarding real paying customers.

The testing environment should remain available after launch as a safe place to reproduce bugs and test future changes before production release.


---

## Customer onboarding policy — 2026-09-30

Public self-service company registration is intentionally disabled.

SalarySathi's business model is admin-provisioned customer onboarding:

1. Customer contacts/pays SalarySathi for the service.
2. SalarySathi administration collects the customer's required company and owner/login information.
3. SalarySathi administration creates the tenant/company and its subscription in the backend/SaaS administration layer.
4. SalarySathi administration creates the initial Owner/Admin login.
5. The customer receives their login credentials/access instructions.
6. The customer logs in and manages their own employees, attendance, leave, payroll, devices, and other permitted company settings.

### Enforcement

- The public login page no longer displays a **Create a new company** link.
- The public `/api/v1/auth/register` endpoint is disabled and returns HTTP 403.
- The old public `signup.html` page has been removed.
- Tenant creation remains an administrative operation through the protected SaaS administration routes; those routes require SuperAdmin authentication.
- Future SalarySathi admin/business-management software will provide the preferred interface for customer onboarding, subscriptions, provisioning, and other platform-level management.

This is an intentional product rule, not a temporary UI change. Never re-enable public company self-registration unless the product owner explicitly changes this policy.

### Customer access model

```text
Customer pays / signs up with SalarySathi
                |
                v
       SalarySathi Administration
                |
                +--> Create Tenant/Company
                +--> Create Subscription
                +--> Create Owner/Admin user
                +--> Configure plan/quota
                +--> Configure initial settings
                |
                v
         Customer login
                |
                v
       Customer Dashboard
```

Do not create customer companies by exposing database credentials or direct public database access. Provision them through the protected backend/SuperAdmin workflow. Passwords and secrets must never be stored in MIND.md.


---

## SalarySathi QA remediation log — 2026-10-16

This section records the current testing-branch remediation work. It does not change the product rules above or authorize production deployment.

### Verified fixes and safeguards

- Attendance manual correction requires at least one valid 24-hour `HH:MM` punch time and a non-empty reason. Blank-in/blank-out requests are rejected; valid Unicode reason text is accepted while unsupported control characters and oversized reasons are rejected. Corrections record audit history.
- The attendance UI presents the ambiguous legacy `Off` value as `Weekly Off`.
- Device registration requires an explicit normalized hardware serial. Duplicate serials in a tenant are rejected; newly registered devices remain offline until an online action/heartbeat; API-key rotation creates a server-generated key and invalidates the old key. The new secret is shown once by the UI.
- Branch deletion is blocked when employees, devices, or branch-specific holidays still reference that branch. The UI binds actions using data attributes rather than interpolating branch labels into inline JavaScript.
- Leave policy annual allowance, maximum consecutive leave and carry-forward maximum must be whole numbers within the 365-day cap. Calendar leave duration must match the selected date range as a whole number. Leave-application modal/date fields adapt to short viewports.
- Payroll calculation and workflow are covered by a dedicated critical test in CI. Employee approval uses generated PostgreSQL placeholders; seeded historical payroll fixtures now have joining dates before the test period.
- Tenant owners cannot change their subscription plan from company settings/API; plan changes remain a SalarySathi administration responsibility.
- A protected Platform Admin page lists tenant owners and provides a SuperAdmin-only owner password-recovery action. The generated temporary password is shown once, existing sessions are revoked, and identity verification is required before use.
- The shared header has a theme toggle and contextual search input; Employee bulk status uses a constrained selection control rather than free-form status text.

### Verification record

On 2026-10-16, the testing branch passed both GitHub Actions workflows on successive commits. The latest verification was on `1c8fc2d192e18b6fd45037a1e6fb855770397a5c`:

- CI Regression, run 511 — passed.
- Payroll Critical Verification, run 228 — passed.

The CI run includes the ADMS parser, Phase 1–19 attendance/security/regression checks, Phase 26–28 dashboard/attendance checks, payroll calculation and inline-script syntax checks, Platform Admin recovery UI/authorization checks, the isolated SaaS API regression suite, and the HTTP integration smoke test. The isolated suite uses `pg-mem` and explicitly refuses to run against a configured Neon/PostgreSQL database. It covers manual punch edge cases and Unicode reasons, leave validation, payroll approval/finalization, device serial uniqueness and key rotation, device online status, branch-reference deletion protection, password recovery, subscription enforcement, and tenant isolation.

The user confirmed `vatsallukka55@gmail.com` is the Render testing account. The confirmed Render workspace is `My Workspace` (`tea-dagrgi942hec73ep3f10`); its testing web service is `staffivo` at `https://attendance-saas-backend-c7sb.onrender.com`, connected to this testing repository. Use this workspace/account for future SalarySathi QA work. Never use the separate `salarysathi` Render account/workspace for testing, and never deploy or run destructive tests against production. Passing CI does not replace a browser-based responsive/UI pass against the testing service. No Neon data was modified and no Render deployment was triggered during the initial remediation.


---

## Employee permanent deletion — 2026-10-16

The Employees page now supports two separate actions:

- **Archive** deactivates an employee and preserves their attendance and other history.
- **Delete** permanently removes the employee and employee-linked punch logs, daily attendance, leave requests, payroll approvals, salary advances, overtime approvals, break records, leave-policy assignments/balances, documents, status history, profile data, and private profile data.

Permanent deletion is Owner/Admin-only and tenant-scoped. The UI first shows a read-only preview of linked-record counts, then requires confirmation and the exact employee code. The backend revalidates the employee inside a transaction, records an `employee.permanently_deleted` audit event with the employee code/status and linked-record counts, and deletes the employee. The audit event remains after the employee row is removed. Cross-tenant IDs return not found; if a database relationship prevents deletion, the operation rolls back and returns a clear error.

Automated verification on the feature branch:
- CI Regression run 520 — passed.
- Payroll Critical Verification run 237 — passed.
- CI coverage includes employee-page inline JavaScript parsing, preview counts, cross-tenant denial, linked-record cascades, and persistence of the permanent-deletion audit event.

This destructive action has only been tested with an isolated `pg-mem` fixture. It has not been exercised against existing customer records. Any deployment should go to the confirmed testing Render workspace first, never the separate production SalarySathi workspace.
