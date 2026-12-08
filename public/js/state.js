// Gemeinsamer Zustand der Oberfläche
import { get, put } from './api.js';

export const state = {
  user: null,
  meta: null,
  stationId: null,
  clientId: null,
};

function ls(key, val) {
  try {
    if (val === undefined) return localStorage.getItem(key);
    if (val === null) localStorage.removeItem(key); else localStorage.setItem(key, val);
  } catch { return null; }
  return null;
}

export async function loadMeta() {
  state.meta = await get('/meta');
  const st = Number(ls('vz.station')) || state.user?.stationId || state.meta.stations[0]?.id || null;
  state.stationId = state.meta.stations.some(s => s.id === st) ? st : state.meta.stations[0]?.id ?? null;
  const cl = Number(ls('vz.client')) || state.user?.clientId || station()?.clientId || state.meta.clients[0]?.id || null;
  state.clientId = state.meta.clients.some(c => c.id === cl) ? cl : state.meta.clients[0]?.id ?? null;
  return state.meta;
}

export function station() { return state.meta?.stations.find(s => s.id === state.stationId) || null; }
export function printer(id) { return state.meta?.printers.find(p => p.id === id) || null; }
export function carrier(id) { return state.meta?.carriers.find(c => c.id === id) || null; }
export function client() { return state.meta?.clients.find(c => c.id === state.clientId) || null; }
export function accounts(clientId = state.clientId) { return state.meta?.accounts.filter(a => a.clientId === clientId) || []; }

export async function setStation(id) {
  state.stationId = id || null;
  ls('vz.station', id ? String(id) : null);
  if (state.user?.role !== 'leser') await put('/me/station', { stationId: id || null }).catch(() => {});
}
export function setClient(id) { state.clientId = id || null; ls('vz.client', id ? String(id) : null); }

export const can = (role) => {
  const rank = { leser: 1, versand: 2, admin: 3 };
  return (rank[state.user?.role] || 0) >= rank[role];
};
