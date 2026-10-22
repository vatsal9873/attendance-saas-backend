#!/bin/sh
set -e
cd "$(dirname "$0")"

pkill -f "node server/index.js" 2>/dev/null || true
sleep 0.5
(nohup node server/index.js > server.log 2>&1 &)
sleep 2

BASE="http://localhost:3000"
FAIL=0
check() {
  DESC="$1"; EXPECTED="$2"; ACTUAL="$3"
  if [ "$ACTUAL" = "$EXPECTED" ]; then echo "PASS  $DESC (got $ACTUAL)"; else echo "FAIL  $DESC (expected $EXPECTED, got $ACTUAL)"; [ -f /tmp/r.json ] && { echo "  response:"; cat /tmp/r.json; }; FAIL=1; fi
}

echo "=== BOOT / SEED ==="
grep -q "SaaS Engine.*active" server.log && echo "PASS  server booted and initialized" || { echo "FAIL  server did not boot cleanly"; cat server.log; }

echo ""
echo "=== AUTH: the actual website login (this was the broken one) ==="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/v1/auth/login -H "Content-Type: application/json" -d '{"email":"elena@staffivo.demo","password":"wrong"}')
check "login rejects wrong password" 401 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/v1/auth/login -H "Content-Type: application/json" -d '{"email":"elena@staffivo.demo","password":"demo1234"}')
check "login succeeds with real seeded credentials" 200 "$CODE"
TOKEN=$(node -e "console.log(require('/tmp/r.json').token)")
AUTH="Authorization: Bearer $TOKEN"
ROLE=$(node -e "console.log(require('/tmp/r.json').user.role)")
check "role returned capitalized (Owner) for frontend compatibility" "Owner" "$ROLE"

echo ""
echo "=== THE WEBSITE PAGES THEMSELVES NOW LOAD DATA ==="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" $BASE/api/v1/dashboard/summary -H "$AUTH")
check "dashboard summary (previously crashed with 'Database not found')" 200 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" $BASE/api/v1/employees -H "$AUTH")
check "employees list" 200 "$CODE"
ECOUNT=$(node -e "console.log(require('/tmp/r.json').total)")
check "2 seeded employees (Tejas, Priya)" 2 "$ECOUNT"
EMP_ID=$(node -e "console.log(require('/tmp/r.json').employees[0].id)")
SHIFT_NAME=$(node -e "console.log(require('/tmp/r.json').employees[0].shiftName)")
echo "  -> first employee's shift: $SHIFT_NAME"

echo ""
echo "=== EMPLOYEES: add without empCode (like the real Add Employee form does) ==="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/v1/employees -H "$AUTH" -H "Content-Type: application/json" -d '{"name":"Test Person","department":"QA","role":"Tester","baseSalary":30000,"dateJoined":"2026-01-01"}')
check "create employee without an empCode (auto-generated)" 201 "$CODE"
NEW_EMP_ID=$(node -e "console.log(require('/tmp/r.json').employee.id)")
NEW_EMP_CODE=$(node -e "console.log(require('/tmp/r.json').employee.empCode)")
echo "  -> auto-generated empCode: $NEW_EMP_CODE"

echo ""
echo "=== SHIFTS ==="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" $BASE/api/v1/shifts -H "$AUTH")
check "list shifts" 200 "$CODE"
SCOUNT=$(node -e "console.log(require('/tmp/r.json').total)")
check "2 seeded shifts" 2 "$SCOUNT"
SHIFT2_ID=$(node -e "console.log(require('/tmp/r.json').shifts[1].id)")
DAYS_OK=$(node -e "const s=require('/tmp/r.json').shifts[1]; console.log(s.days.sat.isHalfDay === true ? 'yes' : 'no')")
check "Slot 2's Saturday half-day flag survives the schedule<->days column rename" "yes" "$DAYS_OK"

