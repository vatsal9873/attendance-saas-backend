const express=require('express');
const {query}=require('../config/database');
const {verifyToken,requireRoles}=require('../middleware/auth');
const {tenantContext}=require('../middleware/tenant_context');
const {audit}=require('../services/audit_service');
const {assertPayrollMonthUnlocked}=require('../services/payroll_lock_service');
const router=express.Router();
router.use(verifyToken,tenantContext);

const RULES=[
 {key:'attendance',name:'Attendance Policy',icon:'schedule',description:'Late, early-leave, half-day, missing-punch and correction rules.',fields:[
  ['lateGraceMinutes','Late grace period (minutes)','number'],['earlyLeaveGraceMinutes','Early-leave grace period (minutes)','number'],
  ['halfDayAfterMinutes','Half day after (effective minutes)','number'],['absentAfterMinutes','Absent threshold (effective minutes, 0 = no threshold)','number'],
  ['missingPunchAction','Missing-punch handling','select',['exception','manual_correction_required']],
  ['missingPunchDeduction','Deduct incomplete/missing punch before correction','toggle'],['correctionRequireReason','Require correction reason','toggle'],['effectiveFrom','Rule effective from','date']
 ]},
 {key:'overtime',name:'Overtime Policy',icon:'more_time',description:'Configure overtime eligibility, approval, rate, rounding and daily limits.',fields:[
  ['enabled','Enable overtime','toggle'],['rateMultiplier','Normal overtime pay multiplier','number'],
  ['weeklyOffMultiplier','Weekly-off overtime multiplier','number'],['holidayMultiplier','Holiday overtime multiplier','number'],
  ['minimumMinutes','Minimum overtime minutes','number'],['roundingMinutes','Round overtime to minutes','number'],
  ['maximumMinutesPerDay','Maximum overtime per day (minutes, 0 = unlimited)','number'],
  ['normalDay','Overtime on normal working days','toggle'],['weeklyOff','Overtime on weekly-off days','toggle'],['holiday','Overtime on holidays','toggle'],
  ['requiresApproval','Overtime requires approval','toggle'],['autoApprove','Automatically approve eligible overtime','toggle'],['effectiveFrom','Rule effective from','date']
 ]},
 {key:'salary',name:'Salary & Payroll Policy',icon:'payments',description:'Configure salary-day basis, deductions, rounding and payroll treatment.',fields:[
  ['salaryBasis','Salary calculation basis','select',['scheduled_days','fixed_days','calendar_days']],['fixedDays','Fixed salary days when selected','number'],
  ['hoursPerDay','Base hours/day (0 = use Shift hours)','number'],['halfDayDeductionUnits','Half-day deduction units','number'],
  ['unpaidLeaveDeduction','Deduct unpaid leave','toggle'],['absenceDeduction','Deduct absence','toggle'],['halfDayDeduction','Deduct half day','toggle'],
  ['finalRounding','Final salary rounding','select',['1','5','10','0']],['effectiveFrom','Rule effective from','date']
 ]},
 {key:'break',name:'Break Policy',icon:'free_breakfast',description:'Included breaks, multiple breaks, excess-break treatment and open-break handling.',fields:[
  ['breakMinutes','Included break minutes per day','number'],['multipleBreaks','Allow multiple breaks','toggle'],
  ['excessBreakAction','Excess break handling','select',['deduct','record_only']],['openBreakAction','Open break handling','select',['exception','auto_close_at_shift_end']],
  ['correctionRequireReason','Require reason for break correction','toggle'],['effectiveFrom','Rule effective from','date']
 ]},
 {key:'compliance',name:'Compliance Policy',icon:'verified_user',description:'Owner-configured statutory deduction rules and employer contributions.',fields:[
  ['pfEnabled','PF enabled','toggle'],['pfEmployeeRate','PF employee rate (%)','number'],['pfEmployerRate','PF employer rate (%)','number'],['pfBasePercent','PF salary base (%)','number'],
  ['esiEnabled','ESI enabled','toggle'],['esiEmployeeRate','ESI employee rate (%)','number'],['esiEmployerRate','ESI employer rate (%)','number'],['esiBasePercent','ESI salary base (%)','number'],
  ['ptEnabled','Professional tax enabled','toggle'],['ptFixedAmount','Professional tax fixed amount','number'],
  ['tdsEnabled','Tax withholding enabled','toggle'],['tdsMode','Tax withholding mode','select',['percent','fixed']],['tdsRate','Tax withholding rate (%)','number'],['tdsFixedAmount','Tax withholding fixed amount','number'],
  ['effectiveFrom','Rule effective from','date']
 ]},
];
const defaults={
 attendance:{lateGraceMinutes:10,earlyLeaveGraceMinutes:10,halfDayAfterMinutes:240,absentAfterMinutes:0,missingPunchAction:'exception',missingPunchDeduction:true,correctionRequireReason:true,effectiveFrom:new Date().toISOString().slice(0,10)},
 overtime:{enabled:true,rateMultiplier:1.5,weeklyOffMultiplier:1.5,holidayMultiplier:2,minimumMinutes:15,roundingMinutes:15,maximumMinutesPerDay:240,normalDay:true,weeklyOff:true,holiday:true,requiresApproval:false,autoApprove:true,effectiveFrom:new Date().toISOString().slice(0,10)},
 salary:{salaryBasis:'scheduled_days',fixedDays:26,hoursPerDay:0,halfDayDeductionUnits:0.5,unpaidLeaveDeduction:true,absenceDeduction:true,halfDayDeduction:true,finalRounding:'1',effectiveFrom:new Date().toISOString().slice(0,10)},
 break:{breakMinutes:60,multipleBreaks:true,excessBreakAction:'deduct',openBreakAction:'exception',correctionRequireReason:true,effectiveFrom:new Date().toISOString().slice(0,10)},
 compliance:{pfEnabled:false,pfEmployeeRate:0,pfEmployerRate:0,pfBasePercent:100,esiEnabled:false,esiEmployeeRate:0,esiEmployerRate:0,esiBasePercent:100,ptEnabled:false,ptFixedAmount:0,tdsEnabled:false,tdsMode:'percent',tdsRate:0,tdsFixedAmount:0,effectiveFrom:new Date().toISOString().slice(0,10)}
};
function cleanRule(def,body){const settings=body?.settings&&typeof body.settings==='object'?body.settings:{};const allowed=new Map(def.fields.map(x=>[x[0],x[2]]));const clean={};for(const [k,t] of allowed){if(settings[k]===undefined)continue;if(t==='toggle')clean[k]=Boolean(settings[k]);else if(t==='number')clean[k]=Math.max(0,Number(settings[k])||0);else if(t==='date'){if(!/^\d{4}-\d{2}-\d{2}$/.test(String(settings[k]||'')))throw new Error('Invalid effective date.');clean[k]=String(settings[k])}else clean[k]=String(settings[k])}return clean}
router.get('/',async(req,res)=>{try{const rows=(await query('SELECT * FROM company_rules WHERE tenant_id=$1 ORDER BY rule_key',[req.tenantId])).rows;const byKey=new Map(rows.map(r=>[r.rule_key,r]));const rules=RULES.map(d=>({key:d.key,name:d.name,icon:d.icon,description:d.description,fields:d.fields.map(([key,label,type,options])=>({key,label,type,options})),enabled:byKey.has(d.key)?byKey.get(d.key).enabled:true,settings:{...defaults[d.key],...(byKey.get(d.key)?.settings||{})}}));const shiftPolicies=(await query('SELECT id,name,schedule AS days,grace_period_minutes,created_at,updated_at FROM shifts WHERE tenant_id=$1 ORDER BY created_at ASC',[req.tenantId])).rows;const holidays=(await query('SELECT h.id,h.holiday_date,h.name,h.paid,h.overtime_enabled,h.branch_id,b.name AS branch_name FROM company_holidays h LEFT JOIN branches b ON b.id=h.branch_id WHERE h.tenant_id=$1 ORDER BY h.holiday_date ASC',[req.tenantId])).rows;res.json({rules,shiftPolicies,holidays})}catch(e){console.error('[Rules List Error]',e);res.status(500).json({error:'Failed to load rules.'})}});
router.put('/:key',requireRoles('owner'),async(req,res,next)=>{
  if(req.params.key==='shift-policies')return next();
  const def=RULES.find(x=>x.key===req.params.key);
  if(!def)return res.status(404).json({error:'Rule not found.'});
  try{
    const clean=cleanRule(def,req.body);
    const enabled=req.body?.enabled===undefined?true:Boolean(req.body.enabled);
    const today=new Date().toISOString().slice(0,10);
    const effectiveFrom=clean.effectiveFrom||today;
    const currentRes=await query('SELECT * FROM company_rules WHERE tenant_id=$1 AND rule_key=$2 LIMIT 1',[req.tenantId,def.key]);
    let current=currentRes.rows[0]||null;
    const versionRes=await query('SELECT COALESCE(MAX(version_no),0)::int AS v FROM company_rule_versions WHERE tenant_id=$1 AND rule_key=$2',[req.tenantId,def.key]);
    let versionNo=Number(versionRes.rows[0].v||0);

    if(current && versionNo===0){
      const previousSettings=typeof current.settings==='string'?JSON.parse(current.settings):(current.settings||{});
      await query(
        'INSERT INTO company_rule_versions(tenant_id,rule_key,version_no,enabled,settings,effective_from,changed_by,reason) VALUES($1,$2,1,$3,$4::jsonb,$5::date,NULL,$6)',
        [req.tenantId,def.key,current.enabled,JSON.stringify(previousSettings),current.created_at?new Date(current.created_at).toISOString().slice(0,10):'2000-01-01','Initial historical snapshot']
      );
      versionNo=1;
    }

    if(effectiveFrom<=today || !current){
      const currentSettings=effectiveFrom<=today?clean:(defaults[def.key]||{});
      const currentEnabled=effectiveFrom<=today?enabled:true;
      const r=await query(
        `INSERT INTO company_rules(tenant_id,rule_key,rule_name,description,enabled,settings)
         VALUES($1,$2,$3,$4,$5,$6::jsonb)
         ON CONFLICT(tenant_id,rule_key) DO UPDATE SET rule_name=EXCLUDED.rule_name,description=EXCLUDED.description,enabled=EXCLUDED.enabled,settings=EXCLUDED.settings,updated_at=NOW()
         RETURNING *`,
        [req.tenantId,def.key,def.name,def.description,currentEnabled,JSON.stringify(currentSettings)]
      );
      current=r.rows[0];
    }

    versionNo+=1;
    await query(
      `INSERT INTO company_rule_versions(tenant_id,rule_key,version_no,enabled,settings,effective_from,changed_by,reason)
       VALUES($1,$2,$3,$4,$5::jsonb,$6::date,$7,$8)`,
      [req.tenantId,def.key,versionNo,enabled,JSON.stringify(clean),effectiveFrom,req.user.id,String(req.body?.reason||'Policy updated').slice(0,500)]
    );

    await audit({
      tenantId:req.tenantId,userId:req.user.id,action:'rule.updated',entityType:'company_rule',entityId:current?.id||null,
      metadata:{ruleKey:def.key,versionNo,effectiveFrom,scheduled:effectiveFrom>today},ipAddress:req.ip
    });
    res.json({
      rule:{key:def.key,name:def.name,enabled:current?.enabled??enabled,settings:current?.settings||clean},
      scheduled:effectiveFrom>today,effectiveFrom,
      payrollEffectiveFromMonth:effectiveFrom.slice(8,10)==='01'?effectiveFrom.slice(0,7):(Number(effectiveFrom.slice(5,7))===12?String(Number(effectiveFrom.slice(0,4))+1)+'-01':effectiveFrom.slice(0,4)+'-'+String(Number(effectiveFrom.slice(5,7))+1).padStart(2,'0')),
      payrollEffectiveWarning:effectiveFrom.slice(8,10)==='01'?null:'Payroll uses the rule version effective on the first day of a month. This mid-month change first applies to payroll month '+(Number(effectiveFrom.slice(5,7))===12?String(Number(effectiveFrom.slice(0,4))+1)+'-01':effectiveFrom.slice(0,4)+'-'+String(Number(effectiveFrom.slice(5,7))+1).padStart(2,'0'))+'.'
    });
  }catch(e){
    console.error('[Rule Update Error]',e);
    res.status(500).json({error:'Failed to save rule.'});
  }
});
function validateDays(days){if(!days||typeof days!=='object'||Array.isArray(days))return 'Shift schedule is required.';const keys=['mon','tue','wed','thu','fri','sat','sun'];let working=0;for(const k of keys){const c=days[k]||{working:false};if(!c.working)continue;working++;if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(c.start||''))||!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(c.end||'')))return k+' needs valid HH:MM times.';if(c.start===c.end)return k+' start and end cannot be the same.';if(c.offWeeks!==undefined&&(!Array.isArray(c.offWeeks)||c.offWeeks.some(v=>![1,2,3,4].includes(Number(v)))))return k+' off weeks must be 1-4.'}return working?'': 'At least one working day is required.'}
router.post('/shift-policies',requireRoles('owner'),async(req,res)=>{const name=String(req.body?.name||'').trim(),days=req.body?.days,grace=Number(req.body?.gracePeriodMinutes??10);if(!name)return res.status(400).json({error:'Shift Policy name is required.'});const err=validateDays(days);if(err)return res.status(400).json({error:err});if(!Number.isInteger(grace)||grace<0||grace>240)return res.status(400).json({error:'Grace period must be between 0 and 240 minutes.'});try{const d=await query('SELECT id FROM shifts WHERE tenant_id=$1 AND LOWER(name)=LOWER($2) LIMIT 1',[req.tenantId,name]);if(d.rows.length)return res.status(409).json({error:'A Shift Policy with this name already exists.'});const r=await query('INSERT INTO shifts(tenant_id,name,grace_period_minutes,schedule) VALUES($1,$2,$3,$4) RETURNING id,name,schedule AS days,grace_period_minutes',[req.tenantId,name,grace,JSON.stringify(days)]);await audit({tenantId:req.tenantId,userId:req.user.id,action:'shift_policy.created',entityType:'shift',entityId:r.rows[0].id,metadata:{name},ipAddress:req.ip});res.status(201).json({shiftPolicy:r.rows[0]})}catch(e){console.error('[Shift Policy Create Error]',e);res.status(500).json({error:'Failed to create Shift Policy.'})}});
router.put('/shift-policies/:id',requireRoles('owner'),async(req,res)=>{const name=req.body?.name===undefined?null:String(req.body.name).trim(),days=req.body?.days,grace=req.body?.gracePeriodMinutes===undefined?null:Number(req.body.gracePeriodMinutes);if(name!==null&&!name)return res.status(400).json({error:'Shift name cannot be empty.'});if(days){const err=validateDays(days);if(err)return res.status(400).json({error:err})}if(grace!==null&&(!Number.isInteger(grace)||grace<0||grace>240))return res.status(400).json({error:'Grace period must be between 0 and 240 minutes.'});try{if(name){const d=await query('SELECT id FROM shifts WHERE tenant_id=$1 AND LOWER(name)=LOWER($2) AND id<>$3 LIMIT 1',[req.tenantId,name,req.params.id]);if(d.rows.length)return res.status(409).json({error:'A Shift Policy with this name already exists.'})}const r=await query('UPDATE shifts SET name=COALESCE($1,name),grace_period_minutes=COALESCE($2,grace_period_minutes),schedule=COALESCE($3,schedule),updated_at=NOW() WHERE id=$4 AND tenant_id=$5 RETURNING id,name,schedule AS days,grace_period_minutes',[name,grace,days?JSON.stringify(days):null,req.params.id,req.tenantId]);if(!r.rows.length)return res.status(404).json({error:'Shift Policy not found.'});await audit({tenantId:req.tenantId,userId:req.user.id,action:'shift_policy.updated',entityType:'shift',entityId:req.params.id,metadata:{name,daysChanged:Boolean(days)},ipAddress:req.ip});res.json({shiftPolicy:r.rows[0]})}catch(e){console.error('[Shift Policy Update Error]',e);res.status(500).json({error:'Failed to update Shift Policy.'})}});
router.delete('/shift-policies/:id',requireRoles('owner'),async(req,res)=>{try{const u=await query('SELECT COUNT(*)::int AS count FROM employees WHERE tenant_id=$1 AND shift_id=$2',[req.tenantId,req.params.id]);if(Number(u.rows[0].count)>0)return res.status(400).json({error:String(u.rows[0].count)+' employee(s) are assigned to this Shift Policy. Reassign them first.'});const r=await query('DELETE FROM shifts WHERE tenant_id=$1 AND id=$2 RETURNING id',[req.tenantId,req.params.id]);if(!r.rows.length)return res.status(404).json({error:'Shift Policy not found.'});await audit({tenantId:req.tenantId,userId:req.user.id,action:'shift_policy.deleted',entityType:'shift',entityId:req.params.id,metadata:{},ipAddress:req.ip});res.status(204).end()}catch(e){console.error('[Shift Policy Delete Error]',e);res.status(500).json({error:'Failed to delete Shift Policy.'})}});
router.post('/holidays',requireRoles('owner'),async(req,res)=>{const date=String(req.body?.holidayDate||'').trim(),name=String(req.body?.name||'').trim();if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!name)return res.status(400).json({error:'Valid holiday date and name are required.'});const paid=req.body?.paid===undefined?true:Boolean(req.body.paid),ot=req.body?.overtimeEnabled===undefined?true:Boolean(req.body.overtimeEnabled),branch=req.body?.branchId||null;try{await assertPayrollMonthUnlocked(req.tenantId,date);const r=await query('INSERT INTO company_holidays(tenant_id,holiday_date,name,paid,overtime_enabled,branch_id,created_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *',[req.tenantId,date,name,paid,ot,branch,req.user.id]);await audit({tenantId:req.tenantId,userId:req.user.id,action:'holiday.created',entityType:'company_holiday',entityId:r.rows[0].id,metadata:{holidayDate:date,name,paid,overtimeEnabled:ot,branchId:branch},ipAddress:req.ip});res.status(201).json({holiday:r.rows[0]})}catch(e){if(e.code==='23505')return res.status(409).json({error:'A holiday already exists for this date and branch.'});res.status(e.statusCode||500).json({error:e.message||'Failed to create holiday.'})}});
router.put('/holidays/:id',requireRoles('owner'),async(req,res)=>{const date=req.body?.holidayDate===undefined?null:String(req.body.holidayDate),name=req.body?.name===undefined?null:String(req.body.name).trim(),paid=req.body?.paid===undefined?null:Boolean(req.body.paid),ot=req.body?.overtimeEnabled===undefined?null:Boolean(req.body.overtimeEnabled);try{const before=await query('SELECT holiday_date FROM company_holidays WHERE id=$1 AND tenant_id=$2',[req.params.id,req.tenantId]);if(!before.rows.length)return res.status(404).json({error:'Holiday not found.'});await assertPayrollMonthUnlocked(req.tenantId,before.rows[0].holiday_date);if(date)await assertPayrollMonthUnlocked(req.tenantId,date);const r=await query('UPDATE company_holidays SET holiday_date=COALESCE($1,holiday_date),name=COALESCE($2,name),paid=COALESCE($3,paid),overtime_enabled=COALESCE($4,overtime_enabled),updated_at=NOW() WHERE id=$5 AND tenant_id=$6 RETURNING *',[date,name,paid,ot,req.params.id,req.tenantId]);if(!r.rows.length)return res.status(404).json({error:'Holiday not found.'});res.json({holiday:r.rows[0]})}catch(e){if(e.code==='23505')return res.status(409).json({error:'A holiday already exists for this date and branch.'});res.status(e.statusCode||500).json({error:e.message||'Failed to update holiday.'})}});
router.delete('/holidays/:id',requireRoles('owner'),async(req,res)=>{try{const before=await query('SELECT holiday_date FROM company_holidays WHERE id=$1 AND tenant_id=$2',[req.params.id,req.tenantId]);if(!before.rows.length)return res.status(404).json({error:'Holiday not found.'});await assertPayrollMonthUnlocked(req.tenantId,before.rows[0].holiday_date);const r=await query('DELETE FROM company_holidays WHERE id=$1 AND tenant_id=$2 RETURNING id',[req.params.id,req.tenantId]);if(!r.rows.length)return res.status(404).json({error:'Holiday not found.'});res.status(204).end()}catch(e){res.status(e.statusCode||500).json({error:e.message||'Failed to delete holiday.'})}});
module.exports=router;