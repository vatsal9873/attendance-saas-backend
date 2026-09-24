const express = require('express');
const { query } = require('../config/database');
const { verifyToken, requireRoles } = require('../middleware/auth');
const { tenantContext } = require('../middleware/tenant_context');
const { audit } = require('../services/audit_service');

const router = express.Router();
router.use(verifyToken, tenantContext);

const RULES = [
  { key:'holiday', name:'Holiday Policy', icon:'event', description:'Weekly off, paid holidays and public holiday handling.', fields:[
    ['weeklyOff','Weekly off days','multiselect',['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday']],
    ['paidHolidays','Paid public holidays','number',null],
    ['sandwichRule','Sandwich rule','select',['Off','On']]
  ]},
  { key:'management', name:'Management Policy', icon:'admin_panel_settings', description:'Management-level employee rules and salary handling.', fields:[
    ['managementNoDeduction','No salary deduction for management','toggle'],
    ['managementAttendanceRequired','Attendance required for management','toggle']
  ]},
  { key:'break', name:'Break Policy', icon:'free_breakfast', description:'Break duration, multiple breaks and excess-break deductions.', fields:[
    ['breakMinutes','Included break minutes per day','number'],
    ['multipleBreaks','Allow multiple breaks','toggle'],
    ['excessBreakDeduction','Deduct excess break time','toggle']
  ]},
  { key:'lateFine', name:'Hourly Pay / Late Coming / Early Going Fine', icon:'schedule', description:'Rules for late arrivals, early departures and time-based deductions.', fields:[
    ['lateGraceMinutes','Late grace period (minutes)','number'],
    ['lateFinePerHour','Late fine per hour (₹)','number'],
    ['earlyFinePerHour','Early-going fine per hour (₹)','number'],
    ['roundingMinutes','Time rounding (minutes)','number']
  ]},
  { key:'basic', name:'Basic Policy', icon:'rule', description:'Half-day, absent and attendance time-rounding rules.', fields:[
    ['halfDayAfterMinutes','Half day after (effective minutes)','number'],
    ['absentAfterMinutes','Absent after (effective minutes)','number'],
    ['roundAttendance','Round attendance time','toggle']
  ]},
  { key:'overtime', name:'Overtime Policy', icon:'more_time', description:'Overtime eligibility, maximum hours and interval rules.', fields:[
    ['enabled','Enable overtime','toggle'],
    ['afterMinutes','Overtime starts after (minutes)','number'],
    ['maxHours','Maximum overtime hours/day','number'],
    ['rateMultiplier','Overtime pay multiplier','number']
  ]},
  { key:'leave', name:'Leave Policy', icon:'event_busy', description:'Rules for leave without request, rejected requests and deductions.', fields:[
    ['deductWithoutRequest','Deduct leave without an approved request','toggle'],
    ['deductRejectedRequest','Deduct leave when request is rejected','toggle'],
    ['allowNegativeBalance','Allow negative leave balance','toggle']
  ]},
  { key:'compliance', name:'Compliance Policy', icon:'verified_user', description:'Company compliance and payroll-related controls.', fields:[
    ['pfEnabled','PF enabled','toggle'],
    ['esiEnabled','ESI enabled','toggle'],
    ['ptEnabled','Professional tax enabled','toggle']
  ]},
  { key:'bonus', name:'Bonus Policy', icon:'payments', description:'Daily and monthly bonus rules.', fields:[
    ['dailyBonus','Daily bonus (₹)','number'],
    ['monthlyBonus','Monthly bonus (₹)','number'],
    ['attendanceBonusRequired','Require full attendance','toggle']
  ]},
  { key:'marketWeek', name:'Market Week Day Policy', icon:'calendar_view_week', description:'Company working days and market week settings.', fields:[
    ['workingDays','Working days/week','number'],
    ['weekStart','Week starts on','select',['Sunday','Monday','Saturday']],
    ['saturdayWorking','Saturday working','select',['Every Saturday','Alternate Saturday','Off']]
  ]},
  { key:'roster', name:'Roster / Shift Policy', icon:'calendar_month', description:'Shift rotation and roster rules.', fields:[
    ['rotation','Shift rotation','select',['None','Weekly','15 Days','Monthly']],
    ['autoAssign','Auto assign roster','toggle'],
    ['advanceDays','Publish roster this many days ahead','number']
  ]}
];

