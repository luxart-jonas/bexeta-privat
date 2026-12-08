// Lokale Datenhaltung in IndexedDB (kein Server, keine Cloud).
// localStorage wird bewusst NICHT verwendet (Quota ~5 MB, siehe Dispo-App).
//
// Stores:
//   meta         key/value: 'profil', 'nummernkreis'
//   kunden       { id, name, ansprechpartner, strasse, plz, ort, land, ustId, email, kundennummer }
//   projekte     { id, name, kundeId, leistungId, farbe, abrechenbar, tagessatz, stundensatz, archiviert }
//   leistungen   { id, name, einheit, einzelpreis, mwstSatz }  – "Positionen" (Leistungskatalog)
//   meta.einheiten  ['Tag', 'Std.', …]
//   zeiteintraege{ id, datum, art:'tag'|'stunden', tage, start, ende, pauseMin, stunden,
//                  projektId, beschreibung, abrechenbar (null = wie Projekt), rechnungId }
//   rechnungen   { id, nummer, datum, kundeId, kunde{}, absender{}, steuerart, positionen[],
//                  leistungVon, leistungBis, faelligAm, zahlungszielTage, projektName, notiz,
//                  status:'offen'|'bezahlt'|'storniert', zeiteintragIds[], nettoCent, mwstCent, bruttoCent, erstelltAm }
//   pdfs         { id (= rechnungId), pdf: Blob }  – archivierte, unveränderte Rechnungs-PDF
//   angebote     { id, typ:'angebot', nummer, datum, gueltigTage, gueltigBis, kunde{}, absender{}, positionen[], status, rechnungId }

const DB_NAME = 'rechnungs-app';
const DB_VERSION = 3;
const STORES = ['meta', 'kunden', 'projekte', 'leistungen', 'zeiteintraege', 'rechnungen', 'pdfs', 'angebote'];

let dbPromise;
function open() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
      for (const s of ['kunden', 'projekte', 'leistungen', 'rechnungen', 'pdfs', 'angebote']) {
        if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('zeiteintraege')) {
        const z = db.createObjectStore('zeiteintraege', { keyPath: 'id' });
        z.createIndex('datum', 'datum');
      }
    };
    req.onsuccess = () => {
      const verbindung = req.result;
      // Wird die Datenbank woanders gelöscht/aktualisiert (Reset, Update in anderem Tab): Verbindung freigeben
      verbindung.onversionchange = () => { verbindung.close(); dbPromise = undefined; };
      resolve(verbindung);
    };
    req.onerror = () => { dbPromise = undefined; reject(req.error); };
    // Eine ältere Version der App ist noch in einem anderen Tab/Fenster offen und hält die Datenbank fest
    req.onblocked = () => window.dispatchEvent(new CustomEvent('datenbank-blockiert'));
  });
  return dbPromise;
}

const p = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });
const done = (tx) => new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); });

export const neueId = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

export async function alle(store) {
  const db = await open();
  return p(db.transaction(store).objectStore(store).getAll());
}
export async function hole(store, id) {
  const db = await open();
  return p(db.transaction(store).objectStore(store).get(id));
}
export async function speichere(store, obj, key) {
  const db = await open();
  const tx = db.transaction(store, 'readwrite');
  if (store === 'meta') tx.objectStore(store).put(obj, key);
  else { obj.id ??= neueId(); tx.objectStore(store).put(obj); }
  await done(tx);
  return obj;
}
export async function loesche(store, id) {
  const db = await open();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).delete(id);
  await done(tx);
}

export async function eintraegeImZeitraum(von, bis) {
  const db = await open();
  return p(db.transaction('zeiteintraege').objectStore('zeiteintraege').index('datum').getAll(IDBKeyRange.bound(von, bis)));
}

export const STANDARD_EINHEITEN = ['Tag', 'Std.', 'Stk.', 'Pauschal', 'km', 'Woche', 'Monat'];
export const holeEinheiten = async () => (await hole('meta', 'einheiten')) || [...STANDARD_EINHEITEN];
export const speichereEinheiten = (liste) => speichere('meta', [...new Set(liste.map((e) => e.trim()).filter(Boolean))], 'einheiten');

export const holeProfil = async () => (await hole('meta', 'profil')) || { land: 'DE', zahlungszielTage: 14, nummernFormat: '{JJJJ}-{NNN}' };
export const speichereProfil = (profil) => speichere('meta', profil, 'profil');

export function formatiereNummer(format, jahr, zaehler, monat = 1) {
  return (format || '{JJJJ}-{NNN}')
    .replace('{JJJJ}', jahr)
    .replace('{MM}', String(monat).padStart(2, '0'))
    .replace('{JJ}', String(jahr).slice(2))
    .replace(/\{(N+)\}/, (_, n) => String(zaehler).padStart(n.length, '0'));
}

