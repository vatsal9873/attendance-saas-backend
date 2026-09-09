require('dotenv').config();
const { migrate, isInMemory } = require('../config/database');

async function run() {
  try {
    console.log(`Starting migration (Mode: ${isInMemory ? 'In-Memory Test' : 'Remote/Local PostgreSQL'})...`);
    await migrate();
    console.log('Migration completed successfully.');
    process.exit(0);
  } catch (err) {
    console.error('Migration failed:', err);
    process.exit(1);
  }
}

run();
