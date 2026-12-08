// Bexeta-Konto: Anmeldung (Supabase Auth), Lizenz, verschlüsselter Abgleich zwischen Geräten.
// Eigener kleiner Client über die REST-Schnittstellen von Supabase – keine fremde Bibliothek.
// Der Server bekommt NUR verschlüsselte Daten (siehe krypto.js). Lokale Daten bleiben immer die Arbeitsgrundlage.

import * as db from './db.js';
import * as k from './krypto.js';

export const SUPABASE_URL = 'https://mevuxmdnkxfvctrmbpbs.supabase.co';
// Öffentlicher Schlüssel – darf in der App stehen; geschützt wird alles über die Zugriffsregeln (RLS) der Datenbank.
export const SUPABASE_KEY = 'sb_publishable_NTqeBDYJeQF5J5n3tpO61g_9peusvm0';

// Was abgeglichen wird. Bewusst NICHT: Sitzung, Datenschlüssel, Lizenz-Merker, Assistenten-Status, lokale Zähler.
const STORES = ['kunden', 'projekte', 'leistungen', 'zeiteintraege', 'rechnungen', 'angebote'];
const META = ['profil', 'einheiten'];

// ---------- Fehlertexte ----------
const FEHLER = [
  [/invalid login credentials/i, 'E-Mail oder Passwort stimmt nicht.'],
  [/email not confirmed/i, 'Bitte bestätige zuerst deine E-Mail-Adresse – den Link findest du in deinem Postfach.'],
  [/already registered|already been registered/i, 'Zu dieser E-Mail gibt es schon ein Konto – bitte anmelden.'],
  [/rate limit|too many/i, 'Zu viele Versuche – bitte in ein paar Minuten noch einmal.'],
  [/Lizenzcode ungültig/i, 'Dieser Lizenzcode ist ungültig oder wurde schon verwendet.'],
  [/keine Lizenz/i, 'Für dieses Konto ist noch keine Lizenz eingelöst.'],
  [/failed to fetch|networkerror|load failed/i, 'Keine Internetverbindung – bitte später noch einmal.'],
];
const meldung = (text) => (FEHLER.find(([re]) => re.test(text))?.[1]) || text;

// ---------- Sitzung ----------
let sitzung = null;
export const angemeldet = () => !!sitzung;
export const nutzer = () => sitzung?.user || null;
async function sitzungSpeichern(s) {
  sitzung = s ? { access_token: s.access_token, refresh_token: s.refresh_token, expires_at: s.expires_at || Math.floor(Date.now() / 1000) + (s.expires_in || 3600), user: { id: s.user?.id, email: s.user?.email } } : null;
  if (sitzung) await db.speichere('meta', sitzung, 'sitzung'); else await db.loesche('meta', 'sitzung');
}
export async function laden() {
  sitzung = (await db.hole('meta', 'sitzung')) || null;
  return sitzung;
}

async function anfrage(pfad, { methode = 'GET', body, kopf = {}, roh = false, ohneSitzung = false } = {}) {
  if (!ohneSitzung) await gueltigeSitzung();
  const r = await fetch(SUPABASE_URL + pfad, {
    method: methode,
    headers: { apikey: SUPABASE_KEY, ...(sitzung && !ohneSitzung ? { Authorization: `Bearer ${sitzung.access_token}` } : {}),
      ...(body !== undefined && !(body instanceof Uint8Array) ? { 'Content-Type': 'application/json' } : {}), ...kopf },
    body: body === undefined ? undefined : body instanceof Uint8Array ? body : JSON.stringify(body),
  });
  if (!r.ok) {
    let text = await r.text();
    try { const j = JSON.parse(text); text = j.fehler || j.msg || j.message || j.error_description || j.error || text; } catch { /* Text bleibt */ }
    const e = new Error(meldung(text)); e.status = r.status; throw e;
  }
  if (roh) return r;
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}
async function gueltigeSitzung() {
  if (!sitzung) return;
  if (sitzung.expires_at - 60 > Date.now() / 1000) return;
  const neu = await anfrage('/auth/v1/token?grant_type=refresh_token', { methode: 'POST', body: { refresh_token: sitzung.refresh_token }, ohneSitzung: true })
    .catch(async (e) => { if (e.status === 400 || e.status === 401) { await sitzungSpeichern(null); throw new Error('Bitte melde dich erneut an.'); } throw e; });
  await sitzungSpeichern(neu);
}

