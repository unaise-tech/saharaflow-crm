#!/usr/bin/env node
'use strict';
require('dotenv').config();
const path = require('path');
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');

const dbPath = path.join(__dirname, '..', 'data', 'sahara-crm.sqlite');
const email = String(process.env.DEMO_EMAIL || 'demo@saharaflowcrm.com').trim().toLowerCase();
const password = process.env.DEMO_PASSWORD || '';
const name = process.env.DEMO_NAME || 'SaharaFlow Demo';

function validPassword(p) {
  return typeof p === 'string' && p.length >= 12 && p.length <= 64 &&
    /[a-z]/.test(p) && /[A-Z]/.test(p) && /[0-9]/.test(p) &&
    /[^A-Za-z0-9]/.test(p) && !/\s/.test(p);
}
if (!validPassword(password)) {
  console.error('Set DEMO_PASSWORD to a unique 12–64 character password with uppercase, lowercase, number and symbol.');
  process.exit(1);
}
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  console.error('DEMO_EMAIL must be a valid email address.');
  process.exit(1);
}

const db = new Database(dbPath);
db.pragma('foreign_keys = ON');
const columns = db.prepare('PRAGMA table_info(users)').all().map(c => c.name);
if (!columns.includes('is_demo')) {
  console.error('The app migration has not been applied yet. Start the updated app once, then rerun this script.');
  process.exit(1);
}
const existing = db.prepare('SELECT id,is_demo FROM users WHERE lower(email)=lower(?)').get(email);
if (existing && !existing.is_demo) {
  console.error('That email is already used by a non-demo account. Choose another DEMO_EMAIL; no account was changed.');
  process.exit(1);
}
const hash = bcrypt.hashSync(password, 12);
if (existing) {
  db.prepare("UPDATE users SET name=?,password_hash=?,role='manager',active=1,is_demo=1,must_change_password=0,password_version=COALESCE(password_version,0)+1 WHERE id=?")
    .run(name, hash, existing.id);
  console.log(`Demo account updated (user id ${existing.id}). Password was not displayed.`);
} else {
  const result = db.prepare("INSERT INTO users(name,email,password_hash,role,active,is_demo) VALUES(?,?,?,'manager',1,1)")
    .run(name, email, hash);
  console.log(`Demo account created (user id ${result.lastInsertRowid}). Password was not displayed.`);
}
db.close();
