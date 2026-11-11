const express = require('express');
const https = require('https');
const helmet = require('helmet');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { execFile } = require('child_process');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
require('dotenv').config();
const Database = require('better-sqlite3');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const NODE_ENV = process.env.NODE_ENV || 'development';
const IS_PRODUCTION = NODE_ENV === 'production';
const JWT_SECRET = process.env.JWT_SECRET || (IS_PRODUCTION ? '' : 'development-only-change-this-secret');

// Production must never run with the development JWT secret.
if (IS_PRODUCTION && (!JWT_SECRET || JWT_SECRET.length < 32 || JWT_SECRET === 'development-only-change-this-secret')) {
  console.error('Startup blocked: set a strong JWT_SECRET (at least 32 characters) in the production environment.');
  process.exit(1);
}

// Trust only the explicitly configured reverse-proxy hop count.
// Leave unset/false for direct local development.
const trustProxy = String(process.env.TRUST_PROXY || '').trim().toLowerCase();
if (trustProxy === 'true') app.set('trust proxy', 1);
else if (/^\\d+$/.test(trustProxy)) app.set('trust proxy', Number(trustProxy));
else if (trustProxy && trustProxy !== 'false') {
  console.error('Invalid TRUST_PROXY value. Use true, false, or a numeric hop count.');
  process.exit(1);
}
const dbDir = path.join(__dirname, 'data');
require('fs').mkdirSync(dbDir, { recursive: true });
const db = new Database(path.join(dbDir, 'sahara-crm.sqlite'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

db.exec(`
CREATE TABLE IF NOT EXISTS users (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 name TEXT NOT NULL,
 email TEXT NOT NULL UNIQUE,
 password_hash TEXT NOT NULL,
 role TEXT NOT NULL DEFAULT 'staff' CHECK(role IN ('admin','manager','staff')),
 active INTEGER NOT NULL DEFAULT 1,
 permissions TEXT,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS customers (
 id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, phone TEXT, email TEXT,
 address TEXT, company TEXT, notes TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS leads (
 id INTEGER PRIMARY KEY AUTOINCREMENT, customer_name TEXT NOT NULL, phone TEXT, email TEXT,
 source TEXT, service TEXT, status TEXT NOT NULL DEFAULT 'New',
 value REAL NOT NULL DEFAULT 0, assigned_to TEXT, notes TEXT,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS solar_leads (
 id INTEGER PRIMARY KEY AUTOINCREMENT, customer_name TEXT NOT NULL, phone TEXT, email TEXT,
 source TEXT, system_capacity TEXT, location TEXT, status TEXT NOT NULL DEFAULT 'New',
 value REAL NOT NULL DEFAULT 0, assigned_to TEXT, notes TEXT,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS tickets (
 id INTEGER PRIMARY KEY AUTOINCREMENT, customer_name TEXT NOT NULL, phone TEXT,
 issue TEXT NOT NULL, priority TEXT NOT NULL DEFAULT 'Normal',
 status TEXT NOT NULL DEFAULT 'Open', assigned_to TEXT, due_date TEXT, notes TEXT,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS visits (
 id INTEGER PRIMARY KEY AUTOINCREMENT, customer_name TEXT NOT NULL, address TEXT,
 visit_date TEXT, technician TEXT, purpose TEXT, status TEXT NOT NULL DEFAULT 'Scheduled',
 notes TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS inventory (
 id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, sku TEXT UNIQUE,
 category TEXT, quantity INTEGER NOT NULL DEFAULT 0, reorder_level INTEGER NOT NULL DEFAULT 5,
 unit_price REAL NOT NULL DEFAULT 0, supplier TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS invoices (
 id INTEGER PRIMARY KEY AUTOINCREMENT, invoice_no TEXT NOT NULL UNIQUE,
 customer_name TEXT NOT NULL, issue_date TEXT, due_date TEXT,
 amount REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'Unpaid',
 notes TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS staff (
 id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, phone TEXT,
 email TEXT, department TEXT, role_title TEXT, status TEXT NOT NULL DEFAULT 'Active',
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 user_id INTEGER UNIQUE REFERENCES users(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS field_tasks (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 ticket_id INTEGER NOT NULL,
 title TEXT NOT NULL,
 description TEXT,
 due_date TEXT,
 status TEXT NOT NULL DEFAULT 'Assigned',
 created_by INTEGER,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(ticket_id) REFERENCES tickets(id) ON DELETE CASCADE,
 FOREIGN KEY(created_by) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS field_task_assignments (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 task_id INTEGER NOT NULL,
 staff_id INTEGER NOT NULL,
 status TEXT NOT NULL DEFAULT 'Assigned',
 progress INTEGER NOT NULL DEFAULT 0,
 staff_notes TEXT,
 assigned_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(task_id,staff_id),
 FOREIGN KEY(task_id) REFERENCES field_tasks(id) ON DELETE CASCADE,
 FOREIGN KEY(staff_id) REFERENCES staff(id)
);
CREATE TABLE IF NOT EXISTS shop_services (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 customer_name TEXT NOT NULL,
 phone TEXT,
 item_name TEXT NOT NULL,
 item_model TEXT,
 serial_number TEXT,
 complaint TEXT NOT NULL,
 service_type TEXT NOT NULL CHECK(service_type IN ('Shop Service','Send Service')),
 status TEXT NOT NULL DEFAULT 'Registered',
 created_by INTEGER,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(created_by) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS shop_service_history (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 service_id INTEGER NOT NULL,
 status TEXT NOT NULL,
 note TEXT,
 changed_by INTEGER,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(service_id) REFERENCES shop_services(id) ON DELETE CASCADE,
 FOREIGN KEY(changed_by) REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_shop_services_type ON shop_services(service_type, id DESC);
CREATE INDEX IF NOT EXISTS idx_shop_service_history_service ON shop_service_history(service_id, id);
CREATE TABLE IF NOT EXISTS shop_service_parts (
 id INTEGER PRIMARY KEY AUTOINCREMENT, service_id INTEGER NOT NULL, part_name TEXT NOT NULL,
 quantity REAL NOT NULL DEFAULT 1, unit_cost REAL NOT NULL DEFAULT 0, supplier TEXT, note TEXT,
 added_by INTEGER, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(service_id) REFERENCES shop_services(id) ON DELETE CASCADE,
 FOREIGN KEY(added_by) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS shop_service_activities (
 id INTEGER PRIMARY KEY AUTOINCREMENT, service_id INTEGER NOT NULL, event_type TEXT NOT NULL,
 title TEXT NOT NULL, details TEXT, created_by INTEGER, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(service_id) REFERENCES shop_services(id) ON DELETE CASCADE,
 FOREIGN KEY(created_by) REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_shop_service_activities_service ON shop_service_activities(service_id,id);

CREATE TABLE IF NOT EXISTS field_task_items (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 task_id INTEGER NOT NULL,
 staff_id INTEGER,
 item_name TEXT NOT NULL,
 quantity REAL NOT NULL DEFAULT 1,
 serial_number TEXT,
 details TEXT,
 warranty_status TEXT NOT NULL CHECK(warranty_status IN ('Under Warranty','Not Under Warranty')),
 item_status TEXT NOT NULL DEFAULT 'Taken' CHECK(item_status IN ('Taken','Used / Installed','Returned','Unused')),
 created_by_user_id INTEGER,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(task_id) REFERENCES field_tasks(id) ON DELETE CASCADE,
 FOREIGN KEY(staff_id) REFERENCES staff(id),
 FOREIGN KEY(created_by_user_id) REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_field_task_items_task ON field_task_items(task_id);
CREATE TABLE IF NOT EXISTS lead_statuses (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 module TEXT NOT NULL CHECK(module IN ('leads','solar_leads')),
 name TEXT NOT NULL,
 color TEXT NOT NULL DEFAULT '#64748b',
 sort_order INTEGER NOT NULL DEFAULT 0,
 active INTEGER NOT NULL DEFAULT 1,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(module,name)
);
CREATE TABLE IF NOT EXISTS lead_service_categories (
 id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE,
 sort_order INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS lead_history (
 id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id INTEGER NOT NULL,
 event_type TEXT NOT NULL, title TEXT NOT NULL, details TEXT,
 created_by INTEGER, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(lead_id) REFERENCES leads(id) ON DELETE CASCADE,
 FOREIGN KEY(created_by) REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_lead_history_lead ON lead_history(lead_id,created_at DESC);
CREATE TABLE IF NOT EXISTS solar_lead_history (
 id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id INTEGER NOT NULL,
 event_type TEXT NOT NULL, title TEXT NOT NULL, details TEXT,
 created_by INTEGER, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(lead_id) REFERENCES solar_leads(id) ON DELETE CASCADE,
 FOREIGN KEY(created_by) REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_solar_lead_history_lead ON solar_lead_history(lead_id,created_at DESC);

CREATE TABLE IF NOT EXISTS solar_documentation (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 solar_lead_id INTEGER NOT NULL UNIQUE,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 created_by INTEGER,
 FOREIGN KEY(solar_lead_id) REFERENCES solar_leads(id) ON DELETE CASCADE,
 FOREIGN KEY(created_by) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS solar_documentation_stages (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 documentation_id INTEGER NOT NULL,
 stage_name TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'Pending' CHECK(status IN ('Pending','In Progress','Completed')),
 amount REAL,
 updated_by INTEGER,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(documentation_id,stage_name),
 FOREIGN KEY(documentation_id) REFERENCES solar_documentation(id) ON DELETE CASCADE,
 FOREIGN KEY(updated_by) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS solar_documentation_history (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 documentation_id INTEGER NOT NULL,
 stage_name TEXT NOT NULL,
 old_status TEXT,
 new_status TEXT NOT NULL,
 amount REAL,
 changed_by INTEGER,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(documentation_id) REFERENCES solar_documentation(id) ON DELETE CASCADE,
 FOREIGN KEY(changed_by) REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_solar_documentation_stages ON solar_documentation_stages(documentation_id,id);
CREATE INDEX IF NOT EXISTS idx_solar_documentation_history ON solar_documentation_history(documentation_id,id DESC);


CREATE TABLE IF NOT EXISTS solar_documentation_payment_history (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 documentation_id INTEGER NOT NULL,
 payment_field TEXT NOT NULL,
 old_amount REAL,
 new_amount REAL NOT NULL,
 changed_by INTEGER,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(documentation_id) REFERENCES solar_documentation(id) ON DELETE CASCADE,
 FOREIGN KEY(changed_by) REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_solar_doc_payment_history ON solar_documentation_payment_history(documentation_id,id DESC);



CREATE TABLE IF NOT EXISTS lead_advance_payments (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 module TEXT NOT NULL CHECK(module IN ('leads','solar_leads')),
 lead_id INTEGER NOT NULL,
 amount REAL NOT NULL CHECK(amount > 0),
 created_by INTEGER,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(created_by) REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_lead_advance_payments ON lead_advance_payments(module,lead_id,id DESC);



CREATE TABLE IF NOT EXISTS user_permissions (
 user_id INTEGER NOT NULL,
 module TEXT NOT NULL,
 action TEXT NOT NULL CHECK(action IN ('view','create','edit','delete')),
 allowed INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(user_id,module,action),
 FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS notifications (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 user_id INTEGER NOT NULL,
 task_id INTEGER,
 ticket_id INTEGER,
 title TEXT NOT NULL,
 message TEXT NOT NULL,
 read_at TEXT,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
 FOREIGN KEY(task_id) REFERENCES field_tasks(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_notifications_user_created ON notifications(user_id,created_at DESC);

CREATE TABLE IF NOT EXISTS audit_log (
 id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, action TEXT NOT NULL,
 entity TEXT, entity_id INTEGER, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(user_id) REFERENCES users(id)
);
`);


// Quotation Management Phase 1: additive setup tables. Existing CRM data is untouched.
db.exec(`
CREATE TABLE IF NOT EXISTS quotation_categories (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 name TEXT NOT NULL COLLATE NOCASE UNIQUE,
 sort_order INTEGER NOT NULL DEFAULT 0,
 active INTEGER NOT NULL DEFAULT 1,
 created_by INTEGER REFERENCES users(id),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS quotation_items (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 category_id INTEGER NOT NULL REFERENCES quotation_categories(id),
 name TEXT NOT NULL,
 brand TEXT,
 model TEXT,
 description TEXT,
 unit TEXT NOT NULL DEFAULT 'Nos',
 default_price_paise INTEGER NOT NULL DEFAULT 0 CHECK(default_price_paise >= 0),
 gst_rate REAL NOT NULL DEFAULT 18 CHECK(gst_rate >= 0 AND gst_rate <= 100),
 image_url TEXT,
 active INTEGER NOT NULL DEFAULT 1,
 created_by INTEGER REFERENCES users(id),
 updated_by INTEGER REFERENCES users(id),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_quotation_items_category_active ON quotation_items(category_id,active,name);
CREATE TABLE IF NOT EXISTS quotation_company_details (
 id INTEGER PRIMARY KEY CHECK(id=1),
 company_name TEXT NOT NULL DEFAULT 'Sahara Infotech',
 logo_url TEXT,
 office_address TEXT,
 branch_address TEXT,
 contact_number TEXT,
 whatsapp_number TEXT,
 email TEXT,
 website TEXT,
 gstin TEXT,
 tagline TEXT,
 bank_details TEXT,
 authorized_signatory TEXT,
 digital_signature_url TEXT,
 stamp_url TEXT,
 updated_by INTEGER REFERENCES users(id),
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`);

// Quotation Management Phase 3: inclusive GST, discounts, charges and tax summaries.
const quotationCols = table => db.prepare(`PRAGMA table_info(${table})`).all().map(x=>x.name);
for (const [col,definition] of [
 ['supply_type',"TEXT NOT NULL DEFAULT 'intra'"],
 ['discount_paise','INTEGER NOT NULL DEFAULT 0'],
 ['taxable_paise','INTEGER NOT NULL DEFAULT 0'],
 ['gst_paise','INTEGER NOT NULL DEFAULT 0'],
 ['additional_charges_paise','INTEGER NOT NULL DEFAULT 0'],
 ['grand_total_paise','INTEGER NOT NULL DEFAULT 0'],
 ['gst_breakdown_json',"TEXT NOT NULL DEFAULT '{}'"]
]) if(!quotationCols('quotations').includes(col)) db.exec(`ALTER TABLE quotations ADD COLUMN ${col} ${definition}`);
for (const [col,definition] of [
 ['discount_percent','REAL NOT NULL DEFAULT 0'],
 ['discount_paise','INTEGER NOT NULL DEFAULT 0'],
 ['line_total_paise','INTEGER NOT NULL DEFAULT 0'],
 ['taxable_paise','INTEGER NOT NULL DEFAULT 0'],
 ['gst_paise','INTEGER NOT NULL DEFAULT 0']
]) if(!quotationCols('quotation_lines').includes(col)) db.exec(`ALTER TABLE quotation_lines ADD COLUMN ${col} ${definition}`);
db.exec(`
CREATE TABLE IF NOT EXISTS quotation_charges (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 quotation_id INTEGER NOT NULL REFERENCES quotations(id) ON DELETE CASCADE,
 description TEXT NOT NULL,
 amount_paise INTEGER NOT NULL DEFAULT 0,
 gst_rate REAL NOT NULL DEFAULT 18,
 taxable_paise INTEGER NOT NULL DEFAULT 0,
 gst_paise INTEGER NOT NULL DEFAULT 0,
 total_paise INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_quotation_charges_quote ON quotation_charges(quotation_id,id);
`);
function quotationInclusiveTax(totalPaise, gstRate) {
 const total=Math.max(0,Math.round(Number(totalPaise)||0));
 const rate=Math.max(0,Math.min(100,Number(gstRate)||0));
 const taxable=Math.round(total/(1+rate/100));
 return {taxable_paise:taxable,gst_paise:total-taxable};
}
function quotationTaxSummary(lines,charges,supplyType) {
 const byRate={};let taxable=0,gst=0,discount=0,itemsTotal=0,chargesTotal=0;
 const add=(total,rate)=>{const t=quotationInclusiveTax(total,rate),key=Number(rate).toFixed(2);if(!byRate[key])byRate[key]={gst_rate:Number(rate),taxable_paise:0,gst_paise:0,total_paise:0};byRate[key].taxable_paise+=t.taxable_paise;byRate[key].gst_paise+=t.gst_paise;byRate[key].total_paise+=total;taxable+=t.taxable_paise;gst+=t.gst_paise;return t};
 for(const x of lines){const gross=Math.round(x.qty*x.price),off=Math.round(gross*x.discount/100),net=gross-off,t=add(net,x.gst);itemsTotal+=net;discount+=off;x.discount_paise=off;x.line_total_paise=net;x.taxable_paise=t.taxable_paise;x.gst_paise=t.gst_paise}
 for(const x of charges){const t=add(x.amount,x.gst);chargesTotal+=x.amount;x.taxable_paise=t.taxable_paise;x.gst_paise=t.gst_paise;x.total_paise=x.amount}
 return {discount_paise:discount,items_total_paise:itemsTotal,additional_charges_paise:chargesTotal,taxable_paise:taxable,gst_paise:gst,grand_total_paise:itemsTotal+chargesTotal,supply_type:supplyType,gst_breakdown:Object.values(byRate).map(x=>({...x,cgst_paise:supplyType==='intra'?Math.floor(x.gst_paise/2):0,sgst_paise:supplyType==='intra'?x.gst_paise-Math.floor(x.gst_paise/2):0,igst_paise:supplyType==='inter'?x.gst_paise:0}))};
}

const quotationDefaultCategories = [
 'CCTV','Inverter','Intercom','Networking','Water Purifier','Water Filter',
 'Home Automation','Gate Automation','Off-grid Solar','Computer & IT Products'
];
const addQuotationCategory = db.prepare('INSERT OR IGNORE INTO quotation_categories(name,sort_order) VALUES(?,?)');
quotationDefaultCategories.forEach((name,index)=>addQuotationCategory.run(name,index));
db.prepare("INSERT OR IGNORE INTO quotation_company_details(id,company_name) VALUES(1,'Sahara Infotech')").run();

// Quotation Management Phase 2: quotation headers and item snapshots.
db.exec(`
CREATE TABLE IF NOT EXISTS quotations (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 quotation_no TEXT UNIQUE,
 customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
 customer_name TEXT NOT NULL,
 customer_phone TEXT,
 customer_email TEXT,
 customer_address TEXT,
 customer_company TEXT,
 source_module TEXT,
 source_id INTEGER,
 quotation_date TEXT NOT NULL,
 validity_date TEXT,
 prepared_by INTEGER REFERENCES users(id),
 reference_note TEXT,
 status TEXT NOT NULL DEFAULT 'Draft',
 subtotal_paise INTEGER NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS quotation_lines (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 quotation_id INTEGER NOT NULL REFERENCES quotations(id) ON DELETE CASCADE,
 item_id INTEGER REFERENCES quotation_items(id) ON DELETE SET NULL,
 category_id INTEGER REFERENCES quotation_categories(id) ON DELETE SET NULL,
 item_name TEXT NOT NULL,
 brand TEXT,
 model TEXT,
 description TEXT,
 unit TEXT NOT NULL DEFAULT 'Nos',
 quantity REAL NOT NULL DEFAULT 1 CHECK(quantity > 0),
 unit_price_paise INTEGER NOT NULL DEFAULT 0 CHECK(unit_price_paise >= 0),
 gst_rate REAL NOT NULL DEFAULT 18,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_quotations_created ON quotations(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_quotations_customer ON quotations(customer_id);
CREATE INDEX IF NOT EXISTS idx_quotation_lines_quote ON quotation_lines(quotation_id,id);
`);
// Phase 4: preserve the company profile used when each quotation was created.
if(!quotationCols('quotations').includes('company_snapshot_json')) db.exec("ALTER TABLE quotations ADD COLUMN company_snapshot_json TEXT NOT NULL DEFAULT '{}'");
// Phase 5: quotation version lineage, audit history and follow-up reminders (additive only).
for(const [col,def] of Object.entries({parent_quotation_id:'INTEGER REFERENCES quotations(id) ON DELETE SET NULL',version_number:'INTEGER NOT NULL DEFAULT 1'})) if(!quotationCols('quotations').includes(col)) db.exec(`ALTER TABLE quotations ADD COLUMN ${col} ${def}`);
db.exec(`
 CREATE TABLE IF NOT EXISTS quotation_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT, quotation_id INTEGER NOT NULL REFERENCES quotations(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL, old_value TEXT, new_value TEXT, note TEXT, performed_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
 );
 CREATE INDEX IF NOT EXISTS idx_quotation_history_quote ON quotation_history(quotation_id,id DESC);
 CREATE TABLE IF NOT EXISTS quotation_followups (
  id INTEGER PRIMARY KEY AUTOINCREMENT, quotation_id INTEGER NOT NULL REFERENCES quotations(id) ON DELETE CASCADE,
  followup_date TEXT NOT NULL, reminder TEXT, customer_response TEXT, next_followup_date TEXT,
  status TEXT NOT NULL DEFAULT 'Pending', created_by INTEGER REFERENCES users(id), completed_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
 );
 CREATE INDEX IF NOT EXISTS idx_quotation_followups_date ON quotation_followups(status,followup_date);
`);



// Staff/user synchronization migration.
{
 const cols=db.prepare('PRAGMA table_info(staff)').all().map(c=>c.name);
 if(!cols.includes('user_id')) db.exec('ALTER TABLE staff ADD COLUMN user_id INTEGER REFERENCES users(id)');
 db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_staff_user_id_unique ON staff(user_id) WHERE user_id IS NOT NULL');
 const users=db.prepare('SELECT id,name,email,active FROM users ORDER BY id').all();
 const findId=db.prepare('SELECT id FROM staff WHERE user_id=?');
 const findEmail=db.prepare("SELECT id FROM staff WHERE lower(trim(COALESCE(email,'')))=lower(trim(?)) AND trim(COALESCE(email,''))<>'' ORDER BY CASE WHEN status='Active' THEN 0 ELSE 1 END,id LIMIT 1");
 const update=db.prepare('UPDATE staff SET user_id=?,name=?,email=?,status=? WHERE id=?');
 const insert=db.prepare("INSERT INTO staff(name,email,status,user_id) VALUES(?,?,?,?)");
 db.transaction(()=>{for(const u of users){let p=findId.get(u.id)||(u.email?findEmail.get(u.email):null);if(p)update.run(u.id,u.name,u.email,u.active?'Active':'Inactive',p.id);else insert.run(u.name,u.email,u.active?'Active':'Inactive',u.id);}})();
 db.exec('CREATE INDEX IF NOT EXISTS idx_staff_status_name ON staff(status,name)');
}

// Backward-compatible Shop Service migrations for existing installations.
const shopServiceColumns = db.prepare('PRAGMA table_info(shop_services)').all().map(c=>c.name);
const shopServiceMigrations = {
 assigned_staff_id: 'INTEGER REFERENCES staff(id)', diagnosis: 'TEXT', priority: "TEXT NOT NULL DEFAULT 'Normal'",
 due_date: 'TEXT', service_center_name: 'TEXT', service_center_reference: 'TEXT', dispatch_date: 'TEXT',
 return_date: 'TEXT', dispatch_notes: 'TEXT', estimated_cost: 'REAL NOT NULL DEFAULT 0',
 actual_labor_cost: 'REAL NOT NULL DEFAULT 0', delivered_at: 'TEXT', delivered_to: 'TEXT',
 delivery_note: 'TEXT', warranty_status: 'TEXT', closed_at: 'TEXT'
};
for (const [column, definition] of Object.entries(shopServiceMigrations)) {
 if (!shopServiceColumns.includes(column)) db.exec(`ALTER TABLE shop_services ADD COLUMN ${column} ${definition}`);
}
// Backward-compatible schema migration for existing CRM databases.
try { db.exec('ALTER TABLE users ADD COLUMN permissions TEXT'); } catch (e) { if (!String(e.message).includes('duplicate column')) throw e; }
try { db.exec('ALTER TABLE field_task_assignments ADD COLUMN active INTEGER NOT NULL DEFAULT 1'); } catch (e) { if (!String(e.message).includes('duplicate column')) throw e; }
try { db.exec('ALTER TABLE notifications ADD COLUMN ticket_id INTEGER'); } catch (e) { if (!String(e.message).includes('duplicate column')) throw e; }
// Notification metadata migrations: keep existing notification rows and user data intact.
for (const [column, definition] of Object.entries({entity_type:'TEXT', entity_id:'INTEGER', customer_name:'TEXT', assigned_by:'INTEGER'})) {
 try { db.exec(`ALTER TABLE notifications ADD COLUMN ${column} ${definition}`); }
 catch (e) { if (!String(e.message).toLowerCase().includes('duplicate column')) throw e; }
}
db.exec('CREATE INDEX IF NOT EXISTS idx_notifications_entity ON notifications(entity_type,entity_id)');
db.exec(`CREATE TABLE IF NOT EXISTS ticket_assignments (
 id INTEGER PRIMARY KEY AUTOINCREMENT, ticket_id INTEGER NOT NULL, staff_id INTEGER NOT NULL,
 active INTEGER NOT NULL DEFAULT 1, assigned_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(ticket_id,staff_id), FOREIGN KEY(ticket_id) REFERENCES tickets(id) ON DELETE CASCADE,
 FOREIGN KEY(staff_id) REFERENCES staff(id) ON DELETE CASCADE
);`);
const initialStatuses = {
 leads:['New','Contacted','Qualified','Proposal','Won','Lost'],
 solar_leads:['New','Contacted','Qualified','Won','Lost','Documentation','Installation','Final Submission']
};
for (const [module,names] of Object.entries(initialStatuses)) {
 const insertStatus=db.prepare('INSERT OR IGNORE INTO lead_statuses(module,name,sort_order) VALUES(?,?,?)');
 names.forEach((name,i)=>insertStatus.run(module,name,i));
}

// Additive Sales Lead fields for follow-up tracking.
for (const table of ['leads','solar_leads']) {
 for (const [column,definition] of [['next_follow_up','TEXT'],['last_contact_date','TEXT'],...(table==='solar_leads'?[['service','TEXT']]:[])]) {
  const cols=db.prepare(`PRAGMA table_info(${table})`).all().map(c=>c.name);
  if(!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
 }
}

// Sales Leads customer address field (additive migration).
{ const cols=db.prepare('PRAGMA table_info(leads)').all().map(c=>c.name); if(!cols.includes('address')) db.exec('ALTER TABLE leads ADD COLUMN address TEXT'); }

// Additive GPS coordinate fields for Sales and Solar Leads.
for (const table of ['leads','solar_leads']) {
 const cols=db.prepare(`PRAGMA table_info(${table})`).all().map(c=>c.name);
 for (const [column,definition] of [['latitude','REAL'],['longitude','REAL'],['gps_accuracy','REAL'],['gps_captured_at','TEXT']]) {
  if(!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
 }
}

// Solar payment options; additive migration preserves existing Solar Lead records.
for (const [column,definition] of [['payment_type','TEXT'],['loan_amount','REAL']]) {
 const cols=db.prepare('PRAGMA table_info(solar_leads)').all().map(c=>c.name);
 if(!cols.includes(column)) db.exec(`ALTER TABLE solar_leads ADD COLUMN ${column} ${definition}`);
}
// Backfill one transparent baseline event for leads created before history tracking existed.
db.exec(`INSERT INTO lead_history(lead_id,event_type,title,details,created_by,created_at)
 SELECT l.id,'legacy','Existing lead imported','Historical activity before Lead History was enabled',
  (SELECT a.user_id FROM audit_log a WHERE a.entity='leads' AND a.entity_id=l.id AND a.action='create' ORDER BY a.id LIMIT 1),
  l.created_at
 FROM leads l WHERE NOT EXISTS (SELECT 1 FROM lead_history h WHERE h.lead_id=l.id)`);
db.exec(`INSERT INTO solar_lead_history(lead_id,event_type,title,details,created_by,created_at)
 SELECT l.id,'legacy','Existing solar lead imported','Historical activity before Lead History was enabled',
  (SELECT a.user_id FROM audit_log a WHERE a.entity='solar_leads' AND a.entity_id=l.id AND a.action='create' ORDER BY a.id LIMIT 1),
  l.created_at
 FROM solar_leads l WHERE NOT EXISTS (SELECT 1 FROM solar_lead_history h WHERE h.lead_id=l.id)`);

const adminEmail = process.env.ADMIN_EMAIL || 'admin@saharainfotech.local';
const adminPassword = process.env.ADMIN_PASSWORD || 'ChangeThisPassword123!';
if (!db.prepare('SELECT id FROM users WHERE email=?').get(adminEmail)) {
  db.prepare('INSERT INTO users(name,email,password_hash,role) VALUES(?,?,?,?)')
    .run(process.env.ADMIN_NAME || 'System Administrator', adminEmail, bcrypt.hashSync(adminPassword, 12), 'admin');
}

const modules = {
 customers: { table:'customers', fields:['name','phone','email','address','company','notes'], required:['name'] },
 leads: { table:'leads', fields:['customer_name','phone','email','address','source','service','status','value','assigned_to','next_follow_up','last_contact_date','latitude','longitude','gps_accuracy','gps_captured_at','notes'], required:['customer_name'] },
 solar_leads: { table:'solar_leads', fields:['customer_name','phone','email','source','service','system_capacity','location','status','value','assigned_to','next_follow_up','last_contact_date','payment_type','loan_amount','latitude','longitude','gps_accuracy','gps_captured_at','notes'], required:['customer_name'] },
 tickets: { table:'tickets', fields:['customer_name','phone','issue','priority','status','assigned_to','due_date','notes'], required:['customer_name','issue'] },
 visits: { table:'visits', fields:['customer_name','address','visit_date','technician','purpose','status','notes'], required:['customer_name'] },
 invoices: { table:'invoices', fields:['invoice_no','customer_name','issue_date','due_date','amount','status','notes'], required:['invoice_no','customer_name'] },
 staff: { table:'staff', fields:['name','phone','email','department','role_title','status'], required:['name'] }
};

// Staff incentive system: additive, backward-compatible schema.
for (const table of ['leads','solar_leads']) {
 const cols=db.prepare(`PRAGMA table_info(${table})`).all().map(c=>c.name);
 if(!cols.includes('lead_generated_by')) db.exec(`ALTER TABLE ${table} ADD COLUMN lead_generated_by INTEGER REFERENCES users(id)`);
}
for (const table of ['leads','solar_leads']) {
 const cols=db.prepare(`PRAGMA table_info(${table})`).all().map(c=>c.name);
 if(!cols.includes('entered_by_user_id')) db.exec(`ALTER TABLE ${table} ADD COLUMN entered_by_user_id INTEGER REFERENCES users(id)`);
 db.prepare(`UPDATE ${table} SET entered_by_user_id=(SELECT user_id FROM audit_log a WHERE a.entity=? AND a.entity_id=${table}.id AND a.action='create' ORDER BY a.id LIMIT 1) WHERE entered_by_user_id IS NULL`).run(table);
}

db.exec(`
CREATE TABLE IF NOT EXISTS incentive_settings (
 id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL DEFAULT 0,
 global_percentage TEXT NOT NULL DEFAULT '2.00', effective_from TEXT NOT NULL DEFAULT (date('now')),
 updated_by INTEGER REFERENCES users(id), updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT OR IGNORE INTO incentive_settings(id,enabled,global_percentage,effective_from) VALUES(1,0,'2.00',date('now'));
CREATE TABLE IF NOT EXISTS project_work (
 id INTEGER PRIMARY KEY AUTOINCREMENT, lead_type TEXT NOT NULL CHECK(lead_type IN ('leads','solar_leads')),
 lead_id INTEGER NOT NULL, work_amount_paise INTEGER NOT NULL CHECK(work_amount_paise>=0),
 status TEXT NOT NULL DEFAULT 'Pending' CHECK(status IN ('Pending','In Progress','Completed')),
 completion_notes TEXT, completed_by INTEGER REFERENCES users(id), completed_at TEXT,
 confirmed_by INTEGER REFERENCES users(id), confirmed_at TEXT,
 created_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(lead_type,lead_id)
);
CREATE TABLE IF NOT EXISTS project_payments (
 id INTEGER PRIMARY KEY AUTOINCREMENT, lead_type TEXT NOT NULL CHECK(lead_type IN ('leads','solar_leads')),
 lead_id INTEGER NOT NULL, amount_paise INTEGER NOT NULL CHECK(amount_paise>0),
 payment_date TEXT NOT NULL, payment_method TEXT NOT NULL, reference TEXT, notes TEXT,
 status TEXT NOT NULL DEFAULT 'Verified' CHECK(status IN ('Pending','Verified','Reversed','Refunded','Failed')),
 verified_by INTEGER REFERENCES users(id), verified_at TEXT,
 recorded_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS incentives (
 id INTEGER PRIMARY KEY AUTOINCREMENT, lead_type TEXT NOT NULL CHECK(lead_type IN ('leads','solar_leads')),
 lead_id INTEGER NOT NULL, staff_user_id INTEGER NOT NULL REFERENCES users(id),
 work_amount_paise INTEGER NOT NULL DEFAULT 0, percentage_snapshot TEXT NOT NULL DEFAULT '0.00',
 calculated_paise INTEGER NOT NULL DEFAULT 0, eligible_at TEXT,
 approval_status TEXT NOT NULL DEFAULT 'Work Pending',
 approved_paise INTEGER, approved_by INTEGER REFERENCES users(id), approved_at TEXT,
 paid_paise INTEGER NOT NULL DEFAULT 0, payment_status TEXT NOT NULL DEFAULT 'Unpaid',
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(lead_type,lead_id)
);
CREATE TABLE IF NOT EXISTS incentive_payments (
 id INTEGER PRIMARY KEY AUTOINCREMENT, incentive_id INTEGER NOT NULL REFERENCES incentives(id),
 amount_paise INTEGER NOT NULL CHECK(amount_paise>0), payment_date TEXT NOT NULL,
 payment_method TEXT NOT NULL, reference TEXT, notes TEXT, recorded_by INTEGER REFERENCES users(id),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS incentive_audit (
 id INTEGER PRIMARY KEY AUTOINCREMENT, incentive_id INTEGER REFERENCES incentives(id),
 action TEXT NOT NULL, old_value TEXT, new_value TEXT, reason TEXT,
 performed_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS incentive_monthly_closings (
 id INTEGER PRIMARY KEY AUTOINCREMENT, month INTEGER NOT NULL, year INTEGER NOT NULL,
 total_calculated_paise INTEGER NOT NULL, total_approved_paise INTEGER NOT NULL,
 total_paid_paise INTEGER NOT NULL, total_pending_paise INTEGER NOT NULL,
 snapshot_data TEXT NOT NULL, closed_by INTEGER REFERENCES users(id),
 closed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, status TEXT NOT NULL DEFAULT 'Closed',
 UNIQUE(month,year)
);
CREATE INDEX IF NOT EXISTS idx_incentives_staff ON incentives(staff_user_id,created_at);
CREATE INDEX IF NOT EXISTS idx_incentives_status ON incentives(approval_status,payment_status);
CREATE INDEX IF NOT EXISTS idx_project_payments_lead ON project_payments(lead_type,lead_id,status);

CREATE TABLE IF NOT EXISTS lead_beneficiaries (
 id INTEGER PRIMARY KEY AUTOINCREMENT, lead_type TEXT NOT NULL CHECK(lead_type IN ('leads','solar_leads')),
 lead_id INTEGER NOT NULL, staff_user_id INTEGER REFERENCES users(id), office_no_incentive INTEGER NOT NULL DEFAULT 0,
 created_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(lead_type,lead_id,staff_user_id)
);
CREATE TABLE IF NOT EXISTS incentive_allocations (
 id INTEGER PRIMARY KEY AUTOINCREMENT, incentive_id INTEGER NOT NULL REFERENCES incentives(id),
 staff_user_id INTEGER NOT NULL REFERENCES users(id), calculated_paise INTEGER NOT NULL DEFAULT 0,
 approved_paise INTEGER, paid_paise INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(incentive_id,staff_user_id)
);
CREATE TABLE IF NOT EXISTS incentive_allocation_audit (
 id INTEGER PRIMARY KEY AUTOINCREMENT, incentive_id INTEGER NOT NULL REFERENCES incentives(id),
 old_staff_ids TEXT, new_staff_ids TEXT, reason TEXT NOT NULL, performed_by INTEGER REFERENCES users(id),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_beneficiaries_lead ON lead_beneficiaries(lead_type,lead_id);
CREATE INDEX IF NOT EXISTS idx_allocations_staff ON incentive_allocations(staff_user_id,incentive_id);
-- Remove invalid legacy beneficiary links (admin/inactive/deleted users); retain financial history.
DELETE FROM lead_beneficiaries WHERE staff_user_id IS NOT NULL AND staff_user_id NOT IN
 (SELECT id FROM users WHERE active=1 AND (role IN ('admin','manager','staff') OR id=2));
UPDATE incentive_allocations SET active=0 WHERE staff_user_id NOT IN
 (SELECT id FROM users WHERE active=1 AND (role IN ('admin','manager','staff') OR id=2));
INSERT OR IGNORE INTO lead_beneficiaries(lead_type,lead_id,staff_user_id,office_no_incentive,created_by)
 SELECT 'leads',l.id,l.lead_generated_by,0,l.entered_by_user_id FROM leads l JOIN users u ON u.id=l.lead_generated_by AND u.active=1 AND (u.role IN ('admin','manager','staff') OR u.id=2);
INSERT OR IGNORE INTO lead_beneficiaries(lead_type,lead_id,staff_user_id,office_no_incentive,created_by)
 SELECT 'solar_leads',l.id,l.lead_generated_by,0,l.entered_by_user_id FROM solar_leads l JOIN users u ON u.id=l.lead_generated_by AND u.active=1 AND (u.role IN ('admin','manager','staff') OR u.id=2);
INSERT OR IGNORE INTO lead_beneficiaries(lead_type,lead_id,staff_user_id,office_no_incentive,created_by)
 SELECT i.lead_type,i.lead_id,i.staff_user_id,0,NULL FROM incentives i
 JOIN users u ON u.id=i.staff_user_id AND u.active=1 AND (u.role IN ('admin','manager','staff') OR u.id=2)
 WHERE i.staff_user_id IS NOT NULL AND NOT EXISTS(
  SELECT 1 FROM lead_beneficiaries b WHERE b.lead_type=i.lead_type AND b.lead_id=i.lead_id
 );
INSERT OR IGNORE INTO incentive_allocations(incentive_id,staff_user_id,calculated_paise,approved_paise,paid_paise)
 SELECT id,staff_user_id,calculated_paise,approved_paise,paid_paise FROM incentives WHERE staff_user_id IS NOT NULL;
`);
const allocationCols=db.prepare('PRAGMA table_info(incentive_allocations)').all().map(c=>c.name);
if(!allocationCols.includes('active'))db.exec('ALTER TABLE incentive_allocations ADD COLUMN active INTEGER NOT NULL DEFAULT 1');


for (const table of ['leads','solar_leads']) {
 const cols=db.prepare(`PRAGMA table_info(${table})`).all().map(c=>c.name);
 if(!cols.includes('advance_payment')) db.exec(`ALTER TABLE ${table} ADD COLUMN advance_payment REAL NOT NULL DEFAULT 0`);
}

const solarLeadCols=db.prepare('PRAGMA table_info(solar_leads)').all().map(c=>c.name);
if(!solarLeadCols.includes('documentation_transferred')) db.exec('ALTER TABLE solar_leads ADD COLUMN documentation_transferred INTEGER NOT NULL DEFAULT 0');
const documentationStages=['Feasibility','Documentation','Loan – Amount','Material Delivery','Work','Final Documents Submit','Subsidy Redeem'];
function ensureSolarDocumentation(leadId,userId){
 const lead=db.prepare('SELECT * FROM solar_leads WHERE id=?').get(leadId);
 if(!lead || lead.status!=='Won') return null;
 let doc=db.prepare('SELECT * FROM solar_documentation WHERE solar_lead_id=?').get(leadId);
 if(!doc){
  const result=db.prepare('INSERT INTO solar_documentation(solar_lead_id,created_by) VALUES(?,?)').run(leadId,userId||null);
  doc=db.prepare('SELECT * FROM solar_documentation WHERE id=?').get(result.lastInsertRowid);
  const insert=db.prepare('INSERT OR IGNORE INTO solar_documentation_stages(documentation_id,stage_name,status,amount) VALUES(?,?,?,?)');
  documentationStages.forEach(stage=>insert.run(doc.id,stage,'Pending',stage==='Loan – Amount'?(lead.loan_amount||null):null));
  db.prepare('UPDATE solar_leads SET documentation_transferred=1 WHERE id=?').run(leadId);
 } else if(doc.returned_at){
  db.prepare('UPDATE solar_documentation SET returned_at=NULL WHERE id=?').run(doc.id);
  db.prepare('UPDATE solar_leads SET documentation_transferred=1 WHERE id=?').run(leadId);
 }
 return db.prepare('SELECT * FROM solar_documentation WHERE id=?').get(doc.id);
}

try { db.exec('ALTER TABLE solar_documentation ADD COLUMN returned_at TEXT'); } catch(e) { if(!String(e.message).includes('duplicate column')) throw e; }
const solarInstallmentCols=db.prepare('PRAGMA table_info(solar_leads)').all().map(c=>c.name);
for(const [column,definition] of [['loan_payment_1','REAL NOT NULL DEFAULT 0'],['loan_payment_2','REAL NOT NULL DEFAULT 0'],['balance_amount','REAL NOT NULL DEFAULT 0']]){
 if(!solarInstallmentCols.includes(column))db.exec(`ALTER TABLE solar_leads ADD COLUMN ${column} ${definition}`);
}
function syncSolarLeadBalance(leadId){
 const lead=db.prepare('SELECT value,advance_payment,payment_type,loan_payment_1,loan_payment_2 FROM solar_leads WHERE id=?').get(leadId);
 if(!lead)return null;
 const received=Number(lead.loan_payment_1||0)+Number(lead.loan_payment_2||0);
 const balance=Number(lead.value||0)-Number(lead.advance_payment||0)-(lead.payment_type==='Loan'?received:0);
 db.prepare('UPDATE solar_leads SET balance_amount=? WHERE id=?').run(balance,leadId);
 return balance;
}
db.prepare('SELECT id FROM solar_leads').all().forEach(x=>syncSolarLeadBalance(x.id));
const defaultServiceCategories=['CCTV','Inverter','Water Purifier','Solar','Networking','Automation','Others'];

db.exec(`
CREATE TABLE IF NOT EXISTS password_reset_codes (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 user_id INTEGER NOT NULL,
 code_hash TEXT NOT NULL,
 expires_at TEXT NOT NULL,
 used_at TEXT,
 attempts INTEGER NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_password_reset_user ON password_reset_codes(user_id,created_at DESC);
`);
const insertServiceCategory=db.prepare('INSERT OR IGNORE INTO lead_service_categories(name,sort_order) VALUES(?,?)');
defaultServiceCategories.forEach((name,i)=>insertServiceCategory.run(name,i));

// Solar lead-linked field work. Kept separate from ticket tasks so existing service workflows remain unchanged.
db.exec(`
CREATE TABLE IF NOT EXISTS solar_work_tasks (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 solar_lead_id INTEGER NOT NULL,
 title TEXT NOT NULL,
 description TEXT,
 due_date TEXT,
 created_by INTEGER,
 status TEXT NOT NULL DEFAULT 'Assigned',
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(solar_lead_id) REFERENCES solar_leads(id) ON DELETE RESTRICT,
 FOREIGN KEY(created_by) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS solar_work_assignments (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 task_id INTEGER NOT NULL,
 staff_id INTEGER NOT NULL,
 status TEXT NOT NULL DEFAULT 'Assigned',
 progress INTEGER NOT NULL DEFAULT 0,
 staff_notes TEXT,
 assigned_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 active INTEGER NOT NULL DEFAULT 1,
 UNIQUE(task_id,staff_id),
 FOREIGN KEY(task_id) REFERENCES solar_work_tasks(id) ON DELETE CASCADE,
 FOREIGN KEY(staff_id) REFERENCES staff(id) ON DELETE RESTRICT
);
`);



// Sales lead-linked field work. Mirrors Solar work assignment without changing ticket tasks.
db.exec(`
CREATE TABLE IF NOT EXISTS sales_work_tasks (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 sales_lead_id INTEGER NOT NULL,
 title TEXT NOT NULL,
 description TEXT,
 due_date TEXT,
 created_by INTEGER,
 status TEXT NOT NULL DEFAULT 'Assigned',
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(sales_lead_id) REFERENCES leads(id) ON DELETE RESTRICT,
 FOREIGN KEY(created_by) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS sales_work_assignments (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 task_id INTEGER NOT NULL,
 staff_id INTEGER NOT NULL,
 status TEXT NOT NULL DEFAULT 'Assigned',
 progress INTEGER NOT NULL DEFAULT 0,
 staff_notes TEXT,
 assigned_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 active INTEGER NOT NULL DEFAULT 1,
 UNIQUE(task_id,staff_id),
 FOREIGN KEY(task_id) REFERENCES sales_work_tasks(id) ON DELETE CASCADE,
 FOREIGN KEY(staff_id) REFERENCES staff(id) ON DELETE RESTRICT
);
`);

// Password-management schema migration (safe for existing databases).
const userColumns = db.prepare('PRAGMA table_info(users)').all().map(c=>c.name);
if (!userColumns.includes('must_change_password')) db.exec('ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0');
if (!userColumns.includes('password_version')) db.exec('ALTER TABLE users ADD COLUMN password_version INTEGER NOT NULL DEFAULT 0');
if (!userColumns.includes('is_demo')) db.exec('ALTER TABLE users ADD COLUMN is_demo INTEGER NOT NULL DEFAULT 0');
db.exec(`CREATE TABLE IF NOT EXISTS password_audit_log (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 actor_user_id INTEGER,
 target_user_id INTEGER NOT NULL,
 target_role TEXT NOT NULL,
 action TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`);

const roles = { admin: 3, manager: 2, staff: 1 };
// Immutable owner account identity verified from the existing users table (id=2).
const OWNER_USER_ID = 2;
// The designated System Administrator account is intentionally excluded from operational staff selection.
const SYSTEM_ADMIN_USER_ID = 1;
// Global operational staff-selector policy: active Admin, Manager and Staff accounts are selectable,
// except protected System Administrator accounts, including legacy duplicate-name accounts.
const OPERATIONAL_USER_SELECTOR_WHERE = "active=1 AND role IN ('admin','manager','staff') AND id<>1 AND lower(trim(name))<>'system administrator'";
const isOwnerAccount = user => Number(user?.id) === OWNER_USER_ID;
const isDemoAccount = user => Number(user?.is_demo) === 1;
const isAdminAccount = user => ['admin','manager'].includes(user?.role) || isOwnerAccount(user) || isDemoAccount(user);
const hasStaffPrivileges = user => user?.role === 'staff' || isOwnerAccount(user);
const hasProjectManagementAccess = user => ['admin','manager'].includes(user?.role) || isOwnerAccount(user) || isDemoAccount(user);
// SaharaFlow Project Management v1 additive migration. Existing CRM tables are untouched.
db.exec(`
CREATE TABLE IF NOT EXISTS pm_schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS projects(
 id INTEGER PRIMARY KEY AUTOINCREMENT, project_code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, project_type TEXT NOT NULL,
 customer_name TEXT NOT NULL, contact_person TEXT, phone TEXT, location TEXT, description TEXT,
 project_value_paise INTEGER NOT NULL DEFAULT 0, estimated_material_paise INTEGER NOT NULL DEFAULT 0,
 estimated_structure_paise INTEGER NOT NULL DEFAULT 0, estimated_labour_paise INTEGER NOT NULL DEFAULT 0,
 estimated_expenses_paise INTEGER NOT NULL DEFAULT 0, start_date TEXT, expected_completion_date TEXT,
 project_manager_id INTEGER REFERENCES users(id), assigned_staff_json TEXT NOT NULL DEFAULT '[]',
 status TEXT NOT NULL DEFAULT 'Planning', progress INTEGER NOT NULL DEFAULT 0,
 material_mode TEXT NOT NULL DEFAULT 'consolidated', source_module TEXT, source_id INTEGER,
 closed_at TEXT, created_by INTEGER REFERENCES users(id), updated_by INTEGER REFERENCES users(id),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_projects_source_lookup ON projects(source_module,source_id);
CREATE INDEX IF NOT EXISTS idx_projects_status ON projects(status,project_type);
CREATE TABLE IF NOT EXISTS project_revenue_adjustments(
 id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL REFERENCES projects(id),
 amount_paise INTEGER NOT NULL CHECK(amount_paise<>0), reason TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active','Reversed')),
 created_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 reversed_by INTEGER REFERENCES users(id), reversed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_project_revenue_adjustments ON project_revenue_adjustments(project_id,status);

CREATE TABLE IF NOT EXISTS project_material_entries(
 id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL REFERENCES projects(id), category TEXT NOT NULL,
 entry_mode TEXT NOT NULL DEFAULT 'consolidated', material_name TEXT, description TEXT NOT NULL,
 quantity REAL, unit TEXT, unit_price_paise INTEGER, amount_paise INTEGER NOT NULL CHECK(amount_paise>=0),
 supplier TEXT, invoice_no TEXT, purchase_date TEXT, payment_status TEXT DEFAULT 'Pending', attachment TEXT,
 inventory_issue_id INTEGER, reversed INTEGER NOT NULL DEFAULT 0, remarks TEXT, created_by INTEGER REFERENCES users(id),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS project_structure_work(
 id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL REFERENCES projects(id), description TEXT NOT NULL,
 fabrication_paise INTEGER NOT NULL DEFAULT 0, installation_paise INTEGER NOT NULL DEFAULT 0, transport_paise INTEGER NOT NULL DEFAULT 0,
 vendor TEXT, work_date TEXT, attachment TEXT, remarks TEXT, reversed INTEGER NOT NULL DEFAULT 0,
 created_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS project_labour(
 id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL REFERENCES projects(id), staff_user_id INTEGER REFERENCES users(id),
 contractor TEXT, work_type TEXT, description TEXT NOT NULL, work_location TEXT, method TEXT NOT NULL CHECK(method IN ('daily','fixed')),
 days REAL, daily_rate_paise INTEGER, fixed_amount_paise INTEGER, amount_paise INTEGER NOT NULL CHECK(amount_paise>=0),
 work_date TEXT, remarks TEXT, reversed INTEGER NOT NULL DEFAULT 0, created_by INTEGER REFERENCES users(id),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS project_labour_staff(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 labour_id INTEGER NOT NULL REFERENCES project_labour(id),
 staff_user_id INTEGER NOT NULL REFERENCES users(id),
 allocated_amount_paise INTEGER NOT NULL DEFAULT 0 CHECK(allocated_amount_paise>=0),
 UNIQUE(labour_id,staff_user_id)
);
CREATE INDEX IF NOT EXISTS idx_pm_labour_staff_staff ON project_labour_staff(staff_user_id,labour_id);
CREATE TABLE IF NOT EXISTS project_expenses(
 id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL REFERENCES projects(id), category TEXT NOT NULL,
 description TEXT NOT NULL, expense_date TEXT, amount_paise INTEGER NOT NULL CHECK(amount_paise>=0), paid_to TEXT,
 payment_method TEXT, payment_status TEXT DEFAULT 'Pending', receipt TEXT, remarks TEXT, reversed INTEGER NOT NULL DEFAULT 0,
 created_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS project_inventory_transactions(
 id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL REFERENCES projects(id), inventory_id INTEGER NOT NULL REFERENCES inventory(id),
 transaction_type TEXT NOT NULL CHECK(transaction_type IN ('Issue','Return','Reversal')), quantity INTEGER NOT NULL CHECK(quantity>0),
 unit_cost_paise INTEGER NOT NULL DEFAULT 0, total_cost_paise INTEGER NOT NULL DEFAULT 0, reference_id INTEGER,
 notes TEXT, performed_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS inventory_stock_adjustments(
 id INTEGER PRIMARY KEY AUTOINCREMENT, inventory_id INTEGER NOT NULL REFERENCES inventory(id),
 previous_quantity INTEGER NOT NULL, adjusted_quantity INTEGER NOT NULL, change_quantity INTEGER NOT NULL,
 reason TEXT NOT NULL, performed_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS project_activity_logs(
 id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL REFERENCES projects(id), action TEXT NOT NULL,
 old_value TEXT, new_value TEXT, reason TEXT, performed_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS project_documents(
 id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL REFERENCES projects(id), document_type TEXT NOT NULL,
 filename TEXT NOT NULL, storage_path TEXT NOT NULL, uploaded_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS project_source_links(
 id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL REFERENCES projects(id), source_module TEXT NOT NULL,
 source_id INTEGER NOT NULL, allow_multiple_reason TEXT, created_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_pm_material_project ON project_material_entries(project_id,reversed);
CREATE INDEX IF NOT EXISTS idx_pm_labour_project ON project_labour(project_id,reversed);
CREATE INDEX IF NOT EXISTS idx_pm_expense_project ON project_expenses(project_id,reversed);
CREATE INDEX IF NOT EXISTS idx_pm_activity_project ON project_activity_logs(project_id,id);
INSERT OR IGNORE INTO pm_schema_migrations(version) VALUES(1);
INSERT OR IGNORE INTO project_labour_staff(labour_id,staff_user_id,allocated_amount_paise)
 SELECT id,staff_user_id,amount_paise FROM project_labour WHERE staff_user_id IS NOT NULL;
`);


// Additional Incentive module – additive, backward-compatible schema.
db.exec(`
CREATE TABLE IF NOT EXISTS additional_incentives (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 work_type TEXT NOT NULL CHECK(work_type IN ('leads','solar_leads','shop_services')),
 work_id INTEGER NOT NULL,
 lead_type TEXT,
 lead_id INTEGER,
 customer_name_snapshot TEXT NOT NULL,
 work_snapshot TEXT NOT NULL,
 work_amount_paise INTEGER NOT NULL DEFAULT 0,
 completion_status_snapshot TEXT,
 verified_payment_paise INTEGER NOT NULL DEFAULT 0,
 payment_verified INTEGER NOT NULL DEFAULT 0,
 total_additional_paise INTEGER NOT NULL,
 admin_notes TEXT,
 approval_status TEXT NOT NULL DEFAULT 'Draft' CHECK(approval_status IN ('Draft','Pending Approval','Approved','On Hold','Rejected','Cancelled','Partially Paid','Paid')),
 eligibility_override INTEGER NOT NULL DEFAULT 0,
 override_reason TEXT,
 approved_paise INTEGER,
 approved_by INTEGER REFERENCES users(id),
 approved_at TEXT,
 approval_notes TEXT,
 created_by INTEGER NOT NULL REFERENCES users(id),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS additional_incentive_allocations (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 additional_incentive_id INTEGER NOT NULL REFERENCES additional_incentives(id),
 staff_user_id INTEGER NOT NULL REFERENCES users(id),
 additional_amount_paise INTEGER NOT NULL CHECK(additional_amount_paise>0),
 approved_paise INTEGER,
 paid_paise INTEGER NOT NULL DEFAULT 0,
 reason TEXT NOT NULL,
 approval_status TEXT NOT NULL DEFAULT 'Pending Approval',
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(additional_incentive_id,staff_user_id)
);
CREATE TABLE IF NOT EXISTS additional_incentive_payments (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 additional_incentive_id INTEGER NOT NULL REFERENCES additional_incentives(id),
 allocation_id INTEGER NOT NULL REFERENCES additional_incentive_allocations(id),
 staff_user_id INTEGER NOT NULL REFERENCES users(id),
 amount_paise INTEGER NOT NULL CHECK(amount_paise>0),
 payment_date TEXT NOT NULL,
 payment_method TEXT NOT NULL,
 reference TEXT,
 notes TEXT,
 recorded_by INTEGER NOT NULL REFERENCES users(id),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS additional_incentive_audit (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 additional_incentive_id INTEGER NOT NULL REFERENCES additional_incentives(id),
 staff_user_id INTEGER,
 action TEXT NOT NULL,
 old_value TEXT,
 new_value TEXT,
 reason TEXT,
 performed_by INTEGER REFERENCES users(id),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_additional_incentive_status ON additional_incentives(approval_status,created_at);
CREATE INDEX IF NOT EXISTS idx_additional_alloc_staff ON additional_incentive_allocations(staff_user_id,additional_incentive_id);
CREATE INDEX IF NOT EXISTS idx_additional_payments_record ON additional_incentive_payments(additional_incentive_id,allocation_id);
`);
const additionalCols=db.prepare('PRAGMA table_info(additional_incentives)').all().map(c=>c.name);
if(!additionalCols.includes('admin_notes'))db.exec('ALTER TABLE additional_incentives ADD COLUMN admin_notes TEXT');
const closingCols=db.prepare('PRAGMA table_info(incentive_monthly_closings)').all().map(c=>c.name);
if(!closingCols.includes('total_additional_paise'))db.exec('ALTER TABLE incentive_monthly_closings ADD COLUMN total_additional_paise INTEGER NOT NULL DEFAULT 0');
if(!closingCols.includes('total_combined_approved_paise'))db.exec('ALTER TABLE incentive_monthly_closings ADD COLUMN total_combined_approved_paise INTEGER NOT NULL DEFAULT 0');
if(!closingCols.includes('total_combined_paid_paise'))db.exec('ALTER TABLE incentive_monthly_closings ADD COLUMN total_combined_paid_paise INTEGER NOT NULL DEFAULT 0');
if(!closingCols.includes('total_combined_pending_paise'))db.exec('ALTER TABLE incentive_monthly_closings ADD COLUMN total_combined_pending_paise INTEGER NOT NULL DEFAULT 0');


function auth(req,res,next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  try {
    if (!token) throw new Error('missing');
    req.user = jwt.verify(token, JWT_SECRET);
    const u = db.prepare('SELECT id,name,email,role,active,is_demo,must_change_password,password_version FROM users WHERE id=?').get(req.user.id);
    if (!u || !u.active) return res.status(401).json({error:'Account disabled'});
    req.user = u; next();
  } catch { return res.status(401).json({error:'Authentication required'}); }
}
function requireRole(minRole) {
  // Admin and Manager share one global management permission set.
  // Staff remains outside management-only routes; the owner account keeps its combined privileges.
  return (req,res,next) => {
    const managementUser = isAdminAccount(req.user);
    // Demo administrators can manage operational modules, but never access the admin control plane.
    const allowed = isDemoAccount(req.user)
      ? minRole !== 'admin'
      : (minRole === 'admin' || minRole === 'manager'
          ? managementUser
          : (roles[req.user.role] >= roles[minRole] || isOwnerAccount(req.user)));
    return allowed ? next() : res.status(403).json({error:'Insufficient permissions'});
  };
}
const permissionModules=['dashboard','customers','leads','solar_leads','tickets','shop_service','field_tasks','visits','invoices','staff','reports','project_management'];
function defaultPermission(role,module,action){
 if(role==='admin') return true;
 if(action==='view') return true;
 if(role==='manager') return module!=='users';
 if(role==='staff') return (action==='edit' && ['leads','solar_leads','tickets','field_tasks','visits'].includes(module)) || (['create','edit'].includes(action) && module==='shop_service');
 return false;
}
function can(req,module,action){
 if(isAdminAccount(req.user))return true;
 if(module==='project_management')return hasProjectManagementAccess(req.user);
 const saved=db.prepare('SELECT allowed FROM user_permissions WHERE user_id=? AND module=? AND action=?').get(req.user.id,module,action);
 if(saved)return !!saved.allowed;
 return defaultPermission(req.user.role,module,action);
}
function requirePermission(module,action){return (req,res,next)=>can(req,module,action)?next():res.status(403).json({error:`Permission denied: ${action} ${module}`});}
function requireProjectManagementAccess(req,res,next){if(!hasProjectManagementAccess(req.user))return res.status(403).json({error:'Project Management is restricted to Admin and Manager accounts.'});next();}
function audit(user, action, entity, entityId) {
  db.prepare('INSERT INTO audit_log(user_id,action,entity,entity_id) VALUES(?,?,?,?)')
    .run(user.id, action, entity, entityId || null);
}

// Backfill legacy lead ownership from the original create audit entry where possible.
for (const [table,entity] of [['leads','leads'],['solar_leads','solar_leads']]) {
 db.prepare(`UPDATE ${table} SET lead_generated_by=(SELECT user_id FROM audit_log a WHERE a.entity=? AND a.entity_id=${table}.id AND a.action='create' AND a.user_id IS NOT NULL ORDER BY a.id ASC LIMIT 1) WHERE lead_generated_by IS NULL`).run(entity);
}
const paise = v => Math.round((Number(v)||0)*100);
const rupees = p => (Number(p||0)/100).toFixed(2);
function incentiveAudit(id,action,oldValue,newValue,reason,actor){
 db.prepare('INSERT INTO incentive_audit(incentive_id,action,old_value,new_value,reason,performed_by) VALUES(?,?,?,?,?,?)')
 .run(id,action,oldValue==null?null:JSON.stringify(oldValue),newValue==null?null:JSON.stringify(newValue),reason||null,actor?.id||null);
}
function getLead(table,id){return db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(id)}
function verifiedPayments(table,id){
 const recorded=db.prepare("SELECT COALESCE(SUM(amount_paise),0) total FROM project_payments WHERE lead_type=? AND lead_id=? AND status='Verified'").get(table,id).total;
 const legacy=db.prepare("SELECT COALESCE(SUM(amount),0) total FROM lead_advance_payments WHERE module=? AND lead_id=?").get(table,id).total;
 const lead=getLead(table,id);
 return recorded + paise(Math.max(Number(legacy||0),Number(lead?.advance_payment||0)));
}
function beneficiaryIds(table,id){
 return db.prepare('SELECT staff_user_id FROM lead_beneficiaries WHERE lead_type=? AND lead_id=? AND office_no_incentive=0 AND staff_user_id IS NOT NULL ORDER BY staff_user_id').all(table,id).map(x=>x.staff_user_id);
}
function setLeadBeneficiaries(table,id,ids,actor,reason='Lead beneficiary selection updated',allowApproved=false){
 const unique=[...new Set((ids||[]).map(Number))].filter(Number.isInteger).sort((a,b)=>a-b);
 if(unique.length>20)throw new Error('Select no more than 20 beneficiary staff members.');
 const valid=unique.length?db.prepare(`SELECT id FROM users WHERE ${OPERATIONAL_USER_SELECTOR_WHERE} AND id IN (${unique.map(()=>'?').join(',')})`).all(...unique).map(x=>x.id):[];
 if(valid.length!==unique.length)throw new Error('One or more selected staff accounts are invalid or inactive.');
 const old=beneficiaryIds(table,id);
 const inc=db.prepare('SELECT * FROM incentives WHERE lead_type=? AND lead_id=?').get(table,id);
 if(inc && ['Approved','Paid','Partially Paid'].includes(inc.approval_status) && !allowApproved && JSON.stringify(old)!==JSON.stringify([...unique].sort((a,b)=>a-b))){
  throw new Error('This incentive is already approved or paid. Use the authorized attribution correction workflow.');
 }
 const tx=db.transaction(()=>{
  db.prepare('DELETE FROM lead_beneficiaries WHERE lead_type=? AND lead_id=?').run(table,id);
  const ins=db.prepare('INSERT INTO lead_beneficiaries(lead_type,lead_id,staff_user_id,office_no_incentive,created_by) VALUES(?,?,?,?,?)');
  if(unique.length)for(const sid of unique)ins.run(table,id,sid,0,actor.id);
  else ins.run(table,id,null,1,actor.id);
  if(inc){
   db.prepare('INSERT INTO incentive_allocation_audit(incentive_id,old_staff_ids,new_staff_ids,reason,performed_by) VALUES(?,?,?,?,?)')
    .run(inc.id,JSON.stringify(old),JSON.stringify(unique),reason,actor.id);
   incentiveAudit(inc.id,'beneficiary_attribution_changed',old,unique,reason,actor);
   if(['Approved','Paid','Partially Paid'].includes(inc.approval_status)){
    db.prepare("UPDATE incentives SET approval_status='Adjustment Required',updated_at=CURRENT_TIMESTAMP WHERE id=?").run(inc.id);
   }else{
    db.prepare('UPDATE incentive_allocations SET active=0 WHERE incentive_id=?').run(inc.id);
    db.prepare('UPDATE incentives SET staff_user_id=? WHERE id=?').run(unique[0]||inc.staff_user_id,inc.id);
   }
  }
 });
 tx();
 return unique;
}
function syncIncentive(table,id,actor){
 const lead=getLead(table,id); if(!lead)return null;
 let row=db.prepare('SELECT * FROM incentives WHERE lead_type=? AND lead_id=?').get(table,id);
 const settings=db.prepare('SELECT * FROM incentive_settings WHERE id=1').get();
 let ids=beneficiaryIds(table,id);
 // Accounts may be deactivated or change role after migration. Exclude stale links safely.
 if(ids.length){
  const validNow=db.prepare(`SELECT id FROM users WHERE ${OPERATIONAL_USER_SELECTOR_WHERE} AND id IN (${ids.map(()=>'?').join(',')})`).all(...ids).map(x=>x.id);
  const invalid=ids.filter(sid=>!validNow.includes(sid));
  if(invalid.length){
   db.prepare(`DELETE FROM lead_beneficiaries WHERE lead_type=? AND lead_id=? AND staff_user_id IN (${invalid.map(()=>'?').join(',')})`).run(table,id,...invalid);
   if(row) {
    db.prepare(`UPDATE incentive_allocations SET active=0 WHERE incentive_id=? AND staff_user_id IN (${invalid.map(()=>'?').join(',')})`).run(row.id,...invalid);
    incentiveAudit(row.id,'inactive_beneficiary_excluded',invalid,validNow,'Inactive or non-staff beneficiary excluded during synchronization',actor);
   }
   ids=beneficiaryIds(table,id);
  }
 }
 if(!ids.length && lead.lead_generated_by){
  // Legacy attribution is migrated only when it identifies an active staff/manager.
  const legacyStaff=db.prepare("SELECT id FROM users WHERE id=? AND active=1 AND (role IN ('admin','manager','staff') OR id=2)").get(lead.lead_generated_by);
  if(legacyStaff){
   setLeadBeneficiaries(table,id,[legacyStaff.id],actor,'Migrated existing single-staff attribution');
   ids=beneficiaryIds(table,id);
  }else{
   db.prepare('INSERT OR IGNORE INTO lead_beneficiaries(lead_type,lead_id,staff_user_id,office_no_incentive,created_by) VALUES(?,?,NULL,1,?)').run(table,id,actor?.id||null);
  }
 }
 if(!row && ids.length){
  const rate=settings.enabled?settings.global_percentage:'0.00';
  const amount=paise(lead.value);
  const result=db.prepare(`INSERT INTO incentives(lead_type,lead_id,staff_user_id,work_amount_paise,percentage_snapshot,calculated_paise,approval_status)
   VALUES(?,?,?,?,?,?,?)`).run(table,id,ids[0],amount,rate,Math.round(amount*Number(rate)/100), 'Work Pending');
  row=db.prepare('SELECT * FROM incentives WHERE id=?').get(result.lastInsertRowid);
  incentiveAudit(row.id,'created',null,{staff_user_ids:ids,work_amount_paise:amount,percentage:rate},'Incentive entitlement created',actor);
 }
 if(!row)return null;
 const work=db.prepare('SELECT * FROM project_work WHERE lead_type=? AND lead_id=?').get(table,id);
 const paid=verifiedPayments(table,id);
 const amount=work?work.work_amount_paise:paise(lead.value);
 const finalized=['Approved','Paid','Partially Paid','Adjustment Required','On Hold','Rejected'].includes(row.approval_status);
 const rate=Number(!finalized && settings.enabled ? settings.global_percentage : (row.percentage_snapshot||0));
 const calc=Math.round(amount*rate/100);
 let status='Work Pending';
 if(!ids.length)status='Not Eligible';
 else if(!settings.enabled || settings.effective_from>new Date().toISOString().slice(0,10)) status='Not Eligible';
 else if(!work || work.status!=='Completed') status='Work Pending';
 else if(paid<amount) status='Payment Pending';
 else status='Eligible for Approval';
 if(['Approved','Paid','Partially Paid'].includes(row.approval_status) &&
    (amount!==row.work_amount_paise || calc!==row.calculated_paise || paid<amount)){
   status='Adjustment Required';
   incentiveAudit(row.id,'source_changed_after_approval',{amount:row.work_amount_paise,calculated:row.calculated_paise,payment_status:row.payment_status},{amount,calculated:calc,verified_payments:paid},'Underlying project data changed after approval',actor);
  } else if(!['Approved','Paid','Partially Paid','Adjustment Required','On Hold','Rejected'].includes(row.approval_status)){
   db.prepare(`UPDATE incentives SET staff_user_id=?,work_amount_paise=?,percentage_snapshot=?,calculated_paise=?,approval_status=?,eligible_at=CASE WHEN ?='Eligible for Approval' AND eligible_at IS NULL THEN CURRENT_TIMESTAMP ELSE eligible_at END,updated_at=CURRENT_TIMESTAMP WHERE id=?`)
    .run(ids[0]||row.staff_user_id,amount,rate.toFixed(2),calc,status,status,row.id);
   // Equal split in integer paise; the first N-1 receive floor and the final beneficiary receives the remainder.
   if(!ids.length)db.prepare('UPDATE incentive_allocations SET active=0 WHERE incentive_id=?').run(row.id);
   else {
    const base=Math.floor(calc/ids.length), remainder=calc-base*ids.length;
    const up=db.prepare(`INSERT INTO incentive_allocations(incentive_id,staff_user_id,calculated_paise) VALUES(?,?,?)
     ON CONFLICT(incentive_id,staff_user_id) DO UPDATE SET calculated_paise=excluded.calculated_paise,active=1`);
    ids.forEach((sid,i)=>up.run(row.id,sid,base+(i===ids.length-1?remainder:0)));
    db.prepare(`UPDATE incentive_allocations SET active=0 WHERE incentive_id=? AND staff_user_id NOT IN (${ids.map(()=>'?').join(',')})`).run(row.id,...ids);
   }
  }
 return db.prepare('SELECT * FROM incentives WHERE id=?').get(row.id);
}

function requireIncentiveAdmin(req,res,next){
 if(isDemoAccount(req.user))return res.status(403).json({error:'Demo accounts cannot access incentive administration.'});
 if(!isAdminAccount(req.user))return res.status(403).json({error:'Admin access required'});
 next();
}
function isIncentiveBeneficiary(user,incentiveId){
 const id=Number(incentiveId);
 return !!db.prepare('SELECT 1 FROM incentive_allocations WHERE incentive_id=? AND staff_user_id=? AND active=1').get(id,user.id)
   || !!db.prepare('SELECT 1 FROM incentives WHERE id=? AND staff_user_id=?').get(id,user.id);
}
function isAdditionalIncentiveBeneficiary(user,incentiveId){
 return !!db.prepare('SELECT 1 FROM additional_incentive_allocations WHERE additional_incentive_id=? AND staff_user_id=?').get(Number(incentiveId),user.id);
}
function leadInfo(table,id){
 return db.prepare(`SELECT id,customer_name,phone,value,lead_generated_by FROM ${table} WHERE id=?`).get(id);
}

// Quotation Management Phase 1 APIs: central categories, item master and company profile.

// Phase 2 customer lookup: combines Customer Management, Sales Leads and Solar Leads.
app.get('/api/quotation/customers/search',auth,(req,res)=>{
 try{
  const q=String(req.query.q||'').trim(),like='%'+q+'%';
  // Empty query returns a small recent-customer list for touch devices; typed queries search all sources.
  if(!q){
   const recent=db.prepare(`SELECT id,name,phone,email,address,company,'customers' source_module,NULL source_id FROM customers ORDER BY id DESC LIMIT 20`).all();
   return res.json(recent);
  }
  if(q.length<2)return res.json([]);
  const customers=db.prepare(`SELECT id,name,phone,email,address,company,'customers' source_module,NULL source_id FROM customers
    WHERE name LIKE ? OR phone LIKE ? OR email LIKE ? ORDER BY name LIMIT 30`).all(like,like,like);
  const sales=db.prepare(`SELECT id,customer_name name,phone,email,address,NULL company,'leads' source_module,id source_id FROM leads
    WHERE customer_name LIKE ? OR phone LIKE ? OR email LIKE ? ORDER BY id DESC LIMIT 30`).all(like,like,like);
  const solar=db.prepare(`SELECT id,customer_name name,phone,email,location address,NULL company,'solar_leads' source_module,id source_id FROM solar_leads
    WHERE customer_name LIKE ? OR phone LIKE ? OR email LIKE ? ORDER BY id DESC LIMIT 30`).all(like,like,like);
  const seen=new Set(),out=[];
  for(const x of [...customers,...sales,...solar]){
   const key=String(x.phone||'').replace(/\D/g,'')||`${x.source_module}:${x.source_id||x.id}`;
   if(seen.has(key))continue;seen.add(key);out.push(x);
  }
  res.json(out.slice(0,40));
 }catch(e){res.status(500).json({error:e.message})}
});
app.get('/api/quotation/items/options',auth,(req,res)=>{
 try{
  const rows=db.prepare(`SELECT i.id,i.category_id,c.name category_name,i.name,i.brand,i.model,i.description,i.unit,i.default_price_paise,i.gst_rate,i.active
   FROM quotation_items i JOIN quotation_categories c ON c.id=i.category_id WHERE COALESCE(i.active,1)=1 AND COALESCE(c.active,1)=1 ORDER BY c.sort_order,c.name,i.name`).all();
  res.setHeader('Cache-Control','no-store, no-cache, must-revalidate, proxy-revalidate');
  res.json(rows);
 }catch(e){console.error('Quotation item options failed:',e);res.status(500).json({error:'Unable to load quotation items. Please retry.'})}
});
app.get('/api/quotations',auth,(req,res)=>{
 try{
  res.setHeader('Cache-Control','no-store, no-cache, must-revalidate, proxy-revalidate');
  const rows=db.prepare(`SELECT q.*,u.name prepared_by_name FROM quotations q LEFT JOIN users u ON u.id=q.prepared_by ${isAdminAccount(req.user)?'':'WHERE q.prepared_by='+Number(req.user.id)}
   ORDER BY q.id DESC LIMIT 500`).all();
  res.json(rows);
 }catch(e){res.status(500).json({error:e.message})}
});
app.get('/api/quotations/dashboard-kpis',auth,(req,res)=>{
 try{
  const where=isAdminAccount(req.user)?'':'WHERE prepared_by=?';
  const args=isAdminAccount(req.user)?[]:[req.user.id];
  const total=db.prepare(`SELECT COUNT(*) n FROM quotations ${where}`).get(...args).n;
  const approved=db.prepare(`SELECT COUNT(*) n FROM quotations ${where?where+' AND status=?':'WHERE status=?'}`).get(...args,'Approved').n;
  const followWhere=isAdminAccount(req.user)?"WHERE f.status='Pending'":"WHERE f.status='Pending' AND q.prepared_by=?";
  const pendingFollowups=db.prepare(`SELECT COUNT(DISTINCT f.quotation_id) n FROM quotation_followups f JOIN quotations q ON q.id=f.quotation_id ${followWhere}`).get(...(isAdminAccount(req.user)?[]:[req.user.id])).n;
  res.setHeader('Cache-Control','no-store, no-cache, must-revalidate, proxy-revalidate');
  res.json({total,pendingFollowups,approved});
 }catch(e){res.status(500).json({error:'Unable to load quotation dashboard KPIs: '+e.message})}
});
app.get('/api/quotations/:id',auth,(req,res)=>{
 try{
  const q=db.prepare(`SELECT q.*,u.name prepared_by_name FROM quotations q LEFT JOIN users u ON u.id=q.prepared_by WHERE q.id=?`).get(Number(req.params.id));
  if(!q)return res.status(404).json({error:'Quotation not found.'});
  if(!quotationVisibleToUser(q,req.user))return res.status(403).json({error:'Permission denied.'});
  const lines=db.prepare('SELECT * FROM quotation_lines WHERE quotation_id=? ORDER BY id').all(q.id);
  const charges=db.prepare('SELECT * FROM quotation_charges WHERE quotation_id=? ORDER BY id').all(q.id);res.json({...q,items:lines,charges,gst_breakdown:JSON.parse(q.gst_breakdown_json||'[]')});
 }catch(e){res.status(500).json({error:e.message})}
});
// Phase 4 export helpers: minimal standards-compliant XLSX package (OOXML + ZIP).
function qXml(v){return String(v??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;')}
function qCrc32(buf){let c=0xffffffff;for(const b of buf){c^=b;for(let k=0;k<8;k++)c=(c>>>1)^((c&1)?0xedb88320:0)}return (c^0xffffffff)>>>0}
function qZip(files){const z=require('zlib'),locals=[],centrals=[];let offset=0;for(const [name,content] of Object.entries(files)){const n=Buffer.from(name),raw=Buffer.from(content),data=z.deflateRawSync(raw),crc=qCrc32(raw),lh=Buffer.alloc(30);lh.writeUInt32LE(0x04034b50,0);lh.writeUInt16LE(20,4);lh.writeUInt16LE(0,6);lh.writeUInt16LE(8,8);lh.writeUInt32LE(crc,14);lh.writeUInt32LE(data.length,18);lh.writeUInt32LE(raw.length,22);lh.writeUInt16LE(n.length,26);locals.push(lh,n,data);const ch=Buffer.alloc(46);ch.writeUInt32LE(0x02014b50,0);ch.writeUInt16LE(20,4);ch.writeUInt16LE(20,6);ch.writeUInt16LE(0,8);ch.writeUInt16LE(8,10);ch.writeUInt32LE(crc,16);ch.writeUInt32LE(data.length,20);ch.writeUInt32LE(raw.length,24);ch.writeUInt16LE(n.length,28);ch.writeUInt32LE(offset,42);centrals.push(ch,n);offset+=lh.length+n.length+data.length}const central=Buffer.concat(centrals),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(Object.keys(files).length,8);end.writeUInt16LE(Object.keys(files).length,10);end.writeUInt32LE(central.length,12);end.writeUInt32LE(offset,16);return Buffer.concat([...locals,central,end])}
function qCol(n){let s='';while(n){let r=(n-1)%26;s=String.fromCharCode(65+r)+s;n=Math.floor((n-1)/26)}return s}
function qSheet(rows){return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows.map((row,ri)=>`<row r="${ri+1}">${row.map((v,ci)=>{const ref=qCol(ci+1)+(ri+1);return typeof v==='number'&&Number.isFinite(v)?`<c r="${ref}"><v>${v}</v></c>`:`<c r="${ref}" t="inlineStr"><is><t>${qXml(v)}</t></is></c>`}).join('')}</row>`).join('')}</sheetData></worksheet>`}
app.get('/api/quotations/:id/export.xlsx',auth,(req,res)=>{try{const id=Number(req.params.id),q=db.prepare('SELECT * FROM quotations WHERE id=?').get(id);if(!q)return res.status(404).json({error:'Quotation not found.'});if(!quotationVisibleToUser(q,req.user))return res.status(403).json({error:'Permission denied.'});const items=db.prepare('SELECT * FROM quotation_lines WHERE quotation_id=? ORDER BY id').all(id),charges=db.prepare('SELECT * FROM quotation_charges WHERE quotation_id=? ORDER BY id').all(id),company=(()=>{try{return JSON.parse(q.company_snapshot_json||'{}')}catch{return {}}})();const summary=[['SAHARA INFOTECH - QUOTATION SUMMARY'],['Quotation No.',q.quotation_no],['Date',q.quotation_date],['Valid Until',q.validity_date||''],['Customer',q.customer_name],['Mobile',q.customer_phone||''],['Email',q.customer_email||''],['Address',q.customer_address||''],['Company',company?.company_name||'Sahara Infotech'],[],['Summary','Amount (INR)'],['Items Total',Number(q.subtotal_paise||0)/100],['Discount',Number(q.discount_paise||0)/100],['Additional Charges',Number(q.additional_charges_paise||0)/100],['Taxable Value',Number(q.taxable_paise||0)/100],['GST',Number(q.gst_paise||0)/100],['Grand Total',Number(q.grand_total_paise||0)/100],['GST Type',q.supply_type==='inter'?'IGST':'CGST + SGST'],['Reference / Notes',q.reference_note||'']];const detail=[['Item','Brand','Model','Description / Specification','Qty','Unit','Unit Price (INR)','Discount %','GST %','Line Total (INR)','Taxable (INR)','GST (INR)'],...items.map(x=>[x.item_name,x.brand||'',x.model||'',x.description||'',Number(x.quantity),x.unit||'Nos',Number(x.unit_price_paise)/100,Number(x.discount_percent||0),Number(x.gst_rate||0),Number(x.line_total_paise||0)/100,Number(x.taxable_paise||0)/100,Number(x.gst_paise||0)/100]),[],['Additional Charges','Amount (INR)','GST %','GST (INR)'],...charges.map(x=>[x.description,Number(x.total_paise||0)/100,Number(x.gst_rate||0),Number(x.gst_paise||0)/100])];const files={'[Content_Types].xml':'<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>','_rels/.rels':'<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>','xl/workbook.xml':'<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Quotation Summary" sheetId="1" r:id="rId1"/><sheet name="Item Details" sheetId="2" r:id="rId2"/></sheets></workbook>','xl/_rels/workbook.xml.rels':'<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>','xl/worksheets/sheet1.xml':qSheet(summary),'xl/worksheets/sheet2.xml':qSheet(detail)};const out=qZip(files);res.setHeader('Content-Type','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');res.setHeader('Content-Disposition',`attachment; filename="${q.quotation_no||'quotation'}.xlsx"`);res.send(out)}catch(e){res.status(500).json({error:'Excel export failed: '+e.message})}});
app.post('/api/quotations',auth,(req,res)=>{
 try{
  const b=req.body||{},customer=b.customer||{},items=Array.isArray(b.items)?b.items:[],charges=Array.isArray(b.charges)?b.charges:[];
  const customerName=String(customer.name||'').trim(),phone=String(customer.phone||'').trim(),supplyType=b.supply_type==='inter'?'inter':'intra';
  if(!customerName)return res.status(400).json({error:'Select an existing customer or enter a new customer name.'});
  if(!items.length)return res.status(400).json({error:'Add at least one item.'});
  const parsed=items.map(x=>({itemId:Number(x.item_id)||null,qty:Number(x.quantity),price:paise(x.unit_price),discount:Number(x.discount_percent)||0,categoryId:Number(x.category_id)||null,gst:Number(x.gst_rate??18)}));
  if(parsed.some(x=>!Number.isFinite(x.qty)||x.qty<=0||x.price<0||x.discount<0||x.discount>100||!Number.isFinite(x.gst)||x.gst<0||x.gst>100))return res.status(400).json({error:'Enter valid item quantities, prices, discounts and GST rates.'});
  const parsedCharges=charges.map(x=>({description:String(x.description||'').trim(),amount:paise(x.amount),gst:Number(x.gst_rate??18)}));
  if(parsedCharges.some(x=>!x.description||x.amount<0||!Number.isFinite(x.gst)||x.gst<0||x.gst>100))return res.status(400).json({error:'Enter valid additional charge details and GST rates.'});
  const summary=quotationTaxSummary(parsed,parsedCharges,supplyType);
  const create=db.transaction(()=>{
   let customerId=Number(customer.id)||null;
   if(customerId&&!db.prepare('SELECT id FROM customers WHERE id=?').get(customerId))customerId=null;
   if(!customerId&&phone){
    const normalized=phone.replace(/\D/g,'');
    if(normalized.length>=10){
     const existing=db.prepare("SELECT id FROM customers WHERE replace(replace(replace(replace(replace(phone,' ',''),'-',''),'+',''),'(',''),')','') LIKE ? ORDER BY id LIMIT 1").get('%'+normalized.slice(-10));
     if(existing)customerId=existing.id;
    }
   }
   if(!customerId){
    const info=db.prepare('INSERT INTO customers(name,phone,email,address,company,notes) VALUES(?,?,?,?,?,?)')
     .run(customerName,phone||null,String(customer.email||'').trim()||null,String(customer.address||'').trim()||null,String(customer.company||'').trim()||null,'Created from Quotation Management');
    customerId=Number(info.lastInsertRowid);
   }
   const today=String(b.quotation_date||new Date().toISOString().slice(0,10)),validity=String(b.validity_date||'').trim()||null,companySnapshot=db.prepare('SELECT * FROM quotation_company_details WHERE id=1').get()||{};
   const info=db.prepare(`INSERT INTO quotations(customer_id,customer_name,customer_phone,customer_email,customer_address,customer_company,source_module,source_id,quotation_date,validity_date,prepared_by,reference_note,subtotal_paise,supply_type,discount_paise,taxable_paise,gst_paise,additional_charges_paise,grand_total_paise,gst_breakdown_json,company_snapshot_json)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(customerId,customerName,phone||null,String(customer.email||'').trim()||null,String(customer.address||'').trim()||null,String(customer.company||'').trim()||null,['leads','solar_leads'].includes(customer.source_module)?customer.source_module:null,Number(customer.source_id)||null,today,validity,req.user.id,String(b.reference_note||'').trim()||null,summary.items_total_paise,summary.supply_type,summary.discount_paise,summary.taxable_paise,summary.gst_paise,summary.additional_charges_paise,summary.grand_total_paise,JSON.stringify(summary.gst_breakdown),JSON.stringify(companySnapshot));
   const id=Number(info.lastInsertRowid),quoteNo='SFI-QT-'+today.replace(/-/g,'')+'-'+String(id).padStart(4,'0');
   db.prepare('UPDATE quotations SET quotation_no=? WHERE id=?').run(quoteNo,id);
   const insert=db.prepare(`INSERT INTO quotation_lines(quotation_id,item_id,category_id,item_name,brand,model,description,unit,quantity,unit_price_paise,gst_rate,discount_percent,discount_paise,line_total_paise,taxable_paise,gst_paise)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
   for(let i=0;i<parsed.length;i++){
    const x=parsed[i],input=items[i],master=x.itemId?db.prepare('SELECT * FROM quotation_items WHERE id=? AND active=1').get(x.itemId):null;
    if(x.itemId&&!master)throw new Error('One selected item is no longer active. Refresh and try again.');
    const t=quotationInclusiveTax(x.line_total_paise,x.gst);
    insert.run(id,x.itemId,master?.category_id||x.categoryId,master?.name||String(input.item_name||'').trim(),master?.brand||input.brand||null,master?.model||input.model||null,master?.description||input.description||null,master?.unit||input.unit||'Nos',x.qty,x.price,x.gst,x.discount,x.discount_paise,x.line_total_paise,x.taxable_paise,x.gst_paise);
   }
   const insertCharge=db.prepare('INSERT INTO quotation_charges(quotation_id,description,amount_paise,gst_rate,taxable_paise,gst_paise,total_paise) VALUES(?,?,?,?,?,?,?)');
   for(const x of parsedCharges){const t=quotationInclusiveTax(x.amount,x.gst);insertCharge.run(id,x.description,x.amount,x.gst,t.taxable_paise,t.gst_paise,x.amount)}
   audit(req.user,'create','quotation',id);
   quotationHistory(id,'Quotation Created',null,'Draft',null,req.user);
   return {id,quotation_no:quoteNo,customer_id:customerId};
  });
  const result=create();
  res.status(201).json({...result,summary,message:'Draft quotation created successfully.'});
 }catch(e){res.status(400).json({error:e.message})}

});
// Immutable pre-edit snapshots: every edit keeps the previous header, lines and charges.
db.exec(`CREATE TABLE IF NOT EXISTS quotation_revision_snapshots (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 quotation_id INTEGER NOT NULL REFERENCES quotations(id) ON DELETE CASCADE,
 version_number INTEGER NOT NULL DEFAULT 1,
 snapshot_json TEXT NOT NULL,
 changed_by INTEGER REFERENCES users(id),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`);
app.put('/api/quotations/:id',auth,(req,res)=>{
 try{
  const id=Number(req.params.id),q=db.prepare('SELECT * FROM quotations WHERE id=?').get(id);
  if(!q)return res.status(404).json({error:'Quotation not found.'});
  if(!quotationVisibleToUser(q,req.user))return res.status(403).json({error:'You can edit only your own quotations.'});
  const b=req.body||{},customer=b.customer||{},items=Array.isArray(b.items)?b.items:[],charges=Array.isArray(b.charges)?b.charges:[];
  const customerName=String(customer.name||'').trim(),phone=String(customer.phone||'').trim(),supplyType=b.supply_type==='inter'?'inter':'intra';
  if(!customerName)return res.status(400).json({error:'Customer name is required.'});
  if(!items.length)return res.status(400).json({error:'Add at least one item.'});
  const parsed=items.map(x=>({itemId:Number(x.item_id)||null,qty:Number(x.quantity),price:paise(x.unit_price),discount:Number(x.discount_percent)||0,categoryId:Number(x.category_id)||null,gst:Number(x.gst_rate??18)}));
  if(parsed.some(x=>!Number.isFinite(x.qty)||x.qty<=0||x.price<0||x.discount<0||x.discount>100||!Number.isFinite(x.gst)||x.gst<0||x.gst>100))return res.status(400).json({error:'Enter valid item quantities, prices, discounts and GST rates.'});
  const parsedCharges=charges.map(x=>({description:String(x.description||'').trim(),amount:paise(x.amount),gst:Number(x.gst_rate??18)}));
  if(parsedCharges.some(x=>!x.description||x.amount<0||!Number.isFinite(x.gst)||x.gst<0||x.gst>100))return res.status(400).json({error:'Enter valid additional charge details and GST rates.'});
  const summary=quotationTaxSummary(parsed,parsedCharges,supplyType);
  const update=db.transaction(()=>{
   const oldLines=db.prepare('SELECT * FROM quotation_lines WHERE quotation_id=? ORDER BY id').all(id);
   const oldCharges=db.prepare('SELECT * FROM quotation_charges WHERE quotation_id=? ORDER BY id').all(id);
   db.prepare('INSERT INTO quotation_revision_snapshots(quotation_id,version_number,snapshot_json,changed_by) VALUES(?,?,?,?)')
    .run(id,Number(q.version_number||1),JSON.stringify({quotation:q,items:oldLines,charges:oldCharges}),req.user.id);
   let customerId=Number(customer.id)||q.customer_id||null;
   if(customerId&&!db.prepare('SELECT id FROM customers WHERE id=?').get(customerId))customerId=q.customer_id||null;
   const today=String(b.quotation_date||q.quotation_date||new Date().toISOString().slice(0,10));
   db.prepare(`UPDATE quotations SET customer_id=?,customer_name=?,customer_phone=?,customer_email=?,customer_address=?,customer_company=?,
    source_module=?,source_id=?,quotation_date=?,validity_date=?,reference_note=?,supply_type=?,subtotal_paise=?,discount_paise=?,
    taxable_paise=?,gst_paise=?,additional_charges_paise=?,grand_total_paise=?,gst_breakdown_json=?,updated_at=CURRENT_TIMESTAMP WHERE id=?`)
    .run(customerId,customerName,phone||null,String(customer.email||'').trim()||null,String(customer.address||'').trim()||null,
      String(customer.company||'').trim()||null,['leads','solar_leads'].includes(customer.source_module)?customer.source_module:q.source_module,
      Number(customer.source_id)||q.source_id||null,today,String(b.validity_date||'').trim()||null,String(b.reference_note||'').trim()||null,
      summary.supply_type,summary.items_total_paise,summary.discount_paise,summary.taxable_paise,summary.gst_paise,
      summary.additional_charges_paise,summary.grand_total_paise,JSON.stringify(summary.gst_breakdown),id);
   db.prepare('DELETE FROM quotation_lines WHERE quotation_id=?').run(id);
   db.prepare('DELETE FROM quotation_charges WHERE quotation_id=?').run(id);
   const insert=db.prepare(`INSERT INTO quotation_lines(quotation_id,item_id,category_id,item_name,brand,model,description,unit,quantity,unit_price_paise,gst_rate,discount_percent,discount_paise,line_total_paise,taxable_paise,gst_paise)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
   for(let i=0;i<parsed.length;i++){
    const x=parsed[i],input=items[i],master=x.itemId?db.prepare('SELECT * FROM quotation_items WHERE id=?').get(x.itemId):null;
    if(x.itemId&&!master)throw new Error('A selected item could not be found. Refresh the item list and try again.');
    const wasPreviouslyUsed=!!(x.itemId&&oldLines.some(v=>Number(v.item_id)===x.itemId));
    if(master&&!master.active&&!wasPreviouslyUsed)throw new Error('One selected item is inactive. Select an active item.');
    insert.run(id,x.itemId,master?.category_id||x.categoryId,master?.name||String(input.item_name||'').trim(),
      master?.brand||input.brand||null,master?.model||input.model||null,master?.description||input.description||null,
      master?.unit||input.unit||'Nos',x.qty,x.price,x.gst,x.discount,x.discount_paise,x.line_total_paise,x.taxable_paise,x.gst_paise);
   }
   const insertCharge=db.prepare('INSERT INTO quotation_charges(quotation_id,description,amount_paise,gst_rate,taxable_paise,gst_paise,total_paise) VALUES(?,?,?,?,?,?,?)');
   for(const x of parsedCharges){insertCharge.run(id,x.description,x.amount,x.gst, x.taxable_paise,x.gst_paise,x.amount)}
   quotationHistory(id,'Quotation Edited',String(q.grand_total_paise||0),String(summary.grand_total_paise),`Edited quotation ${q.quotation_no}`,req.user);
   audit(req.user,'update','quotation',id);
   return {id,quotation_no:q.quotation_no,customer_id:customerId,summary};
  });
  res.json({...update(),message:'Quotation updated successfully. Previous details are preserved in revision history.'});
 }catch(e){res.status(400).json({error:e.message})}
});
// Phase 5 APIs: statuses, immutable history, versions and follow-ups.
// Phase 6: one-time, auditable quotation conversion (additive; no invoice generation).
db.exec(`
 CREATE TABLE IF NOT EXISTS quotation_sales (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sale_no TEXT NOT NULL UNIQUE,
  quotation_id INTEGER NOT NULL UNIQUE REFERENCES quotations(id),
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  customer_name TEXT NOT NULL, customer_phone TEXT, customer_email TEXT, customer_address TEXT,
  quotation_no TEXT NOT NULL, sale_date TEXT NOT NULL,
  subtotal_paise INTEGER NOT NULL DEFAULT 0, discount_paise INTEGER NOT NULL DEFAULT 0,
  taxable_paise INTEGER NOT NULL DEFAULT 0, gst_paise INTEGER NOT NULL DEFAULT 0,
  additional_charges_paise INTEGER NOT NULL DEFAULT 0, grand_total_paise INTEGER NOT NULL DEFAULT 0,
  supply_type TEXT, snapshot_json TEXT NOT NULL, created_by INTEGER REFERENCES users(id),
  lead_source_module TEXT, lead_source_id INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
 );
 CREATE TABLE IF NOT EXISTS quotation_conversions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  quotation_id INTEGER NOT NULL UNIQUE REFERENCES quotations(id),
  conversion_type TEXT NOT NULL CHECK(conversion_type IN ('Project','Sale')),
  project_id INTEGER REFERENCES projects(id), sale_id INTEGER REFERENCES quotation_sales(id),
  converted_by INTEGER REFERENCES users(id), converted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  previous_status TEXT NOT NULL, new_status TEXT NOT NULL, snapshot_json TEXT NOT NULL DEFAULT '{}',
  CHECK((conversion_type='Project' AND project_id IS NOT NULL AND sale_id IS NULL) OR (conversion_type='Sale' AND sale_id IS NOT NULL AND project_id IS NULL))
 );
`);
// Phase 7: retain the originating Sales/Solar Lead on converted sales. Existing incentive
// records remain lead-based; this link makes attribution traceable without creating duplicates.
const quotationSaleCols=db.prepare('PRAGMA table_info(quotation_sales)').all().map(c=>c.name);
if(!quotationSaleCols.includes('lead_source_module'))db.exec('ALTER TABLE quotation_sales ADD COLUMN lead_source_module TEXT');
if(!quotationSaleCols.includes('lead_source_id'))db.exec('ALTER TABLE quotation_sales ADD COLUMN lead_source_id INTEGER');
db.exec('CREATE INDEX IF NOT EXISTS idx_quotation_sales_lead_source ON quotation_sales(lead_source_module,lead_source_id)');
function quotationVisibleToUser(q,user){return !!q&&(isAdminAccount(user)||Number(q.prepared_by)===Number(user.id));}
function quotationHistory(quotationId,type,oldValue,newValue,note,user){db.prepare('INSERT INTO quotation_history(quotation_id,event_type,old_value,new_value,note,performed_by) VALUES(?,?,?,?,?,?)').run(quotationId,type,oldValue==null?null:String(oldValue),newValue==null?null:String(newValue),note||null,user.id);}
app.post('/api/quotations/:id/convert',auth,(req,res)=>{
 try{
  const id=Number(req.params.id),type=String(req.body?.type||'');
  if(!Number.isSafeInteger(id)||id<=0)return res.status(400).json({error:'Invalid quotation ID.'});
  if(!['Project','Sale'].includes(type))return res.status(400).json({error:'Choose Project or Sale conversion.'});
  const q=db.prepare('SELECT * FROM quotations WHERE id=?').get(id);
  if(!q)return res.status(404).json({error:'Quotation not found.'});
  if(!quotationVisibleToUser(q,req.user))return res.status(403).json({error:'You do not have permission to convert this quotation.'});
  if(q.status!=='Approved')return res.status(409).json({error:'Only Approved quotations can be converted.'});
  const existing=db.prepare('SELECT * FROM quotation_conversions WHERE quotation_id=?').get(id);
  if(existing)return res.status(409).json({error:`This quotation has already been converted to ${existing.conversion_type}.`});
  const lines=db.prepare('SELECT * FROM quotation_lines WHERE quotation_id=? ORDER BY id').all(id);
  const charges=db.prepare('SELECT * FROM quotation_charges WHERE quotation_id=? ORDER BY id').all(id);
  if(!lines.length)return res.status(400).json({error:'Cannot convert a quotation without items.'});
  const leadSourceModule=['leads','solar_leads'].includes(q.source_module)?q.source_module:null;
  const leadSourceId=leadSourceModule?Number(q.source_id)||null:null;
  const sourceLead=leadSourceId?db.prepare(`SELECT id,customer_name,lead_generated_by FROM ${leadSourceModule} WHERE id=?`).get(leadSourceId):null;
  const attribution=sourceLead?{module:leadSourceModule,id:leadSourceId,customer_name:sourceLead.customer_name,lead_generated_by:sourceLead.lead_generated_by,beneficiary_ids:beneficiaryIds(leadSourceModule,leadSourceId)}:null;
  const snapshot={quotation:{...q},items:lines,charges,lead_attribution:attribution};
  const result=db.transaction(()=>{
   let projectId=null,saleId=null,targetRef='';
   if(type==='Project'){
    const projectType=String(req.body?.project_type||'Other');
    const valid=['Solar Installation','Government CCTV','Municipality CCTV','Networking','Automation','Electrical Work','Other'];
    if(!valid.includes(projectType))throw new Error('Invalid project type.');
    const year=new Date().getFullYear();
    const seq=Number(db.prepare("SELECT COALESCE(MAX(CAST(substr(project_code,10) AS INTEGER)),0)+1 n FROM projects WHERE project_code LIKE ?").get(`SHP-${year}-%`).n);
    const code=`SHP-${year}-${String(seq).padStart(4,'0')}`;
    const desc=[`Created from approved quotation ${q.quotation_no}.`,q.reference_note||'',`Items: ${lines.map(x=>`${x.item_name} × ${x.quantity}`).join('; ')}`].filter(Boolean).join('\n');
    const r=db.prepare(`INSERT INTO projects(project_code,name,project_type,customer_name,phone,location,description,project_value_paise,source_module,source_id,created_by,updated_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(code,`${q.customer_name} – ${q.quotation_no}`,projectType,q.customer_name,q.customer_phone||'',q.customer_address||'',desc,Number(q.grand_total_paise||0),sourceLead?leadSourceModule:null,sourceLead?leadSourceId:null,req.user.id,req.user.id);
    projectId=Number(r.lastInsertRowid);targetRef=code;
    db.prepare('INSERT INTO project_source_links(project_id,source_module,source_id,allow_multiple_reason,created_by) VALUES(?,?,?,?,?)').run(projectId,'quotations',id,null,req.user.id);
    if(typeof pmLog==='function')pmLog(projectId,'project_created_from_quotation',null,{quotation_id:id,quotation_no:q.quotation_no},null,req.user);
   }else{
    const today=new Date().toISOString().slice(0,10);
    const seq=Number(db.prepare("SELECT COALESCE(MAX(id),0)+1 n FROM quotation_sales").get().n);
    const saleNo=`SFI-SL-${today.replace(/-/g,'')}-Q${String(id).padStart(6,'0')}`;
    const r=db.prepare(`INSERT INTO quotation_sales(sale_no,quotation_id,customer_id,customer_name,customer_phone,customer_email,customer_address,quotation_no,sale_date,subtotal_paise,discount_paise,taxable_paise,gst_paise,additional_charges_paise,grand_total_paise,supply_type,snapshot_json,created_by,lead_source_module,lead_source_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(saleNo,id,q.customer_id,q.customer_name,q.customer_phone,q.customer_email,q.customer_address,q.quotation_no,today,q.subtotal_paise||0,q.discount_paise||0,q.taxable_paise||0,q.gst_paise||0,q.additional_charges_paise||0,q.grand_total_paise||0,q.supply_type||null,JSON.stringify(snapshot),req.user.id,sourceLead?leadSourceModule:null,sourceLead?leadSourceId:null);
    saleId=Number(r.lastInsertRowid);targetRef=saleNo;
   }
   const nextStatus=type==='Project'?'Converted to Project':'Converted to Sale';
   db.prepare('INSERT INTO quotation_conversions(quotation_id,conversion_type,project_id,sale_id,converted_by,previous_status,new_status,snapshot_json) VALUES(?,?,?,?,?,?,?,?)').run(id,type,projectId,saleId,req.user.id,q.status,nextStatus,JSON.stringify(snapshot));
   db.prepare('UPDATE quotations SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(nextStatus,id);
   quotationHistory(id,`Converted to ${type}`,q.status,nextStatus,`${targetRef} created from ${q.quotation_no}`,req.user);
   audit(req.user,'create',type==='Project'?'quotation_project_conversion':'quotation_sale_conversion',type==='Project'?projectId:saleId);
   return {ok:true,type,reference:targetRef,project_id:projectId,sale_id:saleId,status:nextStatus};
  });
  const converted=result();
  let incentiveLinked=false,incentiveSyncWarning=null;
  if(sourceLead){
   // Synchronize the pre-existing lead incentive and attribution only; approval still
   // requires the existing completed-work and verified-full-payment checks.
   try{
    const synced=syncIncentive(leadSourceModule,leadSourceId,req.user);
    if(synced){incentiveAudit(synced.id,'quotation_converted',null,{quotation_id:id,conversion_type:type,conversion_reference:converted.reference},'Quotation converted; original lead incentive attribution retained',req.user);incentiveLinked=true;}
   }catch(syncError){incentiveSyncWarning='Conversion completed, but the existing lead incentive could not be synchronized automatically: '+syncError.message;}
  }
  res.status(201).json({...converted,lead_attribution:attribution,incentive_linked:incentiveLinked,incentive_sync_warning:incentiveSyncWarning});
 }catch(e){res.status(400).json({error:e.message})}
});
app.get('/api/quotations/:id/conversion',auth,(req,res)=>{const q=db.prepare('SELECT * FROM quotations WHERE id=?').get(Number(req.params.id));if(!q)return res.status(404).json({error:'Quotation not found.'});if(!quotationVisibleToUser(q,req.user))return res.status(403).json({error:'Permission denied.'});const c=db.prepare(`SELECT c.*,u.name converted_by_name,p.project_code,s.sale_no FROM quotation_conversions c LEFT JOIN users u ON u.id=c.converted_by LEFT JOIN projects p ON p.id=c.project_id LEFT JOIN quotation_sales s ON s.id=c.sale_id WHERE c.quotation_id=?`).get(q.id);if(c){try{c.snapshot=JSON.parse(c.snapshot_json||'{}')}catch{c.snapshot={}}delete c.snapshot_json;}res.json(c||null)});
app.put('/api/quotations/:id/status',auth,(req,res)=>{try{const id=Number(req.params.id),q=db.prepare('SELECT * FROM quotations WHERE id=?').get(id);if(!q)return res.status(404).json({error:'Quotation not found.'});if(!quotationVisibleToUser(q,req.user))return res.status(403).json({error:'You can update only your own quotations.'});const status=String(req.body?.status||'');if(q.status.startsWith('Converted to '))return res.status(409).json({error:'Converted quotations are locked and cannot change status.'});const allowed=['Draft','Sent','Viewed','Approved','Rejected','Expired'];if(!allowed.includes(status))return res.status(400).json({error:'Invalid quotation status.'});if(q.status!==status){db.prepare('UPDATE quotations SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(status,id);quotationHistory(id,'Status Changed',q.status,status,req.body?.note,req.user);audit(req.user,'update','quotation_status',id)}res.json(db.prepare('SELECT * FROM quotations WHERE id=?').get(id))}catch(e){res.status(400).json({error:e.message})}});
app.get('/api/quotations/:id/history',auth,(req,res)=>{const q=db.prepare('SELECT * FROM quotations WHERE id=?').get(Number(req.params.id));if(!q)return res.status(404).json({error:'Quotation not found.'});if(!quotationVisibleToUser(q,req.user))return res.status(403).json({error:'Permission denied.'});const events=db.prepare('SELECT h.*,u.name performed_by_name FROM quotation_history h LEFT JOIN users u ON u.id=h.performed_by WHERE h.quotation_id=? ORDER BY h.id DESC').all(q.id);const revisions=db.prepare('SELECT id,version_number,changed_by,created_at,snapshot_json FROM quotation_revision_snapshots WHERE quotation_id=? ORDER BY id DESC').all(q.id).map(r=>{let snap={};try{snap=JSON.parse(r.snapshot_json||'{}')}catch{}return {id:'rev-'+r.id,created_at:r.created_at,event_type:'Previous Revision Saved',old_value:'₹'+(Number(snap.quotation?.grand_total_paise||0)/100).toFixed(2),new_value:'Before edit',note:'Previous quotation details preserved · Revision '+r.version_number,performed_by_name:String(r.changed_by||'')}});res.json([...events,...revisions].sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at))))});
app.post('/api/quotations/:id/versions',auth,(req,res)=>{try{const id=Number(req.params.id),q=db.prepare('SELECT * FROM quotations WHERE id=?').get(id);if(!q)return res.status(404).json({error:'Quotation not found.'});if(!quotationVisibleToUser(q,req.user))return res.status(403).json({error:'You can create a new version only for your own quotations.'});const create=db.transaction(()=>{const n=Number(q.version_number||1)+1,today=new Date().toISOString().slice(0,10);const info=db.prepare(`INSERT INTO quotations(quotation_no,customer_id,customer_name,customer_phone,customer_email,customer_address,customer_company,source_module,source_id,quotation_date,validity_date,prepared_by,reference_note,status,subtotal_paise,supply_type,discount_paise,taxable_paise,gst_paise,additional_charges_paise,grand_total_paise,gst_breakdown_json,company_snapshot_json,parent_quotation_id,version_number)
 VALUES(NULL,?,?,?,?,?,?,?,?,?,?,?,?, 'Draft',?,?,?,?,?,?,?,?,?,?,?)`).run(q.customer_id,q.customer_name,q.customer_phone,q.customer_email,q.customer_address,q.customer_company,q.source_module,q.source_id,today,q.validity_date,req.user.id,q.reference_note,q.subtotal_paise,q.supply_type,q.discount_paise,q.taxable_paise,q.gst_paise,q.additional_charges_paise,q.grand_total_paise,q.gst_breakdown_json,q.company_snapshot_json,id,n);const newId=Number(info.lastInsertRowid),quoteNo='SFI-QT-'+today.replace(/-/g,'')+'-'+String(newId).padStart(4,'0');db.prepare('UPDATE quotations SET quotation_no=? WHERE id=?').run(quoteNo,newId);db.prepare(`INSERT INTO quotation_lines(quotation_id,item_id,category_id,item_name,brand,model,description,unit,quantity,unit_price_paise,gst_rate,discount_percent,discount_paise,line_total_paise,taxable_paise,gst_paise) SELECT ?,item_id,category_id,item_name,brand,model,description,unit,quantity,unit_price_paise,gst_rate,discount_percent,discount_paise,line_total_paise,taxable_paise,gst_paise FROM quotation_lines WHERE quotation_id=?`).run(newId,id);db.prepare(`INSERT INTO quotation_charges(quotation_id,description,amount_paise,gst_rate,taxable_paise,gst_paise,total_paise) SELECT ?,description,amount_paise,gst_rate,taxable_paise,gst_paise,total_paise FROM quotation_charges WHERE quotation_id=?`).run(newId,id);quotationHistory(id,'New Version Created',q.quotation_no,quoteNo,`Version ${n} created`,req.user);quotationHistory(newId,'Version Created',q.quotation_no,quoteNo,`Copied from ${q.quotation_no}`,req.user);audit(req.user,'create','quotation_version',newId);return {id:newId,quotation_no:quoteNo,version_number:n}});res.status(201).json(create())}catch(e){res.status(400).json({error:e.message})}});
app.get('/api/quotation-followups',auth,(req,res)=>{const mine=!isAdminAccount(req.user);const rows=db.prepare(`SELECT f.*,q.quotation_no,q.customer_name,q.customer_phone,u.name created_by_name FROM quotation_followups f JOIN quotations q ON q.id=f.quotation_id LEFT JOIN users u ON u.id=f.created_by ${mine?'WHERE q.prepared_by=?':''} ORDER BY CASE WHEN f.status='Pending' THEN 0 ELSE 1 END,f.followup_date`).all(...(mine?[req.user.id]:[]));res.json(rows)});
app.get('/api/quotations/:id/followups',auth,(req,res)=>{const q=db.prepare('SELECT * FROM quotations WHERE id=?').get(Number(req.params.id));if(!q)return res.status(404).json({error:'Quotation not found.'});if(!quotationVisibleToUser(q,req.user))return res.status(403).json({error:'Permission denied.'});res.json(db.prepare('SELECT f.*,u.name created_by_name FROM quotation_followups f LEFT JOIN users u ON u.id=f.created_by WHERE f.quotation_id=? ORDER BY f.followup_date DESC,f.id DESC').all(q.id))});
app.post('/api/quotations/:id/followups',auth,(req,res)=>{try{const id=Number(req.params.id),q=db.prepare('SELECT * FROM quotations WHERE id=?').get(id);if(!q)return res.status(404).json({error:'Quotation not found.'});if(!quotationVisibleToUser(q,req.user))return res.status(403).json({error:'Permission denied.'});const date=String(req.body?.followup_date||'').trim();if(!/^\d{4}-\d{2}-\d{2}$/.test(date))return res.status(400).json({error:'A valid follow-up date is required.'});const info=db.prepare('INSERT INTO quotation_followups(quotation_id,followup_date,reminder,customer_response,next_followup_date,created_by) VALUES(?,?,?,?,?,?)').run(id,date,String(req.body?.reminder||'').trim()||null,String(req.body?.customer_response||'').trim()||null,String(req.body?.next_followup_date||'').trim()||null,req.user.id);quotationHistory(id,'Follow-up Added',null,date,req.body?.reminder,req.user);res.status(201).json(db.prepare('SELECT * FROM quotation_followups WHERE id=?').get(info.lastInsertRowid))}catch(e){res.status(400).json({error:e.message})}});
app.patch('/api/quotation-followups/:id',auth,(req,res)=>{try{const f=db.prepare('SELECT f.*,q.prepared_by FROM quotation_followups f JOIN quotations q ON q.id=f.quotation_id WHERE f.id=?').get(Number(req.params.id));if(!f)return res.status(404).json({error:'Follow-up not found.'});if(!isAdminAccount(req.user)&&Number(f.prepared_by)!==Number(req.user.id))return res.status(403).json({error:'Permission denied.'});const status=['Pending','Completed','Cancelled'].includes(req.body?.status)?req.body.status:f.status;db.prepare('UPDATE quotation_followups SET status=?,customer_response=COALESCE(?,customer_response),next_followup_date=COALESCE(?,next_followup_date),completed_at=CASE WHEN ?="Completed" THEN CURRENT_TIMESTAMP ELSE completed_at END,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(status,req.body?.customer_response??null,req.body?.next_followup_date??null,status,f.id);quotationHistory(f.quotation_id,'Follow-up Updated',f.status,status,req.body?.customer_response,req.user);res.json(db.prepare('SELECT * FROM quotation_followups WHERE id=?').get(f.id))}catch(e){res.status(400).json({error:e.message})}});
app.get('/api/quotation/setup',auth,(req,res)=>{
 try{
  const company=db.prepare('SELECT * FROM quotation_company_details WHERE id=1').get();
  const categories=db.prepare('SELECT * FROM quotation_categories ORDER BY sort_order,id').all();
  const items=db.prepare(`SELECT i.*,c.name category_name FROM quotation_items i
    JOIN quotation_categories c ON c.id=i.category_id ORDER BY c.sort_order,c.name,i.name`).all();
  res.json({company,categories,items,canManage:isAdminAccount(req.user),canEditCompany:req.user.role==='admin' && !isOwnerAccount(req.user)});
 }catch(e){res.status(500).json({error:e.message})}
});
app.put('/api/quotation/company-details',auth,(req,res,next)=>req.user.role==='admin'&&!isOwnerAccount(req.user)?next():res.status(403).json({error:'Only Admin can edit company details.'}),(req,res)=>{
 try{
  const b=req.body||{};
  const fields=['company_name','logo_url','office_address','branch_address','contact_number','whatsapp_number','email','website','gstin','tagline','bank_details','authorized_signatory','digital_signature_url','stamp_url'];
  const values=fields.map(k=>String(b[k]??'').trim()||null);
  if(!values[0])return res.status(400).json({error:'Company name is required.'});
  db.prepare(`UPDATE quotation_company_details SET ${fields.map(k=>`${k}=?`).join(',')},updated_by=?,updated_at=CURRENT_TIMESTAMP WHERE id=1`).run(...values,req.user.id);
  audit(req.user,'update','quotation_company_details',1);
  res.json(db.prepare('SELECT * FROM quotation_company_details WHERE id=1').get());
 }catch(e){res.status(400).json({error:e.message})}
});
app.post('/api/quotation/categories',auth,requireRole('manager'),(req,res)=>{
 try{
  const name=String(req.body?.name||'').trim();
  if(!name)return res.status(400).json({error:'Category name is required.'});
  const info=db.prepare('INSERT INTO quotation_categories(name,sort_order,created_by) VALUES(?,?,?)').run(name,Number(req.body?.sort_order)||0,req.user.id);
  audit(req.user,'create','quotation_category',info.lastInsertRowid);
  res.status(201).json(db.prepare('SELECT * FROM quotation_categories WHERE id=?').get(info.lastInsertRowid));
 }catch(e){res.status(400).json({error:e.message.includes('UNIQUE')?'Category already exists.':e.message})}
});
app.put('/api/quotation/categories/:id',auth,requireRole('manager'),(req,res)=>{
 try{
  const id=Number(req.params.id),b=req.body||{},old=db.prepare('SELECT * FROM quotation_categories WHERE id=?').get(id);
  if(!old)return res.status(404).json({error:'Category not found.'});
  const name=String(b.name??old.name).trim();if(!name)return res.status(400).json({error:'Category name is required.'});
  db.prepare('UPDATE quotation_categories SET name=?,sort_order=?,active=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(name,Number(b.sort_order??old.sort_order)||0,b.active===undefined?old.active:(b.active?1:0),id);
  audit(req.user,'update','quotation_category',id);
  res.json(db.prepare('SELECT * FROM quotation_categories WHERE id=?').get(id));
 }catch(e){res.status(400).json({error:e.message.includes('UNIQUE')?'Category already exists.':e.message})}
});
app.post('/api/quotation/items',auth,requireRole('manager'),(req,res)=>{
 try{
  const b=req.body||{},name=String(b.name||'').trim(),categoryId=Number(b.category_id),price=Math.round(Number(b.default_price||0)*100),gst=Number(b.gst_rate??18);
  if(!name||!categoryId)return res.status(400).json({error:'Item name and category are required.'});
  if(!db.prepare('SELECT id FROM quotation_categories WHERE id=? AND active=1').get(categoryId))return res.status(400).json({error:'Select an active category.'});
  if(!Number.isFinite(price)||price<0||!Number.isFinite(gst)||gst<0||gst>100)return res.status(400).json({error:'Enter a valid price and GST rate.'});
  const info=db.prepare(`INSERT INTO quotation_items(category_id,name,brand,model,description,unit,default_price_paise,gst_rate,image_url,created_by,updated_by)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(categoryId,name,String(b.brand||'').trim()||null,String(b.model||'').trim()||null,String(b.description||'').trim()||null,String(b.unit||'Nos').trim(),price,gst,String(b.image_url||'').trim()||null,req.user.id,req.user.id);
  audit(req.user,'create','quotation_item',info.lastInsertRowid);
  res.status(201).json(db.prepare(`SELECT i.*,c.name category_name FROM quotation_items i JOIN quotation_categories c ON c.id=i.category_id WHERE i.id=?`).get(info.lastInsertRowid));
 }catch(e){res.status(400).json({error:e.message})}
});
app.put('/api/quotation/items/:id',auth,requireRole('manager'),(req,res)=>{
 try{
  const id=Number(req.params.id),b=req.body||{},old=db.prepare('SELECT * FROM quotation_items WHERE id=?').get(id);
  if(!old)return res.status(404).json({error:'Item not found.'});
  const categoryId=Number(b.category_id??old.category_id),name=String(b.name??old.name).trim(),price=Math.round(Number(b.default_price??(old.default_price_paise/100))*100),gst=Number(b.gst_rate??old.gst_rate);
  if(!name||!db.prepare('SELECT id FROM quotation_categories WHERE id=?').get(categoryId))return res.status(400).json({error:'Valid item name and category are required.'});
  if(!Number.isFinite(price)||price<0||!Number.isFinite(gst)||gst<0||gst>100)return res.status(400).json({error:'Enter a valid price and GST rate.'});
  db.prepare(`UPDATE quotation_items SET category_id=?,name=?,brand=?,model=?,description=?,unit=?,default_price_paise=?,gst_rate=?,image_url=?,active=?,updated_by=?,updated_at=CURRENT_TIMESTAMP WHERE id=?`)
   .run(categoryId,name,String(b.brand??old.brand??'').trim()||null,String(b.model??old.model??'').trim()||null,String(b.description??old.description??'').trim()||null,String(b.unit??old.unit??'Nos').trim(),price,gst,String(b.image_url??old.image_url??'').trim()||null,b.active===undefined?old.active:(b.active?1:0),req.user.id,id);
  audit(req.user,'update','quotation_item',id);
  res.json(db.prepare(`SELECT i.*,c.name category_name FROM quotation_items i JOIN quotation_categories c ON c.id=i.category_id WHERE i.id=?`).get(id));
 }catch(e){res.status(400).json({error:e.message})}
});

app.get('/api/incentives/staff-options',auth,requireIncentiveAdmin,(req,res)=>{
 if(!['admin','manager'].includes(req.user.role)&&!isOwnerAccount(req.user))return res.status(403).json({error:'Permission denied'});
 res.json(db.prepare(`SELECT id,name,email,role FROM users WHERE ${OPERATIONAL_USER_SELECTOR_WHERE} ORDER BY name`).all());
});
app.get('/api/incentives/settings',auth,requireIncentiveAdmin,(req,res)=>{
 res.json(db.prepare('SELECT s.*,u.name updated_by_name FROM incentive_settings s LEFT JOIN users u ON u.id=s.updated_by WHERE s.id=1').get());
});
app.put('/api/incentives/settings',auth,requireIncentiveAdmin,(req,res)=>{
 const pct=String(req.body?.global_percentage??'');
 const n=Number(pct),date=String(req.body?.effective_from||'');
 if(!Number.isFinite(n)||n<0||n>100)return res.status(400).json({error:'Incentive percentage must be between 0 and 100.'});
 if(!/^\d{4}-\d{2}-\d{2}$/.test(date))return res.status(400).json({error:'Enter a valid effective date.'});
 const old=db.prepare('SELECT * FROM incentive_settings WHERE id=1').get();
 db.prepare("UPDATE incentive_settings SET enabled=?,global_percentage=?,effective_from=?,updated_by=?,updated_at=CURRENT_TIMESTAMP WHERE id=1")
 .run(req.body.enabled?1:0,n.toFixed(2),date,req.user.id);
 // Update only records whose incentive rate has not yet been locked by first eligibility.
 const pending=db.prepare("SELECT id,lead_type,lead_id FROM incentives WHERE eligible_at IS NULL AND approval_status NOT IN ('Approved','Paid','Partially Paid')").all();
 for(const x of pending) db.prepare('UPDATE incentives SET percentage_snapshot=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(n.toFixed(2),x.id);
 for(const table of ['solar_leads','leads']){
  for(const lead of db.prepare(`SELECT id FROM ${table} WHERE lead_generated_by IS NOT NULL`).all()) syncIncentive(table,lead.id,req.user);
 }
 audit(req.user,'incentive_settings_updated','incentive_settings',1);
 res.json({ok:true,message:'Incentive settings updated.',settings:db.prepare('SELECT * FROM incentive_settings WHERE id=1').get()});
});
app.post('/api/incentives/projects/:type/:id/owner',auth,(req,res)=>{
 if(!['admin','manager'].includes(req.user.role))return res.status(403).json({error:'Admin or Manager access required'});
 const table=req.params.type,id=Number(req.params.id);
 if(!['leads','solar_leads'].includes(table)||!leadInfo(table,id))return res.status(404).json({error:'Lead not found'});
 try{
  const ids=setLeadBeneficiaries(table,id,req.body?.staff_user_ids||[],req.user,String(req.body?.reason||'Lead beneficiary selection updated'));
  db.prepare(`UPDATE ${table} SET lead_generated_by=? WHERE id=?`).run(ids[0]||null,id);
  const inc=syncIncentive(table,id,req.user);
  audit(req.user,'lead_beneficiaries_updated',table,id);
  res.json({ok:true,staff_user_ids:ids,incentive:inc});
 }catch(e){res.status(400).json({error:e.message})}
});
app.post('/api/incentives/projects/:type/:id/attribution-correction',auth,requireIncentiveAdmin,(req,res)=>{
 const table=req.params.type,id=Number(req.params.id),reason=String(req.body?.reason||'').trim();
 if(!['leads','solar_leads'].includes(table)||!leadInfo(table,id))return res.status(404).json({error:'Lead not found'});
 if(!reason)return res.status(400).json({error:'A correction reason is required.'});
 try{
  const inc=db.prepare('SELECT * FROM incentives WHERE lead_type=? AND lead_id=?').get(table,id);
  if(!inc)return res.status(404).json({error:'No incentive record exists yet.'});
  const old=beneficiaryIds(table,id),ids=[...new Set((req.body?.staff_user_ids||[]).map(Number))];
  setLeadBeneficiaries(table,id,ids,req.user,reason,true);
  db.prepare(`UPDATE ${table} SET lead_generated_by=? WHERE id=?`).run(ids[0]||null,id);
  db.prepare("UPDATE incentives SET approval_status='Adjustment Required' WHERE id=?").run(inc.id);
  incentiveAudit(inc.id,'authorized_attribution_correction',old,ids,reason,req.user);
  audit(req.user,'incentive_attribution_correction',table,id);res.json({ok:true});
 }catch(e){res.status(400).json({error:e.message})}
});

app.get('/api/incentives/projects',auth,(req,res)=>{
 const isAdmin=hasProjectManagementAccess(req.user)&&req.query.scope!=='mine';
 const rows=[];
 for(const table of ['solar_leads','leads']){
  const source=isAdmin?db.prepare(`SELECT * FROM ${table} ORDER BY id DESC`).all()
   :db.prepare(`SELECT l.* FROM ${table} l WHERE EXISTS(SELECT 1 FROM lead_beneficiaries b WHERE b.lead_type=? AND b.lead_id=l.id AND b.staff_user_id=?) ORDER BY l.id DESC`).all(table,req.user.id);
  for(const lead of source){
   syncIncentive(table,lead.id,req.user);
   const work=db.prepare('SELECT * FROM project_work WHERE lead_type=? AND lead_id=?').get(table,lead.id);
   const p=verifiedPayments(table,lead.id);
   const beneficiaries=db.prepare(`SELECT u.id,u.name FROM lead_beneficiaries b JOIN users u ON u.id=b.staff_user_id WHERE b.lead_type=? AND b.lead_id=? ORDER BY u.name`).all(table,lead.id);
   const entered=db.prepare('SELECT name FROM users WHERE id=?').get(lead.entered_by_user_id);
   rows.push({...lead,lead_type:table,lead_owner_name:beneficiaries.map(x=>x.name).join(', ')||(db.prepare('SELECT office_no_incentive FROM lead_beneficiaries WHERE lead_type=? AND lead_id=?').get(table,lead.id)?.office_no_incentive?'Office Lead – No Staff Incentive':'Unassigned'),
    lead_beneficiaries:beneficiaries,entered_by_name:entered?.name||'—',work_status:work?.status||'Pending',
    work_amount:work?rupees(work.work_amount_paise):Number(lead.value||0).toFixed(2),verified_payment:rupees(p),
    payment_balance:rupees(Math.max(0,(work?.work_amount_paise??paise(lead.value))-p))});
  }
 }
 res.json(rows);
});

app.post('/api/incentives/projects/:type/:id/work',auth,requireIncentiveAdmin,(req,res)=>{
 const table=req.params.type,id=Number(req.params.id);
 if(!['leads','solar_leads'].includes(table)||!leadInfo(table,id))return res.status(404).json({error:'Lead not found'});
 const amount=paise(req.body?.work_amount);
 if(!Number.isFinite(amount)||amount<=0)return res.status(400).json({error:'Enter a valid confirmed work amount.'});
 const status=String(req.body?.status||'Pending');
 if(!['Pending','In Progress','Completed'].includes(status))return res.status(400).json({error:'Invalid work status.'});
 const tx=db.transaction(()=>{
  db.prepare(`INSERT INTO project_work(lead_type,lead_id,work_amount_paise,status,completion_notes,completed_by,completed_at,confirmed_by,confirmed_at,created_by,updated_at)
   VALUES(?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(lead_type,lead_id) DO UPDATE SET work_amount_paise=excluded.work_amount_paise,status=excluded.status,completion_notes=excluded.completion_notes,completed_by=CASE WHEN excluded.status='Completed' THEN excluded.completed_by ELSE NULL END,completed_at=CASE WHEN excluded.status='Completed' THEN CURRENT_TIMESTAMP ELSE NULL END,confirmed_by=excluded.confirmed_by,confirmed_at=excluded.confirmed_at,updated_at=CURRENT_TIMESTAMP`)
   .run(table,id,amount,status,String(req.body?.notes||''),status==='Completed'?req.user.id:null,status==='Completed'?new Date().toISOString():null,req.user.id,new Date().toISOString(),req.user.id);
  const inc=syncIncentive(table,id,req.user);
  if(inc)incentiveAudit(inc.id,'work_updated',null,{amount_paise:amount,status},req.body?.notes,req.user);
 });
 tx(); audit(req.user,'project_work_updated',table,id);
 res.json({ok:true,work:db.prepare('SELECT * FROM project_work WHERE lead_type=? AND lead_id=?').get(table,id),incentive:db.prepare('SELECT * FROM incentives WHERE lead_type=? AND lead_id=?').get(table,id)});
});
app.post('/api/incentives/projects/:type/:id/payments',auth,requireIncentiveAdmin,(req,res)=>{
 const table=req.params.type,id=Number(req.params.id);
 if(!['leads','solar_leads'].includes(table)||!leadInfo(table,id))return res.status(404).json({error:'Lead not found'});
 const amount=paise(req.body?.amount),date=String(req.body?.payment_date||''),method=String(req.body?.payment_method||'').trim();
 if(!Number.isFinite(amount)||amount<=0)return res.status(400).json({error:'Enter a valid payment amount.'});
 if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!method)return res.status(400).json({error:'Payment date and method are required.'});
 const status=req.body?.status==='Pending'?'Pending':'Verified';
 const tx=db.transaction(()=>{
  db.prepare(`INSERT INTO project_payments(lead_type,lead_id,amount_paise,payment_date,payment_method,reference,notes,status,verified_by,verified_at,recorded_by)
   VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(table,id,amount,date,method,String(req.body?.reference||''),String(req.body?.notes||''),status,status==='Verified'?req.user.id:null,status==='Verified'?new Date().toISOString():null,req.user.id);
  syncIncentive(table,id,req.user);
 });
 tx(); audit(req.user,'project_payment_recorded',table,id);
 res.json({ok:true,payments:db.prepare('SELECT * FROM project_payments WHERE lead_type=? AND lead_id=? ORDER BY id DESC').all(table,id)});
});
app.post('/api/incentives/projects/:type/:id/payments/:paymentId/status',auth,requireIncentiveAdmin,(req,res)=>{
 const table=req.params.type,id=Number(req.params.id),paymentId=Number(req.params.paymentId),status=String(req.body?.status||'');
 if(!['Reversed','Refunded','Failed','Verified','Pending'].includes(status))return res.status(400).json({error:'Invalid payment status.'});
 const payment=db.prepare('SELECT * FROM project_payments WHERE id=? AND lead_type=? AND lead_id=?').get(paymentId,table,id);
 if(!payment)return res.status(404).json({error:'Payment not found.'});
 db.prepare('UPDATE project_payments SET status=?,verified_by=?,verified_at=? WHERE id=?').run(status,status==='Verified'?req.user.id:null,status==='Verified'?new Date().toISOString():null,paymentId);
 const inc=syncIncentive(table,id,req.user);if(inc)incentiveAudit(inc.id,'customer_payment_status_changed',payment.status,status,req.body?.reason,req.user);
 audit(req.user,'customer_payment_status_changed',table,id);res.json({ok:true,incentive:inc});
});
app.get('/api/incentives',auth,(req,res)=>{
 const admin=isAdminAccount(req.user)&&!isDemoAccount(req.user)&&req.query.scope!=='mine';
 const masters=db.prepare(admin?'SELECT * FROM incentives ORDER BY id DESC':'SELECT * FROM incentives WHERE id IN (SELECT incentive_id FROM incentive_allocations WHERE staff_user_id=? AND active=1) ORDER BY id DESC').all(...(admin?[]:[req.user.id]));
 const rows=[];
 for(const i of masters){
  syncIncentive(i.lead_type,i.lead_id,req.user);
  const refreshed=db.prepare('SELECT * FROM incentives WHERE id=?').get(i.id);
  const customer=db.prepare(`SELECT customer_name FROM ${i.lead_type} WHERE id=?`).get(i.lead_id)?.customer_name||'—';
  const allocations=db.prepare(`SELECT a.*,u.name staff_name FROM incentive_allocations a JOIN users u ON u.id=a.staff_user_id WHERE a.incentive_id=? AND a.active=1 ORDER BY u.name`).all(i.id);
  for(const a of allocations){
   if(!admin&&a.staff_user_id!==req.user.id)continue;
   rows.push({...refreshed,allocation_id:a.id,staff_user_id:a.staff_user_id,staff_name:a.staff_name,
    calculated_paise:a.calculated_paise,approved_paise:a.approved_paise??(refreshed.approved_paise==null?null:Math.floor(refreshed.approved_paise/Math.max(1,allocations.length))),
    paid_paise:a.paid_paise,customer_name:customer,beneficiary_count:allocations.length,
    total_calculated_paise:refreshed.calculated_paise,total_approved_paise:refreshed.approved_paise,total_paid_paise:refreshed.paid_paise});
  }
 }
 res.json(rows);
});

app.post('/api/incentives/:id/approve',auth,requireIncentiveAdmin,(req,res)=>{
 const id=Number(req.params.id),row=db.prepare('SELECT * FROM incentives WHERE id=?').get(id);
 if(!row)return res.status(404).json({error:'Incentive not found'});
 if(isIncentiveBeneficiary(req.user,id))return res.status(403).json({error:'You cannot approve your own incentive or beneficiary allocation. Another authorized Admin or Manager must approve it.'});
 const fresh=syncIncentive(row.lead_type,row.lead_id,req.user);
 if(!fresh||fresh.approval_status!=='Eligible for Approval')return res.status(409).json({error:'Incentive is not eligible. Verify completed work and full customer payment.'});
 const amount=Number(req.body?.approved_amount||rupees(fresh.calculated_paise));
 const approved=paise(amount);
 if(approved<=0)return res.status(400).json({error:'Approved amount must be greater than zero.'});
 const tx=db.transaction(()=>{
  db.prepare("UPDATE incentives SET approval_status='Approved',approved_paise=?,approved_by=?,approved_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(approved,req.user.id,id);
  const allocs=db.prepare('SELECT id FROM incentive_allocations WHERE incentive_id=? AND active=1 ORDER BY staff_user_id').all(id);
  if(!allocs.length)throw new Error('No incentive beneficiaries are selected.');
  const base=Math.floor(approved/allocs.length),rem=approved-base*allocs.length;
  allocs.forEach((a,index)=>db.prepare('UPDATE incentive_allocations SET approved_paise=? WHERE id=?').run(base+(index===allocs.length-1?rem:0),a.id));
  incentiveAudit(id,'approved',fresh.approval_status,{approved_paise:approved},req.body?.reason,req.user);
 });
 tx();audit(req.user,'incentive_approved','incentives',id);res.json({ok:true});
});
app.post('/api/incentives/:id/decision',auth,requireIncentiveAdmin,(req,res)=>{
 const id=Number(req.params.id),row=db.prepare('SELECT * FROM incentives WHERE id=?').get(id);
 if(!row)return res.status(404).json({error:'Incentive not found'});
 if(['Approved','Paid','Partially Paid'].includes(row.approval_status))return res.status(409).json({error:'Approved or paid incentives cannot be put on hold or rejected. Use the authorized adjustment workflow.'});
 const status=String(req.body?.status||''),reason=String(req.body?.reason||'').trim();
 if(!['On Hold','Rejected'].includes(status)||!reason)return res.status(400).json({error:'Choose Hold or Reject and provide a reason.'});
 db.prepare('UPDATE incentives SET approval_status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(status,id);
 incentiveAudit(id,'decision',row.approval_status,status,reason,req.user);audit(req.user,'incentive_'+status.toLowerCase().replace(' ','_'),'incentives',id);res.json({ok:true});
});
app.post('/api/incentives/:id/payments',auth,requireIncentiveAdmin,(req,res)=>{
 const id=Number(req.params.id),row=db.prepare('SELECT * FROM incentives WHERE id=?').get(id);
 if(!row)return res.status(404).json({error:'Incentive not found'});
 if(!['Approved','Partially Paid'].includes(row.approval_status))return res.status(409).json({error:'Only approved incentives can be paid.'});
 const amount=paise(req.body?.amount),date=String(req.body?.payment_date||''),method=String(req.body?.payment_method||'').trim();
 if(!Number.isFinite(amount)||amount<=0||!method||!/^\d{4}-\d{2}-\d{2}$/.test(date))return res.status(400).json({error:'Enter a valid amount, date and payment method.'});
 if(row.paid_paise+amount>row.approved_paise)return res.status(400).json({error:'Payment cannot exceed the approved balance.'});
 const tx=db.transaction(()=>{
  db.prepare('INSERT INTO incentive_payments(incentive_id,amount_paise,payment_date,payment_method,reference,notes,recorded_by) VALUES(?,?,?,?,?,?,?)').run(id,amount,date,method,String(req.body?.reference||''),String(req.body?.notes||''),req.user.id);
  const total=row.paid_paise+amount,full=total===row.approved_paise;
  const allocs=db.prepare('SELECT * FROM incentive_allocations WHERE incentive_id=? AND active=1 ORDER BY staff_user_id').all(id);
  let remaining=amount;
  for(const a of allocs){const balance=Math.max(0,Number(a.approved_paise||0)-Number(a.paid_paise||0));const part=Math.min(balance,remaining);if(part){db.prepare('UPDATE incentive_allocations SET paid_paise=paid_paise+? WHERE id=?').run(part,a.id);remaining-=part;}if(!remaining)break;}
  if(remaining)throw new Error('Unable to allocate the full payout to beneficiary records.');
  db.prepare("UPDATE incentives SET paid_paise=?,payment_status=?,approval_status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(total,full?'Paid':'Partially Paid',full?'Paid':'Approved',id);
  incentiveAudit(id,'payout_recorded',row.paid_paise,{paid_paise:total},req.body?.notes,req.user);
 });
 tx();audit(req.user,'incentive_payment','incentives',id);res.json({ok:true});
});
app.get('/api/incentives/:id/audit',auth,(req,res)=>{
 const row=db.prepare('SELECT id,staff_user_id FROM incentives WHERE id=?').get(Number(req.params.id));
 if(!row)return res.status(404).json({error:'Not found'});
 const ownsAllocation=!!db.prepare('SELECT 1 FROM incentive_allocations WHERE incentive_id=? AND staff_user_id=?').get(Number(req.params.id),req.user.id);
 if((!isAdminAccount(req.user)||isDemoAccount(req.user))&&row.staff_user_id!==req.user.id&&!ownsAllocation)return res.status(403).json({error:'Permission denied'});
 res.json(db.prepare('SELECT a.*,u.name performed_by_name FROM incentive_audit a LEFT JOIN users u ON u.id=a.performed_by WHERE a.incentive_id=? ORDER BY a.id DESC').all(Number(req.params.id)));
});
app.get('/api/incentives/closings',auth,requireIncentiveAdmin,(req,res)=>res.json(db.prepare('SELECT id,month,year,total_calculated_paise,total_approved_paise,total_paid_paise,total_pending_paise,total_additional_paise,total_combined_approved_paise,total_combined_paid_paise,total_combined_pending_paise,closed_by,closed_at,status FROM incentive_monthly_closings ORDER BY year DESC,month DESC').all()));
app.post('/api/incentives/closings',auth,requireIncentiveAdmin,(req,res)=>{
 const month=Number(req.body?.month),year=Number(req.body?.year);
 if(month<1||month>12||year<2020||year>2100)return res.status(400).json({error:'Invalid month/year.'});
 if(db.prepare('SELECT id FROM incentive_monthly_closings WHERE month=? AND year=?').get(month,year))return res.status(409).json({error:'This month is already closed.'});
 const records=db.prepare("SELECT i.*,u.name staff_name FROM incentives i JOIN users u ON u.id=i.staff_user_id WHERE strftime('%m',COALESCE(i.eligible_at,i.created_at))=? AND strftime('%Y',COALESCE(i.eligible_at,i.created_at))=?").all(String(month).padStart(2,'0'),String(year));
 const sum=k=>records.reduce((a,r)=>a+(Number(r[k])||0),0);
 const allocations=db.prepare(`SELECT a.*,u.name staff_name,i.lead_type,i.lead_id,i.approval_status,i.eligible_at,i.created_at
 FROM incentive_allocations a JOIN incentives i ON i.id=a.incentive_id JOIN users u ON u.id=a.staff_user_id
 WHERE a.active=1 AND strftime('%m',COALESCE(i.eligible_at,i.created_at))=? AND strftime('%Y',COALESCE(i.eligible_at,i.created_at))=?`).all(String(month).padStart(2,'0'),String(year));
 const additional=db.prepare(`SELECT m.*,x.staff_user_id,x.additional_amount_paise,x.approved_paise,x.paid_paise,x.reason,u.name staff_name
  FROM additional_incentives m JOIN additional_incentive_allocations x ON x.additional_incentive_id=m.id JOIN users u ON u.id=x.staff_user_id
  WHERE strftime('%m',m.created_at)=? AND strftime('%Y',m.created_at)=?`).all(String(month).padStart(2,'0'),String(year));
 const addCalculated=additional.reduce((a,r)=>a+Number(r.additional_amount_paise||0),0);
 const addApproved=additional.reduce((a,r)=>a+Number(r.approved_paise||0),0);
 const addPaid=additional.reduce((a,r)=>a+Number(r.paid_paise||0),0);
 const addPending=additional.reduce((a,r)=>a+Math.max(0,Number(r.approved_paise||0)-Number(r.paid_paise||0)),0);
 const staff=db.prepare(`SELECT u.id,u.name,COUNT(a.id) count,COALESCE(SUM(a.calculated_paise),0) calculated,COALESCE(SUM(a.approved_paise),0) approved,COALESCE(SUM(a.paid_paise),0) paid
 FROM users u LEFT JOIN incentive_allocations a ON a.staff_user_id=u.id AND a.active=1 LEFT JOIN incentives i ON i.id=a.incentive_id AND strftime('%m',COALESCE(i.eligible_at,i.created_at))=? AND strftime('%Y',COALESCE(i.eligible_at,i.created_at))=?
 WHERE i.id IS NOT NULL GROUP BY u.id,u.name`).all(String(month).padStart(2,'0'),String(year));
 const snapshot={records,allocations,staff,additional,additional_totals:{calculated_paise:addCalculated,approved_paise:addApproved,paid_paise:addPaid,pending_paise:addPending}};
 const result=db.prepare(`INSERT INTO incentive_monthly_closings(month,year,total_calculated_paise,total_approved_paise,total_paid_paise,total_pending_paise,snapshot_data,closed_by,total_additional_paise,total_combined_approved_paise,total_combined_paid_paise,total_combined_pending_paise) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
 .run(month,year,sum('calculated_paise'),sum('approved_paise'),sum('paid_paise'),records.reduce((a,r)=>a+Math.max(0,(r.approved_paise||0)-(r.paid_paise||0)),0),JSON.stringify(snapshot),req.user.id,addCalculated,sum('approved_paise')+addApproved,sum('paid_paise')+addPaid,records.reduce((a,r)=>a+Math.max(0,(r.approved_paise||0)-(r.paid_paise||0)),0)+addPending);
 audit(req.user,'incentive_month_closed','incentive_monthly_closings',result.lastInsertRowid);res.json({ok:true,id:result.lastInsertRowid});
});
app.get('/api/incentives/closings/:id',auth,requireIncentiveAdmin,(req,res)=>{
 const row=db.prepare('SELECT * FROM incentive_monthly_closings WHERE id=?').get(Number(req.params.id));
 if(!row)return res.status(404).json({error:'Closing not found'});
 res.json({...row,snapshot_data:JSON.parse(row.snapshot_data)});
});

app.post('/api/auth/login', (req,res) => {
  const { user_id, password, login_type='staff' } = req.body || {};
  if(!['admin','staff'].includes(login_type))return res.status(400).json({error:'Choose Admin Login or Staff Login'});
  const loginIdentifier=String(user_id??'').trim();
  if(!loginIdentifier)return res.status(401).json({error:'Enter your email address or User ID'});
  const user = /^\d+$/.test(loginIdentifier)
    ? db.prepare('SELECT * FROM users WHERE id=? AND active=1').get(Number(loginIdentifier))
    : db.prepare('SELECT * FROM users WHERE lower(email)=lower(?) AND active=1').get(loginIdentifier);
  if (!user || !bcrypt.compareSync(String(password||''), user.password_hash))
    return res.status(401).json({error:'Invalid User ID or password'});
  if(login_type==='admin' && user.role!=='admin' && !isOwnerAccount(user) && !isDemoAccount(user))return res.status(403).json({error:'This account is not authorized for Admin Login. Use Staff Login.'});
  if(login_type==='staff' && user.role==='admin' && !isOwnerAccount(user) && !isDemoAccount(user))return res.status(403).json({error:'Administrator accounts must use Admin Login.'});
  const token = jwt.sign({id:user.id}, JWT_SECRET, {expiresIn:'12h'});
  res.json({token, user:{id:user.id,user_id:user.id,name:user.name,email:user.email,role:user.role,roles:isOwnerAccount(user)?['admin','staff']:[user.role],is_owner:isOwnerAccount(user),is_demo:isDemoAccount(user)}});
});


// Password policy: 8-32 chars, upper/lowercase, number, symbol, no whitespace, weak-password denylist.
const WEAK_PASSWORDS=new Set(['12345678','password','password@123','qwerty123','Password@123'.toLowerCase(),'admin123','admin@123','welcome123']);
function newPasswordError(p){
 if(typeof p!=='string' || p.length<8 || p.length>32) return 'Password must be 8–32 characters.';
 if(/\s/.test(p)) return 'Password must not contain spaces.';
 if(!/[a-z]/.test(p)) return 'Password must include at least one lowercase letter.';
 if(!/[A-Z]/.test(p)) return 'Password must include at least one uppercase letter.';
 if(!/[0-9]/.test(p)) return 'Password must include at least one number.';
 if(!/[^A-Za-z0-9]/.test(p)) return 'Password must include at least one special character (for example ! or @).';
 if(WEAK_PASSWORDS.has(p.toLowerCase())) return 'Choose a stronger password; this password is too common.';
 return '';
}
function validNewPassword(p){ return !newPasswordError(p); }
function passwordAudit(actor,target,action,role){db.prepare('INSERT INTO password_audit_log(actor_user_id,target_user_id,target_role,action) VALUES(?,?,?,?)').run(actor.id,target.id,role,action);audit(actor,action,'passwords',target.id);}
app.post('/api/auth/password/change',auth,(req,res)=>{
 const current=String(req.body?.current_password||''), next=String(req.body?.new_password||''), confirm=String(req.body?.confirm_password||'');
 if(!validNewPassword(next))return res.status(400).json({error:'Password must be 8–32 characters, include uppercase, lowercase, number and special character, contain no spaces, and not be weak.'});
 if(next!==confirm)return res.status(400).json({error:'New password and confirmation do not match.'});
 const target=db.prepare('SELECT * FROM users WHERE id=? AND active=1').get(req.user.id);
 if(!target)return res.status(401).json({error:'Account unavailable'});
 if(!target.must_change_password && !bcrypt.compareSync(current,target.password_hash))return res.status(400).json({error:'Current password is incorrect.'});
 if(bcrypt.compareSync(next,target.password_hash))return res.status(400).json({error:'Choose a password different from the current password.'});
 db.prepare('UPDATE users SET password_hash=?,must_change_password=0,password_version=password_version+1 WHERE id=?').run(bcrypt.hashSync(next,12),target.id);
 passwordAudit(req.user,target,'password_changed',target.role);
 res.json({ok:true,message:'Password updated. Please sign in again.'});
});
app.post('/api/auth/users/:id/reset-password',auth,requireRole('admin'),(req,res)=>{
 const id=Number(req.params.id),target=db.prepare('SELECT id,name,email,role,active FROM users WHERE id=?').get(id);
 if(!target)return res.status(404).json({error:'User not found'});
 if(target.role==='admin')return res.status(403).json({error:'Admin passwords cannot be reset through Staff Password Reset.'});
 if(!target.active)return res.status(400).json({error:'Cannot reset password for an inactive account.'});
 const supplied=String(req.body?.temporary_password||'');
 const generated=!supplied;
 const crypto=require('crypto');
 const temp=generated?('Sf!'+crypto.randomBytes(5).toString('hex')+'A7'):supplied;
 if(!validNewPassword(temp))return res.status(400).json({error:'Temporary password must be 8–32 characters, include uppercase, lowercase, number and special character, contain no spaces, and not be weak.'});
 if(!req.body?.confirmed)return res.status(400).json({error:'Confirm the password reset before proceeding.'});
 db.prepare('UPDATE users SET password_hash=?,must_change_password=1,password_version=password_version+1 WHERE id=?').run(bcrypt.hashSync(temp,12),id);
 passwordAudit(req.user,target,generated?'temporary_password_generated':'admin_password_reset',target.role);
 res.json({ok:true,message:'Temporary password set. User must change it at next login.',temporary_password:temp});
});
app.get('/api/auth/password/audit',auth,requireRole('admin'),(req,res)=>{
 const rows=db.prepare(`SELECT p.id,p.actor_user_id,p.target_user_id,p.target_role,p.action,p.created_at,actor.name actor_name,target.name target_name FROM password_audit_log p LEFT JOIN users actor ON actor.id=p.actor_user_id LEFT JOIN users target ON target.id=p.target_user_id ORDER BY p.id DESC LIMIT 200`).all();
 res.json(rows);
});

app.use('/api/projects', auth, requireProjectManagementAccess);
function pmLog(projectId,action,oldValue,newValue,reason,actor){db.prepare('INSERT INTO project_activity_logs(project_id,action,old_value,new_value,reason,performed_by) VALUES(?,?,?,?,?,?)').run(projectId,action,oldValue==null?null:JSON.stringify(oldValue),newValue==null?null:JSON.stringify(newValue),reason||null,actor?.id||null)}
function pmProject(id){return db.prepare('SELECT * FROM projects WHERE id=?').get(Number(id))}
function pmFinancial(id){
 const sum=(t,col)=>Number(db.prepare(`SELECT COALESCE(SUM(${col}),0) n FROM ${t} WHERE project_id=? AND reversed=0`).get(id).n||0);
 const p=pmProject(id);
 const material=sum('project_material_entries','amount_paise');
 const structure=sum('project_structure_work','fabrication_paise+installation_paise+transport_paise'),labour=sum('project_labour','amount_paise'),expenses=sum('project_expenses','amount_paise');
 const estimated_material=Number(p.estimated_material_paise||0),estimated_structure=Number(p.estimated_structure_paise||0),estimated_labour=Number(p.estimated_labour_paise||0),estimated_expenses=Number(p.estimated_expenses_paise||0);
 const estimated=estimated_material+estimated_structure+estimated_labour+estimated_expenses,actual=material+structure+labour+expenses;
 const projectValue=Number(p.project_value_paise||0);
 let recognizedRevenue=projectValue, cashReceived=0, revenueLeadType=p.source_module, revenueLeadId=p.source_id;
 if(p.source_module==='documentation'&&p.source_id){
  const doc=db.prepare('SELECT solar_lead_id FROM solar_documentation WHERE id=?').get(p.source_id);
  revenueLeadType='solar_leads';revenueLeadId=doc?.solar_lead_id||null;
 }
 if(revenueLeadId && ['leads','solar_leads'].includes(revenueLeadType)){
  const work=db.prepare('SELECT work_amount_paise FROM project_work WHERE lead_type=? AND lead_id=?').get(revenueLeadType,revenueLeadId);
  if(work) recognizedRevenue=Number(work.work_amount_paise||0);
  cashReceived=Number(verifiedPayments(revenueLeadType,revenueLeadId)||0);
 }
 const revenueAdjustments=Number(db.prepare("SELECT COALESCE(SUM(amount_paise),0) n FROM project_revenue_adjustments WHERE project_id=? AND status='Active'").get(id).n||0);
 recognizedRevenue+=revenueAdjustments;
 let baseIncentive=0,additionalIncentive=0;
 if(p.source_module && p.source_id && ['leads','solar_leads'].includes(p.source_module)){
  const base=db.prepare("SELECT COALESCE(SUM(COALESCE(approved_paise,calculated_paise)),0) n FROM incentives WHERE lead_type=? AND lead_id=? AND approval_status IN ('Approved','Paid','Partially Paid')").get(p.source_module,p.source_id);
  baseIncentive=Number(base?.n||0);
  const add=db.prepare("SELECT COALESCE(SUM(COALESCE(ai.approved_paise, (SELECT SUM(COALESCE(aa.approved_paise,aa.additional_amount_paise)) FROM additional_incentive_allocations aa WHERE aa.additional_incentive_id=ai.id))),0) n FROM additional_incentives ai WHERE ai.work_type=? AND ai.work_id=? AND ai.approval_status IN ('Approved','Partially Paid','Paid')").get(p.source_module,p.source_id);
  additionalIncentive=Number(add?.n||0);
 }
 const outstanding=Math.max(0,recognizedRevenue-cashReceived),estimatedProfit=projectValue-estimated,actualBefore=recognizedRevenue-actual,actualAfter=actualBefore-baseIncentive-additionalIncentive;
 return {material_paise:material,structure_paise:structure,labour_paise:labour,expenses_paise:expenses,
 estimated_material_paise:estimated_material,estimated_structure_paise:estimated_structure,estimated_labour_paise:estimated_labour,estimated_expenses_paise:estimated_expenses,
 estimated_cost_paise:estimated,actual_cost_paise:actual,project_value_paise:projectValue,recognized_revenue_paise:recognizedRevenue,
 customer_payments_received_paise:cashReceived,outstanding_balance_paise:outstanding,
 estimated_profit_paise:estimatedProfit,actual_profit_before_incentives_paise:actualBefore,
 base_incentive_expense_paise:baseIncentive,additional_incentive_expense_paise:additionalIncentive,
 actual_profit_after_incentives_paise:actualAfter,cost_variance_paise:actual-estimated,
 profit_variance_paise:actualBefore-estimatedProfit};
}
function pmCanEdit(req){return hasProjectManagementAccess(req.user)}
// All Project Management endpoints require an authenticated Admin/Manager (or the designated owner account).
app.use('/api/projects', auth, requireProjectManagementAccess);
app.get('/api/projects', (req,res)=>{try{const q=String(req.query.q||'').trim(),type=String(req.query.type||''),status=String(req.query.status||'');const requestedLimit=Number(req.query.limit|| (q?10000:5));const limit=Number.isFinite(requestedLimit)?Math.max(1,Math.min(10000,Math.floor(requestedLimit))):5;let sql='SELECT * FROM projects WHERE 1=1',args=[];if(q){sql+=' AND (project_code LIKE ? OR name LIKE ? OR customer_name LIKE ? OR phone LIKE ?)';args.push(...Array(4).fill('%'+q+'%'))}if(type){sql+=' AND project_type=?';args.push(type)}if(status){sql+=' AND status=?';args.push(status)}sql+=' ORDER BY datetime(updated_at) DESC, datetime(created_at) DESC, id DESC LIMIT ?';args.push(limit);const rows=db.prepare(sql).all(...args).map(p=>({...p,financials:pmFinancial(p.id)}));res.json(rows)}catch(e){res.status(500).json({error:e.message})}});
app.get('/api/projects/dashboard',(req,res)=>{try{const projects=db.prepare('SELECT * FROM projects').all();const totals=projects.reduce((a,p)=>{const f=pmFinancial(p.id);a.project_value+=f.project_value_paise;a.estimated_cost+=f.estimated_cost_paise;a.actual_cost+=f.actual_cost_paise;a.estimated_profit+=f.estimated_profit_paise;a.actual_profit+=f.actual_profit_before_incentives_paise;a.labour_cost+=f.labour_paise;return a},{project_value:0,estimated_cost:0,actual_cost:0,estimated_profit:0,actual_profit:0,labour_cost:0});const labourStats=db.prepare("SELECT COUNT(DISTINCT ls.staff_user_id) staff_count,COALESCE(SUM(CASE WHEN l.method='daily' AND l.reversed=0 THEN l.days ELSE 0 END),0) labour_days FROM project_labour_staff ls JOIN project_labour l ON l.id=ls.labour_id WHERE l.reversed=0").get();res.json({total:projects.length,active:projects.filter(p=>!['Completed','Cancelled'].includes(p.status)).length,completed:projects.filter(p=>p.status==='Completed').length,on_hold:projects.filter(p=>p.status==='On Hold').length,staff_count:labourStats.staff_count,labour_days:labourStats.labour_days,totals})}catch(e){res.status(500).json({error:e.message})}});
app.post('/api/projects',(req,res)=>{try{const b=req.body||{},name=String(b.name||'').trim(),customer=String(b.customer_name||'').trim(),type=String(b.project_type||'').trim();if(!name||!customer||!type)return res.status(400).json({error:'Project name, customer name and project type are required.'});const valid=['Solar Installation','Government CCTV','Municipality CCTV','Networking','Automation','Electrical Work','Other'];if(!valid.includes(type))return res.status(400).json({error:'Invalid project type.'});const sourceModule=b.source_module||null,sourceId=b.source_id?Number(b.source_id):null;if(sourceModule&&sourceId){const existing=db.prepare('SELECT project_code FROM projects WHERE source_module=? AND source_id=?').get(sourceModule,sourceId);if(existing&&!b.allow_duplicate)return res.status(409).json({error:`This source is already linked to ${existing.project_code}. Confirm duplicate creation with a reason if another project is required.`});if(existing&&(!String(b.duplicate_reason||'').trim()))return res.status(400).json({error:'A reason is required for creating another project from the same source.'});}
 const year=new Date().getFullYear(),seq=Number(db.prepare("SELECT COALESCE(MAX(CAST(substr(project_code,10) AS INTEGER)),0)+1 n FROM projects WHERE project_code LIKE ?").get(`SHP-${year}-%`).n),code=`SHP-${year}-${String(seq).padStart(4,'0')}`;
 const result=db.prepare(`INSERT INTO projects(project_code,name,project_type,customer_name,contact_person,phone,location,description,project_value_paise,estimated_material_paise,estimated_structure_paise,estimated_labour_paise,estimated_expenses_paise,start_date,expected_completion_date,project_manager_id,assigned_staff_json,status,material_mode,source_module,source_id,created_by,updated_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(code,name,type,customer,String(b.contact_person||''),String(b.phone||''),String(b.location||''),String(b.description||''),paise(b.project_value),paise(b.estimated_material),paise(b.estimated_structure),paise(b.estimated_labour),paise(b.estimated_expenses),b.start_date||null,b.expected_completion_date||null,b.project_manager_id?Number(b.project_manager_id):null,JSON.stringify(Array.isArray(b.assigned_staff)?b.assigned_staff:[]),'Planning',type==='Solar Installation'?'consolidated':(b.material_mode==='itemized'?'itemized':'consolidated'),sourceModule,sourceId,req.user.id,req.user.id);
 const id=result.lastInsertRowid;pmLog(id,'project_created',null,{code,name,type},b.duplicate_reason,req.user);if(sourceModule&&sourceId)db.prepare('INSERT INTO project_source_links(project_id,source_module,source_id,allow_multiple_reason,created_by) VALUES(?,?,?,?,?)').run(id,sourceModule,sourceId,b.duplicate_reason||null,req.user.id);audit(req.user,'create','projects',id);res.status(201).json({id,project_code:code});}catch(e){res.status(400).json({error:e.message})}});
app.get('/api/projects/staff-options',auth,(req,res)=>res.json(db.prepare(`SELECT id,name,email,role FROM users WHERE ${OPERATIONAL_USER_SELECTOR_WHERE} ORDER BY name`).all()));
app.post('/api/projects/from-lead',(req,res)=>{try{const b=req.body||{},module=b.source_module,id=Number(b.source_id);if(!['leads','solar_leads','documentation'].includes(module)||!id)return res.status(400).json({error:'Valid source module and ID are required.'});let lead;if(module==='leads')lead=db.prepare('SELECT * FROM leads WHERE id=?').get(id);else if(module==='solar_leads')lead=db.prepare('SELECT * FROM solar_leads WHERE id=?').get(id);else lead=db.prepare('SELECT d.*,s.customer_name,s.phone,s.location,s.value,s.assigned_to,s.notes FROM solar_documentation d JOIN solar_leads s ON s.id=d.solar_lead_id WHERE d.id=?').get(id);if(!lead)return res.status(404).json({error:'Source record not found.'});const existing=db.prepare('SELECT project_code FROM projects WHERE source_module=? AND source_id=?').get(module,id);if(existing&&!b.allow_duplicate)return res.status(409).json({error:`This source is already linked to ${existing.project_code}.`});if(existing&&!String(b.duplicate_reason||'').trim())return res.status(400).json({error:'A reason is required for duplicate project creation.'});const year=new Date().getFullYear(),seq=Number(db.prepare("SELECT COALESCE(MAX(CAST(substr(project_code,10) AS INTEGER)),0)+1 n FROM projects WHERE project_code LIKE ?").get(`SHP-${year}-%`).n),code=`SHP-${year}-${String(seq).padStart(4,'0')}`,type=b.project_type||(module==='leads'?'Other':'Solar Installation'),name=String(b.name||`${lead.customer_name} Project`);const r=db.prepare(`INSERT INTO projects(project_code,name,project_type,customer_name,phone,location,description,project_value_paise,source_module,source_id,created_by,updated_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(code,name,type,lead.customer_name,lead.phone||'',lead.location||lead.address||'',lead.notes||'',paise(lead.value),module,id,req.user.id,req.user.id);db.prepare('INSERT INTO project_source_links(project_id,source_module,source_id,allow_multiple_reason,created_by) VALUES(?,?,?,?,?)').run(r.lastInsertRowid,module,id,b.duplicate_reason||null,req.user.id);pmLog(r.lastInsertRowid,'project_created_from_source',null,{module,id},b.duplicate_reason,req.user);res.status(201).json({id:r.lastInsertRowid,project_code:code})}catch(e){res.status(400).json({error:e.message})}});

app.get('/api/projects/:id/revenue',(req,res)=>{
 const p=pmProject(req.params.id);if(!p)return res.status(404).json({error:'Project not found.'});
 let payments=[],legacyAdvance=[],paymentLeadType=p.source_module,paymentLeadId=p.source_id;
 if(p.source_module==='documentation'&&p.source_id){const doc=db.prepare('SELECT solar_lead_id FROM solar_documentation WHERE id=?').get(p.source_id);paymentLeadType='solar_leads';paymentLeadId=doc?.solar_lead_id||null;}
 if(paymentLeadId&&['leads','solar_leads'].includes(paymentLeadType)){
  payments=db.prepare('SELECT pp.*,u.name recorded_by_name FROM project_payments pp LEFT JOIN users u ON u.id=pp.recorded_by WHERE pp.lead_type=? AND pp.lead_id=? ORDER BY pp.payment_date DESC,pp.id DESC').all(paymentLeadType,paymentLeadId);
  legacyAdvance=db.prepare('SELECT id,amount,created_at FROM lead_advance_payments WHERE module=? AND lead_id=? ORDER BY id DESC').all(paymentLeadType,paymentLeadId);
 }
 const adjustments=db.prepare('SELECT a.*,u.name created_by_name,ru.name reversed_by_name FROM project_revenue_adjustments a LEFT JOIN users u ON u.id=a.created_by LEFT JOIN users ru ON ru.id=a.reversed_by WHERE a.project_id=? ORDER BY a.id DESC').all(p.id);
 res.json({project:{id:p.id,project_code:p.project_code,source_module:p.source_module,source_id:p.source_id,project_value_paise:p.project_value_paise},financials:pmFinancial(p.id),payments,legacy_advance_payments:legacyAdvance,adjustments});
});
app.post('/api/projects/:id/revenue-adjustments',(req,res)=>{
 const p=pmProject(req.params.id),b=req.body||{};if(!p)return res.status(404).json({error:'Project not found.'});
 if(!isAdminAccount(req.user)&&!['admin','manager'].includes(req.user?.role))return res.status(403).json({error:'Only Admin or Manager can adjust project revenue.'});
 if(p.closed_at)return res.status(409).json({error:'Closed projects cannot be adjusted.'});
 const amount=paise(b.amount),reason=String(b.reason||'').trim();
 if(!Number.isFinite(amount)||amount===0)return res.status(400).json({error:'Enter a valid non-zero adjustment amount.'});
 if(!reason)return res.status(400).json({error:'A reason is required for revenue adjustment.'});
 const tx=db.transaction(()=>{const r=db.prepare("INSERT INTO project_revenue_adjustments(project_id,amount_paise,reason,created_by) VALUES(?,?,?,?)").run(p.id,amount,reason,req.user.id);pmLog(p.id,'revenue_adjustment_created',null,{amount_paise:amount,reason},reason,req.user);return r.lastInsertRowid;});
 const id=tx();audit(req.user,'project_revenue_adjustment_created','projects',p.id);
 res.status(201).json({ok:true,id,financials:pmFinancial(p.id)});
});
app.post('/api/projects/:id/revenue-adjustments/:adjustmentId/reverse',(req,res)=>{
 const p=pmProject(req.params.id),reason=String(req.body?.reason||'').trim();if(!p)return res.status(404).json({error:'Project not found.'});
 if(!isAdminAccount(req.user)&&!['admin','manager'].includes(req.user?.role))return res.status(403).json({error:'Only Admin or Manager can reverse revenue adjustments.'});
 if(p.closed_at)return res.status(409).json({error:'Closed projects cannot be adjusted.'});
 if(!reason)return res.status(400).json({error:'A reason is required.'});
 const a=db.prepare("SELECT * FROM project_revenue_adjustments WHERE id=? AND project_id=? AND status='Active'").get(Number(req.params.adjustmentId),p.id);
 if(!a)return res.status(404).json({error:'Active revenue adjustment not found.'});
 db.prepare("UPDATE project_revenue_adjustments SET status='Reversed',reversed_by=?,reversed_at=CURRENT_TIMESTAMP WHERE id=?").run(req.user.id,a.id);
 pmLog(p.id,'revenue_adjustment_reversed',a,{status:'Reversed',reason},reason,req.user);audit(req.user,'project_revenue_adjustment_reversed','projects',p.id);
 res.json({ok:true,financials:pmFinancial(p.id)});
});
app.get('/api/projects/:id',(req,res)=>{const p=pmProject(req.params.id);if(!p)return res.status(404).json({error:'Project not found.'});const id=p.id;res.json({...p,financials:pmFinancial(id),materials:db.prepare('SELECT * FROM project_material_entries WHERE project_id=? ORDER BY id DESC').all(id),material_summaries:db.prepare('SELECT category,COUNT(*) entry_count,COALESCE(SUM(CASE WHEN reversed=0 THEN amount_paise ELSE 0 END),0) total_paise FROM project_material_entries WHERE project_id=? GROUP BY category ORDER BY category').all(id),structure:db.prepare('SELECT * FROM project_structure_work WHERE project_id=? ORDER BY id DESC').all(id),labour:db.prepare("SELECT l.*,COALESCE((SELECT group_concat(u.name, ', ') FROM project_labour_staff ls JOIN users u ON u.id=ls.staff_user_id WHERE ls.labour_id=l.id),u.name,l.contractor,'—') staff_names,(SELECT COUNT(*) FROM project_labour_staff ls WHERE ls.labour_id=l.id) staff_count FROM project_labour l LEFT JOIN users u ON u.id=l.staff_user_id WHERE l.project_id=? ORDER BY l.id DESC").all(id),labour_summary:db.prepare("SELECT u.name person,COUNT(DISTINCT l.id) entry_count,COALESCE(SUM(ls.allocated_amount_paise),0) total_paise FROM project_labour_staff ls JOIN project_labour l ON l.id=ls.labour_id JOIN users u ON u.id=ls.staff_user_id WHERE l.project_id=? AND l.reversed=0 AND u.role IN ('admin','manager','staff') AND u.id<>1 GROUP BY u.id,u.name ORDER BY total_paise DESC").all(id),labour_staff_count:db.prepare("SELECT COUNT(DISTINCT ls.staff_user_id) n FROM project_labour_staff ls JOIN project_labour l ON l.id=ls.labour_id WHERE l.project_id=? AND l.reversed=0").get(id).n,labour_days:db.prepare("SELECT COALESCE(SUM(days),0) n FROM project_labour WHERE project_id=? AND reversed=0 AND method='daily'").get(id).n,expenses:db.prepare('SELECT * FROM project_expenses WHERE project_id=? ORDER BY id DESC').all(id),inventory:db.prepare('SELECT t.*,i.name item_name FROM project_inventory_transactions t JOIN inventory i ON i.id=t.inventory_id WHERE t.project_id=? ORDER BY t.id DESC').all(id),activity:db.prepare('SELECT a.*,u.name performed_by_name FROM project_activity_logs a LEFT JOIN users u ON u.id=a.performed_by WHERE a.project_id=? ORDER BY a.id DESC LIMIT 200').all(id),documents:db.prepare('SELECT * FROM project_documents WHERE project_id=? ORDER BY id DESC').all(id)});});
// Section 18 API coverage: explicit resource endpoints and REST-style status/progress updates.
// These endpoints reuse the existing project tables, financial helpers, authentication and access middleware.
app.get('/api/projects/:id/materials',(req,res)=>{
 try{const p=pmProject(req.params.id);if(!p)return res.status(404).json({error:'Project not found.'});
 const rows=db.prepare('SELECT * FROM project_material_entries WHERE project_id=? ORDER BY id DESC').all(p.id);
 const summaries=db.prepare('SELECT category,COUNT(*) entry_count,COALESCE(SUM(CASE WHEN reversed=0 THEN amount_paise ELSE 0 END),0) total_paise FROM project_material_entries WHERE project_id=? GROUP BY category ORDER BY category').all(p.id);
 res.json({project_id:p.id,entries:rows,summaries});}catch(e){res.status(500).json({error:e.message})}
});
app.put('/api/projects/materials/:materialId',(req,res)=>{
 try{const old=db.prepare('SELECT * FROM project_material_entries WHERE id=?').get(Number(req.params.materialId));if(!old)return res.status(404).json({error:'Material entry not found.'});
 const p=pmProject(old.project_id);if(!p)return res.status(404).json({error:'Project not found.'});if(p.closed_at||old.reversed)return res.status(409).json({error:'Closed project or reversed material entries cannot be edited.'});
 const b=req.body||{},description=String(b.description??old.description??'').trim();if(!description)return res.status(400).json({error:'Purchase description is required.'});
 const category=String(b.category??old.category),allowedCategories=p.project_type==='Solar Installation'?['Solar Installation Material Cost','Structure Material Cost']:['General Material Purchase','Solar Installation Material Cost','Structure Material Cost'];if(!allowedCategories.includes(category))return res.status(400).json({error:'Invalid material category for this project.'});
 const mode=old.entry_mode||'consolidated';let qty=old.quantity,unit=old.unit,unitPrice=old.unit_price_paise,amount=old.amount_paise;
 if(mode==='itemized'){qty=Number(b.quantity??old.quantity);unit=String(b.unit??old.unit??'').trim();unitPrice=b.unit_price!==undefined?paise(b.unit_price):Number(old.unit_price_paise||0);if(!Number.isFinite(qty)||qty<=0||!unit||!Number.isSafeInteger(unitPrice)||unitPrice<0)return res.status(400).json({error:'Enter a valid quantity, unit and unit price.'});amount=Math.round(qty*unitPrice);}
 else {amount=b.amount!==undefined?paise(b.amount):Number(old.amount_paise||0);if(!Number.isSafeInteger(amount)||amount<0)return res.status(400).json({error:'Enter a valid non-negative purchase amount.'});}
 const next={category,description,amount_paise:amount};
 const tx=db.transaction(()=>{db.prepare('UPDATE project_material_entries SET category=?,material_name=?,description=?,quantity=?,unit=?,unit_price_paise=?,amount_paise=?,supplier=?,invoice_no=?,purchase_date=?,payment_status=?,attachment=?,remarks=? WHERE id=?').run(next.category,b.material_name??old.material_name,description,qty,unit,unitPrice,amount,b.supplier??old.supplier,b.invoice_no??old.invoice_no,b.purchase_date??old.purchase_date,b.payment_status??old.payment_status,b.attachment??old.attachment,b.remarks??old.remarks,old.id);pmLog(p.id,'material_purchase_updated',old,{id:old.id,...next},null,req.user)});tx();res.json({ok:true,id:old.id,amount_paise:amount});
 }catch(e){res.status(400).json({error:e.message})}
});
app.get('/api/projects/:id/structure',(req,res)=>{try{const p=pmProject(req.params.id);if(!p)return res.status(404).json({error:'Project not found.'});res.json(db.prepare('SELECT * FROM project_structure_work WHERE project_id=? ORDER BY id DESC').all(p.id));}catch(e){res.status(500).json({error:e.message})}});
app.put('/api/projects/structure/:structureId',(req,res)=>{
 try{const old=db.prepare('SELECT * FROM project_structure_work WHERE id=?').get(Number(req.params.structureId));if(!old)return res.status(404).json({error:'Structure work entry not found.'});const p=pmProject(old.project_id);if(!p)return res.status(404).json({error:'Project not found.'});if(p.closed_at||old.reversed)return res.status(409).json({error:'Closed project or reversed structure entries cannot be edited.'});
 const b=req.body||{},description=String(b.description??old.description??'').trim();if(!description)return res.status(400).json({error:'Structure work description is required.'});
 const fabrication=b.fabrication!==undefined?paise(b.fabrication):Number(old.fabrication_paise||0),installation=b.installation!==undefined?paise(b.installation):Number(old.installation_paise||0),transport=b.transport!==undefined?paise(b.transport):Number(old.transport_paise||0);
 if([fabrication,installation,transport].some(v=>!Number.isSafeInteger(v)||v<0)||fabrication+installation+transport<=0)return res.status(400).json({error:'Enter valid non-negative structure costs; at least one cost must be greater than zero.'});
 if(b.work_date&&!/^\d{4}-\d{2}-\d{2}$/.test(String(b.work_date)))return res.status(400).json({error:'Work date must use YYYY-MM-DD format.'});
 const tx=db.transaction(()=>{db.prepare('UPDATE project_structure_work SET description=?,fabrication_paise=?,installation_paise=?,transport_paise=?,vendor=?,work_date=?,attachment=?,remarks=? WHERE id=?').run(description,fabrication,installation,transport,b.vendor??old.vendor,b.work_date??old.work_date,b.attachment??old.attachment,b.remarks??old.remarks,old.id);pmLog(p.id,'structure_work_updated',old,{id:old.id,description,fabrication_paise:fabrication,installation_paise:installation,transport_paise:transport},null,req.user)});tx();res.json({ok:true,id:old.id,total_paise:fabrication+installation+transport});
 }catch(e){res.status(400).json({error:e.message})}
});
app.get('/api/projects/:id/labour',(req,res)=>{
 try{const p=pmProject(req.params.id);if(!p)return res.status(404).json({error:'Project not found.'});
 const rows=db.prepare("SELECT l.*,COALESCE((SELECT group_concat(u.name, ', ') FROM project_labour_staff ls JOIN users u ON u.id=ls.staff_user_id WHERE ls.labour_id=l.id),u.name,l.contractor,'—') staff_names,(SELECT COUNT(*) FROM project_labour_staff ls WHERE ls.labour_id=l.id) staff_count FROM project_labour l LEFT JOIN users u ON u.id=l.staff_user_id WHERE l.project_id=? ORDER BY l.id DESC").all(p.id);
 const allocations=db.prepare('SELECT ls.*,u.name staff_name FROM project_labour_staff ls JOIN project_labour l ON l.id=ls.labour_id JOIN users u ON u.id=ls.staff_user_id WHERE l.project_id=? ORDER BY ls.labour_id DESC,u.name').all(p.id);res.json({project_id:p.id,entries:rows,allocations});
 }catch(e){res.status(500).json({error:e.message})}
});
app.get('/api/projects/:id/expenses',(req,res)=>{try{const p=pmProject(req.params.id);if(!p)return res.status(404).json({error:'Project not found.'});res.json(db.prepare('SELECT * FROM project_expenses WHERE project_id=? ORDER BY id DESC').all(p.id));}catch(e){res.status(500).json({error:e.message})}});
app.patch('/api/projects/:id/status',(req,res)=>{
 try{const p=pmProject(req.params.id),b=req.body||{};if(!p)return res.status(404).json({error:'Project not found.'});if(p.closed_at)return res.status(409).json({error:'Project is closed.'});
 const allowed=['Planning','Approved','Material Procurement','In Progress','Installation','Testing','Completed','On Hold','Cancelled'];if(!allowed.includes(b.status))return res.status(400).json({error:'Invalid project status.'});
 const progress=b.progress===undefined?Number(p.progress||0):Number(b.progress);if(!Number.isFinite(progress)||progress<0||progress>100)return res.status(400).json({error:'Progress must be between 0 and 100.'});
 const tx=db.transaction(()=>{db.prepare('UPDATE projects SET status=?,progress=?,updated_by=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(b.status,Math.round(progress),req.user.id,p.id);pmLog(p.id,'status_changed',{status:p.status,progress:p.progress},{status:b.status,progress:Math.round(progress)},b.reason,req.user)});tx();res.json({ok:true,status:b.status,progress:Math.round(progress)});
 }catch(e){res.status(400).json({error:e.message})}
});
app.patch('/api/projects/:id/progress',(req,res)=>{
 try{const p=pmProject(req.params.id),b=req.body||{};if(!p)return res.status(404).json({error:'Project not found.'});if(p.closed_at)return res.status(409).json({error:'Project is closed.'});
 const progress=Number(b.progress);if(!Number.isFinite(progress)||progress<0||progress>100)return res.status(400).json({error:'Progress must be between 0 and 100.'});
 const tx=db.transaction(()=>{db.prepare('UPDATE projects SET progress=?,updated_by=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(Math.round(progress),req.user.id,p.id);pmLog(p.id,'progress_updated',{progress:p.progress},{progress:Math.round(progress)},b.reason,req.user)});tx();res.json({ok:true,progress:Math.round(progress)});
 }catch(e){res.status(400).json({error:e.message})}
});
app.get('/api/projects/reports/summary',(req,res)=>{
 try{const rows=db.prepare('SELECT * FROM projects ORDER BY id DESC').all();const totals=rows.reduce((a,p)=>{const f=pmFinancial(p.id);a.project_value_paise+=f.project_value_paise;a.estimated_cost_paise+=f.estimated_cost_paise;a.actual_cost_paise+=f.actual_cost_paise;a.estimated_profit_paise+=f.estimated_profit_paise;a.actual_profit_before_incentives_paise+=f.actual_profit_before_incentives_paise;a.base_incentive_expense_paise+=f.base_incentive_expense_paise;a.additional_incentive_expense_paise+=f.additional_incentive_expense_paise;return a},{project_value_paise:0,estimated_cost_paise:0,actual_cost_paise:0,estimated_profit_paise:0,actual_profit_before_incentives_paise:0,base_incentive_expense_paise:0,additional_incentive_expense_paise:0});
 res.json({total_projects:rows.length,active_projects:rows.filter(p=>!['Completed','Cancelled'].includes(p.status)).length,completed_projects:rows.filter(p=>p.status==='Completed').length,on_hold_projects:rows.filter(p=>p.status==='On Hold').length,totals});
 }catch(e){res.status(500).json({error:e.message})}
});
app.get('/api/projects/reports/materials',(req,res)=>{
 try{const projectId=Number(req.query.project_id||0);if(projectId&&!pmProject(projectId))return res.status(404).json({error:'Project not found.'});const filter=projectId?' AND p.id=?':'';const args=projectId?[projectId]:[];
 const entries=db.prepare(`SELECT p.id project_id,p.project_code,p.name project_name,m.id entry_id,m.category,m.entry_mode,m.material_name,m.description,m.quantity,m.unit,m.unit_price_paise,m.amount_paise,m.supplier,m.invoice_no,m.purchase_date,m.payment_status,m.reversed FROM project_material_entries m JOIN projects p ON p.id=m.project_id WHERE 1=1${filter} ORDER BY p.id DESC,m.id DESC`).all(...args);
 const structure=db.prepare(`SELECT p.id project_id,p.project_code,p.name project_name,s.id entry_id,s.description,s.fabrication_paise,s.installation_paise,s.transport_paise,(s.fabrication_paise+s.installation_paise+s.transport_paise) total_paise,s.vendor,s.work_date,s.reversed FROM project_structure_work s JOIN projects p ON p.id=s.project_id WHERE 1=1${filter} ORDER BY p.id DESC,s.id DESC`).all(...args);
 res.json({entries,structure});
 }catch(e){res.status(500).json({error:e.message})}
});
app.get('/api/projects/reports/profitability',(req,res)=>{
 try{const projectId=Number(req.query.project_id||0);if(projectId&&!pmProject(projectId))return res.status(404).json({error:'Project not found.'});const projects=projectId?[pmProject(projectId)]:db.prepare('SELECT * FROM projects ORDER BY id DESC').all();
 res.json(projects.map(p=>{const f=pmFinancial(p.id);return {project_id:p.id,project_code:p.project_code,project_name:p.name,customer_name:p.customer_name,project_type:p.project_type,estimated_material_paise:f.estimated_material_paise,actual_material_paise:f.material_paise,estimated_structure_paise:f.estimated_structure_paise,actual_structure_paise:f.structure_paise,estimated_labour_paise:f.estimated_labour_paise,actual_labour_paise:f.labour_paise,estimated_expenses_paise:f.estimated_expenses_paise,actual_expenses_paise:f.expenses_paise,estimated_cost_paise:f.estimated_cost_paise,actual_cost_paise:f.actual_cost_paise,estimated_profit_paise:f.estimated_profit_paise,actual_profit_before_incentives_paise:f.actual_profit_before_incentives_paise,base_incentive_expense_paise:f.base_incentive_expense_paise,additional_incentive_expense_paise:f.additional_incentive_expense_paise,actual_profit_after_incentives_paise:f.actual_profit_after_incentives_paise,cost_variance_paise:f.cost_variance_paise,profit_variance_paise:f.profit_variance_paise}}));
 }catch(e){res.status(500).json({error:e.message})}
});

app.put('/api/projects/:id',(req,res)=>{const p=pmProject(req.params.id);if(!p)return res.status(404).json({error:'Project not found.'});if(p.closed_at)return res.status(400).json({error:'Closed project cannot be edited.'});const b=req.body||{};db.prepare('UPDATE projects SET name=?,project_type=?,customer_name=?,contact_person=?,phone=?,location=?,description=?,project_value_paise=?,estimated_material_paise=?,estimated_structure_paise=?,estimated_labour_paise=?,estimated_expenses_paise=?,start_date=?,expected_completion_date=?,project_manager_id=?,assigned_staff_json=?,updated_by=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(String(b.name||p.name),b.project_type||p.project_type,String(b.customer_name||p.customer_name),b.contact_person??p.contact_person,b.phone??p.phone,b.location??p.location,b.description??p.description,b.project_value!==undefined?paise(b.project_value):p.project_value_paise,b.estimated_material!==undefined?paise(b.estimated_material):p.estimated_material_paise,b.estimated_structure!==undefined?paise(b.estimated_structure):p.estimated_structure_paise,b.estimated_labour!==undefined?paise(b.estimated_labour):p.estimated_labour_paise,b.estimated_expenses!==undefined?paise(b.estimated_expenses):p.estimated_expenses_paise,b.start_date??p.start_date,b.expected_completion_date??p.expected_completion_date,b.project_manager_id??p.project_manager_id,JSON.stringify(b.assigned_staff||JSON.parse(p.assigned_staff_json||'[]')),req.user.id,p.id);pmLog(p.id,'project_updated',p,b,null,req.user);res.json({ok:true})});
app.post('/api/projects/:id/status',(req,res)=>{const p=pmProject(req.params.id),b=req.body||{};if(!p)return res.status(404).json({error:'Project not found.'});const allowed=['Planning','Approved','Material Procurement','In Progress','Installation','Testing','Completed','On Hold','Cancelled'];if(!allowed.includes(b.status))return res.status(400).json({error:'Invalid project status.'});if(p.closed_at)return res.status(400).json({error:'Project is closed.'});db.prepare('UPDATE projects SET status=?,progress=?,updated_by=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(b.status,Math.max(0,Math.min(100,Number(b.progress??p.progress))),req.user.id,p.id);pmLog(p.id,'status_changed',{status:p.status,progress:p.progress},{status:b.status,progress:b.progress},b.reason,req.user);res.json({ok:true})});
app.post('/api/projects/:id/close',(req,res)=>{const p=pmProject(req.params.id);if(!p)return res.status(404).json({error:'Project not found.'});db.prepare("UPDATE projects SET closed_at=CURRENT_TIMESTAMP,status='Completed',progress=100,updated_by=? WHERE id=?").run(req.user.id,p.id);pmLog(p.id,'project_closed',p.status,'Completed',req.body?.reason,req.user);res.json({ok:true})});
app.post('/api/projects/:id/materials',(req,res)=>{try{const p=pmProject(req.params.id),b=req.body||{};if(!p)return res.status(404).json({error:'Project not found.'});if(p.closed_at)return res.status(400).json({error:'Project is closed.'});const description=String(b.description||'').trim();if(!description)return res.status(400).json({error:'Purchase description is required.'});const solar=p.project_type==='Solar Installation',mode=solar?'consolidated':(p.material_mode||'consolidated');const allowed=solar?['Solar Installation Material Cost','Structure Material Cost']:['General Material Purchase','Solar Installation Material Cost','Structure Material Cost'];const category=String(b.category|| (solar?'Solar Installation Material Cost':'General Material Purchase'));if(!allowed.includes(category))return res.status(400).json({error:'Invalid material category for this project.'});let qty=null,unit=null,unitPrice=null,amount=paise(b.amount);if(mode==='itemized'){qty=Number(b.quantity);unit=String(b.unit||'').trim();unitPrice=paise(b.unit_price);if(!Number.isFinite(qty)||qty<=0||!unit||unitPrice<0)return res.status(400).json({error:'Enter a valid quantity, unit and unit price.'});amount=Math.round(qty*unitPrice);if(b.amount!==undefined&&Math.abs(paise(b.amount)-amount)>1)return res.status(400).json({error:'Total amount must equal quantity × unit price.'});}else if(amount<0||!Number.isSafeInteger(amount))return res.status(400).json({error:'Enter a valid purchase amount.'});const r=db.prepare('INSERT INTO project_material_entries(project_id,category,entry_mode,material_name,description,quantity,unit,unit_price_paise,amount_paise,supplier,invoice_no,purchase_date,payment_status,attachment,remarks,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(p.id,category,mode,mode==='itemized'?String(b.material_name||description):null,description,qty,unit,unitPrice,amount,b.supplier||null,b.invoice_no||null,b.purchase_date||null,b.payment_status||'Pending',b.attachment||null,b.remarks||null,req.user.id);pmLog(p.id,'material_purchase_added',null,{id:r.lastInsertRowid,category,mode,amount_paise:amount},null,req.user);res.status(201).json({id:r.lastInsertRowid,amount_paise:amount,category,entry_mode:mode});}catch(e){res.status(400).json({error:e.message})}});
app.post('/api/projects/:id/structure',(req,res)=>{try{const p=pmProject(req.params.id),b=req.body||{};if(!p)return res.status(404).json({error:'Project not found.'});if(p.closed_at)return res.status(409).json({error:'Closed projects cannot accept new structure work.'});const description=String(b.description||'').trim();if(!description)return res.status(400).json({error:'Structure work description is required.'});const fabrication=paise(b.fabrication),installation=paise(b.installation),transport=paise(b.transport);if([fabrication,installation,transport].some(v=>!Number.isSafeInteger(v)||v<0))return res.status(400).json({error:'Structure work costs must be valid non-negative amounts.'});if(fabrication+installation+transport<=0)return res.status(400).json({error:'Enter at least one structure work cost.'});if(b.work_date&&!/^\d{4}-\d{2}-\d{2}$/.test(String(b.work_date)))return res.status(400).json({error:'Work date must use YYYY-MM-DD format.'});const r=db.prepare('INSERT INTO project_structure_work(project_id,description,fabrication_paise,installation_paise,transport_paise,vendor,work_date,attachment,remarks,created_by) VALUES(?,?,?,?,?,?,?,?,?,?)').run(p.id,description,fabrication,installation,transport,String(b.vendor||'').trim()||null,b.work_date||null,String(b.attachment||'').trim()||null,String(b.remarks||'').trim()||null,req.user.id);const total=fabrication+installation+transport;pmLog(p.id,'structure_work_added',null,{id:r.lastInsertRowid,description,total_paise:total},null,req.user);res.status(201).json({id:r.lastInsertRowid,total_paise:total});}catch(e){res.status(400).json({error:e.message})}});
app.post('/api/projects/:id/labour',(req,res)=>{try{
 const p=pmProject(req.params.id),b=req.body||{};if(!p)return res.status(404).json({error:'Project not found.'});if(p.closed_at)return res.status(409).json({error:'Closed projects cannot accept new labour records.'});
 const method=String(b.method||'daily');if(!['daily','fixed'].includes(method))return res.status(400).json({error:'Select Daily Rate × Days or Fixed Amount.'});
 const description=String(b.description||'').trim();if(!description)return res.status(400).json({error:'Work description is required.'});
 let staffIds=Array.isArray(b.staff_user_ids)?b.staff_user_ids.map(Number):[];if(!staffIds.length&&b.staff_user_id)staffIds=[Number(b.staff_user_id)];staffIds=[...new Set(staffIds)];
 if(!staffIds.length)return res.status(400).json({error:'Select at least one staff member.'});
 if(staffIds.some(x=>!Number.isInteger(x)||x<=0))return res.status(400).json({error:'Select valid staff members.'});
 const placeholders=staffIds.map(()=>'?').join(',');const active=db.prepare(`SELECT id FROM users WHERE ${OPERATIONAL_USER_SELECTOR_WHERE} AND id IN (${placeholders})`).all(...staffIds).map(x=>x.id);if(active.length!==staffIds.length)return res.status(400).json({error:'One or more selected staff members are inactive or do not exist.'});
 let days=null,rate=null,fixed=null,amount=0,allocations=[];const count=staffIds.length;
 if(method==='daily'){days=Number(b.days);rate=paise(b.daily_rate);if(!Number.isFinite(days)||days<=0||!Number.isSafeInteger(rate)||rate<0)return res.status(400).json({error:'Daily Rate must be non-negative and Number of Days must be positive.'});amount=Math.round(rate*count*days);const perStaff=Math.round(rate*days);allocations=staffIds.map((staff_user_id)=>({staff_user_id,allocated_amount_paise:perStaff}));}
 else{fixed=paise(b.fixed_amount);if(!Number.isSafeInteger(fixed)||fixed<0)return res.status(400).json({error:'Fixed labour amount must be a valid non-negative amount.'});amount=fixed;const base=Math.floor(amount/count),rem=amount-base*count;allocations=staffIds.map((staff_user_id,i)=>({staff_user_id,allocated_amount_paise:base+(i<rem?1:0)}));}
 if(b.work_date&&!/^\d{4}-\d{2}-\d{2}$/.test(String(b.work_date)))return res.status(400).json({error:'Work date must use YYYY-MM-DD format.'});
 const tx=db.transaction(()=>{const r=db.prepare('INSERT INTO project_labour(project_id,staff_user_id,contractor,work_type,description,work_location,method,days,daily_rate_paise,fixed_amount_paise,amount_paise,work_date,remarks,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(p.id,staffIds[0],null,String(b.work_type||'').trim()||null,description,String(b.work_location||'').trim()||null,method,days,rate,fixed,amount,b.work_date||null,String(b.remarks||'').trim()||null,req.user.id);const add=db.prepare('INSERT INTO project_labour_staff(labour_id,staff_user_id,allocated_amount_paise) VALUES(?,?,?)');allocations.forEach(x=>add.run(r.lastInsertRowid,x.staff_user_id,x.allocated_amount_paise));pmLog(p.id,'labour_added',null,{id:r.lastInsertRowid,method,amount_paise:amount,staff_user_ids:staffIds,staff_count:count,days},null,req.user);return r.lastInsertRowid;});const labourId=tx();res.status(201).json({id:labourId,amount_paise:amount,method,staff_count:count,days});
 }catch(e){res.status(400).json({error:e.message})}});
app.put('/api/projects/labour/:labourId',(req,res)=>{try{const b=req.body||{},old=db.prepare('SELECT * FROM project_labour WHERE id=?').get(Number(req.params.labourId));if(!old)return res.status(404).json({error:'Labour entry not found.'});const p=pmProject(old.project_id);if(p.closed_at||old.reversed)return res.status(409).json({error:'Closed or reversed labour entries cannot be edited.'});const method=String(b.method||old.method);if(method!=='daily')return res.status(400).json({error:'Only daily rate labour entries can be edited here.'});const staffIds=Array.isArray(b.staff_user_ids)?[...new Set(b.staff_user_ids.map(Number))]:db.prepare('SELECT staff_user_id FROM project_labour_staff WHERE labour_id=?').all(old.id).map(x=>x.staff_user_id);if(!staffIds.length||staffIds.some(x=>!Number.isInteger(x)||x<=0))return res.status(400).json({error:'Select at least one valid staff member.'});const ids=staffIds.map(()=>'?').join(',');const active=db.prepare(`SELECT id FROM users WHERE ${OPERATIONAL_USER_SELECTOR_WHERE} AND id IN (${ids})`).all(...staffIds);if(active.length!==staffIds.length)return res.status(400).json({error:'One or more staff members are unavailable.'});const days=Number(b.days??old.days),rate=paise(b.daily_rate??Number(old.daily_rate_paise||0)/100);if(!Number.isFinite(days)||days<=0||!Number.isSafeInteger(rate)||rate<0)return res.status(400).json({error:'Daily Rate must be non-negative and Days must be positive.'});const amount=Math.round(rate*staffIds.length*days),perStaff=Math.round(rate*days);const tx=db.transaction(()=>{db.prepare('UPDATE project_labour SET staff_user_id=?,days=?,daily_rate_paise=?,amount_paise=?,description=?,work_type=?,work_location=?,work_date=?,remarks=? WHERE id=?').run(staffIds[0],days,rate,amount,String(b.description??old.description),b.work_type??old.work_type,b.work_location??old.work_location,b.work_date??old.work_date,b.remarks??old.remarks,old.id);db.prepare('DELETE FROM project_labour_staff WHERE labour_id=?').run(old.id);const add=db.prepare('INSERT INTO project_labour_staff(labour_id,staff_user_id,allocated_amount_paise) VALUES(?,?,?)');staffIds.forEach(id=>add.run(old.id,id,perStaff));pmLog(p.id,'labour_updated',old,{id:old.id,amount_paise:amount,staff_user_ids:staffIds,days},null,req.user)});tx();res.json({ok:true,amount_paise:amount,staff_count:staffIds.length});}catch(e){res.status(400).json({error:e.message})}});
app.post('/api/projects/labour/:labourId/reverse',(req,res)=>{try{const old=db.prepare('SELECT * FROM project_labour WHERE id=?').get(Number(req.params.labourId));if(!old)return res.status(404).json({error:'Labour entry not found.'});const p=pmProject(old.project_id);if(p.closed_at)return res.status(409).json({error:'Closed project labour cannot be reversed.'});if(old.reversed)return res.status(409).json({error:'Labour entry is already reversed.'});const reason=String(req.body?.reason||'').trim();if(!reason)return res.status(400).json({error:'A reversal reason is required.'});const tx=db.transaction(()=>{db.prepare('UPDATE project_labour SET reversed=1 WHERE id=?').run(old.id);pmLog(p.id,'labour_reversed',old,{id:old.id,amount_paise:old.amount_paise},reason,req.user)});tx();res.json({ok:true});}catch(e){res.status(400).json({error:e.message})}});
app.post('/api/projects/:id/expenses',(req,res)=>{const p=pmProject(req.params.id),b=req.body||{};if(!p)return res.status(404).json({error:'Project not found.'});const amount=paise(b.amount);if(!String(b.description||'').trim()||amount<0)return res.status(400).json({error:'Expense description and valid amount are required.'});const r=db.prepare('INSERT INTO project_expenses(project_id,category,description,expense_date,amount_paise,paid_to,payment_method,payment_status,remarks,created_by) VALUES(?,?,?,?,?,?,?,?,?,?)').run(p.id,b.category||'Miscellaneous',b.description,b.expense_date||null,amount,b.paid_to||null,b.payment_method||null,b.payment_status||'Pending',b.remarks||null,req.user.id);pmLog(p.id,'expense_added',null,{id:r.lastInsertRowid,amount},null,req.user);res.status(201).json({id:r.lastInsertRowid})});
app.put('/api/projects/expenses/:expenseId',(req,res)=>{try{const old=db.prepare('SELECT * FROM project_expenses WHERE id=?').get(Number(req.params.expenseId));if(!old)return res.status(404).json({error:'Expense not found.'});const p=pmProject(old.project_id),b=req.body||{};if(p.closed_at)return res.status(409).json({error:'Closed project expenses cannot be edited.'});if(old.reversed)return res.status(409).json({error:'Reversed expenses cannot be edited.'});const amount=paise(b.amount);if(!String(b.description||'').trim()||!Number.isFinite(amount)||amount<0)return res.status(400).json({error:'Expense description and valid amount are required.'});const tx=db.transaction(()=>{db.prepare('UPDATE project_expenses SET category=?,description=?,expense_date=?,amount_paise=?,paid_to=?,payment_method=?,payment_status=?,receipt=?,remarks=? WHERE id=?').run(b.category||'Miscellaneous',String(b.description).trim(),b.expense_date||null,amount,b.paid_to||null,b.payment_method||null,b.payment_status||'Pending',b.receipt||null,b.remarks||null,old.id);pmLog(p.id,'expense_updated',old,{id:old.id,amount_paise:amount,category:b.category||'Miscellaneous'},null,req.user)});tx();res.json({ok:true});}catch(e){res.status(400).json({error:e.message})}});
app.post('/api/projects/expenses/:expenseId/reverse',(req,res)=>{try{const old=db.prepare('SELECT * FROM project_expenses WHERE id=?').get(Number(req.params.expenseId));if(!old)return res.status(404).json({error:'Expense not found.'});const p=pmProject(old.project_id);if(p.closed_at)return res.status(409).json({error:'Closed project expenses cannot be reversed.'});if(old.reversed)return res.status(409).json({error:'Expense is already reversed.'});const reason=String(req.body?.reason||'').trim();if(!reason)return res.status(400).json({error:'A reversal reason is required.'});const tx=db.transaction(()=>{db.prepare('UPDATE project_expenses SET reversed=1 WHERE id=?').run(old.id);pmLog(p.id,'expense_reversed',old,{id:old.id,amount_paise:old.amount_paise},reason,req.user)});tx();res.json({ok:true});}catch(e){res.status(400).json({error:e.message})}});

app.get('/api/projects/inventory-options',(req,res)=>res.json(db.prepare('SELECT id,name,sku,category,quantity,unit_price,supplier FROM inventory ORDER BY name').all()));app.post('/api/projects/inventory/:inventoryId/adjust-stock',(req,res)=>{try{const role=String(req.user?.role||'').toLowerCase();if(!['admin','manager'].includes(role))return res.status(403).json({error:'Only Admin or Manager can adjust stock.'});const item=db.prepare('SELECT * FROM inventory WHERE id=?').get(Number(req.params.inventoryId)),b=req.body||{},next=Number(b.adjusted_quantity),reason=String(b.reason||'').trim();if(!item)return res.status(404).json({error:'Inventory item not found.'});if(!Number.isInteger(next)||next<0||!reason)return res.status(400).json({error:'Enter a valid non-negative stock quantity and adjustment reason.'});const tx=db.transaction(()=>{db.prepare('UPDATE inventory SET quantity=? WHERE id=?').run(next,item.id);db.prepare('INSERT INTO inventory_stock_adjustments(inventory_id,previous_quantity,adjusted_quantity,change_quantity,reason,performed_by) VALUES(?,?,?,?,?,?)').run(item.id,item.quantity,next,next-item.quantity,reason,req.user.id)});tx();res.json({ok:true,quantity:next});}catch(e){res.status(400).json({error:e.message})}});

app.post('/api/projects/:id/inventory-issue',(req,res)=>{const p=pmProject(req.params.id),b=req.body||{},item=db.prepare('SELECT * FROM inventory WHERE id=?').get(Number(b.inventory_id)),qty=Math.floor(Number(b.quantity));if(!p||!item)return res.status(404).json({error:'Project or inventory item not found.'});if(p.closed_at)return res.status(409).json({error:'Closed project inventory cannot be changed.'});if(qty<=0||qty>item.quantity)return res.status(400).json({error:'Quantity must be positive and available in stock.'});const cost=paise(item.unit_price),tx=db.transaction(()=>{db.prepare('UPDATE inventory SET quantity=quantity-? WHERE id=? AND quantity>=?').run(qty,item.id,qty);const r=db.prepare("INSERT INTO project_inventory_transactions(project_id,inventory_id,transaction_type,quantity,unit_cost_paise,total_cost_paise,notes,performed_by) VALUES(?,?,'Issue',?,?,?,?,?)").run(p.id,item.id,qty,cost,cost*qty,b.notes||null,req.user.id);pmLog(p.id,'inventory_issued',null,{inventory_id:item.id,quantity:qty,total_cost_paise:cost*qty},null,req.user);return r.lastInsertRowid});try{res.status(201).json({id:tx()})}catch(e){res.status(400).json({error:e.message})}});
app.post('/api/projects/:id/inventory-return',(req,res)=>{const p=pmProject(req.params.id),b=req.body||{},issue=db.prepare("SELECT * FROM project_inventory_transactions WHERE id=? AND project_id=? AND transaction_type='Issue'").get(Number(b.issue_id),Number(req.params.id)),qty=Math.floor(Number(b.quantity));if(!p||!issue)return res.status(404).json({error:'Inventory issue not found.'});if(p.closed_at)return res.status(409).json({error:'Closed project inventory cannot be changed.'});const returned=Number(db.prepare("SELECT COALESCE(SUM(quantity),0) n FROM project_inventory_transactions WHERE reference_id=? AND transaction_type IN ('Return','Reversal')").get(issue.id).n);if(qty<=0||qty>issue.quantity-returned)return res.status(400).json({error:'Return quantity exceeds unreturned issue quantity.'});const tx=db.transaction(()=>{db.prepare('UPDATE inventory SET quantity=quantity+? WHERE id=?').run(qty,issue.inventory_id);db.prepare("INSERT INTO project_inventory_transactions(project_id,inventory_id,transaction_type,quantity,unit_cost_paise,total_cost_paise,reference_id,notes,performed_by) VALUES(?,?,'Return',?,?,?,?,?,?)").run(p.id,issue.inventory_id,qty,issue.unit_cost_paise,issue.unit_cost_paise*qty,issue.id,b.notes||null,req.user.id);pmLog(p.id,'inventory_returned',null,{issue_id:issue.id,quantity:qty},null,req.user)});try{tx();res.json({ok:true})}catch(e){res.status(400).json({error:e.message})}});
app.post('/api/projects/:id/inventory-reversal',(req,res)=>{try{const p=pmProject(req.params.id),b=req.body||{},issue=db.prepare("SELECT * FROM project_inventory_transactions WHERE id=? AND project_id=? AND transaction_type='Issue'").get(Number(b.issue_id),Number(req.params.id));if(!p||!issue)return res.status(404).json({error:'Inventory issue not found.'});if(p.closed_at)return res.status(409).json({error:'Closed project inventory cannot be reversed.'});const reason=String(b.reason||'').trim();if(!reason)return res.status(400).json({error:'A reversal reason is required.'});const returned=Number(db.prepare("SELECT COALESCE(SUM(quantity),0) n FROM project_inventory_transactions WHERE reference_id=? AND transaction_type IN ('Return','Reversal')").get(issue.id).n);const remaining=Number(issue.quantity)-returned;if(remaining<=0)return res.status(409).json({error:'No remaining quantity is available to reverse.'});const tx=db.transaction(()=>{db.prepare('UPDATE inventory SET quantity=quantity+? WHERE id=?').run(remaining,issue.inventory_id);db.prepare("INSERT INTO project_inventory_transactions(project_id,inventory_id,transaction_type,quantity,unit_cost_paise,total_cost_paise,reference_id,notes,performed_by) VALUES(?,?,'Reversal',?,?,?,?,?,?)").run(p.id,issue.inventory_id,remaining,issue.unit_cost_paise,issue.unit_cost_paise*remaining,issue.id,reason,req.user.id);pmLog(p.id,'inventory_issue_reversed',issue,{issue_id:issue.id,quantity:remaining},reason,req.user)});tx();res.json({ok:true,reversed_quantity:remaining});}catch(e){res.status(400).json({error:e.message})}});
app.get('/api/projects/reports/all',(req,res)=>{try{
 const projectId=Number(req.query.project_id||0),where=projectId?'WHERE p.id=?':'',args=projectId?[projectId]:[];
 const projects=db.prepare(`SELECT p.* FROM projects p ${where} ORDER BY p.id DESC`).all(...args);
 const financial=projects.map(p=>{const f=pmFinancial(p.id);return {project_id:p.id,project_code:p.project_code,project_name:p.name,customer:p.customer_name,project_type:p.project_type,project_value_paise:f.project_value_paise,estimated_cost_paise:f.estimated_cost_paise,actual_cost_paise:f.actual_cost_paise,estimated_profit_paise:f.estimated_profit_paise,actual_profit_paise:f.actual_profit_before_incentives_paise,incentive_expense_paise:f.base_incentive_expense_paise+f.additional_incentive_expense_paise,outstanding_paise:f.outstanding_balance_paise,estimated_material_paise:f.estimated_material_paise,actual_material_paise:f.material_paise,estimated_structure_paise:f.estimated_structure_paise,actual_structure_paise:f.structure_paise,estimated_labour_paise:f.estimated_labour_paise,actual_labour_paise:f.labour_paise,estimated_expenses_paise:f.estimated_expenses_paise,actual_expenses_paise:f.expenses_paise}});
 const materials=db.prepare(`SELECT p.id project_id,p.project_code,p.name project_name,m.category,COUNT(*) entries,COALESCE(SUM(m.amount_paise),0) total_paise FROM project_material_entries m JOIN projects p ON p.id=m.project_id ${where.replace('p.id','p.id')} ${projectId?'AND':'WHERE'} m.reversed=0 GROUP BY p.id,m.category ORDER BY p.id DESC,m.category`).all(...args);
 const labour=db.prepare(`SELECT p.id project_id,p.project_code,p.name project_name,u.id staff_id,u.name staff_name,l.work_type,l.method,COALESCE(SUM(CASE WHEN l.method='daily' THEN l.days ELSE 0 END),0) days,COALESCE(SUM(ls.allocated_amount_paise),0) labour_cost_paise,COALESCE(AVG(l.daily_rate_paise),0) daily_rate_paise,COALESCE(SUM(CASE WHEN l.method='fixed' THEN ls.allocated_amount_paise ELSE 0 END),0) fixed_amount_paise FROM project_labour_staff ls JOIN project_labour l ON l.id=ls.labour_id JOIN projects p ON p.id=l.project_id JOIN users u ON u.id=ls.staff_user_id ${where} ${projectId?'AND':'WHERE'} l.reversed=0 AND u.role IN ('admin','manager','staff') AND u.id<>1 GROUP BY p.id,u.id,l.work_type,l.method ORDER BY p.id DESC,u.name`).all(...args);
 const expenses=db.prepare(`SELECT p.id project_id,p.project_code,p.name project_name,e.category,e.expense_date,e.description,e.amount_paise,e.paid_to FROM project_expenses e JOIN projects p ON p.id=e.project_id ${where} ${projectId?'AND':'WHERE'} e.reversed=0 ORDER BY p.id DESC,e.expense_date DESC`).all(...args);
 const staff=labour.reduce((acc,x)=>{let r=acc.find(y=>y.staff_id===x.staff_id&&y.project_id===x.project_id);if(!r){r={project_id:x.project_id,project_code:x.project_code,project_name:x.project_name,staff_id:x.staff_id,staff_name:x.staff_name,labour_cost_paise:0,base_incentive_paise:0,additional_incentive_paise:0};acc.push(r)}r.labour_cost_paise+=Number(x.labour_cost_paise||0);return acc},[]);
 for(const r of staff){const p=projects.find(x=>x.id===r.project_id);if(p?.source_module&&p.source_id&&['leads','solar_leads'].includes(p.source_module)){r.base_incentive_paise=Number(db.prepare("SELECT COALESCE(SUM(COALESCE(a.approved_paise,a.calculated_paise)),0) n FROM incentives i JOIN incentive_allocations a ON a.incentive_id=i.id WHERE i.lead_type=? AND i.lead_id=? AND i.approval_status IN ('Approved','Paid','Partially Paid') AND a.staff_user_id=? AND a.active=1").get(p.source_module,p.source_id,r.staff_id)?.n||0);r.additional_incentive_paise=Number(db.prepare("SELECT COALESCE(SUM(COALESCE(a.approved_paise,a.additional_amount_paise)),0) n FROM additional_incentives i JOIN additional_incentive_allocations a ON a.additional_incentive_id=i.id WHERE i.work_type=? AND i.work_id=? AND i.approval_status IN ('Approved','Partially Paid','Paid') AND a.staff_user_id=?").get(p.source_module,p.source_id,r.staff_id)?.n||0)}}
 res.json({financial,materials,labour,expenses,staff});
 }catch(e){res.status(500).json({error:e.message})}});
app.get('/api/projects/reports/financial',(req,res)=>{const rows=db.prepare('SELECT * FROM projects ORDER BY id DESC').all().map(p=>({...p,financials:pmFinancial(p.id)}));res.json(rows)});
app.get('/api/projects/reports/labour',(req,res)=>{const rows=db.prepare("SELECT p.id project_id,p.project_code,p.name project_name,u.id staff_id,u.name staff_name,COUNT(DISTINCT l.id) entry_count,COALESCE(SUM(ls.allocated_amount_paise),0) labour_cost_paise,COALESCE(SUM(CASE WHEN l.method='daily' THEN l.days ELSE 0 END),0) labour_days FROM project_labour_staff ls JOIN project_labour l ON l.id=ls.labour_id JOIN projects p ON p.id=l.project_id JOIN users u ON u.id=ls.staff_user_id WHERE l.reversed=0 AND u.role IN ('admin','manager','staff') AND u.id<>1 GROUP BY p.id,u.id ORDER BY p.id DESC,u.name").all();res.json(rows)});

app.get('/api/auth/me', auth, (req,res) => res.json({user:{...req.user,roles:isOwnerAccount(req.user)?['admin','staff']:[req.user.role],is_owner:isOwnerAccount(req.user)}, permissions:Object.fromEntries(permissionModules.map(m=>[m,Object.fromEntries(['view','create','edit','delete'].map(a=>[a,can(req,m,a)]))]))}));
app.get('/api/auth/profile',auth,(req,res)=>{
 const u=db.prepare('SELECT id,name,email,role,active,must_change_password FROM users WHERE id=?').get(req.user.id);
 const staff=db.prepare('SELECT phone FROM staff WHERE lower(email)=lower(?) ORDER BY id DESC LIMIT 1').get(req.user.email);
 res.json({id:u.id,user_id:u.id,name:u.name,email:u.email,role:u.role,phone:staff?.phone||'',must_change_password:!!u.must_change_password});
});
app.put('/api/auth/profile',auth,(req,res)=>{
 const name=String(req.body?.name??'').trim();
 const email=String(req.body?.email??'').trim().toLowerCase();
 const phone=String(req.body?.phone??'').trim();
 if(name.length<2||name.length>100)return res.status(400).json({error:'Full name must be 2–100 characters.'});
 if(email.length>160||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return res.status(400).json({error:'Enter a valid email address.'});
 if(phone.length>25|| (phone && !/^[+0-9()\-\s]{7,25}$/.test(phone)))return res.status(400).json({error:'Enter a valid phone number.'});
 const current=db.prepare('SELECT id,email FROM users WHERE id=? AND active=1').get(req.user.id);
 if(!current)return res.status(401).json({error:'Account unavailable.'});
 const duplicate=db.prepare('SELECT id FROM users WHERE lower(email)=lower(?) AND id<>?').get(email,current.id);
 if(duplicate)return res.status(409).json({error:'This email address is already used by another account.'});
 const tx=db.transaction(()=>{
  db.prepare('UPDATE users SET name=?,email=? WHERE id=?').run(name,email,current.id);
  // Keep the linked staff directory record in sync, but never touch another staff member.
  db.prepare('UPDATE staff SET name=?,email=?,phone=? WHERE user_id=?').run(name,email,phone,current.id);
 });
 tx();
 audit(req.user,'profile_updated','users',current.id);
 res.json({ok:true,message:'Profile updated successfully. Please sign in again if your email address changed.'});
});
function createStaffNotification(userId,entityType,entityId,title,message,customerName,actorId){
 db.prepare('INSERT INTO notifications(user_id,entity_type,entity_id,title,message,customer_name,assigned_by) VALUES(?,?,?,?,?,?,?)')
 .run(userId,entityType,entityId,title,message,customerName||'',actorId||null);
}
// Global staff eligibility policy: Admin, Manager and Staff accounts are selectable; immutable System Admin/Owner is excluded.
function eligibleStaffProfileRows(){
 return db.prepare(`SELECT s.* FROM staff s
  WHERE s.status='Active' AND NOT EXISTS (
   SELECT 1 FROM users u WHERE
    (u.id=s.user_id OR (s.user_id IS NULL AND trim(COALESCE(s.email,''))<>'' AND lower(trim(u.email))=lower(trim(s.email)))
     OR (s.user_id IS NULL AND trim(COALESCE(s.email,''))='' AND lower(trim(u.name))=lower(trim(s.name))))
    AND (u.id=? OR u.active<>1)
  ) ORDER BY s.name`).all(SYSTEM_ADMIN_USER_ID);
}
function eligibleStaffProfileIds(ids){
 const unique=[...new Set((ids||[]).map(Number).filter(n=>Number.isInteger(n)&&n>0))];
 if(!unique.length)return [];
 return db.prepare(`SELECT s.id FROM staff s
  WHERE s.status='Active' AND s.id IN (${unique.map(()=>'?').join(',')}) AND NOT EXISTS (
   SELECT 1 FROM users u WHERE
    (u.id=s.user_id OR (s.user_id IS NULL AND trim(COALESCE(s.email,''))<>'' AND lower(trim(u.email))=lower(trim(s.email)))
     OR (s.user_id IS NULL AND trim(COALESCE(s.email,''))='' AND lower(trim(u.name))=lower(trim(s.name))))
    AND (u.id=? OR u.active<>1)
  )`).all(...unique,SYSTEM_ADMIN_USER_ID).map(x=>x.id);
}

// Resolve the CRM login account for a staff directory record.
// Email is preferred. If the staff email is blank, allow an exact unique name match.
// Ambiguous matches are deliberately rejected to prevent sending private work details to the wrong user.
function resolveStaffUser(staffId){
 const person=db.prepare('SELECT name,email FROM staff WHERE id=? AND status=\'Active\'').get(staffId);
 if(!person)return null;
 if(person.email && person.email.trim()){
  const matches=db.prepare('SELECT id FROM users WHERE active=1 AND lower(trim(email))=lower(trim(?))').all(person.email);
  if(matches.length===1)return matches[0];
 }
 if(person.name && person.name.trim()){
  const staffNameMatches=db.prepare('SELECT id FROM staff WHERE status=\'Active\' AND lower(trim(name))=lower(trim(?))').all(person.name);
  const userMatches=db.prepare('SELECT id FROM users WHERE active=1 AND lower(trim(name))=lower(trim(?))').all(person.name);
  if(staffNameMatches.length===1 && userMatches.length===1)return userMatches[0];
 }
 return null;
}
app.get('/api/notifications',auth,(req,res)=>{
 const rows=db.prepare(`SELECT n.id,n.task_id,n.ticket_id,n.entity_type,n.entity_id,n.customer_name,n.assigned_by,n.title,n.message,n.read_at,n.created_at,COALESCE(u.name,'Former user') assigned_by_name,COALESCE(n.ticket_id,t.ticket_id) ticket_id FROM notifications n LEFT JOIN field_tasks t ON t.id=n.task_id LEFT JOIN users u ON u.id=n.assigned_by WHERE n.user_id=? ORDER BY n.id DESC LIMIT 50`).all(req.user.id);
 const unread=db.prepare('SELECT COUNT(*) n FROM notifications WHERE user_id=? AND read_at IS NULL').get(req.user.id).n;
 res.json({items:rows,unread});
});
app.post('/api/notifications/:id/read',auth,(req,res)=>{
 const markRead=req.body?.read!==false;
 const result=db.prepare('UPDATE notifications SET read_at='+ (markRead ? 'CURRENT_TIMESTAMP' : 'NULL') +' WHERE id=? AND user_id=?').run(Number(req.params.id),req.user.id);
 if(!result.changes)return res.status(404).json({error:'Notification not found'});
 res.json({ok:true});
});
app.get('/api/admin/notifications',auth,requireRole('admin'),(req,res)=>{
 const rows=db.prepare(`SELECT n.id,n.user_id,n.entity_type,n.entity_id,n.ticket_id,n.customer_name,n.title,n.message,n.read_at,n.created_at,
 u.name recipient_name,u.email recipient_email,COALESCE(a.name,'—') assigned_by_name
 FROM notifications n LEFT JOIN users u ON u.id=n.user_id LEFT JOIN users a ON a.id=n.assigned_by
 ORDER BY n.id DESC LIMIT 500`).all();
 res.json(rows);
});
app.post('/api/notifications/read-all',auth,(req,res)=>{
 db.prepare('UPDATE notifications SET read_at=CURRENT_TIMESTAMP WHERE user_id=? AND read_at IS NULL').run(req.user.id);
 res.json({ok:true});
});
app.get('/api/auth/users', auth, requireRole('admin'), (req,res) => {
 const rows=db.prepare(`SELECT u.id,u.name,u.email,u.role,u.active,u.is_demo,u.created_at,COALESCE((SELECT s.id FROM staff s WHERE s.user_id=u.id ORDER BY s.id DESC LIMIT 1),(SELECT s.id FROM staff s WHERE lower(trim(COALESCE(s.email,'')))=lower(trim(u.email)) ORDER BY s.id DESC LIMIT 1)) staff_id FROM users u ORDER BY u.id DESC`).all();
 res.json(rows.map(u=>({...u,permissions:Object.fromEntries(permissionModules.map(m=>[m,Object.fromEntries(['view','create','edit','delete'].map(a=>[a,can({user:{...u}},m,a)]))]))})));
});
app.post('/api/auth/users', auth, requireRole('admin'), (req,res) => {
 const {name,email,password,role='staff'} = req.body || {};
 const isDemoRole=role==='demo';
 if (!String(name||'').trim()) return res.status(400).json({error:'Full name is required.'});
 if (!String(email||'').trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email).trim())) return res.status(400).json({error:'Enter a valid email address.'});
 const passwordError=newPasswordError(password);
 if(passwordError) return res.status(400).json({error:passwordError});
 if(!roles[role]&&!isDemoRole) return res.status(400).json({error:'Select a valid account role.'});
 try {
  const created=db.transaction(()=>{
   const normalized=email.trim().toLowerCase();
   const result=db.prepare('INSERT INTO users(name,email,password_hash,role,is_demo) VALUES(?,?,?,?,?)').run(name.trim(),normalized,bcrypt.hashSync(password,12),isDemoRole?'manager':role,isDemoRole?1:0);
   const userId=Number(result.lastInsertRowid);
   let profile=isDemoRole?null:db.prepare("SELECT id FROM staff WHERE user_id IS NULL AND lower(trim(COALESCE(email,'')))=lower(?) ORDER BY CASE WHEN status='Active' THEN 0 ELSE 1 END,id LIMIT 1").get(normalized);
   if(isDemoRole) return {id:userId,staff_id:null};
   if(profile) db.prepare("UPDATE staff SET user_id=?,name=?,email=?,status='Active' WHERE id=?").run(userId,name.trim(),normalized,profile.id);
   else {const r=db.prepare("INSERT INTO staff(name,email,status,user_id) VALUES(?,?,'Active',?)").run(name.trim(),normalized,userId);profile={id:Number(r.lastInsertRowid)};}
   return {id:userId,staff_id:profile.id};
  })();
  audit(req.user,'create','users',created.id);
  res.status(201).json({id:created.id,name,email:email.trim().toLowerCase(),role:isDemoRole?'demo':role,is_demo:isDemoRole,staff_id:created.staff_id});
 } catch(e) {if(/UNIQUE constraint|already exists/i.test(e.message))return res.status(409).json({error:'Email already exists.'});res.status(400).json({error:e.message||'Unable to create user and staff profile.'});}
});
app.put('/api/auth/users/:id', auth, requireRole('admin'), (req,res) => {
 const id=Number(req.params.id),body=req.body||{}, target=db.prepare('SELECT * FROM users WHERE id=?').get(id);
 if(!target)return res.status(404).json({error:'User not found'});
 if(id===req.user.id && body.active===0)return res.status(400).json({error:'You cannot disable your own account'});
 const role=body.role||target.role;if(!roles[role])return res.status(400).json({error:'Invalid role'});if(Number(target.is_demo)===1 && body.role && body.role!=='manager')return res.status(403).json({error:'Demo account role is protected.'});
 const nextActive=body.active===undefined?target.active:(body.active?1:0);
 const syncUser=db.transaction(()=>{
  db.prepare('UPDATE users SET role=?,active=? WHERE id=?').run(role,nextActive,id);
  let profile=db.prepare('SELECT id FROM staff WHERE user_id=?').get(id);
  if(!profile)profile=db.prepare("SELECT id FROM staff WHERE lower(trim(COALESCE(email,'')))=lower(trim(?)) ORDER BY id DESC LIMIT 1").get(target.email);
  if(profile)db.prepare('UPDATE staff SET user_id=?,name=?,email=?,status=? WHERE id=?').run(id,target.name,target.email,nextActive?'Active':'Inactive',profile.id);
  else db.prepare('INSERT INTO staff(name,email,status,user_id) VALUES(?,?,?,?)').run(target.name,target.email,nextActive?'Active':'Inactive',id);
 });
 syncUser();
 if(body.permissions && typeof body.permissions==='object'){
  const tx=db.transaction(()=>{db.prepare('DELETE FROM user_permissions WHERE user_id=?').run(id);const ins=db.prepare('INSERT INTO user_permissions(user_id,module,action,allowed) VALUES(?,?,?,?)');
   for(const module of permissionModules)for(const action of ['view','create','edit','delete'])ins.run(id,module,action,body.permissions?.[module]?.[action]?1:0);
  });tx();
 }
 audit(req.user,'update','users',id);res.json({ok:true});
});
app.get('/api/lead-statuses',auth,(req,res)=>{
 const module=String(req.query.module||'');if(!['leads','solar_leads'].includes(module))return res.status(400).json({error:'Invalid lead module'});
 res.json(db.prepare('SELECT id,module,name,color,sort_order,active FROM lead_statuses WHERE module=? AND active=1 ORDER BY sort_order,id').all(module));
});
app.get('/api/admin/lead-statuses',auth,requireRole('admin'),(req,res)=>res.json(db.prepare('SELECT * FROM lead_statuses ORDER BY module,sort_order,id').all()));
app.post('/api/admin/lead-statuses',auth,requireRole('admin'),(req,res)=>{
 const {module,name,color='#64748b'}=req.body||{};if(!['leads','solar_leads'].includes(module)||!String(name||'').trim())return res.status(400).json({error:'Choose a lead module and provide a status name'});
 try{const max=db.prepare('SELECT COALESCE(MAX(sort_order),0)+1 n FROM lead_statuses WHERE module=?').get(module).n;const r=db.prepare('INSERT INTO lead_statuses(module,name,color,sort_order) VALUES(?,?,?,?)').run(module,String(name).trim(),/^#[0-9a-f]{6}$/i.test(color)?color:'#64748b',max);audit(req.user,'create','lead_statuses',r.lastInsertRowid);res.status(201).json(db.prepare('SELECT * FROM lead_statuses WHERE id=?').get(r.lastInsertRowid));}catch{res.status(409).json({error:'That status already exists for this lead module'});}
});
app.put('/api/admin/lead-statuses/:id',auth,requireRole('admin'),(req,res)=>{
 const id=Number(req.params.id),old=db.prepare('SELECT * FROM lead_statuses WHERE id=?').get(id);if(!old)return res.status(404).json({error:'Status not found'});
 const name=String(req.body.name??old.name).trim(),color=req.body.color??old.color,active=req.body.active===undefined?old.active:(req.body.active?1:0),sort=Number.isFinite(Number(req.body.sort_order))?Number(req.body.sort_order):old.sort_order;
 if(!name)return res.status(400).json({error:'Status name is required'});
 try{const tx=db.transaction(()=>{if(name!==old.name)db.prepare(`UPDATE ${old.module} SET status=? WHERE status=?`).run(name,old.name);db.prepare('UPDATE lead_statuses SET name=?,color=?,active=?,sort_order=? WHERE id=?').run(name,/^#[0-9a-f]{6}$/i.test(color)?color:'#64748b',active,sort,id);});tx();audit(req.user,'update','lead_statuses',id);res.json(db.prepare('SELECT * FROM lead_statuses WHERE id=?').get(id));}catch{res.status(409).json({error:'That status already exists for this lead module'});}
});
app.delete('/api/admin/lead-statuses/:id',auth,requireRole('admin'),(req,res)=>{
 const id=Number(req.params.id),status=db.prepare('SELECT * FROM lead_statuses WHERE id=?').get(id);if(!status)return res.status(404).json({error:'Status not found'});
 const inUse=db.prepare(`SELECT COUNT(*) n FROM ${status.module} WHERE status=?`).get(status.name).n;
 if(inUse)return res.status(409).json({error:`Status is used by ${inUse} lead(s). Deactivate it instead.`});
 db.prepare('DELETE FROM lead_statuses WHERE id=?').run(id);audit(req.user,'delete','lead_statuses',id);res.json({ok:true});
});

// Admin-managed service categories for Sales Leads.
app.get('/api/lead-service-categories',auth,(req,res)=>res.json(db.prepare('SELECT id,name,sort_order,active FROM lead_service_categories WHERE active=1 ORDER BY sort_order,id').all()));
app.get('/api/admin/lead-service-categories',auth,requireRole('admin'),(req,res)=>res.json(db.prepare('SELECT * FROM lead_service_categories ORDER BY sort_order,id').all()));
app.post('/api/admin/lead-service-categories',auth,requireRole('admin'),(req,res)=>{
 const name=String(req.body?.name||'').trim();if(!name)return res.status(400).json({error:'Service category name is required'});
 try{const sort=db.prepare('SELECT COALESCE(MAX(sort_order),0)+1 n FROM lead_service_categories').get().n;const r=db.prepare('INSERT INTO lead_service_categories(name,sort_order) VALUES(?,?)').run(name,sort);audit(req.user,'create','lead_service_categories',r.lastInsertRowid);res.status(201).json(db.prepare('SELECT * FROM lead_service_categories WHERE id=?').get(r.lastInsertRowid));}catch{res.status(409).json({error:'That service category already exists'});}
});
app.put('/api/admin/lead-service-categories/:id',auth,requireRole('admin'),(req,res)=>{
 const id=Number(req.params.id),old=db.prepare('SELECT * FROM lead_service_categories WHERE id=?').get(id);if(!old)return res.status(404).json({error:'Service category not found'});
 const name=String(req.body?.name??old.name).trim(),active=req.body?.active===undefined?old.active:(req.body.active?1:0);if(!name)return res.status(400).json({error:'Service category name is required'});
 try{const tx=db.transaction(()=>{if(name!==old.name){const affected=db.prepare('SELECT id FROM leads WHERE service=?').all(old.name),solarAffected=db.prepare('SELECT id FROM solar_leads WHERE service=?').all(old.name);db.prepare('UPDATE leads SET service=? WHERE service=?').run(name,old.name);db.prepare('UPDATE solar_leads SET service=? WHERE service=?').run(name,old.name);for(const lead of affected)addLeadHistory(lead.id,'updated','Service category renamed',`${old.name} → ${name}`,req.user.id);for(const lead of solarAffected)addSolarLeadHistory(lead.id,'updated','Service category renamed',`${old.name} → ${name}`,req.user.id);}db.prepare('UPDATE lead_service_categories SET name=?,active=? WHERE id=?').run(name,active,id);});tx();audit(req.user,'update','lead_service_categories',id);res.json(db.prepare('SELECT * FROM lead_service_categories WHERE id=?').get(id));}catch{res.status(409).json({error:'That service category already exists'});}
});
app.delete('/api/admin/lead-service-categories/:id',auth,requireRole('admin'),(req,res)=>{
 const id=Number(req.params.id),cat=db.prepare('SELECT * FROM lead_service_categories WHERE id=?').get(id);if(!cat)return res.status(404).json({error:'Service category not found'});
 const used=db.prepare('SELECT COUNT(*) n FROM leads WHERE service=?').get(cat.name).n;
 if(used)db.prepare('UPDATE lead_service_categories SET active=0 WHERE id=?').run(id);
 else db.prepare('DELETE FROM lead_service_categories WHERE id=?').run(id);
 audit(req.user,used?'deactivate':'delete','lead_service_categories',id);res.json({ok:true,deactivated:!!used});
});
function addLeadHistory(leadId,eventType,title,details,userId){db.prepare('INSERT INTO lead_history(lead_id,event_type,title,details,created_by) VALUES(?,?,?,?,?)').run(leadId,eventType,title,details||null,userId||null);}
app.get('/api/leads/:id/history',auth,requirePermission('leads','view'),(req,res)=>{
 const id=Number(req.params.id);if(!db.prepare('SELECT id FROM leads WHERE id=?').get(id))return res.status(404).json({error:'Lead not found'});
 res.json(db.prepare(`SELECT h.id,h.event_type,h.title,h.details,h.created_at,u.name AS updated_by FROM lead_history h LEFT JOIN users u ON u.id=h.created_by WHERE h.lead_id=? ORDER BY h.created_at DESC,h.id DESC`).all(id));
});
app.post('/api/leads/:id/contact',auth,requirePermission('leads','edit'),(req,res)=>{
 const id=Number(req.params.id);if(!db.prepare('SELECT id FROM leads WHERE id=?').get(id))return res.status(404).json({error:'Lead not found'});
 const details=String(req.body?.details||'').trim();if(!details)return res.status(400).json({error:'Contact details are required'});
 const contactDate=req.body?.contact_date||new Date().toISOString().slice(0,10);
 const tx=db.transaction(()=>{db.prepare('UPDATE leads SET last_contact_date=? WHERE id=?').run(contactDate,id);addLeadHistory(id,'contact','Customer contact recorded',details,req.user.id);audit(req.user,'contact','leads',id);});tx();res.json({ok:true,last_contact_date:contactDate});
});


function addSolarLeadHistory(leadId,eventType,title,details,userId){db.prepare('INSERT INTO solar_lead_history(lead_id,event_type,title,details,created_by) VALUES(?,?,?,?,?)').run(leadId,eventType,title,details||null,userId||null);}
app.get('/api/solar_leads/:id/history',auth,requirePermission('solar_leads','view'),(req,res)=>{
 const id=Number(req.params.id);if(!db.prepare('SELECT id FROM solar_leads WHERE id=?').get(id))return res.status(404).json({error:'Solar lead not found'});
 res.json(db.prepare(`SELECT h.id,h.event_type,h.title,h.details,h.created_at,u.name AS updated_by FROM solar_lead_history h LEFT JOIN users u ON u.id=h.created_by WHERE h.lead_id=? ORDER BY h.created_at DESC,h.id DESC`).all(id));
});
app.post('/api/solar_leads/:id/contact',auth,requirePermission('solar_leads','edit'),(req,res)=>{
 const id=Number(req.params.id);if(!db.prepare('SELECT id FROM solar_leads WHERE id=?').get(id))return res.status(404).json({error:'Solar lead not found'});
 const details=String(req.body?.details||'').trim();if(!details)return res.status(400).json({error:'Contact details are required'});
 const contactDate=req.body?.contact_date||new Date().toISOString().slice(0,10);
 const tx=db.transaction(()=>{db.prepare('UPDATE solar_leads SET last_contact_date=? WHERE id=?').run(contactDate,id);addSolarLeadHistory(id,'contact','Customer contact recorded',details,req.user.id);audit(req.user,'contact','solar_leads',id);});tx();res.json({ok:true,last_contact_date:contactDate});
});


function leadPaymentTable(module){return module==='leads'?'leads':'solar_leads';}
app.get('/api/:module/:id/advance-payments',auth,(req,res)=>{
 const module=req.params.module;
 if(!['leads','solar_leads'].includes(module))return res.status(404).json({error:'Not found'});
 if(!can(req,module,'view'))return res.status(403).json({error:'Permission denied'});
 const id=Number(req.params.id),table=leadPaymentTable(module);
 if(!db.prepare(`SELECT id FROM ${table} WHERE id=?`).get(id))return res.status(404).json({error:'Lead not found'});
 res.json(db.prepare(`SELECT p.id,p.amount,p.created_at,u.name AS updated_by FROM lead_advance_payments p LEFT JOIN users u ON u.id=p.created_by WHERE p.module=? AND p.lead_id=? ORDER BY p.id DESC`).all(module,id));
});
app.post('/api/:module/:id/advance-payments',auth,(req,res)=>{
 const module=req.params.module;
 if(!['leads','solar_leads'].includes(module))return res.status(404).json({error:'Not found'});
 if(!can(req,module,'edit'))return res.status(403).json({error:'Permission denied'});
 const id=Number(req.params.id),amount=Number(req.body?.amount),table=leadPaymentTable(module);
 if(!Number.isFinite(amount)||amount<=0)return res.status(400).json({error:'Enter a valid advance payment amount greater than zero'});
 if(!db.prepare(`SELECT id FROM ${table} WHERE id=?`).get(id))return res.status(404).json({error:'Lead not found'});
 const tx=db.transaction(()=>{
  db.prepare('INSERT INTO lead_advance_payments(module,lead_id,amount,created_by) VALUES(?,?,?,?)').run(module,id,amount,req.user.id);
  db.prepare(`UPDATE ${table} SET advance_payment=COALESCE(advance_payment,0)+? WHERE id=?`).run(amount,id);
  const details=`Advance payment received: ${amount.toFixed(2)}`;
  if(module==='leads')addLeadHistory(id,'payment','Advance payment recorded',details,req.user.id);
  else addSolarLeadHistory(id,'payment','Advance payment recorded',details,req.user.id);
  audit(req.user,'advance_payment',module,id);
 });
 tx();
 res.json({ok:true,advance_payment:db.prepare(`SELECT advance_payment FROM ${table} WHERE id=?`).get(id).advance_payment});
});

app.get('/api/dashboard', auth, requirePermission('dashboard','view'), (req,res) => {
  const count = table => db.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n;
  const sum = (table, col, where='') => db.prepare(`SELECT COALESCE(SUM(${col}),0) n FROM ${table} ${where}`).get().n;
  const sales=count('leads'),solar=count('solar_leads');
  const newLeads=db.prepare("SELECT (SELECT COUNT(*) FROM leads WHERE status='New')+(SELECT COUNT(*) FROM solar_leads WHERE status='New') n").get().n;
  const conversions=db.prepare("SELECT (SELECT COUNT(*) FROM leads WHERE status='Won')+(SELECT COUNT(*) FROM solar_leads WHERE status='Won') n").get().n;
  const pendingFollowups=db.prepare("SELECT (SELECT COUNT(*) FROM leads WHERE status NOT IN ('Won','Lost'))+(SELECT COUNT(*) FROM solar_leads WHERE status NOT IN ('Won','Lost')) n").get().n;
  res.json({customers:count('customers'),leads:sales,solarLeads:solar,totalLeads:sales+solar,newLeads,conversions,pendingFollowups,
    salesWon:db.prepare("SELECT COUNT(*) n FROM leads WHERE status='Won'").get().n,solarWon:db.prepare("SELECT COUNT(*) n FROM solar_leads WHERE status='Won'").get().n,
    salesActive:db.prepare("SELECT COUNT(*) n FROM leads WHERE status NOT IN ('Won','Lost')").get().n,solarActive:db.prepare("SELECT COUNT(*) n FROM solar_leads WHERE status NOT IN ('Won','Lost')").get().n,
    openTickets:db.prepare("SELECT COUNT(*) n FROM tickets WHERE status NOT IN ('Closed','Resolved')").get().n,
    projectStatusKpis:{total:count('projects'),planning:db.prepare("SELECT COUNT(*) n FROM projects WHERE LOWER(status)='planning'").get().n,approved:db.prepare("SELECT COUNT(*) n FROM projects WHERE LOWER(status)='approved'").get().n,completed:db.prepare("SELECT COUNT(*) n FROM projects WHERE LOWER(status)='completed'").get().n},
    serviceStatusKpis:{total:count('tickets'),completed:db.prepare("SELECT COUNT(*) n FROM tickets WHERE LOWER(status) IN ('closed','resolved','completed')").get().n,pending:db.prepare("SELECT COUNT(*) n FROM tickets WHERE LOWER(status) NOT IN ('closed','resolved','completed')").get().n},
    shopServiceStatusKpis:{total:count('shop_services'),completed:db.prepare("SELECT COUNT(*) n FROM shop_services WHERE LOWER(status)='completed'").get().n,pending:db.prepare("SELECT COUNT(*) n FROM shop_services WHERE LOWER(status) NOT IN ('completed','cancelled')").get().n},
    lowStock:db.prepare('SELECT COUNT(*) n FROM inventory WHERE quantity<=reorder_level').get().n,
    unpaid:sum('invoices','amount',"WHERE status NOT IN ('Paid','Cancelled')")});
});
// Shop Service Management: item-level operations and append-only audit timeline.
const shopStatuses=['Registered','Inspection','Waiting for Parts','In Progress','Sent to Service Center','Received from Service Center','Ready for Delivery','Completed','Cancelled'];
function serviceAccess(req,id,action='view') {
 if(!can(req,'shop_service',action)) return false;
 if(req.user.role!=='staff') return true;
 const row=db.prepare(`SELECT s.id,s.created_by,s.assigned_staff_id,st.email AS staff_email FROM shop_services s LEFT JOIN staff st ON st.id=s.assigned_staff_id WHERE s.id=?`).get(id);
 return !!row && (row.created_by===req.user.id || (!!row.staff_email && row.staff_email.toLowerCase()===req.user.email.toLowerCase()));
}
function serviceActivity(serviceId,type,title,details,userId) {
 db.prepare('INSERT INTO shop_service_activities(service_id,event_type,title,details,created_by) VALUES(?,?,?,?,?)').run(serviceId,type,title,details||null,userId);
 db.prepare('INSERT INTO shop_service_history(service_id,status,note,changed_by) SELECT id,status,?,? FROM shop_services WHERE id=?').run(`${title}${details?': '+details:''}`,userId,serviceId);
}
app.get('/api/shop-services', auth, requirePermission('shop_service','view'), (req,res) => {
 const type=String(req.query.type||'');
 if(type && !['Shop Service','Send Service'].includes(type))return res.status(400).json({error:'Invalid service type'});
 let sql=`SELECT s.*,st.name AS assigned_staff_name,creator.name AS registered_by_name FROM shop_services s LEFT JOIN staff st ON st.id=s.assigned_staff_id LEFT JOIN users creator ON creator.id=s.created_by`;
 const where=[],args=[];if(type){where.push('s.service_type=?');args.push(type)}
 if(req.user.role==='staff'){where.push('(s.created_by=? OR LOWER(st.email)=LOWER(?))');args.push(req.user.id,req.user.email)}
 if(where.length)sql+=' WHERE '+where.join(' AND ');
 res.json(db.prepare(sql+' ORDER BY s.id DESC').all(...args));
});
app.get('/api/shop-service-summary',auth,requirePermission('shop_service','view'),(req,res)=>{
 const scope=req.user.role==='staff'?` AND (created_by=? OR assigned_staff_id IN (SELECT id FROM staff WHERE LOWER(email)=LOWER(?)))`:'';
 const args=req.user.role==='staff'?[req.user.id,req.user.email]:[];
 const rows=db.prepare(`SELECT status,COUNT(*) count FROM shop_services WHERE 1=1 ${scope} GROUP BY status`).all(...args);
 const totals=db.prepare(`SELECT COUNT(*) total,COALESCE(SUM(estimated_cost),0) estimates,COALESCE(SUM(actual_labor_cost),0) labor FROM shop_services WHERE 1=1 ${scope}`).get(...args);
 res.json({totals,byStatus:rows});
});
app.get('/api/shop-services/staff-options',auth,requireRole('manager'),(req,res)=>res.json(eligibleStaffProfileRows().map(s=>({id:s.id,name:s.name,email:s.email,department:s.department,role_title:s.role_title}))));
app.post('/api/shop-services', auth, requirePermission('shop_service','create'), (req,res) => {
 const b=req.body||{};
 if(!String(b.customer_name||'').trim()||!String(b.item_name||'').trim()||!String(b.complaint||'').trim()||!['Shop Service','Send Service'].includes(b.service_type))return res.status(400).json({error:'Customer name, item name, complaint and service type are required'});
 const status=String(b.status||'Registered').trim();if(!shopStatuses.includes(status))return res.status(400).json({error:'Choose a valid service status'});
 const tx=db.transaction(()=>{
  const r=db.prepare(`INSERT INTO shop_services(customer_name,phone,item_name,item_model,serial_number,complaint,service_type,status,created_by,priority,due_date,warranty_status,diagnosis)
   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(String(b.customer_name).trim(),b.phone||null,String(b.item_name).trim(),b.item_model||null,b.serial_number||null,String(b.complaint).trim(),b.service_type,status,req.user.id,b.priority||'Normal',b.due_date||null,b.warranty_status||null,b.diagnosis||null);
  serviceActivity(r.lastInsertRowid,'registration','Service registered',`Initial status: ${status}`,req.user.id);
  audit(req.user,'create','shop_services',r.lastInsertRowid);return db.prepare('SELECT * FROM shop_services WHERE id=?').get(r.lastInsertRowid);
 });res.status(201).json(tx());
});
app.get('/api/shop-services/:id', auth, requirePermission('shop_service','view'), (req,res) => {
 const id=Number(req.params.id);if(!serviceAccess(req,id,'view'))return res.status(404).json({error:'Service item not found or not assigned to your account'});
 const service=db.prepare('SELECT s.*,st.name AS assigned_staff_name,st.email AS assigned_staff_email,creator.name AS registered_by_name FROM shop_services s LEFT JOIN staff st ON st.id=s.assigned_staff_id LEFT JOIN users creator ON creator.id=s.created_by WHERE s.id=?').get(id);
 if(!service)return res.status(404).json({error:'Service item not found'});
 const history=db.prepare(`SELECT h.*,u.name AS changed_by_name FROM shop_service_history h LEFT JOIN users u ON u.id=h.changed_by WHERE h.service_id=? ORDER BY h.id DESC`).all(id);
 const activities=db.prepare(`SELECT a.*,u.name AS created_by_name FROM shop_service_activities a LEFT JOIN users u ON u.id=a.created_by WHERE a.service_id=? ORDER BY a.id DESC`).all(id);
 const parts=db.prepare(`SELECT p.*,u.name AS added_by_name FROM shop_service_parts p LEFT JOIN users u ON u.id=p.added_by WHERE p.service_id=? ORDER BY p.id DESC`).all(id);
 res.json({service,history,activities,parts});
});
app.put('/api/shop-services/:id', auth, requirePermission('shop_service','edit'), (req,res) => {
 const id=Number(req.params.id),old=db.prepare('SELECT * FROM shop_services WHERE id=?').get(id);if(!old)return res.status(404).json({error:'Service item not found'});
 if(!serviceAccess(req,id,'edit'))return res.status(403).json({error:'This service item is not assigned to your account'});
 const b=req.body||{},allowed=['customer_name','phone','item_name','item_model','serial_number','complaint','service_type','diagnosis','priority','due_date','warranty_status'];
 const fields=allowed.filter(k=>b[k]!==undefined);if(b.service_type!==undefined&&!['Shop Service','Send Service'].includes(b.service_type))return res.status(400).json({error:'Invalid service type'});
 if(!fields.length)return res.status(400).json({error:'No editable details supplied'});
 if((b.customer_name!==undefined&&!String(b.customer_name).trim())||(b.item_name!==undefined&&!String(b.item_name).trim())||(b.complaint!==undefined&&!String(b.complaint).trim()))return res.status(400).json({error:'Customer, item and complaint cannot be empty'});
 const tx=db.transaction(()=>{db.prepare(`UPDATE shop_services SET ${fields.map(k=>k+'=?').join(',')},updated_at=CURRENT_TIMESTAMP WHERE id=?`).run(...fields.map(k=>b[k]),id);serviceActivity(id,'details','Service details updated',fields.join(', '),req.user.id);audit(req.user,'update','shop_services',id);});tx();res.json(db.prepare('SELECT * FROM shop_services WHERE id=?').get(id));
});
app.post('/api/shop-services/:id/status', auth, requirePermission('shop_service','edit'), (req,res) => {
 const id=Number(req.params.id),service=db.prepare('SELECT * FROM shop_services WHERE id=?').get(id),status=String(req.body?.status||'').trim(),note=String(req.body?.note||'').trim();
 if(!service)return res.status(404).json({error:'Service item not found'});if(!serviceAccess(req,id,'edit'))return res.status(403).json({error:'This service item is not assigned to your account'});
 if(!shopStatuses.includes(status))return res.status(400).json({error:'Choose a valid service status'});
 const tx=db.transaction(()=>{db.prepare('UPDATE shop_services SET status=?,updated_at=CURRENT_TIMESTAMP,closed_at=? WHERE id=?').run(status,['Completed','Cancelled'].includes(status)?new Date().toISOString():null,id);serviceActivity(id,'status',`Status changed to ${status}`,note,req.user.id);audit(req.user,'status_update','shop_services',id);});tx();res.json({ok:true});
});
app.put('/api/shop-services/:id/assignment',auth,requireRole('manager'),(req,res)=>{
 const id=Number(req.params.id),service=db.prepare('SELECT id FROM shop_services WHERE id=?').get(id);if(!service)return res.status(404).json({error:'Service item not found'});
 const staffId=req.body?.staff_id?Number(req.body.staff_id):null;if(staffId&&!db.prepare("SELECT id FROM staff WHERE id=? AND status='Active'").get(staffId))return res.status(400).json({error:'Select an active staff member'});
 db.prepare('UPDATE shop_services SET assigned_staff_id=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(staffId,id);const name=staffId?db.prepare('SELECT name FROM staff WHERE id=?').get(staffId).name:'Unassigned';serviceActivity(id,'assignment',`Assigned technician: ${name}`,req.body?.note||'',req.user.id);audit(req.user,'assign','shop_services',id);res.json({ok:true,assigned_staff_id:staffId});
});
app.post('/api/shop-services/:id/activity',auth,requirePermission('shop_service','edit'),(req,res)=>{
 const id=Number(req.params.id),service=db.prepare('SELECT id FROM shop_services WHERE id=?').get(id),title=String(req.body?.title||'').trim(),details=String(req.body?.details||'').trim();if(!service)return res.status(404).json({error:'Service item not found'});if(!serviceAccess(req,id,'edit'))return res.status(403).json({error:'This service item is not assigned to your account'});if(!title)return res.status(400).json({error:'Activity title is required'});
 serviceActivity(id,'activity',title,details,req.user.id);audit(req.user,'activity','shop_services',id);res.status(201).json({ok:true});
});
app.put('/api/shop-services/:id/operations',auth,requirePermission('shop_service','edit'),(req,res)=>{
 const id=Number(req.params.id),service=db.prepare('SELECT * FROM shop_services WHERE id=?').get(id);if(!service)return res.status(404).json({error:'Service item not found'});if(!serviceAccess(req,id,'edit'))return res.status(403).json({error:'This service item is not assigned to your account'});
 const b=req.body||{},allowed=['service_center_name','service_center_reference','dispatch_date','return_date','dispatch_notes','estimated_cost','actual_labor_cost'];const fields=allowed.filter(k=>b[k]!==undefined);if(!fields.length)return res.status(400).json({error:'No operational details supplied'});
 for(const k of ['estimated_cost','actual_labor_cost'])if(b[k]!==undefined&&(!Number.isFinite(Number(b[k]))||Number(b[k])<0))return res.status(400).json({error:'Costs must be valid non-negative amounts'});
 const tx=db.transaction(()=>{db.prepare(`UPDATE shop_services SET ${fields.map(k=>k+'=?').join(',')},updated_at=CURRENT_TIMESTAMP WHERE id=?`).run(...fields.map(k=>b[k]),id);serviceActivity(id,'operations','Service operations updated',fields.map(k=>`${k}: ${b[k]}`).join(' · '),req.user.id);audit(req.user,'operations_update','shop_services',id);});tx();res.json({ok:true});
});
app.post('/api/shop-services/:id/parts',auth,requirePermission('shop_service','edit'),(req,res)=>{
 const id=Number(req.params.id),service=db.prepare('SELECT id FROM shop_services WHERE id=?').get(id),b=req.body||{};if(!service)return res.status(404).json({error:'Service item not found'});if(!serviceAccess(req,id,'edit'))return res.status(403).json({error:'This service item is not assigned to your account'});
 const name=String(b.part_name||'').trim(),qty=Number(b.quantity||1),cost=Number(b.unit_cost||0);if(!name||!Number.isFinite(qty)||qty<=0||!Number.isFinite(cost)||cost<0)return res.status(400).json({error:'Enter a part name, positive quantity and valid unit cost'});
 const tx=db.transaction(()=>{const r=db.prepare('INSERT INTO shop_service_parts(service_id,part_name,quantity,unit_cost,supplier,note,added_by) VALUES(?,?,?,?,?,?,?)').run(id,name,qty,cost,b.supplier||null,b.note||null,req.user.id);serviceActivity(id,'part',`Part added: ${name}`,`Qty ${qty} · Unit cost ${cost}`,req.user.id);audit(req.user,'add_part','shop_services',id);return r.lastInsertRowid;});res.status(201).json({id:tx()});
});
app.delete('/api/shop-services/:id/parts/:partId',auth,requireRole('manager'),(req,res)=>{const id=Number(req.params.id),partId=Number(req.params.partId),part=db.prepare('SELECT * FROM shop_service_parts WHERE id=? AND service_id=?').get(partId,id);if(!part)return res.status(404).json({error:'Part record not found'});const tx=db.transaction(()=>{db.prepare('DELETE FROM shop_service_parts WHERE id=?').run(partId);serviceActivity(id,'part_removed',`Part removed: ${part.part_name}`,'Manager removed the part record',req.user.id);audit(req.user,'remove_part','shop_services',id)});tx();res.json({ok:true});});
app.post('/api/shop-services/:id/delivery',auth,requireRole('manager'),(req,res)=>{const id=Number(req.params.id),service=db.prepare('SELECT * FROM shop_services WHERE id=?').get(id);if(!service)return res.status(404).json({error:'Service item not found'});const deliveredTo=String(req.body?.delivered_to||'').trim();if(!deliveredTo)return res.status(400).json({error:'Customer/receiver name is required'});const deliveredAt=req.body?.delivered_at||new Date().toISOString();const tx=db.transaction(()=>{db.prepare("UPDATE shop_services SET delivered_at=?,delivered_to=?,delivery_note=?,status='Completed',closed_at=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(deliveredAt,deliveredTo,req.body?.delivery_note||null,deliveredAt,id);serviceActivity(id,'delivery',`Delivered to ${deliveredTo}`,req.body?.delivery_note||'Customer delivery confirmed',req.user.id);audit(req.user,'delivery','shop_services',id)});tx();res.json({ok:true});});
app.get('/api/shop-service-reports',auth,requireRole('manager'),(req,res)=>{
 const byType=db.prepare('SELECT service_type,COUNT(*) count FROM shop_services GROUP BY service_type').all();
 const byStatus=db.prepare('SELECT status,COUNT(*) count FROM shop_services GROUP BY status').all();
 const byStaff=db.prepare(`SELECT st.name,COUNT(s.id) count,SUM(CASE WHEN s.status NOT IN ('Completed','Cancelled') THEN 1 ELSE 0 END) pending FROM shop_services s LEFT JOIN staff st ON st.id=s.assigned_staff_id GROUP BY s.assigned_staff_id ORDER BY count DESC`).all();
 const overdue=db.prepare("SELECT COUNT(*) count FROM shop_services WHERE due_date IS NOT NULL AND due_date<date('now') AND status NOT IN ('Completed','Cancelled')").get().count;
 const financial=db.prepare('SELECT COALESCE(SUM(estimated_cost),0) estimated,COALESCE(SUM(actual_labor_cost),0) labor FROM shop_services').get();financial.parts=db.prepare('SELECT COALESCE(SUM(quantity*unit_cost),0) total FROM shop_service_parts').get().total;financial.actual_total=financial.labor+financial.parts;res.json({byType,byStatus,byStaff,overdue,financial});
});
// Direct service-ticket staff assignment, with per-user in-app notifications.
app.get('/api/tickets/:id/assignments', auth, requirePermission('tickets','view'), (req,res) => {
 const ticketId=Number(req.params.id);
 if(!db.prepare('SELECT id FROM tickets WHERE id=?').get(ticketId))return res.status(404).json({error:'Service ticket not found'});
 const rows=db.prepare(`SELECT s.id,s.name,s.email,s.department,s.role_title,a.assigned_at FROM ticket_assignments a JOIN staff s ON s.id=a.staff_id WHERE a.ticket_id=? AND a.active=1 ORDER BY s.name`).all(ticketId);
 res.json(rows);
});
app.put('/api/tickets/:id/assignments', auth, requireRole('manager'), requirePermission('tickets','edit'), (req,res) => {
 const ticketId=Number(req.params.id), ids=[...new Set((Array.isArray(req.body?.staff_ids)?req.body.staff_ids:[]).map(Number).filter(n=>Number.isInteger(n)&&n>0))];
 const ticket=db.prepare('SELECT * FROM tickets WHERE id=?').get(ticketId);
 if(!ticket)return res.status(404).json({error:'Service ticket not found'});
 const staffRows=ids.length?db.prepare(`SELECT * FROM staff WHERE id IN (${ids.map(()=>'?').join(',')}) AND status='Active'`).all(...ids).filter(x=>eligibleStaffProfileIds([x.id]).includes(x.id)):[];
 if(staffRows.length!==ids.length)return res.status(400).json({error:'One or more selected staff members are unavailable or inactive'});
 const current=db.prepare('SELECT staff_id FROM ticket_assignments WHERE ticket_id=? AND active=1').all(ticketId).map(x=>x.staff_id);
 const newlyAssigned=ids.filter(id=>!current.includes(id));
 const tx=db.transaction(()=>{
  db.prepare('UPDATE ticket_assignments SET active=0 WHERE ticket_id=?').run(ticketId);
  const add=db.prepare('INSERT INTO ticket_assignments(ticket_id,staff_id,active) VALUES(?,?,1) ON CONFLICT(ticket_id,staff_id) DO UPDATE SET active=1,assigned_at=CURRENT_TIMESTAMP');
  ids.forEach(id=>add.run(ticketId,id));
  db.prepare('UPDATE tickets SET assigned_to=? WHERE id=?').run(staffRows.map(x=>x.name).join(', '),ticketId);
  for(const staff of staffRows){
   if(!newlyAssigned.includes(staff.id))continue;
   const account=resolveStaffUser(staff.id);
   if(account)db.prepare('INSERT INTO notifications(user_id,ticket_id,title,message,customer_name,assigned_by) VALUES(?,?,?,?,?,?)')
    .run(account.id,ticketId,'New service ticket assigned',`Service ticket #${ticketId} · ${ticket.customer_name} · ${ticket.issue}`,ticket.customer_name,req.user.id);
  }
  audit(req.user,'assign_staff','tickets',ticketId);
 });
 tx();
 res.json(db.prepare(`SELECT s.id,s.name,s.email,s.department,s.role_title,a.assigned_at FROM ticket_assignments a JOIN staff s ON s.id=a.staff_id WHERE a.ticket_id=? AND a.active=1 ORDER BY s.name`).all(ticketId));
});


app.get('/api/documentation',auth,requirePermission('solar_leads','view'),(req,res)=>{
 const rows=db.prepare(`SELECT d.id AS documentation_id,d.created_at AS transferred_at,l.*,
 (SELECT COUNT(*) FROM solar_documentation_stages s WHERE s.documentation_id=d.id AND s.status='Completed') AS completed_stages,
 (SELECT COUNT(*) FROM solar_documentation_stages s WHERE s.documentation_id=d.id) AS total_stages
 FROM solar_documentation d JOIN solar_leads l ON l.id=d.solar_lead_id WHERE d.returned_at IS NULL ORDER BY d.id DESC`).all();
 res.json(rows);
});
app.get('/api/documentation/:id',auth,requirePermission('solar_leads','view'),(req,res)=>{
 const id=Number(req.params.id);
 const record=db.prepare(`SELECT d.id AS documentation_id,d.created_at AS transferred_at,l.* FROM solar_documentation d JOIN solar_leads l ON l.id=d.solar_lead_id WHERE d.id=? AND d.returned_at IS NULL`).get(id);
 if(!record)return res.status(404).json({error:'Documentation record not found'});
 const stages=db.prepare(`SELECT s.*,u.name AS updated_by FROM solar_documentation_stages s LEFT JOIN users u ON u.id=s.updated_by WHERE s.documentation_id=? ORDER BY s.id`).all(id);
 const history=db.prepare(`SELECT h.*,u.name AS updated_by FROM solar_documentation_history h LEFT JOIN users u ON u.id=h.changed_by WHERE h.documentation_id=? ORDER BY h.id DESC`).all(id);
 const paymentHistory=db.prepare(`SELECT h.*,u.name AS updated_by FROM solar_documentation_payment_history h LEFT JOIN users u ON u.id=h.changed_by WHERE h.documentation_id=? ORDER BY h.id DESC`).all(id);
 const loanReceived=Number(record.loan_payment_1||0)+Number(record.loan_payment_2||0);
 const balanceAmount=Number(record.value||0)-Number(record.advance_payment||0)-(record.payment_type==='Loan'?loanReceived:0);
 res.json({record,stages,history,paymentHistory,calculations:{estimateAmount:Number(record.value||0),advanceAmount:Number(record.advance_payment||0),loanAmount:record.payment_type==='Loan'?Number(record.loan_amount||0):0,loanReceived,balanceAmount}});
});

app.put('/api/documentation/:id/payments',auth,requirePermission('solar_leads','edit'),(req,res)=>{
 const docId=Number(req.params.id),body=req.body||{};
 const doc=db.prepare('SELECT d.id,d.solar_lead_id,l.* FROM solar_documentation d JOIN solar_leads l ON l.id=d.solar_lead_id WHERE d.id=?').get(docId);
 if(!doc)return res.status(404).json({error:'Documentation record not found'});
 const fields=[['loan_payment_1','1st Loan Payment'],['loan_payment_2','2nd Loan Payment']];
 for(const [field] of fields)if(body[field]!==undefined&&(!Number.isFinite(Number(body[field]))||Number(body[field])<0))return res.status(400).json({error:'Installment amounts must be zero or greater'});
 const tx=db.transaction(()=>{
  for(const [field,label] of fields){
   if(body[field]===undefined)continue;
   const oldAmount=Number(doc[field]||0),newAmount=Number(body[field]);
   if(oldAmount===newAmount)continue;
   db.prepare(`UPDATE solar_leads SET ${field}=? WHERE id=?`).run(newAmount,doc.solar_lead_id);
   db.prepare('INSERT INTO solar_documentation_payment_history(documentation_id,payment_field,old_amount,new_amount,changed_by) VALUES(?,?,?,?,?)').run(docId,label,oldAmount,newAmount,req.user.id);
   db.prepare('INSERT INTO solar_documentation_history(documentation_id,stage_name,old_status,new_status,amount,changed_by) VALUES(?,?,?,?,?,?)').run(docId,label,'Updated', 'Updated',newAmount,req.user.id);
  }
  syncSolarLeadBalance(doc.solar_lead_id);
  audit(req.user,'update_documentation_payments','solar_documentation',docId);
 });
 tx();
 const updated=db.prepare('SELECT loan_payment_1,loan_payment_2 FROM solar_leads WHERE id=?').get(doc.solar_lead_id);
 const totalLoanReceived=Number(updated.loan_payment_1||0)+Number(updated.loan_payment_2||0);
 const balanceAmount=syncSolarLeadBalance(doc.solar_lead_id);
 res.json({ok:true,...updated,total_loan_received:totalLoanReceived,balance_amount:balanceAmount});
});


app.post('/api/documentation/:id/return-to-solar-leads',auth,requirePermission('solar_leads','edit'),(req,res)=>{
 const docId=Number(req.params.id),status=String(req.body?.status||'').trim();
 const allowed=db.prepare("SELECT name FROM lead_statuses WHERE module='solar_leads' AND active=1 AND name<>'Won' ORDER BY sort_order,name").all().map(x=>x.name);
 if(!allowed.includes(status))return res.status(400).json({error:'Choose a valid active Solar Lead status other than Won'});
 const doc=db.prepare('SELECT d.id,d.solar_lead_id,d.returned_at,l.status FROM solar_documentation d JOIN solar_leads l ON l.id=d.solar_lead_id WHERE d.id=?').get(docId);
 if(!doc||doc.returned_at)return res.status(404).json({error:'Active documentation record not found'});
 const tx=db.transaction(()=>{
  db.prepare('UPDATE solar_leads SET status=?,documentation_transferred=0 WHERE id=?').run(status,doc.solar_lead_id);
  db.prepare('UPDATE solar_documentation SET returned_at=CURRENT_TIMESTAMP WHERE id=?').run(docId);
  db.prepare("INSERT INTO solar_documentation_history(documentation_id,stage_name,old_status,new_status,amount,changed_by) VALUES(?,?,?,?,?,?)").run(docId,'Moved Back to Solar Leads',doc.status,status,null,req.user.id);
  addSolarLeadHistory(doc.solar_lead_id,'returned_from_documentation','Returned to Solar Leads',`Moved back from Documentation. Status: ${doc.status} → ${status}`,req.user.id);
  audit(req.user,'return_to_solar_leads','solar_documentation',docId);
 });
 tx();
 res.json({ok:true,solar_lead_id:doc.solar_lead_id,status});
});

app.put('/api/documentation/:id/stages/:stageId',auth,requirePermission('solar_leads','edit'),(req,res)=>{
 const docId=Number(req.params.id),stageId=Number(req.params.stageId),status=String(req.body?.status||''),amount=req.body?.amount===undefined?null:Number(req.body.amount);
 if(!['Pending','In Progress','Completed'].includes(status))return res.status(400).json({error:'Invalid workflow status'});
 const stage=db.prepare('SELECT * FROM solar_documentation_stages WHERE id=? AND documentation_id=?').get(stageId,docId);
 if(!stage)return res.status(404).json({error:'Workflow stage not found'});
 if(stage.stage_name==='Loan – Amount' && req.body?.amount!==undefined && (!Number.isFinite(amount)||amount<0))return res.status(400).json({error:'Enter a valid loan amount'});
 const tx=db.transaction(()=>{
  db.prepare('UPDATE solar_documentation_stages SET status=?,amount=COALESCE(?,amount),updated_by=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(status,amount,req.user.id,stageId);
  if(stage.stage_name==='Loan – Amount' && req.body?.amount!==undefined){
   const leadId=db.prepare('SELECT solar_lead_id FROM solar_documentation WHERE id=?').get(docId).solar_lead_id;
   db.prepare('UPDATE solar_leads SET loan_amount=? WHERE id=?').run(amount,leadId);
   syncSolarLeadBalance(leadId);
  }
  db.prepare('INSERT INTO solar_documentation_history(documentation_id,stage_name,old_status,new_status,amount,changed_by) VALUES(?,?,?,?,?,?)').run(docId,stage.stage_name,stage.status,status,req.body?.amount===undefined?stage.amount:amount,req.user.id);
  audit(req.user,'update_documentation_stage','solar_documentation',docId);
 });
 tx();
 res.json(db.prepare('SELECT * FROM solar_documentation_stages WHERE id=?').get(stageId));
});

app.get('/api/:module', auth, (req,res,next) => {if(!modules[req.params.module])return next();return requirePermission(req.params.module,'view')(req,res,next)}, (req,res) => {
  const m=modules[req.params.module]; if(!m) return res.status(404).json({error:'Unknown module'});
  const q=String(req.query.q||'').trim();
  const extraWhere=req.params.module==='solar_leads'?' AND COALESCE(documentation_transferred,0)=0':'';
  const rows=q ? db.prepare(`SELECT * FROM ${m.table} WHERE (${m.fields.map(f=>`CAST(${f} AS TEXT) LIKE ?`).join(' OR ')})${extraWhere} ORDER BY id DESC LIMIT 500`)
    .all(...m.fields.map(()=>`%${q}%`)) : db.prepare(`SELECT * FROM ${m.table} WHERE 1=1${extraWhere} ORDER BY id DESC LIMIT 500`).all();
  if(req.params.module==='staff'){const eligible=new Set(eligibleStaffProfileRows().map(x=>x.id));for(let i=rows.length-1;i>=0;i--)if(!eligible.has(rows[i].id))rows.splice(i,1); }
  if (['leads','solar_leads'].includes(req.params.module)) {
    rows.forEach(lead=>{
      lead.entered_by_name=db.prepare('SELECT name FROM users WHERE id=?').get(lead.entered_by_user_id)?.name||'—';
      const ben=db.prepare(`SELECT u.id,u.name FROM lead_beneficiaries b JOIN users u ON u.id=b.staff_user_id WHERE b.lead_type=? AND b.lead_id=? ORDER BY u.name`).all(req.params.module,lead.id);
      lead.beneficiary_user_ids=ben.map(x=>x.id);
      lead.lead_generated_by_names=ben.map(x=>x.name).join(', ')||(db.prepare('SELECT office_no_incentive FROM lead_beneficiaries WHERE lead_type=? AND lead_id=?').get(req.params.module,lead.id)?.office_no_incentive?'Office Lead – No Staff Incentive':'—');
    });
  }
  if (req.params.module === 'tickets') {
    const assignmentSql = `SELECT a.ticket_id,
      GROUP_CONCAT(s.name, ', ') AS names
      FROM ticket_assignments AS a
      INNER JOIN staff AS s ON s.id = a.staff_id
      WHERE a.active = 1
      GROUP BY a.ticket_id`;
    const assigned = db.prepare(assignmentSql).all();
    const byId = new Map(assigned.map(item => [item.ticket_id, item.names]));
    rows.forEach(ticket => {
      ticket.assigned_staff = byId.get(ticket.id) || '';
    });
  }
  res.json(rows);
});
app.post('/api/:module', auth, (req,res,next) => {if(!modules[req.params.module])return next();return requirePermission(req.params.module,'create')(req,res,next)}, (req,res) => {
  const m=modules[req.params.module]; if(!m) return res.status(404).json({error:'Unknown module'});
  const body=req.body||{};

  for (const key of ['latitude','longitude','gps_accuracy']) {
    if (body[key] !== undefined && body[key] !== null && body[key] !== '') {
      const n=Number(body[key]);
      if (!Number.isFinite(n) || (key==='latitude' && (n < -90 || n > 90)) || (key==='longitude' && (n < -180 || n > 180)) || (key==='gps_accuracy' && n < 0)) return res.status(400).json({error:`Invalid ${key}`});
      body[key]=n;
    }
  }
  if(['leads','solar_leads'].includes(req.params.module)&&body.status!==undefined&&!db.prepare('SELECT 1 FROM lead_statuses WHERE module=? AND name=? AND active=1').get(req.params.module,body.status))return res.status(400).json({error:'Select an active lead status'});
  if(req.params.module==='leads'&&body.service&&!db.prepare('SELECT 1 FROM lead_service_categories WHERE name=? AND active=1').get(body.service))return res.status(400).json({error:'Select an active service category'});
if(req.params.module==='solar_leads'){
   if(body.service && body.service!=='On-Grid Solar')return res.status(400).json({error:'Solar Leads service category must be On-Grid Solar'});
   if(body.payment_type && !['Loan','Direct Payment'].includes(body.payment_type))return res.status(400).json({error:'Select Loan or Direct Payment'});
   if(body.payment_type==='Loan' && (!(Number(body.loan_amount)>0) || !Number.isFinite(Number(body.loan_amount))))return res.status(400).json({error:'Enter a valid Loan Amount'});
   if(body.payment_type==='Direct Payment')body.loan_amount=null;
  }

  if(m.required.some(f=>body[f]===undefined || String(body[f]).trim()==='')) return res.status(400).json({error:`Required: ${m.required.join(', ')}`});
  const fields=m.fields.filter(f=>body[f]!==undefined);
  const vals=fields.map(f=>body[f]);
  const result=db.prepare(`INSERT INTO ${m.table} (${fields.join(',')}) VALUES (${fields.map(()=>'?').join(',')})`).run(...vals);
  if(['leads','solar_leads'].includes(req.params.module)){
   const ids=Array.isArray(body.beneficiary_user_ids)?body.beneficiary_user_ids:[];
   db.prepare(`UPDATE ${m.table} SET entered_by_user_id=?,lead_generated_by=? WHERE id=?`).run(req.user.id,ids.length?Number(ids[0]):null,result.lastInsertRowid);
   setLeadBeneficiaries(req.params.module,result.lastInsertRowid,ids,req.user,'Beneficiaries selected when lead was created');
   syncIncentive(req.params.module,result.lastInsertRowid,req.user);
  }

  audit(req.user,'create',req.params.module,result.lastInsertRowid);
  if(req.params.module==='solar_leads'){syncSolarLeadBalance(result.lastInsertRowid);addSolarLeadHistory(result.lastInsertRowid,'created','Solar lead created',`Created: ${body.customer_name||''}${Array.isArray(body.beneficiary_user_ids)&&body.beneficiary_user_ids.length?' · Lead Generated By: '+body.beneficiary_user_ids.join(', '):' · Office Lead / No Incentive'}${body.service?' · Service: '+body.service:''}${body.status?' · Status: '+body.status:''}${body.next_follow_up?' · Next follow-up: '+body.next_follow_up:''}${body.payment_type?' · Payment: '+body.payment_type:''}${body.payment_type==='Loan'?' · Loan amount: '+body.loan_amount:''}${body.notes?' · Notes: '+body.notes:''}`,req.user.id);}
  if(req.params.module==='leads')addLeadHistory(result.lastInsertRowid,'created','Lead created',`Created: ${body.customer_name||''}${Array.isArray(body.beneficiary_user_ids)&&body.beneficiary_user_ids.length?' · Lead Generated By: '+body.beneficiary_user_ids.join(', '):' · Office Lead / No Incentive'}${body.service?' · Service: '+body.service:''}${body.status?' · Status: '+body.status:''}${body.next_follow_up?' · Next follow-up: '+body.next_follow_up:''}${body.notes?' · Notes: '+body.notes:''}`,req.user.id);

  res.status(201).json(db.prepare(`SELECT * FROM ${m.table} WHERE id=?`).get(result.lastInsertRowid));
});
app.put('/api/:module/:id', auth, (req,res,next) => {if(!modules[req.params.module])return next();return requirePermission(req.params.module,'edit')(req,res,next)}, (req,res) => {
  const m=modules[req.params.module]; if(!m) return res.status(404).json({error:'Unknown module'});
  const id=Number(req.params.id), body=req.body||{};

  for (const key of ['latitude','longitude','gps_accuracy']) {
    if (body[key] !== undefined && body[key] !== null && body[key] !== '') {
      const n=Number(body[key]);
      if (!Number.isFinite(n) || (key==='latitude' && (n < -90 || n > 90)) || (key==='longitude' && (n < -180 || n > 180)) || (key==='gps_accuracy' && n < 0)) return res.status(400).json({error:`Invalid ${key}`});
      body[key]=n;
    }
  }
  const previous=['leads','solar_leads'].includes(req.params.module)?db.prepare(`SELECT * FROM ${m.table} WHERE id=?`).get(id):null;
  const fields=m.fields.filter(f=>body[f]!==undefined);
  if(['leads','solar_leads'].includes(req.params.module)&&body.status!==undefined&&!db.prepare('SELECT 1 FROM lead_statuses WHERE module=? AND name=? AND active=1').get(req.params.module,body.status))return res.status(400).json({error:'Select an active lead status'});
  if(req.params.module==='leads'&&body.service&&!db.prepare('SELECT 1 FROM lead_service_categories WHERE name=? AND active=1').get(body.service))return res.status(400).json({error:'Select an active service category'});
if(req.params.module==='solar_leads'){
   if(body.service && body.service!=='On-Grid Solar')return res.status(400).json({error:'Solar Leads service category must be On-Grid Solar'});
   if(body.payment_type && !['Loan','Direct Payment'].includes(body.payment_type))return res.status(400).json({error:'Select Loan or Direct Payment'});
   if(body.payment_type==='Loan' && (!(Number(body.loan_amount)>0) || !Number.isFinite(Number(body.loan_amount))))return res.status(400).json({error:'Enter a valid Loan Amount'});
   if(body.payment_type==='Direct Payment')body.loan_amount=null;
  }

  if(!fields.length && !(['leads','solar_leads'].includes(req.params.module)&&Array.isArray(body.beneficiary_user_ids))) return res.status(400).json({error:'No fields to update'});
  if(m.required.some(f=>body[f]!==undefined && String(body[f]).trim()==='')) return res.status(400).json({error:`Required: ${m.required.join(', ')}`});
  if(fields.length)db.prepare(`UPDATE ${m.table} SET ${fields.map(f=>`${f}=?`).join(',')} WHERE id=?`).run(...fields.map(f=>body[f]),id);
  if(req.params.module==='staff' && body.status!==undefined){
   const staffRow=db.prepare('SELECT email,status FROM staff WHERE id=?').get(id);
   if(staffRow?.email) db.prepare('UPDATE users SET active=? WHERE lower(email)=lower(?)').run(staffRow.status==='Active'?1:0,staffRow.email.trim());
  }
  const row=db.prepare(`SELECT * FROM ${m.table} WHERE id=?`).get(id);
  if(!row) return res.status(404).json({error:'Record not found'});
  if(['leads','solar_leads'].includes(req.params.module)&&Array.isArray(body.beneficiary_user_ids)){
   try{
    setLeadBeneficiaries(req.params.module,id,body.beneficiary_user_ids,req.user,'Lead beneficiary selection edited');
    db.prepare(`UPDATE ${m.table} SET lead_generated_by=? WHERE id=?`).run(body.beneficiary_user_ids.length?Number(body.beneficiary_user_ids[0]):null,id);
    syncIncentive(req.params.module,id,req.user);
    const names=db.prepare(`SELECT GROUP_CONCAT(u.name, ', ') names FROM lead_beneficiaries b JOIN users u ON u.id=b.staff_user_id WHERE b.lead_type=? AND b.lead_id=?`).get(req.params.module,id)?.names||'Office Lead – No Staff Incentive';
    const historyDetails=`Lead Generated By updated to: ${names}`;
    if(req.params.module==='leads')addLeadHistory(id,'beneficiary', 'Lead beneficiary updated',historyDetails,req.user.id);
    else addSolarLeadHistory(id,'beneficiary','Lead beneficiary updated',historyDetails,req.user.id);
   }catch(e){return res.status(409).json({error:e.message})}
  }
  if(req.params.module==='solar_leads')syncSolarLeadBalance(id);
  audit(req.user,'update',req.params.module,id);
  if(['leads','solar_leads'].includes(req.params.module)&&previous){
   const changes=fields.filter(f=>String(previous[f]??'')!==String(row[f]??''));
   if(changes.length){
    const statusChanged=changes.includes('status'),followChanged=changes.includes('next_follow_up');
    const title=statusChanged?'Lead status changed':followChanged?'Follow-up updated':'Lead details updated';
    const details=changes.map(f=>`${f.replaceAll('_',' ')}: ${previous[f]??'—'} → ${row[f]??'—'}`).join(' · ');
    const eventType=statusChanged?'status':followChanged?'follow_up':'updated';
    if(req.params.module==='leads')addLeadHistory(id,eventType,title,details,req.user.id);
    else addSolarLeadHistory(id,eventType,title,details,req.user.id);
   }
  }
  if(req.params.module==='solar_leads' && row.status==='Won'){
   const doc=ensureSolarDocumentation(id,req.user.id);
   if(doc){addSolarLeadHistory(id,'documentation','Transferred to Documentation','Solar lead automatically transferred after status changed to Won',req.user.id);audit(req.user,'transfer_to_documentation','solar_documentation',doc.id);}
  }
  res.json(row);
});
// Staff can only be permanently deleted when no business, assignment, incentive or audit records reference the profile/login.
function staffDeleteBlockers(staffId,userId){
 const blockers=[];
 const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(x=>x.name);
 for(const table of tables){
  if(['staff','users','user_permissions','notifications','password_reset_codes'].includes(table))continue;
  const fks=db.prepare(`PRAGMA foreign_key_list("${table.replace(/"/g,'""')}")`).all();
  for(const fk of fks){
   if(fk.table==='staff'){
    const n=db.prepare(`SELECT COUNT(*) n FROM "${table.replace(/"/g,'""')}" WHERE "${fk.from.replace(/"/g,'""')}"=?`).get(staffId)?.n||0;
    if(n)blockers.push({table,field:fk.from,count:n});
   } else if(userId && fk.table==='users'){
    const n=db.prepare(`SELECT COUNT(*) n FROM "${table.replace(/"/g,'""')}" WHERE "${fk.from.replace(/"/g,'""')}"=?`).get(userId)?.n||0;
    if(n)blockers.push({table,field:fk.from,count:n});
   }
  }
 }
 return blockers;
}
app.delete('/api/:module/:id', auth, (req,res,next) => {if(!modules[req.params.module])return next();return requirePermission(req.params.module,'delete')(req,res,next)}, (req,res) => {
  const m=modules[req.params.module]; if(!m) return res.status(404).json({error:'Unknown module'});
  const id=Number(req.params.id);
  if(req.params.module==='staff'){
   const staff=db.prepare('SELECT id,name,email,user_id FROM staff WHERE id=?').get(id);
   if(!staff)return res.status(404).json({error:'Staff record not found'});
   const linkedUser=staff.user_id?db.prepare('SELECT id,role FROM users WHERE id=?').get(staff.user_id):(staff.email?db.prepare('SELECT id,role FROM users WHERE lower(trim(email))=lower(trim(?))').get(staff.email):null);
   if(linkedUser && (Number(linkedUser.id)===SYSTEM_ADMIN_USER_ID || Number(linkedUser.id)===OWNER_USER_ID || linkedUser.role==='admin'))return res.status(403).json({error:'Admin and System Admin accounts are protected from staff deletion. Manage account access in User Management.'});
   const blockers=staffDeleteBlockers(staff.id,linkedUser?.id||null);
   if(blockers.length){
    const summary=blockers.slice(0,8).map(x=>`${x.table}.${x.field}: ${x.count}`).join(', ');
    return res.status(409).json({error:'This staff member cannot be deleted because linked records or transaction history exist.',blockers,summary});
   }
   try{
    const tx=db.transaction(()=>{
     if(linkedUser){db.prepare('DELETE FROM user_permissions WHERE user_id=?').run(linkedUser.id);db.prepare('DELETE FROM notifications WHERE user_id=?').run(linkedUser.id);db.prepare('DELETE FROM password_reset_codes WHERE user_id=?').run(linkedUser.id);db.prepare('DELETE FROM users WHERE id=?').run(linkedUser.id);}
     db.prepare('DELETE FROM staff WHERE id=?').run(id);
    });
    tx();
    audit(req.user,'delete','staff',id);
    return res.json({ok:true,deleted:true,message:'Staff profile and unused linked login account deleted.'});
   }catch(e){return res.status(409).json({error:'Staff member could not be deleted because a linked record or database constraint exists.',detail:e.message});}
  }
  const result=db.prepare(`DELETE FROM ${m.table} WHERE id=?`).run(id);
  if(!result.changes) return res.status(404).json({error:'Record not found'});
  audit(req.user,'delete',req.params.module,id); res.json({ok:true});
});

// Solar lead work assignment APIs
app.get('/api/solar-leads/:id/work-customer', auth, requirePermission('solar_leads','view'), (req,res)=>{
 const lead=db.prepare('SELECT id,customer_name,phone,email,location,latitude,longitude,gps_accuracy,gps_captured_at FROM solar_leads WHERE id=?').get(Number(req.params.id));
 if(!lead)return res.status(404).json({error:'Solar lead not found'});
 res.json(lead);
});
app.post('/api/solar-leads/:id/work-tasks', auth, requireRole('manager'), requirePermission('field_tasks','create'), (req,res)=>{
 const leadId=Number(req.params.id), body=req.body||{}, title=String(body.title||'').trim();
 const ids=Array.isArray(body.staff_ids)?[...new Set(body.staff_ids.map(Number).filter(Number.isInteger))]:[];
 const lead=db.prepare('SELECT id,customer_name FROM solar_leads WHERE id=?').get(leadId);
 if(!lead)return res.status(404).json({error:'Solar lead not found'});
 if(!title||!ids.length)return res.status(400).json({error:'Task title and at least one staff member are required'});
 const valid=eligibleStaffProfileIds(ids);
 if(valid.length!==ids.length)return res.status(400).json({error:'Choose active staff members only'});
 const create=db.transaction(()=>{
  const taskId=db.prepare('INSERT INTO solar_work_tasks(solar_lead_id,title,description,due_date,created_by) VALUES(?,?,?,?,?)').run(leadId,title,String(body.description||''),body.due_date||null,req.user.id).lastInsertRowid;
  const add=db.prepare('INSERT INTO solar_work_assignments(task_id,staff_id) VALUES(?,?)');
  ids.forEach(staffId=>{add.run(taskId,staffId);const account=resolveStaffUser(staffId);if(account)createStaffNotification(account.id,'solar_work',taskId,'New Solar work assigned',title,lead.customer_name,req.user.id);});
  audit(req.user,'assign','solar_work_tasks',taskId);return taskId;
 });
 const id=create();res.status(201).json({ok:true,id});
});
app.get('/api/solar-work-tasks', auth, requirePermission('field_tasks','view'), (req,res)=>{
 const staff=db.prepare('SELECT id FROM staff WHERE lower(email)=lower(?)').get(req.user.email);
 const base=`SELECT a.id AS assignment_id,a.staff_id,s.name AS staff_name,a.status AS staff_status,a.progress,a.staff_notes,
 t.id AS task_id,t.title,t.description,t.due_date,t.status AS task_status,t.created_at,
 l.id AS solar_lead_id,l.customer_name,l.phone,l.location AS address,l.latitude,l.longitude,l.gps_accuracy,l.gps_captured_at
 FROM solar_work_assignments a JOIN solar_work_tasks t ON t.id=a.task_id JOIN solar_leads l ON l.id=t.solar_lead_id JOIN staff s ON s.id=a.staff_id WHERE a.active=1`;
 const rows=req.user.role==='staff'?(staff?db.prepare(base+' AND a.staff_id=? ORDER BY t.id DESC').all(staff.id):[]):db.prepare(base+' ORDER BY t.id DESC').all();
 res.json(rows);
});
app.put('/api/solar-work-assignment/:id/progress', auth, requirePermission('field_tasks','edit'), (req,res)=>{
 const id=Number(req.params.id), b=req.body||{};const row=db.prepare('SELECT a.*,t.id task_id FROM solar_work_assignments a JOIN solar_work_tasks t ON t.id=a.task_id WHERE a.id=? AND a.active=1').get(id);
 if(!row)return res.status(404).json({error:'Solar work assignment not found'});
 const staff=db.prepare('SELECT id FROM staff WHERE lower(email)=lower(?)').get(req.user.email);
 if(req.user.role==='staff'&&(!staff||staff.id!==row.staff_id))return res.status(403).json({error:'This work is not assigned to you'});
 const status=String(b.status||'Assigned'),progress=Number(b.progress);
 if(!['Assigned','In Progress','Blocked','Completed'].includes(status)||!Number.isInteger(progress)||progress<0||progress>100)return res.status(400).json({error:'Invalid work status or progress'});
 db.prepare('UPDATE solar_work_assignments SET status=?,progress=?,staff_notes=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(status,progress,String(b.staff_notes||''),id);
 audit(req.user,'update','solar_work_assignments',id);res.json({ok:true});
});


// Sales Lead work assignment APIs
app.get('/api/sales-leads/:id/work-customer', auth, requirePermission('leads','view'), (req,res)=>{
 const lead=db.prepare('SELECT id,customer_name,phone,email,address,latitude,longitude,gps_accuracy,gps_captured_at FROM leads WHERE id=?').get(Number(req.params.id));
 if(!lead)return res.status(404).json({error:'Sales lead not found'});
 res.json(lead);
});
app.post('/api/sales-leads/:id/work-tasks', auth, requireRole('manager'), requirePermission('field_tasks','create'), (req,res)=>{
 const leadId=Number(req.params.id), body=req.body||{}, title=String(body.title||'').trim();
 const ids=Array.isArray(body.staff_ids)?[...new Set(body.staff_ids.map(Number).filter(Number.isInteger))]:[];
 const lead=db.prepare('SELECT id,customer_name FROM leads WHERE id=?').get(leadId);if(!lead)return res.status(404).json({error:'Sales lead not found'});
 if(!title||!ids.length)return res.status(400).json({error:'Task title and at least one staff member are required'});
 const valid=eligibleStaffProfileIds(ids);
 if(valid.length!==ids.length)return res.status(400).json({error:'Choose active staff members only'});
 const create=db.transaction(()=>{
  const taskId=db.prepare('INSERT INTO sales_work_tasks(sales_lead_id,title,description,due_date,created_by) VALUES(?,?,?,?,?)').run(leadId,title,String(body.description||''),body.due_date||null,req.user.id).lastInsertRowid;
  const add=db.prepare('INSERT INTO sales_work_assignments(task_id,staff_id) VALUES(?,?)');
  ids.forEach(staffId=>{add.run(taskId,staffId);const account=resolveStaffUser(staffId);if(account)createStaffNotification(account.id,'sales_work',taskId,'New Sales work assigned',title,lead.customer_name,req.user.id);});
  audit(req.user,'assign','sales_work_tasks',taskId);return taskId;
 });
 const id=create();res.status(201).json({ok:true,id});
});
app.get('/api/sales-work-tasks', auth, requirePermission('field_tasks','view'), (req,res)=>{
 const staff=db.prepare('SELECT id FROM staff WHERE lower(email)=lower(?)').get(req.user.email);
 const base=`SELECT a.id AS assignment_id,a.staff_id,s.name AS staff_name,a.status AS staff_status,a.progress,a.staff_notes,
 t.id AS task_id,t.title,t.description,t.due_date,t.status AS task_status,t.created_at,
 l.id AS sales_lead_id,l.customer_name,l.phone,l.address,l.latitude,l.longitude,l.gps_accuracy,l.gps_captured_at
 FROM sales_work_assignments a JOIN sales_work_tasks t ON t.id=a.task_id JOIN leads l ON l.id=t.sales_lead_id JOIN staff s ON s.id=a.staff_id WHERE a.active=1`;
 const rows=req.user.role==='staff'?(staff?db.prepare(base+' AND a.staff_id=? ORDER BY t.id DESC').all(staff.id):[]):db.prepare(base+' ORDER BY t.id DESC').all();
 res.json(rows);
});
app.put('/api/sales-work-assignment/:id/progress', auth, requirePermission('field_tasks','edit'), (req,res)=>{
 const id=Number(req.params.id),b=req.body||{};
 const row=db.prepare('SELECT a.* FROM sales_work_assignments a WHERE a.id=? AND a.active=1').get(id);
 if(!row)return res.status(404).json({error:'Sales work assignment not found'});
 const staff=db.prepare('SELECT id FROM staff WHERE lower(email)=lower(?)').get(req.user.email);
 if(req.user.role==='staff'&&(!staff||staff.id!==row.staff_id))return res.status(403).json({error:'This work is not assigned to you'});
 const status=String(b.status||'Assigned'),progress=Number(b.progress);
 if(!['Assigned','In Progress','Blocked','Completed'].includes(status)||!Number.isInteger(progress)||progress<0||progress>100)return res.status(400).json({error:'Invalid work status or progress'});
 db.prepare('UPDATE sales_work_assignments SET status=?,progress=?,staff_notes=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(status,progress,String(b.staff_notes||''),id);
 audit(req.user,'update','sales_work_assignments',id);res.json({ok:true});
});

// Field service management: tasks are created from service tickets.
app.get('/api/field-tasks', auth, requirePermission('field_tasks','view'), (req,res) => {
 const staff=db.prepare('SELECT id FROM staff WHERE lower(email)=lower(?)').get(req.user.email);
 const sql=`SELECT a.id AS assignment_id,a.staff_id,s.name AS staff_name,a.status AS staff_status,a.progress,a.staff_notes,a.assigned_at,a.updated_at,
 t.id AS task_id,t.ticket_id,t.title,t.description,t.due_date,t.status AS task_status,t.created_at AS task_created,
 k.customer_name,k.issue,k.priority,k.status AS ticket_status
 FROM field_task_assignments a JOIN field_tasks t ON t.id=a.task_id JOIN staff s ON s.id=a.staff_id JOIN tickets k ON k.id=t.ticket_id WHERE a.active=1`;
 const rows=req.user.role==='staff' ? (staff?db.prepare(sql+' AND a.staff_id=? ORDER BY t.id DESC,a.id').all(staff.id):[]) : db.prepare(sql+' ORDER BY t.id DESC,a.id').all();
 res.json(rows);
});
app.get('/api/tickets/:id/field-tasks', auth, requirePermission('field_tasks','view'), (req,res) => {
 const ticketId=Number(req.params.id);
 if(!db.prepare('SELECT id FROM tickets WHERE id=?').get(ticketId))return res.status(404).json({error:'Service ticket not found'});
 const staffUser=db.prepare('SELECT id FROM staff WHERE lower(email)=lower(?)').get(req.user.email);
 const manager=roles[req.user.role]>=roles.manager;
 const rows=db.prepare(`SELECT t.*,GROUP_CONCAT(s.name, ', ') AS assigned_staff,GROUP_CONCAT(a.staff_id) AS assigned_staff_ids,COUNT(a.id) AS assignee_count,
 SUM(CASE WHEN a.status='Completed' THEN 1 ELSE 0 END) AS completed_count
 FROM field_tasks t LEFT JOIN field_task_assignments a ON a.task_id=t.id AND a.active=1 LEFT JOIN staff s ON s.id=a.staff_id
 WHERE t.ticket_id=? AND (?=1 OR EXISTS(SELECT 1 FROM field_task_assignments mine WHERE mine.task_id=t.id AND mine.staff_id=? AND mine.active=1))
 GROUP BY t.id ORDER BY t.id DESC`).all(ticketId,manager?1:0,staffUser?.id||-1);
 res.json(rows);
});
function canAccessFieldTask(req, taskId) {
 const manager=roles[req.user.role]>=roles.manager;
 if(manager)return true;
 const staff=db.prepare('SELECT id FROM staff WHERE lower(email)=lower(?)').get(req.user.email);
 return !!(staff&&db.prepare('SELECT id FROM field_task_assignments WHERE task_id=? AND staff_id=? AND active=1').get(taskId,staff.id));
}
app.get('/api/field-tasks/:id/items', auth, requirePermission('field_tasks','view'), (req,res) => {
 const taskId=Number(req.params.id);
 if(!db.prepare('SELECT id FROM field_tasks WHERE id=?').get(taskId))return res.status(404).json({error:'Field task not found'});
 if(!canAccessFieldTask(req,taskId))return res.status(403).json({error:'You can only view items for tasks assigned to you'});
 const items=db.prepare(`SELECT i.*,s.name AS entered_by FROM field_task_items i
 LEFT JOIN staff s ON s.id=i.staff_id WHERE i.task_id=? ORDER BY i.id DESC`).all(taskId);
 res.json(items);
});
app.post('/api/field-tasks/:id/items', auth, requirePermission('field_tasks','edit'), (req,res) => {
 const taskId=Number(req.params.id),body=req.body||{};
 if(!db.prepare('SELECT id FROM field_tasks WHERE id=?').get(taskId))return res.status(404).json({error:'Field task not found'});
 if(!canAccessFieldTask(req,taskId))return res.status(403).json({error:'Only assigned staff or managers can add task items'});
 const name=String(body.item_name||'').trim(),quantity=Number(body.quantity);
 const warranty=String(body.warranty_status||''),status=String(body.item_status||'Taken');
 if(!name||!Number.isFinite(quantity)||quantity<=0)return res.status(400).json({error:'Enter an item name and a quantity greater than zero'});
 if(!['Under Warranty','Not Under Warranty'].includes(warranty))return res.status(400).json({error:'Select the warranty status'});
 if(!['Taken','Used / Installed','Returned','Unused'].includes(status))return res.status(400).json({error:'Invalid item work status'});
 const staff=db.prepare('SELECT id FROM staff WHERE lower(email)=lower(?)').get(req.user.email);
 const id=db.prepare(`INSERT INTO field_task_items(task_id,staff_id,item_name,quantity,serial_number,details,warranty_status,item_status,created_by_user_id)
 VALUES(?,?,?,?,?,?,?,?,?)`).run(taskId,staff?.id||null,name,quantity,String(body.serial_number||'').trim(),String(body.details||'').trim(),warranty,status,req.user.id).lastInsertRowid;
 audit(req.user,'add','field_task_items',id);
 res.status(201).json(db.prepare('SELECT * FROM field_task_items WHERE id=?').get(id));
});
app.put('/api/field-task-items/:itemId', auth, requirePermission('field_tasks','edit'), (req,res) => {
 const itemId=Number(req.params.itemId),body=req.body||{};
 const item=db.prepare('SELECT * FROM field_task_items WHERE id=?').get(itemId);
 if(!item)return res.status(404).json({error:'Field item not found'});
 if(!canAccessFieldTask(req,item.task_id))return res.status(403).json({error:'Only assigned staff or managers can update task items'});
 const name=String(body.item_name||'').trim(),quantity=Number(body.quantity);
 const warranty=String(body.warranty_status||''),status=String(body.item_status||'Taken');
 if(!name||!Number.isFinite(quantity)||quantity<=0)return res.status(400).json({error:'Enter an item name and a quantity greater than zero'});
 if(!['Under Warranty','Not Under Warranty'].includes(warranty))return res.status(400).json({error:'Select the warranty status'});
 if(!['Taken','Used / Installed','Returned','Unused'].includes(status))return res.status(400).json({error:'Invalid item work status'});
 db.prepare(`UPDATE field_task_items SET item_name=?,quantity=?,serial_number=?,details=?,warranty_status=?,item_status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?`)
 .run(name,quantity,String(body.serial_number||'').trim(),String(body.details||'').trim(),warranty,status,itemId);
 audit(req.user,'update','field_task_items',itemId);
 res.json(db.prepare('SELECT * FROM field_task_items WHERE id=?').get(itemId));
});
app.post('/api/tickets/:id/field-tasks', auth, requireRole('manager'), requirePermission('field_tasks','create'), (req,res) => {
 const ticketId=Number(req.params.id),body=req.body||{};
 const staffIds=Array.isArray(body.staff_ids)?[...new Set(body.staff_ids.map(Number).filter(Number.isInteger))]:[];
 if(!db.prepare('SELECT id FROM tickets WHERE id=?').get(ticketId))return res.status(404).json({error:'Service ticket not found'});
 if(!String(body.title||'').trim()||!staffIds.length)return res.status(400).json({error:'Task title and at least one staff member are required'});
 const valid=eligibleStaffProfileIds(staffIds);
 if(valid.length!==staffIds.length)return res.status(400).json({error:'Choose active staff members only'});
 const create=db.transaction(()=>{
  const taskId=db.prepare('INSERT INTO field_tasks(ticket_id,title,description,due_date,created_by) VALUES(?,?,?,?,?)').run(ticketId,String(body.title).trim(),body.description||'',body.due_date||null,req.user.id).lastInsertRowid;
  const add=db.prepare('INSERT INTO field_task_assignments(task_id,staff_id) VALUES(?,?)');
  const taskTitle=String(body.title).trim();
  staffIds.forEach(staffId=>{
   add.run(taskId,staffId);
   const account=resolveStaffUser(staffId);
   if(account)createStaffNotification(account.id,'field_task',taskId,'New field task assigned',taskTitle,ticket.customer_name,req.user.id);
  });
  audit(req.user,'assign','field_tasks',taskId);return taskId;
 });
 const taskId=create();res.status(201).json(db.prepare('SELECT * FROM field_tasks WHERE id=?').get(taskId));
});
app.put('/api/field-tasks/:id/assignments', auth, requireRole('manager'), requirePermission('field_tasks','edit'), (req,res) => {
 const taskId=Number(req.params.id),body=req.body||{};
 const task=db.prepare('SELECT * FROM field_tasks WHERE id=?').get(taskId);
 if(!task)return res.status(404).json({error:'Field task not found'});
 const staffIds=Array.isArray(body.staff_ids)?[...new Set(body.staff_ids.map(Number).filter(Number.isInteger))]:[];
 if(!staffIds.length)return res.status(400).json({error:'Select at least one staff member'});
 const valid=eligibleStaffProfileIds(staffIds);
 if(valid.length!==staffIds.length)return res.status(400).json({error:'Choose active staff members only'});
 const current=db.prepare('SELECT staff_id FROM field_task_assignments WHERE task_id=? AND active=1').all(taskId).map(x=>x.staff_id);
 const added=staffIds.filter(id=>!current.includes(id));
 const change=db.transaction(()=>{
  const deactivate=db.prepare('UPDATE field_task_assignments SET active=0,updated_at=CURRENT_TIMESTAMP WHERE task_id=? AND active=1 AND staff_id NOT IN ('+staffIds.map(()=>'?').join(',')+')');
  deactivate.run(taskId,...staffIds);
  const upsert=db.prepare(`INSERT INTO field_task_assignments(task_id,staff_id,status,progress,active) VALUES(?,?,'Assigned',0,1)
   ON CONFLICT(task_id,staff_id) DO UPDATE SET active=1,status='Assigned',progress=0,staff_notes=NULL,assigned_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP`);
  staffIds.forEach(id=>upsert.run(taskId,id));
  for(const staffId of added){
   const account=resolveStaffUser(staffId);
   if(account)createStaffNotification(account.id,'field_task',taskId,'Work reassigned to you',task.title,task.customer_name,req.user.id);
  }
  audit(req.user,'reassign','field_tasks',taskId);
 });
 change();
 const rows=db.prepare(`SELECT a.id AS assignment_id,a.staff_id,s.name AS staff_name,a.status,a.progress,a.active FROM field_task_assignments a JOIN staff s ON s.id=a.staff_id WHERE a.task_id=? ORDER BY a.active DESC,a.id`).all(taskId);
 res.json({assignments:rows});
});
app.put('/api/field-task-assignment/:id/progress', auth, requirePermission('field_tasks','edit'), (req,res) => {
 const id=Number(req.params.id),body=req.body||{};
 const a=db.prepare(`SELECT a.*,s.email AS staff_email FROM field_task_assignments a JOIN staff s ON s.id=a.staff_id WHERE a.id=? AND a.active=1`).get(id);
 if(!a)return res.status(404).json({error:'Task assignment not found'});
 const manager=roles[req.user.role]>=roles.manager,staff=db.prepare('SELECT id FROM staff WHERE lower(email)=lower(?)').get(req.user.email);
 if(!manager&&(!staff||staff.id!==a.staff_id))return res.status(403).json({error:'You can only update your own assigned tasks'});
 const status=String(body.status||a.status),allowed=['Assigned','In Progress','Blocked','Completed'];
 if(!allowed.includes(status))return res.status(400).json({error:'Invalid task status'});
 const progress=body.progress===undefined?(status==='Completed'?100:a.progress):Math.max(0,Math.min(100,Number(body.progress)||0));
 db.prepare('UPDATE field_task_assignments SET status=?,progress=?,staff_notes=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(status,progress,body.staff_notes===undefined?a.staff_notes:String(body.staff_notes),id);
 const statuses=db.prepare('SELECT status FROM field_task_assignments WHERE task_id=? AND active=1').all(a.task_id);
 const taskStatus=statuses.length&&statuses.every(x=>x.status==='Completed')?'Completed':statuses.some(x=>x.status==='In Progress')?'In Progress':statuses.some(x=>x.status==='Blocked')?'Blocked':'Assigned';
 db.prepare('UPDATE field_tasks SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(taskStatus,a.task_id);
 audit(req.user,'update','field_task_assignments',id);res.json(db.prepare('SELECT * FROM field_task_assignments WHERE id=?').get(id));
});
app.post('/api/tickets/:id/close', auth, requirePermission('tickets','edit'), (req,res) => {
 const ticketId=Number(req.params.id),ticket=db.prepare('SELECT * FROM tickets WHERE id=?').get(ticketId);
 if(!ticket)return res.status(404).json({error:'Service ticket not found'});
 if(req.user.role==='staff'){
  const staff=db.prepare('SELECT id FROM staff WHERE lower(email)=lower(?)').get(req.user.email);
  const assigned=staff&&db.prepare(`SELECT 1 FROM field_task_assignments a JOIN field_tasks t ON t.id=a.task_id WHERE t.ticket_id=? AND a.staff_id=? AND a.active=1 AND a.status='Completed'`).get(ticketId,staff.id);
  if(!assigned)return res.status(403).json({error:'Complete your assigned field task before closing this ticket'});
 }
 db.prepare("UPDATE tickets SET status='Closed' WHERE id=?").run(ticketId);audit(req.user,'close','tickets',ticketId);
 res.json(db.prepare('SELECT * FROM tickets WHERE id=?').get(ticketId));
});
app.get('/api/reports/summary', auth, (req,res) => {
  res.json({
    leadsByStatus:db.prepare('SELECT status,COUNT(*) count FROM leads GROUP BY status').all(),
    ticketsByStatus:db.prepare('SELECT status,COUNT(*) count FROM tickets GROUP BY status').all(),
    invoiceByStatus:db.prepare('SELECT status,COUNT(*) count,COALESCE(SUM(amount),0) amount FROM invoices GROUP BY status').all(),
    lowStock:db.prepare('SELECT name,sku,quantity,reorder_level FROM inventory WHERE quantity<=reorder_level ORDER BY quantity').all(),
    leadsByGenerator:req.user.role==='admin'||req.user.role==='manager'
      ?db.prepare(`SELECT u.id,u.name,COUNT(DISTINCT b.lead_type||':'||b.lead_id) lead_count FROM lead_beneficiaries b JOIN users u ON u.id=b.staff_user_id GROUP BY u.id,u.name ORDER BY lead_count DESC`).all()
      :db.prepare(`SELECT u.id,u.name,COUNT(DISTINCT b.lead_type||':'||b.lead_id) lead_count FROM lead_beneficiaries b JOIN users u ON u.id=b.staff_user_id WHERE b.staff_user_id=? GROUP BY u.id,u.name`).all(req.user.id)
  });
});
const backupDir = path.join(__dirname, 'backups');
fs.mkdirSync(backupDir, { recursive: true });
const backupHistoryFile = path.join(backupDir, 'backup-history.json');
function readBackupHistory(){try{return JSON.parse(fs.readFileSync(backupHistoryFile,'utf8'))}catch{return []}}
function writeBackupHistory(rows){fs.writeFileSync(backupHistoryFile,JSON.stringify(rows.slice(0,100),null,2));}
function addBackupHistory(entry){const rows=readBackupHistory();rows.unshift(entry);writeBackupHistory(rows);return entry;}
function safeBackupName(name){return String(name||'').replace(/[^a-zA-Z0-9._-]/g,'_').slice(0,120)}
// Complete Data Reset — restricted to the immutable System Administrator account (User ID 1).
const DATA_RESET_ADMIN_ID = 1;
db.exec(`CREATE TABLE IF NOT EXISTS data_reset_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, reset_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, actor_user_id INTEGER NOT NULL, actor_name TEXT NOT NULL, backup_file TEXT NOT NULL, deleted_counts_json TEXT NOT NULL, integrity_status TEXT NOT NULL DEFAULT 'ok')`);
const DATA_RESET_PRESERVE_TABLES = new Set([
 'users','staff','data_reset_audit','inventory','lead_service_categories','lead_statuses',
 'quotation_categories','quotation_items','quotation_company_details','incentive_settings','pm_schema_migrations'
]);
function assertPrimaryResetAdmin(req,res){
 if(Number(req.user?.id)!==DATA_RESET_ADMIN_ID || req.user?.role!=='admin'){
  res.status(403).json({error:'Only the designated System Administrator account (User ID 1) can perform a complete data reset.'});return false;
 }
 return true;
}
function resetTablePlan(){
 const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(x=>x.name);
 return tables.filter(t=>!DATA_RESET_PRESERVE_TABLES.has(t));
}
function resetCounts(){
 const counts={};for(const t of resetTablePlan())counts[t]=Number(db.prepare(`SELECT COUNT(*) n FROM "${t.replace(/"/g,'""')}"`).get().n||0);
 counts.users=Number(db.prepare('SELECT COUNT(*) n FROM users WHERE id<>?').get(DATA_RESET_ADMIN_ID).n||0);
 counts.staff=Number(db.prepare('SELECT COUNT(*) n FROM staff WHERE COALESCE(user_id,0)<>?').get(DATA_RESET_ADMIN_ID).n||0);
 return counts;
}
async function createVerifiedResetBackup(actor){
 const stamp=new Date().toISOString().replace(/[:.]/g,'-');const fileName=`saharaflow-pre-data-reset-${stamp}.sqlite`;const filePath=path.join(backupDir,fileName);
 await db.backup(filePath);
 const check=new Database(filePath,{readonly:true,fileMustExist:true});
 try{const integrity=check.pragma('integrity_check',{simple:true});const fk=check.pragma('foreign_key_check');if(integrity!=='ok'||fk.length)throw new Error('Backup verification failed: database integrity or foreign-key check failed.');}
 finally{check.close();}
 const size=fs.statSync(filePath).size;if(size<100)throw new Error('Backup file is unexpectedly small.');
 addBackupHistory({id:crypto.randomUUID(),fileName,createdAt:new Date().toISOString(),status:'Success',size,createdBy:actor.name});
 return {fileName,size,verified:true,integrity:'ok',foreignKeyIssues:0};
}
app.get('/api/admin/data-reset/preview',auth,requireRole('admin'),async(req,res)=>{
 if(!assertPrimaryResetAdmin(req,res))return;
 try{
  const admin=db.prepare('SELECT id,name,email,role,active,created_at FROM users WHERE id=?').get(DATA_RESET_ADMIN_ID);
  if(!admin||admin.role!=='admin'||!admin.active)throw new Error('The designated System Administrator account (User ID 1) is missing or inactive.');
  const backup=await createVerifiedResetBackup(req.user);
  const counts=resetCounts();const total=Object.values(counts).reduce((a,b)=>a+b,0);
  res.json({ok:true,backup,primaryAdmin:admin,counts,total});
 }catch(e){res.status(500).json({ok:false,error:'Backup/preview failed: '+e.message});}
});
app.post('/api/admin/data-reset/execute',auth,requireRole('admin'),async(req,res)=>{
 if(!assertPrimaryResetAdmin(req,res))return;
 const body=req.body||{};if(body.confirmation!=='RESET ALL DATA'||body.finalConfirmed!==true)return res.status(400).json({error:'Type RESET ALL DATA and complete the final confirmation.'});
 try{
  const admin=db.prepare('SELECT id,name,email,role,active FROM users WHERE id=?').get(DATA_RESET_ADMIN_ID);
  if(!admin||admin.role!=='admin'||!admin.active)throw new Error('Primary System Administrator account is not available.');
  const backup=await createVerifiedResetBackup(req.user);
  const counts=resetCounts();const tables=resetTablePlan();
  const tx=db.transaction(()=>{
   db.pragma('defer_foreign_keys = ON');
   // Delete every operational table discovered in this database schema; preserve only reviewed master/config tables.
   for(const t of tables)db.prepare(`DELETE FROM "${t.replace(/"/g,'""')}"`).run();
   db.prepare('DELETE FROM user_permissions WHERE user_id<>?').run(DATA_RESET_ADMIN_ID);
   for(const t of DATA_RESET_PRESERVE_TABLES){if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t))continue;for(const fk of db.prepare(`PRAGMA foreign_key_list(\"${t.replace(/\"/g,'\"\"')}\")`).all()){if(fk.table==='users'&&fk.from){const col=db.prepare(`PRAGMA table_info(\"${t.replace(/\"/g,'\"\"')}\")`).all().find(c=>c.name===fk.from);if(col&&!col.notnull)db.prepare(`UPDATE \"${t.replace(/\"/g,'\"\"')}\" SET \"${fk.from.replace(/\"/g,'\"\"')}\"=NULL WHERE \"${fk.from.replace(/\"/g,'\"\"')}\" IS NOT NULL AND \"${fk.from.replace(/\"/g,'\"\"')}\"<>?`).run(DATA_RESET_ADMIN_ID);else if(col&&col.notnull)db.prepare(`UPDATE \"${t.replace(/\"/g,'\"\"')}\" SET \"${fk.from.replace(/\"/g,'\"\"')}\"=?`).run(DATA_RESET_ADMIN_ID);}}}
   db.prepare('DELETE FROM staff WHERE COALESCE(user_id,0)<>?').run(DATA_RESET_ADMIN_ID);
   db.prepare('DELETE FROM users WHERE id<>?').run(DATA_RESET_ADMIN_ID);
   if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='inventory'").get())db.prepare('UPDATE inventory SET quantity=0').run();
   const integrity=db.pragma('integrity_check',{simple:true});const fk=db.pragma('foreign_key_check');
   if(integrity!=='ok'||fk.length)throw new Error(`Post-reset integrity validation failed (integrity=${integrity}, foreign_keys=${fk.length}).`);
   db.prepare(`INSERT INTO data_reset_audit(actor_user_id,actor_name,backup_file,deleted_counts_json,integrity_status) VALUES(?,?,?,?,?)`)
    .run(req.user.id,req.user.name,backup.fileName,JSON.stringify(counts),'ok');
  });
  tx();
  res.json({ok:true,message:'Complete data reset finished successfully.',backup,deletedCounts:counts,totalDeleted:Object.values(counts).reduce((a,b)=>a+b,0),preservedAdmin:{id:admin.id,name:admin.name,email:admin.email},integrity:'ok',foreignKeyIssues:0});
 }catch(e){res.status(500).json({ok:false,error:'Complete data reset rolled back: '+e.message});}
});

app.get('/api/backup', auth, requireRole('admin'), (req,res)=>{const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(x=>x.name);const backup={createdAt:new Date().toISOString(),tables:{}};for(const table of tables)backup.tables[table]=db.prepare('SELECT * FROM '+JSON.stringify(table)).all();res.json(backup)});
app.get('/api/backup/history', auth, requireRole('admin'), (req,res)=>res.json(readBackupHistory()));
app.post('/api/backup/create', auth, requireRole('admin'), async (req,res)=>{
  const stamp=new Date().toISOString().replace(/[:.]/g,'-');
  const fileName=`saharaflow-full-backup-${stamp}.sqlite`;
  const filePath=path.join(backupDir,fileName);
  try{
    await db.backup(filePath);
    const check=new Database(filePath,{readonly:true,fileMustExist:true});
    const integrity=check.pragma('integrity_check',{simple:true});
    const fk=check.pragma('foreign_key_check');
    check.close();
    if(integrity!=='ok'||fk.length)throw new Error('Generated backup validation failed.');
    const stat=fs.statSync(filePath);
    const entry=addBackupHistory({id:crypto.randomUUID(),fileName,createdAt:new Date().toISOString(),status:'Success',size:stat.size,createdBy:req.user.name});
    res.json(entry);
  }catch(e){try{fs.unlinkSync(filePath)}catch{};addBackupHistory({id:crypto.randomUUID(),fileName,createdAt:new Date().toISOString(),status:'Failed',error:e.message,createdBy:req.user.name});res.status(500).json({error:'Backup failed: '+e.message});}
});
app.get('/api/backup/download/:fileName', auth, requireRole('admin'), (req,res)=>{
  const name=safeBackupName(req.params.fileName);if(name!==req.params.fileName)return res.status(400).json({error:'Invalid backup filename'});
  const filePath=path.join(backupDir,name);if(!fs.existsSync(filePath))return res.status(404).json({error:'Backup file not found'});
  res.download(filePath,name);
});
app.post('/api/backup/restore', auth, requireRole('admin'), express.raw({type:'application/octet-stream',limit:'500mb'}), (req,res)=>{
  const tempPath=path.join(backupDir,`restore-${crypto.randomUUID()}.sqlite`);
  try{
    if(!Buffer.isBuffer(req.body)||req.body.length<100)throw new Error('The uploaded backup file is empty or invalid.');
    fs.writeFileSync(tempPath,req.body,{flag:'wx'});
    const candidate=new Database(tempPath,{readonly:true,fileMustExist:true});
    const integrity=candidate.pragma('integrity_check',{simple:true});
    const fk=candidate.pragma('foreign_key_check');
    const tables=candidate.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(x=>x.name);
    const required=['users','customers','leads','solar_leads'];
    const missing=required.filter(t=>!tables.includes(t));
    candidate.close();
    if(integrity!=='ok')throw new Error('Backup validation failed: SQLite integrity check did not pass.');
    if(fk.length)throw new Error('Backup validation failed: database relationships contain foreign-key errors.');
    if(missing.length)throw new Error('This is not a valid SaharaFlow backup. Missing tables: '+missing.join(', '));
    const safetyName=`saharaflow-pre-restore-${new Date().toISOString().replace(/[:.]/g,'-')}.sqlite`;
    const safetyPath=path.join(backupDir,safetyName);
    // Preserve the current live database before replacing it.
    db.backup(safetyPath).then(()=>{
      addBackupHistory({id:crypto.randomUUID(),fileName:safetyName,createdAt:new Date().toISOString(),status:'Safety Backup Before Restore',size:fs.statSync(safetyPath).size,createdBy:req.user.name});
      const livePath=path.join(dbDir,'sahara-crm.sqlite');
      db.close();
      // The live database runs in WAL mode. Never leave old sidecar files beside
      // a restored main file: SQLite could replay stale WAL pages into the restore.
      for (const suffix of ['-wal','-shm','-journal']) {
        try { fs.unlinkSync(livePath + suffix); }
        catch (sidecarError) { if (sidecarError.code !== 'ENOENT') throw sidecarError; }
      }
      const stagedPath=livePath + '.restore-' + crypto.randomUUID();
      fs.copyFileSync(tempPath,stagedPath);
      fs.renameSync(stagedPath,livePath);
      try{fs.unlinkSync(tempPath)}catch{}
      try{fs.unlinkSync(tempPath)}catch{}
      addBackupHistory({id:crypto.randomUUID(),fileName:req.headers['x-backup-filename']?safeBackupName(req.headers['x-backup-filename']):'uploaded-backup.sqlite',createdAt:new Date().toISOString(),status:'Restored – Server Restart Required',size:req.body.length,createdBy:req.user.name});
      res.json({success:true,message:'Backup validated and restored. Restart the SaharaFlow server now to load the restored database.'});
      setTimeout(()=>process.exit(0),1200);
    }).catch(err=>{try{fs.unlinkSync(tempPath)}catch{};res.status(500).json({error:'Could not create pre-restore safety backup: '+err.message});});
  }catch(e){try{fs.unlinkSync(tempPath)}catch{};res.status(400).json({error:e.message||'Restore failed'});}
});
app.use('/api', (err,req,res,next) => { console.error(err); res.status(500).json({error:'Internal server error'}); });
app.get('*', (req,res) => res.sendFile(path.join(__dirname,'public','index.html')));

// Additional Incentive – work lookup, allocation, approval and payout APIs.
function additionalWorkDetails(workType, workId) {
 if(!Number.isInteger(workId)||workId<=0) return null;
 if(workType==='shop_services'){
  const item=db.prepare('SELECT * FROM shop_services WHERE id=?').get(workId); if(!item)return null;
  const amount=paise(item.actual_labor_cost||item.estimated_cost||0);
  const staff=item.assigned_staff_id?db.prepare('SELECT id,name FROM users WHERE id=? AND active=1').get(item.assigned_staff_id):null;
  return {work_type:'shop_services',work_id:workId,lead_type:'shop_services',lead_id:workId,customer_name:item.customer_name||'—',work_category:'Shop Service',description:[item.item_name,item.item_model,item.complaint].filter(Boolean).join(' · ')||'—',work_amount_paise:amount,work_amount:rupees(amount),completion_status:item.status||'Pending',completed:item.status==='Completed',verified_payment_paise:0,payment_verified:false,payment_status:'Payment verification required',lead_generated_by:[],assigned_staff:staff?.name||'—',created_at:item.created_at||null,completed_at:item.closed_at||item.delivered_at||null,snapshot:{shop_service:item}};
 }
 if(workType==='leads'||workType==='solar_leads'){
  const lead=getLead(workType,workId); if(!lead)return null;
  const work=db.prepare('SELECT * FROM project_work WHERE lead_type=? AND lead_id=?').get(workType,workId);
  const paid=verifiedPayments(workType,workId);
  const amount=work?Number(work.work_amount_paise):paise(lead.value);
  const beneficiaries=db.prepare(`SELECT u.id,u.name FROM lead_beneficiaries b JOIN users u ON u.id=b.staff_user_id WHERE b.lead_type=? AND b.lead_id=? AND b.office_no_incentive=0 ORDER BY u.name`).all(workType,workId);
  const assigned=String(lead.assigned_to||'').trim();
  return {
   work_type:workType,work_id:workId,lead_type:workType,lead_id:workId,
   customer_name:lead.customer_name||'—',work_category:workType==='solar_leads'?'Solar':'Sales',
   description:lead.service||lead.system_capacity||lead.notes||'—',
   work_amount_paise:amount,work_amount:rupees(amount),
   completion_status:work?.status||'Pending',completed:work?.status==='Completed',
   verified_payment_paise:paid,payment_verified:paid>=amount&&amount>0,
   payment_status:paid>=amount&&amount>0?'Fully Paid':'Payment Pending',
   lead_generated_by:beneficiaries,assigned_staff:assigned||'—',
   created_at:lead.created_at||null,completed_at:work?.completed_at||null,
   snapshot:{lead,work,beneficiaries}
  };
 }

 return null;
}
function additionalAudit(id,staffId,action,oldValue,newValue,reason,actor){
 db.prepare(`INSERT INTO additional_incentive_audit(additional_incentive_id,staff_user_id,action,old_value,new_value,reason,performed_by)
  VALUES(?,?,?,?,?,?,?)`).run(id,staffId||null,action,oldValue==null?null:JSON.stringify(oldValue),newValue==null?null:JSON.stringify(newValue),reason||null,actor?.id||null);
}
app.get('/api/incentives/additional/work-search',auth,requireIncentiveAdmin,(req,res)=>{
 const q=String(req.query.q||'').trim().toLowerCase();
 const rows=[];
 // Only Sales Leads and Solar Leads are incentive-eligible work categories.
 for(const type of ['solar_leads','leads']){
  const source=db.prepare(`SELECT id FROM ${type}
   WHERE (?='' OR lower(COALESCE(customer_name,'')) LIKE ? OR lower(COALESCE(phone,'')) LIKE ?
    OR lower(COALESCE(service,'')) LIKE ? OR lower(COALESCE(notes,'')) LIKE ?
    OR CAST(id AS TEXT)=?)
   ORDER BY id DESC LIMIT 100`).all(q,q?('%'+q+'%'):'%',q?('%'+q+'%'):'%',q?('%'+q+'%'):'%',q?('%'+q+'%'):'%',q);
  for(const x of source){const d=additionalWorkDetails(type,x.id);if(d){
   const linked=db.prepare('SELECT id,project_code,name,status FROM projects WHERE source_module=? AND source_id=? ORDER BY id DESC').get(type,x.id);
   if(linked){d.project_id=linked.id;d.project_code=linked.project_code;d.project_name=linked.name;d.project_status=linked.status;d.display_label=`${linked.project_code} · ${linked.name} · ${d.work_category} #${d.work_id} · ${d.customer_name}`;d.snapshot.project=linked;}
   rows.push(d);
  }}
 }
 const shopRows=db.prepare(`SELECT id FROM shop_services WHERE (?='' OR lower(COALESCE(customer_name,'')) LIKE ? OR lower(COALESCE(phone,'')) LIKE ? OR lower(COALESCE(item_name,'')) LIKE ? OR lower(COALESCE(item_model,'')) LIKE ? OR CAST(id AS TEXT)=?) ORDER BY id DESC LIMIT 100`).all(q,q?('%'+q+'%'):'%',q?('%'+q+'%'):'%',q?('%'+q+'%'):'%',q?('%'+q+'%'):'%',q);
 for(const x of shopRows){const d=additionalWorkDetails('shop_services',x.id);if(d)rows.push(d);}
 rows.sort((a,b)=>String(b.created_at||'').localeCompare(String(a.created_at||''))||b.work_id-a.work_id);
 res.json(rows.slice(0,100));
});
app.get('/api/incentives/additional/staff-options',auth,requireIncentiveAdmin,(req,res)=>{
 const users=db.prepare(`SELECT id,name,email,role FROM users WHERE ${OPERATIONAL_USER_SELECTOR_WHERE} ORDER BY name`).all();
 const staffCols=db.prepare('PRAGMA table_info(staff)').all().map(c=>c.name);
 const hasUserId=staffCols.includes('user_id');
 const mapped=users.map(u=>{
  let profile=null;
  if(hasUserId)profile=db.prepare("SELECT id,department,role_title FROM staff WHERE user_id=? AND status='Active' LIMIT 1").get(u.id);
  if(!profile&&u.email)profile=db.prepare("SELECT id,department,role_title FROM staff WHERE status='Active' AND lower(trim(COALESCE(email,'')))=lower(trim(?)) LIMIT 1").get(u.email);
  if(!profile)profile=db.prepare("SELECT id,department,role_title FROM staff WHERE status='Active' AND lower(trim(name))=lower(trim(?)) ORDER BY id DESC LIMIT 1").get(u.name);
  return {...u,directory_id:profile?.id||null,department:profile?.department||'',role_title:profile?.role_title||''};
 });
 res.json(mapped);
});
app.get('/api/incentives/additional',auth,(req,res)=>{
 const admin=isAdminAccount(req.user)&&!isDemoAccount(req.user)&&req.query.scope!=='mine';
 const masters=db.prepare(admin
  ?'SELECT * FROM additional_incentives ORDER BY id DESC'
  :'SELECT DISTINCT a.* FROM additional_incentives a JOIN additional_incentive_allocations x ON x.additional_incentive_id=a.id WHERE x.staff_user_id=? ORDER BY a.id DESC'
 ).all(...(admin?[]:[req.user.id]));
 const out=[];
 for(const m of masters){
  const allocs=db.prepare(`SELECT x.*,u.name staff_name FROM additional_incentive_allocations x JOIN users u ON u.id=x.staff_user_id WHERE x.additional_incentive_id=? ${admin?'':'AND x.staff_user_id=?'} ORDER BY u.name`).all(...(admin?[m.id]:[m.id,req.user.id]));
  const pays=db.prepare('SELECT * FROM additional_incentive_payments WHERE additional_incentive_id=? '+(admin?'':'AND staff_user_id=?')+' ORDER BY id DESC').all(...(admin?[m.id]:[m.id,req.user.id]));
  out.push({...m,allocations:allocs,payments:pays,total_paid_paise:allocs.reduce((a,x)=>a+Number(x.paid_paise||0),0)});
 }
 res.json(out);
});
app.post('/api/incentives/additional',auth,requireIncentiveAdmin,(req,res)=>{
 const workType=String(req.body?.work_type||''),workId=Number(req.body?.work_id);
 const work=additionalWorkDetails(workType,workId);
 if(!work)return res.status(404).json({error:'Select a valid existing work/project.'});
 const override=!!req.body?.eligibility_override,overrideReason=String(req.body?.override_reason||'').trim();
 if(override&&!overrideReason)return res.status(400).json({error:'Eligibility override reason is mandatory.'});
 if(req.body?.submit!==false&&!override&&(!work.completed||!work.payment_verified))return res.status(409).json({error:'Work must be completed and full customer payment must be verified. Use the authorized Admin override only with a reason.'});
 const raw=Array.isArray(req.body?.allocations)?req.body.allocations:[];
 if(!raw.length||raw.length>30)return res.status(400).json({error:'Add between 1 and 30 staff allocation rows.'});
 const allocations=raw.map(x=>({staff_user_id:Number(x.staff_user_id),amount_paise:paise(x.amount),reason:String(x.reason||'').trim()}));
 if(allocations.some(x=>!Number.isInteger(x.staff_user_id)||x.staff_user_id<=0||x.amount_paise<=0||!x.reason))return res.status(400).json({error:'Each staff allocation requires a valid staff member, amount greater than zero, and reason.'});
 if(new Set(allocations.map(x=>x.staff_user_id)).size!==allocations.length)return res.status(400).json({error:'Each staff member may appear only once in an incentive record.'});
 const ids=allocations.map(x=>x.staff_user_id);
 const valid=db.prepare(`SELECT id FROM users WHERE active=1 AND role IN ('admin','manager','staff') AND id NOT IN (?,?) AND id IN (${ids.map(()=>'?').join(',')})`).all(SYSTEM_ADMIN_USER_ID,OWNER_USER_ID,...ids).map(x=>x.id);
 if(valid.length!==ids.length)return res.status(400).json({error:'One or more selected staff accounts are invalid or inactive.'});
 const total=allocations.reduce((a,x)=>a+x.amount_paise,0);
 const status=req.body?.submit===false?'Draft':'Pending Approval';
 const tx=db.transaction(()=>{
  const r=db.prepare(`INSERT INTO additional_incentives(work_type,work_id,lead_type,lead_id,customer_name_snapshot,work_snapshot,work_amount_paise,completion_status_snapshot,verified_payment_paise,payment_verified,total_additional_paise,admin_notes,approval_status,eligibility_override,override_reason,created_by)
   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(workType,workId,work.lead_type,work.lead_id,work.customer_name,JSON.stringify(work.snapshot),work.work_amount_paise,work.completion_status,work.verified_payment_paise,work.payment_verified?1:0,total,String(req.body?.admin_notes||''),status,override?1:0,override?overrideReason:null,req.user.id);
  const id=Number(r.lastInsertRowid);
  const ins=db.prepare('INSERT INTO additional_incentive_allocations(additional_incentive_id,staff_user_id,additional_amount_paise,reason,approval_status) VALUES(?,?,?,?,?)');
  for(const a of allocations)ins.run(id,a.staff_user_id,a.amount_paise,a.reason,status==='Draft'?'Draft':'Pending Approval');
  additionalAudit(id,null,'created',null,{work_type:workType,work_id:workId,total_paise:total,allocations},override?overrideReason:'Additional incentive submitted',req.user);
  if(override)additionalAudit(id,null,'eligibility_override',null,{enabled:true},overrideReason,req.user);
  return id;
 });
 const id=tx();audit(req.user,'additional_incentive_created','additional_incentives',id);
 res.json({ok:true,id,approval_status:status,total_additional_paise:total});
});
app.post('/api/incentives/additional/:id/decision',auth,requireIncentiveAdmin,(req,res)=>{
 const id=Number(req.params.id),row=db.prepare('SELECT * FROM additional_incentives WHERE id=?').get(id);
 if(!row)return res.status(404).json({error:'Additional incentive not found.'});
 const status=String(req.body?.status||''),reason=String(req.body?.reason||'').trim();
 if(status==='Approved'&&isAdditionalIncentiveBeneficiary(req.user,id))return res.status(403).json({error:'You cannot approve your own incentive or beneficiary allocation. Another authorized Admin or Manager must approve it.'});
 if(!['Approved','On Hold','Rejected','Pending Approval','Cancelled'].includes(status))return res.status(400).json({error:'Invalid additional incentive decision.'});
 if(['On Hold','Rejected','Cancelled'].includes(status)&&!reason)return res.status(400).json({error:'A reason is required.'});
 if(['Paid','Partially Paid'].includes(row.approval_status))return res.status(409).json({error:'Paid records cannot be changed through this action.'});
 if(status==='Pending Approval'||status==='Approved'){
  const fresh=additionalWorkDetails(row.work_type,row.work_id);
  if(!row.eligibility_override&&(!fresh||!fresh.completed||!fresh.payment_verified))return res.status(409).json({error:'Current work completion and full payment checks do not pass.'});
 }
 const tx=db.transaction(()=>{
  if(status==='Approved'){
   const allocs=db.prepare('SELECT * FROM additional_incentive_allocations WHERE additional_incentive_id=?').all(id);
   if(!allocs.length)throw new Error('No staff allocations found.');
   db.prepare("UPDATE additional_incentives SET approval_status='Approved',approved_paise=total_additional_paise,approved_by=?,approved_at=CURRENT_TIMESTAMP,approval_notes=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(req.user.id,String(req.body?.notes||''),id);
   db.prepare("UPDATE additional_incentive_allocations SET approved_paise=additional_amount_paise,approval_status='Approved',updated_at=CURRENT_TIMESTAMP WHERE additional_incentive_id=?").run(id);
  }else{
   db.prepare('UPDATE additional_incentives SET approval_status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(status,id);
   db.prepare('UPDATE additional_incentive_allocations SET approval_status=?,updated_at=CURRENT_TIMESTAMP WHERE additional_incentive_id=?').run(status,id);
  }
  additionalAudit(id,null,'decision',row.approval_status,status,reason||req.body?.notes,req.user);
 });
 try{tx();audit(req.user,'additional_incentive_'+status.toLowerCase().replace(/ /g,'_'),'additional_incentives',id);res.json({ok:true});}
 catch(e){res.status(400).json({error:e.message});}
});
app.post('/api/incentives/additional/:id/payments',auth,requireIncentiveAdmin,(req,res)=>{
 const id=Number(req.params.id),allocationId=Number(req.body?.allocation_id),amount=paise(req.body?.amount);
 const date=String(req.body?.payment_date||''),method=String(req.body?.payment_method||'').trim();
 const a=db.prepare(`SELECT x.*,m.approval_status master_status FROM additional_incentive_allocations x JOIN additional_incentives m ON m.id=x.additional_incentive_id WHERE x.id=? AND x.additional_incentive_id=?`).get(allocationId,id);
 if(!a)return res.status(404).json({error:'Staff allocation not found.'});
 if(!['Approved','Partially Paid'].includes(a.master_status))return res.status(409).json({error:'Only approved additional incentive allocations can be paid.'});
 if(amount<=0||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!method)return res.status(400).json({error:'Enter a valid amount, payment date and method.'});
 if(a.paid_paise+amount>(a.approved_paise||0))return res.status(400).json({error:'Payment exceeds this staff member’s approved balance.'});
 const reference=String(req.body?.reference||'').trim();
 if(db.prepare(`SELECT id FROM additional_incentive_payments WHERE additional_incentive_id=? AND allocation_id=? AND amount_paise=? AND payment_date=? AND payment_method=? AND COALESCE(reference,'')=?`).get(id,allocationId,amount,date,method,reference))return res.status(409).json({error:'A payment with the same amount, date, method and reference is already recorded.'});
 const tx=db.transaction(()=>{
  db.prepare(`INSERT INTO additional_incentive_payments(additional_incentive_id,allocation_id,staff_user_id,amount_paise,payment_date,payment_method,reference,notes,recorded_by)
   VALUES(?,?,?,?,?,?,?,?,?)`).run(id,allocationId,a.staff_user_id,amount,date,method,String(req.body?.reference||''),String(req.body?.notes||''),req.user.id);
  db.prepare('UPDATE additional_incentive_allocations SET paid_paise=paid_paise+?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(amount,allocationId);
  const all=db.prepare('SELECT approved_paise,paid_paise FROM additional_incentive_allocations WHERE additional_incentive_id=?').all(id);
  const fully=all.every(x=>Number(x.paid_paise||0)>=Number(x.approved_paise||0));
  const any=all.some(x=>Number(x.paid_paise||0)>0);
  db.prepare('UPDATE additional_incentives SET approval_status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(fully?'Paid':any?'Partially Paid':'Approved',id);
  additionalAudit(id,a.staff_user_id,'payment_recorded',a.paid_paise,a.paid_paise+amount,req.body?.notes,req.user);
 });
 try{tx();audit(req.user,'additional_incentive_payment','additional_incentives',id);res.json({ok:true});}
 catch(e){res.status(400).json({error:e.message});}
});
app.get('/api/incentives/additional/:id/audit',auth,(req,res)=>{
 const id=Number(req.params.id);
 if((!isAdminAccount(req.user)||isDemoAccount(req.user))&&!db.prepare('SELECT 1 FROM additional_incentive_allocations WHERE additional_incentive_id=? AND staff_user_id=?').get(id,req.user.id))return res.status(403).json({error:'Permission denied'});
 const auditRows=isAdminAccount(req.user)&&!isDemoAccount(req.user)
  ?db.prepare('SELECT a.*,u.name performed_by_name FROM additional_incentive_audit a LEFT JOIN users u ON u.id=a.performed_by WHERE a.additional_incentive_id=? ORDER BY a.id DESC').all(id)
  :db.prepare('SELECT a.*,u.name performed_by_name FROM additional_incentive_audit a LEFT JOIN users u ON u.id=a.performed_by WHERE a.additional_incentive_id=? AND a.staff_user_id=? ORDER BY a.id DESC').all(id,req.user.id);
 res.json(auditRows);
});


app.get('/api/incentives/additional/reports',auth,(req,res)=>{
 if(!['admin','staff'].includes(req.user.role))return res.status(403).json({error:'Permission denied'});
 const month=Number(req.query.month),year=Number(req.query.year);
 if(!(month>=1&&month<=12&&year>=2020&&year<=2100))return res.status(400).json({error:'Valid month and year are required.'});
 const records=db.prepare(`SELECT m.*,x.staff_user_id,x.additional_amount_paise,x.approved_paise,x.paid_paise,x.reason,u.name staff_name
  FROM additional_incentives m JOIN additional_incentive_allocations x ON x.additional_incentive_id=m.id JOIN users u ON u.id=x.staff_user_id
  WHERE strftime('%m',m.created_at)=? AND strftime('%Y',m.created_at)=? ${isAdminAccount(req.user)&&!isDemoAccount(req.user)?'':'AND x.staff_user_id=?'} ORDER BY m.id DESC,u.name`).all(...(isAdminAccount(req.user)&&!isDemoAccount(req.user)?[String(month).padStart(2,'0'),String(year)]:[String(month).padStart(2,'0'),String(year),req.user.id]));
 const staffMap=new Map();
 for(const r of records){const x=staffMap.get(r.staff_user_id)||{staff_user_id:r.staff_user_id,staff_name:r.staff_name,calculated_paise:0,approved_paise:0,paid_paise:0,pending_paise:0};x.calculated_paise+=Number(r.additional_amount_paise||0);x.approved_paise+=Number(r.approved_paise||0);x.paid_paise+=Number(r.paid_paise||0);x.pending_paise+=Math.max(0,Number(r.approved_paise||0)-Number(r.paid_paise||0));staffMap.set(r.staff_user_id,x);}
 res.json({month,year,records,staff:[...staffMap.values()],totals:{calculated_paise:records.reduce((a,r)=>a+Number(r.additional_amount_paise||0),0),approved_paise:records.reduce((a,r)=>a+Number(r.approved_paise||0),0),paid_paise:records.reduce((a,r)=>a+Number(r.paid_paise||0),0),pending_paise:records.reduce((a,r)=>a+Math.max(0,Number(r.approved_paise||0)-Number(r.paid_paise||0),0),0)}});
});

// Local HTTPS is opt-in so production hosting (Render/reverse proxies) keeps its existing HTTP startup.
if (process.argv.includes('--https')) {
  const keyPath = process.env.HTTPS_KEY_PATH || path.join(__dirname, 'localhost-key.pem');
  const certPath = process.env.HTTPS_CERT_PATH || path.join(__dirname, 'localhost.pem');

  try {
    const httpsOptions = {
      key: fs.readFileSync(keyPath),
      cert: fs.readFileSync(certPath)
    };
    https.createServer(httpsOptions, app).listen(PORT, () => {
      console.log(`SaharaFlow running at https://localhost:${PORT}`);
    });
  } catch (error) {
    console.error('\nHTTPS startup failed. Could not read the local TLS certificate files.');
    console.error(`Private key: ${keyPath}`);
    console.error(`Certificate: ${certPath}`);
    console.error('Generate them with mkcert, rename them to localhost-key.pem and localhost.pem, and place them in the project root.');
    console.error(error.message);
    process.exit(1);
  }
} else {
  app.listen(PORT, () => console.log(`SaharaFlow running at http://localhost:${PORT}`));
}
