// Erzeugt ein kleines, lizenzfreies RGB-ICC-Profil (v2, sRGB-Primärfarben, Gamma 2.2)
// für den OutputIntent, den PDF/A-3 bei Verwendung von RGB-Farben verlangt.
// Selbst erzeugt, damit kein fremdes (urheberrechtlich geschütztes) Profil
// mit dem Produkt ausgeliefert werden muss.

export function erzeugeIccProfil() {
  const tags = [];
  const s15 = (v) => Math.round(v * 65536);

  const ascii = (s) => [...s].map((c) => c.charCodeAt(0));
  const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const i32 = (n) => u32(n < 0 ? n + 2 ** 32 : n);
  const pad4 = (arr) => { while (arr.length % 4) arr.push(0); return arr; };

  const xyz = (x, y, z) => [...ascii('XYZ '), 0, 0, 0, 0, ...i32(s15(x)), ...i32(s15(y)), ...i32(s15(z))];
  const name = 'Rechnungs App RGB (sRGB-Primaerfarben, Gamma 2.2)';
  const desc = pad4([
    ...ascii('desc'), 0, 0, 0, 0,
    ...u32(name.length + 1), ...ascii(name), 0,
    0, 0, 0, 0, 0, 0, 0, 0, // Unicode: Sprache + Länge 0
    0, 0, 0, ...new Array(67).fill(0), // ScriptCode
  ]);
  const cprt = pad4([...ascii('text'), 0, 0, 0, 0, ...ascii('No copyright, use freely'), 0]);
  const curv = pad4([...ascii('curv'), 0, 0, 0, 0, ...u32(1), 0x02, 0x33]); // Gamma 2.2 (u8Fixed8)

  const daten = [
    ['desc', desc], ['cprt', cprt],
    ['wtpt', xyz(0.9642, 1.0, 0.8249)],
    ['rXYZ', xyz(0.4361, 0.2225, 0.0139)],
    ['gXYZ', xyz(0.3851, 0.7169, 0.0971)],
    ['bXYZ', xyz(0.1431, 0.0606, 0.7141)],
    ['rTRC', curv], ['gTRC', curv], ['bTRC', curv],
  ];

  const tabelleGroesse = 4 + daten.length * 12;
  let offset = 128 + tabelleGroesse;
  const koerper = [];
  const tabelle = [...u32(daten.length)];
  let curvOffset = null;
  for (const [sig, bytes] of daten) {
    let off;
    if (bytes === curv && curvOffset !== null) off = curvOffset;
    else { off = offset; koerper.push(...bytes); offset += bytes.length; if (bytes === curv) curvOffset = off; }
    tabelle.push(...ascii(sig), ...u32(off), ...u32(bytes === curv ? 14 : bytes.length));
    tags.push(sig);
  }
  const gesamt = 128 + tabelleGroesse + koerper.length;
  const kopf = [
    ...u32(gesamt), 0, 0, 0, 0, 0x02, 0x10, 0, 0,
    ...ascii('mntr'), ...ascii('RGB '), ...ascii('XYZ '),
    0x07, 0xea, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0, // 2026-01-01
    ...ascii('acsp'), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, // attributes
    0, 0, 0, 0, // intent perceptual
    ...i32(s15(0.9642)), ...i32(s15(1.0)), ...i32(s15(0.8249)),
    0, 0, 0, 0, // creator
    ...new Array(16 + 28).fill(0),
  ];
  return new Uint8Array([...kopf, ...tabelle, ...koerper]);
}
