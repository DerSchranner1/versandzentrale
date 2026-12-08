// Datenbanktreiber für die Datenbank-Schnittstelle.
// SQLite ist eingebaut (node:sqlite). PostgreSQL, MySQL/MariaDB und Microsoft SQL Server brauchen das jeweilige
// npm-Paket im Programmordner:  npm install pg  |  npm install mysql2  |  npm install mssql
import { DatabaseSync } from 'node:sqlite';

export const DRIVERS = {
  sqlite: { label: 'SQLite (Datei)', pkg: null },
  postgres: { label: 'PostgreSQL', pkg: 'pg', port: 5432 },
  mysql: { label: 'MySQL / MariaDB', pkg: 'mysql2', port: 3306 },
  mssql: { label: 'Microsoft SQL Server', pkg: 'mssql', port: 1433 },
};

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Bezeichner (Tabelle/Spalte, optional schema.tabelle) prüfen und quoten – schützt vor SQL-Injection über die Konfiguration */
export function quoteIdent(driver, name) {
  const parts = String(name || '').split('.');
  if (!parts.length || parts.length > 2 || !parts.every(p => IDENT.test(p))) throw new Error(`Ungültiger Tabellen-/Spaltenname „${name}“ (erlaubt: Buchstaben, Ziffern, _)`);
  const q = driver === 'mysql' ? (p) => `\`${p}\`` : driver === 'mssql' ? (p) => `[${p}]` : (p) => `"${p}"`;
  return parts.map(q).join('.');
}

export function placeholder(driver, i) {
  return driver === 'postgres' ? `$${i}` : driver === 'mssql' ? `@p${i}` : '?';
}

export function limitSelect(driver, cols, from, where, order, n) {
  return driver === 'mssql'
    ? `SELECT TOP ${Number(n)} ${cols} FROM ${from} WHERE ${where} ORDER BY ${order}`
    : `SELECT ${cols} FROM ${from} WHERE ${where} ORDER BY ${order} LIMIT ${Number(n)}`;
}

async function load(pkg) {
  try { return await import(pkg); }
  catch (e) {
    if (e.code === 'ERR_MODULE_NOT_FOUND' || /Cannot find (package|module)/.test(e.message)) throw new Error(`Datenbanktreiber fehlt – im Programmordner „npm install ${pkg}“ ausführen und den Dienst neu starten`);
    throw e;
  }
}

const plain = (v) => (v instanceof Date ? v.toISOString() : typeof v === 'bigint' ? Number(v) : v);
const plainRow = (r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, plain(v)]));

/**
 * Verbindung öffnen. cfg: { driver, file, host, port, database, user, ssl, encrypt, trustServerCertificate }, password separat.
 * Liefert { driver, query(sql, params) → rows, exec(sql, params) → Anzahl geänderter Zeilen, close() }
 */
