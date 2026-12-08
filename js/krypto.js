// Ende-zu-Ende-Verschlüsselung für Bexeta – nur mit der eingebauten WebCrypto (Browser und Node).
//
// Prinzip (wie bei Passwort-Managern):
//  • Ein zufälliger DATENSCHLÜSSEL (AES-256-GCM) verschlüsselt alle Rechnungen, Kunden, PDFs …
//    Er verlässt das Gerät nie im Klartext.
//  • Auf dem Server liegt er nur VERPACKT: einmal mit dem Passwort, einmal mit dem Wiederherstellungsschlüssel.
//  • Das Login-Passwort für Supabase wird getrennt abgeleitet (anderes Salz) – der Server kann daraus den
//    Datenschlüssel nicht berechnen.
//  • „Passwort vergessen“: Auf jedem Gerät, auf dem man noch angemeldet ist, liegt der Datenschlüssel bereits
//    und wird mit dem neuen Passwort neu verpackt. Sonst hilft der Wiederherstellungsschlüssel.

const enc = new TextEncoder();
const dec = new TextDecoder();
const krypto = globalThis.crypto;
export const KDF_ITERATIONEN = 600000;          // PBKDF2-SHA-256 für Passwörter (OWASP-Empfehlung)
const KDF_ITERATIONEN_WIEDERHERSTELLUNG = 100000; // Wiederherstellungsschlüssel ist selbst schon zufällig

// ---- kleine Helfer
export const zuBase64 = (u8) => {
  let s = ''; const bytes = u8 instanceof Uint8Array ? u8 : new Uint8Array(u8);
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
export const ausBase64 = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const zufall = (n) => krypto.getRandomValues(new Uint8Array(n));
const verbinde = (a, b) => { const out = new Uint8Array(a.length + b.length); out.set(a, 0); out.set(b, a.length); return out; };

async function pbkdf2Bits(geheimnis, salz, iterationen) {
  const basis = await krypto.subtle.importKey('raw', enc.encode(geheimnis), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await krypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: salz, iterations: iterationen }, basis, 256));
}
async function verpackSchluessel(geheimnis, salz, iterationen) {
  const bits = await pbkdf2Bits(geheimnis, salz, iterationen);
  return krypto.subtle.importKey('raw', bits, 'AES-GCM', false, ['wrapKey', 'unwrapKey']);
}

/** Login-Passwort für Supabase: aus dem echten Passwort abgeleitet, der Server sieht das Passwort selbst nie. */
export async function loginPasswort(passwort, email) {
  const bits = await pbkdf2Bits(passwort, enc.encode(`bexeta-login|${String(email).trim().toLowerCase()}`), KDF_ITERATIONEN);
  return zuBase64(bits);
}

/** Neuer zufälliger Datenschlüssel. */
export const neuerDatenschluessel = () => krypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);

/** Wiederherstellungsschlüssel zum Ausdrucken: 6 × 5 Zeichen, gut lesbar (keine 0/O, 1/I). */
export function neuerWiederherstellungsschluessel() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const b = zufall(30);
  const z = [...b].map((x) => alphabet[x % 32]).join('');
  return z.match(/.{5}/g).join('-');
}
const normiere = (code) => String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

