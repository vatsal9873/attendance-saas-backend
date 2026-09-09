// Minimal file-backed database.
// Real persistence (survives restarts), zero native dependencies.
// Swap this module for a Postgres/MySQL client later without touching route code,
// as long as the same function signatures are kept.

const fs = require('fs');
const path = require('path');

const DB_PATH = path.join(__dirname, 'data.json');

function load() {
  if (!fs.existsSync(DB_PATH)) {
    throw new Error('Database not found. Run "npm run seed" first.');
  }
  return JSON.parse(fs.readFileSync(DB_PATH, 'utf-8'));
}

function save(data) {
  fs.writeFileSync(DB_PATH, JSON.stringify(data, null, 2));
}

function nextId(collection) {
  return collection.length ? Math.max(...collection.map(r => r.id)) + 1 : 1;
}

// Generic collection helpers -------------------------------------------------

function all(collectionName) {
  const data = load();
  return data[collectionName] || [];
}

function findById(collectionName, id) {
  return all(collectionName).find(r => r.id === Number(id));
}

function insert(collectionName, record) {
  const data = load();
  if (!data[collectionName]) data[collectionName] = [];
  const withId = { id: nextId(data[collectionName]), ...record };
  data[collectionName].push(withId);
  save(data);
  return withId;
}

function update(collectionName, id, patch) {
  const data = load();
  const list = data[collectionName] || [];
  const idx = list.findIndex(r => r.id === Number(id));
  if (idx === -1) return null;
  list[idx] = { ...list[idx], ...patch };
  save(data);
  return list[idx];
}

function remove(collectionName, id) {
  const data = load();
  const list = data[collectionName] || [];
  const idx = list.findIndex(r => r.id === Number(id));
  if (idx === -1) return false;
  list.splice(idx, 1);
  save(data);
  return true;
}

module.exports = { load, save, all, findById, insert, update, remove, DB_PATH };
