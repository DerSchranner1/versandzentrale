// Länderdaten – gemeinsam für Browser und Server
const ISO = 'AD:AND,AE:ARE,AF:AFG,AG:ATG,AI:AIA,AL:ALB,AM:ARM,AO:AGO,AQ:ATA,AR:ARG,AS:ASM,AT:AUT,AU:AUS,AW:ABW,AX:ALA,AZ:AZE,BA:BIH,BB:BRB,BD:BGD,BE:BEL,BF:BFA,BG:BGR,BH:BHR,BI:BDI,BJ:BEN,BL:BLM,BM:BMU,BN:BRN,BO:BOL,BQ:BES,BR:BRA,BS:BHS,BT:BTN,BV:BVT,BW:BWA,BY:BLR,BZ:BLZ,CA:CAN,CC:CCK,CD:COD,CF:CAF,CG:COG,CH:CHE,CI:CIV,CK:COK,CL:CHL,CM:CMR,CN:CHN,CO:COL,CR:CRI,CU:CUB,CV:CPV,CW:CUW,CX:CXR,CY:CYP,CZ:CZE,DE:DEU,DJ:DJI,DK:DNK,DM:DMA,DO:DOM,DZ:DZA,EC:ECU,EE:EST,EG:EGY,EH:ESH,ER:ERI,ES:ESP,ET:ETH,FI:FIN,FJ:FJI,FK:FLK,FM:FSM,FO:FRO,FR:FRA,GA:GAB,GB:GBR,GD:GRD,GE:GEO,GF:GUF,GG:GGY,GH:GHA,GI:GIB,GL:GRL,GM:GMB,GN:GIN,GP:GLP,GQ:GNQ,GR:GRC,GS:SGS,GT:GTM,GU:GUM,GW:GNB,GY:GUY,HK:HKG,HM:HMD,HN:HND,HR:HRV,HT:HTI,HU:HUN,ID:IDN,IE:IRL,IL:ISR,IM:IMN,IN:IND,IO:IOT,IQ:IRQ,IR:IRN,IS:ISL,IT:ITA,JE:JEY,JM:JAM,JO:JOR,JP:JPN,KE:KEN,KG:KGZ,KH:KHM,KI:KIR,KM:COM,KN:KNA,KP:PRK,KR:KOR,KW:KWT,KY:CYM,KZ:KAZ,LA:LAO,LB:LBN,LC:LCA,LI:LIE,LK:LKA,LR:LBR,LS:LSO,LT:LTU,LU:LUX,LV:LVA,LY:LBY,MA:MAR,MC:MCO,MD:MDA,ME:MNE,MF:MAF,MG:MDG,MH:MHL,MK:MKD,ML:MLI,MM:MMR,MN:MNG,MO:MAC,MP:MNP,MQ:MTQ,MR:MRT,MS:MSR,MT:MLT,MU:MUS,MV:MDV,MW:MWI,MX:MEX,MY:MYS,MZ:MOZ,NA:NAM,NC:NCL,NE:NER,NF:NFK,NG:NGA,NI:NIC,NL:NLD,NO:NOR,NP:NPL,NR:NRU,NU:NIU,NZ:NZL,OM:OMN,PA:PAN,PE:PER,PF:PYF,PG:PNG,PH:PHL,PK:PAK,PL:POL,PM:SPM,PN:PCN,PR:PRI,PS:PSE,PT:PRT,PW:PLW,PY:PRY,QA:QAT,RE:REU,RO:ROU,RS:SRB,RU:RUS,RW:RWA,SA:SAU,SB:SLB,SC:SYC,SD:SDN,SE:SWE,SG:SGP,SH:SHN,SI:SVN,SJ:SJM,SK:SVK,SL:SLE,SM:SMR,SN:SEN,SO:SOM,SR:SUR,SS:SSD,ST:STP,SV:SLV,SX:SXM,SY:SYR,SZ:SWZ,TC:TCA,TD:TCD,TF:ATF,TG:TGO,TH:THA,TJ:TJK,TK:TKL,TL:TLS,TM:TKM,TN:TUN,TO:TON,TR:TUR,TT:TTO,TV:TUV,TW:TWN,TZ:TZA,UA:UKR,UG:UGA,UM:UMI,US:USA,UY:URY,UZ:UZB,VA:VAT,VC:VCT,VE:VEN,VG:VGB,VI:VIR,VN:VNM,VU:VUT,WF:WLF,WS:WSM,XK:XKX,YE:YEM,YT:MYT,ZA:ZAF,ZM:ZMB,ZW:ZWE';