export async function connect(cfg, password) {
  const driver = cfg.driver;
  if (driver === 'sqlite') {
    if (!cfg.file) throw new Error('SQLite: Dateipfad fehlt');
    const db = new DatabaseSync(cfg.file);
    db.exec('PRAGMA busy_timeout = 5000');
    return {
      driver,
      async query(sql, params = []) { return db.prepare(sql).all(...params.map(v => v ?? null)).map(r => ({ ...r })); },
      async exec(sql, params = []) { return Number(db.prepare(sql).run(...params.map(v => v ?? null)).changes); },
      async close() { db.close(); },
    };
  }
  if (driver === 'postgres') {
    const pg = (await load('pg')).default;
    const client = new pg.Client({ host: cfg.host, port: Number(cfg.port) || 5432, database: cfg.database, user: cfg.user, password, ssl: cfg.ssl ? { rejectUnauthorized: !cfg.trustServerCertificate } : undefined, connectionTimeoutMillis: 10_000 });
    await client.connect();
    return {
      driver,
      async query(sql, params = []) { return (await client.query(sql, params)).rows.map(plainRow); },
      async exec(sql, params = []) { return (await client.query(sql, params)).rowCount; },
      async close() { await client.end(); },
    };
  }
  if (driver === 'mysql') {
    const mysql = await load('mysql2/promise');
    const conn = await (mysql.default || mysql).createConnection({ host: cfg.host, port: Number(cfg.port) || 3306, database: cfg.database, user: cfg.user, password, connectTimeout: 10_000, ssl: cfg.ssl ? { rejectUnauthorized: !cfg.trustServerCertificate } : undefined });
    return {
      driver,
      async query(sql, params = []) { const [rows] = await conn.execute(sql, params); return rows.map(plainRow); },
      async exec(sql, params = []) { const [res] = await conn.execute(sql, params); return res.affectedRows; },
      async close() { await conn.end(); },
    };
  }
  if (driver === 'mssql') {
    const m = await load('mssql');
    const mssql = m.default || m;
    const pool = await new mssql.ConnectionPool({ server: cfg.host, port: Number(cfg.port) || 1433, database: cfg.database, user: cfg.user, password,
      options: { encrypt: cfg.encrypt !== false, trustServerCertificate: !!cfg.trustServerCertificate }, connectionTimeout: 10_000 }).connect();
    const request = (params) => { const r = pool.request(); params.forEach((v, i) => r.input(`p${i + 1}`, v ?? null)); return r; };
    return {
      driver,
      async query(sql, params = []) { return (await request(params).query(sql)).recordset.map(plainRow); },
      async exec(sql, params = []) { return (await request(params).query(sql)).rowsAffected?.[0] ?? 0; },
      async close() { await pool.close(); },
    };
  }
  throw new Error(`Unbekannter Datenbanktreiber ${driver}`);
}

/** Vorlage für die Schnittstellentabelle je Datenbank */
export function tableTemplate(driver, table = 'vz_versandauftraege') {
  const t = quoteIdent(driver, table);
  const id = { sqlite: 'INTEGER PRIMARY KEY AUTOINCREMENT', postgres: 'SERIAL PRIMARY KEY', mysql: 'INT AUTO_INCREMENT PRIMARY KEY', mssql: 'INT IDENTITY(1,1) PRIMARY KEY' }[driver];
  const txt = (n) => (driver === 'mssql' ? `NVARCHAR(${n})` : `VARCHAR(${n})`);
  const dec = 'DECIMAL(10,3)';
  const ts = { sqlite: 'TEXT', postgres: 'TIMESTAMP', mysql: 'DATETIME', mssql: 'DATETIME2' }[driver];
  const big = { sqlite: 'TEXT', postgres: 'TEXT', mysql: 'MEDIUMTEXT', mssql: 'NVARCHAR(MAX)' }[driver];
  return `CREATE TABLE ${t} (
  id ${id},
  status ${txt(20)} NOT NULL DEFAULT 'NEU',      -- NEU → IN_ARBEIT → ERLEDIGT / FEHLER
  referenz ${txt(50)},                            -- Lieferschein-/Auftragsnummer
  frachtfuehrer ${txt(10)},                       -- dhl, gls, dpd (leer = günstigster)
  produkt ${txt(20)},                             -- z. B. V01PAK, PARCEL, CL
  name1 ${txt(80)} NOT NULL, name2 ${txt(80)}, name3 ${txt(80)},
  strasse ${txt(80)}, hausnummer ${txt(15)}, adresszusatz ${txt(80)},
  plz ${txt(12)} NOT NULL, ort ${txt(60)} NOT NULL, land ${txt(2)} NOT NULL DEFAULT 'DE',
  email ${txt(100)}, telefon ${txt(40)}, ansprechpartner ${txt(60)},
  gewicht ${dec} NOT NULL, anzahl INT DEFAULT 1, laenge ${dec}, breite ${dec}, hoehe ${dec}, inhalt ${txt(80)},
  nachnahme ${dec}, versicherung ${dec}, services ${txt(500)},  -- services als JSON, z. B. {"preferredNeighbour":"Huber"}
  -- Rückmeldung der versandzentrale:
  sendungsnummer ${txt(200)}, vz_sendung_id INT, frachtkosten ${dec}, fehlertext ${txt(1000)}, verarbeitet_am ${ts}, etikett ${big}
);`;
}