echo ""
echo "=== SHIFT ASSIGNMENT + UNASSIGNMENT (the COALESCE-null bug) ==="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X PUT "$BASE/api/v1/employees/$NEW_EMP_ID/shift" -H "$AUTH" -H "Content-Type: application/json" -d "{\"shiftId\":\"$SHIFT2_ID\"}")
[ "$CODE" = "200" ] || { echo "SHIFT ASSIGN RESPONSE:"; cat /tmp/r.json; }
check "assign a shift to the new employee" 200 "$CODE"
ASSIGNED=$(node -e "const e=require('/tmp/r.json').employee; console.log(e && e.shiftId ? e.shiftId : '')")
check "shiftId is returned after assignment" "$SHIFT2_ID" "$ASSIGNED"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X PUT "$BASE/api/v1/employees/$NEW_EMP_ID/shift" -H "$AUTH" -H "Content-Type: application/json" -d '{"shiftId":null}')
[ "$CODE" = "200" ] || { echo "SHIFT UNASSIGN RESPONSE:"; cat /tmp/r.json; }
check "explicitly unassign the shift" 200 "$CODE"
UNASSIGNED=$(node -e "const e=require('/tmp/r.json').employee; console.log(e && e.shiftId === null ? 'null' : (e && e.shiftId || 'missing'))")
check "shiftId actually became null" "null" "$UNASSIGNED"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X PUT "$BASE/api/v1/employees/$NEW_EMP_ID" -H "$AUTH" -H "Content-Type: application/json" -d '{"department":"QA Updated","role":"Tester","name":"Test Person Updated","phone":"+91 9999999999","email":"testperson@staffivo.demo","baseSalary":30000}')
[ "$CODE" = "200" ] || { echo "EMPLOYEE UPDATE RESPONSE:"; cat /tmp/r.json; }
check "edit employee core fields" 200 "$CODE"
UPDATED_DEPT=$(node -e "const e=require('/tmp/r.json').employee; console.log(e && e.department || 'missing')")
check "employee edit changes department" "QA Updated" "$UPDATED_DEPT"

echo ""
echo "=== DEVICES ==="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" $BASE/api/v1/devices -H "$AUTH")
check "list devices" 200 "$CODE"
DEV_ID=$(node -e "console.log(require('/tmp/r.json').devices[0].id)")
DEV_SERIAL_FIELD=$(node -e "console.log(require('/tmp/r.json').devices[0].serial)")
echo "  -> device serial field present as 'serial': $DEV_SERIAL_FIELD"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/v1/devices -H "$AUTH" -H "Content-Type: application/json" -d '{"name":"Back Door","location":"Warehouse","type":"Fingerprint"}')
check "reject device registration without a hardware serial" 400 "$CODE"
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/v1/devices -H "$AUTH" -H "Content-Type: application/json" -d '{"name":"Back Door","location":"Warehouse","type":"Fingerprint","serialNumber":"QA-WAREHOUSE-02"}')
check "add device with a hardware serial" 201 "$CODE"

echo ""
echo "=== SIMULATE PUNCH (dashboard demo button, user-auth not device-auth) ==="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST "$BASE/api/v1/devices/$DEV_ID/punch" -H "$AUTH" -H "Content-Type: application/json" -d "{\"employeeId\":\"$EMP_ID\"}")
check "simulate punch via user auth succeeds" 200 "$CODE"
PUNCH_STATUS=$(node -e "console.log(require('/tmp/r.json').attendance.status)")
echo "  -> resulting status: $PUNCH_STATUS"

echo ""
echo "=== REAL DEVICE PUNCH (device API key auth, the actual hardware path) ==="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/v1/devices/punch \
  -H "X-Device-Serial: BIO-ACME-01" -H "X-Device-Key: acme_device_main_gate_secret_2026" -H "Content-Type: application/json" \
  -d '{"biometricPin":"1002","punchTime":"'"$(date +%Y-%m-%dT%H:%M:%S)"'"}')
[ "$CODE" = "200" ] || [ "$CODE" = "201" ] && echo "PASS  real device-key-authenticated punch succeeds (got $CODE)" || { echo "FAIL  real device-key-authenticated punch (got $CODE)"; FAIL=1; }

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/v1/devices/punch \
  -H "X-Device-Serial: BIO-ACME-01" -H "X-Device-Key: wrong-key" -H "Content-Type: application/json" \
  -d '{"biometricPin":"1002","punchTime":"2026-01-01T09:00:00"}')
check "wrong device key is rejected" 401 "$CODE"

