const assert = require('assert');
process.env.JWT_SECRET ||= 'phase3-test-secret';
const { evaluateDayAttendance } = require('../server/services/attendance_service');

const shift = { grace_period_minutes: 10, schedule: {
  mon:{working:true,start:'09:00',end:'18:00'}, tue:{working:true,start:'09:00',end:'18:00'},
  wed:{working:true,start:'09:00',end:'18:00'}, thu:{working:true,start:'09:00',end:'18:00'},
  fri:{working:true,start:'09:00',end:'18:00'}, sat:{working:false}, sun:{working:false}
}};
let r=evaluateDayAttendance(shift,[], '2026-09-14'); assert.equal(r.status,'Absent'); assert.equal(r.expectedMinutes,540);
r=evaluateDayAttendance(shift,[{punch_time:'2026-09-14T03:40:00.000Z'},{punch_time:'2026-09-14T12:30:00.000Z'}],'2026-09-14'); assert.equal(r.status,'Present'); assert.equal(r.effectiveMinutes,530);
const overnight={grace_period_minutes:10,schedule:{mon:{working:true,start:'22:00',end:'06:00'}}};
r=evaluateDayAttendance(overnight,[{punch_time:'2026-09-14T16:30:00.000Z'},{punch_time:'2026-09-15T01:00:00.000Z'}],'2026-09-14'); assert.equal(r.expectedMinutes,480); assert.equal(r.lastOut,'2026-09-15T01:00:00.000Z');
console.log('Phase 3 payroll/leave/attendance regression checks passed.');
