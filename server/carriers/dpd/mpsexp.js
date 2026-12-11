// DPD-Sendungsdaten im Format MPSEXPDATA 1.30 (Offline-Betrieb: Etiketten selbst drucken, Daten per Datei an das Depot).
// Aufbau: Kopfzeilen (#FILE, #ENCODING, #INTERFACEVERSION), je Satzart eine #DEF-Zeile, Datensätze, #END.
// Zeichensatz ISO-8859-1, Felder durch Semikolon getrennt, Gewichte in Gramm (auf 10 g gerundet), Beträge in Cent.

export const DEF = {
  HEADER: ['MPSID', 'MPSCOMP', 'MPSCOMPLBL', 'MPSCREF1', 'MPSCREF2', 'MPSCREF3', 'MPSCREF4', 'MPSCOUNT', 'MPSVOLUME', 'MPSWEIGHT', 'SDEPOT', 'SCUSTID', 'SCUSTSUBID', 'DELISUSR',
    'SNAME1', 'SNAME2', 'SSTREET', 'SHOUSENO', 'SCOUNTRYN', 'SPOSTAL', 'SCITY', 'SCONTACT', 'SPHONE', 'SMOBILE', 'SFAX', 'SEMAIL', 'SCOMMENT', 'SILN',
    'CDATE', 'CTIME', 'CUSER', 'HARDWARE', 'RDEPOT', 'ESORT', 'OSORT', 'RCUSTID', 'RNAME1', 'RNAME2', 'RSTREET', 'RHOUSENO', 'RCOUNTRYN', 'RSTATE', 'RPOSTAL', 'RCITY',
    'RCONTACT', 'RPHONE', 'RMOBILE', 'RFAX', 'REMAIL', 'RCOMMENT', 'RILN', 'MPSSERVICE', 'MPSSDATE', 'MPSSTIME', 'LATEPICKUP', 'UMVER', 'UMVERREF', 'PODMAN', 'ROUTINGPLANVERSION', 'ROUTINGPLACE'],
  PARCEL: ['MPSID', 'PARCELNO', 'CREF1', 'CREF2', 'CREF3', 'CREF4', 'DELISUSR', 'SERVICE', 'VOLUME', 'WEIGHT', 'HINSURE', 'HINSAMOUNT', 'HINSCURRENCY', 'HINSCONTENT', 'HAZLQ'],
  COD: ['MPSID', 'PARCELNO', 'NAMOUNT', 'NCURR', 'NINKASSO', 'NPURPOSE', 'SBKCODE', 'SBKNAME', 'SACCOUNT', 'SACCNAME', 'IBAN', 'BIC'],
  MSG: ['MPSID', 'MSGTYPE1', 'MSGVALUE1', 'MSGRULE1', 'MSGLANG1', 'MSGTYPE2', 'MSGVALUE2', 'MSGRULE2', 'MSGLANG2', 'MSGTYPE3', 'MSGVALUE3', 'MSGRULE3', 'MSGLANG3',
    'MSGTYPE4', 'MSGVALUE4', 'MSGRULE4', 'MSGLANG4', 'MSGTYPE5', 'MSGVALUE5', 'MSGRULE5', 'MSGLANG5'],
};

