  const demoUserPassword = await bcrypt.hash('demo1234', 10);
  await query(`INSERT INTO users (tenant_id,email,password_hash,name,role,title) VALUES ($1,'elena@workforceclarity.demo',$2,'Elena Vasquez','owner','Operations Director')`, [acme.id, demoUserPassword]);
  await query(`INSERT INTO users (tenant_id,email,password_hash,name,role,title) VALUES ($1,'arjun@workforceclarity.demo',$2,'Arjun Mehta','manager','HR Manager')`, [acme.id, demoUserPassword]);

  const shift1 = { mon:{working:true,start:'09:00',end:'18:00',isHalfDay:false}, tue:{working:true,start:'09:00',end:'18:00',isHalfDay:false}, wed:{working:true,start:'09:00',end:'18:00',isHalfDay:false}, thu:{working:true,start:'09:00',end:'18:00',isHalfDay:false}, fri:{working:true,start:'09:00',end:'18:00',isHalfDay:false}, sat:{working:true,start:'09:00',end:'18:00',isHalfDay:false}, sun:{working:false} };
  const shift1Res = await query(`INSERT INTO shifts (tenant_id,name,grace_period_minutes,schedule) VALUES ($1,'Slot 1 — Full Week (Mon–Sat, Sun Off)',10,$2) RETURNING id`, [acme.id, JSON.stringify(shift1)]);
  const shift1Id = shift1Res.rows[0].id;
  const shift2 = { ...shift1, sat:{working:true,start:'09:00',end:'13:00',isHalfDay:true} };
  const shift2Res = await query(`INSERT INTO shifts (tenant_id,name,grace_period_minutes,schedule) VALUES ($1,'Slot 2 — Mon–Fri Full, Sat Half-Day',10,$2) RETURNING id`, [acme.id, JSON.stringify(shift2)]);
  const shift2Id = shift2Res.rows[0].id;

  const acmeDeviceRawKey = 'acme_device_main_gate_secret_2026';
  const deviceRes = await query(`INSERT INTO devices (tenant_id,name,serial_number,device_type,api_key_hash,location,status)
    VALUES ($1,'Main Entrance Scanner','BIO-ACME-01','fingerprint',$2,'Bengaluru HQ - Gate 1','online') RETURNING id`, [acme.id, hashApiKey(acmeDeviceRawKey)]);
  const device1Id = deviceRes.rows[0].id;
  const defaultLeaveBalances = JSON.stringify({ sick: { total: 12, used: 0 }, casual: { total: 10, used: 0 }, paid: { total: 15, used: 0 } });
  const emp1Res = await query(`INSERT INTO employees (tenant_id,emp_code,name,email,phone,department,role,base_salary,shift_id,assigned_device_id,biometric_pin,status,leave_balances)
    VALUES ($1,'EMP-1001','Tejas Patel','tejas@acmetechnologies.demo','+91 98765 43210','Engineering','Senior Developer',85000.00,$2,$3,'1001','Active',$4) RETURNING id`, [acme.id, shift1Id, device1Id, defaultLeaveBalances]);
  const emp2Res = await query(`INSERT INTO employees (tenant_id,emp_code,name,email,phone,department,role,base_salary,shift_id,assigned_device_id,biometric_pin,status,leave_balances)
    VALUES ($1,'EMP-1002','Priya Sharma','priya@acmetechnologies.demo','+91 98765 43211','Human Resources','HR Lead',65000.00,$2,$3,'1002','Active',$4) RETURNING id`, [acme.id, shift2Id, device1Id, defaultLeaveBalances]);

  const globexRes = await query(`INSERT INTO tenants (slug,name,plan_tier,status,max_employees,max_devices,billing_email)
    VALUES ('globex','Globex International','starter','active',10,1,'contact@globex.demo') RETURNING id,slug,name`, []);
  const globex = globexRes.rows[0];
  await query(`INSERT INTO users (tenant_id,email,password_hash,name,role,title) VALUES ($1,'sarah@globex.demo',$2,'Sarah Connor','owner','Managing Director')`, [globex.id, demoUserPassword]);

  if (!superAdmin || !emp1Res.rows[0] || !emp2Res.rows[0]) throw new Error('Seed verification failed.');
  console.log('[Seed] SaaS Database seeded successfully!');
  return { superAdmin, acme, globex, deviceKey: acmeDeviceRawKey, deviceSerial: 'BIO-ACME-01' };
}

if (require.main === module) {
  migrate().then(seed).then(() => process.exit(0)).catch(err => { console.error('[Seed Error]', err); process.exit(1); });
}

module.exports = { seed, hashApiKey, assertDevelopmentSeedAllowed };