echo ""
echo "=== eSSL ADMS (native K90/iClock push path) ==="
CODE=$(curl -s -o /tmp/adms-handshake.txt -w "%{http_code}" "$BASE/iclock/cdata?SN=BIO-ACME-01")
check "ADMS handshake for registered device" 200 "$CODE"
grep -q "GET OPTION FROM: BIO-ACME-01" /tmp/adms-handshake.txt && echo "PASS  ADMS handshake response contains device options" || { echo "FAIL  ADMS handshake response missing options"; FAIL=1; }

ADMS_BODY=$(printf '1002\t2026-01-06 09:01:02\t0\t1\t0\t0\t0\r\n1002\t2026-01-06 18:02:10\t1\t1\t0\t0\t0\r\n')
CODE=$(curl -s -o /tmp/adms-response.txt -w "%{http_code}" -X POST "$BASE/iclock/cdata?SN=BIO-ACME-01&table=ATTLOG&Stamp=12345" -H "Content-Type: text/plain" --data-binary "$ADMS_BODY")
check "ADMS ATTLOG batch accepted" 200 "$CODE"
grep -q "^OK:" /tmp/adms-response.txt && echo "PASS  ADMS ATTLOG acknowledgement returned" || { echo "FAIL  ADMS ATTLOG acknowledgement missing"; FAIL=1; }

CODE=$(curl -s -o /tmp/adms-response.txt -w "%{http_code}" "$BASE/iclock/getrequest?SN=BIO-ACME-01")
check "ADMS command polling heartbeat" 200 "$CODE"

echo ""
echo "=== ATTENDANCE (flat filterable list, the actual page's contract) ==="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" "$BASE/api/v1/attendance?employeeId=$EMP_ID" -H "$AUTH")
check "flat attendance list for one employee" 200 "$CODE"
HAS_EMPLOYEE_OBJ=$(node -e "const a=require('/tmp/r.json').attendance[0]; console.log(a && a.employee && a.employee.name ? 'yes' : 'no')")
check "each record has a nested employee{name,empCode,department}" "yes" "$HAS_EMPLOYEE_OBJ"

echo ""
echo "=== LEAVE ==="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/v1/leave -H "$AUTH" -H "Content-Type: application/json" -d "{\"employeeId\":\"$EMP_ID\",\"type\":\"Casual Leave\",\"startDate\":\"2026-12-01\",\"endDate\":\"2026-12-01\",\"days\":1,\"reason\":\"Test\"}")
check "apply leave using the frontend's field names (type/days, not leaveType/daysCount)" 201 "$CODE"
LEAVE_ID=$(node -e "console.log(require('/tmp/r.json').leaveRequest.id)")

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" "$BASE/api/v1/leave?status=Pending" -H "$AUTH")
LCOUNT=$(node -e "console.log(require('/tmp/r.json').total)")
check "status query filter works" 1 "$LCOUNT"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST "$BASE/api/v1/leave/$LEAVE_ID/approve" -H "$AUTH")
check "approve via the convenience POST endpoint (matches leave.html)" 200 "$CODE"

echo ""
echo "=== PAYROLL ==="
MONTH=$(date +%Y-%m)
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" "$BASE/api/v1/payroll?month=$MONTH" -H "$AUTH")
check "payroll preview computes without error" 200 "$CODE"
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/v1/payroll/run -H "$AUTH" -H "Content-Type: application/json" -d "{\"month\":\"$MONTH\"}")
check "run/lock payroll correctly rejects when no rows are Ready" 400 "$CODE"

echo ""
echo "=== REPORTS ==="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" "$BASE/api/v1/reports/summary" -H "$AUTH")
check "reports summary" 200 "$CODE"
CODE=$(curl -s -o /tmp/adms.txt -w "%{http_code}" "$BASE/api/v1/reports/export.csv" -H "$AUTH")
check "CSV export" 200 "$CODE"

echo ""
echo "=== SETTINGS / COMPANY ==="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" $BASE/api/v1/company -H "$AUTH")
check "get company settings" 200 "$CODE"
CNAME=$(node -e "console.log(require('/tmp/r.json').company.name)")
check "returns the real tenant name" "Acme Technologies India Pvt. Ltd." "$CNAME"

echo ""
echo "=== TEAM & ACCESS ==="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" $BASE/api/v1/users -H "$AUTH")
check "list team logins" 200 "$CODE"
UCOUNT=$(node -e "console.log(require('/tmp/r.json').total)")
check "2 seeded logins (Elena + Arjun)" 2 "$UCOUNT"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/v1/users -H "$AUTH" -H "Content-Type: application/json" -d '{"name":"New Manager","email":"newmgr@staffivo.demo","password":"password123","role":"Manager"}')
check "add a new team login" 201 "$CODE"

