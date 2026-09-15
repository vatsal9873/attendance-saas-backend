const PLAN_CATALOG = Object.freeze({
  free: { name: 'Free', monthlyPrice: 0, maxEmployees: 25, maxDevices: 2, features: ['Attendance', 'Leave management', 'Basic reports'] },
  starter: { name: 'Starter', monthlyPrice: 1499, maxEmployees: 50, maxDevices: 3, features: ['Everything in Free', 'Payroll', 'Advanced reports'] },
  pro: { name: 'Pro', monthlyPrice: 4999, maxEmployees: 100, maxDevices: 5, features: ['Everything in Starter', 'Priority support', 'Multiple devices'] },
  enterprise: { name: 'Enterprise', monthlyPrice: 9999, maxEmployees: 500, maxDevices: 25, features: ['Everything in Pro', 'Large workforce support', 'Custom onboarding'] },
});
function getPlan(tier) { return PLAN_CATALOG[String(tier || '').toLowerCase()] || null; }
function listPlans() { return Object.entries(PLAN_CATALOG).map(([id, p]) => ({ id, ...p })); }
module.exports = { PLAN_CATALOG, getPlan, listPlans };