/** Nummernkreise: E-Rechnungen und Angebote zählen getrennt. */
const NK = {
  rechnung: { meta: 'nummernkreis', format: 'nummernFormat', reset: 'nummernReset', standard: '{JJJJ}-{NNN}' },
  angebot: { meta: 'angebotskreis', format: 'angebotFormat', reset: 'angebotReset', standard: 'AN-{JJJJ}-{NNN}' },
};
export const nummernFormatVon = (profil, art = 'rechnung') => profil[NK[art].format] || NK[art].standard;
/** Zähler je Jahr (beginnt jedes Jahr neu) oder ein durchgehender Zähler ('fortlaufend'). */
export const zaehlerSchluessel = (profil, jahr, art = 'rechnung') => (profil[NK[art].reset] === 'nie' ? 'fortlaufend' : String(jahr));
export const holeNummernkreis = async (art = 'rechnung') => (await hole('meta', NK[art].meta)) || {};
/** Setzt den Zähler so, dass das nächste Dokument die laufende Nummer `naechste` bekommt. */
export async function setzeNaechsteNummer(profil, jahr, naechste, art = 'rechnung') {
  const nk = await holeNummernkreis(art);
  await speichere('meta', { ...nk, [zaehlerSchluessel(profil, jahr, art)]: Math.max(0, Math.floor(naechste) - 1) }, NK[art].meta);
}

/** Nächste Nummer (Vorschau, ohne zu vergeben). */
export async function naechsteNummerVorschau(datum, art = 'rechnung') {
  const profil = await holeProfil();
  const jahr = Number(datum.slice(0, 4));
  const nk = await holeNummernkreis(art);
  const zaehler = (nk[zaehlerSchluessel(profil, jahr, art)] || 0) + 1;
  return formatiereNummer(nummernFormatVon(profil, art), jahr, zaehler, Number(datum.slice(5, 7)));
}

/** Legt ein Angebot an und vergibt die Angebotsnummer (eigener Nummernkreis). */
export async function angebotAnlegen(angebot) {
  if (angebot.test) angebot.nummer = `TEST-AN-${(await alle('angebote')).filter((x) => x.test).length + 1}`;
  const profil = await holeProfil();
  const jahr = Number(angebot.datum.slice(0, 4));
  const nk = await holeNummernkreis('angebot');
  const schluessel = zaehlerSchluessel(profil, jahr, 'angebot');
  const wunsch = angebot.nummerManuell; delete angebot.nummerManuell;
  const vomServer = !!nummernQuelle && !angebot.test && wunsch !== true;
  const zaehler = vomServer ? await nummernQuelle('angebot', schluessel, nk[schluessel] || 0) : (nk[schluessel] || 0) + 1;
  const automatisch = formatiereNummer(nummernFormatVon(profil, 'angebot'), jahr, zaehler, Number(angebot.datum.slice(5, 7)));
  // Test-Angebote behalten ihre TEST-AN-Nummer und lassen den echten Nummernkreis unberührt
  const manuell = angebot.test ? angebot.nummer : wunsch === true ? angebot.nummer.trim() : wunsch === false || vomServer ? null
    : angebot.nummer && angebot.nummer !== automatisch ? angebot.nummer.trim() : null;
  const nummer = manuell || automatisch;
  if ((await alle('angebote')).some((x) => x.nummer === nummer)) throw new Error(`Die Angebotsnummer ${nummer} gibt es schon. Bitte unter Profil → Angebotsnummern die nächste Nummer höher setzen.`);
  const neu = { ...angebot, typ: 'angebot', id: neueId(), nummer, erstelltAm: new Date().toISOString(), status: 'offen' };
  const db = await open();
  const tx = db.transaction(['meta', 'angebote'], 'readwrite');
  const meta = tx.objectStore('meta');
  const pruef = meta.get(NK.angebot.meta);
  pruef.onsuccess = () => {
    if (manuell) return;
    const aktuell = pruef.result || {};
    if (vomServer) { meta.put({ ...aktuell, [schluessel]: Math.max(aktuell[schluessel] || 0, zaehler) }, NK.angebot.meta); return; }
    if ((aktuell[schluessel] || 0) + 1 !== zaehler) { tx.abort(); return; }
    meta.put({ ...aktuell, [schluessel]: zaehler }, NK.angebot.meta);
  };
  tx.objectStore('angebote').put(neu);
  await done(tx).catch(() => { throw new Error('Angebot konnte nicht gespeichert werden. Bitte erneut versuchen.'); });
  return neu;
}

