// Waage über Web Serial (Chrome/Edge, https oder localhost). Protokoll konfigurierbar unter Admin → Einstellungen.
let port = null;

export const scaleSupported = () => 'serial' in navigator;

async function getPort(cfg) {
  if (port) return port;
  const ports = await navigator.serial.getPorts();
  port = ports[0] || await navigator.serial.requestPort();
  await port.open({ baudRate: Number(cfg.baudRate) || 9600, dataBits: Number(cfg.dataBits) || 8, parity: cfg.parity || 'none', stopBits: Number(cfg.stopBits) || 1 });
  return port;
}

/** Liest ein Gewicht in kg. cfg: { baudRate, command, pattern, unit } */
export async function readWeight(cfg = {}, timeoutMs = 3000) {
  if (!scaleSupported()) throw new Error('Dieser Browser unterstützt keine serielle Schnittstelle (Chrome oder Edge verwenden)');
  const p = await getPort(cfg);
  if (cfg.command) {
    const w = p.writable.getWriter();
    await w.write(new TextEncoder().encode(cfg.command.replace(/\\r/g, '\r').replace(/\\n/g, '\n').replace(/\\x([0-9a-f]{2})/gi, (_, x) => String.fromCharCode(parseInt(x, 16)))));
    w.releaseLock();
  }
  const reader = p.readable.getReader();
  const re = new RegExp(cfg.pattern || '([0-9]+[.,][0-9]+)\\s*kg', 'i');
  let buf = '';
  const timer = setTimeout(() => reader.cancel(), timeoutMs);
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += new TextDecoder().decode(value);
      const m = re.exec(buf);
      if (m) {
        let n = Number(m[1].replace(',', '.'));
        if (/^g$/i.test(cfg.unit || '')) n /= 1000;
        return n;
      }
      if (buf.length > 2000) buf = buf.slice(-500);
    }
  } finally { clearTimeout(timer); reader.releaseLock(); }
  throw new Error('Keine Gewichtsangabe von der Waage erhalten');
}

export async function forgetScale() {
  try { await port?.close(); } catch { /* */ }
  port = null;
}