export const ISO3 = Object.fromEntries(ISO.split(',').map(p => p.split(':')));
export const ISO2_FROM_3 = Object.fromEntries(Object.entries(ISO3).map(([a, b]) => [b, a]));

export const EU = new Set('AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE'.split(' '));

/** Postleitzahl-Formate (Regex) für häufige Zielländer */
export const POSTAL_PATTERNS = {
  DE: /^\d{5}$/, AT: /^\d{4}$/, CH: /^\d{4}$/, LI: /^\d{4}$/, LU: /^(L-?)?\d{4}$/i, BE: /^\d{4}$/, NL: /^\d{4}\s?[A-Z]{2}$/i,
  FR: /^\d{5}$/, MC: /^980\d{2}$/, IT: /^\d{5}$/, ES: /^\d{5}$/, PT: /^\d{4}-?\d{3}$/, DK: /^\d{4}$/, SE: /^\d{3}\s?\d{2}$/,
  NO: /^\d{4}$/, FI: /^\d{5}$/, PL: /^\d{2}-?\d{3}$/, CZ: /^\d{3}\s?\d{2}$/, SK: /^\d{3}\s?\d{2}$/, HU: /^\d{4}$/, SI: /^\d{4}$/,
  HR: /^\d{5}$/, RO: /^\d{6}$/, BG: /^\d{4}$/, GR: /^\d{3}\s?\d{2}$/, EE: /^\d{5}$/, LV: /^(LV-?)?\d{4}$/i, LT: /^(LT-?)?\d{5}$/i,
  IE: /^([AC-FHKNPRTV-Y]\d{2}|D6W)\s?[0-9AC-FHKNPRTV-Y]{4}$/i, GB: /^[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2}$/i,
  US: /^\d{5}(-\d{4})?$/, CA: /^[A-Z]\d[A-Z]\s?\d[A-Z]\d$/i, AU: /^\d{4}$/, MT: /^[A-Z]{3}\s?\d{4}$/i, CY: /^\d{4}$/,
};

let displayNames = null;
try { displayNames = new Intl.DisplayNames(['de'], { type: 'region' }); } catch { /* ohne ICU */ }

export function countryName(iso2) {
  if (!iso2) return '';
  try { return displayNames?.of(iso2) || iso2; } catch { return iso2; }
}

/** Liste aller Länder, Deutschland und Nachbarn zuerst */
export function countryList() {
  const top = ['DE', 'AT', 'CH', 'NL', 'BE', 'LU', 'FR', 'IT', 'PL', 'CZ', 'DK'];
  const rest = Object.keys(ISO3).filter(c => !top.includes(c))
    .map(c => ({ code: c, name: countryName(c) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'de'));
  return [...top.map(c => ({ code: c, name: countryName(c) })), ...rest];
}

export function toIso3(iso2) {
  return ISO3[String(iso2 || '').toUpperCase()] || null;
}

/** Zollinhaltserklärung nötig? (Nicht-EU-Ziel bei Versand aus der EU) */
export function needsCustoms(from, to) {
  from = String(from || 'DE').toUpperCase(); to = String(to || '').toUpperCase();
  if (!to || from === to) return false;
  return !(EU.has(from) && EU.has(to));
}

export function checkPostalCode(country, postal) {
  const re = POSTAL_PATTERNS[String(country || '').toUpperCase()];
  if (!re) return true;
  return re.test(String(postal || '').trim());
}
