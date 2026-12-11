// Versandmaske – Erfassen, Prüfen und Drucken am Packplatz
import { h, clear, $, $$, toast, debounce, kg, eur, today, parseNum, carTag, modeTag, copy, confirmDlg } from '../dom.js';
import { get, post, qs } from '../api.js';
import { state, station, printer, carrier, accounts, client } from '../state.js';
import { countryList, needsCustoms, checkPostalCode } from '/shared/countries.js';
import { splitStreet, detectPickupPoint, applyPickupPoint } from '/shared/address.js';
import { handlePrintResults } from '../print-client.js';
import { renderZpl } from '../zpl-render.js';
import { readWeight, scaleSupported } from '../scale.js';

const COUNTRIES = countryList();
const ADDR_TYPES = [['address', 'Adresse'], ['locker', 'Packstation'], ['postoffice', 'Postfiliale'], ['parcelshop', 'PaketShop']];

function emptyDraft(keep = {}) {
  return {
    reference: '', reference2: '', orderId: null, shipDate: today(),
    carrier: keep.carrier || 'auto', carrierAccountId: keep.carrierAccountId || '', product: keep.product || '',
    consignee: { type: 'address', country: 'DE' },
    coverAddressId: '',
    parcels: [{ weight: '' }],
    services: {},
    customs: { exportType: 'COMMERCIAL_GOODS', items: [{ quantity: 1, origin: 'DE' }] },
    dangerousGoods: [],
    saveAddress: false,
  };
}

const getAt = (o, p) => p.split('.').reduce((x, k) => (x == null ? undefined : x[k]), o);
function setAt(o, p, v) {
  const ks = p.split('.');
  let x = o;
  for (let i = 0; i < ks.length - 1; i++) { if (x[ks[i]] == null) x[ks[i]] = /^\d+$/.test(ks[i + 1]) ? [] : {}; x = x[ks[i]]; }
  x[ks[ks.length - 1]] = v;
}

