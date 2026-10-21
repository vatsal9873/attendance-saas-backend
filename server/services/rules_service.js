const { query } = require('../config/database');

function normalizeDate(value) {
  const text=String(value||'').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : new Date().toISOString().slice(0,10);
}

async function getRulesForDate(tenantId, ruleKeys, onDate, executor=query) {
  const keys=[...new Set((ruleKeys||[]).map(String))];
  if(!keys.length)return {};
  const date=normalizeDate(onDate);
  const [versions,current]=await Promise.all([
    executor(`SELECT DISTINCT ON (rule_key) rule_key,enabled,settings,version_no,effective_from
            FROM company_rule_versions
            WHERE tenant_id=$1 AND rule_key=ANY($2::text[]) AND effective_from <= $3::date
            ORDER BY rule_key,effective_from DESC,version_no DESC`,[tenantId,keys,date]),
    executor('SELECT rule_key,enabled,settings FROM company_rules WHERE tenant_id=$1 AND rule_key=ANY($2::text[])',[tenantId,keys])
  ]);
  const out={};
  for(const row of current.rows) out[row.rule_key]={enabled:row.enabled,settings:row.settings||{}};
  for(const row of versions.rows) out[row.rule_key]={enabled:row.enabled,settings:row.settings||{},versionNo:row.version_no,effectiveFrom:row.effective_from};
  return out;
}
module.exports={getRulesForDate,normalizeDate};