echo ""
echo "=== SELF-SIGNUP IS GONE ==="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/v1/auth/register-tenant -H "Content-Type: application/json" -d '{"companyName":"Sneaky Co","ownerName":"X","email":"sneaky@test.demo","password":"password123"}')
check "public tenant self-signup no longer exists (404)" 404 "$CODE"

echo ""
echo "=== MULTI-TENANT ISOLATION (Globex should see none of Acme's data) ==="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/v1/auth/login -H "Content-Type: application/json" -d '{"email":"sarah@globex.demo","password":"demo1234"}')
check "Globex owner login works" 200 "$CODE"
GLOBEX_TOKEN=$(node -e "console.log(require('/tmp/r.json').token)")
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" $BASE/api/v1/employees -H "Authorization: Bearer $GLOBEX_TOKEN")
GCOUNT=$(node -e "console.log(require('/tmp/r.json').total)")
check "Globex sees 0 employees, not Acme's" 0 "$GCOUNT"

echo ""
echo "=== PLATFORM ADMIN (SaaS SuperAdmin = your 'my-side' backend) ==="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/v1/auth/login -H "Content-Type: application/json" -d '{"email":"superadmin@saasattendance.com","password":"SuperAdmin123!"}')
check "superadmin login works" 200 "$CODE"
SUPER_TOKEN=$(node -e "console.log(require('/tmp/r.json').token)")
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" $BASE/api/v1/saas/tenants -H "Authorization: Bearer $SUPER_TOKEN")
check "superadmin lists all tenants" 200 "$CODE"
GLOBEX_OWNER_PRESENT=$(node -e "const t=require('/tmp/r.json').tenants||[];const x=t.find(x=>x.slug==='globex');console.log(x&&Array.isArray(x.owners)&&x.owners.some(o=>o.email==='sarah@globex.demo')?'yes':'no')")
check "platform tenant response exposes active owner identity for password recovery" yes "$GLOBEX_OWNER_PRESENT"
CODE=$(curl -s -o /tmp/platform-admin.html -w "%{http_code}" "$BASE/platform-admin.html")
check "platform admin recovery page is served" 200 "$CODE"

echo ""
echo "=== ROLE-BASED ACCESS CONTROL (Viewer must be read-only) ==="
curl -s -X POST $BASE/api/v1/users -H "$AUTH" -H "Content-Type: application/json" -d '{"name":"Viewer Test","email":"viewertest@staffivo.demo","password":"password123","role":"Viewer"}' > /dev/null
curl -s -X POST $BASE/api/v1/users -H "$AUTH" -H "Content-Type: application/json" -d '{"name":"Manager Test","email":"managertest@staffivo.demo","password":"password123","role":"Manager"}' > /dev/null
VIEWER_TOKEN=$(curl -s -X POST $BASE/api/v1/auth/login -H "Content-Type: application/json" -d '{"email":"viewertest@staffivo.demo","password":"password123"}' | node -e "let d='';process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>console.log(JSON.parse(d).token))")
MANAGER_TOKEN=$(curl -s -X POST $BASE/api/v1/auth/login -H "Content-Type: application/json" -d '{"email":"managertest@staffivo.demo","password":"password123"}' | node -e "let d='';process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>console.log(JSON.parse(d).token))")
VIEWER_AUTH="Authorization: Bearer $VIEWER_TOKEN"
MANAGER_AUTH="Authorization: Bearer $MANAGER_TOKEN"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" $BASE/api/v1/employees -H "$VIEWER_AUTH")
check "Viewer CAN still view employees" 200 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/v1/employees -H "$VIEWER_AUTH" -H "Content-Type: application/json" -d '{"name":"Sneaky","department":"X","role":"Y","baseSalary":10000}')
check "Viewer CANNOT create an employee (403)" 403 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/v1/devices -H "$VIEWER_AUTH" -H "Content-Type: application/json" -d '{"name":"Sneaky Device","location":"X","type":"Fingerprint"}')
check "Viewer CANNOT create a device (403)" 403 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/v1/shifts -H "$VIEWER_AUTH" -H "Content-Type: application/json" -d '{"name":"Sneaky Shift","days":{"mon":{"working":false},"tue":{"working":false},"wed":{"working":false},"thu":{"working":false},"fri":{"working":false},"sat":{"working":false},"sun":{"working":false}}}')
check "Viewer CANNOT create a shift (403)" 403 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X PUT $BASE/api/v1/company -H "$VIEWER_AUTH" -H "Content-Type: application/json" -d '{"name":"Hacked Name"}')
check "Viewer CANNOT edit company settings (403)" 403 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/v1/users -H "$VIEWER_AUTH" -H "Content-Type: application/json" -d '{"name":"X","email":"vx@x.demo","password":"password123","role":"Viewer"}')
check "Viewer CANNOT add team logins (403)" 403 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/v1/employees -H "$MANAGER_AUTH" -H "Content-Type: application/json" -d '{"name":"Manager Added Employee","department":"Ops","role":"Staff","baseSalary":25000}')
check "Manager CAN still create an employee" 201 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/v1/users -H "$MANAGER_AUTH" -H "Content-Type: application/json" -d '{"name":"X","email":"mx@x.demo","password":"password123","role":"Viewer"}')
check "Manager still CANNOT add team logins (owner/admin only, 403)" 403 "$CODE"

