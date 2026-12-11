// SQLite über das eingebaute node:sqlite – keine externen Abhängigkeiten
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';

let db;
const cache = new Map();

const MIGRATIONS = [
  // 1: Grundschema
  `
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  CREATE TABLE clients (
    id INTEGER PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    sender TEXT NOT NULL DEFAULT '{}',          -- Absenderadresse (JSON)
    return_address TEXT NOT NULL DEFAULT '{}',  -- abweichende Retourenadresse (JSON)
    settings TEXT NOT NULL DEFAULT '{}',
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL DEFAULT '',
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin','versand','leser')),
    client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
    station_id INTEGER,
    must_change_password INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_login TEXT
  );

  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at TEXT NOT NULL,
    ip TEXT, user_agent TEXT
  );

  CREATE TABLE api_keys (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    prefix TEXT NOT NULL,
    key_hash TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL DEFAULT 'versand' CHECK (role IN ('admin','versand','leser')),
    client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
    station_id INTEGER,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_used TEXT
  );

  CREATE TABLE carrier_accounts (
    id INTEGER PRIMARY KEY,
    client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    carrier TEXT NOT NULL,
    name TEXT NOT NULL,
    mode TEXT NOT NULL DEFAULT 'simulation' CHECK (mode IN ('simulation','sandbox','production')),
    config TEXT NOT NULL DEFAULT '{}',
    secrets TEXT,                                -- verschlüsselt
    auto_close_time TEXT,                        -- HH:MM für automatischen Tagesabschluss
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE print_agents (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    prefix TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    hostname TEXT, version TEXT,
    last_seen TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE printers (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    driver TEXT NOT NULL CHECK (driver IN ('raw-tcp','command','browser','zebra-browser-print','agent','file')),
    language TEXT NOT NULL DEFAULT 'ZPL' CHECK (language IN ('ZPL','PDF')),
    dpi INTEGER NOT NULL DEFAULT 203,
    config TEXT NOT NULL DEFAULT '{}',
    agent_id INTEGER REFERENCES print_agents(id) ON DELETE SET NULL,
    last_status TEXT, last_error TEXT, last_used TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE stations (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
    label_printer_id INTEGER REFERENCES printers(id) ON DELETE SET NULL,
    document_printer_id INTEGER REFERENCES printers(id) ON DELETE SET NULL,
    settings TEXT NOT NULL DEFAULT '{}',
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE addresses (
    id INTEGER PRIMARY KEY,
    client_id INTEGER REFERENCES clients(id) ON DELETE CASCADE,
    type TEXT NOT NULL DEFAULT 'customer' CHECK (type IN ('customer','cover')),
    customer_no TEXT,
    name1 TEXT NOT NULL, name2 TEXT, name3 TEXT,
    street TEXT, house_no TEXT, address_extra TEXT,
    postal_code TEXT, city TEXT, state TEXT, country TEXT NOT NULL DEFAULT 'DE',
    contact TEXT, phone TEXT, email TEXT,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_addresses_search ON addresses(name1, postal_code, customer_no);

  CREATE TABLE orders (
    id INTEGER PRIMARY KEY,
    client_id INTEGER REFERENCES clients(id) ON DELETE CASCADE,
    reference TEXT NOT NULL,
    data TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','shipped','cancelled')),
    source TEXT,
    shipment_id INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    shipped_at TEXT,
    UNIQUE (client_id, reference)
  );

  CREATE TABLE day_closes (
    id INTEGER PRIMARY KEY,
    carrier_account_id INTEGER NOT NULL REFERENCES carrier_accounts(id) ON DELETE CASCADE,
    carrier TEXT NOT NULL,
    close_date TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('ok','error','partial')),
    shipment_count INTEGER NOT NULL DEFAULT 0,
    parcel_count INTEGER NOT NULL DEFAULT 0,
    total_weight REAL NOT NULL DEFAULT 0,
    carrier_ref TEXT,
    message TEXT,
    automatic INTEGER NOT NULL DEFAULT 0,
    created_by TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE loads (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    carrier TEXT NOT NULL,
    client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
    load_date TEXT NOT NULL,
    plate TEXT,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
    notes TEXT,
    created_by TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    closed_at TEXT
  );

  CREATE TABLE shipments (
    id INTEGER PRIMARY KEY,
    client_id INTEGER NOT NULL REFERENCES clients(id),
    carrier_account_id INTEGER REFERENCES carrier_accounts(id) ON DELETE SET NULL,
    carrier TEXT NOT NULL,
    product TEXT NOT NULL,
    mode TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('created','cancelled','closed','error')),
    reference TEXT, reference2 TEXT,
    ship_date TEXT NOT NULL,
    consignee TEXT NOT NULL,
    shipper TEXT NOT NULL,
    cover_address TEXT,
    services TEXT NOT NULL DEFAULT '{}',
    customs TEXT,
    dangerous_goods TEXT,
    parcel_count INTEGER NOT NULL DEFAULT 1,
    total_weight REAL NOT NULL DEFAULT 0,
    name1 TEXT, postal_code TEXT, city TEXT, country TEXT,
    cost REAL, currency TEXT DEFAULT 'EUR',
    tracking_numbers TEXT,
    return_tracking_number TEXT,
    carrier_data TEXT,
    label_format TEXT,
    error TEXT,
    order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL,
    day_close_id INTEGER REFERENCES day_closes(id) ON DELETE SET NULL,
    station_id INTEGER, created_by TEXT,
    source TEXT NOT NULL DEFAULT 'dialog',
    notified_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    cancelled_at TEXT, closed_at TEXT
  );
  CREATE INDEX idx_shipments_created ON shipments(created_at);
  CREATE INDEX idx_shipments_status ON shipments(status, carrier_account_id);
  CREATE INDEX idx_shipments_ref ON shipments(reference);
  CREATE INDEX idx_shipments_tracking ON shipments(tracking_numbers);

  CREATE TABLE parcels (
    id INTEGER PRIMARY KEY,
    shipment_id INTEGER NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    tracking_number TEXT,
    weight REAL NOT NULL,
    length REAL, width REAL, height REAL,
    reference TEXT, content TEXT,
    routing_code TEXT,
    carrier_data TEXT,
    load_id INTEGER REFERENCES loads(id) ON DELETE SET NULL,
    loaded_at TEXT
  );
  CREATE INDEX idx_parcels_tracking ON parcels(tracking_number);
  CREATE INDEX idx_parcels_shipment ON parcels(shipment_id);

  CREATE TABLE documents (
    id INTEGER PRIMARY KEY,
    shipment_id INTEGER REFERENCES shipments(id) ON DELETE CASCADE,
    parcel_id INTEGER REFERENCES parcels(id) ON DELETE CASCADE,
    day_close_id INTEGER REFERENCES day_closes(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,      -- label, return_label, customs, cod, manifest, list, dg_list
    format TEXT NOT NULL,    -- PDF, ZPL, PNG
    data BLOB NOT NULL,
    size INTEGER NOT NULL,
    meta TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_documents_shipment ON documents(shipment_id);

  CREATE TABLE print_jobs (
    id INTEGER PRIMARY KEY,
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    printer_id INTEGER REFERENCES printers(id) ON DELETE SET NULL,
    station_id INTEGER,
    status TEXT NOT NULL CHECK (status IN ('queued','sending','done','error','client')),
    copies INTEGER NOT NULL DEFAULT 1,
    attempts INTEGER NOT NULL DEFAULT 0,
    error TEXT,
    created_by TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_print_jobs_status ON print_jobs(status, printer_id);

  CREATE TABLE rate_tables (
    id INTEGER PRIMARY KEY,
    carrier TEXT NOT NULL,
    product TEXT NOT NULL,
    name TEXT NOT NULL,
    zones TEXT NOT NULL DEFAULT '[]',
    prices TEXT NOT NULL DEFAULT '[]',
    surcharges TEXT NOT NULL DEFAULT '{}',
    currency TEXT NOT NULL DEFAULT 'EUR',
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE app_log (
    id INTEGER PRIMARY KEY,
    ts TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    level TEXT NOT NULL,
    category TEXT NOT NULL,
    message TEXT NOT NULL,
    context TEXT,
    username TEXT
  );
  CREATE INDEX idx_app_log_ts ON app_log(ts);

  CREATE TABLE comm_log (
    id INTEGER PRIMARY KEY,
    ts TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    carrier TEXT NOT NULL,
    account_id INTEGER,
    shipment_id INTEGER,
    operation TEXT NOT NULL,
    method TEXT, url TEXT,
    status INTEGER,
    duration_ms INTEGER,
    request TEXT, response TEXT,
    error TEXT
  );
  CREATE INDEX idx_comm_log_ts ON comm_log(ts);

  CREATE TABLE audit_log (
    id INTEGER PRIMARY KEY,
    ts TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    username TEXT,
    action TEXT NOT NULL,
    entity TEXT, entity_id TEXT,
    details TEXT,
    ip TEXT
  );
  CREATE INDEX idx_audit_log_ts ON audit_log(ts);
  `,
  // 2: Notbetrieb (gepufferte Sendungen), Nummernkreise, DPD-Routendatenbank, Datenübertragungen
  `
  CREATE TABLE shipments_new (
    id INTEGER PRIMARY KEY,
    client_id INTEGER NOT NULL REFERENCES clients(id),
    carrier_account_id INTEGER REFERENCES carrier_accounts(id) ON DELETE SET NULL,
    carrier TEXT NOT NULL,
    product TEXT NOT NULL,
    mode TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('created','queued','cancelled','closed','error')),
    reference TEXT, reference2 TEXT,
    ship_date TEXT NOT NULL,
    consignee TEXT NOT NULL,
    shipper TEXT NOT NULL,
    cover_address TEXT,
    services TEXT NOT NULL DEFAULT '{}',
    customs TEXT,
    dangerous_goods TEXT,
    parcel_count INTEGER NOT NULL DEFAULT 1,
    total_weight REAL NOT NULL DEFAULT 0,
    name1 TEXT, postal_code TEXT, city TEXT, country TEXT,
    cost REAL, currency TEXT DEFAULT 'EUR',
    tracking_numbers TEXT,
    return_tracking_number TEXT,
    carrier_data TEXT,
    label_format TEXT,
    error TEXT,
    order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL,
    day_close_id INTEGER REFERENCES day_closes(id) ON DELETE SET NULL,
    station_id INTEGER, created_by TEXT,
    source TEXT NOT NULL DEFAULT 'dialog',
    notified_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    cancelled_at TEXT, closed_at TEXT,
    pending TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt TEXT,
    connection TEXT NOT NULL DEFAULT 'online'
  );
  INSERT INTO shipments_new (id, client_id, carrier_account_id, carrier, product, mode, status, reference, reference2, ship_date, consignee, shipper, cover_address, services, customs, dangerous_goods, parcel_count, total_weight, name1, postal_code, city, country, cost, currency, tracking_numbers, return_tracking_number, carrier_data, label_format, error, order_id, day_close_id, station_id, created_by, source, notified_at, created_at, cancelled_at, closed_at)
    SELECT id, client_id, carrier_account_id, carrier, product, mode, status, reference, reference2, ship_date, consignee, shipper, cover_address, services, customs, dangerous_goods, parcel_count, total_weight, name1, postal_code, city, country, cost, currency, tracking_numbers, return_tracking_number, carrier_data, label_format, error, order_id, day_close_id, station_id, created_by, source, notified_at, created_at, cancelled_at, closed_at FROM shipments;
  DROP TABLE shipments;
  ALTER TABLE shipments_new RENAME TO shipments;
  CREATE INDEX idx_shipments_created ON shipments(created_at);
  CREATE INDEX idx_shipments_status ON shipments(status, carrier_account_id);
  CREATE INDEX idx_shipments_ref ON shipments(reference);
  CREATE INDEX idx_shipments_tracking ON shipments(tracking_numbers);

  CREATE TABLE number_ranges (
    id INTEGER PRIMARY KEY,
    carrier_account_id INTEGER NOT NULL REFERENCES carrier_accounts(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    prefix TEXT NOT NULL DEFAULT '',
    range_start INTEGER NOT NULL,
    range_end INTEGER NOT NULL,
    next_value INTEGER NOT NULL,
    digits INTEGER NOT NULL,
    warn_remaining INTEGER NOT NULL DEFAULT 1000,
    active INTEGER NOT NULL DEFAULT 1,
    warned_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE dpd_routes (
    id INTEGER PRIMARY KEY,
    country TEXT NOT NULL, begin_pc TEXT, end_pc TEXT, services TEXT, places TEXT, sending_date TEXT,
    o_sort TEXT, d_depot TEXT, grouping_priority TEXT, d_sort TEXT, barcode_id INTEGER
  );
  CREATE INDEX idx_dpd_routes_country ON dpd_routes(country);
  CREATE TABLE dpd_services (code TEXT PRIMARY KEY, text TEXT, mark TEXT, elements TEXT);
  CREATE TABLE dpd_countries (num TEXT PRIMARY KEY, a2 TEXT, a3 TEXT, languages TEXT, no_postcode INTEGER);
  CREATE TABLE dpd_depots (depot TEXT PRIMARY KEY, iata TEXT, groups TEXT, name1 TEXT, name2 TEXT, address1 TEXT, address2 TEXT, postcode TEXT, city TEXT, country TEXT, phone TEXT, fax TEXT, mail TEXT, web TEXT);

  CREATE TABLE transfers (
    id INTEGER PRIMARY KEY,
    carrier_account_id INTEGER REFERENCES carrier_accounts(id) ON DELETE SET NULL,
    day_close_id INTEGER REFERENCES day_closes(id) ON DELETE SET NULL,
    carrier TEXT NOT NULL,
    filename TEXT NOT NULL,
    content BLOB NOT NULL,
    semaphore INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL CHECK (status IN ('pending','sent','error')),
    message TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    sent_at TEXT
  );
  `,
  // 3: Sendungsstatus/Zustellnachweis (POD), Frachtkostenprüfung (FCC), Schnittstellen (Datenbank, Hotfolder)
  `
  ALTER TABLE shipments ADD COLUMN delivery_status TEXT;
  ALTER TABLE shipments ADD COLUMN delivered_at TEXT;
  ALTER TABLE shipments ADD COLUMN delivered_to TEXT;
  ALTER TABLE shipments ADD COLUMN last_event TEXT;
  ALTER TABLE shipments ADD COLUMN tracking_checked_at TEXT;
  ALTER TABLE shipments ADD COLUMN tracking_next_at TEXT;
  ALTER TABLE shipments ADD COLUMN cost_detail TEXT;
  ALTER TABLE shipments ADD COLUMN invoiced_cost REAL;
  CREATE INDEX idx_shipments_tracking_due ON shipments(tracking_next_at);
  CREATE INDEX idx_shipments_delivery ON shipments(delivery_status);

  CREATE TABLE tracking_events (
    id INTEGER PRIMARY KEY,
    shipment_id INTEGER NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
    tracking_number TEXT NOT NULL,
    ts TEXT NOT NULL,
    code TEXT,
    status TEXT,
    text TEXT,
    location TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (shipment_id, tracking_number, ts, code)
  );
  CREATE INDEX idx_tracking_events_shipment ON tracking_events(shipment_id, ts);

  CREATE TABLE freight_invoices (
    id INTEGER PRIMARY KEY,
    carrier TEXT NOT NULL,
    carrier_account_id INTEGER REFERENCES carrier_accounts(id) ON DELETE SET NULL,
    invoice_no TEXT,
    invoice_date TEXT,
    period_from TEXT, period_to TEXT,
    filename TEXT,
    line_count INTEGER NOT NULL DEFAULT 0,
    total REAL NOT NULL DEFAULT 0,
    calculated REAL NOT NULL DEFAULT 0,
    deviation_count INTEGER NOT NULL DEFAULT 0,
    unknown_count INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','checked','approved','disputed')),
    note TEXT,
    created_by TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE freight_invoice_lines (
    id INTEGER PRIMARY KEY,
    invoice_id INTEGER NOT NULL REFERENCES freight_invoices(id) ON DELETE CASCADE,
    line_no INTEGER NOT NULL,
    tracking_number TEXT,
    shipment_id INTEGER REFERENCES shipments(id) ON DELETE SET NULL,
    ship_date TEXT,
    weight REAL,
    description TEXT,
    amount REAL NOT NULL DEFAULT 0,
    calculated REAL,
    difference REAL,
    result TEXT NOT NULL CHECK (result IN ('ok','deviation','unknown','duplicate','cancelled','info')),
    note TEXT
  );
  CREATE INDEX idx_invoice_lines_invoice ON freight_invoice_lines(invoice_id);
  CREATE INDEX idx_invoice_lines_tracking ON freight_invoice_lines(tracking_number);

  CREATE TABLE interfaces (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('database','hotfolder')),
    name TEXT NOT NULL,
    config TEXT NOT NULL DEFAULT '{}',
    secrets TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    last_run TEXT, last_status TEXT, last_message TEXT,
    processed_count INTEGER NOT NULL DEFAULT 0,
    error_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT
  );
  CREATE TABLE interface_log (
    id INTEGER PRIMARY KEY,
    interface_id INTEGER NOT NULL REFERENCES interfaces(id) ON DELETE CASCADE,
    ts TEXT NOT NULL DEFAULT (datetime('now')),
    level TEXT NOT NULL,
    ref TEXT,
    shipment_id INTEGER,
    message TEXT NOT NULL
  );
  CREATE INDEX idx_interface_log ON interface_log(interface_id, id);
  `,
  // 4: Preislisten mit Gültigkeit/Konto/Mandant und Zuschlagsregeln, Warnungen, SFTP-Übertragung
  `
  ALTER TABLE rate_tables ADD COLUMN account_id INTEGER REFERENCES carrier_accounts(id) ON DELETE SET NULL;
  ALTER TABLE rate_tables ADD COLUMN client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL;
  ALTER TABLE rate_tables ADD COLUMN valid_from TEXT;
  ALTER TABLE rate_tables ADD COLUMN valid_to TEXT;
  ALTER TABLE rate_tables ADD COLUMN options TEXT;
  ALTER TABLE rate_tables ADD COLUMN rules TEXT;
  ALTER TABLE rate_tables ADD COLUMN note TEXT;
  ALTER TABLE rate_tables ADD COLUMN updated_by TEXT;
  CREATE INDEX idx_rate_tables_lookup ON rate_tables(carrier, product);

  CREATE TABLE alerts (
    id INTEGER PRIMARY KEY,
    key TEXT NOT NULL UNIQUE,
    level TEXT NOT NULL DEFAULT 'warn' CHECK (level IN ('info','warn','error')),
    title TEXT NOT NULL,
    message TEXT,
    link TEXT,
    count INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    resolved_at TEXT,
    mailed_at TEXT
  );

  ALTER TABLE transfers ADD COLUMN next_attempt_at TEXT;
  ALTER TABLE transfers ADD COLUMN target TEXT;
  `,
  // 5: Status „zuletzt erfolgreich“ für Drucker und Frachtführer-Konten (Test oder echter Betrieb)
  `
  ALTER TABLE printers ADD COLUMN last_ok_at TEXT;
  UPDATE printers SET last_ok_at = last_used WHERE last_status = 'ok';
  ALTER TABLE carrier_accounts ADD COLUMN last_ok_at TEXT;
  ALTER TABLE carrier_accounts ADD COLUMN last_error_at TEXT;
  ALTER TABLE carrier_accounts ADD COLUMN last_error TEXT;
  ALTER TABLE carrier_accounts ADD COLUMN last_check TEXT;
  ALTER TABLE carrier_accounts ADD COLUMN transfer_check TEXT;

  -- Schnittstellenart „lookup“: Auftrag beim Scannen der Referenz im ERP abfragen
  CREATE TABLE interfaces_new (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('database','hotfolder','lookup')),
    name TEXT NOT NULL,
    config TEXT NOT NULL DEFAULT '{}',
    secrets TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    last_run TEXT, last_status TEXT, last_message TEXT,
    processed_count INTEGER NOT NULL DEFAULT 0,
    error_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT
  );
  INSERT INTO interfaces_new SELECT * FROM interfaces;
  DROP TABLE interfaces;
  ALTER TABLE interfaces_new RENAME TO interfaces;
  `,
  // 6: DPD GeoRouting (neues Format seit 2023: CUSTOMERROUTE, CUSTOMERR3OSORT, SOCODE, BUSINESSUNIT …)
  `
  ALTER TABLE dpd_depots ADD COLUMN depot_str TEXT;
  ALTER TABLE dpd_depots ADD COLUMN bu TEXT;
  CREATE TABLE dpd_geo_routes (
    id INTEGER PRIMARY KEY, bu TEXT, country TEXT NOT NULL, trade_status TEXT, begin_pc TEXT, end_pc TEXT,
    socodes TEXT, soascodes TEXT, priority INTEGER, d_depot TEXT, s_sort TEXT, partner TEXT, d_sort TEXT,
    wide INTEGER NOT NULL DEFAULT 0   -- 1 = breiter oder nicht numerischer PLZ-Bereich (wird gesondert gesucht)
  );
  CREATE INDEX idx_dpd_geo_routes ON dpd_geo_routes(country, wide, begin_pc, end_pc);
  CREATE TABLE dpd_geo_osort (
    id INTEGER PRIMARY KEY, places TEXT, country TEXT, d_depot TEXT, begin_pc TEXT, end_pc TEXT,
    socodes TEXT, soascodes TEXT, priority INTEGER, o_sort TEXT
  );
  CREATE INDEX idx_dpd_geo_osort ON dpd_geo_osort(country, d_depot);
  CREATE TABLE dpd_bu (code TEXT PRIMARY KEY, alpha TEXT, name TEXT, country TEXT);
  CREATE TABLE dpd_network (country TEXT, bu TEXT, code TEXT, name TEXT);
  `,
  // 7: KI-Zugänge (MCP) – eigene Zugangsdaten mit Rechten je Zugang
  `
  CREATE TABLE mcp_clients (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    prefix TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    permissions TEXT NOT NULL DEFAULT '["lesen"]',
    client_id INTEGER REFERENCES clients(id),
    allow_ips TEXT,
    expires_at TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    last_used TEXT, last_ip TEXT, last_tool TEXT,
    calls INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_by TEXT
  );
  `,
];

