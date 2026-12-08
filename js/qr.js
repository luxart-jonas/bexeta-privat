// QR-Code-Erzeuger (Byte-Modus, Fehlerkorrektur M) – für den GiroCode (EPC-QR) auf Rechnungen.
// Kompakte Umsetzung des QR-Standards (ISO/IEC 18004) nach dem Vorbild von Nayuki „QR Code generator“ (MIT).
// Kein Server, keine Bibliothek.

const ECC_M = [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28];
const BLOECKE_M = [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49];

const rohModule = (v) => {
  let r = (16 * v + 128) * v + 64;
  if (v >= 2) { const n = Math.floor(v / 7) + 2; r -= (25 * n - 10) * n - 55; if (v >= 7) r -= 36; }
  return r;
};
const datenCodewoerter = (v) => Math.floor(rohModule(v) / 8) - ECC_M[v] * BLOECKE_M[v];

function gfMal(x, y) {
  let z = 0;
  for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11d); z ^= ((y >>> i) & 1) * x; }
  return z;
}
function rsTeiler(grad) {
  const r = new Array(grad).fill(0); r[grad - 1] = 1;
  let wurzel = 1;
  for (let i = 0; i < grad; i++) {
    for (let j = 0; j < r.length; j++) { r[j] = gfMal(r[j], wurzel); if (j + 1 < r.length) r[j] ^= r[j + 1]; }
    wurzel = gfMal(wurzel, 0x02);
  }
  return r;
}
function rsRest(daten, teiler) {
  const r = teiler.map(() => 0);
  for (const b of daten) {
    const faktor = b ^ r.shift(); r.push(0);
    teiler.forEach((c, i) => { r[i] ^= gfMal(c, faktor); });
  }
  return r;
}
const bit = (x, i) => ((x >>> i) & 1) !== 0;