echo ""
echo "=== CRUD: SHIFTS ==="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/v1/shifts -H "$AUTH" -H "Content-Type: application/json" -d '{"name":"QA Smoke Shift","days":{"mon":{"working":true,"start":"10:00","end":"19:00","isHalfDay":false},"tue":{"working":true,"start":"10:00","end":"19:00","isHalfDay":false},"wed":{"working":true,"start":"10:00","end":"19:00","isHalfDay":false},"thu":{"working":true,"start":"10:00","end":"19:00","isHalfDay":false},"fri":{"working":true,"start":"10:00","end":"19:00","isHalfDay":false},"sat":{"working":false},"sun":{"working":false}}}')
check "create shift" 201 "$CODE"
SMOKE_SHIFT_ID=$(node -e "console.log(require('/tmp/r.json').shift.id)")
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X PUT "$BASE/api/v1/shifts/$SMOKE_SHIFT_ID" -H "$AUTH" -H "Content-Type: application/json" -d '{"name":"QA Smoke Shift Updated","gracePeriodMinutes":15}')
check "update shift" 200 "$CODE"
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X DELETE "$BASE/api/v1/shifts/$SMOKE_SHIFT_ID" -H "$AUTH")
check "delete shift" 204 "$CODE"

echo ""
echo "=== CRUD: DEVICES ==="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/v1/devices -H "$AUTH" -H "Content-Type: application/json" -d '{"name":"QA Smoke Device","location":"Smoke Test","type":"Fingerprint","serialNumber":"QA-SMOKE-01"}')
check "create device" 201 "$CODE"
SMOKE_DEVICE_ID=$(node -e "console.log(require('/tmp/r.json').device.id)")
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X PUT "$BASE/api/v1/devices/$SMOKE_DEVICE_ID" -H "$AUTH" -H "Content-Type: application/json" -d '{"status":"offline"}')
check "update device status" 200 "$CODE"
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST "$BASE/api/v1/devices/$SMOKE_DEVICE_ID/rotate-key" -H "$AUTH" -H "Content-Type: application/json" -d '{}')
check "rotate device key" 200 "$CODE"
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X PUT "$BASE/api/v1/devices/$SMOKE_DEVICE_ID" -H "$AUTH" -H "Content-Type: application/json" -d '{"status":"online"}')
check "mark device online" 200 "$CODE"
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X DELETE "$BASE/api/v1/devices/$SMOKE_DEVICE_ID" -H "$AUTH")
check "delete device" 204 "$CODE"

echo ""
echo "=== CRUD: BRANCHES ==="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/v1/branches -H "$AUTH" -H "Content-Type: application/json" -d '{"name":"QA Smoke Branch","code":"QASMOKE","address":"Test Address"}')
check "create branch" 201 "$CODE"
SMOKE_BRANCH_ID=$(node -e "console.log(require('/tmp/r.json').branch.id)")
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X PUT "$BASE/api/v1/branches/$SMOKE_BRANCH_ID" -H "$AUTH" -H "Content-Type: application/json" -d '{"name":"QA Smoke Branch Updated","code":"QASMOKE2","address":"Updated Address"}')
check "update branch" 200 "$CODE"
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X PUT "$BASE/api/v1/branches/$SMOKE_BRANCH_ID" -H "$AUTH" -H "Content-Type: application/json" -d '{"isActive":false}')
check "deactivate branch" 200 "$CODE"
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X PUT "$BASE/api/v1/branches/$SMOKE_BRANCH_ID" -H "$AUTH" -H "Content-Type: application/json" -d '{"isActive":true}')
check "reactivate branch" 200 "$CODE"