function norm(v) {
  if (v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v !== null && typeof v === 'object' && !(v instanceof Uint8Array)) return JSON.stringify(v);
  return v;
}

function normParams(params) {
  if (params.length === 1 && params[0] && typeof params[0] === 'object' && !(params[0] instanceof Uint8Array) && !Array.isArray(params[0])) {
    const o = {};
    for (const [k, v] of Object.entries(params[0])) o[k] = norm(v);
    return [o];
  }
  return params.map(norm);
}

function stmt(sql) {
  let s = cache.get(sql);
  if (!s) { s = db.prepare(sql); cache.set(sql, s); }
  return s;
}

export function open(file = config.dbFile) {
  db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');
  migrate();
  return db;
}

export function close() { cache.clear(); db?.close(); db = null; }

function migrate() {
  const current = db.prepare('PRAGMA user_version').get().user_version;
  if (current >= MIGRATIONS.length) return;
  // Tabellen-Umbauten brauchen ausgeschaltete Fremdschlüssel (außerhalb der Transaktion)
  db.exec('PRAGMA foreign_keys = OFF');
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[v]);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); db.exec('PRAGMA foreign_keys = ON'); throw e; }
  }
  db.exec('PRAGMA foreign_keys = ON');
  const bad = db.prepare('PRAGMA foreign_key_check').all();
  if (bad.length) throw new Error(`Fremdschlüssel nach Migration verletzt: ${JSON.stringify(bad.slice(0, 3))}`);
}

