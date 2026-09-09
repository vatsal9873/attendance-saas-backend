#!/bin/sh
set -e
cd /home/claude/workforce-app

# fresh data for a clean test run
npm run seed > /dev/null

node server/index.js > server.log 2>&1 &
SERVER_PID=$!
sleep 1

BASE="http://localhost:3000"
FAIL=0

check() {
  DESC="$1"; EXPECTED="$2"; ACTUAL="$3"
  if [ "$ACTUAL" = "$EXPECTED" ]; then
    echo "PASS  $DESC (got $ACTUAL)"
  else
    echo "FAIL  $DESC (expected $EXPECTED, got $ACTUAL)"
    FAIL=1
  fi
}

echo "=== AUTH ==="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/auth/login -H "Content-Type: application/json" -d '{"email":"elena@workforceclarity.demo","password":"wrong"}')
check "login rejects wrong password" 401 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/auth/login -H "Content-Type: application/json" -d '{"email":"elena@workforceclarity.demo","password":"demo1234"}')
check "login accepts correct password" 200 "$CODE"
TOKEN=$(node -e "console.log(require('/tmp/r.json').token)")
AUTH="Authorization: Bearer $TOKEN"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" $BASE/api/auth/me -H "$AUTH")
check "auth/me works with valid token" 200 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" $BASE/api/employees)
check "employees list rejects no auth" 401 "$CODE"

echo ""
echo "=== DASHBOARD ==="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" $BASE/api/dashboard/summary -H "$AUTH")
check "dashboard summary loads" 200 "$CODE"
TOTAL=$(node -e "console.log(require('/tmp/r.json').totalEmployees)")
check "dashboard shows 12 seeded employees" 12 "$TOTAL"

echo ""
echo "=== EMPLOYEES CRUD ==="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" $BASE/api/employees -H "$AUTH")
check "list employees" 200 "$CODE"
COUNT=$(node -e "console.log(require('/tmp/r.json').total)")
check "12 employees returned" 12 "$COUNT"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" "$BASE/api/employees?search=Marcus" -H "$AUTH")
NAME=$(node -e "console.log(require('/tmp/r.json').employees[0].name)")
check "search finds Marcus Vance" "Marcus Vance" "$NAME"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/employees -H "$AUTH" -H "Content-Type: application/json" -d '{"name":"Test Person","department":"QA","role":"Tester","baseSalary":30000}')
check "create new employee" 201 "$CODE"
NEW_ID=$(node -e "console.log(require('/tmp/r.json').employee.id)")

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X PUT $BASE/api/employees/$NEW_ID -H "$AUTH" -H "Content-Type: application/json" -d '{"role":"Senior Tester"}')
check "update employee role" 200 "$CODE"
ROLE=$(node -e "console.log(require('/tmp/r.json').employee.role)")
check "role actually updated" "Senior Tester" "$ROLE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X DELETE $BASE/api/employees/$NEW_ID -H "$AUTH")
check "delete employee" 204 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" $BASE/api/employees -H "$AUTH")
COUNT=$(node -e "console.log(require('/tmp/r.json').total)")
check "back to 12 employees after delete" 12 "$COUNT"

echo ""
echo "=== DEVICES ==="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" $BASE/api/devices -H "$AUTH")
check "list devices" 200 "$CODE"
DCOUNT=$(node -e "console.log(require('/tmp/r.json').devices.length)")
check "5 seeded devices" 5 "$DCOUNT"
OFFLINE=$(node -e "console.log(require('/tmp/r.json').devices.filter(d=>d.status==='Offline').length)")
check "1 device is offline (Back Exit Gate)" 1 "$OFFLINE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/devices/1/punch -H "$AUTH" -H "Content-Type: application/json" -d '{"employeeId":1}')
check "simulate punch on device 1 for employee 1" 200 "$CODE"

echo ""
echo "=== ATTENDANCE ==="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" "$BASE/api/attendance?employeeId=1" -H "$AUTH")
check "get employee 1 attendance history" 200 "$CODE"
RECS=$(node -e "console.log(require('/tmp/r.json').total)")
echo "  -> employee 1 has $RECS attendance records logged"