const defaults = {
  holiday:{weeklyOff:['Sunday'],paidHolidays:12,sandwichRule:'Off'},
  management:{managementNoDeduction:false,managementAttendanceRequired:true},
  break:{breakMinutes:60,multipleBreaks:true,excessBreakDeduction:true},
  lateFine:{lateGraceMinutes:10,lateFinePerHour:0,earlyFinePerHour:0,roundingMinutes:15},
  basic:{halfDayAfterMinutes:240,absentAfterMinutes:120,roundAttendance:false},
  overtime:{enabled:true,afterMinutes:480,maxHours:4,rateMultiplier:1.5},
  leave:{deductWithoutRequest:false,deductRejectedRequest:false,allowNegativeBalance:false},
  compliance:{pfEnabled:false,esiEnabled:false,ptEnabled:false},
  bonus:{dailyBonus:0,monthlyBonus:0,attendanceBonusRequired:false},
  marketWeek:{workingDays:6,weekStart:'Monday',saturdayWorking:'Every Saturday'},
  roster:{rotation:'None',autoAssign:false,advanceDays:7}
};

router.get('/', async (req,res)=>{
  try{
    const rows=(await query('SELECT * FROM company_rules WHERE tenant_id=$1 ORDER BY rule_key',[req.tenantId])).rows;
    const byKey=new Map(rows.map(r=>[r.rule_key,r]));
    const rules=RULES.map(def=>({
      key:def.key,name:def.name,icon:def.icon,description:def.description,
      fields:def.fields.map(([key,label,type,options])=>({key,label,type,options})),
      enabled:byKey.has(def.key)?byKey.get(def.key).enabled:true,
      settings:{...defaults[def.key],...(byKey.get(def.key)?.settings||{})}
    }));
    res.json({rules});
  }catch(e){console.error('[Rules List Error]',e);res.status(500).json({error:'Failed to load rules.'});}
});

router.put('/:key', requireRoles('owner'), async (req,res,next)=>{
  if (req.params.key === 'shift-policies') return next();
  const def=RULES.find(x=>x.key===req.params.key);
  if(!def)return res.status(404).json({error:'Rule not found.'});
  const settings=req.body?.settings && typeof req.body.settings==='object' ? req.body.settings : {};
  const allowed=Object.fromEntries(def.fields.map(x=>[x[0],true]));
  const clean={};
  for(const [k,v] of Object.entries(settings)) if(allowed[k]) clean[k]=v;
  const enabled=req.body?.enabled===undefined?true:Boolean(req.body.enabled);
  try{
    const r=await query(`INSERT INTO company_rules(tenant_id,rule_key,rule_name,description,enabled,settings)
      VALUES($1,$2,$3,$4,$5,$6::jsonb)
      ON CONFLICT(tenant_id,rule_key) DO UPDATE SET rule_name=EXCLUDED.rule_name,description=EXCLUDED.description,enabled=EXCLUDED.enabled,settings=EXCLUDED.settings,updated_at=NOW()
      RETURNING *`,[req.tenantId,def.key,def.name,def.description,enabled,JSON.stringify(clean)]);
    await audit({tenantId:req.tenantId,userId:req.user.id,action:'rule.updated',entityType:'company_rule',entityId:r.rows[0].id,metadata:{ruleKey:def.key},ipAddress:req.ip});
    res.json({rule:{key:def.key,name:def.name,enabled:r.rows[0].enabled,settings:r.rows[0].settings}});
  }catch(e){console.error('[Rule Update Error]',e);res.status(500).json({error:'Failed to save rule.'});}
});

module.exports=router;