/**
 * Legt die Rechnung an: vergibt die fortlaufende Nummer, speichert Rechnung + PDF und
 * markiert die Zeiteinträge als abgerechnet – alles in EINER Transaktion, damit keine
 * Nummer doppelt vergeben wird oder Lücken durch Abbrüche entstehen.
 * erzeugePdf(rechnungMitNummer) -> Promise<Uint8Array> wird VOR der Transaktion aufgerufen
 * (IndexedDB-Transaktionen dürfen nicht über await hinweg offen bleiben).
 */
/** Mit Konto: Nummern kommen vom Server (zwei Geräte vergeben nie dieselbe). Wird von der App gesetzt. */
let nummernQuelle = null;
export const setzeNummernQuelle = (fn) => { nummernQuelle = fn; };

export async function rechnungAnlegen(rechnung, erzeugePdf) {
  // Testversion: TEST-1 … TEST-10 – die echte, lückenlose Nummerierung beginnt erst nach dem Kauf
  if (rechnung.test) rechnung.nummer = `TEST-${(await alle('rechnungen')).filter((x) => x.test).length + 1}`;
  const profil = await holeProfil();
  const jahr = Number(rechnung.datum.slice(0, 4));
  const nk = await holeNummernkreis('rechnung');
  const schluessel = zaehlerSchluessel(profil, jahr, 'rechnung');
  // Eigene Nummer nur, wenn bewusst abweichend eingegeben (z. B. nachgetragene, extern ausgestellte Rechnung)
  const wunsch = rechnung.nummerManuell; delete rechnung.nummerManuell;
  const vomServer = !!nummernQuelle && !rechnung.test && wunsch !== true;
  const zaehler = vomServer ? await nummernQuelle('rechnung', schluessel, nk[schluessel] || 0) : (nk[schluessel] || 0) + 1;
  const automatisch = formatiereNummer(nummernFormatVon(profil, 'rechnung'), jahr, zaehler, Number(rechnung.datum.slice(5, 7)));
  // Test-Rechnungen behalten ihre TEST-Nummer und lassen den echten Nummernkreis unberührt
  const manuell = rechnung.test ? rechnung.nummer : wunsch === true ? rechnung.nummer.trim() : wunsch === false || vomServer ? null
    : rechnung.nummer && rechnung.nummer !== automatisch ? rechnung.nummer.trim() : null;
  if (manuell && (await alle('rechnungen')).some((x) => x.nummer === manuell)) throw new Error(`Rechnungsnummer ${manuell} gibt es schon.`);
  if (!manuell && (await alle('rechnungen')).some((x) => x.nummer === automatisch)) {
    throw new Error(`Die Nummer ${automatisch} gibt es schon. Bitte unter Profil → Rechnungsnummern die nächste Nummer höher setzen.`);
  }
  rechnung.id = neueId();
  rechnung.nummer = manuell || automatisch;
  rechnung.erstelltAm = new Date().toISOString();
  rechnung.status = rechnung.typ === 'storno' ? 'storno' : 'offen';
  const pdf = await erzeugePdf(rechnung);

  const eintraege = (await Promise.all((rechnung.zeiteintragIds || []).map((zid) => hole('zeiteintraege', zid)))).filter(Boolean);

  const db = await open();
  const tx = db.transaction(['meta', 'rechnungen', 'pdfs', 'zeiteintraege'], 'readwrite');
  const meta = tx.objectStore('meta');
  const pruef = meta.get('nummernkreis');
  pruef.onsuccess = () => {
    const aktuell = pruef.result || {};
    if (manuell) return; // Nummernkreis bleibt unberührt
    if (vomServer) { meta.put({ ...aktuell, [schluessel]: Math.max(aktuell[schluessel] || 0, zaehler) }, 'nummernkreis'); return; }
    if ((aktuell[schluessel] || 0) + 1 !== zaehler) { tx.abort(); return; }
    meta.put({ ...aktuell, [schluessel]: zaehler }, 'nummernkreis');
  };
  tx.objectStore('rechnungen').put(rechnung);
  tx.objectStore('pdfs').put({ id: rechnung.id, pdf: new Blob([pdf], { type: 'application/pdf' }) });
  for (const z of eintraege) tx.objectStore('zeiteintraege').put({ ...z, rechnungId: rechnung.id });
  await done(tx).catch(() => { throw new Error('Rechnung konnte nicht gespeichert werden (Nummernkreis geändert?). Bitte erneut versuchen.'); });
  return { rechnung, pdf };
}

