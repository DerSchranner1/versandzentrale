// Minimaler ZIP-Leser (unkomprimiert und Deflate) – für Routendatenbanken der Frachtführer
import zlib from 'node:zlib';

const MAX_TOTAL = 600 * 1024 * 1024;   // Schutz vor „ZIP-Bomben“

export function unzip(buf) {
  let total = 0;
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Keine gültige ZIP-Datei');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = {};
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('ZIP-Inhaltsverzeichnis beschädigt');
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    const start = localOff + 30 + buf.readUInt16LE(localOff + 26) + buf.readUInt16LE(localOff + 28);
    const data = buf.subarray(start, start + compSize);
    if (!name.endsWith('/')) {
      if (method === 0) files[name] = Buffer.from(data);
      else if (method === 8) files[name] = zlib.inflateRawSync(data, { maxOutputLength: MAX_TOTAL - total });
      else throw new Error(`ZIP-Kompressionsverfahren ${method} wird nicht unterstützt (${name})`);
      total += files[name].length;
      if (total > MAX_TOTAL) throw new Error('ZIP-Inhalt zu groß');
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}
