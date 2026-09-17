const path = require('path');
const fs = require('fs');

const envLocalPath = path.resolve(process.cwd(), '.env.local');
if (fs.existsSync(envLocalPath)) {
  require('dotenv').config({ path: envLocalPath });
}
require('dotenv').config();

const { Pool } = require('pg');
const crypto = require('crypto');

let pool = null;
let isInMemory = false;

function getPool() {
  if (pool) return pool;

  const dbUrl = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;

  if (dbUrl) {
    console.log('[Database] Connecting to PostgreSQL via Neon / DATABASE_URL...');
    const isLocal = dbUrl.includes('localhost') || dbUrl.includes('127.0.0.1');
    pool = new Pool({
      connectionString: dbUrl,
      ssl: isLocal ? false : { rejectUnauthorized: false },
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 30000,
    });
    isInMemory = false;
  } else {
    console.log('[Database] No DATABASE_URL found. Initializing PostgreSQL in-memory instance (pg-mem)...');
    const { newDb } = require('pg-mem');
    const memDb = newDb();

    memDb.public.registerFunction({
      name: 'gen_random_uuid',
      impure: true,
      implementation: () => crypto.randomUUID(),
    });

    const pgAdapter = memDb.adapters.createPg();
    pool = new pgAdapter.Pool();
    isInMemory = true;
  }

  pool.on('error', (err) => {
    console.error('[Database Pool Error]', err);
  });

  return pool;
}

async function query(text, params) {
  const p = getPool();
  const start = Date.now();
  try {
    const res = await p.query(text, params);
    const duration = Date.now() - start;
    if (process.env.DEBUG_SQL === 'true') {
      console.log(`[SQL Query] (${duration}ms) ${text.substring(0, 100)}...`);
    }
    return res;
  } catch (err) {
    console.error(`[SQL Error] in query: ${text}`, err);
    throw err;
  }
}

async function getClient() {
  const p = getPool();
  return await p.connect();
}

async function migrate() {
  const p = getPool();
  const schemaPath = path.join(__dirname, '..', 'db', 'schema.sql');
  const profileSchemaPath = path.join(__dirname, '..', 'db', 'employee_profile_schema.sql');
  const sql = fs.readFileSync(schemaPath, 'utf8');
  const profileSql = fs.readFileSync(profileSchemaPath, 'utf8');

  console.log('[Migration] Applying schema.sql...');
  // pg-mem has limited support for correlated INSERT...SELECT expressions.
  // Leave tenant default-policy creation to the leave policy service in tests;
  // production PostgreSQL still executes the complete schema.sql unchanged.
  const sanitizedSql = isInMemory
    ? sql
        .replace(/CREATE EXTENSION IF NOT EXISTS "uuid-ossp";/gi, '')
        .replace(
          /DO \$\$ BEGIN IF NOT EXISTS \(SELECT 1 FROM pg_constraint WHERE conname = 'devices_status_check'\) THEN ALTER TABLE devices ADD CONSTRAINT devices_status_check CHECK \(status IN \('online', 'offline'\)\); END IF; END \$\$;/gis,
          "ALTER TABLE devices ADD CONSTRAINT devices_status_check CHECK (status IN ('online', 'offline'));"
        )
        .replace(/INSERT INTO leave_policies[\s\S]*?;\s*(?=\n|$)/gi, '')
    : sql;

  await p.query(sanitizedSql);
  console.log('[Migration] Applying employee profile schema...');
  await p.query(profileSql);
  console.log('[Migration] Database schema applied successfully.');
}

module.exports = {
  getPool,
  query,
  getClient,
  migrate,
  get isInMemory() { return isInMemory; }
};