/** Liefert die Modul-Matrix (Array von Zeilen mit true = dunkel). */
export function qrMatrix(text) {
  const bytes = new TextEncoder().encode(text);
  let v = 1;
  for (; v <= 40; v++) if (4 + (v < 10 ? 8 : 16) + bytes.length * 8 <= datenCodewoerter(v) * 8) break;
  if (v > 40) throw new Error('Text zu lang für einen QR-Code');

  // Datenbits
  const bits = [];
  const schiebe = (wert, n) => { for (let i = n - 1; i >= 0; i--) bits.push((wert >>> i) & 1); };
  schiebe(4, 4); schiebe(bytes.length, v < 10 ? 8 : 16);
  for (const b of bytes) schiebe(b, 8);
  const kap = datenCodewoerter(v) * 8;
  schiebe(0, Math.min(4, kap - bits.length));
  schiebe(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < kap; pad ^= 0xec ^ 0x11) schiebe(pad, 8);
  const daten = [];
  for (let i = 0; i < bits.length; i += 8) { let x = 0; for (let j = 0; j < 8; j++) x = (x << 1) | bits[i + j]; daten.push(x); }

  // Fehlerkorrektur und Verschränkung
  const nb = BLOECKE_M[v]; const eccLen = ECC_M[v]; const roh = Math.floor(rohModule(v) / 8);
  const kurze = nb - (roh % nb); const kurzLen = Math.floor(roh / nb);
  const teiler = rsTeiler(eccLen);
  const bloecke = [];
  for (let i = 0, k = 0; i < nb; i++) {
    const dat = daten.slice(k, k + kurzLen - eccLen + (i < kurze ? 0 : 1)); k += dat.length;
    const ecc = rsRest(dat, teiler);
    if (i < kurze) dat.push(0);
    bloecke.push(dat.concat(ecc));
  }
  const codewoerter = [];
  for (let i = 0; i < bloecke[0].length; i++) bloecke.forEach((b, j) => { if (i !== kurzLen - eccLen || j >= kurze) codewoerter.push(b[i]); });

  // Matrix
  const n = v * 4 + 17;
  const m = Array.from({ length: n }, () => new Array(n).fill(false));
  const fest = Array.from({ length: n }, () => new Array(n).fill(false));
  const setze = (x, y, dunkel) => { m[y][x] = dunkel; fest[y][x] = true; };
  for (let i = 0; i < n; i++) { setze(6, i, i % 2 === 0); setze(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [n - 4, 3], [3, n - 4]]) {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const d = Math.max(Math.abs(dx), Math.abs(dy)); const x = cx + dx; const y = cy + dy;
      if (x >= 0 && x < n && y >= 0 && y < n) setze(x, y, d !== 2 && d !== 4);
    }
  }
  if (v > 1) {
    const anz = Math.floor(v / 7) + 2;
    const schritt = v === 32 ? 26 : Math.ceil((v * 4 + 4) / (anz * 2 - 2)) * 2;
    const pos = [6];
    for (let p = n - 7; pos.length < anz; p -= schritt) pos.splice(1, 0, p);
    for (let i = 0; i < anz; i++) for (let j = 0; j < anz; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === anz - 1) || (i === anz - 1 && j === 0)) continue;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) setze(pos[i] + dx, pos[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  }
  const formatBits = (maske) => {
    const d = (0 << 3) | maske; // Fehlerkorrektur M = 00
    let rest = d;
    for (let i = 0; i < 10; i++) rest = (rest << 1) ^ ((rest >>> 9) * 0x537);
    const b = ((d << 10) | rest) ^ 0x5412;
    for (let i = 0; i <= 5; i++) setze(8, i, bit(b, i));
    setze(8, 7, bit(b, 6)); setze(8, 8, bit(b, 7)); setze(7, 8, bit(b, 8));
    for (let i = 9; i < 15; i++) setze(14 - i, 8, bit(b, i));
    for (let i = 0; i < 8; i++) setze(n - 1 - i, 8, bit(b, i));
    for (let i = 8; i < 15; i++) setze(8, n - 15 + i, bit(b, i));
    setze(8, n - 8, true);
  };
  formatBits(0);
  if (v >= 7) {
    let rest = v;
    for (let i = 0; i < 12; i++) rest = (rest << 1) ^ ((rest >>> 11) * 0x1f25);
    const b = (v << 12) | rest;
    for (let i = 0; i < 18; i++) { const a = n - 11 + (i % 3); const c = Math.floor(i / 3); setze(a, c, bit(b, i)); setze(c, a, bit(b, i)); }
  }
  // Codewörter im Zickzack eintragen
  let i = 0;
  for (let rechts = n - 1; rechts >= 1; rechts -= 2) {
    if (rechts === 6) rechts = 5;
    for (let vert = 0; vert < n; vert++) for (let j = 0; j < 2; j++) {
      const x = rechts - j; const hoch = ((rechts + 1) & 2) === 0; const y = hoch ? n - 1 - vert : vert;
      if (!fest[y][x] && i < codewoerter.length * 8) { m[y][x] = bit(codewoerter[i >>> 3], 7 - (i & 7)); i++; }
    }
  }
  // Maske mit der geringsten Strafpunktzahl wählen
  const maskiere = (k) => {
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      if (fest[y][x]) continue;
      const inv = [(x + y) % 2 === 0, y % 2 === 0, x % 3 === 0, (x + y) % 3 === 0, (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
        ((x * y) % 2) + ((x * y) % 3) === 0, (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (((x + y) % 2) + ((x * y) % 3)) % 2 === 0][k];
      if (inv) m[y][x] = !m[y][x];
    }
  };
  const strafe = () => {
    let p = 0; let dunkel = 0;
    for (let a = 0; a < n; a++) {
      let laufZ = 1; let laufS = 1;
      for (let b = 1; b < n; b++) {
        if (m[a][b] === m[a][b - 1]) { laufZ++; if (laufZ === 5) p += 3; else if (laufZ > 5) p++; } else laufZ = 1;
        if (m[b][a] === m[b - 1][a]) { laufS++; if (laufS === 5) p += 3; else if (laufS > 5) p++; } else laufS = 1;
      }
    }
    for (let y = 0; y < n - 1; y++) for (let x = 0; x < n - 1; x++) {
      const c = m[y][x]; if (c === m[y][x + 1] && c === m[y + 1][x] && c === m[y + 1][x + 1]) p += 3;
    }
    for (const zeile of m) for (const c of zeile) if (c) dunkel++;
    p += Math.floor(Math.abs(dunkel * 20 - n * n * 10) / (n * n)) * 10;
    return p;
  };
  let beste = 0; let min = Infinity;
  for (let k = 0; k < 8; k++) {
    maskiere(k); formatBits(k);
    const p = strafe(); if (p < min) { min = p; beste = k; }
    maskiere(k);
  }
  maskiere(beste); formatBits(beste);
  return m;
}

/** QR als SVG (für die Vorschau im Browser). */
export function qrSvg(text, groesse = 120) {
  const m = qrMatrix(text); const n = m.length; const rand = 4;
  let pfad = '';
  m.forEach((zeile, y) => zeile.forEach((c, x) => { if (c) pfad += `M${x + rand} ${y + rand}h1v1h-1z`; }));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n + 2 * rand} ${n + 2 * rand}" width="${groesse}" height="${groesse}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="${pfad}" fill="#000"/></svg>`;
}

/** GiroCode-Inhalt nach EPC069-12 (Version 002, UTF-8, SEPA-Überweisung). */
export function giroCodeText({ name, iban, bic = '', betragCent, zweck }) {
  const betrag = betragCent > 0 ? `EUR${(betragCent / 100).toFixed(2)}` : '';
  return ['BCD', '002', '1', 'SCT', (bic || '').replace(/\s/g, ''), String(name || '').slice(0, 70), (iban || '').replace(/\s/g, '').toUpperCase(),
    betrag, '', '', String(zweck || '').slice(0, 140)].join('\n');
}