/** Storno: Rechnung bleibt mit Nummer erhalten (GoBD), Zeiteinträge werden wieder frei. */
export async function rechnungStornieren(id, storno = null) {
  const r = await hole('rechnungen', id);
  const eintraege = (await Promise.all((r.zeiteintragIds || []).map((zid) => hole('zeiteintraege', zid)))).filter((z) => z && z.rechnungId === id);
  const db = await open();
  const tx = db.transaction(['rechnungen', 'zeiteintraege'], 'readwrite');
  tx.objectStore('rechnungen').put({ ...r, status: 'storniert', storniertAm: new Date().toISOString(), ...(storno ? { stornoId: storno.id, stornoNummer: storno.nummer } : {}) });
  for (const z of eintraege) tx.objectStore('zeiteintraege').put({ ...z, rechnungId: null });
  await done(tx);
}

// ---------- Backup ----------
const blobZuBase64 = (blob) => new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result.split(',')[1]); fr.readAsDataURL(blob); });
const base64ZuBlob = (b64, type) => new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type });

export async function exportiereAlles() {
  const daten = { app: 'rechnungs-app', version: DB_VERSION, exportiertAm: new Date().toISOString(), stores: {} };
  const db = await open();
  for (const s of STORES) {
    if (s === 'meta') {
      const keys = await p(db.transaction('meta').objectStore('meta').getAllKeys());
      const vals = await p(db.transaction('meta').objectStore('meta').getAll());
      daten.stores.meta = Object.fromEntries(keys.map((k, i) => [k, vals[i]]));
    } else if (s === 'pdfs') {
      const pdfs = await alle('pdfs');
      daten.stores.pdfs = await Promise.all(pdfs.map(async (x) => ({ id: x.id, pdfBase64: await blobZuBase64(x.pdf) })));
    } else {
      daten.stores[s] = await alle(s);
    }
  }
  return daten;
}

export async function importiereAlles(daten) {
  if (daten?.app !== 'rechnungs-app') throw new Error('Das ist keine Sicherung von Bexeta.');
  const db = await open();
  const tx = db.transaction(STORES, 'readwrite');
  for (const s of STORES) tx.objectStore(s).clear();
  for (const [k, v] of Object.entries(daten.stores.meta || {})) tx.objectStore('meta').put(v, k);
  for (const s of ['kunden', 'projekte', 'leistungen', 'zeiteintraege', 'rechnungen', 'angebote']) for (const o of daten.stores[s] || []) tx.objectStore(s).put(o);
  for (const x of daten.stores.pdfs || []) tx.objectStore('pdfs').put({ id: x.id, pdf: base64ZuBlob(x.pdfBase64, 'application/pdf') });
  await done(tx);
}

/**
 * Fügt Kunden, Positionen und Einheiten HINZU (z. B. Import aus der Buchhaltung-App),
 * ohne vorhandene Daten zu löschen. Gleichnamige Einträge werden übersprungen.
 */
export async function importiereZusatz(daten) {
  if (daten?.app !== 'rechnungs-app' || daten?.art !== 'zusatz') throw new Error('Das ist keine Zusatz-Datei für Bexeta.');
  const name = (x) => String(x.name || '').trim().toLowerCase();
  const ergebnis = { kunden: 0, leistungen: 0, einheiten: 0, uebersprungen: 0 };
  for (const [store, liste] of [['kunden', daten.kunden], ['leistungen', daten.leistungen]]) {
    const vorhanden = new Set((await alle(store)).map(name));
    for (const o of liste || []) {
      if (vorhanden.has(name(o))) { ergebnis.uebersprungen++; continue; }
      await speichere(store, { ...o });
      vorhanden.add(name(o));
      ergebnis[store]++;
    }
  }
  const alt = await holeEinheiten();
  const neu = (daten.einheiten || []).filter((e) => !alt.includes(e));
  if (neu.length) await speichereEinheiten([...alt, ...neu]);
  ergebnis.einheiten = neu.length;
  return ergebnis;
}

/** Entwickler-Reset: löscht die komplette Datenbank (alle Kunden, Projekte, Zeiten, Rechnungen, Profil). */
export async function alleDatenLoeschen() {
  if (dbPromise) { (await dbPromise).close(); dbPromise = undefined; }
  await new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onerror = () => reject(req.error);
    // "blocked": andere Verbindungen werden gerade geschlossen – kurz warten, dann aufgeben
    let timer;
    req.onblocked = () => { timer = setTimeout(() => reject(new Error('Die App ist noch in einem anderen Tab offen. Bitte andere Tabs schließen und erneut versuchen.')), 5000); };
    req.onsuccess = () => { clearTimeout(timer); resolve(); };
  });
}