async function verpacke(dek, geheimnis, salz, iterationen) {
  const kek = await verpackSchluessel(geheimnis, salz, iterationen);
  const iv = zufall(12);
  const ct = new Uint8Array(await krypto.subtle.wrapKey('raw', dek, kek, { name: 'AES-GCM', iv }));
  return zuBase64(verbinde(iv, ct));
}
async function entpacke(verpackt, geheimnis, salz, iterationen) {
  const roh = ausBase64(verpackt);
  const kek = await verpackSchluessel(geheimnis, salz, iterationen);
  try {
    return await krypto.subtle.unwrapKey('raw', roh.subarray(12), kek, { name: 'AES-GCM', iv: roh.subarray(0, 12) },
      { name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
  } catch { throw new Error('Falsches Passwort oder falscher Wiederherstellungsschlüssel.'); }
}

/**
 * Schlüsselmaterial für den Server erzeugen: Datenschlüssel einmal mit Passwort, einmal mit Wiederherstellungsschlüssel verpackt.
 * Rückgabe: { eintrag: {kdf, dek_passwort, dek_wiederherstellung}, dek, wiederherstellung }
 */
export async function schluesselAnlegen(passwort, dek = null) {
  dek ||= await neuerDatenschluessel();
  const wiederherstellung = neuerWiederherstellungsschluessel();
  const kdf = { alg: 'PBKDF2-SHA256', iterationen: KDF_ITERATIONEN, salz: zuBase64(zufall(16)), salz_wh: zuBase64(zufall(16)), iterationen_wh: KDF_ITERATIONEN_WIEDERHERSTELLUNG };
  const eintrag = {
    kdf,
    dek_passwort: await verpacke(dek, passwort, ausBase64(kdf.salz), kdf.iterationen),
    dek_wiederherstellung: await verpacke(dek, normiere(wiederherstellung), ausBase64(kdf.salz_wh), kdf.iterationen_wh),
  };
  return { eintrag, dek, wiederherstellung };
}

/** Datenschlüssel mit dem Passwort öffnen. */
export const mitPasswortOeffnen = (eintrag, passwort) => entpacke(eintrag.dek_passwort, passwort, ausBase64(eintrag.kdf.salz), eintrag.kdf.iterationen);
/** Datenschlüssel mit dem Wiederherstellungsschlüssel öffnen. */
export const mitWiederherstellungOeffnen = (eintrag, code) => entpacke(eintrag.dek_wiederherstellung, normiere(code), ausBase64(eintrag.kdf.salz_wh), eintrag.kdf.iterationen_wh);

/** Neues Passwort: denselben Datenschlüssel neu verpacken (Daten bleiben unverändert). */
export async function passwortNeuVerpacken(eintrag, dek, neuesPasswort) {
  const salz = zufall(16);
  return { ...eintrag, kdf: { ...eintrag.kdf, salz: zuBase64(salz), iterationen: KDF_ITERATIONEN }, dek_passwort: await verpacke(dek, neuesPasswort, salz, KDF_ITERATIONEN) };
}

// ---- Daten ver- und entschlüsseln (AES-256-GCM, zufälliger IV je Datensatz)
export async function verschluesseleBytes(dek, bytes, zusatz = '') {
  const iv = zufall(12);
  const ct = new Uint8Array(await krypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(zusatz) }, dek, bytes));
  return verbinde(iv, ct);
}
export async function entschluesseleBytes(dek, daten, zusatz = '') {
  const u8 = daten instanceof Uint8Array ? daten : new Uint8Array(daten);
  try {
    return new Uint8Array(await krypto.subtle.decrypt({ name: 'AES-GCM', iv: u8.subarray(0, 12), additionalData: enc.encode(zusatz) }, dek, u8.subarray(12)));
  } catch { throw new Error('Daten konnten nicht entschlüsselt werden (falscher Schlüssel oder beschädigt).'); }
}
/** Objekt → verschlüsselter Text. `zusatz` (z. B. „kunden/123“) bindet den Inhalt an seinen Platz – Vertauschen fällt auf. */
export const verschluessele = async (dek, obj, zusatz = '') => zuBase64(await verschluesseleBytes(dek, enc.encode(JSON.stringify(obj)), zusatz));
export const entschluessele = async (dek, text, zusatz = '') => JSON.parse(dec.decode(await entschluesseleBytes(dek, ausBase64(text), zusatz)));

/** Neuen Wiederherstellungsschlüssel für denselben Datenschlüssel (der alte wird damit ungültig). */
export async function wiederherstellungNeuVerpacken(eintrag, dek) {
  const code = neuerWiederherstellungsschluessel();
  const salz = zufall(16);
  const kdf = { ...eintrag.kdf, salz_wh: zuBase64(salz), iterationen_wh: KDF_ITERATIONEN_WIEDERHERSTELLUNG };
  return { code, kdf, dek_wiederherstellung: await verpacke(dek, normiere(code), salz, KDF_ITERATIONEN_WIEDERHERSTELLUNG) };
}