echo ""
echo "=== CRUD: COMPANY + SUBSCRIPTION ==="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X PUT $BASE/api/v1/company -H "$AUTH" -H "Content-Type: application/json" -d '{"name":"Acme Technologies India Pvt. Ltd.","billingAddress":"qa-billing@staffivo.demo"}')
check "update company profile" 200 "$CODE"
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" "$BASE/api/v1/subscription" -H "$AUTH")
check "read subscription" 200 "$CODE"
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/v1/subscription/change-plan -H "$AUTH" -H "Content-Type: application/json" -d '{"planTier":"enterprise"}')
check "tenant owner cannot change plan directly" 403 "$CODE"

echo ""
echo "=== CRUD: TEAM LOGIN ==="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/v1/users -H "$AUTH" -H "Content-Type: application/json" -d '{"name":"CRUD Test User","email":"cruduser@staffivo.demo","password":"password123","role":"Viewer","title":"QA Viewer"}')
check "create team login" 201 "$CODE"
CRUD_USER_ID=$(node -e "console.log(require('/tmp/r.json').user.id)")
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X PUT "$BASE/api/v1/users/$CRUD_USER_ID" -H "$AUTH" -H "Content-Type: application/json" -d '{"role":"Manager","title":"QA Manager"}')
check "update team login" 200 "$CODE"
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X DELETE "$BASE/api/v1/users/$CRUD_USER_ID" -H "$AUTH")
check "revoke team login" 204 "$CODE"

echo ""
echo "=== CRUD: LEAVE POLICY + BALANCE ==="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/v1/leave/settings/policies -H "$AUTH" -H "Content-Type: application/json" -d '{"name":"QA Smoke Leave","paid":true,"requiresApproval":true,"deductsBalance":true,"carryForward":false,"annualAllowance":2,"maxConsecutiveDays":null,"carryForwardMax":0,"applicability":"all","effectiveFrom":"2026-09-22","effectiveTo":null,"employeeIds":[],"syncCurrentYear":false}')
check "create leave policy" 201 "$CODE"
SMOKE_POLICY_ID=$(node -e "console.log(require('/tmp/r.json').policy.id)")
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X PUT "$BASE/api/v1/leave/settings/policies/$SMOKE_POLICY_ID" -H "$AUTH" -H "Content-Type: application/json" -d '{"name":"QA Smoke Leave Updated","annualAllowance":3,"paid":true,"requiresApproval":true,"deductsBalance":true,"carryForward":false,"carryForwardMax":0,"applicability":"all","effectiveFrom":"2026-09-22","effectiveTo":null,"employeeIds":[],"syncCurrentYear":true}')
check "update leave policy" 200 "$CODE"
SICK_POLICY_ID=$(curl -s "$BASE/api/v1/leave/settings" -H "$AUTH" | node -e "let d='';process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>{const p=JSON.parse(d).policies.find(x=>x.name==='Sick Leave');console.log(p?p.id:'')})")
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST "$BASE/api/v1/leave/settings/balances/adjust" -H "$AUTH" -H "Content-Type: application/json" -d "{\"employeeId\":\"$NEW_EMP_ID\",\"policyId\":\"$SICK_POLICY_ID\",\"delta\":1,\"reason\":\"QA balance adjustment\"}")
check "adjust leave balance" 200 "$CODE"
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST "$BASE/api/v1/leave/settings/balances/reset" -H "$AUTH" -H "Content-Type: application/json" -d '{"year":2026,"confirm":true}')
check "reset current leave balances" 200 "$CODE"
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X DELETE "$BASE/api/v1/leave/settings/policies/$SMOKE_POLICY_ID" -H "$AUTH")
check "disable leave policy" 200 "$CODE"