echo ""
echo "=== LEAVE ==="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" "$BASE/api/leave?status=Pending" -H "$AUTH")
check "pending leave requests" 200 "$CODE"
PCOUNT=$(node -e "console.log(require('/tmp/r.json').total)")
check "3 pending leave requests seeded" 3 "$PCOUNT"
FIRST_LEAVE_ID=$(node -e "console.log(require('/tmp/r.json').leaveRequests[0].id)")

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/leave/$FIRST_LEAVE_ID/approve -H "$AUTH")
check "approve leave request" 200 "$CODE"
STATUS=$(node -e "console.log(require('/tmp/r.json').leaveRequest.status)")
check "leave status now Approved" "Approved" "$STATUS"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" "$BASE/api/leave?status=Pending" -H "$AUTH")
PCOUNT=$(node -e "console.log(require('/tmp/r.json').total)")
check "only 2 pending leave requests remain" 2 "$PCOUNT"

echo ""
echo "=== PAYROLL ==="
THIS_MONTH=$(node -e "const d=new Date();console.log(d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0'))")
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" "$BASE/api/payroll?month=$THIS_MONTH" -H "$AUTH")
check "get payroll preview for current month" 200 "$CODE"
ROWCOUNT=$(node -e "console.log(require('/tmp/r.json').rows.length)")
check "payroll computed for all 12 employees" 12 "$ROWCOUNT"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/payroll/run -H "$AUTH" -H "Content-Type: application/json" -d "{\"month\":\"$THIS_MONTH\"}")
check "run/lock payroll for the month" 200 "$CODE"

echo ""
echo "=== REPORTS ==="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" "$BASE/api/reports/summary" -H "$AUTH")
check "reports summary" 200 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" "$BASE/api/reports/export.csv" -H "$AUTH")
check "CSV export downloads" 200 "$CODE"
LINES=$(wc -l < /tmp/r.json)
echo "  -> CSV has $LINES lines (1 header + 12 employees expected)"

echo ""
echo "=== SETTINGS ==="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" "$BASE/api/settings/company" -H "$AUTH")
check "get company settings" 200 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X PUT "$BASE/api/settings/company" -H "$AUTH" -H "Content-Type: application/json" -d '{"name":"Renamed Co"}')
check "update company settings" 200 "$CODE"
NEWNAME=$(node -e "console.log(require('/tmp/r.json').company.name)")
check "company name actually changed" "Renamed Co" "$NEWNAME"

echo ""
echo "=== TEAM & ACCESS ==="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" $BASE/api/users -H "$AUTH")
check "list team logins" 200 "$CODE"
UCOUNT=$(node -e "console.log(require('/tmp/r.json').total)")
check "1 seeded login (Elena)" 1 "$UCOUNT"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/users -H "$AUTH" -H "Content-Type: application/json" -d '{"name":"Test Manager","email":"manager@workforceclarity.demo","password":"password123","role":"Manager","title":"HR Manager"}')
check "Owner creates a new Manager login" 201 "$CODE"
NEW_USER_ID=$(node -e "console.log(require('/tmp/r.json').user.id)")

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/users -H "$AUTH" -H "Content-Type: application/json" -d '{"name":"Dup","email":"manager@workforceclarity.demo","password":"password123","role":"Viewer"}')
check "duplicate email rejected" 409 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/users -H "$AUTH" -H "Content-Type: application/json" -d '{"name":"Short","email":"short@workforceclarity.demo","password":"abc","role":"Viewer"}')
check "too-short password rejected" 400 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/auth/login -H "Content-Type: application/json" -d '{"email":"manager@workforceclarity.demo","password":"password123"}')
check "newly created login can actually authenticate" 200 "$CODE"
MGR_TOKEN=$(node -e "console.log(require('/tmp/r.json').token)")
MGR_AUTH="Authorization: Bearer $MGR_TOKEN"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/users -H "$MGR_AUTH" -H "Content-Type: application/json" -d '{"name":"Nope","email":"nope@workforceclarity.demo","password":"password123","role":"Viewer"}')
check "Manager role CANNOT create new logins (403)" 403 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X DELETE $BASE/api/users/1 -H "$AUTH")
check "Owner cannot remove their own access" 400 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X DELETE $BASE/api/users/$NEW_USER_ID -H "$AUTH")
check "Owner revokes the Manager login" 204 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/auth/login -H "Content-Type: application/json" -d '{"email":"manager@workforceclarity.demo","password":"password123"}')
check "revoked login can no longer authenticate" 401 "$CODE"

