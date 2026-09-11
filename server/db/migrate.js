require('dotenv').config();
const dbConfig = require('../config/database');

async function run() {
  try {
    await dbConfig.migrate();
    console.log(`Migration completed successfully (Mode: ${dbConfig.isInMemory ? 'In-Memory Test' : 'Remote/Local PostgreSQL'}).`);
    process.exit(0);
  } catch (err) {
    console.error('Migration failed:', err);
    process.exit(1);
  }
}

run();