// ---------- Konto ----------
const ruecksprung = () => location.origin + location.pathname;
/** Neues Konto. Liefert true, wenn sofort angemeldet; false, wenn erst die E-Mail bestätigt werden muss. */
export async function registrieren(email, passwort) {
  const r = await anfrage(`/auth/v1/signup?redirect_to=${encodeURIComponent(ruecksprung())}`, {
    methode: 'POST', ohneSitzung: true, body: { email: email.trim(), password: await k.loginPasswort(passwort, email) } });
  if (r?.access_token) { await sitzungSpeichern(r); return true; }
  if (r?.identities && !r.identities.length) throw new Error(meldung('already registered'));
  return false;
}
export async function anmelden(email, passwort) {
  const r = await anfrage('/auth/v1/token?grant_type=password', { methode: 'POST', ohneSitzung: true,
    body: { email: email.trim(), password: await k.loginPasswort(passwort, email) } });
  await sitzungSpeichern(r);
}
export async function abmelden() {
  try { if (sitzung) await anfrage('/auth/v1/logout', { methode: 'POST' }); } catch { /* egal */ }
  await sitzungSpeichern(null);
  await db.loesche('meta', 'datenschluessel');
}
export const passwortVergessen = (email) => anfrage(`/auth/v1/recover?redirect_to=${encodeURIComponent(ruecksprung())}`, { methode: 'POST', ohneSitzung: true, body: { email: email.trim() } });