export function render(root) {
  let draft = emptyDraft();
  let last = null;           // zuletzt erzeugte Sendung
  let lastCheck = { errors: [], warnings: [] };
  let offers = [];
  let busy = false;
  let order = null;

  const st = () => station();
  const myAccounts = () => accounts(state.clientId);
  const carriersAvail = () => [...new Set(myAccounts().map(a => a.carrier))].map(id => carrier(id)).filter(Boolean);
  const curCarrier = () => draft.carrier !== 'auto' ? carrier(draft.carrier) : null;
  const sender = () => client()?.sender || { country: 'DE' };
  // Adressarten, die gerade möglich sind: beim gewählten Frachtführer bzw. bei „Automatisch“ bei irgendeinem Konto
  const typesAllowed = () => curCarrier() ? curCarrier().consigneeTypes : [...new Set(carriersAvail().flatMap(c => c.consigneeTypes))];
  let pickupNote = null;      // zuletzt erkannte Abholstation (für Hinweis + Rückgängig)
  let detectOff = '';         // nach „Rückgängig“ denselben Text nicht sofort wieder erkennen

  // --- Bindung --------------------------------------------------------------
  const onChange = debounce(() => { check(); quote(); }, 450);
  function bind(input, path, { num = false, after } = {}) {
    input.dataset.path = path;
    const v = getAt(draft, path);
    if (input.type === 'checkbox') input.checked = !!v;
    else if (v !== undefined && v !== null) input.value = num && typeof v === 'number' ? String(v).replace('.', ',') : v;
    input.addEventListener(input.tagName === 'SELECT' || input.type === 'checkbox' || input.type === 'date' ? 'change' : 'input', () => {
      const val = input.type === 'checkbox' ? input.checked : input.value;
      setAt(draft, path, val);
      input.classList.remove('bad');
      after?.(val);
      onChange();
    });
    return input;
  }
  const inp = (path, attrs = {}, opts) => bind(h('input', { type: 'text', autocomplete: 'off', ...attrs }), path, opts);
  const fld = (label, input, cls = '', req = false) => h(`label.field${cls ? '.' + cls : ''}`, h('span', label, req ? h('b.req', '*') : null), input);

  // --- Kopfzeile: Scan ------------------------------------------------------
  const scan = h('input', { type: 'text', placeholder: 'Referenz / Lieferschein scannen …  (F3)', autocomplete: 'off' });
  const orderInfo = h('div.orderinfo');
  const shipDate = inp('shipDate', { type: 'date', min: today() });
  scan.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); loadOrder(scan.value.trim()); } });

  async function loadOrder(ref) {
    if (!ref) return;
    try {
      const r = await get(`/orders/lookup${qs({ reference: ref })}`);
      order = r.order;
      const keep = { carrier: draft.carrier, carrierAccountId: draft.carrierAccountId, product: draft.product };
      draft = emptyDraft(keep);
      if (order) {
        const d = order.data || {};
        draft.reference = order.reference;
        draft.orderId = order.status === 'open' ? order.id : null;
        if (d.consignee) draft.consignee = { type: 'address', country: 'DE', ...d.consignee };
        if (draft.consignee.street && !draft.consignee.houseNo && !detectPickupPoint(draft.consignee)) { const sp = splitStreet(draft.consignee.street); if (sp.houseNo) Object.assign(draft.consignee, { street: sp.street, houseNo: sp.houseNo }); }
        pickupNote = null;
        autoDetect(false);
        if (d.parcels?.length) draft.parcels = d.parcels.map(p => ({ ...p, weight: p.weight ?? '' }));
        if (d.services) draft.services = d.services;
        if (d.customs) draft.customs = d.customs;
        if (d.reference2) draft.reference2 = d.reference2;
        if (d.carrier && carrier(d.carrier)) { draft.carrier = d.carrier; draft.carrierAccountId = d.carrierAccountId || ''; draft.product = d.product || ''; }
        if (d.dangerousGoods) draft.dangerousGoods = d.dangerousGoods;
        draft.expectedWeight = d.expectedWeight;
      } else draft.reference = ref;
      rebuild();
      showOrderInfo(r);
      setTimeout(() => ($('[data-path="parcels.0.weight"]', root) || $('[data-path="consignee.name1"]', root))?.focus(), 30);
    } catch (e) {
      if (e.status === 404) {
        order = null;
        draft.reference = ref;
        $('[data-path="reference"]', root).value = ref;
        showOrderInfo(null, `Kein Auftrag zu „${ref}“ – Referenz übernommen, Daten bitte erfassen.`);
        $('[data-path="consignee.name1"]', root)?.focus();
      } else toast(e.message, 'err');
    }
    scan.value = '';
  }

  function showOrderInfo(r, text) {
    clear(orderInfo);
    if (text) { orderInfo.append(h('div.msg.info', text)); return; }
    if (!r) return;
    if (r.order) {
      orderInfo.append(h('div.row.wrap',
        h('b', `Auftrag ${r.order.reference}`), r.order.status === 'shipped' ? h('span.tag.warn', 'bereits versendet') : h('span.tag.info', 'offen'),
        r.order.data?.expectedWeight ? h('span.muted', `Soll-Gewicht ${kg(parseNum(r.order.data.expectedWeight))}`) : null,
        h('span.muted', `Quelle: ${r.order.source || '–'}`)));
    }
    if (r.shipments?.length) orderInfo.append(h('div.msg.warn', `Zu dieser Referenz gibt es schon ${r.shipments.length} Sendung(en): `, r.shipments.map(s => h('a', { href: `#/sendungen/${s.id}`, style: { marginRight: '8px' } }, `#${s.id} ${s.tracking_numbers?.split(',')[0] || ''}`))));
  }

  // --- Container -------------------------------------------------------------
  const consigneeBox = h('div');
  const carrierBox = h('div.stack');
  const parcelsBox = h('div');
  const servicesBox = h('div');
  const customsPanel = h('div.panel');
  const dgBox = h('div');
  const offersBox = h('div.offers');
  const msgsBox = h('div.msgs');
  const resultBox = h('div');
  const printerInfo = h('div.small.muted');
  const btnPrint = h('button.btn.go', { onclick: () => submit() }, 'Etikett drucken', h('span.kbd', 'F9'));
  const btnCheck = h('button.btn', { onclick: () => check(true) }, 'Prüfen', h('span.kbd', 'F4'));
  const btnNew = h('button.btn', { onclick: () => reset() }, 'Neu', h('span.kbd', 'F2'));

  // --- Empfänger -------------------------------------------------------------
  function renderConsignee() {
    const c = draft.consignee;
    const allowed = typesAllowed();
    if (!allowed.includes(c.type)) c.type = 'address';
    // Adressart-Knöpfe nur, wenn in den Einstellungen gewünscht – sonst reicht die Erkennung („Packstation 123“ in die Straße)
    const showTypeButtons = !!state.meta.settings?.shipMask?.addressTypeButtons;
    const typeSeg = !showTypeButtons ? (c.type !== 'address' && !pickupNote ? h('div.row.small', { style: { marginBottom: '8px' } }, h(`span.tag.info`, ADDR_TYPES.find(t => t[0] === c.type)?.[1]), h('button.btn.sm.ghost', { type: 'button', onclick: () => { c.type = 'address'; renderConsignee(); onChange(); } }, 'zur Hausadresse')) : null)
      : allowed.length > 1 ? h('div.seg.addr-type', ADDR_TYPES.filter(([t]) => allowed.includes(t)).map(([t, l]) =>
      h(`button${c.type === t ? '.on' : ''}`, { type: 'button', title: t === 'address' ? 'Tipp: „Packstation 123“ einfach in die Straße schreiben – wird erkannt' : '', onclick: () => { c.type = t; pickupNote = null; renderConsignee(); onChange(); } }, l))) : null;

    const name1 = inp('consignee.name1', { placeholder: 'Name oder Firma – Adressbuch-Suche ab 2 Zeichen' });
    const acList = h('div.ac-list.hidden');
    let acItems = [], acIdx = -1;
    const acSearch = debounce(async (q) => {
      if (q.length < 2) { acList.classList.add('hidden'); return; }
      acItems = await get(`/addresses${qs({ q, limit: 8 })}`).catch(() => []);
      acIdx = -1;
      clear(acList, acItems.map((a, i) => h('div', { onmousedown: (e) => { e.preventDefault(); pick(i); } }, h('b', a.name1), ' ', h('span.muted', [a.street, a.house_no].filter(Boolean).join(' '), ', ', a.postal_code, ' ', a.city, a.customer_no ? ` · Kd.-Nr. ${a.customer_no}` : ''))));
      acList.classList.toggle('hidden', !acItems.length);
    }, 250);
    const pick = (i) => {
      const a = acItems[i]; if (!a) return;
      Object.assign(draft.consignee, { type: 'address', name1: a.name1, name2: a.name2 || '', name3: a.name3 || '', street: a.street || '', houseNo: a.house_no || '', addressExtra: a.address_extra || '', postalCode: a.postal_code || '', city: a.city || '', state: a.state || '', country: a.country || 'DE', contact: a.contact || '', phone: a.phone || '', email: a.email || '', customerNo: a.customer_no || '' });
      acList.classList.add('hidden');
      renderConsignee(); renderCustoms(); onChange();
      $('[data-path="parcels.0.weight"]', root)?.focus();
    };
    name1.addEventListener('input', () => acSearch(name1.value.trim()));
    name1.addEventListener('keydown', (e) => {
      if (acList.classList.contains('hidden')) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); acIdx = Math.max(0, Math.min(acItems.length - 1, acIdx + (e.key === 'ArrowDown' ? 1 : -1))); $$('div', acList).forEach((d, i) => d.classList.toggle('on', i === acIdx)); }
      if (e.key === 'Enter' && acIdx >= 0) { e.preventDefault(); pick(acIdx); }
      if (e.key === 'Escape') acList.classList.add('hidden');
    });
    name1.addEventListener('blur', () => setTimeout(() => acList.classList.add('hidden'), 150));

    const country = bind(h('select', COUNTRIES.map(x => h('option', { value: x.code }, `${x.code} – ${x.name}`))), 'consignee.country', { after: () => { renderCustoms(); renderCarrier(); } });
    const plz = inp('consignee.postalCode', { class: 'mono' });
    plz.addEventListener('blur', () => { if (plz.value && !checkPostalCode(draft.consignee.country, plz.value)) plz.classList.add('warnf'); else plz.classList.remove('warnf'); });
    const street = inp('consignee.street', { placeholder: 'Straße – oder z. B. „Packstation 123“' });
    street.addEventListener('input', detectSoon);
    street.addEventListener('blur', () => {
      if (autoDetect(true)) return;
      if (!draft.consignee.houseNo && street.value) {
        const sp = splitStreet(street.value);
        if (sp.houseNo) { draft.consignee.street = sp.street; draft.consignee.houseNo = sp.houseNo; street.value = sp.street; $('[data-path="consignee.houseNo"]', root).value = sp.houseNo; }
      }
    });

    let typeFields;
    if (c.type === 'locker') typeFields = [
      fld('Packstation-Nr.', inp('consignee.lockerId', { class: 'mono', placeholder: '100–999' }), '', true),
      fld('Postnummer', inp('consignee.postNumber', { class: 'mono' }), '', true),
      fld('PLZ', plz, '', true), fld('Ort', inp('consignee.city'), '', true)];
    else if (c.type === 'postoffice') typeFields = [
      fld('Filial-Nr.', inp('consignee.retailId', { class: 'mono', placeholder: '401–999' }), '', true),
      fld('Postnummer', inp('consignee.postNumber', { class: 'mono' })),
      fld('PLZ', plz, '', true), fld('Ort', inp('consignee.city'), '', true)];
    else if (c.type === 'parcelshop') typeFields = [
      fld('PaketShop-ID', inp('consignee.parcelShopId', { class: 'mono' }), 's2', true),
      fld('PLZ', plz, '', true), fld('Ort', inp('consignee.city'), '', true),
      fld('Land', country, 's2')];
    else typeFields = [
      fld('Straße', street, 's3', true), fld('Nr.', inp('consignee.houseNo')),
      fld('Adresszusatz', inp('consignee.addressExtra', { placeholder: 'Hinterhaus, 2. OG …' }), 'sall'),
      fld('PLZ', plz, '', true), fld('Ort', inp('consignee.city'), 's3', true),
      fld('Land', country, 's3'), fld('Region', inp('consignee.state', { placeholder: 'z. B. US-Staat' }))];

    const coverOpts = (state.meta.coverAddresses || []).filter(a => !a.client_id || a.client_id === state.clientId);
    clear(consigneeBox,
      pickupBanner(),
      typeSeg,
      h('div.grid.g4',
        h('label.field.sall', h('span', c.type === 'address' ? 'Name / Firma' : 'Name des Empfängers', h('b.req', '*')), h('div.ac', name1, acList)),
        fld('Name 2', inp('consignee.name2'), 's2'), fld('Name 3 / Abteilung', inp('consignee.name3'), 's2'),
        ...typeFields,
        fld('Ansprechpartner', inp('consignee.contact'), 's2'), fld('Telefon', inp('consignee.phone', { type: 'tel' }), 's2'),
        fld('E-Mail', inp('consignee.email', { type: 'email' }), 's2'), fld('Kunden-Nr.', inp('consignee.customerNo'), ''),
        fld('Kategorie', bind(h('select', h('option', { value: '' }, '–'), h('option', { value: 'PRIVATE' }, 'Privat'), h('option', { value: 'BUSINESS' }, 'Geschäft')), 'consignee.category')),
        coverOpts.length ? fld('Absender (Deckadresse)', bind(h('select', h('option', { value: '' }, `Standard: ${sender().name1 || client()?.name || ''}`), coverOpts.map(a => h('option', { value: a.id }, `${a.name1}, ${a.city || ''}`))), 'coverAddressId'), 'sall') : null,
        h('label.check.sall', bind(h('input', { type: 'checkbox' }), 'saveAddress'), 'Adresse ins Adressbuch übernehmen')));
    for (const f of ['houseNo', 'name2', 'name3', 'addressExtra']) $(`[data-path="consignee.${f}"]`, consigneeBox)?.addEventListener('blur', () => autoDetect(true));
    // nach Erkennung zum nächsten fehlenden Feld
    if (pickupNote?.focus) { const el = $(`[data-path="consignee.${pickupNote.focus}"]`, consigneeBox); pickupNote.focus = null; setTimeout(() => el?.focus(), 20); }
  }

  // --- Packstation / Postfiliale / PaketShop automatisch erkennen (wie auf dhl.de) --------------
  const TYPE_NAME = { locker: 'Packstation', postoffice: 'Postfiliale', parcelshop: 'PaketShop' };
  const detectSoon = debounce(() => autoDetect(false), 700);
  /** liefert true, wenn eine Abholstation erkannt und übernommen wurde */
  function autoDetect(onBlur) {
    const c = draft.consignee;
    const hit = detectPickupPoint(c);
    if (!hit) return false;
    if (detectOff && detectOff === hit.text) return false;
    // beim Tippen erst übernehmen, wenn die Nummer da ist (sonst mitten im Wort umschalten)
    if (!onBlur && !(hit.lockerId || hit.retailId || hit.parcelShopId)) return false;
    const carriersFor = carriersAvail().filter(k => k.consigneeTypes.includes(hit.type));
    if (!carriersFor.length) {
      pickupNote = { hit, unsupported: true };
      renderConsignee();
      return false;
    }
    const before = { consignee: { ...c }, carrier: draft.carrier, carrierAccountId: draft.carrierAccountId, product: draft.product };
    let switched = null;
    if (curCarrier() && !curCarrier().consigneeTypes.includes(hit.type)) {
      switched = carriersFor[0];
      draft.carrier = switched.id; draft.carrierAccountId = ''; draft.product = '';
      for (const k of Object.keys(draft.services)) if (!switched.services.some(x => x.code === k)) delete draft.services[k];
    }
    Object.assign(c, applyPickupPoint(c, hit));
    const missing = hit.type === 'locker' ? (!c.lockerId ? 'lockerId' : !c.postNumber ? 'postNumber' : null)
      : hit.type === 'postoffice' ? (!c.retailId ? 'retailId' : null) : (!c.parcelShopId ? 'parcelShopId' : null);
    pickupNote = { hit, before, switched, carriers: carriersFor.map(k => k.name), focus: missing || (!c.postalCode ? 'postalCode' : null) };
    renderCarrier(); renderConsignee(); onChange();
    return true;
  }
  function undoPickup() {
    if (!pickupNote?.before) { pickupNote = null; renderConsignee(); return; }
    const b = pickupNote.before;
    detectOff = pickupNote.hit.text;
    Object.keys(draft.consignee).forEach(k => delete draft.consignee[k]);
    Object.assign(draft.consignee, b.consignee);
    Object.assign(draft, { carrier: b.carrier, carrierAccountId: b.carrierAccountId, product: b.product });
    pickupNote = null;
    renderCarrier(); renderConsignee(); onChange();
  }
  const ICONS = {
    locker: '<svg viewBox="0 0 32 32" aria-hidden="true"><rect x="3" y="4" width="26" height="24" rx="2.5" fill="currentColor" opacity=".16"/><rect x="3" y="4" width="26" height="24" rx="2.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 4v24M21 4v24M3 12h9M3 20h9M21 10h8M21 16h8M21 22h8" stroke="currentColor" stroke-width="1.6"/><rect x="14.5" y="8" width="4" height="5" rx="1" fill="currentColor"/></svg>',
    postoffice: '<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M4 13 16 5l12 8v14H4z" fill="currentColor" opacity=".16"/><path d="M4 13 16 5l12 8v14H4z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><rect x="13" y="18" width="6" height="9" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M9 15h4M19 15h4" stroke="currentColor" stroke-width="1.8"/></svg>',
    parcelshop: '<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M5 12h22v15H5z" fill="currentColor" opacity=".16"/><path d="M5 12h22v15H5zM3 12l3-7h20l3 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M12 19h8v8h-8z" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M16 19v3" stroke="currentColor" stroke-width="1.8"/></svg>',
  };
  function pickupBanner() {
    if (!pickupNote) return null;
    const { hit } = pickupNote;
    const name = TYPE_NAME[hit.type];
    const nr = hit.lockerId || hit.retailId || hit.parcelShopId;
    const icon = h('span.pk-icon', { html: ICONS[hit.type] });
    if (pickupNote.unsupported) return h('div.pickup-hit.warn', icon, h('div', h('b', `${name} erkannt`), h('div.small', `Keines eurer Konten liefert an eine ${name}${hit.type === 'locker' || hit.type === 'postoffice' ? ' (nur DHL)' : ' (GLS oder DPD)'} – bitte eine Hausadresse angeben.`)));
    const src = { street: 'aus der Straße', addressExtra: 'aus dem Adresszusatz', name2: 'aus Name 2', name3: 'aus Name 3' }[hit.source];
    const c = draft.consignee;
    const needPost = hit.type === 'locker' && !c.postNumber;
    return h(`div.pickup-hit${needPost || !nr ? '.todo' : ''}`, icon,
      h('div', h('b', `${name}${nr ? ` ${nr}` : ''} erkannt`),
        h('div.small', [src ? `${src} übernommen` : null, hit.postNumber ? `Postnummer ${hit.postNumber}` : null,
          pickupNote.switched ? `Frachtführer auf ${pickupNote.switched.name} gewechselt` : pickupNote.carriers?.length === 1 && draft.carrier === 'auto' ? `nur mit ${pickupNote.carriers[0]}` : null].filter(Boolean).join(' · ')),
        !nr ? h('div.small.need', `Bitte noch die ${hit.type === 'locker' ? 'Packstation-Nummer' : hit.type === 'postoffice' ? 'Filialnummer' : 'PaketShop-ID'} eintragen.`)
          : needPost ? h('div.small.need', 'Bitte noch die Postnummer des Empfängers eintragen (steht in der DHL-App bzw. auf der Kundenkarte).') : null),
      h('button.btn.sm.ghost', { type: 'button', onclick: undoPickup }, 'Rückgängig'));
  }

  // --- Frachtführer / Produkt -------------------------------------------------
  function renderCarrier() {
    const avail = carriersAvail();
    if (draft.carrier !== 'auto' && !avail.some(c => c.id === draft.carrier)) draft.carrier = 'auto';
    const cur = curCarrier();
    const accs = myAccounts().filter(a => a.carrier === draft.carrier);
    if (cur && !accs.some(a => String(a.id) === String(draft.carrierAccountId))) draft.carrierAccountId = accs[0]?.id || '';
    const country = draft.consignee.country || 'DE';
    const prods = cur ? cur.products.filter(p => p.zone === 'all' || (p.zone === 'domestic' ? country === 'DE' : country !== 'DE')) : [];
    if (cur && !prods.some(p => p.code === draft.product)) draft.product = prods[0]?.code || '';
    const acc = accs.find(a => String(a.id) === String(draft.carrierAccountId));
    clear(carrierBox,
      h('div.row.wrap',
        h('div.seg', h(`button${draft.carrier === 'auto' ? '.on' : ''}`, { type: 'button', onclick: () => setCarrier('auto'), title: 'Günstigster passender Frachtführer laut Frachtkosten' }, 'Automatisch'),
          avail.map(c => h(`button${draft.carrier === c.id ? '.on' : ''}`, { type: 'button', onclick: () => setCarrier(c.id) }, c.name))),
        acc ? modeTag(acc.mode) : null),
      cur ? h('div.grid.g2',
        accs.length > 1 ? fld('Konto', bind(h('select', accs.map(a => h('option', { value: a.id }, a.name))), 'carrierAccountId', { after: () => renderCarrier() })) : null,
        fld('Produkt', bind(h('select', prods.map(p => h('option', { value: p.code }, p.name))), 'product', { after: () => renderServices() }), accs.length > 1 ? '' : 's2'))
        : h('div.small.muted', 'Frachtführer und Produkt werden nach Frachtkosten gewählt – oder rechts ein Angebot anklicken.'));
    renderServices();
  }
  function setCarrier(id) {
    if (pickupNote) pickupNote.switched = null;
    const ty = draft.consignee.type;
    if (id !== 'auto' && ty && ty !== 'address' && !carrier(id).consigneeTypes.includes(ty)) { toast(`${carrier(id).name} liefert nicht an eine ${TYPE_NAME[ty]} – bitte Hausadresse angeben`, 'warn', 5000); pickupNote = null; }
    draft.carrier = id; draft.carrierAccountId = ''; draft.product = '';
    if (id === 'auto') draft.services = {};
    else { const c = carrier(id); for (const k of Object.keys(draft.services)) if (!c.services.some(s => s.code === k)) delete draft.services[k]; }
    renderCarrier(); renderConsignee(); onChange();
  }

  // --- Packstücke -------------------------------------------------------------
  function totalWeight() { return draft.parcels.reduce((a, p) => a + (parseNum(p.weight) || 0), 0); }
  function renderParcels() {
    const tw = h('div.weightbig', kg(totalWeight()));
    const updTotal = () => { tw.textContent = kg(totalWeight()); };
    const rows = draft.parcels.map((p, i) => h('tr',
      h('td.muted', i + 1),
      h('td', bind(h('input.num', { type: 'text', inputmode: 'decimal', placeholder: '0,0', style: { width: '78px' } }), `parcels.${i}.weight`, { num: true, after: updTotal })),
      h('td', bind(h('input.num', { type: 'text', inputmode: 'numeric', style: { width: '52px' } }), `parcels.${i}.length`)),
      h('td', bind(h('input.num', { type: 'text', inputmode: 'numeric', style: { width: '52px' } }), `parcels.${i}.width`)),
      h('td', bind(h('input.num', { type: 'text', inputmode: 'numeric', style: { width: '52px' } }), `parcels.${i}.height`)),
      h('td', bind(h('input', { type: 'text', placeholder: 'Inhalt' }), `parcels.${i}.content`)),
      h('td', draft.parcels.length > 1 ? h('button.btn.ghost.sm', { type: 'button', title: 'Entfernen', onclick: () => { draft.parcels.splice(i, 1); renderParcels(); onChange(); } }, '✕') : null)));
    clear(parcelsBox,
      h('table.list.grid-input', h('thead', h('tr', h('th', '#'), h('th', 'Gewicht kg'), h('th', 'L cm'), h('th', 'B cm'), h('th', 'H cm'), h('th', 'Inhalt'), h('th'))), h('tbody', rows)),
      h('div.row.between.wrap', { style: { marginTop: '8px' } },
        h('div.row',
          h('button.btn.sm', { type: 'button', onclick: () => addParcel() }, '+ Packstück'),
          h('button.btn.sm', { type: 'button', onclick: () => addParcel(true) }, '+ gleiches Packstück'),
          scaleMode() !== 'none' ? h('button.btn.sm', { type: 'button', onclick: () => weigh() }, '⚖ Waage', h('span.kbd', 'F6')) : null),
        h('div.row', draft.expectedWeight ? h('span.small.muted', `Soll ${kg(parseNum(draft.expectedWeight))}`) : null, h('span.muted', 'Gesamt'), tw)));
  }
  function addParcel(same = false) {
    const lastP = draft.parcels[draft.parcels.length - 1] || {};
    draft.parcels.push(same ? { ...lastP } : { weight: '' });
    renderParcels(); onChange();
    $(`[data-path="parcels.${draft.parcels.length - 1}.weight"]`, root)?.focus();
  }
  /** Waagen-Anschluss des Packplatzes: browser (Web Serial), agent (COM am Druckagenten), tcp (Netzwerk) oder none */
  function scaleMode() {
    const m = station()?.settings?.scale?.mode;
    if (m) return m;
    return state.meta.settings.scale?.enabled && scaleSupported() ? 'browser' : 'none';
  }
  async function weigh() {
    const mode = scaleMode();
    if (mode === 'none') { toast('Am Packplatz ist keine Waage eingestellt (Admin → Packplätze)'); return; }
    try {
      const w = mode === 'browser'
        ? await readWeight({ ...(state.meta.settings.scale || {}), ...(station()?.settings?.scale || {}) })
        : (await post('/scale/read', { stationId: state.stationId })).weight;
      const idx = Math.max(0, draft.parcels.findIndex(p => !parseNum(p.weight)));
      draft.parcels[idx].weight = String(w).replace('.', ',');
      renderParcels(); onChange();
      toast(`Waage: ${kg(w)}`, 'ok', 2000);
    } catch (e) { toast(e.message, 'err'); }
  }

  // --- Zusatzleistungen ---------------------------------------------------------
  function serviceInput(def, path, value) {
    if (def.type === 'select') return bind(h('select', h('option', { value: '' }, '–'), def.options.filter(o => o[0]).map(([v, l]) => h('option', { value: v }, l))), path);
    if (def.type === 'date') return bind(h('input', { type: 'date', min: today() }), path);
    if (def.type === 'amount') return bind(h('input.num', { type: 'text', inputmode: 'decimal', placeholder: '0,00' }), path, { num: true });
    return bind(h('input', { type: 'text', maxlength: def.max || 100, placeholder: def.placeholder || '' }), path);
  }
  function renderServices() {
    const cur = curCarrier();
    if (!cur) { clear(servicesBox, h('div.small.muted', 'Zusatzleistungen hängen vom Frachtführer ab – bitte Frachtführer wählen.')); return; }
    const list = cur.services.filter(s => s.products.includes(draft.product));
    for (const k of Object.keys(draft.services)) if (!list.some(s => s.code === k)) delete draft.services[k];
    const items = list.map(def => {
      const on = draft.services[def.code] !== undefined && draft.services[def.code] !== false && draft.services[def.code] !== '';
      const cb = h('input', { type: 'checkbox', checked: on });
      const sub = h('div.sub');
      const fill = () => {
        clear(sub);
        if (!cb.checked || def.type === 'flag') return;
        if (def.type === 'group') {
          if (typeof draft.services[def.code] !== 'object') draft.services[def.code] = {};
          sub.append(h('div.grid.g2', def.fields.map(f => fld(f.label, serviceInput(f, `services.${def.code}.${f.code}`), '', f.required))));
        } else sub.append(serviceInput(def, `services.${def.code}`));
        if (def.help) sub.append(h('div.hint.small.muted', def.help));
      };
      cb.addEventListener('change', () => {
        if (cb.checked) draft.services[def.code] = def.type === 'flag' ? true : def.type === 'group' ? {} : '';
        else delete draft.services[def.code];
        fill(); onChange();
        if (cb.checked) sub.querySelector('input,select')?.focus();
      });
      fill();
      return h('div.item', { dataset: { svc: def.code } }, h('label.check', cb, def.label), sub);
    });
    clear(servicesBox, items.length ? h('div.svc', items) : h('div.small.muted', 'Für dieses Produkt gibt es keine Zusatzleistungen.'));
  }

  // --- Zoll ----------------------------------------------------------------------
  function renderCustoms() {
    const show = needsCustoms(sender().country || 'DE', draft.consignee.country);
    customsPanel.classList.toggle('hidden', !show);
    if (!show) { clear(customsPanel); return; }
    const cf = carrier('dhl')?.customsFields || { exportTypes: [['COMMERCIAL_GOODS', 'Handelswaren']], shippingConditions: [['', '–']] };
    const cu = draft.customs;
    const rows = cu.items.map((it, i) => h('tr',
      h('td', bind(h('input', { type: 'text', placeholder: 'Warenbeschreibung' }), `customs.items.${i}.description`)),
      h('td', bind(h('input.num', { type: 'text', style: { width: '48px' } }), `customs.items.${i}.quantity`, { num: true })),
      h('td', bind(h('input.num', { type: 'text', style: { width: '70px' } }), `customs.items.${i}.value`, { num: true })),
      h('td', bind(h('input.num', { type: 'text', style: { width: '60px' } }), `customs.items.${i}.weight`, { num: true })),
      h('td', bind(h('input.mono', { type: 'text', style: { width: '90px' } }), `customs.items.${i}.hsCode`)),
      h('td', bind(h('input', { type: 'text', maxlength: 2, style: { width: '40px' } }), `customs.items.${i}.origin`)),
      h('td', cu.items.length > 1 ? h('button.btn.ghost.sm', { type: 'button', onclick: () => { cu.items.splice(i, 1); renderCustoms(); onChange(); } }, '✕') : null)));
    clear(customsPanel,
      h('div.panel-h', h('h2', 'Zoll / Ausfuhr'), h('span.tag.warn', 'Nicht-EU-Ziel')),
      h('div.panel-b.stack', { dataset: { path: 'customs' } },
        h('div.grid.g4',
          fld('Art der Sendung', bind(h('select', cf.exportTypes.map(([v, l]) => h('option', { value: v }, l))), 'customs.exportType'), 's2'),
          fld('Rechnungs-Nr.', inp('customs.invoiceNo')),
          fld('Lieferbedingung', bind(h('select', cf.shippingConditions.map(([v, l]) => h('option', { value: v }, l))), 'customs.shippingConditions')),
          fld('Versandkosten (EUR)', inp('customs.postalCharges', { class: 'num' }, { num: true })),
          fld('MRN (Ausfuhr)', inp('customs.mrn', { class: 'mono' })),
          fld('Beschreibung bei „Sonstiges“', inp('customs.exportDescription'), 's2')),
        h('table.list.grid-input', h('thead', h('tr', h('th', 'Ware'), h('th', 'Anz.'), h('th', 'Wert €'), h('th', 'kg'), h('th', 'Zolltarif-Nr.'), h('th', 'Ursprung'), h('th'))), h('tbody', rows)),
        h('div', h('button.btn.sm', { type: 'button', onclick: () => { cu.items.push({ quantity: 1, origin: 'DE' }); renderCustoms(); } }, '+ Position'))));
  }

  // --- Gefahrgut -------------------------------------------------------------------
  function renderDg() {
    const list = draft.dangerousGoods;
    const rows = list.map((d, i) => h('tr',
      h('td', bind(h('input.mono', { type: 'text', placeholder: 'UN 1266', style: { width: '80px' } }), `dangerousGoods.${i}.unNumber`)),
      h('td', bind(h('input', { type: 'text', placeholder: 'Benennung' }), `dangerousGoods.${i}.description`)),
      h('td', bind(h('select', ['0', '1', '2', '3', '4'].map(k => h('option', { value: k }, k))), `dangerousGoods.${i}.category`)),
      h('td', bind(h('input.num', { type: 'text', style: { width: '60px' } }), `dangerousGoods.${i}.quantity`, { num: true })),
      h('td', bind(h('input', { type: 'checkbox' }), `dangerousGoods.${i}.lq`)),
      h('td', bind(h('input.mono', { type: 'text', style: { width: '70px' } }), `dangerousGoods.${i}.glsHazNo`)),
      h('td', h('button.btn.ghost.sm', { type: 'button', onclick: () => { list.splice(i, 1); renderDg(); onChange(); } }, '✕'))));
    clear(dgBox,
      h('details', { open: list.length > 0 },
        h('summary', { style: { cursor: 'pointer', color: 'var(--muted)', fontSize: '12px' } }, `Gefahrgut (ADR)${list.length ? ` – ${list.length} Position(en)` : ''}`),
        h('div.stack', { style: { marginTop: '6px' } },
          list.length ? h('table.list.grid-input.compact', h('thead', h('tr', h('th', 'UN-Nr.'), h('th', 'Benennung'), h('th', 'Kat.'), h('th', 'Menge kg/l'), h('th', 'LQ'), h('th', 'GLS-Nr.'), h('th'))), h('tbody', rows)) : null,
          h('div', h('button.btn.sm', { type: 'button', onclick: () => { list.push({ category: '3', quantity: '', lq: false }); renderDg(); } }, '+ Gefahrgut')))));
  }

  // --- Prüfung & Angebote ------------------------------------------------------------
  function payload() {
    const d = JSON.parse(JSON.stringify(draft));
    const body = {
      clientId: state.clientId, stationId: state.stationId,
      reference: d.reference, reference2: d.reference2, shipDate: d.shipDate, orderId: d.orderId || undefined,
      consignee: d.consignee, parcels: d.parcels, services: d.services, coverAddressId: d.coverAddressId || undefined,
      dangerousGoods: d.dangerousGoods.length ? d.dangerousGoods : undefined,
    };
    if (needsCustoms(sender().country || 'DE', d.consignee.country)) body.customs = d.customs;
    if (d.carrier !== 'auto') { body.carrier = d.carrier; body.carrierAccountId = d.carrierAccountId || undefined; body.product = d.product || undefined; }
    return body;
  }

  function markFields(list) {
    $$('.bad', root).forEach(el => el.classList.remove('bad'));
    for (const m of list) {
      if (!m.field) continue;
      let el = $(`[data-path="${m.field}"]`, root);
      if (!el && m.field.startsWith('services.')) el = $(`[data-svc="${m.field.split('.')[1]}"]`, root);
      if (!el) { const parts = m.field.split('.'); while (parts.length > 1 && !el) { parts.pop(); el = $(`[data-path="${parts.join('.')}"]`, root); } }
      if (el) { el.classList.add('bad'); el.title = m.message; }
    }
  }

  function renderMsgs(res, extra = []) {
    const errs = res.errors || [], warns = res.warnings || [];
    clear(msgsBox,
      ...extra,
      ...errs.map(e => h('div.msg.err', '✖ ', e.message)),
      ...warns.map(w => h('div.msg.warn', '⚠ ', w.message)),
      res.remote ? (res.remote.ok ? h('div.msg.ok', '✔ Vom Frachtführer geprüft – keine Einwände') : res.remote.messages.map(m => h(`div.msg.${m.level === 'warning' ? 'warn' : 'err'}`, `${m.field ? m.field + ': ' : ''}${m.message}`))) : null,
      !errs.length && res.resolved ? h('div.msg.ok', `✔ Bereit: ${carrier(res.resolved.carrier)?.name} · ${carrier(res.resolved.carrier)?.products.find(p => p.code === res.resolved.product)?.name || res.resolved.product}${res.resolved.price != null ? ` · ${eur(res.resolved.price)}` : ''}`) : null);
    markFields(errs);
  }

  async function check(remote = false) {
    if (!draft.consignee.name1 && !draft.consignee.postalCode && !remote) { clear(msgsBox); return; }
    try {
      lastCheck = await post('/shipments/validate', { ...payload(), remote });
      renderMsgs(lastCheck);
    } catch (e) { renderMsgs({ errors: [{ message: e.message }] }); }
  }

  async function quote() {
    if (!parseNum(draft.parcels[0]?.weight)) { clear(offersBox, h('div.small.muted', 'Gewicht eingeben für Preisvergleich')); return; }
    try {
      offers = await post('/rates/quote', { clientId: state.clientId, consignee: draft.consignee, parcels: draft.parcels.map(p => ({ ...p, weight: parseNum(p.weight) || 0, length: parseNum(p.length), width: parseNum(p.width), height: parseNum(p.height) })), services: draft.carrier === 'auto' ? {} : draft.services, carrier: undefined });
    } catch { offers = []; }
    const autoPick = draft.carrier === 'auto' ? offers.find(o => o.price != null) || offers[0] : null;
    clear(offersBox, offers.length ? offers.map(o => {
      const on = draft.carrier === 'auto' ? o === autoPick : (o.carrier === draft.carrier && o.product === draft.product && String(o.accountId) === String(draft.carrierAccountId));
      return h(`div.offer${on ? '.on' : ''}`, { onclick: () => { draft.carrier = o.carrier; draft.carrierAccountId = o.accountId; draft.product = o.product; renderCarrier(); renderConsignee(); onChange(); }, title: 'Als Frachtführer/Produkt übernehmen' },
        carTag(o.carrier, carrier(o.carrier)?.name), h('span', o.productName), modeTag(o.mode), h('span.p', o.price != null ? eur(o.price) : h('span.muted', 'kein Preis')));
    }) : h('div.small.muted', 'Kein Frachtführer passt zu Ziel/Gewicht'));
  }

  // --- Drucken -------------------------------------------------------------------------
  async function submit() {
    if (busy) return;
    busy = true; btnPrint.disabled = true; btnPrint.firstChild.textContent = 'Wird erstellt …';
    try {
      const body = payload();
      const r = await post('/shipments', body);
      last = r.shipment;
      if (draft.saveAddress && draft.consignee.type === 'address') {
        const c = draft.consignee;
        post('/addresses', { name1: c.name1, name2: c.name2, name3: c.name3, street: c.street, house_no: c.houseNo, address_extra: c.addressExtra, postal_code: c.postalCode, city: c.city, state: c.state, country: c.country, contact: c.contact, phone: c.phone, email: c.email, customer_no: c.customerNo, client_id: state.clientId }).catch(() => {});
      }
      if (r.queued) toast(`${last.carrierName} nicht erreichbar – Sendung gepuffert, Etikett druckt automatisch`, 'warn', 8000);
      else toast(`Sendung erstellt: ${last.trackingNumbers.join(', ')}`, 'ok');
      renderResult(r.warnings);
      await handlePrintResults(r.print);
      reset();
    } catch (e) {
      const d = e.details || {};
      renderMsgs({ errors: d.errors?.length ? d.errors : [{ message: e.message }], warnings: d.warnings || [] }, [h('div.msg.err', h('b', d.carrier ? 'Vom Frachtführer abgelehnt' : 'Nicht gedruckt'))]);
      toast(e.message, 'err', 7000);
    } finally {
      busy = false; btnPrint.disabled = false; btnPrint.firstChild.textContent = 'Etikett drucken';
    }
  }

  async function renderResult(warnings = []) {
    if (!last) { clear(resultBox); return; }
    const preview = h('div.preview', h('span.muted', 'Vorschau wird geladen …'));
    const labels = last.documents.filter(d => d.kind === 'label' || d.kind === 'return_label');
    clear(resultBox, h('div.panel.result',
      h('div.panel-h', h('h2', last.status === 'queued' ? 'Gepuffert (Notbetrieb)' : 'Erstellt'), carTag(last.carrier, last.carrierName), modeTag(last.mode),
        h('div.actions', h('a.btn.sm', { href: `#/sendungen/${last.id}` }, 'Details'))),
      h('div.panel-b.stack',
        h('div', last.trackingNumbers.map(t => h('div.row', h('span.tn', t), h('button.btn.ghost.sm', { onclick: () => copy(t), title: 'Kopieren' }, '⧉'), last.parcels.find(p => p.trackingNumber === t)?.trackingUrl ? h('a.small', { href: last.parcels.find(p => p.trackingNumber === t).trackingUrl, target: '_blank', rel: 'noopener' }, 'Verfolgen') : null))),
        h('div.small.muted', `${last.consignee.name1}, ${last.consignee.postalCode} ${last.consignee.city} · ${last.productName} · ${kg(last.totalWeight)}${last.cost != null ? ' · ' + eur(last.cost) : ''}`),
        warnings.filter(w => !/Simulationsmodus/.test(w.message)).map(w => h('div.msg.warn', '⚠ ', w.message)),
        h('div.row.wrap',
          h('button.btn.sm', { onclick: () => reprint() }, 'Nachdruck', h('span.kbd', 'F8')),
          h('button.btn.sm.danger', { onclick: () => cancelLast() }, 'Stornieren'),
          labels.map(d => h('a.btn.sm.ghost', { href: `/api/v1/documents/${d.id}/content?download=1` }, `${d.kind === 'return_label' ? 'Retoure' : 'Etikett'} .${d.format.toLowerCase()}`))),
        preview)));
    showPreview(preview, labels[0]);
  }

  async function showPreview(box, doc) {
    if (!doc) { clear(box, h('span.muted', 'Kein Etikett gespeichert')); return; }
    const url = `/api/v1/documents/${doc.id}/content`;
    const img = window.vzDemo?.docImage?.(doc.id);   // Demo-Version: vorgerenderte Vorschau
    if (img) { clear(box, h('img', { src: img, alt: 'Etikett', style: { maxWidth: '100%' } })); return; }
    if (doc.format === 'PDF') { clear(box, h('iframe', { src: url, title: 'Etikett' })); return; }
    if (doc.format === 'PNG') { clear(box, h('img', { src: url, style: { maxWidth: '100%' } })); return; }
    try {
      const zpl = await (await fetch(url)).text();
      const p = printer(st()?.labelPrinterId);
      const canvases = await renderZpl(zpl, { dpmm: (p?.dpi || 203) >= 300 ? 11.81 : 8 });
      clear(box, h('div.stack', canvases.slice(0, 2).map(c => { c.style.width = '330px'; return c; }), h('div.small.muted', 'ZPL-Vorschau – maßgeblich ist der Ausdruck')));
    } catch (e) { clear(box, h('span.muted', `Keine Vorschau: ${e.message}`)); }
  }

  async function reprint() {
    if (!last) return;
    try { const r = await post(`/shipments/${last.id}/reprint`, { stationId: state.stationId }); await handlePrintResults(r.print); toast('Nachdruck gesendet'); }
    catch (e) { toast(e.message, 'err'); }
  }
  async function cancelLast() {
    if (!last) return;
    if (!await confirmDlg(`Sendung ${last.trackingNumbers.join(', ')} beim Frachtführer stornieren?`, { ok: 'Stornieren', danger: true })) return;
    try { await post(`/shipments/${last.id}/cancel`); toast('Sendung storniert', 'ok'); last = null; renderResult(); }
    catch (e) { toast(e.message, 'err'); }
  }

  function reset() {
    // Frachtführerwahl bleibt für die nächste Sendung stehen
    draft = emptyDraft({ carrier: draft.carrier, carrierAccountId: draft.carrierAccountId, product: draft.product });
    order = null; pickupNote = null; detectOff = '';
    clear(orderInfo); clear(msgsBox);
    rebuild();
    scan.focus();
  }

  function renderPrinterInfo() {
    const s = st();
    const p = s ? printer(s.labelPrinterId) : null;
    clear(printerInfo, s ? `Packplatz ${s.name} · Etikettendrucker: ${p ? `${p.name}${p.language === 'ZPL' ? ` (ZPL, ${p.dpi} dpi)` : ''}` : 'Browser-Druck (PDF)'}` : 'Kein Packplatz gewählt – Druck über den Browser (PDF)');
  }

  function rebuild() {
    $('[data-path="reference"]', root).value = draft.reference || '';
    $('[data-path="reference2"]', root).value = draft.reference2 || '';
    shipDate.value = draft.shipDate;
    renderConsignee(); renderCarrier(); renderParcels(); renderCustoms(); renderDg(); renderPrinterInfo();
    clear(offersBox); onChange();
  }

  // --- Seitenaufbau --------------------------------------------------------------------
  clear(root, h('div.page',
    h('div.panel', h('div.scanbar',
      h('label.field.scan', h('span', 'Scan'), scan),
      h('label.field', { style: { width: '150px' } }, h('span', 'Referenz'), inp('reference')),
      h('label.field', { style: { width: '150px' } }, h('span', 'Referenz 2'), inp('reference2')),
      h('label.field', { style: { width: '150px' } }, h('span', 'Versanddatum'), shipDate),
      orderInfo)),
    h('div.ship',
      h('div.panel', h('div.panel-h', h('h2', 'Empfänger')), h('div.panel-b', consigneeBox)),
      h('div.stack',
        h('div.panel', h('div.panel-h', h('h2', 'Frachtführer & Produkt')), h('div.panel-b', carrierBox)),
        h('div.panel', h('div.panel-h', h('h2', 'Packstücke')), h('div.panel-b', parcelsBox)),
        h('div.panel', h('div.panel-h', h('h2', 'Zusatzleistungen')), h('div.panel-b.stack', servicesBox, dgBox)),
        customsPanel),
      h('div.stack.col3',
        h('div.panel', h('div.panel-h', h('h2', 'Frachtkosten')), h('div.panel-b', offersBox)),
        h('div.panel', h('div.panel-b.stack', msgsBox, h('div.row.wrap', btnPrint, btnCheck, btnNew), printerInfo)),
        resultBox))));

  rebuild();
  setTimeout(() => scan.focus(), 50);
  const pending = sessionStorage.getItem('vz.scan');
  if (pending) { sessionStorage.removeItem('vz.scan'); loadOrder(pending); }

  // --- Tastatur ---------------------------------------------------------------------------
  const keys = (e) => {
    if (document.querySelector('.modal-bg')) return;
    const map = { F2: () => reset(), F3: () => scan.focus(), F4: () => check(true), F6: () => weigh(), F8: () => reprint(), F9: () => submit() };
    if (map[e.key]) { e.preventDefault(); map[e.key](); }
    else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(); }
  };
  document.addEventListener('keydown', keys);
  const ctx = () => { draft = emptyDraft(); rebuild(); };
  window.addEventListener('vz:context', ctx);
  return () => { document.removeEventListener('keydown', keys); window.removeEventListener('vz:context', ctx); };
}

