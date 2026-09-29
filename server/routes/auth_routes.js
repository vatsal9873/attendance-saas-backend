const express = require('express');
const bcrypt = require('bcryptjs');
const { query, getClient } = require('../config/database');
const { generateToken, verifyToken, SESSION_COOKIE } = require('../middleware/auth');
const { rateLimit } = require('../middleware/security');
const { audit } = require('../services/audit_service');

const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 10, keyPrefix: 'login' });
const DUMMY_HASH = '$2a$10$7EqJtq98hPqEX7fNZaFWoO5k6Q8rWvK7Yqz7X7o6g2hQf8e8gVq8u';
const MAX_PASSWORD_LENGTH = 128;
const router = express.Router();

function setSessionCookie(res, token) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict${secure}`);
}

function clearSessionCookie(res) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict${secure}`);
}

router.post('/register', loginLimiter, async (req, res) => {
  return res.status(403).json({ error: 'Public company registration is disabled. Please contact SalarySathi administration to receive your login.' });
  /*
  const { companyName, ownerName, email, password } = req.body || {};
  const cleanCompany = typeof companyName === 'string' ? companyName.trim() : '';
  const cleanOwner = typeof ownerName === 'string' ? ownerName.trim() : '';
  const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!cleanCompany || !cleanOwner || !cleanEmail || typeof password !== 'string') return res.status(400).json({ error: 'Company name, owner name, email, and password are required.' });
  if (cleanCompany.length > 255 || cleanOwner.length > 255) return res.status(400).json({ error: 'Company name and owner name must be 255 characters or fewer.' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) return res.status(400).json({ error: 'Please provide a valid email address.' });
  if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  if (password.length > MAX_PASSWORD_LENGTH) return res.status(400).json({ error: 'Password is too long.' });

  const slugBase = cleanCompany.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'company';
  const slug = `${slugBase}-${Date.now().toString(36).slice(-8)}`;
  const client = await getClient();
  try {
    await client.query('BEGIN');
    const existing = await client.query('SELECT id FROM users WHERE LOWER(email) = LOWER($1)', [cleanEmail]);
    if (existing.rows.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'A login with this email already exists.' });
    }

    const tenantRes = await client.query(
      `INSERT INTO tenants (slug, name, plan_tier, status, max_employees, max_devices, billing_email)
       VALUES ($1, $2, 'starter', 'active', 25, 2, $3)
       RETURNING id, name, slug, plan_tier`,
      [slug, cleanCompany, cleanEmail]
    );
    const tenant = tenantRes.rows[0];

    await client.query(
      `INSERT INTO subscriptions (tenant_id, plan_tier, status, billing_cycle, amount, currency, provider, current_period_start, current_period_end)
       VALUES ($1, 'starter', 'trialing', 'monthly', 0, 'INR', 'manual', NOW(), NOW() + INTERVAL '14 days')`,
      [tenant.id]
    );

    const passwordHash = await bcrypt.hash(password, 12);
    const userRes = await client.query(
      `INSERT INTO users (tenant_id, email, password_hash, name, role, title)
       VALUES ($1, $2, $3, $4, 'owner', 'Company Owner')
       RETURNING id, tenant_id, email, name, role, title`,
      [tenant.id, cleanEmail, passwordHash, cleanOwner]
    );

    const defaultPolicies = [
      ['Sick Leave', true, 12], ['Casual Leave', true, 10], ['Paid Leave', true, 15], ['Unpaid Leave', false, 0]
    ];
    for (const [name, paid, allowance] of defaultPolicies) {
      await client.query(
        `INSERT INTO leave_policies (tenant_id, name, paid, annual_allowance, requires_approval, deducts_balance, carry_forward, carry_forward_max, applicability, effective_from, is_active)
         VALUES ($1, $2, $3, $4, TRUE, $3, FALSE, 0, 'all', CURRENT_DATE, TRUE)`,
        [tenant.id, name, paid, allowance]
      );
    }

    await client.query('COMMIT');
    const user = userRes.rows[0];
    const token = generateToken({ ...user, tenantId: tenant.id, authVersion: 0 });
    setSessionCookie(res, token);
    await audit({ tenantId: tenant.id, userId: user.id, action: 'company.created', entityType: 'tenant', entityId: tenant.id, metadata: { ownerEmail: cleanEmail }, ipAddress: req.ip });
    res.status(201).json({ message: 'Company created successfully.', user: { ...user, role: 'Owner', tenantName: tenant.name, tenantSlug: tenant.slug, planTier: tenant.plan_tier } });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    if (err.code === '23505') return res.status(409).json({ error: 'A company or login with these details already exists.' });
    console.error('[Register Error]', err);
    res.status(500).json({ error: 'Failed to create company.' });
  } finally {
    client.release();
  }
});

  */
});