echo ""
echo "=== ATTENDANCE: BREAKS + CORRECTIONS ==="
curl -s -X POST "$BASE/api/v1/devices/$DEV_ID/punch" -H "$AUTH" -H "Content-Type: application/json" -d "{\"employeeId\":\"$NEW_EMP_ID\"}" > /dev/null
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST "$BASE/api/v1/attendance/break/start" -H "$MANAGER_AUTH" -H "Content-Type: application/json" -d "{\"employeeId\":\"$NEW_EMP_ID\"}")
check "start attendance break" 201 "$CODE"
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST "$BASE/api/v1/attendance/break/end" -H "$MANAGER_AUTH" -H "Content-Type: application/json" -d "{\"employeeId\":\"$NEW_EMP_ID\"}")
check "end attendance break" 200 "$CODE"
TODAY_IST=$(TZ=Asia/Kolkata date +%Y-%m-%d)
ATT_ID=$(curl -s "$BASE/api/v1/attendance?date=$TODAY_IST&employeeId=$NEW_EMP_ID" -H "$AUTH" | node -e "let d='';process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>{const a=JSON.parse(d).attendance||[];console.log(a[0]?.id||'')})")
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST "$BASE/api/v1/attendance/$ATT_ID/correction" -H "$MANAGER_AUTH" -H "Content-Type: application/json" -d '{"proposedOut":"20:00","reason":"QA correction"}')
check "request attendance correction" 200 "$CODE"
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST "$BASE/api/v1/attendance/$ATT_ID/approve-correction" -H "$AUTH" -H "Content-Type: application/json" -d '{}')
check "approve attendance correction" 200 "$CODE"

