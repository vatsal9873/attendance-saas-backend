const express = require('express');
const bcrypt = require('bcryptjs');
const { query } = require('../config/database');
const { generateToken, verifyToken } = require('../middleware/auth');

const router = express.Router();

// 1. Unified Login (SaaS SuperAdmin OR Tenant Owner / Admin / Manager / Viewer / Employee)
router.post('/login', async (req, res) => {
  const { email, password } = req.body;

  if (!email || !password) {
    return res.status(400).json({ error: 'Email and password are required.' });
  }

  try {
    const userRes = await query(
      `SELECT u.id, u.tenant_id, u.email, u.password_hash, u.name, u.role, u.title, u.is_active,
              t.name AS tenant_name, t.slug AS tenant_slug, t.status AS tenant_status, t.plan_tier
       FROM users u
       LEFT JOIN tenants t ON u.tenant_id = t.id
       WHERE LOWER(u.email) = LOWER($1)`,
      [email.trim()]
    );

    if (userRes.rows.length === 0) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const user = userRes.rows[0];

    if (!user.is_active) {
      return res.status(403).json({ error: 'This user account has been deactivated.' });
    }

    if (user.tenant_id && user.tenant_status === 'suspended') {
      return res.status(403).json({ error: 'Your company organization account is currently suspended.' });
    }

    const passwordMatch = await bcrypt.compare(password, user.password_hash);
    if (!passwordMatch) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const token = generateToken(user);

    res.json({
      token,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        title: user.title,
        tenantId: user.tenant_id,
        tenantName: user.tenant_name || 'SaaS Global',
        tenantSlug: user.tenant_slug || null,
        planTier: user.plan_tier || 'n/a'
      }
    });
  } catch (err) {
    console.error('[Login Error]', err);
    res.status(500).json({ error: 'An unexpected error occurred during login.' });
  }
});

// 2. SaaS Tenant Registration / Onboarding
router.post('/register-tenant', async (req, res) => {
  const { companyName, slug, ownerName, email, password } = req.body;

  if (!companyName || !ownerName || !email || !password) {
    return res.status(400).json({ error: 'Company name, owner name, email, and password are required.' });
  }

  const cleanSlug = (slug || companyName.toLowerCase().replace(/[^a-z0-9]/g, '-')).substring(0, 64);

  try {
    // Check if email already registered
    const existingUser = await query('SELECT id FROM users WHERE LOWER(email) = LOWER($1)', [email.trim()]);
    if (existingUser.rows.length > 0) {
      return res.status(400).json({ error: 'A user with this email address already exists.' });
    }

    // Check slug uniqueness
    const existingSlug = await query('SELECT id FROM tenants WHERE slug = $1', [cleanSlug]);
    if (existingSlug.rows.length > 0) {
      return res.status(400).json({ error: 'Organization identifier/slug already taken. Please choose another.' });
    }

    const passwordHash = await bcrypt.hash(password, 10);

    // Create Tenant
    const tenantRes = await query(
      `INSERT INTO tenants (slug, name, plan_tier, status, max_employees, max_devices, billing_email)
       VALUES ($1, $2, 'free', 'trial', 25, 2, $3)
       RETURNING *`,
      [cleanSlug, companyName, email]
    );
    const newTenant = tenantRes.rows[0];

    // Create Subscription
    await query(
      `INSERT INTO subscriptions (tenant_id, plan_tier, status, billing_cycle, amount, currency, current_period_end)
       VALUES ($1, 'free', 'trialing', 'monthly', 0.00, 'INR', NOW() + INTERVAL '14 days')`,
      [newTenant.id]
    );

    // Create Tenant Owner User
    const userRes = await query(
      `INSERT INTO users (tenant_id, email, password_hash, name, role, title)
       VALUES ($1, $2, $3, $4, 'owner', 'Company Admin')
       RETURNING id, tenant_id, email, name, role, title`,
      [newTenant.id, email.trim(), passwordHash, ownerName]
    );
    const newUser = userRes.rows[0];

    // Seed default Shift
    const defaultSchedule = {
      mon: { working: true, start: '09:00', end: '18:00', isHalfDay: false },
      tue: { working: true, start: '09:00', end: '18:00', isHalfDay: false },
      wed: { working: true, start: '09:00', end: '18:00', isHalfDay: false },
      thu: { working: true, start: '09:00', end: '18:00', isHalfDay: false },
      fri: { working: true, start: '09:00', end: '18:00', isHalfDay: false },
      sat: { working: true, start: '09:00', end: '18:00', isHalfDay: false },
      sun: { working: false }
    };
    await query(
      `INSERT INTO shifts (tenant_id, name, grace_period_minutes, schedule)
       VALUES ($1, 'Default General Shift (09:00 - 18:00)', 10, $2)`,
      [newTenant.id, JSON.stringify(defaultSchedule)]
    );

    const token = generateToken(newUser);

    res.status(201).json({
      message: 'Tenant registered successfully.',
      token,
      tenant: newTenant,
      user: newUser
    });
  } catch (err) {
    console.error('[Register Tenant Error]', err);
    res.status(500).json({ error: 'Failed to create organization account.' });
  }
});

// 3. Get Current User Profile & Tenant Info
router.get('/me', verifyToken, async (req, res) => {
  try {
    const userRes = await query(
      `SELECT u.id, u.tenant_id, u.email, u.name, u.role, u.title,
              t.name AS tenant_name, t.slug AS tenant_slug, t.plan_tier, t.status AS tenant_status,
              t.max_employees, t.max_devices
       FROM users u
       LEFT JOIN tenants t ON u.tenant_id = t.id
       WHERE u.id = $1`,
      [req.user.id]
    );

    if (userRes.rows.length === 0) {
      return res.status(404).json({ error: 'User not found.' });
    }

    res.json(userRes.rows[0]);
  } catch (err) {
    console.error('[Get /me Error]', err);
    res.status(500).json({ error: 'Failed to fetch user profile.' });
  }
});

module.exports = router;