echo ""
echo "=== SHIFTS (time slots) ==="
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" $BASE/api/shifts -H "$AUTH")
check "list shifts" 200 "$CODE"
SCOUNT=$(node -e "console.log(require('/tmp/r.json').total)")
check "2 seeded shifts (Slot 1, Slot 2)" 2 "$SCOUNT"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/shifts -H "$AUTH" -H "Content-Type: application/json" -d '{"name":"Night Shift Test","days":{"mon":{"working":true,"start":"22:00","end":"06:00"},"tue":{"working":true,"start":"22:00","end":"06:00"},"wed":{"working":false},"thu":{"working":false},"fri":{"working":false},"sat":{"working":false},"sun":{"working":false}}}')
check "reject shift where end time is not after start (overnight not supported)" 400 "$CODE"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/shifts -H "$AUTH" -H "Content-Type: application/json" -d '{"name":"3-Day Test Shift","days":{"mon":{"working":true,"start":"10:00","end":"16:00"},"tue":{"working":true,"start":"10:00","end":"16:00"},"wed":{"working":true,"start":"10:00","end":"14:00","isHalfDay":true},"thu":{"working":false},"fri":{"working":false},"sat":{"working":false},"sun":{"working":false}}}')
check "create a valid custom shift" 201 "$CODE"
NEW_SHIFT_ID=$(node -e "console.log(require('/tmp/r.json').shift.id)")

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/shifts -H "$AUTH" -H "Content-Type: application/json" -d '{"name":"Bad Shift"}')
check "reject shift with missing days object" 400 "$CODE"

# Assign an employee to the new shift
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X PUT $BASE/api/employees/1 -H "$AUTH" -H "Content-Type: application/json" -d "{\"shiftId\":$NEW_SHIFT_ID}")
check "assign employee 1 to the new custom shift" 200 "$CODE"
ASSIGNED_SHIFT=$(node -e "console.log(require('/tmp/r.json').employee.shiftId)")
check "employee 1's shiftId actually updated" "$NEW_SHIFT_ID" "$ASSIGNED_SHIFT"

CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" $BASE/api/employees -H "$AUTH")
SHIFT_NAME_SHOWN=$(node -e "console.log(require('/tmp/r.json').employees.find(e=>e.id===1).shiftName)")
check "employees list shows the assigned shift's name" "3-Day Test Shift" "$SHIFT_NAME_SHOWN"

# Can't delete a shift that's in use
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X DELETE $BASE/api/shifts/$NEW_SHIFT_ID -H "$AUTH")
check "cannot delete a shift still assigned to an employee" 400 "$CODE"

# Reassign back to shift 1, then delete succeeds
curl -s -X PUT $BASE/api/employees/1 -H "$AUTH" -H "Content-Type: application/json" -d '{"shiftId":1}' > /dev/null
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X DELETE $BASE/api/shifts/$NEW_SHIFT_ID -H "$AUTH")
check "delete succeeds once no employee is assigned to it" 204 "$CODE"

echo ""
echo "=== SHIFT-AWARE REAL PUNCH BEHAVIOR ==="
# Employee 4 (Sofia Larsen, seeded on Slot 2: Mon-Fri full, Sat half) — check shift assignment reflects in a live punch.
TODAY_DOW=$(node -e "console.log(new Date().getDay())")  # 0=Sun
CODE=$(curl -s -o /tmp/r.json -w "%{http_code}" -X POST $BASE/api/devices/1/punch -H "$AUTH" -H "Content-Type: application/json" -d '{"employeeId":4}')
check "punch for employee on Slot 2 succeeds" 200 "$CODE"
PUNCH_EXPECTED=$(node -e "console.log(require('/tmp/r.json').attendance.expectedMinutes)")
echo "  -> today (day $TODAY_DOW) expectedMinutes for Sofia (Slot 2) = $PUNCH_EXPECTED minutes"

kill $SERVER_PID 2>/dev/null || true

echo ""
if [ "$FAIL" = "0" ]; then
  echo "ALL TESTS PASSED"
else
  echo "SOME TESTS FAILED - see FAIL lines above"
fi
