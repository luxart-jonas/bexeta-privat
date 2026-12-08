// Minimaler ZIP-Packer (ohne Kompression – PDFs sind bereits komprimiert). Kein Server, keine Bibliothek.

const CRC_TABELLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(daten) {
  let c = 0xffffffff;
  for (let i = 0; i < daten.length; i++) c = CRC_TABELLE[(c ^ daten[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** dateien: [{ name: 'ordner/datei.pdf', daten: Uint8Array }] → ZIP als Uint8Array */
export function zipErstellen(dateien) {
  const enc = new TextEncoder();
  const jetzt = new Date();
  const zeit = (jetzt.getHours() << 11) | (jetzt.getMinutes() << 5) | (jetzt.getSeconds() >> 1);
  const datum = ((jetzt.getFullYear() - 1980) << 9) | ((jetzt.getMonth() + 1) << 5) | jetzt.getDate();
  const teile = []; const verzeichnis = [];
  let offset = 0;
  for (const f of dateien) {
    const name = enc.encode(f.name);
    const crc = crc32(f.daten); const n = f.daten.length;
    const lokal = new DataView(new ArrayBuffer(30));
    lokal.setUint32(0, 0x04034b50, true); lokal.setUint16(4, 20, true); lokal.setUint16(6, 0x0800, true); // UTF-8-Namen
    lokal.setUint16(8, 0, true); lokal.setUint16(10, zeit, true); lokal.setUint16(12, datum, true);
    lokal.setUint32(14, crc, true); lokal.setUint32(18, n, true); lokal.setUint32(22, n, true);
    lokal.setUint16(26, name.length, true); lokal.setUint16(28, 0, true);
    teile.push(new Uint8Array(lokal.buffer), name, f.daten);
    const z = new DataView(new ArrayBuffer(46));
    z.setUint32(0, 0x02014b50, true); z.setUint16(4, 20, true); z.setUint16(6, 20, true); z.setUint16(8, 0x0800, true);
    z.setUint16(10, 0, true); z.setUint16(12, zeit, true); z.setUint16(14, datum, true);
    z.setUint32(16, crc, true); z.setUint32(20, n, true); z.setUint32(24, n, true);
    z.setUint16(28, name.length, true); z.setUint32(42, offset, true);
    verzeichnis.push(new Uint8Array(z.buffer), name);
    offset += 30 + name.length + n;
  }
  const groesse = verzeichnis.reduce((s, u) => s + u.length, 0);
  const ende = new DataView(new ArrayBuffer(22));
  ende.setUint32(0, 0x06054b50, true); ende.setUint16(8, dateien.length, true); ende.setUint16(10, dateien.length, true);
  ende.setUint32(12, groesse, true); ende.setUint32(16, offset, true);
  const alle = [...teile, ...verzeichnis, new Uint8Array(ende.buffer)];
  const out = new Uint8Array(alle.reduce((s, u) => s + u.length, 0));
  let pos = 0;
  for (const u of alle) { out.set(u, pos); pos += u.length; }
  return out;
}