const clean = (v, max) => {
  const s = String(v ?? '').replace(/[;\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  return max ? s.slice(0, max) : s;
};
const grams10 = (kg) => Math.max(10, Math.round((Number(kg) || 0) * 100) * 10);
const cents = (eur) => Math.round((Number(eur) || 0) * 100);
const ymd = (d) => String(d).replace(/-/g, '').slice(0, 8);

/** Unicode → ISO-8859-1 (nicht darstellbare Zeichen werden umschrieben) */
export function latin1(text) {
  const out = [];
  for (const ch of String(text)) {
    const c = ch.codePointAt(0);
    if (c < 0x100) { out.push(c); continue; }
    const base = ch.normalize('NFD').replace(/[̀-ͯ]/g, '');
    const b = base.codePointAt(0);
    if (base && b < 0x100) out.push(b);
    else if (ch === '€') out.push(...Buffer.from('EUR'));
    else if (ch === '–' || ch === '—') out.push(0x2D);
    else if ('„“”'.includes(ch)) out.push(0x22);
    else if ('‚‘’'.includes(ch)) out.push(0x27);
    else out.push(0x3F);
  }
  return Buffer.from(out);
}

export const mpsId = (firstParcelNo, shipDate) => `MPS${firstParcelNo}${ymd(shipDate)}`;

export function filename({ delisId, depot, date = new Date() }) {
  const p = (n, l = 2) => String(n).padStart(l, '0');
  const d = `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}`;
  const t = `${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
  return `MPSEXPDATA_${clean(delisId)}_CUST_${clean(depot)}_D${d}T${t}`;
}

/**
 * Datei erzeugen.
 * @param {object} o  { delisId, depot, customerNo, user, seq, created: Date, shipments: [{ ... siehe unten }] }
 * shipment: { mpsId, shipDate, reference, reference2, serviceCode, shipper, consignee, shipperCountryNum, consigneeCountryNum,
 *             route: { dDepot, oSort, version }, parcels: [{ parcelNo, weight, length, width, height, reference }],
 *             cod: { amount, currency, purpose, iban, bic, accountHolder, bankName }, insurance: { amount, currency, content },
 *             predict: { email, phone, language, rule } }
 */
export function buildFile(o) {
  const created = o.created || new Date();
  const name = filename({ delisId: o.delisId, depot: o.depot, date: created });
  const p2 = (n) => String(n).padStart(2, '0');
  const cdate = `${created.getFullYear()}${p2(created.getMonth() + 1)}${p2(created.getDate())}`;
  const ctime = `${p2(created.getHours())}${p2(created.getMinutes())}${p2(created.getSeconds())}`;
  const used = new Set(['HEADER', 'PARCEL']);
  const records = [];
  const rec = (type, values) => records.push(`${type};${DEF[type].map(k => clean(values[k] ?? '')).join(';')};`);

  for (const s of o.shipments) {
    const sh = s.shipper, c = s.consignee;
    const totalWeight = s.parcels.reduce((a, p) => a + (Number(p.weight) || 0), 0);
    const volume = s.parcels.every(p => p.length && p.width && p.height) ? Math.round(s.parcels.reduce((a, p) => a + p.length * p.width * p.height, 0)) : '';
    rec('HEADER', {
      MPSID: s.mpsId, MPSCREF1: clean(s.reference, 35), MPSCREF2: clean(s.reference2, 35), MPSCOUNT: s.parcels.length, MPSVOLUME: volume, MPSWEIGHT: grams10(totalWeight),
      SDEPOT: o.depot, SCUSTID: o.customerNo, DELISUSR: o.delisId,
      SNAME1: clean(sh.name1, 35), SNAME2: clean(sh.name2, 35), SSTREET: clean(sh.street, 35), SHOUSENO: clean(sh.houseNo, 8), SCOUNTRYN: s.shipperCountryNum,
      SPOSTAL: clean(sh.postalCode, 9).replace(/\s/g, ''), SCITY: clean(sh.city, 35), SCONTACT: clean(sh.contact, 35), SPHONE: clean(sh.phone, 30), SEMAIL: clean(sh.email, 50),
      CDATE: cdate, CTIME: ctime, CUSER: clean(o.user, 20), HARDWARE: 'K',
      RDEPOT: s.route?.dDepotStr || s.route?.dDepot, OSORT: s.route?.oSort, RCUSTID: clean(c.customerNo, 20),
      RNAME1: clean(c.name1, 35), RNAME2: clean(c.name2, 35), RSTREET: clean(c.street, 35), RHOUSENO: clean(c.houseNo, 8), RCOUNTRYN: s.consigneeCountryNum, RSTATE: clean(c.state, 2),
      RPOSTAL: clean(c.postalCode, 9).replace(/\s/g, ''), RCITY: clean(c.city, 35), RCONTACT: clean(c.contact || c.name3, 35), RPHONE: clean(c.phone, 30), REMAIL: clean(c.email, 50),
      RCOMMENT: clean(c.addressExtra, 70), MPSSERVICE: s.serviceCode, MPSSDATE: ymd(s.shipDate), ROUTINGPLANVERSION: s.route?.version,
    });
    s.parcels.forEach((p, i) => {
      const dims = p.length && p.width && p.height ? [p.length, p.width, p.height].map(v => String(Math.min(999, Math.round(v))).padStart(3, '0')).join('') : '';
      rec('PARCEL', {
        MPSID: s.mpsId, PARCELNO: p.parcelNo, CREF1: clean(p.reference || s.reference, 35), CREF2: clean(s.reference2, 35), DELISUSR: o.delisId, SERVICE: s.serviceCode,
        VOLUME: dims, WEIGHT: grams10(p.weight),
        HINSURE: s.insurance ? 1 : '', HINSAMOUNT: s.insurance ? cents(i === 0 ? s.insurance.amount : 0) : '', HINSCURRENCY: s.insurance ? (s.insurance.currency || 'EUR') : '', HINSCONTENT: s.insurance ? clean(s.insurance.content, 35) : '',
      });
    });
    if (s.cod) {
      used.add('COD');
      s.parcels.forEach((p, i) => rec('COD', {
        MPSID: s.mpsId, PARCELNO: p.parcelNo, NAMOUNT: i === 0 ? cents(s.cod.amount) : 0, NCURR: s.cod.currency || 'EUR', NINKASSO: s.cod.inkasso ?? 0, NPURPOSE: clean(s.cod.purpose, 35),
        SBKNAME: clean(s.cod.bankName, 35), SACCNAME: clean(s.cod.accountHolder, 35), IBAN: clean(s.cod.iban, 34).replace(/\s/g, ''), BIC: clean(s.cod.bic, 11),
      }));
    }
    if (s.predict && (s.predict.email || s.predict.phone)) {
      used.add('MSG');
      const m = { MPSID: s.mpsId };
      let n = 1;
      if (s.predict.email) Object.assign(m, { [`MSGTYPE${n}`]: 'Email', [`MSGVALUE${n}`]: clean(s.predict.email, 50), [`MSGRULE${n}`]: s.predict.rule || '904', [`MSGLANG${n}`]: s.predict.language || 'DE' }), n++;
      if (s.predict.phone) Object.assign(m, { [`MSGTYPE${n}`]: 'SMS', [`MSGVALUE${n}`]: clean(s.predict.phone, 30).replace(/[^\d+]/g, ''), [`MSGRULE${n}`]: s.predict.rule || '904', [`MSGLANG${n}`]: s.predict.language || 'DE' });
      rec('MSG', m);
    }
  }
  const lines = [
    `#FILE;${name};`,
    '#ENCODING;ISO-8859-1;',
    '#INTERFACEVERSION;1.30;',
    ...['HEADER', 'PARCEL', 'COD', 'MSG'].filter(t => used.has(t)).map(t => `#DEF;MPSEXP:${t};${DEF[t].join(';')};;`),
    ...records,
    `#END;${o.seq ?? 1};`,
  ];
  return { filename: name, content: latin1(lines.join('\r\n') + '\r\n'), records: records.length };
}

/** Datei wieder einlesen (für Tests und die Anzeige im Tagesabschluss) */
export function parseFile(buf) {
  const text = Buffer.isBuffer(buf) ? buf.toString('latin1') : String(buf);
  const defs = {}, records = [], head = {};
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue;
    const parts = line.split(';');
    if (parts[0] === '#DEF') { defs[parts[1].replace('MPSEXP:', '')] = parts.slice(2).filter(Boolean); continue; }
    if (parts[0].startsWith('#')) { head[parts[0].slice(1)] = parts[1]; continue; }
    const def = defs[parts[0]];
    if (!def) throw new Error(`Satzart ${parts[0]} ohne #DEF`);
    records.push({ type: parts[0], ...Object.fromEntries(def.map((k, i) => [k, parts[i + 1] ?? ''])) });
  }
  return { head, defs, records };
}