router.post('/login', loginLimiter, async (req, res) => {
  const { email, password } = req.body;
  if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) return res.status(400).json({ error: 'Email and password are required.' });
  if (password.length > MAX_PASSWORD_LENGTH) return res.status(400).json({ error: 'Password is too long.' });
  try {
    const userRes = await query(`SELECT u.id,u.tenant_id,u.email,u.password_hash,u.name,u.role,u.title,u.is_active,t.name AS tenant_name,t.slug AS tenant_slug,t.status AS tenant_status,t.plan_tier,u.auth_version FROM users u LEFT JOIN tenants t ON u.tenant_id=t.id WHERE LOWER(u.email)=LOWER($1)`, [email.trim()]);
    if (userRes.rows.length === 0) { await bcrypt.compare(password, DUMMY_HASH); return res.status(401).json({ error: 'Invalid email or password.' }); }
    const user=userRes.rows[0];
    if (!user.is_active) return res.status(403).json({ error: 'This user account has been deactivated.' });
    if (user.tenant_id && user.tenant_status === 'suspended') return res.status(403).json({ error: 'Your company organization account is currently suspended.' });
    if (!(await bcrypt.compare(password,user.password_hash))) return res.status(401).json({ error: 'Invalid email or password.' });
    const token=generateToken(user);
    setSessionCookie(res, token);
    await audit({tenantId:user.tenant_id,userId:user.id,action:'login.success',entityType:'user',entityId:user.id,metadata:{role:user.role},ipAddress:req.ip});
    const capitalize=s=>s?s.charAt(0).toUpperCase()+s.slice(1):s;
    res.json({token,user:{id:user.id,email:user.email,name:user.name,role:capitalize(user.role),title:user.title,tenantId:user.tenant_id,tenantName:user.tenant_name||'SaaS Global',tenantSlug:user.tenant_slug||null,planTier:user.plan_tier||'n/a'}});
  } catch(err){console.error('[Login Error]',err);res.status(500).json({error:'An unexpected error occurred during login.'});}
});

router.post('/logout', verifyToken, async (req,res)=>{
  try { await audit({tenantId:req.user.tenantId,userId:req.user.id,action:'logout',entityType:'user',entityId:req.user.id,ipAddress:req.ip}); }
  catch (err) { console.error('[Logout Audit Error]', err.message || err); }
  clearSessionCookie(res);
  res.status(204).send();
});

router.post('/change-password', verifyToken, async (req,res)=>{
  const {currentPassword,newPassword}=req.body||{};
  if(typeof currentPassword!=='string'||typeof newPassword!=='string')return res.status(400).json({error:'currentPassword and newPassword are required.'});
  if(newPassword.length<8)return res.status(400).json({error:'New password must be at least 8 characters.'});
  if(newPassword.length>MAX_PASSWORD_LENGTH)return res.status(400).json({error:'New password is too long.'});
  if(newPassword===currentPassword)return res.status(400).json({error:'New password must be different from the current password.'});
  try{const result=await query('SELECT password_hash FROM users WHERE id=$1 AND is_active=TRUE',[req.user.id]);if(!result.rows.length)return res.status(401).json({error:'User account is inactive.'});if(!(await bcrypt.compare(currentPassword,result.rows[0].password_hash)))return res.status(400).json({error:'Current password is incorrect.'});const hash=await bcrypt.hash(newPassword,12);await query('UPDATE users SET password_hash=$1,auth_version=auth_version+1,updated_at=NOW() WHERE id=$2',[hash,req.user.id]);await audit({tenantId:req.user.tenantId,userId:req.user.id,action:'password.changed',entityType:'user',entityId:req.user.id,ipAddress:req.ip});clearSessionCookie(res);res.json({message:'Password changed. Please sign in again on all devices.'});}catch(err){console.error('[Change Password Error]',err);res.status(500).json({error:'Failed to change password.'});}
});

router.get('/me',verifyToken,async(req,res)=>{try{const userRes=await query(`SELECT u.id,u.tenant_id,u.email,u.name,u.role,u.title,t.name AS tenant_name,t.slug AS tenant_slug,t.plan_tier,t.status AS tenant_status,t.max_employees,t.max_devices FROM users u LEFT JOIN tenants t ON u.tenant_id=t.id WHERE u.id=$1`,[req.user.id]);if(!userRes.rows.length)return res.status(404).json({error:'User not found.'});res.json({user:userRes.rows[0]});}catch(err){console.error('[Get /me Error]',err);res.status(500).json({error:'Failed to fetch user profile.'});}});
module.exports=router;