echo ""
echo "=== SUPERADMIN TENANT MANAGEMENT ==="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/v1/saas/tenants -H "Authorization: Bearer $SUPER_TOKEN" -H "Content-Type: application/json" -d '{"name":"QA Tenant","slug":"qa-tenant","planTier":"starter","maxEmployees":10,"maxDevices":1,"billingEmail":"qa@staffivo.demo","ownerEmail":"qaowner@staffivo.demo","ownerName":"QA Owner","ownerPassword":"password123"}')
check "superadmin creates tenant" 201 "$CODE"
QA_TENANT_ID=$(node -e "console.log(require('/tmp/r.json').tenant.id)")
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X PATCH "$BASE/api/v1/saas/tenants/$QA_TENANT_ID" -H "Authorization: Bearer $SUPER_TOKEN" -H "Content-Type: application/json" -d '{"name":"QA Tenant Updated","max_employees":20,"max_devices":2}')
check "superadmin updates tenant" 200 "$CODE"
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" "$BASE/api/v1/saas/tenants" -H "Authorization: Bearer $SUPER_TOKEN")
check "superadmin lists tenants after create/update" 200 "$CODE"
echo ""
echo "=== PAYROLL: forgot-to-punch-out loses that day's pay ==="
# Employee 1: one complete present day, one day with firstIn but no lastOut (forgotten)
node -e "
const fs = require('fs');
// no-op placeholder — real DB is pg-mem in-process, we drive this via the API instead
"
FORGOT_EMP_ID=$(curl -s http://localhost:3000/api/v1/employees -H "$AUTH" | node -e "let d='';process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>console.log(JSON.parse(d).employees.find(e=>e.empCode==='EMP-1001').id))")
# Punch in but never out, on a fixed date via the ADMS-style device push
curl -s -X POST http://localhost:3000/api/v1/devices/punch -H "X-Device-Serial: BIO-ACME-01" -H "X-Device-Key: acme_device_main_gate_secret_2026" -H "Content-Type: application/json" -d "{\"biometricPin\":\"1001\",\"punchTime\":\"2026-01-05T04:00:00Z\"}" > /dev/null
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" "$BASE/api/v1/payroll?month=2026-01" -H "$AUTH")
check "payroll computes for the forgot-to-punch-out month" 200 "$CODE"
INCOMPLETE_COUNT=$(node -e "
const rows = require('/tmp/r.json').rows;
const row = rows.find(r => r.employeeId === '$FORGOT_EMP_ID');
console.log(row ? row.daysIncomplete : 'NOT FOUND');
")
check "the forgotten punch-out is counted as an incomplete (unpaid) day" 1 "$INCOMPLETE_COUNT"

echo ""
echo "=== PAYROLL: off-day work pays as overtime ==="
# Priya Sharma (EMP-1002, pin 1002) punches in on Sunday Jan 4 2026 — her shift has Sunday off
curl -s -X POST http://localhost:3000/api/v1/devices/punch -H "X-Device-Serial: BIO-ACME-01" -H "X-Device-Key: acme_device_main_gate_secret_2026" -H "Content-Type: application/json" -d '{"biometricPin":"1002","punchTime":"2026-01-04T04:00:00Z"}' > /dev/null
curl -s -X POST http://localhost:3000/api/v1/devices/punch -H "X-Device-Serial: BIO-ACME-01" -H "X-Device-Key: acme_device_main_gate_secret_2026" -H "Content-Type: application/json" -d '{"biometricPin":"1002","punchTime":"2026-01-04T08:00:00Z"}' > /dev/null
OT_PAY=$(curl -s "$BASE/api/v1/payroll?month=2026-01" -H "$AUTH" | node -e "
let d='';process.stdin.on('data',c=>d+=c);
process.stdin.on('end',()=>{
  const rows = JSON.parse(d).rows;
  const row = rows.find(r => r.empCode === 'EMP-1002');
  console.log(row ? row.overtimePay : 'NOT FOUND');
});
")
echo "  -> off-day (Sunday) worker's overtime pay for the month: ₹$OT_PAY (should be > 0)"
[ "$OT_PAY" != "0" ] && [ "$OT_PAY" != "NOT FOUND" ] && echo "PASS  off-day work correctly generates overtime pay" || { echo "FAIL  off-day work did not generate overtime pay"; FAIL=1; }

echo ""
echo "=== PAYROLL: Pending/Ready approval workflow ==="
ALL_EMP_IDS=$(curl -s $BASE/api/v1/employees -H "$AUTH" | node -e "let d='';process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>console.log(JSON.parse(d).employees.map(e=>e.id).join(',')))")
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" "$BASE/api/v1/payroll?month=2026-01" -H "$AUTH")
PENDING_COUNT=$(node -e "console.log(require('/tmp/r.json').pendingCount)")
check "all employees default to Pending" "$(echo $ALL_EMP_IDS | tr ',' '\n' | wc -l)" "$PENDING_COUNT"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X PUT $BASE/api/v1/payroll/approve -H "$VIEWER_AUTH" -H "Content-Type: application/json" -d "{\"month\":\"2026-01\",\"employeeIds\":[\"$FORGOT_EMP_ID\"],\"status\":\"Ready\"}")
check "Viewer CANNOT mark payroll Ready (403)" 403 "$CODE"

EMP1_ID=$(echo $ALL_EMP_IDS | cut -d',' -f1)
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X PUT $BASE/api/v1/payroll/approve -H "$AUTH" -H "Content-Type: application/json" -d "{\"month\":\"2026-01\",\"employeeIds\":[\"$EMP1_ID\"],\"status\":\"Ready\"}")
check "Owner marks one employee Ready" 200 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" "$BASE/api/v1/payroll?month=2026-01" -H "$AUTH")
READY_COUNT=$(node -e "console.log(require('/tmp/r.json').readyCount)")
check "readyCount reflects exactly 1 approved employee" 1 "$READY_COUNT"
TOTAL_MATCHES_READY_ONLY=$(node -e "
const d = require('/tmp/r.json');
const readyRow = d.rows.find(r => r.employeeId === '$EMP1_ID');
console.log(d.totalPayroll === readyRow.finalSalary ? 'yes' : 'no');
")
check "Total Payroll reflects ONLY the Ready-marked employee's salary" "yes" "$TOTAL_MATCHES_READY_ONLY"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/v1/payroll/run -H "$AUTH" -H "Content-Type: application/json" -d '{"month":"2026-01","acknowledgeWarnings":true}')
check "run payroll succeeds after acknowledging preflight warnings" 200 "$CODE"
PAID_COUNT=$(node -e "console.log(require('/tmp/r.json').paidCount)")
check "run payroll pays only the 1 Ready employee, leaves rest Pending" 1 "$PAID_COUNT"

pkill -f "node server/index.js" 2>/dev/null || true


echo ""
if [ "$FAIL" = "0" ]; then echo "ALL TESTS PASSED"; else echo "SOME TESTS FAILED"; exit 1; fi