export const q = {
  all: (sql, ...p) => stmt(sql).all(...normParams(p)),
  get: (sql, ...p) => stmt(sql).get(...normParams(p)),
  run: (sql, ...p) => stmt(sql).run(...normParams(p)),
  exec: (sql) => db.exec(sql),
  insert(table, row) {
    const keys = Object.keys(row);
    const sql = `INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(k => ':' + k).join(',')})`;
    return Number(stmt(sql).run(...normParams([row])).lastInsertRowid);
  },
  update(table, id, row) {
    const keys = Object.keys(row);
    if (!keys.length) return 0;
    const sql = `UPDATE ${table} SET ${keys.map(k => `${k} = :${k}`).join(', ')} WHERE id = :__id`;
    return stmt(sql).run(...normParams([{ ...row, __id: id }])).changes;
  },
};

let txDepth = 0;
export function tx(fn) {
  if (txDepth > 0) return fn();
  db.exec('BEGIN IMMEDIATE');
  txDepth++;
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally { txDepth--; }
}

export function json(v, def = null) {
  if (v === null || v === undefined || v === '') return def;
  try { return JSON.parse(v); } catch { return def; }
}

export function getSetting(key, def = null) {
  const r = q.get('SELECT value FROM settings WHERE key = ?', key);
  return r ? json(r.value, def) : def;
}

export function setSetting(key, value) {
  q.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
}

export function backup(target) {
  db.exec(`VACUUM INTO '${String(target).replace(/'/g, "''")}'`);
}