/** Rückkehr aus einer E-Mail (Bestätigung oder „Passwort vergessen“): Sitzung aus der Adresse übernehmen. */
export async function linkAuswerten() {
  const h = new URLSearchParams(location.hash.slice(1));
  if (!h.get('access_token')) {
    if (h.get('error_description')) return { fehler: h.get('error_description') };
    return null;
  }
  const token = h.get('access_token');
  const user = await (await fetch(SUPABASE_URL + '/auth/v1/user', { headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${token}` } })).json();
  await sitzungSpeichern({ access_token: token, refresh_token: h.get('refresh_token'), expires_in: Number(h.get('expires_in') || 3600), user });
  history.replaceState(null, '', location.pathname + '#profil');
  return { typ: h.get('type') };
}

// ---------- Lizenz & Schlüssel ----------
export const hatLizenz = () => anfrage('/rest/v1/rpc/hat_lizenz', { methode: 'POST', body: {} });
export const lizenzEinloesen = (code) => anfrage('/rest/v1/rpc/lizenz_einloesen', { methode: 'POST', body: { p_code: code } });
async function schluesselEintrag() {
  const r = await anfrage(`/rest/v1/schluessel?select=kdf,dek_passwort,dek_wiederherstellung&user_id=eq.${sitzung.user.id}`);
  return r?.[0] || null;
}
const schluesselSpeichern = (eintrag, neu) => anfrage(neu ? '/rest/v1/schluessel' : `/rest/v1/schluessel?user_id=eq.${sitzung.user.id}`, {
  methode: neu ? 'POST' : 'PATCH', body: eintrag, kopf: { Prefer: 'return=minimal' } });
export const datenschluessel = () => db.hole('meta', 'datenschluessel');

/**
 * Nach Anmeldung/Registrierung: Lizenz prüfen bzw. einlösen, Datenschlüssel anlegen oder öffnen.
 * Rückgabe: { wiederherstellung } beim allerersten Einrichten (muss dem Nutzer gezeigt werden), sonst {}.
 */
export async function einrichten(passwort, code) {
  if (!(await hatLizenz())) {
    if (!code) { const e = new Error('Bitte gib deinen Lizenzcode ein.'); e.codeFehlt = true; throw e; }
    await lizenzEinloesen(code);
  }
  const vorhanden = await schluesselEintrag();
  let dek; let wiederherstellung = null;
  if (vorhanden) dek = await k.mitPasswortOeffnen(vorhanden, passwort);
  else {
    const neu = await k.schluesselAnlegen(passwort);
    await schluesselSpeichern(neu.eintrag, true);
    ({ dek, wiederherstellung } = neu);
  }
  await db.speichere('meta', dek, 'datenschluessel');
  await db.speichere('meta', { status: 'aktiv', quelle: 'konto', email: sitzung.user.email, userId: sitzung.user.id, seit: new Date().toISOString() }, 'lizenz');
  return { wiederherstellung };
}

/** Neues Passwort festlegen (angemeldet oder nach „Passwort vergessen“). Ohne Schlüssel auf dem Gerät: Wiederherstellungsschlüssel nötig. */
export async function passwortSetzen(neuesPasswort, wiederherstellungscode = '') {
  const eintrag = await schluesselEintrag();
  let dek = await datenschluessel();
  if (!dek && eintrag) {
    if (!wiederherstellungscode) { const e = new Error('Auf diesem Gerät ist dein Schlüssel nicht gespeichert – bitte gib deinen Wiederherstellungsschlüssel ein.'); e.whFehlt = true; throw e; }
    dek = await k.mitWiederherstellungOeffnen(eintrag, wiederherstellungscode);
  }
  await anfrage('/auth/v1/user', { methode: 'PUT', body: { password: await k.loginPasswort(neuesPasswort, sitzung.user.email) } });
  if (eintrag) await schluesselSpeichern(await k.passwortNeuVerpacken(eintrag, dek, neuesPasswort), false);
  if (dek) await db.speichere('meta', dek, 'datenschluessel');
}
/** Neuen Wiederherstellungsschlüssel erzeugen (der alte wird ungültig). */
export async function neuerWiederherstellungsschluessel() {
  const dek = await datenschluessel(); const eintrag = await schluesselEintrag();
  if (!dek || !eintrag) throw new Error('Bitte zuerst anmelden.');
  const { code, kdf, dek_wiederherstellung } = await k.wiederherstellungNeuVerpacken(eintrag, dek);
  await schluesselSpeichern({ kdf, dek_wiederherstellung }, false);
  return code;
}

// ---------- Rechnungsnummern vom Server ----------
export const naechsteNummer = (kreis, schluessel, mindestens) =>
  anfrage('/rest/v1/rpc/naechste_nummer', { methode: 'POST', body: { p_kreis: kreis, p_schluessel: String(schluessel), p_mindestens: mindestens || 0 } });

// ---------- Abgleich ----------
/** Kurze Prüfsumme (FNV-1a, 53 Bit) – erkennt geänderte Datensätze ohne Protokoll jeder Änderung. */
function pruefsumme(text) {
  let h1 = 0xdeadbeef; let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}
const istTestDatensatz = (store, o) => (store === 'rechnungen' || store === 'angebote') && o?.test;

let laeuft = null;
let statusMelder = () => {};
export const beiStatus = (fn) => { statusMelder = fn; };

/** Lokale Änderungen hochladen, fremde Änderungen herunterladen. Mehrfachaufrufe werden zusammengelegt. */
export function abgleichen() {
  if (!sitzung) return Promise.resolve({ aus: true });
  laeuft ||= abgleichIntern().finally(() => { laeuft = null; });
  return laeuft;
}
async function abgleichIntern() {
  const dek = await datenschluessel();
  if (!dek) return { aus: true };
  statusMelder('laeuft');
  try {
    const stand = (await db.hole('meta', 'syncstand')) || { pruef: {}, cursor: null };
    // 1) Hochladen: alles, dessen Prüfsumme sich seit dem letzten Abgleich geändert hat
    const hoch = []; const lokaleSchluessel = new Set(); const neuePruef = {};
    for (const store of STORES) {
      for (const o of await db.alle(store)) {
        if (istTestDatensatz(store, o)) continue;
        const key = `${store}/${o.id}`; lokaleSchluessel.add(key);
        const json = JSON.stringify(o); const ps = pruefsumme(json);
        if (stand.pruef[key] !== ps) { hoch.push({ bereich: store, id: o.id, daten: await k.verschluessele(dek, o, key), geloescht: false }); neuePruef[key] = ps; }
      }
    }
    for (const m of META) {
      const wert = await db.hole('meta', m);
      if (wert === undefined) continue;
      const key = `meta/${m}`; lokaleSchluessel.add(key);
      const ps = pruefsumme(JSON.stringify(wert));
      if (stand.pruef[key] !== ps) { hoch.push({ bereich: 'meta', id: m, daten: await k.verschluessele(dek, wert, key), geloescht: false }); neuePruef[key] = ps; }
    }
    // Gelöschtes: war schon abgeglichen, ist lokal aber nicht mehr da
    for (const key of Object.keys(stand.pruef)) {
      if (key.startsWith('pdf/') || lokaleSchluessel.has(key)) continue;
      const [bereich, ...rest] = key.split('/');
      hoch.push({ bereich, id: rest.join('/'), daten: null, geloescht: true }); neuePruef[key] = null;
    }
    for (let i = 0; i < hoch.length; i += 200) {
      await anfrage('/rest/v1/datensaetze?on_conflict=user_id,bereich,id', { methode: 'POST', body: hoch.slice(i, i + 200),
        kopf: { Prefer: 'resolution=merge-duplicates,return=minimal' } });
    }
    for (const [key, ps] of Object.entries(neuePruef)) { if (ps === null) delete stand.pruef[key]; else stand.pruef[key] = ps; }

    // 2) PDFs (unveränderlich): fehlende verschlüsselt ins Archiv
    for (const r of await db.alle('rechnungen')) {
      if (r.test || stand.pruef[`pdf/${r.id}`]) continue;
      const eintrag = await db.hole('pdfs', r.id);
      if (!eintrag?.pdf) continue;
      const bytes = await k.verschluesseleBytes(dek, new Uint8Array(await eintrag.pdf.arrayBuffer()), `pdf/${r.id}`);
      await anfrage(`/storage/v1/object/archiv/${sitzung.user.id}/${r.id}.bin`, { methode: 'POST', body: bytes,
        kopf: { 'Content-Type': 'application/octet-stream', 'x-upsert': 'true' } });
      stand.pruef[`pdf/${r.id}`] = '1';
    }

    // 3) Herunterladen: alles, was sich auf dem Server seit dem letzten Mal geändert hat
    let neu = 0;
    const SEITE = 1000; // Hochladen geschieht in Paketen à 200 (gleicher Zeitstempel) – eine Seite schneidet nie ein Paket an
    for (;;) {
      const filter = stand.cursor ? `&geaendert_am=gt.${encodeURIComponent(stand.cursor)}` : '';
      let zeilen = await anfrage(`/rest/v1/datensaetze?select=bereich,id,daten,geloescht,geaendert_am${filter}&order=geaendert_am.asc&limit=${SEITE}`);
      const voll = zeilen.length === SEITE;
      if (voll) { const letzte = zeilen.at(-1).geaendert_am; zeilen = zeilen.filter((z) => z.geaendert_am !== letzte); }
      for (const z of zeilen) {
        const key = `${z.bereich}/${z.id}`;
        if (z.geloescht) {
          if (z.bereich === 'meta') await db.loesche('meta', z.id); else if (STORES.includes(z.bereich)) await db.loesche(z.bereich, z.id);
          delete stand.pruef[key];
        } else {
          const wert = await k.entschluessele(dek, z.daten, key);
          const ps = pruefsumme(JSON.stringify(wert));
          if (stand.pruef[key] !== ps) {
            if (z.bereich === 'meta' && META.includes(z.id)) await db.speichere('meta', wert, z.id);
            else if (STORES.includes(z.bereich)) await db.speichere(z.bereich, wert);
            neu++;
          }
          stand.pruef[key] = ps;
        }
        stand.cursor = z.geaendert_am;
      }
      if (!voll) break;
    }
    stand.zuletzt = new Date().toISOString();
    await db.speichere('meta', stand, 'syncstand');
    statusMelder('ok', stand.zuletzt);
    return { hoch: hoch.length, runter: neu };
  } catch (e) {
    statusMelder('fehler', e.message);
    throw e;
  }
}

/** PDF aus dem verschlüsselten Archiv holen (z. B. auf einem zweiten Gerät). */
export async function pdfHolen(id) {
  const dek = await datenschluessel();
  if (!sitzung || !dek) return null;
  const r = await anfrage(`/storage/v1/object/archiv/${sitzung.user.id}/${id}.bin`, { roh: true });
  const bytes = await k.entschluesseleBytes(dek, new Uint8Array(await r.arrayBuffer()), `pdf/${id}`);
  const blob = new Blob([bytes], { type: 'application/pdf' });
  await db.speichere('pdfs', { id, pdf: blob });
  return blob;
}

// ---------- Versand per E-Mail (Edge Function „versand“, nur Vollversion mit Konto) ----------
/** daten = { an, kopie, betreff, text, absenderName, antwortAn, anhaenge: [{ name, daten(base64) }] } */
export const versenden = (daten) => anfrage('/functions/v1/versand', { methode: 'POST', body: daten });

// ---------- Kauf (PayPal über die Edge Function „kauf“) ----------
async function kaufAnfrage(body) {
  const r = await fetch(`${SUPABASE_URL}/functions/v1/kauf`, {
    method: 'POST', headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }).catch((e) => { throw new Error(meldung(e.message)); });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.fehler || 'Unbekannter Fehler.'); e.status = r.status; throw e; }
  return j;
}
/** { preis: '49.00', waehrung: 'EUR', bereit: true|false } */
export const kaufInfo = () => kaufAnfrage({ aktion: 'info' });
/** Legt die Bestellung an → { orderId, url } (url = PayPal-Bezahlseite). */
export const kaufStarten = () => kaufAnfrage({ aktion: 'start' });
/** Nach der Rückkehr von PayPal: Zahlung abbuchen, Lizenzcode holen → { code, email, mail }. */
export const kaufAbschliessen = (orderId) => kaufAnfrage({ aktion: 'abschliessen', orderId });
