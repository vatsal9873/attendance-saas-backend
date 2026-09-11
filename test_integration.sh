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
  if [ "$ACTUAL" = "$EXPECTED" ]; then echo "PASS  $DESC (got $ACTUAL)"; else echo "FAIL  $DESC (expected $EXPECTED, got $ACTUAL)"; FAIL=1; fi
}

echo "=== BOOT / SEED ==="
grep -q "SaaS Engine.*active" server.log && echo "PASS  server booted and initialized" || { echo "FAIL  server did not boot cleanly"; cat server.log; }

echo ""
echo "=== AUTH: the actual website login (this was the broken one) ==="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/v1/auth/login -H "Content-Type: application/json" -d '{"email":"elena@workforceclarity.demo","password":"wrong"}')
check "login rejects wrong password" 401 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/v1/auth/login -H "Content-Type: application/json" -d '{"email":"elena@workforceclarity.demo","password":"demo1234"}')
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
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/v1/employees -H "$AUTH" -H "Content-Type: application/json" -d '{"name":"Test Person","department":"QA","role":"Tester","baseSalary":30000}')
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
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X PUT "$BASE/api/v1/employees/$NEW_EMP_ID" -H "$AUTH" -H "Content-Type: application/json" -d "{\"shiftId\":\"$SHIFT2_ID\"}")
check "assign a shift to the new employee" 200 "$CODE"
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X PUT "$BASE/api/v1/employees/$NEW_EMP_ID" -H "$AUTH" -H "Content-Type: application/json" -d '{"shiftId":null}')
check "explicitly unassign the shift (send null)" 200 "$CODE"
UNASSIGNED=$(node -e "const e=require('/tmp/r.json').employee; console.log(e.shiftId === null ? 'null' : e.shiftId)")
check "shiftId actually became null (not silently ignored by COALESCE)" "null" "$UNASSIGNED"

echo ""
echo "=== DEVICES ==="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" $BASE/api/v1/devices -H "$AUTH")
check "list devices" 200 "$CODE"
DEV_ID=$(node -e "console.log(require('/tmp/r.json').devices[0].id)")
DEV_SERIAL_FIELD=$(node -e "console.log(require('/tmp/r.json').devices[0].serial)")
echo "  -> device serial field present as 'serial': $DEV_SERIAL_FIELD"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/v1/devices -H "$AUTH" -H "Content-Type: application/json" -d '{"name":"Back Door","location":"Warehouse","type":"Fingerprint"}')
check "add device without a serial number (auto-generated, like the real Add Device form)" 201 "$CODE"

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
check "run/lock payroll" 200 "$CODE"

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

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/v1/users -H "$AUTH" -H "Content-Type: application/json" -d '{"name":"New Manager","email":"newmgr@workforceclarity.demo","password":"password123","role":"Manager"}')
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

pkill -f "node server/index.js" 2>/dev/null || true

echo ""
if [ "$FAIL" = "0" ]; then echo "ALL TESTS PASSED"; else echo "SOME TESTS FAILED"; fi
