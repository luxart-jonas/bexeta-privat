import * as db from './db.js';
import * as cloud from './cloud.js';
import { STEUERARTEN, LAENDER, steuerartVorschlag, berechne, euro, pruefe, skontoVon, vorauszahlungCent, arbeitskosten35a } from './steuer.js';
import { qrSvg, giroCodeText } from './qr.js';
import { erzeugeZugferdPdf, erzeugeAngebotPdf, erzeugeMahnungPdf } from './pdf.js';
import { zipErstellen } from './zip.js';
import { xrechnungXml, xrechnungFehlt, istLeitwegId } from './zugferd.js';
import { DESIGNS, designVon, STANDARD_DESIGN } from './designs.js';
import { liesRechnungen } from './rechnung-lesen.js';

// ---------- Hilfsfunktionen ----------
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const view = $('#view');
const dialog = $('#dialog');

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const heute = () => iso(new Date());
const datumDe = (s) => (s ? s.split('-').reverse().join('.') : '');
/** Rechnungsdatum wie in der Buchhaltung-App: 23.11.26 */
const datumKurz = (s) => (s ? `${s.slice(8, 10)}.${s.slice(5, 7)}.${s.slice(2, 4)}` : '');
const monatText = (ym) => (ym ? `${MONATE_LANG[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}` : '');
/** "November 2026" oder "September – Oktober 2026" (§ 31 Abs. 4 UStDV) */
const monatsBereich = (von, bis) => {
  if (!bis || bis === von) return monatText(von);
  return von.slice(0, 4) === bis.slice(0, 4) ? `${MONATE_LANG[Number(von.slice(5, 7)) - 1]} – ${monatText(bis)}` : `${monatText(von)} – ${monatText(bis)}`;
};
const MONATE_LANG = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const plusTage = (s, n) => { const d = new Date(s + 'T12:00'); d.setDate(d.getDate() + Number(n)); return iso(d); };
const geld = (c) => euro(c).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ' €';
const zahl = (n) => String(Math.round(Number(n) * 100) / 100).replace('.', ',');
const num = (v) => Number(String(v ?? '').replace(',', '.')) || 0;
const MONATE = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
/** Tonfall der Einrichtung: 'sachlich' (Standard) oder 'frech' – umschalten mit ?ton=sachlich bzw. ?ton=frech */
const TON = (() => {
  try {
    const q = new URLSearchParams(location.search).get('ton');
    if (q === 'sachlich' || q === 'frech') localStorage.setItem('bexeta-ton', q);
    return localStorage.getItem('bexeta-ton') || 'sachlich';
  } catch { return 'sachlich'; }
})();
const ton = (frech, sachlich) => (TON === 'sachlich' ? sachlich : frech);
// Neon-Farben wie in der Buchhaltung/Kalender-App: Gelb, Grün, Blau, Orange, Rot, Pink, Türkis, Lila
const FARBEN = ['#FFFF00', '#39FF14', '#1F51FF', '#FF5F00', '#FF073A', '#FF10F0', '#00FFEF', '#BC13FE'];
/** Lesbare Schrift auf einer Vorlagenfarbe: dunkel auf hellen Neonfarben, sonst weiß. */
function schriftAuf(farbe) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(farbe || '').trim());
  if (!m) return '#fff';
  const n = parseInt(m[1], 16);
  const lin = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const L = 0.2126 * lin(n >> 16) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return L > 0.4 ? '#1d1d1b' : '#fff';
}
/** CSS-Variablen für ein farbiges Element einer Vorlage (--f Farbe, --fs Schrift). */
/** Absender einer Rechnung je Geschäftsfeld: gewerbliche Vorlagen tragen den zweiten Namen im Kopf, sonst alles gleich. */
function absenderFuer(geschaeft) {
  const p = state.profil;
  const gf = geschaeftsfeld(geschaeft);
  if (!gf) return { ...p };
  return { ...p, name: gf.name, kontoinhaber: p.kontoinhaber || p.name };   // Konto lautet weiter auf den eigenen Namen
}
/** Weitere Geschäftsfelder neben dem Hauptgeschäft: [{ id, kurz, name }] – früher genau eins (nameGewerbe, id 'gewerbe'). */
function geschaeftsfelder(p = state.profil || {}) {
  if (Array.isArray(p.geschaeftsfelder)) return p.geschaeftsfelder.filter((g) => g?.id && g.name?.trim());
  return p.nameGewerbe?.trim() ? [{ id: 'gewerbe', kurz: p.labelGewerbe?.trim() || 'Gewerblich', name: p.nameGewerbe.trim() }] : [];
}
const geschaeftsfeld = (id) => (id ? geschaeftsfelder().find((g) => g.id === id) || null : null);
/** Nur gültige Geschäftsfeld-IDs speichern (sonst Hauptgeschäft = null). */
const gfId = (id) => (geschaeftsfeld(id) ? id : null);
const gewerbeAktiv = () => geschaeftsfelder().length > 0;
/** Kurzname eines Geschäftsfelds (wie in der Buchhaltung, z. B. „Kameramann“ / „Gerätevermietung“). */
const geschaeftLabel = (g) => geschaeftsfeld(g)?.kurz || state.profil?.labelHaupt?.trim() || 'Hauptgeschäft';
/** Auswahl-Optionen [wert, text] für Vorlagen und Sprechblase. */
const geschaeftOptionen = () => [['', `${geschaeftLabel(null)} (${state.profil?.name || 'Name aus dem Profil'})`], ...geschaeftsfelder().map((g) => [g.id, `${g.kurz} (${g.name})`])];
const neueGfId = () => 'gf-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
/** Feldgruppe „Geschäftsfelder“ (Einrichtung und Profil): Hauptgeschäft + Liste, eine leere Zeile für ein neues. */
const geschaeftsfelderHtml = (p, offen) => {
  const liste = [...geschaeftsfelder(p), { id: '', kurz: '', name: '' }];
  return `<details class="mehr ein-gf" ${offen || geschaeftsfelder(p).length ? 'open' : ''}><summary>Mehrere Geschäftsfelder? <span class="hinweis">(optional, z. B. Kameramann + gewerbliche Gerätevermietung)</span></summary>
    <p class="hinweis">Adresse, Steuernummer, Bank und Rechnungsnummern bleiben gleich – nur der Name oben auf der Rechnung wechselt. Beim Schreiben tippst du oben auf dem Blatt an, welches Geschäft die Rechnung stellt.</p>
    ${feld('labelHaupt', `Kurzname Hauptgeschäft <span class="hinweis">(Kopf: ${esc(p.name || 'dein Name')})</span>`, p.labelHaupt || '', 'placeholder="z. B. Kameramann" autocomplete="off"')}
    ${liste.map((g, i) => `<div class="reihe gf-zeile"><input type="hidden" name="gf-id-${i}" value="${esc(g.id)}">
      ${feld(`gf-kurz-${i}`, g.id ? 'Kurzname' : 'Neues Geschäftsfeld – Kurzname', g.kurz, 'placeholder="z. B. Gerätevermietung" autocomplete="off"')}
      ${feld(`gf-name-${i}`, 'Name im Rechnungskopf', g.name, `placeholder="z. B. Gerätevermietung · ${esc(p.name || 'Max Muster')}" autocomplete="off"`)}</div>`).join('')}
    <p class="hinweis">Feld leeren = Geschäftsfeld entfernen. Neue legst du auch direkt auf der Rechnung mit „＋“ an.</p>
  </details>`;
};
/** Liest die Feldgruppe aus Formulardaten: { labelHaupt, geschaeftsfelder }. */
function geschaeftsfelderAusForm(d) {
  const liste = [];
  for (let i = 0; `gf-kurz-${i}` in d; i++) {
    const kurz = String(d[`gf-kurz-${i}`] || '').trim(); const name = String(d[`gf-name-${i}`] || '').trim();
    if (kurz || name) liste.push({ id: d[`gf-id-${i}`] || neueGfId(), kurz: kurz || name, name: name || kurz });
  }
  return { labelHaupt: String(d.labelHaupt || '').trim(), geschaeftsfelder: liste };
}
const ohneGfFelder = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => !/^gf-(id|kurz|name)-\d+$/.test(k)));
const farbVars = (farbe) => `--f:${esc(farbe || '#888')};--fs:${schriftAuf(farbe || '#888')}`;

function toast(text) {
  const t = $('#toast');
  t.textContent = text; t.classList.add('zeigen');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('zeigen'), 2600);
}

/** Öffnet ein Formular im Dialog. onSubmit(formData) -> true schließt den Dialog. */
function oeffneDialog(html, { onSubmit, onOpen, onCancel } = {}) {
  dialog.innerHTML = `<form method="dialog" novalidate>${html}</form>`;
  const form = $('form', dialog);
  dialog.oncancel = () => setTimeout(() => onCancel?.(), 0);
  form.addEventListener('submit', async (e) => {
    if (e.submitter?.value === 'abbrechen') { setTimeout(() => onCancel?.(), 0); return; }
    e.preventDefault();
    try {
      if ((await onSubmit?.(Object.fromEntries(new FormData(form)), form, e.submitter)) !== false) dialog.close();
    } catch (err) { console.error(err); toast(err.message); }
  });
  onOpen?.(form);
  dialog.showModal();
  return form;
}
const bestaetige = (text) => Promise.resolve(window.confirm(text));

/** Ein Label, das mit " *" endet, macht das Feld zum Pflichtfeld (rot markiert, solange leer). */
const pflichtLabel = (label) => {
  const pflicht = /\s\*$/.test(label);
  return [pflicht, label.replace(/\s\*$/, '') + (pflicht ? ' <span class="pflicht-tag">Pflichtfeld</span>' : '')];
};
function feld(name, label, wert = '', attrs = '') {
  const [pflicht, text] = pflichtLabel(label);
  return `<div class="feld"><label for="f-${name}">${text}</label><input id="f-${name}" name="${name}" value="${esc(wert)}" ${pflicht ? 'data-pflicht' : ''} ${attrs}></div>`;
}
function auswahl(name, label, optionen, wert, attrs = '') {
  const [pflicht, text] = pflichtLabel(label);
  return `<div class="feld"><label for="f-${name}">${text}</label><select id="f-${name}" name="${name}" ${pflicht ? 'data-pflicht' : ''} ${attrs}>${optionen
    .map(([v, t]) => `<option value="${esc(v)}" ${String(v) === String(wert ?? '') ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></div>`;
}
const landOptionen = Object.entries(LAENDER).map(([k, v]) => [k, `${v} (${k})`]);

/** Leere Pflichtfelder rot markieren. data-pflicht-gruppe: mindestens eins der Felder muss gefüllt sein. */
function markierePflicht(root = document) {
  $$('[data-pflicht]', root).forEach((el) => el.classList.toggle('fehlt', !el.disabled && !String(el.value ?? '').trim() || el.value === '__neu__'));
  const gruppen = {};
  $$('[data-pflicht-gruppe]', root).forEach((el) => (gruppen[el.dataset.pflichtGruppe] ||= []).push(el));
  Object.values(gruppen).forEach((els) => { const leer = els.every((e) => !e.value.trim()); els.forEach((e) => e.classList.toggle('fehlt', leer)); });
}
for (const ereignis of ['input', 'change']) document.addEventListener(ereignis, (e) => { if (e.target.matches?.('[data-pflicht], [data-pflicht-gruppe]')) markierePflicht(); }, true);
new MutationObserver(() => markierePflicht()).observe(document.body, { childList: true, subtree: true });

// ---------- Kauf/Lizenz vorerst aus ----------
/** Kauf, Lizenzcode und „Jetzt kaufen“ sind vorerst ausgeblendet. Später wieder einschalten: true. */
const KAUF_AKTIV = false;

// ---------- Daten-Cache ----------
const state = { profil: null, kunden: [], projekte: [], leistungen: [], einheiten: [], monat: null, gewaehlt: heute() };
async function ladeStammdaten() {
  [state.profil, state.kunden, state.projekte, state.leistungen, state.einheiten, state.lizenz, state.modus] = await Promise.all([db.holeProfil(), db.alle('kunden'), db.alle('projekte'), db.alle('leistungen'), db.holeEinheiten(), db.hole('meta', 'lizenz'), modusHole()]);
  state.leistungen.sort((a, b) => a.name.localeCompare(b.name, 'de'));
  state.kunden.sort((a, b) => a.name.localeCompare(b.name, 'de'));
  state.hatKalender = (await db.alle('zeiteintraege')).length > 0;
  state.projekte.sort((a, b) => a.name.localeCompare(b.name, 'de'));
  kaufKnopf();
}
/** „Jetzt kaufen“ oben rechts – nur in der Testversion, nicht auf dem Willkommen-Bildschirm (noch ohne Verlinkung). */
function kaufKnopf() {
  let k = document.getElementById('jetzt-kaufen');
  if (!k) {
    k = Object.assign(document.createElement('button'), { type: 'button', id: 'jetzt-kaufen', textContent: 'Jetzt kaufen' });
    k.onclick = () => toast('Der Kauf ist bald hier möglich.');
    document.body.append(k);
  }
  document.body.classList.toggle('demo', KAUF_AKTIV && istTest());
}
/**
 * „Starten“ auf dem Startbildschirm: Bexeta läuft ab jetzt als volle Version (ohne Lizenz/Konto) und
 * fragt nie wieder „Testen oder Starten“. Rückgängig nur über Profil → Entwickler → „Alles zurücksetzen“.
 */
async function richtigStarten() {
  await db.speichere('meta', { status: 'aktiv', quelle: 'start', seit: new Date().toISOString() }, 'lizenz');
  await db.speichere('meta', 'gesehen', 'rundgang');
  await db.speichere('meta', 'gezeigt', 'vollEinrichtung');
  await ladeStammdaten();
  state.rundgangGeprueft = true;
  starteRundgang(0);   // ohne Testversion = „Willkommen in der Vollversion“ → Einrichtung mit echten Daten
}
/** Alle Daten auf diesem Gerät löschen und neu laden (Entwickler → „Alles zurücksetzen“, Test → „Richtig starten“). */
async function allesLoeschenUndNeu(danachStarten = false) {
  await db.alleDatenLoeschen();
  for (const r of (await navigator.serviceWorker?.getRegistrations?.()) || []) await r.unregister();
  for (const k of (await caches?.keys?.()) || []) await caches.delete(k);
  if (danachStarten) sessionStorage.setItem('bexeta-direkt-starten', '1');
  location.replace(location.pathname); // ohne #… neu starten
}
const richtigStartenKnopf = (klasse = 'primaer klein') => `<button type="button" class="${klasse}" data-richtig-starten>Richtig starten…</button>`;
document.addEventListener('click', async (e) => {
  if (!e.target.closest?.('[data-richtig-starten]')) return;
  e.preventDefault();
  if (!window.confirm('Testphase beenden und Bexeta richtig starten?\n\nDabei werden alle Testdaten auf diesem Gerät gelöscht (Test-Rechnungen, Kunden, Positionen, Profil). Danach beginnt die Einrichtung mit deinen echten Daten.')) return;
  try { await allesLoeschenUndNeu(true); } catch (err) { toast(err.message); }
});
const projekt = (id) => state.projekte.find((p) => p.id === id);
const kunde = (id) => state.kunden.find((k) => k.id === id);
const leistung = (id) => state.leistungen.find((l) => l.id === id);
const istAbrechenbar = (z) => (z.abrechenbar ?? projekt(z.projektId)?.abrechenbar ?? true) === true;
const eintragMenge = (z) => (z.art === 'stunden' ? `${zahl(z.stunden)} Std.` : `${zahl(z.tage)} ${z.tage === 1 ? 'Tag' : 'Tage'}`) + (z.posten?.length ? ` + ${z.posten.length} Posten` : '');

// ---------- Rundgang beim allerersten Start ----------
// Weißer Bildschirm, große Schrift, keine Formulare. Ein roter Pfeil zeigt nacheinander auf die Menüpunkte.
const RUNDGANG = [
  { ziel: null, titel: 'Willkommen!',
    text: 'In ein paar Minuten schreibst du deine erste E-Rechnung, die dein Kunde direkt in seine Buchhaltung übernehmen kann.<br><br>Vorher zeigen wir dir kurz, wo was ist. Das dauert keine Minute.',
    knopf: 'Los geht’s →' },
  { ziel: 'profil', titel: 'Dein Profil',
    text: 'Hier stehen <strong>deine</strong> Daten: Firmenname, Logo, Adresse, Steuernummer und Bankverbindung.<br><br>Du trägst sie nur ein einziges Mal ein – ab dann stehen sie automatisch auf jeder E-Rechnung.' },
  { ziel: 'design', titel: 'Dein Design', animation: 'design',
    text: 'Wähle aus, wie deine E-Rechnungen aussehen – nüchtern in Schwarz-Weiß oder farbig. Antippen zum Vergrößern, dann <strong>„Als Standard wählen“</strong>. Dein Logo lädst du hier auch hoch.' },
  { ziel: 'kunden', titel: 'Deine Kunden',
    text: 'Für wen arbeitest du? Name und Adresse genügen.<br><br>Wer einmal angelegt ist, wird später nur noch ausgewählt – nie wieder abgetippt.' },
  { ziel: 'positionen', titel: 'Deine Positionen',
    text: 'Dein Preiskatalog: alles, was du berechnest – mit Einheit und Preis. Zum Beispiel <em>Gartenarbeit pro Stunde, Azubi, Anfahrt, Gerätemiete</em> oder <em>Material</em>.<br><br>Ein paar Minuten, die du hier einmal investierst, sparst du bei jeder einzelnen E-Rechnung wieder ein.' },
  { ziel: 'projekte', titel: 'Deine Rechnungsvorlagen',
    text: 'Eine Rechnungsvorlage speichert häufig benötigte Rechnungspositionen. Bei Kundenvorlagen wie <em>„Gartenpflege Müller“</em> werden zusätzlich die Kundendaten und die Adresse gespeichert. Allgemeine Vorlagen wie <em>„Gartenpflege“</em> kannst du für beliebige Kunden verwenden.' },
  { ziel: 'zeit', titel: 'Der Kalender', animation: 'zeit',
    text: 'Rechts neben dem Kalender die Vorlage antippen, dann die Tage – fertig. Am ersten Tag noch kurz die Zeit anpassen und den Kunden wählen.' },
  { ziel: 'rechnungen', titel: 'Deine E-Rechnungen', animation: 'rechnung',
    text: 'Tippe beim Kalender auf <strong>„E-Rechnung erstellen“</strong>, wähle die Tage aus – fertig. Kunden, Positionen und Vorlagen kannst du jederzeit ändern.' },
  { ziel: null, titel: 'Soll ich dir helfen? 🤝', frage: true,
    text: 'Wir richten alles gemeinsam ein und schreiben deine <strong>erste Test-Rechnung</strong> – Schritt für Schritt, mit Mustern an jeder Stelle. Oder du legst einfach selbst los.' },
];

// ---------- Was verkaufst du? (passt Rundgang, Assistent und Voreinstellungen an) ----------
const TAETIGKEITEN = [
  { id: 'zeit', icon: '⏱', titel: 'Meine Arbeitszeit', unter: 'nach Stunden oder Tagen', bsp: 'Handwerker, Designer, Pfleger, Berater' },
  { id: 'projekt', icon: '📐', titel: 'Projekte zum Festpreis', unter: 'Pauschalen, vorher ein Angebot', bsp: 'Webseite, Hochzeitsband, Moderator für eine Firmenfeier, Coachingevent' },
  { id: 'waren', icon: '🧺', titel: 'Waren & Produkte', unter: 'Stückpreis, oft an Privatkunden', bsp: 'Töpferware, Kunst, Onlineverkäufe, digitale Produkte' },
  { id: 'miete', icon: '🎪', titel: 'Vermietung', unter: 'Mietpreis pro Tag', bsp: 'Partyzelt, Technik, Geräte, Räume' },
];
const taetigkeiten = () => (state.profil.taetigkeiten?.length ? state.profil.taetigkeiten : TAETIGKEITEN.map((t) => t.id));
const hat = (id) => taetigkeiten().includes(id);
const nurT = (id) => taetigkeiten().length === 1 && taetigkeiten()[0] === id;
const nutztKalender = () => hat('zeit') || hat('miete');
const positionenName = () => (nurT('waren') ? 'Produkte' : nurT('miete') ? 'Mietartikel' : nurT('projekt') ? 'Leistungen' : 'Positionen');
const startseite = () => state.profil.startseite
  // Ohne gewählte Tätigkeit (Vollversion): Kalender nur, wenn er schon benutzt wird
  || (!state.profil.taetigkeiten?.length && !istTest() ? (state.hatKalender ? 'zeit' : 'rechnungen') : nutztKalender() ? 'zeit' : 'rechnungen');
function navAnpassen() {
  const span = $('.tabs a[data-tab="positionen"] span:last-child');
  if (span) span.textContent = positionenName();
}
async function speichereTaetigkeiten(liste) {
  const p = await db.holeProfil();
  const neu = { ...p, taetigkeiten: liste, startseite: liste.some((t) => t === 'zeit' || t === 'miete') ? 'zeit' : 'rechnungen' };
  // Wer Waren an Privatleute verkauft, denkt in Endpreisen
  if (p.bruttoPreise === undefined) neu.bruttoPreise = liste.includes('waren') && !liste.includes('zeit') && !liste.includes('projekt');
  await db.speichereProfil(neu);
  await ladeStammdaten();
  navAnpassen();
}
const taetigkeitKartenHtml = (gewaehlt, name = '') => `<div class="t-karten">${TAETIGKEITEN.map((t) => `
  <label class="t-karte"><input type="checkbox" ${name ? `name="${name}"` : 'data-t'} value="${t.id}" ${gewaehlt.includes(t.id) ? 'checked' : ''}>
    <span class="t-icon" aria-hidden="true">${t.icon}</span><span><strong>${t.titel}</strong><small>${t.unter}</small><em>${t.bsp}</em></span></label>`).join('')}</div>`;

/** Rundgang-Schritte, passend zu dem, was jemand verkauft. */
function rundgangSchritte() {
  const kal = nutztKalender();
  const posText = nurT('waren')
    ? 'Alles, was du verkaufst – mit deinem Verkaufspreis <strong>inkl. MwSt.</strong>, z. B. <em>Tasse Steinzeug 35 €, Kuchen 24 €, Versand 5,90 €</em>.<br><br>Einmal angelegt, tippst du sie in jeder E-Rechnung nur noch an.'
    : nurT('projekt')
      ? 'Deine Pauschalen und Leistungen, z. B. <em>Hochzeitsreportage 1.200 €, Fotobuch 89 €, Bildbearbeitung pro Stunde</em>.<br><br>Einmal angelegt, wählst du sie in Angeboten und E-Rechnungen nur noch aus.'
      : nurT('miete')
        ? 'Was du vermietest – mit Preis pro Tag, z. B. <em>Partyzelt 120 €/Tag, Stehtisch 8 €/Tag, Lieferung & Aufbau 60 €</em>.<br><br>Einmal angelegt, tippst du sie nur noch an.'
        : 'Dein Preiskatalog: alles, was du berechnest – mit Einheit und Preis. Zum Beispiel <em>Gartenarbeit pro Stunde, Azubi, Anfahrt, Gerätemiete</em> oder <em>Material</em>.<br><br>Ein paar Minuten, die du hier einmal investierst, sparst du bei jeder einzelnen E-Rechnung wieder ein.';
  const editorVariante = hat('projekt') ? 'projekt' : hat('waren') ? 'waren' : 'miete';
  const rechnungsSchritt = hat('zeit')
    ? { ziel: 'rechnungen', titel: 'Deine E-Rechnungen', animation: 'rechnung',
      text: 'Tippe beim Kalender auf <strong>„E-Rechnung erstellen“</strong>, wähle die Tage aus – fertig. Kunden, Positionen und Vorlagen kannst du jederzeit ändern.' }
    : { ziel: 'rechnungen', titel: 'Deine E-Rechnungen', animation: 'editor', variante: editorVariante,
      text: editorVariante === 'projekt'
        ? 'Tippe auf <strong>„+ Neue E-Rechnung“</strong> und schreib deine Rechnung direkt. <strong>Wenn du möchtest</strong>, schickst du vorher ein Angebot – wird es angenommen, machst du daraus mit einem Tipp die E-Rechnung, bei großen Aufträgen auch mit Abschlagsrechnung.'
        : editorVariante === 'waren'
          ? 'Tippe auf <strong>„+ Neue E-Rechnung“</strong>, wähle den Kunden und tippe deine Produkte an – die App rechnet MwSt. und Summe aus.'
          : 'Tippe auf <strong>„+ Neue E-Rechnung“</strong>, wähle Mietartikel und die Anzahl der Tage – fertig.' };
  const VOLL_START = { ziel: null, titel: 'Willkommen in der Vollversion', start: true, voll: true,
    text: '<strong>Schön, dass du dabei bist.</strong><br><br>Wir richten Bexeta jetzt mit deinen echten Daten ein: Design, Firmendaten, dein erster Kunde und deine Positionen' + (kal ? ' – dazu eine Rechnungsvorlage' : '') + '. Das dauert nur wenige Minuten, und du kannst alles später ändern.<br><br>Danach hilft dir der Assistent auch im Alltag, zum Beispiel beim Anlegen neuer Kunden oder Positionen.',
    knopf: 'Einrichtung starten →' };
  return [
    istTest() ? { ziel: null, titel: ton('Willkommen! 👋', 'Teste Bexeta'), start: true,
      text: ton('<strong>Ausprobieren schlägt Anleitung lesen.</strong> 😎<br><br>Wir richten Bexeta gemeinsam ein und in weniger als 2 Minuten hältst du deine erste Test-Rechnung in der Hand. Eine echte E-Rechnung, die dein Kunde direkt in seine Buchhaltung übernehmen kann.', '<strong>In weniger als 2 Minuten hast du deine erste E-Rechnung.</strong><br><br>Wir gehen die wichtigsten Angaben Schritt für Schritt durch. Am Ende steht deine erste Test-Rechnung – eine vollwertige E-Rechnung, die dein Kunde direkt in seine Buchhaltung übernehmen kann.'),
      knopf: ton('Los geht’s →', 'Einrichtung starten →') } : VOLL_START,
    RUNDGANG[2], RUNDGANG[1], RUNDGANG[3],
    { ...RUNDGANG[4], titel: `Deine ${positionenName()}`, text: posText },
    ...(kal ? [
      nurT('miete') ? { ...RUNDGANG[5], text: 'Eine Rechnungsvorlage bündelt, was du oft zusammen vermietest – z. B. <em>„Partyzelt-Paket“: Zelt, 4 Stehtische, Lieferung</em>. Mit Kunde gespeichert oder allgemein für alle.' } : RUNDGANG[5],
      hat('zeit') ? RUNDGANG[6] : { ...RUNDGANG[6], variante: 'miete', text: 'Rechts die Vorlage antippen, dann die Miettage im Kalender – fertig. Am ersten Tag noch Abholzeit und Kunde ergänzen.' },
    ] : []),
    rechnungsSchritt,
    RUNDGANG[8],
  ];
}

// ---------- Animation: Produkte/Leistungen/Mietartikel antippen → E-Rechnung → PDF ----------
const ANI_SORTIMENT = {
  waren: { titel: 'Deine Produkte', kunde: 'Familie Meier', brutto: true, artikel: [
    { name: 'Tasse Steinzeug', preis: 35, einheit: 'Stk.', mwst: 19, tipps: 2 }, { name: 'Kuchen (ganz)', preis: 24, einheit: 'Stk.', mwst: 7, tipps: 1 }, { name: 'Versand', preis: 5.9, einheit: 'Pauschal', mwst: 19, tipps: 1 }] },
  projekt: { titel: 'Deine Leistungen', kunde: 'Studio Lindner GmbH', brutto: false, artikel: [
    { name: 'Hochzeitsreportage (Pauschale)', preis: 1200, einheit: 'Pauschal', mwst: 19, tipps: 1 }, { name: 'Fotobuch 30 × 30', preis: 89, einheit: 'Stk.', mwst: 19, tipps: 2 }, { name: 'Anfahrt', preis: 40, einheit: 'Pauschal', mwst: 19, tipps: 1 }] },
  miete: { titel: 'Deine Mietartikel', kunde: 'Familie Schmitz', brutto: false, artikel: [
    { name: 'Partyzelt 6 × 3 m', preis: 120, einheit: 'Tag', mwst: 19, tipps: 2 }, { name: 'Stehtisch', preis: 8, einheit: 'Tag', mwst: 19, tipps: 3 }, { name: 'Lieferung & Aufbau', preis: 60, einheit: 'Pauschal', mwst: 19, tipps: 1 }] },
};
const aniNetto = (a, brutto) => (brutto ? Math.round((a.preis / (1 + a.mwst / 100)) * 10000) / 10000 : a.preis);
function aniPositionen(v, mengen) {
  return v.artikel.map((a, i) => ({ beschreibung: a.name, menge: mengen[i], einheit: a.einheit, einzelpreis: aniNetto(a, v.brutto), mwstSatz: a.mwst })).filter((p) => p.menge);
}
/** Vereinfachte, lesbare Rechnung (Design „Ozean“) aus beliebigen Positionen. */
function einfachesBlattHtml({ firma, firmaAdr, kunde, kundeAdr, nummer, positionen }) {
  const d = designVon('ozean'); const s = berechne(positionen, 'inland');
  return `<div class="eb" style="--ak:${d.akzent};--hell:${d.hell}">
    <div class="eb-balken"><b>${esc(firma)}</b><span>${esc(firmaAdr)}</span></div>
    <div class="eb-an"><b>${esc(kunde)}</b><span>${esc(kundeAdr)}</span></div>
    <div class="eb-titel">Rechnung ${esc(nummer)}</div>
    <div class="eb-meta">Rechnungsdatum: 30.11.26 · Leistungsdatum: November 2026</div>
    <div class="eb-tab"><span>Pos.</span><span>Beschreibung</span><span>Gesamt</span></div>
    ${s.zeilen.map((p, i) => `<div class="eb-zeile"><span>${i + 1}</span><span>${esc(p.beschreibung)}<small>${zahl(p.menge)} ${esc(einheitLang(p.einheit, p.menge))} × ${geld(Math.round(p.einzelpreis * 100))}</small></span><span>${geld(p.nettoCent)}</span></div>`).join('')}
    <div class="eb-summen">${s.steuerGruppen.map((g) => `<div><span>zzgl. MwSt. ${zahl(g.satz)} %</span><span>${geld(g.steuerCent)}</span></div>`).join('')}<div class="eb-gesamt"><span>Gesamtbetrag</span><span>${geld(s.bruttoCent)}</span></div></div>
    <div class="eb-fuss">IBAN DE02 1203 0000 0000 2020 51 · Steuernr. 217/5555/1234</div>
  </div>`;
}
function editorAnimationHtml(variante) {
  const v = ANI_SORTIMENT[variante] || ANI_SORTIMENT.waren;
  const firma = { waren: ['Töpferei & Backstube Muster', 'Marktplatz 2 · 50667 Köln'], projekt: ['Fotografie Muster', 'Lindenstr. 4 · 50667 Köln'], miete: ['Zeltverleih Muster', 'Hafenweg 9 · 50667 Köln'] }[variante] || ['Muster', ''];
  const mengen = v.artikel.map((a) => a.tipps);
  return `<div class="ani-box breit ani-ed" aria-hidden="true" data-variante="${variante}">
    <div class="ani-split">
      <div class="ani-sortiment"><div class="ani-label">${v.titel}</div>
        ${v.artikel.map((a, i) => `<span class="ani-artikel" data-a="${i}"><b>${esc(a.name)}</b><small>${geld(Math.round(a.preis * 100))}${a.einheit === 'Tag' ? ' / Tag' : ''}${v.brutto ? ' inkl. MwSt.' : ''}</small></span>`).join('')}</div>
      <div class="ani-rg">
        <div class="ani-rg-kopf">Neue E-Rechnung</div>
        <div class="ani-rg-kunde"><span>Kunde</span><b>${esc(v.kunde)}</b></div>
        <div class="ani-rg-zeilen"><span class="ani-rg-leer">${v.brutto ? 'Produkte' : 'Positionen'} antippen …</span></div>
        <div class="ani-rg-summe"><span>Gesamt</span><b class="ani-rg-betrag">0,00 €</b></div>
        <div class="ani-ed-knopf">E-Rechnung erstellen</div>
      </div>
    </div>
    <div class="ani-pdf">${einfachesBlattHtml({ firma: firma[0], firmaAdr: firma[1], kunde: v.kunde, kundeAdr: 'Gartenweg 3 · 50667 Köln', nummer: '2026-001', positionen: aniPositionen(v, mengen) })}
      <div class="ani-pdf-info"><span class="ani-pdf-datei"><span>PDF</span></span><div><strong>Rechnung_2026-001.pdf</strong><small>✓ E-Rechnung (ZUGFeRD) · Speichern · Teilen</small></div></div></div>
    <div class="ani-finger">👆</div>
  </div>`;
}
function starteEditorAnimation(box) {
  if (!box) return null;
  const v = ANI_SORTIMENT[box.dataset.variante] || ANI_SORTIMENT.waren;
  const mengen = v.artikel.map(() => 0);
  const zeichne = () => {
    const pos = aniPositionen(v, mengen);
    $('.ani-rg-zeilen', box).innerHTML = pos.length
      ? v.artikel.map((a, i) => (mengen[i] ? `<div class="ani-rg-zeile"><span>${zahl(mengen[i])} × ${esc(a.name)}</span><b>${geld(Math.round(mengen[i] * a.preis * 100))}</b></div>` : '')).join('')
      : `<span class="ani-rg-leer">${v.brutto ? 'Produkte' : 'Positionen'} antippen …</span>`;
    $('.ani-rg-betrag', box).textContent = geld(berechne(pos, 'inland').bruttoCent);
  };
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { v.artikel.forEach((a, i) => { mengen[i] = a.tipps; }); zeichne(); box.classList.add('pdf'); return null; }
  const a = aniSteuerung(box);
  const { t, zu, tipp } = a;
  const lauf = () => {
    a.neu();
    box.classList.remove('pdf');
    mengen.fill(0); zeichne();
    Object.assign($('.ani-ed-knopf', box), { textContent: 'E-Rechnung erstellen', className: 'ani-ed-knopf' });
    let zeit = 700;
    v.artikel.forEach((art, i) => {
      const el = $(`.ani-artikel[data-a="${i}"]`, box);
      t(zeit, () => zu(el)); zeit += 550;
      for (let k = 0; k < art.tipps; k++) { t(zeit, () => { tipp(el); mengen[i]++; zeichne(); }); zeit += 550; }
    });
    t(zeit + 300, () => zu($('.ani-ed-knopf', box)));
    t(zeit + 900, () => { const k = $('.ani-ed-knopf', box); tipp(k); Object.assign(k, { textContent: 'Erzeuge PDF …', className: 'ani-ed-knopf laeuft' }); });
    t(zeit + 1900, () => box.classList.add('pdf'));
    t(zeit + 7500, lauf);
  };
  lauf();
  return a.stopp;
}

let rundgangAnimationStopp = null;

/** Finger-Steuerung für die Rundgang-Animationen: bewegen, tippen, Zeitplan. */
function aniSteuerung(box) {
  const finger = $('.ani-finger', box);
  let timer = [];
  return {
    t: (ms, fn) => timer.push(setTimeout(fn, ms)),
    neu: () => {
      timer = [];
      finger.style.transition = 'none';
      finger.style.transform = `translate(${box.clientWidth - 46}px, ${box.clientHeight - 40}px)`;
      setTimeout(() => { finger.style.transition = ''; }, 50);
    },
    zu: (el) => {
      const b = box.getBoundingClientRect(); const r = el.getBoundingClientRect();
      finger.style.transform = `translate(${r.left - b.left + r.width / 2 - 12}px, ${r.top - b.top + r.height / 2 - 4}px)`;
    },
    tipp: (el) => {
      finger.classList.add('tippt'); el.classList.add('getippt');
      setTimeout(() => { finger.classList.remove('tippt'); el.classList.remove('getippt'); }, 260);
    },
    stopp: () => timer.forEach(clearTimeout),
  };
}
const ANI_WT = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'].map((w) => `<span class="ani-wt">${w}</span>`).join('');

/** Vereinfachte, lesbare Rechnung im Design „Ozean“ (Kopfbalken, helle Tabelle, Summenkasten) – für die Animationen. */
function ozeanBlattHtml() {
  const d = designVon('ozean');
  return `<div class="eb" style="--ak:${d.akzent};--hell:${d.hell}">
    <div class="eb-balken"><b>Gartenbau Muster</b><span>Lindenstr. 4 · 50667 Köln</span></div>
    <div class="eb-an"><b>Nuris</b><span>Waldweg 7 · 51503 Rösrath</span></div>
    <div class="eb-titel">Rechnung 2026-002</div>
    <div class="eb-meta">Rechnungsdatum: 30.11.26 · Leistungsdatum: November 2026</div>
    <div class="eb-tab"><span>Pos.</span><span>Beschreibung</span><span>Gesamt</span></div>
    <div class="eb-zeile"><span>1</span><span>Baumfällung Nuris<small>6., 13., 20., 27.11. · 4 Tage × 800 €</small></span><span>3.200,00 €</span></div>
    <div class="eb-summen"><div><span>zzgl. MwSt. 19 %</span><span>608,00 €</span></div><div class="eb-gesamt"><span>Gesamtbetrag</span><span>3.808,00 €</span></div></div>
    <div class="eb-fuss">IBAN DE02 1203 0000 0000 2020 51 · Steuernr. 217/5555/1234</div>
  </div>`;
}

/** Kleines Schema-Blatt eines Designs (Kopf, Zeilen, Tabelle, Summe) – für die Rundgang-Animation. */
function miniBlattHtml(d) {
  return `<span class="mb mb-${d.kopf} mt-${d.tabelle} ms-${d.summe}" style="--ak:${d.akzent};--hell:${d.hell}">
    <span class="mb-kopf"></span><span class="mb-name"></span><span class="mb-zeile k"></span><span class="mb-zeile k"></span>
    <span class="mb-titel"></span><span class="mb-tab"></span><span class="mb-zeile"></span><span class="mb-zeile"></span><span class="mb-zeile"></span>
    <span class="mb-summe"></span></span>`;
}
function designAnimationHtml() {
  return `<div class="ani-box breit ani-design" aria-hidden="true">
    <div class="ani-kopf"><strong>Design</strong><span class="ani-logo">Logo ✓</span></div>
    <div class="ani-galerie">${DESIGNS.map((d) => `<span class="ani-dkarte ${d.id === STANDARD_DESIGN ? 'std' : ''}" data-d="${d.id}">${miniBlattHtml(d)}<small>${esc(d.name)}</small><em>✓ Standard</em></span>`).join('')}</div>
    <div class="ani-lupe"><div class="ani-lupe-blatt">${ozeanBlattHtml()}</div>
      <div class="ani-lupe-titel"><b>Ozean</b> · Blauer Kopfbalken, frisch</div>
      <div class="ani-standard">Als Standard wählen</div></div>
    <div class="ani-finger">👆</div>
  </div>`;
}
function starteDesignAnimation(box) {
  if (!box) return null;
  const karte = (id) => $(`.ani-dkarte[data-d="${id}"]`, box);
  const setzeStandard = (id) => $$('.ani-dkarte', box).forEach((k) => k.classList.toggle('std', k.dataset.d === id));
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { setzeStandard('ozean'); return null; }
  const a = aniSteuerung(box);
  const { t, zu, tipp } = a;
  const lauf = () => {
    a.neu();
    box.classList.remove('lupe-offen');
    setzeStandard(STANDARD_DESIGN);
    // 1) durch die Galerie schauen
    t(600, () => zu(karte('kanzlei'))); t(1500, () => zu(karte('koralle'))); t(2400, () => zu(karte('ozean')));
    // 2) Ozean antippen → groß
    t(3000, () => { tipp(karte('ozean')); box.classList.add('lupe-offen'); });
    // 3) Als Standard wählen
    t(4600, () => zu($('.ani-standard', box)));
    t(5200, () => { tipp($('.ani-standard', box)); });
    t(5600, () => { box.classList.remove('lupe-offen'); setzeStandard('ozean'); });
    t(6400, () => zu(karte('ozean')));
    t(11000, lauf);
  };
  lauf();
  return a.stopp;
}

/** Kalender-Schritt: Vorlage rechts antippen, Tage antippen, ersten Tag anpassen, E-Rechnung erstellen. */
function zeitAnimationHtml(variante) {
  const V = variante === 'miete'
    ? { c1: 'Partyzelt', c2: 'Beamer', tag: 'Zelt', pop: 'Mo, 16.11. · Partyzelt', feld: 'Abholung', kunde: 'Familie Schmitz', erg: 'Familie Schmitz · 3 Tage · 428,40 €' }
    : { c1: 'Gartenpflege', c2: 'Baumfällung', tag: 'Garten', pop: 'Mo, 16.11. · Gartenpflege', feld: 'Von', kunde: 'Familie Meier', erg: 'Familie Meier · 3 Tage · 1.113,84 €' };
  const tage = Array.from({ length: 14 }, (_, i) => 9 + i); // 9.–22.11.2026, Mo–So
  return `<div class="ani-box breit" aria-hidden="true" data-kunde="${V.kunde}">
    <div class="ani-split">
      <div><div class="ani-kopf"><span>‹</span><strong>November 2026</strong><span>›</span></div>
        <div class="ani-kal">${ANI_WT}${tage.map((n) => `<span class="ani-tag" data-n="${n}"><b>${n}</b><i>${V.tag}</i></span>`).join('')}</div></div>
      <div class="ani-rechts">
        <div class="ani-rechnung">E-Rechnung erstellen</div>
        <div class="ani-label">Vorlagen</div>
        <div class="ani-vorlagen"><span class="ani-chip" data-v="garten"><i style="background:#2f8f6f"></i>${V.c1}</span><span class="ani-chip"><i style="background:#d9822b"></i>${V.c2}</span></div>
      </div>
    </div>
    <div class="ani-popup"><div class="ani-pop-titel">${V.pop}</div>
      <div class="ani-feld" data-f="zeit"><span>${V.feld}</span><b class="ani-zeit">08:00</b></div>
      <div class="ani-feld" data-f="kunde"><span>Kunde</span><b class="ani-kunde">wählen …</b></div>
      <div class="ani-speichern">Speichern</div></div>
    <div class="ani-ergebnis"><span class="ani-haken">✓</span><strong>E-Rechnung 2026-001</strong><small>${V.erg}</small></div>
    <div class="ani-finger">👆</div>
  </div>`;
}
function starteZeitAnimation(box) {
  if (!box) return null;
  const tag = (n) => $(`.ani-tag[data-n="${n}"]`, box);
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    [16, 17, 18].forEach((n) => tag(n).classList.add('voll'));
    box.classList.add('fertig');
    return null;
  }
  const a = aniSteuerung(box);
  const { t, zu, tipp } = a;
  const tippe = (el, text) => { el.textContent = ''; [...text].forEach((c, i) => t(i * 140, () => { el.textContent += c; })); };
  const lauf = () => {
    a.neu();
    box.classList.remove('popup-offen', 'fertig');
    $$('.ani-tag', box).forEach((e) => e.classList.remove('voll'));
    $$('.ani-chip', box).forEach((e) => e.classList.remove('an'));
    $('.ani-zeit', box).textContent = '08:00';
    Object.assign($('.ani-kunde', box), { textContent: 'wählen …', className: 'ani-kunde' });
    const chip = $('[data-v=garten]', box);
    // 1) Vorlage rechts neben dem Kalender antippen
    t(600, () => zu(chip)); t(1250, () => { tipp(chip); chip.classList.add('an'); });
    // 2) drei Tage antippen
    [16, 17, 18].forEach((n, i) => { t(1900 + i * 800, () => zu(tag(n))); t(2400 + i * 800, () => { tipp(tag(n)); tag(n).classList.add('voll'); }); });
    // 3) ersten Tag öffnen, Zeit ändern, Kunde wählen, speichern
    t(4500, () => zu(tag(16))); t(5000, () => { tipp(tag(16)); box.classList.add('popup-offen'); });
    t(5800, () => zu($('[data-f=zeit]', box))); t(6300, () => { tipp($('[data-f=zeit]', box)); tippe($('.ani-zeit', box), '09:30'); });
    t(7600, () => zu($('[data-f=kunde]', box))); t(8100, () => { tipp($('[data-f=kunde]', box)); Object.assign($('.ani-kunde', box), { textContent: box.dataset.kunde || 'Familie Meier', className: 'ani-kunde gesetzt' }); });
    t(9100, () => zu($('.ani-speichern', box))); t(9600, () => { tipp($('.ani-speichern', box)); box.classList.remove('popup-offen'); chip.classList.remove('an'); });
    // 4) E-Rechnung erstellen
    t(10400, () => zu($('.ani-rechnung', box))); t(10900, () => { tipp($('.ani-rechnung', box)); box.classList.add('fertig'); });
    t(15000, lauf);
  };
  lauf();
  return a.stopp;
}

/** E-Rechnungs-Schritt: ein voller Monat, „E-Rechnung erstellen“, die 4 Tage „Baumfällung Nuris“ wählen, fertig. */
const ANI_PROJEKTE = {
  s: { name: 'Gartenarbeit Schmitz', art: 'Gartenarbeit', kurz: 'Schmitz', farbe: '#2f8f6f' },
  m: { name: 'Gartenarbeit Meyer', art: 'Gartenarbeit', kurz: 'Meyer', farbe: '#3b6fd8' },
  n: { name: 'Baumfällung Nuris', art: 'Baumfällung', kurz: 'Nuris', farbe: '#d9822b' },
};
const ANI_MONAT = { 2: 's', 3: 'm', 4: 's', 5: 'm', 6: 'n', 9: 's', 10: 'm', 11: 's', 12: 'm', 13: 'n', 16: 's', 17: 's', 18: 'm', 19: 'm', 20: 'n', 23: 's', 24: 'm', 25: 's', 26: 'm', 27: 'n' };
const ANI_NURIS = [6, 13, 20, 27];
function rechnungAnimationHtml() {
  const tage = Array.from({ length: 28 }, (_, i) => 2 + i); // 2.–29.11.2026, Mo–So
  return `<div class="ani-box breit ani-monat" aria-hidden="true">
    <div class="ani-split">
      <div><div class="ani-kopf"><span>‹</span><strong>November 2026</strong><span>›</span></div>
        <div class="ani-kal">${ANI_WT}${tage.map((n) => { const p = ANI_PROJEKTE[ANI_MONAT[n]];
          return `<span class="ani-tag ${p ? 'voll' : ''}" data-n="${n}"><b>${n}</b>${p ? `<i style="background:${p.farbe}"><u>${p.art}</u>${p.kurz}</i>` : ''}</span>`; }).join('')}</div></div>
      <div class="ani-rechts">
        <div class="ani-rechnung">E-Rechnung erstellen</div>
        <div class="ani-auswahl"><b class="ani-zaehler">0 Tage</b><small class="ani-summe">Tage antippen</small><span class="ani-weiter">Weiter →</span></div>
        <div class="ani-label">Vorlagen</div>
        <div class="ani-vorlagen">${Object.values(ANI_PROJEKTE).map((p) => `<span class="ani-chip"><i style="background:${p.farbe}"></i>${p.name}</span>`).join('')}</div>
      </div>
    </div>
    <div class="ani-editor">
      <div class="ani-ed-kopf">Neue E-Rechnung <small>2026-002</small></div>
      <div class="ani-ed-zeile"><span>Kunde</span><b>Nuris</b></div>
      <div class="ani-ed-zeile"><span>Leistungsdatum</span><b>November 2026</b></div>
      <div class="ani-ed-pos"><span><b>Baumfällung Nuris</b><small>6., 13., 20., 27.11.2026</small></span><span class="r">4 Tage × 800 €<b>3.200,00 €</b></span></div>
      <div class="ani-ed-zeile klein"><span>zzgl. 19 % MwSt.</span><span>608,00 €</span></div>
      <div class="ani-ed-summe"><span>Gesamt</span><b>3.808,00 €</b></div>
      <div class="ani-ed-knopf">E-Rechnung erstellen</div>
    </div>
    <div class="ani-pdf">${ozeanBlattHtml()}
      <div class="ani-pdf-info"><span class="ani-pdf-datei"><span>PDF</span></span><div><strong>Rechnung_2026-002.pdf</strong><small>✓ E-Rechnung (ZUGFeRD) · Speichern · Teilen</small></div></div></div>
    <div class="ani-finger">👆</div>
  </div>`;
}
function starteRechnungAnimation(box) {
  if (!box) return null;
  const tag = (n) => $(`.ani-tag[data-n="${n}"]`, box);
  const zaehler = (n) => {
    $('.ani-zaehler', box).textContent = `${n} ${n === 1 ? 'Tag' : 'Tage'}`;
    $('.ani-summe', box).textContent = n ? `${geld(n * 80000)} netto` : 'Tage antippen';
  };
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    box.classList.add('waehlen', 'editor', 'pdf'); ANI_NURIS.forEach((n) => tag(n).classList.add('markiert')); zaehler(4);
    return null;
  }
  const a = aniSteuerung(box);
  const { t, zu, tipp } = a;
  const lauf = () => {
    a.neu();
    box.classList.remove('waehlen', 'editor', 'pdf');
    $$('.ani-tag', box).forEach((e) => e.classList.remove('markiert'));
    Object.assign($('.ani-ed-knopf', box), { textContent: 'E-Rechnung erstellen', className: 'ani-ed-knopf' });
    zaehler(0);
    // 1) „E-Rechnung erstellen“ antippen → Auswahlmodus
    t(700, () => zu($('.ani-rechnung', box))); t(1300, () => { tipp($('.ani-rechnung', box)); box.classList.add('waehlen'); });
    // 2) die vier Tage „Baumfällung Nuris“ antippen
    ANI_NURIS.forEach((n, i) => {
      t(2100 + i * 900, () => zu(tag(n)));
      t(2600 + i * 900, () => { tipp(tag(n)); tag(n).classList.add('markiert'); zaehler(i + 1); });
    });
    // 3) Weiter → der Rechnungs-Editor öffnet sich mit allem schon ausgefüllt
    t(6200, () => zu($('.ani-weiter', box))); t(6800, () => { tipp($('.ani-weiter', box)); box.classList.add('editor'); });
    t(7900, () => zu($('.ani-ed-pos', box)));
    // 4) E-Rechnung erstellen → fertiges PDF
    t(9600, () => zu($('.ani-ed-knopf', box)));
    t(10200, () => { const k = $('.ani-ed-knopf', box); tipp(k); Object.assign(k, { textContent: 'Erzeuge PDF …', className: 'ani-ed-knopf laeuft' }); });
    t(11300, () => box.classList.add('pdf'));
    t(17000, lauf);
  };
  lauf();
  return a.stopp;
}

// ---------- Werbe-Intro (Testversion, vor „Teste Bexeta“) ----------
const INTRO_PUNKTE = [
  ['⚡', '<b>2 Minuten</b> bis zur ersten E-Rechnung'],
  ['💶', '<b>49 € einmalig</b> – kein Abo. Nie.'],
  ['📅', '<b>Tage antippen</b> – Rechnung steht'],
  ['✏️', '<b>Direkt auf der Rechnung arbeiten</b> – antippen, ändern, fertig'],
  ['📝', '<b>Angebote schreiben</b> – angenommen? Ein Tipp, und es ist die Rechnung'],
  ['✅', '<b>E-Rechnung (ZUGFeRD)</b> – Pflicht erfüllt'],
  ['🏛️', '<b>XRechnung</b> für Behörden'],
  ['✉️', '<b>Versand direkt aus der App</b>'],
  ['🔒', '<b>Ende-zu-Ende verschlüsselt</b> – deine Daten gehören dir'],
  ['📱', '<b>Handy, Tablet, PC</b> – auch offline'],
  ['🎨', '<b>10 Designs</b> + dein Logo'],
  ['🧾', '<b>Abschläge, Mahnungen, Storno</b> – alles drin'],
];
const INTRO_ZEILEN = [['Gartenarbeit · 8 Std.', 36000], ['Azubi · 8 Std.', 22400], ['Anfahrt', 2500], ['Grünschnitt entsorgen', 3500]];
function zeigeIntro(weiter) {
  $('#intro')?.remove();
  const box = document.createElement('div');
  box.id = 'intro'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', 'Bexeta');
  document.body.classList.add('willkommen', 'intro-aktiv');
  const netto = INTRO_ZEILEN.reduce((a, [, c]) => a + c, 0);
  const brutto = Math.round(netto * 1.19);
  box.innerHTML = `
    <div class="intro-blob b1"></div><div class="intro-blob b2"></div><div class="intro-blob b3"></div>
    <div class="intro-buehne">
      <div class="intro-text">
        <div class="intro-marke"><span class="intro-logo">B</span>Bexeta</div>
        <div class="intro-kopf"><h1 class="intro-titel"><span>Rechnung fertig,</span> <span>bevor der Kaffee</span> <span>kalt ist.</span></h1>
          ${KAUF_AKTIV ? '<div class="intro-bumper" aria-label="Kein Abo. Nur 49 Euro."><span class="intro-bumper-in"><small>Kein Abo.</small><b>Nur 49.–</b></span></div>' : ''}</div>
        <p class="intro-unter">Die E-Rechnungs-App für alle, die lieber arbeiten als Papierkram machen.</p>
        <ul class="intro-punkte">${INTRO_PUNKTE.filter(([ic]) => KAUF_AKTIV || ic !== '💶').map(([ic, t, bald], i) => `<li style="--i:${i}"><span class="intro-ic">${ic}</span><span>${t}${bald ? ' <em class="intro-bald">bald</em>' : ''}</span></li>`).join('')}</ul>
      </div>
      <div class="intro-bild" aria-hidden="true">
        <div class="intro-blatt">
          <div class="intro-blatt-kopf"><span class="intro-logo klein">B</span><div><strong>Gartenbau Sonnenschein</strong><small>E-Rechnung 2026-001 · Familie Schmitz</small></div></div>
          ${INTRO_ZEILEN.map(([t, c]) => `<div class="intro-zeile"><span>${t}</span><b>${geld(c)}</b></div>`).join('')}
          <div class="intro-summe"><span>Gesamt inkl. MwSt.</span><b data-intro-summe>0,00 €</b></div>
          <div class="intro-stempel">E-Rechnung ✓</div>
          <div class="intro-qr"><span class="intro-qr-bild"></span>Per QR-Code bezahlt</div>
        </div>
      </div>
    </div>
    <div class="intro-fuss">
      <div class="intro-wahl">
        <button type="button" class="intro-los intro-testen" data-intro="testen">Testen</button>
        <button type="button" class="intro-los" data-intro="starten">Starten →</button>
      </div>
      <span class="intro-klein"><b>Testen:</b> mit Beispielen ausprobieren · <b>Starten:</b> gleich mit deinen echten Daten einrichten</span>
    </div>`;
  document.body.append(box);
  // Rechnung baut sich auf: Zeilen → Summe zählt hoch → Stempel → bezahlt – dann von vorn
  const ruhig = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const blatt = $('.intro-blatt', box);
  const summe = $('[data-intro-summe]', box);
  let uhren = [];
  let rahmen = 0;
  const spaeter = (ms, f) => uhren.push(setTimeout(f, ms));
  const zaehle = () => {
    const start = performance.now();
    const schritt = (jetzt) => {
      const x = Math.min(1, (jetzt - start) / 900);
      summe.textContent = geld(Math.round(brutto * (1 - (1 - x) ** 3)));
      if (x < 1) rahmen = requestAnimationFrame(schritt);
    };
    rahmen = requestAnimationFrame(schritt);
  };
  const lauf = () => {
    blatt.className = 'intro-blatt';
    summe.textContent = geld(0);
    $$('.intro-zeile', box).forEach((z, i) => spaeter(900 + i * 520, () => z.classList.add('da')));
    spaeter(900 + INTRO_ZEILEN.length * 520, () => { blatt.classList.add('summe'); zaehle(); });
    spaeter(900 + INTRO_ZEILEN.length * 520 + 1100, () => blatt.classList.add('stempel'));
    spaeter(900 + INTRO_ZEILEN.length * 520 + 2000, () => blatt.classList.add('bezahlt'));
    spaeter(900 + INTRO_ZEILEN.length * 520 + 5200, () => { $$('.intro-zeile', box).forEach((z) => z.classList.remove('da')); blatt.classList.add('aus'); spaeter(600, lauf); });
  };
  // Scheinwerfer wandert über die Stichpunkte
  const punkte = $$('.intro-punkte li', box);
  let hell = -1;
  const wandern = () => { punkte[hell]?.classList.remove('hell'); hell = (hell + 1) % punkte.length; punkte[hell].classList.add('hell'); };
  let scheinwerfer = 0;
  if (!ruhig) spaeter(800 + punkte.length * 90 + 500, () => { wandern(); scheinwerfer = setInterval(wandern, 1400); });
  if (ruhig) { $$('.intro-zeile', box).forEach((z) => z.classList.add('da')); blatt.classList.add('summe', 'stempel', 'bezahlt'); summe.textContent = geld(brutto); } else lauf();
  $('[data-intro="starten"]', box).focus({ preventScroll: true });
  $$('[data-intro]', box).forEach((knopf) => knopf.onclick = () => {
    uhren.forEach(clearTimeout); uhren = []; cancelAnimationFrame(rahmen); clearInterval(scheinwerfer);
    box.classList.add('weg');
    setTimeout(() => { box.remove(); document.body.classList.remove('intro-aktiv', 'willkommen'); weiter?.(knopf.dataset.intro); }, ruhig ? 0 : 380);
  });
}

async function starteRundgang(schritt = 0) {
  let box = $('#rundgang');
  if (!box) { box = document.createElement('div'); box.id = 'rundgang'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); document.body.append(box); }
  document.body.classList.add('rundgang-aktiv');
  const SCHRITTE = rundgangSchritte();
  schritt = Math.min(schritt, SCHRITTE.length - 1);
  const s = SCHRITTE[schritt];
  document.body.classList.toggle('willkommen', !!s.start);
  $$('.tabs a').forEach((a) => a.classList.toggle('ziel', a.dataset.tab === s.ziel));
  const linksZeigen = innerWidth >= 900;
  box.innerHTML = `
    <div class="rg-inhalt">
      ${s.start ? "" : `<div class="rg-punkte" aria-hidden="true">${SCHRITTE.map((_, i) => `<span class="${i === schritt ? 'jetzt' : i < schritt ? 'ok' : ''}"></span>`).join('')}</div>`}
      <h1 class="rg-titel">${s.titel}</h1>
      ${s.animation === 'zeit' ? zeitAnimationHtml(s.variante) : s.animation === 'rechnung' ? rechnungAnimationHtml() : s.animation === 'design' ? designAnimationHtml() : s.animation === 'editor' ? editorAnimationHtml(s.variante) : ''}
      <p class="rg-text">${s.text}</p>
      ${s.taetigkeit ? taetigkeitKartenHtml(state.profil.taetigkeiten || []) : ''}
      ${s.frage ? `<div class="rg-wahl">
          <button class="primaer gross" data-rg="fuehren">Ja, hilf mir bei meiner ersten Test-Rechnung 🙌</button>
          <button class="gross" data-rg="selbst">Nein danke, ich leg selbst los</button>
          <button class="link-btn" data-rg="zurueck">← Rundgang zurück</button></div>`
        : `<div class="rg-knoepfe">${schritt ? '<button class="gross" data-rg="zurueck">← Zurück</button>' : ''}<button class="primaer gross" data-rg="weiter">${s.knopf || 'Weiter →'}</button></div>
          ${s.start ? '<button class="link-btn rg-skip" data-rg="selbst">' + (s.voll ? 'Ohne Einrichtung direkt zur App' : ton('Nö, ich klick mich lieber selbst durch', 'Ohne Einrichtung starten')) + '</button>' : s.taetigkeit ? '<button class="link-btn rg-skip" data-rg="alles">Ich weiß noch nicht – alles zeigen</button>' : '<button class="link-btn rg-skip" data-rg="ueberspringen">Rundgang überspringen</button>'}`}
    </div>
`;

  rundgangAnimationStopp?.();
  rundgangAnimationStopp = s.animation === 'zeit' ? starteZeitAnimation($('.ani-box', box)) : s.animation === 'rechnung' ? starteRechnungAnimation($('.ani-box', box))
    : s.animation === 'design' ? starteDesignAnimation($('.ani-box', box)) : s.animation === 'editor' ? starteEditorAnimation($('.ani-box', box)) : null;
  // Auswahl „Was verkaufst du?“: Weiter erst, wenn etwas angekreuzt ist
  if (s.taetigkeit) {
    const weiterKnopf = $('[data-rg="weiter"]', box);
    const pruefen = () => { weiterKnopf.disabled = !$$('[data-t]:checked', box).length; };
    $$('[data-t]', box).forEach((c) => c.onchange = pruefen); pruefen();
  }
  const pfeil = $('.rg-pfeil', box);
  const ziel = s.ziel && $(`.tabs a[data-tab="${s.ziel}"]`);
  if (pfeil && ziel) {
    const r = ziel.getBoundingClientRect();
    if (linksZeigen) Object.assign(pfeil.style, { left: `${r.right + 12}px`, top: `${r.top + r.height / 2 - 30}px` });
    else Object.assign(pfeil.style, { left: `${r.left + r.width / 2 - 30}px`, top: `${r.top - 118}px` });
  }
  window.onresize = () => starteRundgang(schritt);

  $$('[data-rg]', box).forEach((b) => b.onclick = async () => {
    const a = b.dataset.rg;
    if (s.taetigkeit && (a === 'weiter' || a === 'alles')) {
      await speichereTaetigkeiten(a === 'alles' ? TAETIGKEITEN.map((t) => t.id) : $$('[data-t]:checked', box).map((c) => c.value));
      return starteRundgang(schritt + 1);
    }
    if (a === 'weiter' && s.start) {
      // Willkommen → sofort die erste Test-Rechnung (der Rundgang bleibt unter Profil → Hilfe)
      if (s.voll) { await db.loesche('meta', 'einrichtungIds'); await db.speichere('meta', 'laeuft', 'vollEinrichtung'); modusSetze('assistent'); }
      await db.speichere('meta', 'gesehen', 'rundgang');
      await db.speichere('meta', 'aktiv', 'onboarding');
      return starteEinrichtung(0);
    }
    if (a === 'weiter') return starteRundgang(schritt + 1);
    if (a === 'zurueck') return starteRundgang(Math.max(0, schritt - 1));
    await db.speichere('meta', 'gesehen', 'rundgang');
    beendeRundgang();
    if (a === 'fuehren' || a === 'ueberspringen') {
      // Einrichtung in kleinen Schritten (Design, Tätigkeit, Profil) – danach führt der Assistent weiter
      await db.speichere('meta', 'aktiv', 'onboarding');
      return starteEinrichtung(0);
    } else if (a === 'selbst') {
      await db.speichere('meta', 'fertig', 'onboarding');
      if (s.voll) toast('Tipp: Kunden, Positionen, Vorlagen, Design und Profil öffnen jeweils einen kurzen Assistenten.');
      if (location.hash === '#' + startseite()) route(); else location.hash = '#' + startseite();
    }
  });
  $('[data-rg="weiter"], [data-rg="fuehren"]', box)?.focus();
}
/** Roter Pfeil aufs Menü – zeigt in der Einrichtung, wo das Ganze später in der App wohnt. */
const EINRICHTUNG_MENUE = { design: 'design', logo: 'design', adresse: 'profil', steuer: 'profil', bank: 'profil', nummern: 'profil', kunde: 'kunden',
  positionen: 'positionen', schreiben: 'rechnungen', vorlage: 'projekte', tage: 'zeit', abrechnen: 'zeit', mengen: 'rechnungen', kasse: 'rechnungen' };
let menuePfeilZiel = null;
function zeigeMenuePfeil(tab) {
  menuePfeilZiel = tab || null;
  const box = $('#rundgang');
  $$('.tabs a').forEach((a) => a.classList.toggle('ziel', !!tab && a.dataset.tab === tab));
  $('.rg-pfeil', box)?.remove();
}
window.addEventListener('resize', () => { if (menuePfeilZiel && $('#rundgang')) zeigeMenuePfeil(menuePfeilZiel); });

function beendeRundgang() {
  menuePfeilZiel = null;
  einrichtungKontext = null;
  rundgangAnimationStopp?.(); rundgangAnimationStopp = null;
  $('#rundgang')?.remove();
  document.body.classList.remove('rundgang-aktiv', 'willkommen');
  $$('.tabs a.ziel').forEach((a) => a.classList.remove('ziel'));
  window.onresize = null;
}

// ---------- Einrichtung: Design → Was verkaufst du? → Profil → Kunde → Positionen → Vorlage ----------
// Vollbild wie der Rundgang, je Schritt nur wenige Felder. Alles ist grau mit einem Muster vorbelegt:
// „Muster übernehmen“ macht es schwarz und geht direkt weiter – für Test-Rechnungen reicht das völlig.
const MUSTER_BERUFE = {
  zeit: { annahme: 'du hast eine Gärtnerei 🌱', firma: 'Gartenbau Sonnenschein',
    kunde: { name: 'Familie Schmitz', strasse: 'Gartenweg 3', plz: '50667', ort: 'Köln', email: 'schmitz@example.com' },
    positionen: [
      { name: 'Gartenarbeit', einheit: 'Std.', preis: 45, kategorie: 'arbeit' }, { name: 'Azubi', einheit: 'Std.', preis: 28, kategorie: 'arbeit' },
      { name: 'Anfahrt', einheit: 'Pauschal', preis: 25, kategorie: 'fahrt' }, { name: 'Grünschnitt entsorgen', einheit: 'Pauschal', preis: 35, kategorie: 'sonstiges' }],
    vorlage: { name: 'Gartenpflege', abrechnung: 'stunde', extras: [1, 2], stunden: 5 },
    weitere: [{ name: 'Heckenschnitt', haupt: 0, extras: [2], stunden: 4 }, { name: 'Baumfällung', haupt: 0, extras: [1, 3], stunden: 7 }] },
  projekt: { annahme: 'du moderierst Events 🎤', firma: 'Studio Sonnenschein',
    kunde: { name: 'Eventagentur Lindner GmbH', strasse: 'Hafenstraße 12', plz: '20459', ort: 'Hamburg', email: 'info@example.com' },
    positionen: [
      { name: 'Moderation Firmenfeier (Pauschale)', einheit: 'Pauschal', preis: 950, kategorie: 'arbeit' }, { name: 'Vorgespräch & Ablaufplanung', einheit: 'Std.', preis: 90, kategorie: 'arbeit' },
      { name: 'Technik-Paket (Mikro & Box)', einheit: 'Pauschal', preis: 180, kategorie: 'geraet' }, { name: 'Anfahrt', einheit: 'km', preis: 0.5, kategorie: 'fahrt' }],
    mengen: [1, 3, 1, 120] },
  waren: { annahme: 'du töpferst 🏺', firma: 'Töpferei Sonnenschein',
    kunde: { name: 'Familie Meier', strasse: 'Gartenweg 3', plz: '50667', ort: 'Köln', email: 'meier@example.com' },
    positionen: [
      { name: 'Tasse Steinzeug', einheit: 'Stk.', preis: 35, kategorie: 'waren' }, { name: 'Schale groß', einheit: 'Stk.', preis: 48, kategorie: 'waren' },
      { name: 'Vase handgedreht', einheit: 'Stk.', preis: 65, kategorie: 'waren' }, { name: 'Versand', einheit: 'Pauschal', preis: 5.9, kategorie: 'fahrt' }],
    mengen: [2, 1, 1, 1] },
  miete: { annahme: 'du verleihst Partyzelte ⛺', firma: 'Zeltverleih Sonnenschein',
    kunde: { name: 'Familie Schmitz', strasse: 'Lindenallee 8', plz: '40210', ort: 'Düsseldorf', email: 'schmitz@example.com' },
    positionen: [
      { name: 'Partyzelt 6 × 3 m', einheit: 'Tag', preis: 120, kategorie: 'geraet' }, { name: 'Stehtisch', einheit: 'Tag', preis: 8, kategorie: 'geraet' },
      { name: 'Bierzeltgarnitur', einheit: 'Tag', preis: 15, kategorie: 'geraet' }, { name: 'Lieferung & Aufbau', einheit: 'Pauschal', preis: 60, kategorie: 'fahrt' }],
    vorlage: { name: 'Partyzelt-Paket', abrechnung: 'tag', extras: [1, 3] },
    weitere: [{ name: 'Stehtisch-Paket', haupt: 1, extras: [3] }, { name: 'Bierzelt-Set', haupt: 2, extras: [3] }] },
};
/** Die zwei weiteren Muster-Kunden für die zusätzlichen Vorlagen im Kalender */
const MUSTER_WEITERE_KUNDEN = [
  { name: 'Familie Meyer', strasse: 'Lindenweg 5', plz: '50668', ort: 'Köln', email: 'meyer@example.com' },
  { name: 'Familie Bauer', strasse: 'Am Hang 12', plz: '50999', ort: 'Köln', email: 'bauer@example.com' },
];
/** Das Beispiel, das am besten passt (bei mehreren Tätigkeiten: Arbeitszeit vor Projekten vor Waren vor Vermietung). */
const musterBeruf = () => MUSTER_BERUFE[['zeit', 'projekt', 'waren', 'miete'].find((t) => hat(t)) || 'zeit'];
const MUSTER = {
  strasse: 'Musterstraße 1', plz: '12345', ort: 'Musterstadt', email: 'hallo@example.com', telefon: '0221 1234567',
  steuernummer: '123/456/78901', iban: 'DE02 1203 0000 0000 2020 51',
  namen: Object.values(MUSTER_BERUFE).map((b) => b.firma),
};
/** Stehen noch Musterdaten im Profil? (Für echte E-Rechnungen bitte die eigenen Daten eintragen.) */
const hatMusterdaten = (p = state.profil) => MUSTER.namen.includes(p.name) || p.strasse === MUSTER.strasse || p.steuernummer === MUSTER.steuernummer || p.iban === MUSTER.iban;
const musterHinweisHtml = () => (hatMusterdaten() ? `<div class="karte muster-hinweis"><strong>🧪 Im Profil stehen noch Musterdaten</strong> (${esc(state.profil.name || '')}, ${esc(state.profil.strasse || '')} …). Für echte E-Rechnungen trag bitte deine eigenen Daten ein. <a class="link" href="#profil">Zum Profil</a></div>` : '');

const EINRICHTUNG = [
  { id: 'design', titel: ton('Zuerst das Schöne 🎨', 'Design der Rechnung'), text: ton('Wie sollen deine E-Rechnungen aussehen? Tipp eins an – umentscheiden kannst du dich jederzeit.', 'Wähle ein Design für deine E-Rechnungen. Du kannst es jederzeit ändern.') },
  { id: 'logo', titel: ton('Dein Logo 🖼️', 'Dein Logo'), text: ton('Lade jetzt dein Logo hoch – es kommt auf jede E-Rechnung. Keins zur Hand? Dann nimm erst mal unseres.', 'Lade jetzt dein Logo hoch. Es erscheint auf jeder E-Rechnung. Als Muster nehmen wir das Bexeta-Logo.') },
  { id: 'taetigkeit', titel: ton('Und was verkaufst du so? 🛍️', 'Deine Tätigkeit'), text: ton('Kreuz alles an, was passt. Dann zeigen wir dir nur das, was du wirklich brauchst.', 'Wähle aus, was du abrechnest. Bexeta zeigt dir dann nur die passenden Funktionen.') },
  { id: 'adresse', titel: ton('Wer bist du? 👋', 'Deine Firmendaten'), text: ton('Das steht oben auf jeder E-Rechnung. Keine Lust zu tippen? Das Muster reicht für Test-Rechnungen völlig.', 'Diese Angaben stehen im Kopf jeder E-Rechnung. Für Test-Rechnungen kannst du die Musterdaten übernehmen.') },
  { id: 'steuer', titel: ton('Jetzt die Nummern, die man nie parat hat 🙈', 'Steuerangaben'), text: ton('Steuernummer <strong>oder</strong> USt-IdNr. – eins von beiden muss aufs Papier. Liegt gerade nicht rum? Muster rein, später nachtragen.', 'Auf jeder Rechnung steht die Steuernummer <strong>oder</strong> die USt-IdNr. Hast du sie gerade nicht zur Hand, übernimm das Muster und trag sie später im Profil nach.') },
  { id: 'bank', titel: ton('Wohin mit dem Geld? 💸', 'Bankverbindung'), text: ton('Deine IBAN kommt auf die Rechnung – samt QR-Code. Dein Kunde scannt ihn mit der Banking-App, und zack: bezahlt.', 'Deine IBAN erscheint auf der Rechnung, zusammen mit einem QR-Code. Dein Kunde scannt ihn mit seiner Banking-App und überweist direkt.') },
  { id: 'nummern', titel: ton('Zahlen 😠', 'Rechnungsnummern'), text: ton('<strong>Keine Panik – es ist einfacher, als du denkst.</strong> Hier geht es um deine Rechnungs- und Angebotsnummern. Wir haben mal was für dich ausgewählt.', 'Rechnungen und Angebote werden fortlaufend nummeriert. Wir haben ein übliches Format vorausgewählt – du kannst es übernehmen oder anpassen.') },
  { id: 'kunde', titel: ton('Wer zahlt? 🤑', 'Dein erster Kunde'), text: ton('Dein Profil steht – stark! 🎉 Jetzt dein erster Kunde. Kein echter zur Hand? Dann nimm unseren.', 'Dein Profil ist vollständig. Lege jetzt einen Kunden an – oder übernimm für den Test den Musterkunden.') },
  { id: 'positionen', titel: ton('Jetzt geht’s ums Geld 💶', 'Deine Positionen'), text: '' },
  { id: 'schreiben', titel: ton('Zahltag! 💸', 'Rechnung schreiben'), text: '' },
  { id: 'vorlage', titel: ton('Faulheit ist eine Tugend 😴', 'Rechnungsvorlage'), text: '' },
  { id: 'tage', titel: ton('Showtime! 🎬', 'Arbeitstage eintragen'), text: '' },
  { id: 'abrechnen', titel: ton('Turbo-Zahltag! ⚡', 'Rechnung aus dem Kalender'), text: '' },
  { id: 'mengen', titel: ton('Was darf’s sein? 🧾', 'Mengen'), text: '' },
  { id: 'kasse', titel: ton('Kassensturz! 💰', 'Rechnung prüfen und erstellen'), text: '' },
];
/** Vorlage und Kalender gibt es nur für Kalender-Nutzer (Arbeitszeit, Vermietung) – die anderen tragen Mengen ein. */
const NUR_DEMO = ['schreiben', 'tage', 'abrechnen', 'mengen', 'kasse'];
/** Assistent für einen einzelnen Bereich (Vollversion): { bereich, nur: [Schritt-IDs], titel, text, fertig } */
let einrichtungKontext = null;
const einrichtungSchritte = () => (einrichtungKontext
  ? EINRICHTUNG.filter((s) => einrichtungKontext.nur.includes(s.id))
  : EINRICHTUNG.filter((s) => (['schreiben', 'vorlage', 'tage', 'abrechnen'].includes(s.id) ? nutztKalender() : s.id === 'mengen' ? !nutztKalender() : true))
    .filter((s) => istTest() || !NUR_DEMO.includes(s.id))
    // Vollversion: Rechnungsvorlagen kommen erst später (eigener Assistent unter „Rechnungsvorlagen“) – nach den Positionen geht es direkt zur Rechnung
    .filter((s) => istTest() || s.id !== 'vorlage')
    // Vollversion: keine Tätigkeits-Abfrage – was jemand abrechnet, ergibt sich aus Positionen und Kalender (änderbar im Profil)
    .filter((s) => istTest() || s.id !== 'taetigkeit'));
/** Texte der Einrichtung in der Vollversion – echte Daten, die grauen Angaben sind nur Beispiele. */
const VOLL_TEXT = {
  logo: 'Lade jetzt dein Logo hoch. Es erscheint auf jeder E-Rechnung. Ohne Logo geht es auch – dann einfach weiter.',
  adresse: 'Diese Angaben stehen im Kopf jeder E-Rechnung. Die grauen Angaben sind nur Beispiele.',
  steuer: 'Auf jeder Rechnung steht die Steuernummer <strong>oder</strong> die USt-IdNr. Du findest sie zum Beispiel auf deinem Steuerbescheid.',
  bank: 'Deine IBAN erscheint auf der Rechnung, zusammen mit einem QR-Code. Dein Kunde scannt ihn mit seiner Banking-App und überweist direkt.',
  kunde: 'Lege deinen ersten Kunden an. Weitere Kunden kannst du jederzeit hinzufügen.',
  positionen: 'Trage ein, was du abrechnest – mit Einheit und Preis. Die grauen Einträge sind nur Beispiele, leere Zeilen werden ignoriert.',
};
/** Bedienung in der Vollversion: Assistent (Standard) oder Expertenmodus */
const modusHole = () => { try { return sessionStorage.getItem('bexeta-modus') || 'assistent'; } catch { return 'assistent'; } };
const modusSetze = (m) => { try { sessionStorage.setItem('bexeta-modus', m); } catch { /* egal */ } state.modus = m; };
const assistentModus = async () => !istTest();
const ASSISTENT = {
  kunden: { nur: ['kunde'], titel: { kunde: 'Neuer Kunde' }, text: { kunde: 'Trage die Anschrift deines Kunden ein – so erscheint sie auf der Rechnung. Die grauen Angaben sind nur Beispiele.' },
    liste: () => state.kunden, bearbeiten: (x, cb) => kundeDialog(x, cb), gespeichert: 'Der Kunde ist angelegt.', noch: 'Weiteren Kunden anlegen' },
  positionen: { nur: ['positionen'], titel: { positionen: 'Neue Positionen' }, text: { positionen: 'Trage ein, was du abrechnest – mit Einheit und Preis. Leere Zeilen werden ignoriert, die grauen Einträge sind nur Beispiele.' },
    liste: () => state.leistungen, bearbeiten: (x, cb) => leistungDialog(x, cb), gespeichert: 'Die Positionen sind gespeichert.', noch: 'Weitere Positionen anlegen' },
  projekte: { nur: ['vorlage'], titel: { vorlage: 'Neue Rechnungsvorlage' },
    liste: () => state.projekte.filter((x) => !x.archiviert), bearbeiten: (x, cb) => projektDialog(x, cb), gespeichert: 'Die Rechnungsvorlage ist gespeichert.', noch: 'Weitere Vorlage anlegen' },
  profil: { nur: ['taetigkeit', 'adresse', 'steuer', 'bank', 'nummern'], titel: {}, gespeichert: 'Dein Profil ist gespeichert.' },
  design: { nur: ['design', 'logo'], titel: {}, gespeichert: 'Das Design ist gespeichert.' },
};
async function starteAssistent(bereich) {
  const a = ASSISTENT[bereich];
  if (!a) return;
  await db.loesche('meta', 'assistentIds');
  einrichtungKontext = { bereich, nur: a.nur, titel: a.titel || {}, text: a.text || {}, fertig: () => assistentGespeichert(bereich) };
  return starteEinrichtung(0);
}
/** Nach dem Speichern: „Noch einen?“ oder fertig */
async function assistentGespeichert(bereich) {
  const a = ASSISTENT[bereich];
  const zurStart = () => { const ziel = '#' + startseite(); if (location.hash === ziel) route(); else location.hash = ziel; };
  if (!a.noch) { toast(a.gespeichert); return zurStart(); }
  const box = document.createElement('div'); box.id = 'rundgang'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true');
  document.body.append(box); document.body.classList.add('rundgang-aktiv');
  zeigeMenuePfeil(EINRICHTUNG_MENUE[a.nur[0]]);
  box.innerHTML = `<div class="rg-inhalt ein-inhalt"><h1 class="rg-titel">Gespeichert ✓</h1><p class="rg-text">${a.gespeichert}</p>
    <div class="ein-leiste"><button type="button" data-af="noch">${a.noch}</button><button type="button" class="primaer" data-af="fertig">Fertig</button></div>
    <button type="button" class="link-btn rg-skip" data-af="liste">Alle anzeigen</button>
    <button type="button" class="experten-knopf" data-af="liste">Expertenmodus</button></div>`;
  $('[data-af="noch"]', box).onclick = () => { beendeRundgang(); starteAssistent(bereich); };
  $('[data-af="fertig"]', box).onclick = () => { beendeRundgang(); zurStart(); };
  $$('[data-af="liste"]', box).forEach((x) => x.onclick = () => { beendeRundgang(); state.assistentPause = bereich; const ziel = '#' + bereich; if (location.hash === ziel) route(); else location.hash = ziel; });
  $('[data-af="fertig"]', box).focus();
}
const HANDY_TIPP = ton('<div class="ein-handy"><span aria-hidden="true">📱</span><span><strong>Auf dem Handy geht’s noch schneller:</strong> Bexeta einmal zum Home-Bildschirm hinzufügen – dann abends kurz den Tag antippen, fertig. Am Monatsende schreibt sich die Rechnung quasi von selbst.</span></div>',
  '<div class="ein-handy"><span aria-hidden="true">📱</span><span><strong>Tipp für das Smartphone:</strong> Füge Bexeta zum Home-Bildschirm hinzu. Dann trägst du Arbeitstage direkt vor Ort ein und erstellst die Rechnung am Monatsende mit wenigen Klicks.</span></div>');
const plusChipsHtml = () => `<div class="ein-plus"><span class="hinweis">Noch was dazu?</span>${state.leistungen.map((l) => `<button type="button" class="ein-chip" data-plus="${l.id}">＋ ${esc(l.name)}</button>`).join('')}<button type="button" class="ein-chip neu" data-plus="">＋ Eigene Zeile</button></div>`;
/**
 * Kopplung im Assistenten (wie in der Buchhaltung): „Editor 🔗 + Schnittplatz“ – wer Editor abrechnet, bekommt direkt
 * danach die zweite Rechnung „Schnittplatz“ mit denselben Tagen. Eine Auswahl für beide Richtungen:
 * nach:ID = danach zweite Rechnung aus ID · zu:ID = diese Vorlage ist die zweite Rechnung zu ID.
 */
function vorlageKopplungHtml(v) {
  const andere = state.projekte.filter((x) => !x.archiviert && x.id !== v?.id);
  const zu = andere.find((x) => x.gekoppeltMit && x.gekoppeltMit === v?.id);
  const wert = v?.gekoppeltMit && projekt(v.gekoppeltMit) ? `nach:${v.gekoppeltMit}` : zu ? `zu:${zu.id}` : '';
  const offen = !!wert || !!gfId(v?.geschaeft);
  return `<details class="mehr ein-kopplung" ${offen ? 'open' : ''}><summary>🔗 Zweite Rechnung koppeln${gewerbeAktiv() ? ' & Geschäftsfeld' : ''} <span class="hinweis">(optional)</span></summary>
    <p class="hinweis" style="margin-top:4px">Rechnest du zu dieser Arbeit immer noch etwas getrennt ab – z. B. <strong>Editor → Schnittplatz</strong> oder <strong>Kameramann → Kamera-Equipment</strong>?
      Dann macht Bexeta nach der ersten Rechnung direkt die zweite fertig – mit denselben Tagen. Aus einer gekoppelten Vorlage werden so immer zwei Rechnungen.</p>
    ${andere.length ? auswahl('kopplung', 'Koppeln mit', [['', '— nicht koppeln —'],
      ...andere.map((x) => [`nach:${x.id}`, `Danach zweite Rechnung: „${x.name}“`]),
      ...andere.filter((x) => !x.gekoppeltMit || x.gekoppeltMit === v?.id).map((x) => [`zu:${x.id}`, `Ist die zweite Rechnung zu „${x.name}“`])], wert)
      : `<p class="hinweis"><strong>So geht’s:</strong> ${einrichtungKontext ? 'Speichere diese Vorlage und leg danach' : 'Unten „Speichern + weitere Vorlage“ antippen und'} die zweite Vorlage an (z. B. „Schnittplatz“) – dort kannst du sie dann mit dieser koppeln.</p>`}
    ${gewerbeAktiv() ? auswahl('geschaeft', 'Geschäftsfeld dieser Vorlage', geschaeftOptionen(), gfId(v?.geschaeft) || '') : ''}
  </details>`;
}
/** Kunden, die die Einrichtung aus hochgeladenen Rechnungen übernommen hat (und die es noch gibt). */
const kundenBestand = (ids) => (einrichtungKontext ? [] : (ids.importKunden || []).map((id) => state.kunden.find((k) => k.id === id)).filter(Boolean));
/** Kategorie-Auswahl einer Positionszeile in der Einrichtung (leer = wird aus dem Namen geraten) */
const katAuswahl = (name, wert, i) => `<select name="${name}" class="ein-kat" aria-label="Kategorie ${i + 1}" ${wert ? 'data-fest="1"' : ''}>${KATEGORIE_REIHE.map((k) => `<option value="${k}" ${k === (wert || 'arbeit') ? 'selected' : ''}>${KATEGORIEN[k]}</option>`).join('')}</select>`;
/** ↑/↓ in der Sprechblase einer Position (verschieben innerhalb ihres Bereichs, z. B. Arbeitszeit). */
const reiheKnoepfe = (hoch, runter) => `<span class="pop-reihe" role="group" aria-label="Reihenfolge">
  <button type="button" data-reihe="-1" ${hoch ? '' : 'disabled'} aria-label="Nach oben" title="Nach oben">↑</button><button type="button" data-reihe="1" ${runter ? '' : 'disabled'} aria-label="Nach unten" title="Nach unten">↓</button></span>`;
/** Positionen für die erste Test-Rechnung ohne Kalender: Positionen × Mengen. */
const mengenPositionen = (ids) => (ids.positionen || []).map((id) => leistung(id)).filter(Boolean)
  .map((l) => ({ l, menge: num(ids.mengen?.[l.id] ?? 0) })).filter((x) => x.menge > 0)
  .map(({ l, menge }) => ({ beschreibung: l.name, menge, einheit: l.einheit, einzelpreis: l.einzelpreis, mwstSatz: l.mwstSatz ?? 19, kategorie: kategorieVon(l) }));

// ---------- Alte Rechnungen hochladen (Schritt „Deine Firmendaten“) ----------
const rechnungImportHtml = () => `<div class="ein-import">
    <label class="btn ein-import-knopf">📄 Alte Rechnung hochladen<input type="file" id="ein-import" accept="application/pdf,.pdf,.xml,application/xml,text/xml" multiple hidden></label>
    <span class="hinweis">Eine oder mehrere auf einmal (PDF oder E-Rechnung). Bexeta liest daraus deine Firmendaten, Bankverbindung, Kunden und Positionen – direkt auf deinem Gerät, nichts wird hochgeladen.</span>
    <div id="ein-import-ergebnis" aria-live="polite"></div></div>`;

function rechnungImportVerdrahten(box, ids, IDS, neuZeichnen) {
  const ziel = $('#ein-import-ergebnis', box);
  $('#ein-import', box).onchange = async (ev) => {
    const dateien = [...ev.target.files]; ev.target.value = '';
    if (!dateien.length) return;
    ziel.innerHTML = '<p class="hinweis">Lese Rechnungen …</p>';
    let r;
    try { r = await liesRechnungen(dateien, (i, n, name) => { ziel.innerHTML = `<p class="hinweis">Lese ${n > 1 ? `${i} von ${n}: ` : ''}${esc(name)} …</p>`; }); }
    catch (err) { console.error(err); ziel.innerHTML = '<p class="fehler-text">Die Rechnungen konnten nicht gelesen werden.</p>'; return; }
    const f = r.firma;
    const FELDER = [['name', 'Name / Firma'], ['adresse', 'Anschrift'], ['email', 'E-Mail'], ['telefon', 'Telefon'], ['steuernummer', 'Steuernummer'], ['ustId', 'USt-IdNr.'], ['iban', 'IBAN'], ['bic', 'BIC'], ['bank', 'Bank']];
    const wert = (k) => (k === 'adresse' ? [f.strasse, [f.plz, f.ort].filter(Boolean).join(' ')].filter(Boolean).join(', ') : f[k]);
    const firmaZeilen = FELDER.filter(([k]) => wert(k));
    const vorhandeneKunden = new Set(state.kunden.map((k) => k.name.trim().toLowerCase()));
    const vorhandenePos = new Set(state.leistungen.map((l) => l.name.trim().toLowerCase()));
    const kunden = r.kunden.filter((k) => !vorhandeneKunden.has(k.name.trim().toLowerCase()));
    const positionen = r.positionen.filter((x) => !vorhandenePos.has(x.name.trim().toLowerCase()));
    const fehler = r.dateien.filter((d) => !d.ok);
    const gelesen = r.dateien.filter((d) => d.ok);
    if (!gelesen.length) { ziel.innerHTML = `<p class="fehler-text">${fehler.map((d) => `${esc(d.name)}: ${esc(d.fehler)}`).join('<br>')}</p>`; return; }
    // Rechnungsnummer: „Ist das deine letzte?“ – dann zählt die App von dort weiter (gleicher Aufbau).
    // Gibt es schon echte E-Rechnungen in der App, ist der Haken aus: der Nummernkreis läuft dann bereits.
    const ln = r.letzteNummer;
    const schonRechnungen = ln && (await db.alle('rechnungen')).some((x) => !x.test);
    const nichts = !firmaZeilen.length && !kunden.length && !positionen.length && !ln;
    const box2 = (titel, zeilen) => (zeilen.length ? `<fieldset class="ein-import-gruppe"><legend>${titel}</legend>${zeilen.join('')}</fieldset>` : '');
    const nrHtml = ln ? `<fieldset class="ein-import-gruppe ein-import-nr"><legend>Rechnungsnummer</legend>
        <p>Ist <strong>${esc(ln.nummer)}</strong> deine letzte Rechnungsnummer?${ln.alle.length > 1 ? ` <span class="hinweis">(gefunden: ${ln.alle.map(esc).join(', ')} – die neueste ist ausgewählt)</span>` : ''}</p>
        <label class="ein-import-nr-feld"><span class="hinweis">Deine letzte Rechnungsnummer</span><input type="text" data-imp-nr-wert value="${esc(ln.nummer)}" autocomplete="off"></label>
        <label class="check"><input type="checkbox" data-imp-nr ${schonRechnungen ? '' : 'checked'}> <span>Ja, von dort weiterzählen – deine nächste E-Rechnung bekommt <strong data-imp-nr-vorschau>…</strong></span></label>
        ${schonRechnungen ? '<p class="hinweis">Du hast in Bexeta schon E-Rechnungen geschrieben – deshalb ist der Haken aus. Setz ihn nur, wenn die Nummern wirklich hier weitergehen sollen.</p>' : ''}
      </fieldset>` : '';
    ziel.innerHTML = `<div class="ein-import-ergebnis">
      <p><strong>${gelesen.length === 1 ? '1 Rechnung' : `${gelesen.length} Rechnungen`} gelesen</strong>${gelesen.some((d) => d.quelle === 'xml') ? ' <span class="badge">E-Rechnung – exakte Daten</span>' : ''}${nichts ? '' : ' – das haben wir gefunden. Haken weg bei allem, was nicht stimmt:'}</p>
      ${nichts ? '<p class="hinweis">Leider konnten wir keine Daten erkennen. Bitte trag sie unten von Hand ein.</p>' : ''}
      ${box2('Deine Firma', [...firmaZeilen.map(([k, label]) => `<label class="check"><input type="checkbox" data-imp-firma="${k}" checked> <span><span class="hinweis">${label}:</span> ${esc(wert(k))}</span></label>`),
        ...(f.kleinunternehmer ? ['<label class="check"><input type="checkbox" data-imp-firma="kleinunternehmer" checked> <span>Kleinunternehmer (§ 19 UStG)</span></label>'] : [])])}
      ${box2(`Kunden (${kunden.length})`, kunden.map((k, i) => `<label class="check"><input type="checkbox" data-imp-kunde="${i}" checked> <span><strong>${esc(k.name)}</strong> <span class="hinweis">${esc([k.strasse, [k.plz, k.ort].filter(Boolean).join(' ')].filter(Boolean).join(', '))}</span></span></label>`))}
      ${box2(`Positionen (${positionen.length})`, positionen.map((x, i) => `<label class="check"><input type="checkbox" data-imp-pos="${i}" checked> <span><strong>${esc(x.name)}</strong> <span class="hinweis">${geld(Math.round(x.preis * 100))} / ${esc(x.einheit)}</span></span></label>`))}
      ${nrHtml}
      ${fehler.length ? `<p class="hinweis">Nicht lesbar: ${fehler.map((d) => `${esc(d.name)} (${esc(d.fehler)})`).join(', ')}</p>` : ''}
      ${nichts ? '' : '<div class="aktionen"><button type="button" class="primaer" data-imp="ok">Übernehmen</button><button type="button" data-imp="weg">Verwerfen</button></div>'}
    </div>`;
    const weg = $('[data-imp="weg"]', ziel); if (weg) weg.onclick = () => { ziel.innerHTML = ''; };
    // Rechnungsnummer: Vorschau der nächsten Nummer, live beim Ändern
    const nrWert = $('[data-imp-nr-wert]', ziel); const nrHaken = $('[data-imp-nr]', ziel);
    const jahr = Number(heute().slice(0, 4));
    const nrBerechnen = () => ({ ...nummerFortfuehren(nrWert.value, jahr), fortgefuehrt: true });
    if (nrWert) {
      const vorschau = () => {
        const e = nrBerechnen();
        $('[data-imp-nr-vorschau]', ziel).textContent = e.fehler ? '– (' + e.fehler.replace(/\.$/, '') + ')' : db.formatiereNummer(e.format, jahr, e.naechste, Number(heute().slice(5, 7)));
      };
      nrWert.oninput = () => { nrHaken.checked = true; vorschau(); };
      nrWert.onkeydown = (e) => { if (e.key === 'Enter') e.preventDefault(); };   // nicht das Einrichtungs-Formular abschicken
      vorschau();
    }
    const ok = $('[data-imp="ok"]', ziel); if (!ok) return;
    ok.onclick = async () => {
      ok.disabled = true;
      const an = (sel) => $$(sel, ziel).filter((c) => c.checked);
      const profil = { ...state.profil };
      let nrUebernommen = '';
      if (nrHaken?.checked) {
        const f2 = await nummernUebernehmen(profil, 'rechnung', nrBerechnen);
        if (f2) { toast(f2); ok.disabled = false; return; }
        nrUebernommen = $('[data-imp-nr-vorschau]', ziel).textContent;
      }
      for (const c of an('[data-imp-firma]')) {
        const k = c.dataset.impFirma;
        if (k === 'adresse') Object.assign(profil, { strasse: f.strasse, plz: f.plz, ort: f.ort });
        else if (k === 'kleinunternehmer') profil.kleinunternehmer = true;
        else if (k === 'ustId') profil.ustId = f.ustId.replace(/\s/g, '').toUpperCase();
        else profil[k] = f[k];
      }
      await db.speichereProfil(profil);
      const neu = await db.hole('meta', IDS) || {};
      let nKunden = 0;
      for (const c of an('[data-imp-kunde]')) {
        const k = kunden[Number(c.dataset.impKunde)];
        const gespeichert = await db.speichere('kunden', { angelegtAm: new Date().toISOString(), kundennummer: `K-${String(state.kunden.length + 1 + nKunden).padStart(4, '0')}`,
          name: k.name, strasse: k.strasse || '', plz: k.plz || '', ort: k.ort || '', email: k.email || '', land: k.land || 'DE', ...(k.ustId ? { ustId: k.ustId } : {}) });
        if (!neu.kunde && !ids.kunde) neu.kunde = gespeichert.id;
        neu.importKunden = [...(neu.importKunden || []), gespeichert.id];   // Schritt „Kunde“ fragt dann nur noch nach weiteren
        nKunden++;
      }
      const posIds = [];
      const einheiten = [...state.einheiten];
      for (const c of an('[data-imp-pos]')) {
        const x = positionen[Number(c.dataset.impPos)];
        if (!einheiten.includes(x.einheit)) einheiten.push(x.einheit);
        const l = await db.speichere('leistungen', { angelegtAm: new Date().toISOString(), name: x.name, einheit: x.einheit, einzelpreis: x.preis,
          mwstSatz: x.mwstSatz ?? (profil.kleinunternehmer ? 0 : 19), kategorie: kategorieVon({ name: x.name, einheit: x.einheit }) });
        posIds.push(l.id);
      }
      if (einheiten.length !== state.einheiten.length) await db.speichereEinheiten(einheiten);
      if (posIds.length) neu.positionen = [...new Set([...(neu.positionen || []), ...posIds])];
      if (posIds.length) neu.importPositionen = [...new Set([...(neu.importPositionen || []), ...posIds])];
      // Für die folgenden Schritte: dort steht dann „erkannt – stimmt das so?“ statt „bitte eintragen“
      neu.importFirma = [...new Set([...(neu.importFirma || []), ...an('[data-imp-firma]').map((c) => c.dataset.impFirma)])];
      if (nrUebernommen) neu.importNummer = { letzte: nrWert.value.trim(), naechste: nrUebernommen };
      await db.speichere('meta', neu, IDS);
      await ladeStammdaten();
      toast(['Daten übernommen', nKunden && `${nKunden} ${nKunden === 1 ? 'Kunde' : 'Kunden'}`, posIds.length && `${posIds.length} ${posIds.length === 1 ? 'Position' : 'Positionen'}`,
        nrUebernommen && `nächste Rechnungsnummer ${nrUebernommen}`].filter(Boolean).join(' · ') + '.');
      neuZeichnen();
    };
  };
}

async function starteEinrichtung(schritt = 0) {
  let box = $('#rundgang');
  if (!box) { box = document.createElement('div'); box.id = 'rundgang'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); document.body.append(box); }
  document.body.classList.add('rundgang-aktiv');
  rundgangAnimationStopp?.(); rundgangAnimationStopp = null;
  window.onresize = null;
  const SCHRITTE = einrichtungSchritte();
  schritt = Math.max(0, Math.min(schritt, SCHRITTE.length - 1));
  if (!einrichtungKontext) { await db.speichere('meta', schritt, 'einrichtungSchritt'); await db.loesche('meta', 'einrichtungPause'); }
  const s = SCHRITTE[schritt];
  document.body.classList.remove('willkommen');
  const voll = !istTest();                                         // Vollversion: echte Daten, kein „Muster übernehmen“
  const IDS = einrichtungKontext ? 'assistentIds' : 'einrichtungIds';
  const p = state.profil;
  const B = musterBeruf();
  const ids = (await db.hole('meta', IDS)) || {};   // was die Einrichtung angelegt hat – Zurück/Weiter legt nichts doppelt an
  const brutto = !!p.bruttoPreise;
  /** Feld mit grauem Muster (placeholder). data-muster = Wert für „Muster übernehmen“. */
  const mfeld = (name, label, wert, muster, attrs = '') => feld(name, label, voll && wert === muster ? '' : wert, `placeholder="${esc(muster)}" data-muster="${esc(muster)}" ${attrs}`);
  let titel = s.titel;
  let text = s.text;
  let inhalt = '';
  let fallback = false;        // fehlt etwas, geht es ohne Einrichtung in der App weiter
  let titelFest = '', textFest = '';   // z. B. nach dem Import alter Rechnungen: „Möchtest du noch weitere …?“
  let pruefFelder = [];                // aus alten Rechnungen erkannte Felder: grün markiert, Knopf „✓ Stimmt – weiter“
  const erkannt = einrichtungKontext ? [] : ids.importFirma || [];
  const STIMMT = ton('Stimmt alles so – oder möchtest du noch was ändern?', 'Stimmt alles so – oder möchtest du noch etwas ändern?');
  let kasse = null;            // Entwurf der ersten Rechnung (Kassensturz) – wird direkt auf dem Blatt bearbeitet
  let uebung = null;           // Zahltag (von Hand): Übungs-Rechnung direkt auf dem Blatt
  let kalender = null;         // Kalender-Schritt: { vorlagen, aktiv, tage: Map(datum → Set(vorlageId)) }
  let abrechnen = null;        // Zahltag: { eintraege, kundeId }
  const nks = s.id === 'nummern' ? { rechnung: await db.holeNummernkreis('rechnung'), angebot: await db.holeNummernkreis('angebot') } : null;

  if (s.id === 'design') {
    const aktuell = designVon(p.design).id;
    const beispiele = Object.fromEntries(await Promise.all(DESIGNS.map(async (d) => [d.id, await beispielRechnung(d.id)])));
    inhalt = `<div class="design-galerie ein-designs">${DESIGNS.map((d) => `<button type="button" class="design-karte ${d.id === aktuell ? 'gewaehlt' : ''}" data-ein-design="${d.id}" aria-pressed="${d.id === aktuell}">
      <div class="blatt-rahmen">${designBlattHtml(d, beispiele[d.id])}</div><span class="ein-lupe-tipp" aria-hidden="true">🔍 ansehen</span><div class="design-name"><strong>${esc(d.name)}</strong>${d.id === aktuell ? ' <span class="badge">✓ gewählt</span>' : ''}<br><span class="hinweis">${esc(d.beschreibung)}</span></div></button>`).join('')}</div>
      <p class="hinweis">Tippe ein Design an, um es groß anzusehen.</p>`;
  } else if (s.id === 'logo') {
    const eigen = p.logo && p.logo !== await bexetaLogo();
    inhalt = `<div class="ein-logo">
        <div class="ein-logo-vorschau ${p.logo ? '' : 'muster'}"><img id="ein-logo-bild" alt="Logo" src="${esc(p.logo || (voll ? '' : await bexetaLogo()))}" ${p.logo || !voll ? '' : 'hidden'}>
          ${p.logo || !voll ? '' : '<span class="hinweis">Noch kein Logo</span>'}${p.logo || voll ? '' : '<span class="ein-logo-marke">Muster</span>'}</div>
        <div class="aktionen"><label class="btn" style="margin:0">${eigen ? 'Anderes Logo hochladen…' : 'Logo hochladen…'}<input type="file" id="ein-logo-datei" accept="image/png,image/jpeg" hidden></label>
          <button type="button" class="link-btn" id="ein-logo-weg" ${p.logo ? '' : 'hidden'}>entfernen</button></div>
        ${voll ? '' : '<input type="hidden" name="logomuster" data-muster="1">'}
      </div>
      <p class="hinweis">PNG oder JPG. Du kannst das Logo jederzeit unter <strong>Design</strong> ändern.</p>`;
  } else if (s.id === 'taetigkeit') {
    inhalt = taetigkeitKartenHtml(p.taetigkeiten || []);
  } else if (s.id === 'adresse') {
    pruefFelder = ['name', 'strasse', 'plz', 'ort', 'email', 'telefon'].filter((n) => erkannt.includes(['strasse', 'plz', 'ort'].includes(n) ? 'adresse' : n) && p[n]);
    if (pruefFelder.length) {
      titelFest = ton('Stimmt das so? 🔍', 'Deine Firmendaten prüfen');
      textFest = `Ich habe deine ${erkannt.includes('adresse') ? 'Adresse' : 'Firmendaten'} von deinen alten Rechnungen erkannt und schon eingetragen – die grün markierten Felder. <strong>${STIMMT}</strong>`;
    }
    inhalt = `${pruefFelder.length ? `<details class="mehr ein-import-zu"><summary>📄 Noch eine alte Rechnung hochladen</summary>${rechnungImportHtml()}</details>` : rechnungImportHtml()}${mfeld('name', 'Name / Firma', p.name, B.firma, 'autocomplete="organization"')}
      ${mfeld('strasse', 'Straße und Hausnummer', p.strasse, MUSTER.strasse, 'autocomplete="street-address"')}
      <div class="reihe">${mfeld('plz', 'PLZ', p.plz, MUSTER.plz, 'inputmode="numeric" autocomplete="postal-code"')}${mfeld('ort', 'Ort', p.ort, MUSTER.ort, 'autocomplete="address-level2"')}</div>
      <div class="reihe">${mfeld('email', 'E-Mail <span class="hinweis">(optional)</span>', p.email, MUSTER.email, 'type="email" autocomplete="email"')}${mfeld('telefon', 'Telefon <span class="hinweis">(optional)</span>', p.telefon, MUSTER.telefon, 'type="tel" autocomplete="tel"')}</div>
      ${voll ? geschaeftsfelderHtml(p) : ''}`;
  } else if (s.id === 'steuer') {
    pruefFelder = ['steuernummer', 'ustId'].filter((n) => erkannt.includes(n) && p[n]);
    if (pruefFelder.length || erkannt.includes('kleinunternehmer')) {
      const was = [pruefFelder.includes('steuernummer') && 'Steuernummer', pruefFelder.includes('ustId') && 'USt-IdNr.'].filter(Boolean).join(' und ');
      titelFest = ton('Deine Steuerangaben – kurz checken ✔️', 'Deine Steuerangaben prüfen');
      textFest = `${was ? `Deine ${was} habe ich auf deinen alten Rechnungen gefunden und schon eingetragen.` : ''}${erkannt.includes('kleinunternehmer') ? ' Laut deinen Rechnungen bist du Kleinunternehmer (§ 19 UStG) – das Häkchen ist gesetzt.' : ''} <strong>${STIMMT}</strong>`;
      if (erkannt.includes('kleinunternehmer')) pruefFelder.push('kleinunternehmer');
    }
    inhalt = `<div class="reihe">${mfeld('steuernummer', 'Steuernummer', p.steuernummer, MUSTER.steuernummer, 'autocomplete="off"')}${feld('ustId', 'USt-IdNr. <span class="hinweis">(falls vorhanden)</span>', p.ustId, 'placeholder="DE…" autocomplete="off"')}</div>
      <label class="check"><input type="checkbox" name="kleinunternehmer" ${p.kleinunternehmer ? 'checked' : ''}> Ich bin Kleinunternehmer (§ 19 UStG) – keine Umsatzsteuer auf meinen Rechnungen</label>
      <p class="hinweis">Nicht sicher? Dann lass das Häkchen weg – das ist der Normalfall.</p>`;
  } else if (s.id === 'bank') {
    pruefFelder = erkannt.includes('iban') && p.iban ? ['iban'] : [];
    if (pruefFelder.length) {
      titelFest = ton('Deine Bankverbindung – passt das? 💸', 'Deine Bankverbindung prüfen');
      textFest = `Deine IBAN habe ich von deinen alten Rechnungen übernommen${p.bank ? ` (${esc(p.bank)})` : ''}. Sie kommt samt QR-Code auf jede Rechnung. <strong>${STIMMT}</strong>`;
    }
    inhalt = `${mfeld('iban', 'IBAN', p.iban, MUSTER.iban, 'autocomplete="off"')}
      <label class="check"><input type="checkbox" name="girocode" ${p.girocode !== false ? 'checked' : ''}> QR-Code zum Bezahlen auf die Rechnung drucken</label>`;
  } else if (s.id === 'nummern') {
    if (ids.importNummer && !einrichtungKontext) {
      titelFest = ton('Deine Rechnungsnummern – passt das? 🔢', 'Deine Rechnungsnummern prüfen');
      textFest = `Deine letzte Rechnung hatte die Nummer <strong>${esc(ids.importNummer.letzte)}</strong> – deshalb geht es bei Bexeta mit <strong data-ein-vorschau="rechnung">${esc(ids.importNummer.naechste)}</strong> weiter, im selben Aufbau. <strong>${STIMMT}</strong>`;
      pruefFelder = ['nummern'];
    }
    const weiter = (nks.rechnung[db.zaehlerSchluessel(p, Number(heute().slice(0, 4)))] || 0) > 0;   // z. B. aus alter Rechnung fortgeführt
    inhalt = `<div class="ein-nummern"><div><span class="hinweis">Deine ${weiter ? 'nächste' : 'erste'} E-Rechnung</span><strong data-ein-vorschau="rechnung">…</strong></div>
        <div><span class="hinweis">Dein erstes Angebot</span><strong data-ein-vorschau="angebot">…</strong></div></div>
      <details class="mehr ein-nr-details"><summary>Lieber anders nummerieren? <span class="hinweis">(z. B. bisherige Nummern fortführen)</span></summary>
        ${nummernBlockHtml('rechnung', p)}${nummernBlockHtml('angebot', p)}</details>`;
  } else if (s.id === 'kunde') {
    const bestand = kundenBestand(ids);
    const k = state.kunden.find((x) => x.id === (bestand.length ? ids.kundeNeu : ids.kunde)) || {};
    if (bestand.length) {
      titelFest = 'Deine Kunden';
      textFest = `Von deinen alten Rechnungen habe ich schon <strong>${bestand.length === 1 ? '1 Kunden' : `${bestand.length} Kunden`}</strong> erkannt und angelegt: ${bestand.map((x) => `<span class="ein-chip an">✓ ${esc(x.name)}</span>`).join(' ')}<br>Fehlt noch jemand? Dann trag ihn unten ein – sonst einfach weiter. <span class="hinweis">(Ändern kannst du sie jederzeit unter Kunden.)</span>`;
      pruefFelder = ['kunden'];
    }
    // Mit übernommenen Kunden: neutrale Beispiele, damit das Feld nicht wie ein schon vorhandener Kunde aussieht
    const mk = bestand.length ? { name: 'Name des weiteren Kunden', strasse: 'Straße und Hausnummer', plz: 'PLZ', ort: 'Ort', email: 'E-Mail-Adresse' } : B.kunde;
    inhalt = `${mfeld('name', 'Name / Firma', k.name, mk.name)}
      ${mfeld('strasse', 'Straße und Hausnummer', k.strasse, mk.strasse)}
      <div class="reihe">${mfeld('plz', 'PLZ', k.plz, mk.plz, 'inputmode="numeric"')}${mfeld('ort', 'Ort', k.ort, mk.ort)}</div>
      ${mfeld('email', 'E-Mail <span class="hinweis">(optional – zum Verschicken der Rechnung)</span>', k.email, mk.email, 'type="email"')}`;
  } else if (s.id === 'positionen') {
    const PN = positionenName();
    text = ton(`Nehmen wir an, ${B.annahme}. Ich hab dir mal ein paar <strong>${PN}</strong> ausgefüllt – überschreib sie mit deinen eigenen oder nimm erst mal das Muster.`, `Als Beispiel nehmen wir an, ${B.annahme.replace(/\s*\p{Extended_Pictographic}/gu, '')}. Wir haben einige <strong>${PN}</strong> vorausgefüllt. Überschreibe sie mit deinen eigenen oder übernimm das Muster. Jetzt kannst du deine erste Rechnung erstellen.`);
    const vorhanden = (ids.positionen || []).map((id) => leistung(id)).filter(Boolean);
    const importiert = einrichtungKontext ? [] : vorhanden.filter((l) => (ids.importPositionen || []).includes(l.id));
    if (importiert.length) {
      titelFest = `Deine ${PN}`;
      textFest = `Von deinen alten Rechnungen habe ich <strong>${importiert.length === 1 ? '1 Position' : `${importiert.length} Positionen`}</strong> mit Preis erkannt – sie stehen unten, grün markiert. <strong>${STIMMT}</strong> Weitere kannst du in die leeren Zeilen eintragen.`;
      pruefFelder = importiert.map((_, i) => `p${i}-name`);
    }
    const zeilen = Array.from({ length: importiert.length ? vorhanden.length + 2 : Math.max(4, vorhanden.length) },
      (_, i) => ({ l: vorhanden[i], m: (importiert.length || (voll && einrichtungKontext) ? null : B.positionen[i]) || { name: '', einheit: 'Stk.', preis: '' } }));
    const preisAnzeige = (l) => (l ? zahl(brutto ? l.einzelpreis * (1 + Number(l.mwstSatz ?? 19) / 100) : l.einzelpreis) : '');
    inhalt = `<div class="ein-pos-kopf"><span>Bezeichnung</span><span>Einheit</span><span>${brutto ? 'Preis inkl. MwSt.' : 'Preis netto'} (€)</span><span>Kategorie</span></div>
      ${zeilen.map(({ l, m }, i) => `<div class="ein-pos" data-zeile="${i}">
        <input name="p${i}-name" value="${esc(l?.name || '')}" placeholder="${esc(m.name)}" data-muster="${esc(m.name)}" aria-label="Bezeichnung ${i + 1}" autocomplete="off">
        <select name="p${i}-einheit" aria-label="Einheit ${i + 1}">${[...new Set([...state.einheiten, m.einheit])].map((e) => `<option ${e === (l?.einheit || m.einheit) ? 'selected' : ''}>${esc(e)}</option>`).join('')}</select>
        <input name="p${i}-preis" value="${preisAnzeige(l)}" placeholder="${m.preis === '' ? '' : zahl(m.preis)}" data-muster="${m.preis === '' ? '' : zahl(m.preis)}" inputmode="decimal" aria-label="Preis ${i + 1}" autocomplete="off">
        ${katAuswahl(`p${i}-kat`, l ? kategorieVon(l) : m.kategorie || '', i)}
      </div>`).join('')}
      <button type="button" class="ein-chip neu" data-pos-plus>＋ Weitere Zeile</button>
      <p class="hinweis">Die Kategorie sortiert die Rechnung (z. B. Arbeitszeit, Fahrtkosten, Material). Alles lässt sich später auch direkt auf der Rechnung ändern.</p>`;
  } else if (s.id === 'schreiben') {
    const pos = (ids.positionen || []).map((id) => leistung(id)).filter(Boolean);
    const kd = state.kunden.find((x) => x.id === ids.kunde);
    text = ton('Rechnung schreiben? Du stehst schon mittendrin – <strong>direkt auf dem Blatt</strong>. ✍️ Ein paar Positionen haben wir dir reingelegt. Tipp eine an, um sie zu ändern, und nimm oben mit einem Tipp weitere dazu. Ziemlich fix, oder? 😎', 'Du bearbeitest die Rechnung <strong>direkt auf dem Blatt</strong>. Einige Positionen sind bereits eingetragen. Tippe eine Zeile an, um sie zu ändern; über die Schaltflächen oben fügst du weitere hinzu.');
    if (pos.length && kd) {
      uebung = {
        positionen: pos.slice(0, 3).map((l) => ({ beschreibung: l.name, menge: l.einheit === 'Std.' ? 8 : 1, einheit: l.einheit, einzelpreis: l.einzelpreis, mwstSatz: l.mwstSatz ?? 19, kategorie: kategorieVon(l) })),
        kundeId: kd.id, nummer: istTest() ? `TEST-${(await testAnzahl()) + 1}` : await db.naechsteNummerVorschau(heute()),
        leistungsmonat: heute().slice(0, 7), leistungstage: '', projektName: '',
      };
      inhalt = `${plusChipsHtml()}
        <div class="ein-blatt-wrap"><div class="ein-blatt-tipp" aria-hidden="true">✏️ antippen zum Ändern</div><div class="ein-blatt"></div><div class="ein-pop" hidden></div></div>
        <p class="hinweis">Test-Rechnung mit Wasserzeichen – zählt nicht und verbraucht keine echte Rechnungsnummer.</p>`;
    } else inhalt = '<p class="hinweis">Dafür brauchst du einen Kunden und ein paar Positionen – geh einen Schritt zurück.</p>';
  } else if (s.id === 'vorlage') {
    const kunde = state.kunden.find((x) => x.id === ids.kunde);
    const pos = [...state.leistungen].sort(katSort);
    const zielId = einrichtungKontext ? ids.vorlage : ids.vorlageZiel === 'neu' ? null : ids.vorlageZiel || ids.vorlage;
    const v = state.projekte.find((x) => x.id === zielId);
    const entwurf = state.vorlageEntwurf; state.vorlageEntwurf = null;   // nach „＋ Neue Position“ wiederherstellen
    const meineVorlagen = einrichtungKontext ? [] : [ids.vorlage, ...(ids.vorlagenExtra || [])].map((id) => projekt(id)).filter(Boolean);
    void kunde;
    const mv = B.vorlage || { name: pos[0]?.name || 'Auftrag', abrechnung: 'stunde', extras: [1, 2], stunden: 5 };
    const eigenePos = pos[0] && pos[0].name !== B.positionen[0].name;
    const musterName = eigenePos ? pos[0].name : mv.name;
    const stundenJetzt = v?.arbeitszeit ? stundenAus(v.arbeitszeit.start, v.arbeitszeit.ende, v.arbeitszeit.pauseMin) : '';
    const musterPos = (ids.positionen || []).map((id) => leistung(id)).filter(Boolean);
    const gewaehlt = new Set(entwurf ? entwurf.ids : v ? [v.leistungId, ...(v.extras || []).map((e) => e.leistungId)]
      : !voll && !ids.vorlageZiel ? [musterPos[0]?.id, ...mv.extras.map((i) => musterPos[i]?.id)].filter(Boolean) : []);
    text = ton(`Eine Rechnungsvorlage merkt sich, was du immer wieder zusammen abrechnest – z. B. <strong>${hat('zeit') ? 'Meister, Azubi, Anfahrt' : 'Zelt, Stehtische, Lieferung'}</strong>. Später tippst du sie im Kalender nur noch an, dann die Tage – fertig. Gleich siehst du, warum dir das jede Menge Zeit und Hirnschmalz spart. 🧠`, `Eine Rechnungsvorlage fasst zusammen, was du regelmäßig gemeinsam abrechnest – z. B. <strong>${hat('zeit') ? 'Meister, Azubi, Anfahrt' : 'Zelt, Stehtische, Lieferung'}</strong>. Im Kalender wählst du später nur die Vorlage und die Tage; die Rechnung wird daraus berechnet.`);
    inhalt = `${meineVorlagen.length ? `<div class="ein-bestand links"><span class="hinweis">Deine Vorlagen:</span>${meineVorlagen.map((x) => `<button type="button" class="ein-chip ${x.id === v?.id ? 'an' : ''}" data-vorlage-ziel="${x.id}">${esc(x.name)}</button>`).join('')}<button type="button" class="ein-chip neu" data-vorlage-ziel="neu">＋ Neue Vorlage</button></div>` : ''}
      ${mfeld('name', 'Name der Vorlage', entwurf ? entwurf.name : v?.name, ids.vorlageZiel === 'neu' || (voll && !v) ? 'z. B. Gartenpflege, Drehtag, Partyzelt-Paket' : musterName)}
      <div class="feld"><label>Welche Positionen gehören dazu? <span class="hinweis">(antippen)</span></label>
        <div class="ein-pos-wahl">${pos.map((l) => `<label class="ein-pw"><input type="checkbox" name="pos" value="${l.id}" ${gewaehlt.has(l.id) ? 'checked' : ''}><span><strong>${esc(l.name)}</strong><small>${geld(Math.round(l.einzelpreis * 100))} / ${esc(l.einheit)} · ${KATEGORIEN[kategorieVon(l)]}</small></span></label>`).join('')}
          <button type="button" class="ein-chip neu" data-neue-pos>＋ Neue Position</button></div></div>
      <div id="ein-stunden">${mfeld('stunden', 'Wie viele Stunden an so einem Tag?', entwurf ? entwurf.stunden : stundenJetzt ? zahl(stundenJetzt) : '', String(mv.stunden || 5), 'inputmode="decimal" style="max-width:140px"')}
        <p class="hinweis">Damit du später noch weißt, wie lange du dran warst – und Azubi & Co. automatisch mitgerechnet werden.</p></div>
      ${vorlageKopplungHtml(v)}
      <p class="hinweis">Mengen, Preise und Positionen kannst du später auf jeder Rechnung noch ändern.</p>`;
    if (einrichtungKontext) inhalt = auswahl('kunde', 'Für welchen Kunden?', [['', 'Für alle Kunden'], ...state.kunden.map((k) => [k.id, k.name])], ids.kunde || '') + inhalt;
  } else if (s.id === 'tage') {
    const v = projekt(ids.vorlage);
    const kunde = state.kunden.find((x) => x.id === ids.kunde);
    if (!v) {
      fallback = true;
      text = 'Ohne Rechnungsvorlage tippst du deine Tage direkt im Kalender an – der Assistent zeigt dir dort, wie.';
    } else {
      // Zwei weitere Vorlagen in anderen Farben – wie später im echten Kalender
      if (!ids.weitereVorlagen) {
        const pos = (ids.positionen || []).map((id) => leistung(id)).filter(Boolean);
        const eigene = pos[0]?.name !== B.positionen[0].name;   // eigene Positionen statt Muster → neutrale Namen
        const defs = eigene || !B.weitere ? [{ name: 'Sondereinsatz', haupt: 0, extras: [] }, { name: 'Notdienst', haupt: 0, extras: [1] }] : B.weitere;
        const weitere = []; const weitereKunden = [];
        for (const [n, d] of defs.entries()) {
          const l = pos[d.haupt] || pos[0];
          if (!l) break;
          const mk = MUSTER_WEITERE_KUNDEN[n];
          const k2 = state.kunden.find((x) => x.name === mk.name)
            || await db.speichere('kunden', { angelegtAm: new Date().toISOString(), land: 'DE', kundennummer: `K-${String(state.kunden.length + 1 + n).padStart(4, '0')}`, ...mk });
          weitereKunden.push(k2.id);
          const stunde = l.einheit === 'Std.';
          const az = stunde ? { start: '08:00', ende: `${String(8 + (d.stunden || 5)).padStart(2, '0')}:00`, pauseMin: 0 } : null;
          const w = await db.speichere('projekte', { name: d.name, kundeId: k2.id, leistungId: l.id, abrechnung: stunde ? 'stunde' : 'tag', ...(az ? { arbeitszeit: az } : {}),
            [stunde ? 'stundensatz' : 'tagessatz']: l.einzelpreis, farbe: FARBEN[(state.projekte.length + 1 + n * 3) % FARBEN.length],
            extras: d.extras.map((i) => pos[i]).filter((x) => x && x.id !== l.id).map(ausLeistung), abrechenbar: true, archiviert: false });
          weitere.push(w.id);
        }
        ids.weitereVorlagen = weitere; ids.weitereKunden = weitereKunden; await db.speichere('meta', ids, IDS);
        await ladeStammdaten();
      }
      const vorlagen = [v, ...(ids.vorlagenExtra || []).map((id) => projekt(id)), ...ids.weitereVorlagen.map((id) => projekt(id))].filter(Boolean);
      void kunde;
      const eintraege = (await db.alle('zeiteintraege')).filter((z) => (ids.tage || []).includes(z.id) && !z.rechnungId);
      kalender = { vorlagen, aktiv: null, tage: new Map(), phase: '' };   // datum → Set(vorlageId); aktiv erst nach dem Antippen
      for (const z of eintraege) { if (!kalender.tage.has(z.datum)) kalender.tage.set(z.datum, new Set()); kalender.tage.get(z.datum).add(z.projektId); }
      const monat = (eintraege.map((z) => z.datum).sort()[0] || heute()).slice(0, 7);
      const [jj, mm] = monat.split('-').map(Number);
      const leer = (new Date(jj, mm - 1, 1).getDay() + 6) % 7;
      const anzahl = new Date(jj, mm, 0).getDate();
      text = ton(`Jetzt bist du dran – <strong>das machst du selbst</strong> 💪 Was blinkt, ist dran. Jede Farbe ist eine andere Vorlage. Nochmal tippen – weg ist der Eintrag. 🙃`, `Wähle oben eine Vorlage und tippe dann die Tage an, an denen du gearbeitet hast. Jede Farbe steht für eine Vorlage; ein erneuter Tipp entfernt den Eintrag. Der jeweils nächste Schritt ist hervorgehoben.`);
      inhalt = `<div class="ein-schritt-nr" data-fuehr="vorlage"><span>1</span> Vorlage antippen</div>
        <div class="ein-vorlagen" data-fuehr="vorlage">${vorlagen.map((x) => `<button type="button" class="ein-vorlage" data-vorlage-wahl="${x.id}" style="--vf:${esc(x.farbe)}" aria-pressed="false"><span class="punkt"></span>${esc(x.name)}<small>${satzText(x)}</small></button>`).join('')}</div>
        <div class="ein-sprech" id="ein-sprech" aria-live="polite"></div>
        <div class="ein-schritt-nr" data-fuehr="tage"><span>2</span> Tage antippen</div>
        <div class="ein-kal" data-fuehr="tage"><div class="ein-kal-kopf">${monatText(monat)}</div>
        <div class="ein-kal-grid">${['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'].map((t) => `<span class="ein-wt">${t}</span>`).join('')}
        ${'<span></span>'.repeat(leer)}${Array.from({ length: anzahl }, (_, i) => { const tag = `${monat}-${String(i + 1).padStart(2, '0')}`; return `<button type="button" class="ein-tag ${tag === heute() ? 'heute' : ''}" data-tag="${tag}">${i + 1}<span class="ein-tag-punkte"></span></button>`; }).join('')}</div></div>
        <p class="hinweis ein-kal-info" id="ein-kal-info"></p>
        ${HANDY_TIPP}`;
    }
  } else if (s.id === 'abrechnen') {
    const eintraege = (await db.alle('zeiteintraege')).filter((z) => (ids.tage || []).includes(z.id) && !z.rechnungId);
    if (!eintraege.length) {
      fallback = true;
      text = 'Noch keine Arbeitstage im Kalender – geh einen Schritt zurück und tipp ein paar an.';
    } else {
      const vorher = (ids.abrechnen || []).filter((id) => eintraege.some((z) => z.id === id));
      abrechnen = { eintraege, kundeId: vorher.length && state.kunden.some((k) => k.id === ids.abrKunde) ? ids.abrKunde : null, gewaehlt: new Set(vorher), phase: '' };
      // Welche Vorlage bringt am meisten? → „das wird deine fetteste Rechnung“
      const proVorlage = [...new Set(eintraege.map((z) => z.projektId))].map((pid) => {
        const zs = eintraege.filter((z) => z.projektId === pid);
        const summe = positionenAusEintraegen(zs, true).reduce((n, x) => n + num(x.menge) * num(x.einzelpreis), 0);
        return { v: projekt(pid), tage: new Set(zs.map((z) => z.datum)).size, summe };
      }).sort((a, b) => b.summe - a.summe);
      const top = proVorlage[0];
      abrechnen.top = { id: top.v?.id, name: top.v?.name || '', ids: eintraege.filter((z) => z.projektId === top.v?.id).map((z) => z.id) };
      abrechnen.anfang = TON === 'sachlich'
        ? `${proVorlage.length > 1 ? 'Den größten Betrag bringt' : 'Eingetragen ist'} <strong>„${esc(top.v?.name || '')}“ (${top.tage} ${top.tage === 1 ? 'Tag' : 'Tage'})</strong>. Wähle die Tage aus, die auf diese Rechnung sollen.`
        : proVorlage.length > 1
        ? `Du hast <strong>${top.tage} ${top.tage === 1 ? 'Tag' : 'Tage'} ${esc(top.v?.name || '')}</strong> – das wird deine fetteste Rechnung. 🤑 Fang doch damit an und klick alle Tage an, für die du Kohle haben willst.`
        : `Du hast <strong>${top.tage} ${top.tage === 1 ? 'Tag' : 'Tage'} ${esc(top.v?.name || '')}</strong> im Kalender. Klick alle Tage an, für die du Kohle haben willst. 🤑`;
      const monat = eintraege.map((z) => z.datum).sort()[0].slice(0, 7);
      const [jj, mm] = monat.split('-').map(Number);
      const leer = (new Date(jj, mm - 1, 1).getDay() + 6) % 7;
      const anzahl = new Date(jj, mm, 0).getDate();
      text = ton('Und jetzt der Turbo: Im echten Leben tippst du im Kalender auf <strong>„E-Rechnung erstellen“</strong> – dann nur noch Tage und Kunde. Den Rest rechnet Bexeta. Was blinkt, ist dran. 😉', 'So erstellst du eine Rechnung aus dem Kalender: Du tippst auf <strong>„E-Rechnung erstellen“</strong>, wählst die Tage und den Kunden. Positionen und Beträge berechnet Bexeta.');
      inhalt = `<div class="ein-schritt-nr" data-fuehr="tage"><span>1</span> Jobtage antippen</div>
        <div class="ein-sprech" id="ein-sprech" aria-live="polite"></div>
        <div class="ein-kal ein-abr" data-fuehr="tage"><div class="ein-kal-kopf">${monatText(monat)}</div>
        <div class="ein-kal-grid">${['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'].map((t) => `<span class="ein-wt">${t}</span>`).join('')}
        ${'<span></span>'.repeat(leer)}${Array.from({ length: anzahl }, (_, i) => { const tag = `${monat}-${String(i + 1).padStart(2, '0')}`; return `<button type="button" class="ein-tag ${tag === heute() ? 'heute' : ''}" data-abr-tag="${tag}">${i + 1}<span class="ein-tag-punkte"></span></button>`; }).join('')}</div></div>
        <div id="ein-abr-kunde" hidden>
          <div class="ein-schritt-nr" data-fuehr="kunde"><span>2</span> ${ton('Wie hieß der Kunde nochmal?', 'Kunde auswählen')}</div>
          <div class="ein-kunden-liste" data-fuehr="kunde">${state.kunden.map((k) => `<button type="button" class="ein-vorlage" data-abr-kunde="${k.id}" style="--vf:var(--tanne)" aria-pressed="false"><span>${esc(k.name)}<small>${esc([k.strasse, k.ort].filter(Boolean).join(', '))}</small></span></button>`).join('')}</div>
        </div>`;
    }
  } else if (s.id === 'mengen') {
    const pos = (ids.positionen || []).map((id) => leistung(id)).filter(Boolean);
    titel = nurT('waren') ? ton('Was hast du verkauft? 🧾', 'Verkaufte Artikel') : hat('projekt') ? ton('Was hast du geleistet? 🧾', 'Erbrachte Leistungen') : titel;
    text = ton(`Trag ein, wie viel von was auf die Rechnung soll. Die grauen Zahlen sind unser Vorschlag.`, `Trage ein, welche Menge jeweils abgerechnet wird. Die grauen Werte sind Vorschläge.`);
    inhalt = pos.length ? pos.map((l, i) => `<div class="ein-menge"><span>${esc(l.name)} <span class="hinweis">· ${geld(Math.round(l.einzelpreis * 100))} / ${esc(l.einheit)}</span></span>
        <input name="m-${l.id}" value="${ids.mengen?.[l.id] ? zahl(ids.mengen[l.id]) : ''}" placeholder="${B.mengen?.[i] ?? 1}" data-muster="${B.mengen?.[i] ?? 1}" inputmode="decimal" aria-label="Menge ${esc(l.name)}"></div>`).join('')
      : '<p class="hinweis">Du hast noch keine Positionen – geh einen Schritt zurück.</p>';
  } else if (s.id === 'kasse') {
    const kunde = state.kunden.find((x) => x.id === (nutztKalender() ? ids.abrKunde : ids.kunde));
    let positionen = [];
    if (nutztKalender()) {
      const tage = (await db.alle('zeiteintraege')).filter((z) => (ids.abrechnen || []).includes(z.id) && !z.rechnungId);
      positionen = positionenAusEintraegen(tage, true);
    } else positionen = mengenPositionen(ids);
    if (!kunde || !positionen.length) {
      fallback = true;
      text = ton('Fast! Es fehlen noch Tage oder Positionen – den Rest erledigst du direkt in der App.', 'Es fehlen noch Tage oder Positionen. Du kannst die Rechnung direkt in der App fertigstellen.');
    } else {
      const kalEintraege = nutztKalender() ? (await db.alle('zeiteintraege')).filter((z) => (ids.abrechnen || []).includes(z.id)) : [];
      const daten = kalEintraege.map((z) => z.datum).sort();
      const projektNamen = [...new Set(kalEintraege.map((z) => projekt(z.projektId)?.name).filter(Boolean))];
      kasse = {
        positionen: positionen.map((x) => ({ ...x, beschreibung: x.beschreibung })), kundeId: kunde.id,
        nummer: istTest() ? `TEST-${(await testAnzahl()) + 1}` : await db.naechsteNummerVorschau(heute()),
        leistungsmonat: (daten[0] || heute()).slice(0, 7), leistungstage: tageListe(daten),
        projektName: projektNamen.length === 1 ? projektNamen[0] : '',
      };
      text = ton('So sieht sie aus – und <strong>nichts ist in Stein gemeißelt</strong> 🪨. Tipp auf eine Zeile oder den Empfänger, um was zu ändern. Was vergessen? Oben einfach dazunehmen.', 'Das ist deine Rechnung. Du kannst sie hier noch ändern: Tippe eine Zeile oder den Empfänger an. Weitere Positionen fügst du oben hinzu.');
      inhalt = `${plusChipsHtml()}
        <div class="ein-blatt-wrap"><div class="ein-blatt-tipp" aria-hidden="true">✏️ antippen zum Ändern</div><div class="ein-blatt"></div><div class="ein-pop" hidden></div></div>
        <p class="hinweis">Test-Rechnung mit Wasserzeichen – zählt also nicht und verbraucht keine echte Rechnungsnummer.</p>`;
    }
  }

  if (voll && VOLL_TEXT[s.id]) text = VOLL_TEXT[s.id];
  if (einrichtungKontext?.titel[s.id]) titel = einrichtungKontext.titel[s.id];
  if (einrichtungKontext?.text[s.id]) text = einrichtungKontext.text[s.id];
  if (titelFest) titel = titelFest;
  if (textFest) text = textFest;
  const mitMuster = s.id === 'tage' || voll ? false : !!$$('[data-muster]', Object.assign(document.createElement('div'), { innerHTML: inhalt })).length;
  const letzter = s.id === 'kasse';
  const abschluss = !letzter && schritt === SCHRITTE.length - 1 && (voll || !!einrichtungKontext);   // Vollversion endet nach den Positionen
  const weiterText = pruefFelder.length && !abschluss ? ton('✓ Stimmt – weiter', '✓ Stimmt so – weiter') : abschluss ? (einrichtungKontext ? 'Speichern' : ton('Weiter zur ersten Rechnung 🚀', 'Weiter zur ersten Rechnung →')) : fallback ? (nutztKalender() ? 'Zum Kalender →' : 'Zur E-Rechnung →')
    : letzter ? ton('🚀 E-Rechnung erstellen', 'E-Rechnung erstellen') : s.id === 'logo' ? (p.logo ? 'Weiter →' : 'Ohne Logo weiter →') : s.id === 'schreiben' ? ton('⚡ Noch schneller – weiter →', 'Noch schneller? Vorlage und Kalender') : ['tage', 'abrechnen'].includes(s.id) ? 'Weiter →' : mitMuster ? 'Mit meinen Daten weiter →' : 'Weiter →';
  box.innerHTML = `
    <div class="rg-inhalt ein-inhalt">
      <div class="rg-punkte" aria-hidden="true">${SCHRITTE.map((_, i) => `<span class="${i === schritt ? 'jetzt' : i < schritt ? 'ok' : ''}"></span>`).join('')}</div>
      <h1 class="rg-titel">${titel}</h1>
      <p class="rg-text">${text}</p>
      <form class="ein-form" novalidate>
        <div class="ein-leiste"><button type="button" data-ein="abbrechen">Abbrechen</button>${schritt ? '<button type="button" data-ein="zurueck">← Zurück</button>' : ''}
          ${s.id === 'vorlage' && !einrichtungKontext ? '<button type="submit" data-ein="nochvorlage">Speichern + weitere Vorlage</button>' : ''}
          ${s.id === 'schreiben' && uebung ? `<button type="button" data-ein="pdf" title="Diese Rechnung als E-Rechnung (PDF) herunterladen">${ton('📄 PDF herunterladen', 'PDF herunterladen')}</button>` : ''}
          ${mitMuster ? `<button type="submit" class="muster-btn" data-ein="weiter">${weiterText}</button>
            <span class="empfohlen"><span class="empfohlen-text" aria-hidden="true">Empfohlen<svg viewBox="0 0 24 12" width="22" height="11"><path d="M1 6h19M15 1l6 5-6 5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></span><button type="button" class="primaer" data-ein="muster">${ton('🪄 Muster übernehmen & weiter', 'Muster übernehmen und weiter')}</button></span>`
    : `<button type="submit" class="primaer" data-ein="weiter">${weiterText}</button>`}</div>
        <p class="fehler-text" id="ein-fehler" hidden></p>
        ${inhalt}
      </form>
      ${s.id === 'taetigkeit' ? '<button type="button" class="link-btn rg-skip" data-ein="alles">' + ton('Weiß ich noch nicht – zeig mir alles', 'Noch unklar – alle Funktionen anzeigen') + '</button>' : ''}
      ${s.id === 'bank' ? '<button type="button" class="link-btn rg-skip" data-ein="ueberspringen">' + ton('Später – erst mal ohne Bankverbindung', 'Ohne Bankverbindung fortfahren') + '</button>' : ''}
      ${s.id === 'vorlage' ? '<button type="button" class="link-btn rg-skip" data-ein="ueberspringen">' + ton('Brauch ich nicht – weiter', 'Überspringen') + '</button>' : ''}
      ${letzter && !fallback ? HANDY_TIPP : ''}
      ${einrichtungKontext && ASSISTENT[einrichtungKontext.bereich].liste?.().length ? `<div class="ein-bestand"><span class="hinweis">Vorhandene bearbeiten:</span>${ASSISTENT[einrichtungKontext.bereich].liste().map((x) => `<button type="button" class="ein-chip" data-bestand="${x.id}">${esc(x.name)}</button>`).join('')}</div>` : ''}
      ${einrichtungKontext ? '<button type="button" class="experten-knopf" data-ein="normal" title="Liste und alle Einstellungen dieses Bereichs anzeigen">Expertenmodus</button>' : ''}

    </div>`;
  box.scrollTop = 0;
  zeigeMenuePfeil(EINRICHTUNG_MENUE[s.id]);
  const form = $('.ein-form', box);
  const fehler = (t) => { Object.assign($('#ein-fehler', box), { textContent: t, hidden: false }); return false; };
  const weiterKnopf = $('[data-ein="weiter"]', box);
  const speichern = async (aenderung) => { await db.speichereProfil({ ...state.profil, ...aenderung }); await ladeStammdaten(); };

  if (s.id === 'design') {
    skaliereBlaetter(box);
    window.onresize = () => skaliereBlaetter(box);
    // Antippen = groß ansehen (wie unter „Design“); dort „Dieses Design nehmen“
    const beispieleEin = Object.fromEntries(await Promise.all(DESIGNS.map(async (d) => [d.id, await beispielRechnung(d.id)])));
    $$('[data-ein-design]', box).forEach((b) => b.onclick = () => designLupe(b.dataset.einDesign, beispieleEin, async (id) => {
      await db.speichereProfil({ ...state.profil, design: id });
      await ladeStammdaten();
      toast(ton(`${designVon(id).name} – gute Wahl! ✨`, `Design „${designVon(id).name}“ ausgewählt.`));
      starteEinrichtung(schritt);
    }));
  }
  if (s.id === 'logo') {
    $('#ein-logo-datei', box).onchange = async (e) => {
      const datei = e.target.files[0];
      if (!datei) return;
      try {
        await speichern({ logo: await bildVerkleinern(datei) });
        toast('Logo gespeichert.');
        starteEinrichtung(schritt);
      } catch { fehler('Das Bild konnte nicht gelesen werden. Bitte nimm eine PNG- oder JPG-Datei.'); }
    };
    $('#ein-logo-weg', box).onclick = async () => { await speichern({ logo: null }); starteEinrichtung(schritt); };
  }
  if (s.id === 'adresse') rechnungImportVerdrahten(box, ids, IDS, () => starteEinrichtung(schritt));
  for (const n of pruefFelder) {
    const el = form.elements[n];
    if (!el || el.type === 'checkbox') { if (el) el.closest('label')?.classList.add('erkannt-check'); continue; }
    el.classList.add('erkannt');
    const label = el.closest('.feld')?.querySelector('label');
    if (label && !label.querySelector('.erkannt-marke')) label.insertAdjacentHTML('beforeend', ' <span class="erkannt-marke">✓ erkannt</span>');
    el.addEventListener('input', () => el.classList.remove('erkannt'), { once: true });   // geändert = nicht mehr „erkannt“
  }
  if (s.id === 'taetigkeit') {
    const pruefen = () => { weiterKnopf.disabled = !$$('[data-t]:checked', box).length; };
    $$('[data-t]', box).forEach((c) => c.onchange = pruefen); pruefen();
  }
  if (s.id === 'vorlage') {
    const abgleich = () => { $('#ein-stunden', form).hidden = leistung(hauptAus(gewaehlteIds()))?.einheit !== 'Std.'; };
    $$('input[name="pos"]', form).forEach((c) => c.onchange = () => { $('#ein-fehler', box).hidden = true; abgleich(); });
    abgleich();
    const merkeEntwurf = () => { state.vorlageEntwurf = { name: form.name.value, stunden: form.stunden?.value || '', ids: gewaehlteIds() }; };
    $('[data-neue-pos]', form).onclick = () => { merkeEntwurf(); leistungDialog({ einheit: 'Std.' }, (l) => { if (l) state.vorlageEntwurf.ids.push(l.id); starteEinrichtung(schritt); }); };
    $$('[data-vorlage-ziel]', form).forEach((b) => b.onclick = async () => { await idsMerken({ vorlageZiel: b.dataset.vorlageZiel }); starteEinrichtung(schritt); });
  }
  if (s.id === 'positionen') {
    const raten = (zeile) => { const sel = $('.ein-kat', zeile); if (sel && !sel.dataset.fest) sel.value = kategorieVon({ name: $('input', zeile).value, einheit: $('select', zeile).value }); };
    form.addEventListener('input', (e) => { const z = e.target.closest('.ein-pos'); if (z && e.target.name?.endsWith('-name')) raten(z); });
    form.addEventListener('change', (e) => { const z = e.target.closest('.ein-pos'); if (!z) return; if (e.target.classList.contains('ein-kat')) e.target.dataset.fest = '1'; else raten(z); });
    $('[data-pos-plus]', form).onclick = (e) => {
      const n = $$('.ein-pos', form).length;
      const vorlage = $$('.ein-pos', form).at(-1);
      const neu = vorlage.cloneNode(true);
      neu.dataset.zeile = n;
      $$('input, select', neu).forEach((f) => { f.name = f.name.replace(/^p\d+-/, `p${n}-`); if (f.tagName === 'INPUT') { f.value = ''; f.placeholder = ''; f.removeAttribute('data-muster'); f.classList.remove('muster-rein'); } });
      delete $('.ein-kat', neu).dataset.fest;
      e.currentTarget.before(neu);
      $('input', neu).focus();
    };
  }
  if (kasse || uebung) rechnungsBlattEditor($('.ein-blatt-wrap', box), kasse || uebung);
  if (abrechnen) {
    const zeichneAbr = () => {
      $$('[data-abr-tag]', box).forEach((b) => {
        const amTag = abrechnen.eintraege.filter((z) => z.datum === b.dataset.abrTag);
        b.disabled = !amTag.length;
        b.classList.toggle('hat', amTag.length > 0);
        b.classList.toggle('gewaehlt', amTag.length > 0 && amTag.every((z) => abrechnen.gewaehlt.has(z.id)));
        b.style.setProperty('--tf', amTag[0] ? (projekt(amTag[0].projektId)?.farbe || '#0e7c7b') : ''); b.style.setProperty('--tfs', schriftAuf(amTag[0] ? projekt(amTag[0].projektId)?.farbe : ''));
        $('.ein-tag-punkte', b).innerHTML = amTag.length > 1 ? amTag.map((z) => `<i style="background:${esc(projekt(z.projektId)?.farbe || '#999')}"></i>`).join('') : '';
        b.setAttribute('aria-pressed', b.classList.contains('gewaehlt'));
      });
      $$('[data-abr-kunde]', box).forEach((x) => { x.classList.toggle('an', x.dataset.abrKunde === abrechnen.kundeId); x.setAttribute('aria-pressed', x.dataset.abrKunde === abrechnen.kundeId); });
      const n = new Set(abrechnen.eintraege.filter((z) => abrechnen.gewaehlt.has(z.id)).map((z) => z.datum)).size;
      // Erst die Tage der fettesten Vorlage voll machen (oder bewusst andere wählen) – dann nach dem Kunden fragen
      const topGewaehlt = abrechnen.top.ids.filter((id) => abrechnen.gewaehlt.has(id)).length;
      const andere = [...abrechnen.gewaehlt].some((id) => !abrechnen.top.ids.includes(id));
      const topTage = new Set(abrechnen.eintraege.filter((z) => abrechnen.top.ids.includes(z.id)).map((z) => z.datum)).size;
      const topTageGew = new Set(abrechnen.eintraege.filter((z) => abrechnen.top.ids.includes(z.id) && abrechnen.gewaehlt.has(z.id)).map((z) => z.datum)).size;
      const phase = !n ? 'tage' : (topGewaehlt < abrechnen.top.ids.length && !andere && !abrechnen.kundeId) ? `mehr:${topTageGew}` : !abrechnen.kundeId ? 'kunde' : `weiter:${n}:${abrechnen.kundeId}`;
      const kundeBox = $('#ein-abr-kunde', box);
      kundeBox.hidden = !n && !abrechnen.kundeId;
      if (phase === abrechnen.phase) return;
      abrechnen.phase = phase;
      const blase = $('#ein-sprech', box);
      blase.innerHTML = phase === 'tage' ? abrechnen.anfang
        : phase.startsWith('mehr') ? ton(`<strong>${topTageGew} von ${topTage}</strong> ${esc(abrechnen.top.name)}-Tagen ✓ – da geht noch was! Klick alle an, für die du Kohle willst. 💪`, `<strong>${topTageGew} von ${topTage}</strong> Tagen „${esc(abrechnen.top.name)}“ ausgewählt. Wähle alle Tage aus, die abgerechnet werden sollen.`)
        : phase === 'kunde' ? ton(`<strong>${n} ${n === 1 ? 'Jobtag' : 'Jobtage'}</strong> – sauber! ✓ Und jetzt: <strong>Wie hieß der Kunde nochmal?</strong> 🤔 Such ihn unten raus.`, `<strong>${n} ${n === 1 ? 'Tag' : 'Tage'}</strong> ausgewählt. Wähle jetzt unten den <strong>Kunden</strong>, an den die Rechnung geht.`)
          : ton(`Rechnung an <strong>${esc(kunde(abrechnen.kundeId)?.name || '')}</strong> über ${n} ${n === 1 ? 'Jobtag' : 'Jobtage'}. Ab auf <strong>Weiter</strong>! 🚀`, `Rechnung an <strong>${esc(kunde(abrechnen.kundeId)?.name || '')}</strong> über ${n} ${n === 1 ? 'Tag' : 'Tage'}. Klicke auf <strong>Weiter</strong>.`);
      blase.classList.remove('neu'); void blase.offsetWidth; blase.classList.add('neu');
      const was = phase.startsWith('mehr') ? 'tage' : phase.split(':')[0];
      $$('[data-fuehr]', box).forEach((e) => e.classList.toggle('blinkt', e.dataset.fuehr === was));
      weiterKnopf.classList.toggle('blinkt', was === 'weiter');
      if (was === 'kunde') setTimeout(() => kundeBox.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 50);
    };
    $$('[data-abr-kunde]', box).forEach((b) => b.onclick = () => {
      abrechnen.kundeId = b.dataset.abrKunde;
      $('#ein-fehler', box).hidden = true;
      zeichneAbr();
    });
    $$('[data-abr-tag]', box).forEach((b) => b.onclick = () => {
      const amTag = abrechnen.eintraege.filter((z) => z.datum === b.dataset.abrTag);
      const alle = amTag.every((z) => abrechnen.gewaehlt.has(z.id));
      amTag.forEach((z) => (alle ? abrechnen.gewaehlt.delete(z.id) : abrechnen.gewaehlt.add(z.id)));
      $('#ein-fehler', box).hidden = true;
      zeichneAbr();
    });
    zeichneAbr();
  }
  if (kalender) {
    const farbe = (id) => kalender.vorlagen.find((x) => x.id === id)?.farbe || '#999';
    const benutzt = () => new Set([...kalender.tage.values()].flatMap((x) => [...x]));
    let pause = null;
    const zeichneKal = () => {
      $$('[data-tag]', box).forEach((b) => {
        const set = kalender.tage.get(b.dataset.tag);
        const ids2 = set ? [...set] : [];
        b.classList.toggle('an', ids2.length > 0);
        b.style.setProperty('--tf', ids2.length ? farbe(ids2.includes(kalender.aktiv) ? kalender.aktiv : ids2[0]) : ''); b.style.setProperty('--tfs', schriftAuf(ids2.length ? farbe(ids2.includes(kalender.aktiv) ? kalender.aktiv : ids2[0]) : ''));
        $('.ein-tag-punkte', b).innerHTML = ids2.length > 1 ? ids2.map((id) => `<i style="background:${esc(farbe(id))}"></i>`).join('') : '';
        b.setAttribute('aria-pressed', !!kalender.aktiv && ids2.includes(kalender.aktiv));
      });
      const akt = kalender.vorlagen.find((x) => x.id === kalender.aktiv);
      const n = akt ? [...kalender.tage.values()].filter((x) => x.has(akt.id)).length : 0;
      const zeit = zeitVon(akt);
      $('#ein-kal-info', box).innerHTML = akt ? `„${esc(akt.name)}“: ${n ? `<strong>${n} ${n === 1 ? 'Tag' : 'Tage'}</strong> · ` : ''}${abrechnungVon(akt) === 'stunde' ? `${zeit.start}–${zeit.ende} Uhr` : 'ein Miettag'}${akt.extras?.length ? ` + ${akt.extras.map((e) => esc(e.bezeichnung)).join(', ')}` : ''} pro Tag.` : '';
      // Führung: Sprechblase + was blinkt
      const offen = kalender.vorlagen.filter((x) => !benutzt().has(x.id));
      const phase = !akt ? 'vorlage' : !n ? `tage:${akt.id}` : offen.length ? `nochwas:${offen.at(-1).id}` : 'fertig';
      if (phase === kalender.phase) return;
      kalender.phase = phase;
      clearTimeout(pause);
      const blase = $('#ein-sprech', box);
      const sag = (html) => { blase.innerHTML = html; blase.classList.remove('neu'); void blase.offsetWidth; blase.classList.add('neu'); };
      const blinke = (was) => { $$('[data-fuehr]', box).forEach((e) => e.classList.toggle('blinkt', e.dataset.fuehr === was)); weiterKnopf.classList.toggle('blinkt', was === 'weiter'); };
      if (phase === 'vorlage') { sag(ton('Was hast du diesen Monat gemacht? Tipp oben eine <strong>Vorlage</strong> an. 👆', 'Wähle zuerst oben eine <strong>Vorlage</strong> aus.')); blinke('vorlage'); }
      else if (phase.startsWith('tage')) { sag(ton(`Ah ja, <strong>${esc(akt.name)}</strong> hatten wir ja auch in diesem Monat. 👍 Tipp die Tage an, an denen du dran warst.`, `Vorlage <strong>${esc(akt.name)}</strong> ausgewählt. Tippe nun die Tage an, an denen du dafür gearbeitet hast.`)); blinke('tage'); }
      else if (phase.startsWith('nochwas')) {
        const x = offen.at(-1);
        const artikel = /(Paket|Set)$/i.test(x.name) ? 'ein' : /(ung|e)$/i.test(x.name) ? 'eine' : 'einen';
        sag(ton('Aber da war doch noch was? 🤔', 'Gab es in diesem Monat noch weitere Arbeiten?')); blinke('');
        pause = setTimeout(() => { sag(ton(`Aber da war doch noch was? 🤔<br>Hattest du nicht noch ${artikel} <strong>${esc(x.name)}</strong>? Wenn sonst nix war: auf <strong>Weiter</strong> klicken.`, `Gab es in diesem Monat noch weitere Arbeiten?<br>Zum Beispiel <strong>${esc(x.name)}</strong>? Dann wähle die Vorlage und trage die Tage ein – andernfalls klicke auf <strong>Weiter</strong>.`)); blinke('vorlage'); weiterKnopf.classList.add('blinkt'); }, 1600);
      } else { sag(ton('Alles drin? Dann ab auf <strong>Weiter</strong>! 🚀', 'Alle Einträge sind erfasst. Klicke auf <strong>Weiter</strong>.')); blinke('weiter'); }
    };
    $$('[data-vorlage-wahl]', box).forEach((b) => b.onclick = () => {
      kalender.aktiv = b.dataset.vorlageWahl;
      $$('[data-vorlage-wahl]', box).forEach((x) => { x.classList.toggle('an', x === b); x.setAttribute('aria-pressed', x === b); });
      zeichneKal();
    });
    $$('[data-tag]', box).forEach((b) => b.onclick = () => {
      if (!kalender.aktiv) { kalender.phase = ''; zeichneKal(); return toast(ton('Erst oben eine Vorlage antippen. 👆', 'Bitte wähle zuerst oben eine Vorlage aus.')); }
      const tag = b.dataset.tag;
      const set = kalender.tage.get(tag) || new Set();
      if (set.has(kalender.aktiv)) set.delete(kalender.aktiv); else set.add(kalender.aktiv);
      if (set.size) kalender.tage.set(tag, set); else kalender.tage.delete(tag);
      $('#ein-fehler', box).hidden = true;
      zeichneKal();
    });
    zeichneKal();
  }
  let nrBerechnen = null;
  if (s.id === 'nummern') {
    nrBerechnen = { rechnung: nummernBlockLogik(form, 'rechnung', nks.rechnung), angebot: nummernBlockLogik(form, 'angebot', nks.angebot) };
    const vorschau = () => ['rechnung', 'angebot'].forEach((typ) => { $$(`[data-ein-vorschau="${typ}"]`, box).forEach((el) => { el.textContent = $(`[data-nr="${typ}-vorschau"]`, box).textContent; }); });
    form.addEventListener('input', vorschau); form.addEventListener('change', vorschau); vorschau();
  }
  // Muster übernehmen: leere Felder mit dem grauen Muster füllen (wird schwarz) – kurz zeigen, dann weiter
  $('[data-ein="muster"]', box)?.addEventListener('click', (e) => {
    $$('[data-muster]', form).forEach((f) => { if (!f.value.trim()) f.value = f.dataset.muster; f.classList.add('muster-rein'); });
    if (s.id === 'positionen') $$('.ein-pos', form).forEach((z, i) => { const m = B.positionen[i]; if (m && z.querySelector('input').classList.contains('muster-rein')) z.querySelector('select').value = m.einheit; });
    $('.ein-logo-vorschau', form)?.classList.add('muster-rein');
    $('#ein-fehler', box).hidden = true;
    e.currentTarget.disabled = true;
    setTimeout(() => form.requestSubmit(), 900);
  });

  /** Positionen eines Blatt-Entwurfs prüfen – liefert die gültigen Zeilen oder false (mit Fehlermeldung). */
  const posPruefen = (ctx) => {
    const pos = ctx.positionen.filter((x) => String(x.beschreibung).trim() || num(x.einzelpreis));
    if (!pos.length) return fehler(ton('Ohne Positionen keine Rechnung. 😅 Nimm oben wieder was dazu.', 'Die Rechnung braucht mindestens eine Position. Füge oben eine hinzu.'));
    if (pos.some((x) => !String(x.beschreibung).trim())) return fehler(ton('Eine Zeile hat noch keinen Text – tipp sie an und schreib rein, was es war. ✏️', 'Eine Zeile hat noch keine Beschreibung. Tippe sie an und ergänze sie.'));
    if (pos.some((x) => !num(x.einzelpreis))) return fehler(ton('Eine Zeile hat noch keinen Preis – umsonst arbeiten wir hier nicht. 💸', 'Eine Zeile hat noch keinen Preis. Tippe sie an und ergänze ihn.'));
    if (pos.some((x) => !num(x.menge))) return fehler(ton('Eine Zeile hat die Menge 0 – tipp sie an und gib eine Menge ein (oder wirf sie raus 🗑).', 'Eine Zeile hat die Menge 0. Tippe sie an und ändere die Menge oder entferne die Zeile.'));
    return pos;
  };
  /** Übungs-Rechnung als echte Test-E-Rechnung erzeugen (normaler Editor), herunterladen – und dann weiter im Rundgang. */
  const uebungAlsPdf = (knopf) => {
    const pos = posPruefen(uebung);
    if (!pos) return;
    knopf.disabled = true; knopf.textContent = ton('Wird gedruckt … 🖨️', 'Rechnung wird erstellt …');
    const ende = () => { window.removeEventListener('hashchange', zurueck); clearTimeout(notfall); };
    const zurueck = async () => {
      if (!location.hash.startsWith('#rechnung?id=')) return;
      ende();
      const r = await db.hole('rechnungen', new URLSearchParams(location.hash.split('?')[1]).get('id'));
      if (r) herunterladen(await pdfBlob(r), pdfDateiname(r));
      setTimeout(() => toast(ton(`📄 ${r ? esc(r.nummer) : 'Deine E-Rechnung'} ist heruntergeladen. Und jetzt der Turbo! ⚡`, `${r ? esc(r.nummer) : 'Die E-Rechnung'} wurde heruntergeladen. Als Nächstes: Rechnungsvorlage und Kalender.`)), 300);
      starteEinrichtung(schritt + 1);
    };
    const notfall = setTimeout(() => { ende(); knopf.disabled = false; knopf.textContent = '📄 Nochmal versuchen'; }, 15000);
    window.addEventListener('hashchange', zurueck);
    state.vorlage = { kundeId: uebung.kundeId, positionen: pos.map(({ ids: _i, key, haupt, kurz, ...x }) => x), leistungsmonat: uebung.leistungsmonat };
    location.hash = '#rechnung-neu?auto=1';
  };
  /** Ende der Einrichtung in der Vollversion bzw. eines Bereichs-Assistenten */
  const einrichtungAbschluss = async () => {
    const k = einrichtungKontext;
    if (k) { beendeRundgang(); return k.fertig?.(); }
    await db.loesche('meta', 'einrichtungSchritt');
    await db.speichere('meta', 'fertig', 'vollEinrichtung');
    await db.speichere('meta', 'fertig', 'onboarding');
    beendeRundgang();
    // Direkt zur eigentlichen Rechnung (Rechnungsvorlagen richtet später der Assistent unter „Rechnungsvorlagen“ ein)
    if (location.hash === '#rechnung-neu') route(); else location.hash = '#rechnung-neu';
    toast(ton('Alles eingerichtet! 🎉 Jetzt deine erste E-Rechnung – einfach auf dem Blatt ausfüllen.', 'Die Einrichtung ist abgeschlossen. Fülle jetzt deine erste E-Rechnung direkt auf dem Blatt aus.'));
  };
  $$('[data-bestand]', box).forEach((b) => b.onclick = () => {
    const a = ASSISTENT[einrichtungKontext.bereich];
    const x = a.liste().find((y) => y.id === b.dataset.bestand);
    if (x) a.bearbeiten(x, async () => { await ladeStammdaten(); starteEinrichtung(schritt); });
  });
  function gewaehlteIds() { return $$('input[name="pos"]:checked', form).map((c) => c.value); }
  /** Die „Haupt“-Position einer Vorlage: die erste Arbeitszeit (z. B. Editor, Gartenarbeit), sonst die erste gewählte */
  function hauptAus(liste) {
    const arbeit = liste.filter((id) => kategorieVon(leistung(id)) === 'arbeit');
    return arbeit.find((id) => ['Std.', 'Tag'].includes(leistung(id)?.einheit)) || arbeit[0] || liste[0];
  }

  const idsMerken = async (n) => db.speichere('meta', { ...ids, ...n }, IDS);
  $$('[data-ein]', box).forEach((b) => { if (b.type !== 'submit' && b.dataset.ein !== 'muster') b.onclick = async () => {
    const a = b.dataset.ein;
    if (a === 'zurueck') return starteEinrichtung(schritt - 1);
    if (a === 'normal') { const bereich = einrichtungKontext?.bereich; beendeRundgang(); state.assistentPause = bereich; return; }
    if (a === 'ueberspringen' && abschluss) return einrichtungAbschluss();
    if (a === 'pdf') return uebungAlsPdf(b);
    if (a === 'ueberspringen') return starteEinrichtung(schritt + 1);
    if (a === 'alles') { await speichereTaetigkeiten(TAETIGKEITEN.map((x) => x.id)); return starteEinrichtung(schritt + 1); }
    if (a === 'abbrechen' && einrichtungKontext) { beendeRundgang(); const ziel = '#' + startseite(); if (location.hash === ziel) route(); else location.hash = ziel; return; }
    if (a === 'abbrechen') { await db.speichere('meta', true, 'einrichtungPause'); beendeRundgang(); location.hash = profilOk() || voll ? '#' + startseite() : '#profil'; route(); toast(ton('Kein Problem – „Profil ausfüllen“ im Assistenten bringt dich zurück.', 'Du kannst die Einrichtung jederzeit über „Profil ausfüllen“ im Assistenten fortsetzen.')); }
  }; });
  form.onsubmit = async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(form));
    const t = (k) => String(d[k] || '').trim();
    const leer = voll ? 'Bitte fülle die Pflichtfelder aus.' : ton('Leer geht nicht 😉 Tipp was ein – oder nimm einfach das Muster.', 'Bitte fülle die Felder aus – oder übernimm das Muster.');
    if (s.id === 'logo' && d.logomuster === '1' && !state.profil.logo) await speichern({ logo: await bexetaLogo() });
    if (s.id === 'taetigkeit') await speichereTaetigkeiten($$('[data-t]:checked', box).map((c) => c.value));
    if (s.id === 'adresse') {
      if (!t('name') || !t('strasse') || !t('plz') || !t('ort')) return fehler(leer);
      await speichern({ name: t('name'), strasse: t('strasse'), plz: t('plz'), ort: t('ort'), email: t('email'), telefon: t('telefon'), land: state.profil.land || 'DE',
        ...(form.labelHaupt ? geschaeftsfelderAusForm(Object.fromEntries(new FormData(form))) : {}) });
    }
    if (s.id === 'steuer') {
      if (!t('steuernummer') && !t('ustId')) return fehler(voll ? 'Bitte gib die Steuernummer oder die USt-IdNr. an.' : ton('Eins von beiden brauchen wir – sonst meckert das Finanzamt. 🧐 Oder nimm das Muster.', 'Bitte gib die Steuernummer oder die USt-IdNr. an – oder übernimm für den Test das Muster.'));
      await speichern({ steuernummer: t('steuernummer'), ustId: t('ustId').replace(/\s/g, '').toUpperCase(), kleinunternehmer: form.kleinunternehmer.checked });
    }
    if (s.id === 'bank') {
      const iban = t('iban').replace(/\s/g, '').toUpperCase();
      if (iban && !/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(iban)) return fehler(ton('Die IBAN sieht komisch aus 🤔 – bitte noch mal prüfen.', 'Die IBAN scheint nicht korrekt zu sein. Bitte prüfe die Eingabe.'));
      await speichern({ iban: iban.replace(/(.{4})/g, '$1 ').trim(), girocode: form.girocode.checked });
    }
    if (s.id === 'nummern') {
      const neu = { ...state.profil };
      for (const typ of ['rechnung', 'angebot']) { const f = await nummernUebernehmen(neu, typ, nrBerechnen[typ]); if (f) return fehler(f); }
      neu.angebotGueltigTage = neu.angebotGueltigTage || 30;
      await db.speichereProfil(neu); await ladeStammdaten();
      navigator.storage?.persist?.();
    }
    if (s.id === 'kunde' && kundenBestand(ids).length) {
      // Kunden kamen schon aus den hochgeladenen Rechnungen – ein weiterer ist freiwillig
      if (t('name')) {
        const alt = state.kunden.find((x) => x.id === ids.kundeNeu) || { angelegtAm: new Date().toISOString(), land: 'DE', kundennummer: `K-${String(state.kunden.length + 1).padStart(4, '0')}` };
        const k = await db.speichere('kunden', { ...alt, name: t('name'), strasse: t('strasse'), plz: t('plz'), ort: t('ort'), email: t('email') });
        await idsMerken({ kundeNeu: k.id, kunde: ids.kunde || k.id }); await ladeStammdaten();
      } else if (!ids.kunde) await idsMerken({ kunde: kundenBestand(ids)[0].id });
    } else if (s.id === 'kunde') {
      if (!t('name')) return fehler(leer);
      const alt = state.kunden.find((x) => x.id === ids.kunde) || { angelegtAm: new Date().toISOString(), land: 'DE', kundennummer: `K-${String(state.kunden.length + 1).padStart(4, '0')}` };
      const k = await db.speichere('kunden', { ...alt, name: t('name'), strasse: t('strasse'), plz: t('plz'), ort: t('ort'), email: t('email') });
      await idsMerken({ kunde: k.id }); await ladeStammdaten();
    }
    if (s.id === 'positionen') {
      const zeilen = $$('.ein-pos', form).map((z, i) => ({ i, name: t(`p${i}-name`), einheit: d[`p${i}-einheit`], preis: t(`p${i}-preis`) })).filter((z) => z.name);
      if (!zeilen.length) return fehler(leer);
      const ohnePreis = zeilen.find((z) => !z.preis);
      if (ohnePreis) return fehler(ton(`Bei „${ohnePreis.name}“ fehlt noch der Preis. 💸`, `Bei „${ohnePreis.name}“ fehlt noch der Preis.`));
      const preisVon = (x) => num(/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(x) ? x.replace(/\./g, '') : x);
      const alteIds = ids.positionen || [];
      const neueIds = [];
      for (const z of zeilen) {
        const alt = leistung(alteIds[z.i]) || { angelegtAm: new Date().toISOString() };
        const m = B.positionen[z.i];
        const kategorie = d[`p${z.i}-kat`] || alt.kategorie || (m && m.name === z.name ? m.kategorie : z.einheit === 'km' ? 'fahrt' : hat('waren') && !hat('zeit') ? 'waren' : 'arbeit');
        const mwstSatz = alt.mwstSatz ?? 19;
        const l = await db.speichere('leistungen', { ...alt, name: z.name, einheit: z.einheit, mwstSatz, kategorie,
          einzelpreis: brutto ? Math.round((preisVon(z.preis) / (1 + mwstSatz / 100)) * 10000) / 10000 : preisVon(z.preis) });
        neueIds.push(l.id);
      }
      for (const id of alteIds) if (!neueIds.includes(id) && !state.projekte.some((x) => x.leistungId === id)) await db.loesche('leistungen', id);
      await idsMerken({ positionen: neueIds }); await ladeStammdaten();
    }
    if (s.id === 'vorlage') {
      const noch = e.submitter?.dataset.ein === 'nochvorlage';
      const liste = gewaehlteIds();
      // Leere neue Vorlage nach „Speichern + weitere“: einfach weiter
      if (!noch && ids.vorlageZiel === 'neu' && !t('name') && !liste.length) { await idsMerken({ vorlageZiel: null }); }
      else {
      if (!t('name')) return fehler('Bitte gib der Vorlage einen Namen.');
      if (!liste.length) return fehler('Bitte tippe mindestens eine Position an.');
      const l = leistung(hauptAus(liste));
      const std = l.einheit === 'Std.' ? num(t('stunden')) : 0;
      if (l.einheit === 'Std.' && !(std > 0 && std <= 24)) return fehler(ton('Wie viele Stunden waren es? Trag eine Zahl ein – oder nimm unser Muster (5). ⏱', 'Bitte gib die Stundenzahl pro Tag an (zwischen 0 und 24).'));
      const [h0, m0] = [8, 0]; const ende = h0 * 60 + m0 + Math.round(std * 60);
      const arbeitszeit = std ? { start: '08:00', ende: `${String(Math.floor(ende / 60) % 24).padStart(2, '0')}:${String(ende % 60).padStart(2, '0')}`, pauseMin: 0 } : undefined;
      const extras = liste.map((id) => leistung(id)).filter((x) => x && x.id !== l.id).map(ausLeistung);
      const stunde = l.einheit === 'Std.' || (l.einheit !== 'Tag' && (B.vorlage?.abrechnung || 'stunde') === 'stunde');
      const zielId = einrichtungKontext ? ids.vorlage : ids.vorlageZiel === 'neu' ? null : ids.vorlageZiel || ids.vorlage;
      const alt = state.projekte.find((x) => x.id === zielId) || { farbe: einrichtungKontext || ids.vorlage ? FARBEN[(state.projekte.length + 1) % FARBEN.length] : FARBEN[0], abrechenbar: true, archiviert: false };   // Hauptvorlage: gelb
      const kopplung = d.kopplung || '';
      const v = await db.speichere('projekte', { ...alt, name: t('name'), kundeId: (einrichtungKontext ? d.kunde : ids.kunde) || null, leistungId: l.id,
        abrechnung: stunde ? 'stunde' : 'tag', [stunde ? 'stundensatz' : 'tagessatz']: l.einzelpreis, extras, ...(arbeitszeit ? { arbeitszeit } : {}),
        gekoppeltMit: kopplung.startsWith('nach:') ? kopplung.slice(5) : null,
        ...(form.geschaeft ? { geschaeft: gfId(d.geschaeft) } : {}) });
      // „ist die zweite Rechnung zu X“: X bekommt die Kopplung; alte Rückverweise auf diese Vorlage fallen weg
      for (const x of state.projekte.filter((x) => x.id !== v.id)) {
        const soll = kopplung === `zu:${x.id}` ? v.id : x.gekoppeltMit === v.id ? null : x.gekoppeltMit;
        if (soll !== x.gekoppeltMit) await db.speichere('projekte', { ...x, gekoppeltMit: soll });
      }
      const extra = ids.vorlage && v.id !== ids.vorlage && !einrichtungKontext ? [...new Set([...(ids.vorlagenExtra || []), v.id])] : ids.vorlagenExtra;
      await idsMerken({ vorlage: einrichtungKontext ? v.id : ids.vorlage || v.id, vorlagenExtra: extra, vorlageZiel: noch ? 'neu' : null }); await ladeStammdaten();
      if (noch) { toast(`Vorlage „${v.name}“ gespeichert.`); return starteEinrichtung(schritt); }
      }
    }
    if (s.id === 'tage' && !fallback) {
      const paare = [...kalender.tage.entries()].flatMap(([datum, set]) => [...set].map((vid) => ({ datum, vid }))).sort((x, y) => x.datum.localeCompare(y.datum));
      if (!paare.length) return fehler(ton('Ohne Arbeitstage keine Rechnung. 😉 Erst eine Vorlage antippen, dann mindestens einen Tag im Kalender.', 'Bitte trage mindestens einen Arbeitstag ein: erst eine Vorlage wählen, dann einen Tag im Kalender.'));
      const alle = await db.alle('zeiteintraege');
      const alt = alle.filter((z) => (ids.tage || []).includes(z.id) && !z.rechnungId);
      const neueIds = [];
      for (const { datum, vid } of paare) {
        const v = projekt(vid);
        const z = alt.find((x) => x.datum === datum && x.projektId === vid) || { ...vorbelegung(v, datum), kundeId: v.kundeId || ids.kunde || '' };
        neueIds.push((await db.speichere('zeiteintraege', z)).id);
      }
      for (const z of alt) if (!neueIds.includes(z.id)) await db.loesche('zeiteintraege', z.id);
      state.monat = paare[0].datum.slice(0, 7); state.gewaehlt = paare.at(-1).datum; state.aktivesProjekt = kalender.aktiv || paare[0].vid;
      await idsMerken({ tage: neueIds });
    }
    if (s.id === 'abrechnen' && !fallback) {
      const gewaehlt = abrechnen.eintraege.filter((z) => abrechnen.gewaehlt.has(z.id));
      if (!gewaehlt.length) return fehler(ton('Tipp mindestens einen Jobtag an – sonst gibt’s nix zu kassieren. 😉', 'Bitte wähle mindestens einen Tag aus.'));
      if (!abrechnen.kundeId) return fehler(ton('Wie hieß der Kunde nochmal? Tipp ihn in der Liste an. 👆', 'Bitte wähle den Kunden aus der Liste.'));
      // Die gewählten Tage gehören ab jetzt diesem Kunden (eine Rechnung, ein Kunde)
      for (const z of gewaehlt) if (z.kundeId !== abrechnen.kundeId) await db.speichere('zeiteintraege', { ...z, kundeId: abrechnen.kundeId });
      await idsMerken({ abrechnen: gewaehlt.map((z) => z.id), abrKunde: abrechnen.kundeId });
    }
    if (s.id === 'mengen') {
      const mengen = Object.fromEntries((ids.positionen || []).map((id) => [id, num(t(`m-${id}`))]).filter(([, m]) => m > 0));
      if (!Object.keys(mengen).length) return fehler(ton('Null mal nix ist nix. 😅 Trag bei mindestens einer Position eine Menge ein – oder nimm unseren Vorschlag.', 'Bitte trage bei mindestens einer Position eine Menge ein – oder übernimm den Vorschlag.'));
      await idsMerken({ mengen });
    }
    if (abschluss) return einrichtungAbschluss();
    if (letzter || fallback) {
      await db.loesche('meta', 'einrichtungSchritt');
      await db.speichere('meta', 'aktiv', 'onboarding');
      await db.speichere('meta', ['kunden', 'positionen', 'projekte'], 'coachErledigt');
      if (fallback) {
        beendeRundgang();
        const ziel = nutztKalender() ? '#zeit' : `#rechnung-neu${ids.kunde ? `?kunde=${ids.kunde}` : ''}`;
        if (location.hash === ziel) route(); else location.hash = ziel;
        return;
      }
      const pos = posPruefen(kasse);
      if (!pos) return;
      // Die echte E-Rechnung entsteht im normalen Editor (gleiche Prüfungen, gleiches PDF) – die Einrichtung bleibt so lange davor
      weiterKnopf.disabled = true; weiterKnopf.textContent = ton('Wird gedruckt … 🖨️', 'Rechnung wird erstellt …');
      const fertig = () => { window.removeEventListener('hashchange', pruefen); clearTimeout(notfall); beendeRundgang(); };
      const pruefen = () => { if (location.hash.startsWith('#rechnung?id=')) { fertig(); setTimeout(() => toast(ton('🎉 Deine erste E-Rechnung ist fertig!', 'Deine erste E-Rechnung wurde erstellt.')), 300); } };
      const notfall = setTimeout(fertig, 15000);
      window.addEventListener('hashchange', pruefen);
      if (nutztKalender()) {
        // Anderer Empfänger gewählt? Dann gehören die Muster-Tage jetzt diesem Kunden.
        if (kasse.kundeId !== ids.abrKunde) for (const z of (await db.alle('zeiteintraege')).filter((x) => (ids.abrechnen || []).includes(x.id))) await db.speichere('zeiteintraege', { ...z, kundeId: kasse.kundeId });
        state.vorauswahl = { kundeId: kasse.kundeId, ids: ids.abrechnen || [] };
        state.positionenVorgabe = pos;
      } else state.vorlage = { kundeId: kasse.kundeId, positionen: pos.map(({ ids: _i, key, haupt, kurz, ...x }) => x), leistungsmonat: kasse.leistungsmonat };
      location.hash = '#rechnung-neu?auto=1';
      return;
    }
    starteEinrichtung(schritt + 1);
  };
  if (s.id !== 'design') ($('input:not([type=checkbox]):not([type=radio])', form) || weiterKnopf).focus({ preventScroll: true });
}

/**
 * Die Rechnung als echtes Blatt (im gewählten Design) – und direkt darauf bearbeitbar:
 * Zeile antippen → kleine Sprechblase zum Ändern, Empfänger antippen → anderen Kunden wählen, unten Positionen dazunehmen.
 * ctx: { positionen, kundeId, nummer, leistungsmonat, leistungstage, projektName }  (wird direkt verändert)
 */
function rechnungsBlattEditor(wrap, ctx) {
  const blatt = $('.ein-blatt', wrap);
  const pop = $('.ein-pop', wrap);
  const brutto = !!state.profil.bruttoPreise;
  let offen = null; // Index der Zeile, deren Sprechblase offen ist ('kunde' für den Empfänger)
  const steuerart = () => steuerartVorschlag(state.profil, kunde(ctx.kundeId) || {});
  const mitMwst = () => STEUERARTEN[steuerart()].kategorie === 'S';
  const preisAnzeige = (p) => zahl(brutto && mitMwst() ? num(p.einzelpreis) * (1 + Number(p.mwstSatz ?? 19) / 100) : num(p.einzelpreis));
  const preisSetzen = (p, wert) => {
    const x = num(/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(wert) ? wert.replace(/\./g, '') : wert);
    p.einzelpreis = brutto && mitMwst() ? Math.round((x / (1 + Number(p.mwstSatz ?? 19) / 100)) * 10000) / 10000 : x;
  };
  const sortieren = () => ctx.positionen.sort(katSort);

  function zeichne() {
    const k = kunde(ctx.kundeId) || {};
    const st = steuerart();
    const zz = state.profil.zahlungszielTage ?? 14;
    const r = { nummer: ctx.nummer, datum: heute(), leistungsmonat: ctx.leistungsmonat, leistungstage: ctx.leistungstage, projektName: ctx.projektName,
      zahlungszielTage: zz, faelligAm: plusTage(heute(), zz), steuerart: st, kunde: { ...k }, absender: { ...state.profil },
      positionen: ctx.positionen.map((p) => ({ ...p, beschreibung: p.beschreibung || '…', menge: num(p.menge), einzelpreis: num(p.einzelpreis), mwstSatz: STEUERARTEN[st].kategorie === 'S' ? Number(p.mwstSatz ?? 19) : 0 })) };
    blatt.innerHTML = designBlattHtml(designVon(state.profil.design), r);
    const s = blatt.clientWidth / 595;
    const d = $('.dblatt', blatt);
    d.style.setProperty('--s', s);
    blatt.style.height = `${Math.ceil(d.offsetHeight * s)}px`;
    $$('tr.db-pos', blatt).forEach((tr, i) => {
      tr.tabIndex = 0; tr.setAttribute('role', 'button'); tr.setAttribute('aria-label', `Zeile ${i + 1} ändern`);
      tr.classList.toggle('aktiv', offen === i);
      tr.onclick = () => oeffne(i);
      tr.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); oeffne(i); } };
    });
    const empf = $('.db-empf', blatt);
    empf.classList.toggle('aktiv', offen === 'kunde');
    empf.tabIndex = 0; empf.setAttribute('role', 'button'); empf.setAttribute('aria-label', 'Empfänger ändern');
    empf.onclick = () => oeffne('kunde');
    if (offen !== null) platziere();
  }
  /** Sprechblase direkt unter die angetippte Stelle setzen. */
  function platziere() {
    const ziel = offen === 'kunde' ? $('.db-empf', blatt) : $$('tr.db-pos', blatt)[offen];
    if (!ziel) return schliesse();
    const w = wrap.getBoundingClientRect(); const z = ziel.getBoundingClientRect();
    pop.style.top = `${Math.round(z.bottom - w.top + 8)}px`;
    pop.style.setProperty('--pfeil', `${Math.max(24, Math.min(w.width - 24, (offen === 'kunde' ? z.left + 30 : z.left + z.width / 3) - w.left))}px`);
  }
  function schliesse() { offen = null; pop.hidden = true; zeichne(); }
  function oeffne(i) {
    offen = i;
    if (i === 'kunde') {
      pop.innerHTML = `<div class="ein-pop-kopf">Wer bekommt die Rechnung?</div>
        <div class="ein-chips">${state.kunden.map((k) => `<button type="button" class="ein-chip ${k.id === ctx.kundeId ? 'an' : ''}" data-kunde="${k.id}">${esc(k.name)}</button>`).join('')}
          <button type="button" class="ein-chip neu" data-kunde="__neu__">＋ Neuer Kunde</button></div>
        <div class="ein-pop-fuss"><span></span><button type="button" class="primaer klein" data-pop="ok">Fertig ✓</button></div>`;
      $$('[data-kunde]', pop).forEach((b) => b.onclick = () => {
        if (b.dataset.kunde === '__neu__') return kundeDialog({}, async (k) => { if (k) { await ladeStammdaten(); ctx.kundeId = k.id; } oeffne('kunde'); });
        ctx.kundeId = b.dataset.kunde; oeffne('kunde');
      });
    } else {
      const p = ctx.positionen[i];
      const einheiten = [...new Set([...state.einheiten, p.einheit])];
      const nachbar = (d) => { const q = ctx.positionen[i + d]; return q && kategorieVon(q) === kategorieVon(p) ? i + d : null; };
      pop.innerHTML = `<div class="ein-pop-kopf"><span>Zeile ${i + 1} ändern</span>${reiheKnoepfe(nachbar(-1) !== null, nachbar(1) !== null)}</div>
        <input class="ein-pop-text" data-p="beschreibung" value="${esc(p.beschreibung)}" placeholder="Was hast du gemacht oder verkauft?" aria-label="Beschreibung">
        <div class="ein-pop-reihe">
          <div class="ein-stepper"><button type="button" data-schritt="-1" aria-label="weniger">−</button><input data-p="menge" value="${zahl(p.menge)}" inputmode="decimal" aria-label="Menge"><button type="button" data-schritt="1" aria-label="mehr">+</button></div>
          <select data-p="einheit" aria-label="Einheit">${einheiten.map((e) => `<option ${e === p.einheit ? 'selected' : ''}>${esc(e)}</option>`).join('')}</select>
          <label class="ein-pop-preis"><span>à</span><input data-p="einzelpreis" value="${preisAnzeige(p)}" inputmode="decimal" aria-label="Preis"><span>€${mitMwst() ? (brutto ? ' inkl.' : ' netto') : ''}</span></label>
        </div>
        <div class="ein-pop-fuss"><button type="button" class="link-btn" data-pop="weg">🗑 Raus damit</button><button type="button" class="primaer klein" data-pop="ok">Fertig ✓</button></div>`;
      $$('[data-p]', pop).forEach((f) => f.addEventListener(f.tagName === 'SELECT' ? 'change' : 'input', () => {
        const feld = f.dataset.p;
        if (feld === 'einzelpreis') preisSetzen(p, f.value); else p[feld] = f.value;
        zeichne();
      }));
      $$('[data-schritt]', pop).forEach((b) => b.onclick = () => {
        const m = Math.max(0, Math.round((num(p.menge) + Number(b.dataset.schritt)) * 100) / 100);
        p.menge = m; $('[data-p="menge"]', pop).value = zahl(m); zeichne();
      });
      $('[data-pop="weg"]', pop).onclick = () => { ctx.positionen.splice(i, 1); toast(ton('Weg damit. 🧹', 'Position entfernt.')); schliesse(); };
      $$('[data-reihe]', pop).forEach((b) => b.onclick = () => {
        const j = nachbar(Number(b.dataset.reihe));
        if (j === null) return;
        [ctx.positionen[i], ctx.positionen[j]] = [ctx.positionen[j], ctx.positionen[i]];
        oeffne(j);
      });
    }
    $('[data-pop="ok"]', pop).onclick = schliesse;
    pop.hidden = false;
    zeichne();
    if (i !== 'kunde' && !ctx.positionen[i].beschreibung) $('.ein-pop-text', pop)?.focus({ preventScroll: true });
    pop.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  /** Unten: gespeicherte Positionen antippen, um sie dazuzunehmen. */
  $$('[data-plus]', wrap.parentElement).forEach((b) => b.onclick = () => {
    const l = leistung(b.dataset.plus);
    const p = l ? { beschreibung: l.name, menge: 1, einheit: l.einheit, einzelpreis: l.einzelpreis, mwstSatz: l.mwstSatz ?? 19, kategorie: kategorieVon(l) }
      : { beschreibung: '', menge: 1, einheit: 'Stk.', einzelpreis: 0, mwstSatz: 19, kategorie: 'sonstiges' };
    ctx.positionen.push(p); sortieren();
    oeffne(ctx.positionen.indexOf(p));
  });
  document.addEventListener('keydown', function escTaste(e) { if (!wrap.isConnected) return document.removeEventListener("keydown", escTaste); if (e.key === 'Escape' && offen !== null) schliesse(); });
  window.onresize = () => zeichne();
  sortieren();
  zeichne();
}

// ---------- Assistent für die erste Rechnung ----------
const profilOk = () => !!(state.profil.name && state.profil.strasse && state.profil.plz && state.profil.ort && (state.profil.steuernummer || state.profil.ustId));
const aktuelleRoute = () => state.route || (location.hash.slice(1) || 'zeit').split('?')[0];
async function aktualisiereCoach() {
  const box = $('#coach');
  if (!box) return;
  if ((await db.hole('meta', 'onboarding')) === 'fertig') { box.innerHTML = ''; return; }
  const name = aktuelleRoute();
  const [eintraege, rechnungen, erledigt] = await Promise.all([db.alle('zeiteintraege'), db.alle('rechnungen'), db.hole('meta', 'coachErledigt')]);
  const ok = new Set(erledigt || []);
  const kal = nutztKalender();
  const GESAMT = kal ? 6 : 4;
  const PN = positionenName();
  const PND = { Produkte: 'Produkten', Mietartikel: 'Mietartikeln' }[PN] || PN; // „zu den …“
  let schritt; let text; const knoepfe = []; // [Beschriftung, Aktion, primär?]
  const merksatz = '<span class="coach-tipp">💡 Was du jetzt einmal gründlich anlegst, musst du nie wieder eintippen – später tippst du es nur noch an.</span>';
  /** Ein Stammdaten-Schritt: anlegen, dann fragen „noch mehr – oder weiter?“ */
  const stammSchritt = (nr, route, anzahl, t) => {
    schritt = nr;
    if (name !== route) { text = t.hinweg; knoepfe.push([t.hin, '#' + route, true]); return; }
    if (!anzahl) { text = t.leer; knoepfe.push([t.neu, 'neu', true], [`Überspringen – weiter ${t.weiterZu}`, `ok:${route}:#${t.weiter}`]); return; }
    text = `${t.fertig}<br>Möchtest du noch ${t.mehr} anlegen – oder sollen wir ${t.weiterZu} wechseln?${merksatz}`;
    knoepfe.push([`Weiter ${t.weiterZu} →`, `ok:${route}:#${t.weiter}`, true], [t.nochEin, 'neu']);
  };
  if (rechnungen.length) {
    schritt = GESAMT + 1;
    text = `🎉 <strong>Geschafft – deine erste E-Rechnung ist fertig!</strong> Speichere sie als PDF oder teile sie direkt. ${kal ? 'Ab jetzt trägst du einfach im Kalender deine Arbeitstage ein und tippst auf „E-Rechnung erstellen“.' : `Ab jetzt: „+ Neue E-Rechnung“, Kunde wählen, ${PN} antippen – fertig.`}`;
    knoepfe.push(['Alles klar', 'fertig', true]);
  } else if (!profilOk()) {
    schritt = 1;
    text = name === 'profil'
      ? '<strong>Willkommen – los geht’s mit deiner ersten E-Rechnung!</strong> Zuallererst deine Firmendaten. Sie stehen später automatisch auf jeder E-Rechnung – du gibst sie nur einmal ein.'
      : '<strong>Willkommen!</strong> Zuallererst brauchen wir einmal deine Firmendaten.';
    knoepfe.push([name === 'profil' ? 'Lieber Schritt für Schritt' : 'Profil ausfüllen', 'einrichtung', true]);
  } else if (!ok.has('kunden')) {
    const n = state.kunden.length;
    stammSchritt(2, 'kunden', n, {
      hinweg: '<strong>Profil steht! 👍</strong> Als Nächstes: Wer bekommt eigentlich die Rechnung? 🧾', hin: 'Zu den Kunden',
      leer: '<strong>Wer zahlt? 🤑</strong> Tipp auf „+ Kunde anlegen“ – Name und Adresse reichen. Kein echter Kunde zur Hand? Nimm Tante Erna. 👵',
      neu: '+ Kunde anlegen',
      fertig: `<strong>Super, ${n === 1 ? `„${esc(state.kunden[0].name)}“ ist angelegt` : `${n} Kunden sind angelegt`}! 👍</strong>`,
      mehr: 'weitere Kunden', nochEin: '+ Noch ein Kunde', weiterZu: `zu den ${PND}`, weiter: 'positionen',
    });
  } else if (!ok.has('positionen')) {
    const n = state.leistungen.length;
    stammSchritt(3, 'positionen', n, {
      hinweg: `<strong>Kunden sind drin! 👍</strong> Jetzt wird’s ums Geld gehen 💶 – deine ${PN}, also das, was du berechnest.`, hin: `Zu den ${PND}`,
      leer: nurT('waren') ? '<strong>Jetzt deine Produkte:</strong> alles, was du verkaufst – mit deinem Verkaufspreis inkl. MwSt. Z. B. Tasse 35 €, Kuchen 24 €, Versand 5,90 €.'
        : nurT('projekt') ? '<strong>Jetzt deine Leistungen:</strong> deine Pauschalen und Stundensätze – z. B. Hochzeitsreportage 1.200 €, Fotobuch 89 €, Bildbearbeitung pro Stunde.'
          : nurT('miete') ? '<strong>Jetzt deine Mietartikel:</strong> was du vermietest, mit Preis pro Tag – z. B. Partyzelt 120 €, Stehtisch 8 €, dazu Lieferung & Aufbau.'
            : '<strong>Jetzt deine Positionen:</strong> alles, was du berechnest – z. B. deine Arbeitsstunde, ein Tagessatz, Anfahrt, Gerätemiete oder Material. Jeweils mit deinem üblichen Preis.',
      neu: '+ Anlegen',
      fertig: `<strong>Klasse, ${n === 1 ? 'der erste Eintrag steht' : `${n} ${PN} stehen bereit`}! 👍</strong>`,
      mehr: nurT('waren') ? 'weitere Produkte (z. B. Versand)' : `weitere ${PN}`, nochEin: '+ Noch einer',
      weiterZu: kal ? 'zu den Rechnungsvorlagen' : 'zur ersten E-Rechnung', weiter: kal ? 'projekte' : (nurT('projekt') ? 'angebot-neu' : 'rechnung-neu'),
    });
  } else if (!kal) {
    // Ohne Kalender: direkt die erste E-Rechnung (bei Projekten zuerst ein Angebot)
    schritt = 4;
    text = name === 'rechnung-neu' || name === 'angebot-neu'
      ? `<strong>Endspurt! 🏁</strong> Kunde prüfen, ${PN} aus der Liste antippen – und unten auf „${name === 'angebot-neu' ? 'Angebot' : 'E-Rechnung'} erstellen“.`
      : `<strong>Alles vorbereitet – jetzt wird’s leicht! ✨</strong> Schreib deine erste ${nurT('projekt') ? 'Rechnung oder zuerst ein Angebot' : 'E-Rechnung'}.`;
    if (name !== 'rechnung-neu' && name !== 'angebot-neu') {
      knoepfe.push(['Erste E-Rechnung schreiben', '#rechnung-neu', true]);
      if (hat('projekt')) knoepfe.push(['Erst ein Angebot', '#angebot-neu']);
    }
  } else if (!ok.has('projekte')) {
    const n = state.projekte.filter((x) => !x.archiviert).length;
    stammSchritt(4, 'projekte', n, {
      hinweg: '<strong>Positionen sind fertig! 👍</strong> Jetzt kommt der Trick für Faule 😴 – Rechnungsvorlagen.', hin: 'Zu den Rechnungsvorlagen',
      leer: '<strong>Faulheit ist eine Tugend 😴</strong> Was rechnest du immer wieder zusammen ab? Z. B. „Gartenpflege Meier“ – pro Stunde, mit Anfahrt. Den Kunden kannst du fest wählen oder offen lassen.',
      neu: '+ Vorlage anlegen',
      fertig: `<strong>Stark, ${n === 1 ? 'deine erste Rechnungsvorlage ist fertig' : `${n} Rechnungsvorlagen sind fertig`}! 👍</strong>`,
      mehr: 'weitere Vorlagen', nochEin: '+ Noch eine Vorlage', weiterZu: 'zum Kalender', weiter: 'zeit',
    });
  } else if (!eintraege.length) {
    schritt = 5;
    text = '<strong>Jetzt du! 👉</strong> Tippe auf eine Rechnungsvorlage und dann im Kalender auf die Tage, an denen du gearbeitet hast. Oder tippe direkt auf einen Tag – die App fragt dann alles Nötige ab.';
    if (name !== 'zeit') knoepfe.push(['Zum Kalender', '#zeit', true]);
  } else {
    schritt = 6;
    text = name === 'rechnung-neu' ? '<strong>Fast geschafft!</strong> Prüfe die Vorschau und tippe unten auf „E-Rechnung erstellen“.'
      : state.abrechnen ? '<strong>Tippe die Tage an</strong>, die auf die E-Rechnung sollen – dann auf „Weiter“.'
        : '<strong>Klasse, dein erster Arbeitstag ist eingetragen! ✨</strong> Trag ruhig weitere Tage ein – oder tippe unter dem Kalender auf „E-Rechnung erstellen“.';
    if (name !== 'zeit' && name !== 'rechnung-neu') knoepfe.push(['Zum Kalender', '#zeit', true]);
  }
  const fertig = schritt > GESAMT;
  box.innerHTML = `<div class="coach ${fertig ? 'coach-fertig' : ''}" role="status">
    <div class="coach-kopf"><span class="coach-punkte">${Array.from({ length: GESAMT }, (_, i) => i + 1).map((i) => `<span class="${i < schritt ? 'ok' : i === schritt ? 'jetzt' : ''}"></span>`).join('')}</span>
      <span class="hinweis">${fertig ? 'Erste E-Rechnung ✓' : `Schritt ${schritt} von ${GESAMT}`}</span>
      ${fertig ? '' : '<button type="button" class="link-btn coach-aus" data-coach="fertig">Anleitung ausblenden</button>'}</div>
    <p>${text}</p>
    ${knoepfe.length ? `<div class="coach-knoepfe">${knoepfe.map(([t, z, primaer]) => `<button type="button" class="${primaer ? 'primaer' : 'coach-zweit'} klein" data-coach="${z}">${t}</button>`).join('')}</div>` : ''}</div>`;
  $$('[data-coach]', box).forEach((b) => b.onclick = async () => {
    const ziel = b.dataset.coach;
    if (ziel === 'fertig') { await db.speichere('meta', 'fertig', 'onboarding'); box.innerHTML = ''; return; }
    if (ziel === 'neu') return $('#neu')?.click();
    if (ziel === 'einrichtung') return starteEinrichtung((await db.hole('meta', 'einrichtungSchritt')) ?? 0);
    if (ziel.startsWith('ok:')) {
      const [, schrittName, weiter] = ziel.split(':');
      ok.add(schrittName);
      await db.speichere('meta', [...ok], 'coachErledigt');
      location.hash = weiter;
      return;
    }
    location.hash = ziel;
  });
}

// ---------- Router ----------
const routen = { zeit: zeigeZeit, rechnungen: zeigeRechnungen, angebote: zeigeAngebote, angebot: zeigeAngebot, 'angebot-neu': (p) => zeigeNeueRechnung(p, true), 'rechnung-neu': zeigeNeueRechnung, rechnung: zeigeRechnung, kunden: zeigeKunden, projekte: zeigeProjekte, positionen: zeigePositionen, design: zeigeDesign, profil: zeigeProfil };
async function route() {
  if (/[#&](access_token|error_description)=/.test(location.hash)) {
    const link = await cloud.linkAuswerten().catch((e) => ({ fehler: e.message }));
    if (link?.fehler) setTimeout(() => meldungDialog('Der Link hat nicht funktioniert', `${esc(link.fehler)}<br><br>Links aus E-Mails sind nur kurz gültig – fordere bei Bedarf einfach einen neuen an.`), 300);
    else if (link?.typ === 'recovery') setTimeout(() => neuesPasswortDialog(true), 300);
    else if (link) setTimeout(() => { toast('E-Mail bestätigt ✓ Melde dich jetzt an.'); kontoDialog('anmelden', { email: cloud.nutzer()?.email }); }, 300);
  }
  syncBald();
  await ladeStammdaten();
  const ersterStart = !profilOk() && (await db.hole('meta', 'onboarding')) !== 'fertig';
  if (!state.rundgangGeprueft && !istTest()) {
    state.rundgangGeprueft = true;
    const ve = await db.hole('meta', 'vollEinrichtung');
    const es = await db.hole('meta', 'einrichtungSchritt');
    if (ve == null) { await db.speichere('meta', 'gezeigt', 'vollEinrichtung'); setTimeout(() => starteRundgang(0), 0); }
    // Neu geladen mitten in der Einrichtung: dort weitermachen, wo man war (nicht nach bewusstem „Abbrechen“)
    else if (ve !== 'fertig' && es != null && !(await db.hole('meta', 'einrichtungPause'))) setTimeout(() => starteEinrichtung(es), 0);
  }
  if (!state.rundgangGeprueft) {
    state.rundgangGeprueft = true;
    const direkt = sessionStorage.getItem('bexeta-direkt-starten'); sessionStorage.removeItem('bexeta-direkt-starten');
    if (direkt && istTest()) setTimeout(richtigStarten, 0);
    else if (ersterStart && (await db.hole('meta', 'rundgang')) !== 'gesehen') setTimeout(() => (istTest() ? zeigeIntro((wahl) => (wahl === 'starten' ? richtigStarten() : starteRundgang(0))) : starteRundgang(0)), 0);
    else if (istTest() && new URLSearchParams(location.search).has('intro')) setTimeout(() => zeigeIntro(), 0);   // zum Ansehen: ?intro
    else { const es = await db.hole('meta', 'einrichtungSchritt'); if (es != null && (await db.hole('meta', 'onboarding')) === 'aktiv' && !(await db.hole('meta', 'einrichtungPause'))) setTimeout(() => starteEinrichtung(es), 0); }
  }
  let [name, query] = (location.hash.slice(1) || (ersterStart ? 'profil' : startseite())).split('?');
  if (name === 'kaufen') { name = startseite(); query = ''; history.replaceState(null, '', '#' + name); setTimeout(kaufDialog, 400); }
  navAnpassen();
  if (name !== 'rechnung-neu') state.kopplungen = null;   // gekoppelte Rechnung nur direkt im Anschluss
  const params = new URLSearchParams(query);
  state.route = name;
  const istAngebot = ['angebote', 'angebot', 'angebot-neu'].includes(name);
  $$('.tabs a').forEach((a) => a.classList.toggle('aktiv', a.dataset.tab === (name === 'rechnung-neu' || name === 'rechnung' ? 'rechnungen' : istAngebot ? 'angebote' : name) || (istAngebot && a.dataset.tab === 'rechnungen')));
  await (routen[name] || zeigeZeit)(params);
  if (state.assistentPause && state.assistentPause !== name) state.assistentPause = null;
  if (ASSISTENT[name] && !query && state.assistentPause !== name && !$('#rundgang') && await assistentModus()) starteAssistent(name);
  aktualisiereCoach();
  sicherungsHinweis(name);
  view.focus({ preventScroll: true });
}
window.addEventListener('hashchange', route);

// ================= ZEITERFASSUNG =================
// Kategorien halten Rechnungen übersichtlich – auch beim Handwerker mit Azubi, Anfahrt, Gerät und Material.
const KATEGORIEN = { arbeit: 'Arbeitszeit', fahrt: 'Fahrtkosten', geraet: 'Geräte & Miete', material: 'Material', waren: 'Waren & Produkte', sonstiges: 'Sonstiges' };
const KATEGORIE_REIHE = Object.keys(KATEGORIEN);
/** Kategorie eines Postens/einer Position – gespeichert oder sinnvoll geraten. */
const PERSONAL = /azubi|auszubild|gehilf|helfer|monteur|cutter|geselle|meister|mitarbeiter|assisten|kamera|techniker|praktikant|aushilfe|arbeiter|editor|person|lehrling|fachkraft/;
function kategorieVon(x) {
  const e = (x?.einheit || '').toLowerCase();
  const n = (x?.name || x?.bezeichnung || x?.beschreibung || '').toLowerCase();
  // Personal (Azubi, Monteur, Cutter …) und Stunden sind immer Arbeitszeit – nie „Sonstiges“
  if ((!x?.kategorie || x.kategorie === 'sonstiges') && (PERSONAL.test(n) || e === 'std.' || e === 'stunden')) return 'arbeit';
  if (x?.kategorie && KATEGORIEN[x.kategorie]) return x.kategorie;
  if (e === 'km' || /fahrt|anfahrt|kilometer/.test(n)) return 'fahrt';
  if (/miete|leih|gerät|geraet|equipment|maschine|schere|säge|werkzeug/.test(n)) return 'geraet';
  if (/material|verbrauch|rohr|kabel|ersatzteil|dichtung|schraube/.test(n)) return 'material';
  if (['std.', 'stunden', 'tag', 'tage'].includes(e)) return 'arbeit';
  // Verkaufte Dinge (Töpferware, Kuchen, Abzüge …) – Stückware ohne Material-Bezug
  if (/kuchen|torte|gebäck|brot|tasse|vase|teller|schale|keramik|ware|produkt|artikel|abzug|print|poster|buch|karte/.test(n) || ['stk.', 'stk', 'stück'].includes(e)) return 'waren';
  return 'sonstiges';
}
const WOCHENTAGE = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const wochentag = (d) => WOCHENTAGE[new Date(d + 'T12:00').getDay()];
/** Projekt rechnet 'stunde' oder 'tag' ab (alte Projekte: aus den Sätzen abgeleitet). */
/** Kunde eines Arbeitstags: am Tag selbst gewählt, sonst der feste Kunde des Projekts. */
const kundeVonEintrag = (z) => z.kundeId || projekt(z.projektId)?.kundeId || '';
const abrechnungVon = (p) => p?.abrechnung || (p?.stundensatz && !p?.tagessatz ? 'stunde' : 'tag');
/** Name der Hauptarbeit auf der Rechnung: Leistung aus der Liste, sonst Projektname. */
const hauptName = (p) => leistung(p?.leistungId)?.name || p?.name || 'Arbeit';
const satzVon = (p, art) => Number((art === 'stunden' ? p?.stundensatz : p?.tagessatz) || 0);
const STANDARD_ZEIT = { start: '08:00', ende: '16:30', pauseMin: 30 };
const zeitVon = (p) => ({ ...STANDARD_ZEIT, ...(p?.arbeitszeit || {}) });
/** Menge eines Postens – bei „gleiche Arbeitszeit“ = Stunden der Hauptarbeit. */
const postenMenge = (po, stunden) => {
  if (po.einheit === 'Std.' && po.gleicheZeit) return Number(stunden || 0);
  if (po.einheit === 'Std.' && po.start && po.ende) return stundenAus(po.start, po.ende, po.pauseMin);
  return num(po.menge);
};
const ausLeistung = (l) => ({ leistungId: l.id, bezeichnung: l.name, menge: 1, einheit: l.einheit, einzelpreis: l.einzelpreis, mwstSatz: l.mwstSatz ?? 19, kategorie: kategorieVon(l), gleicheZeit: l.einheit === 'Std.' });
/** Tagessumme netto in Cent (Hauptarbeit + Posten). */
function tagesSumme(z) {
  const p = projekt(z.projektId);
  const haupt = (z.art === 'stunden' ? z.stunden : z.tage) * satzVon(p, z.art);
  const extras = (z.posten || []).reduce((s, po) => s + postenMenge(po, z.stunden) * num(po.einzelpreis), 0);
  return Math.round((haupt + extras) * 100);
}
/** Neuer Tag für ein Projekt – mit Arbeitszeit und Posten aus der Projekt-Vorlage. */
function vorbelegung(p, datum) {
  const zeit = zeitVon(p);
  return { datum, projektId: p.id, kundeId: p.kundeId || '', art: abrechnungVon(p) === 'stunde' ? 'stunden' : 'tag', tage: 1, ...zeit,
    stunden: stundenAus(zeit.start, zeit.ende, zeit.pauseMin), beschreibung: '', abrechenbar: null, rechnungId: null,
    posten: (p.extras || []).map((po) => ({ ...po })) };
}

async function zeigeZeit(opt) {
  const m = state.monat || heute().slice(0, 7);
  state.monat = m;
  const [jahr, mon] = m.split('-').map(Number);
  const erster = new Date(jahr, mon - 1, 1);
  const start = new Date(erster); start.setDate(1 - ((erster.getDay() + 6) % 7));
  const tage = Array.from({ length: 42 }, (_, i) => { const d = new Date(start); d.setDate(start.getDate() + i); return iso(d); });
  const eintraege = await db.eintraegeImZeitraum(tage[0], tage[41]);
  const proTag = eintraege.reduce((a, z) => ((a[z.datum] ||= []).push(z), a), {});
  if (!state.gewaehlt.startsWith(m)) state.gewaehlt = heute().startsWith(m) ? heute() : `${m}-01`;

  if (state.aktivesProjekt && !projekt(state.aktivesProjekt)) state.aktivesProjekt = null;
  const aktiv = projekt(state.aktivesProjekt);
  const projekteListe = state.projekte.filter((p) => !p.archiviert);
  const offenAlle = (await db.alle('zeiteintraege')).filter((z) => !z.rechnungId && istAbrechenbar(z));
  // Abrechnungsmodus: Tage im Kalender antippen, die auf die Rechnung sollen
  const ab = state.abrechnen; // { ids: Set } oder null
  if (ab) state.aktivesProjekt = null;
  const kundeVon = kundeVonEintrag;
  const markiert = ab ? offenAlle.filter((z) => ab.ids.has(z.id)) : [];
  const abKunde = markiert.length ? kundeVon(markiert[0]) : null;
  const vorschau = ab ? positionenAusEintraegen(markiert, true) : [];
  const vorschauCent = vorschau.reduce((s, p) => s + Math.round(p.menge * p.einzelpreis * 100), 0);
  const scrollY = opt?.behalteScroll ? window.scrollY : 0;
  const neuZeichnen = () => zeigeZeit({ behalteScroll: true });

  const imMonat = eintraege.filter((z) => z.datum.startsWith(m));
  const zusammen = {};
  for (const z of imMonat) {
    const s = (zusammen[z.projektId] ||= { tage: 0, stunden: 0, offen: 0, cent: 0 });
    if (z.art === 'stunden') s.stunden += z.stunden; else s.tage += z.tage;
    s.cent += tagesSumme(z);
    if (!z.rechnungId && istAbrechenbar(z)) s.offen++;
  }
  const wochen = tage.slice(35).some((d) => d.startsWith(m)) ? 6 : 5;

  view.innerHTML = `
    <div class="kopf">
      <div class="monat-nav">
        <button class="icon-btn" data-nav="-1" aria-label="Voriger Monat">‹</button>
        <h1>${MONATE[mon - 1]} ${jahr}</h1>
        <button class="icon-btn" data-nav="1" aria-label="Nächster Monat">›</button>
      </div>
      <div class="aktionen">
        <button data-nav="0">Heute</button>
        <button class="primaer" id="neu-eintrag">+ <span class="nur-breit-i">Arbeitstag</span><span class="nur-schmal-i">Tag</span></button>
      </div>
    </div>
    <div class="zeit-layout"><div class="zeit-links">
    <div class="kalender">
      ${['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'].map((w) => `<div class="wt">${w}</div>`).join('')}
      ${tage.slice(0, wochen * 7).map((d) => {
        const liste = proTag[d] || [];
        const offenTag = liste.filter((z) => !z.rechnungId && istAbrechenbar(z));
        const abKlasse = ab ? (offenTag.some((z) => ab.ids.has(z.id)) ? 'markiert' : offenTag.length ? 'waehlbar' : 'gesperrt') : '';
        const we = (tage.indexOf(d) % 7) >= 5;
        return `<button class="tag ${d.startsWith(m) ? '' : 'fremd'} ${d === heute() ? 'heute' : ''} ${we ? 'we' : ''} ${abKlasse}" data-tag="${d}" aria-label="${datumDe(d)}, ${liste.length} Einträge">
          <span class="nr">${Number(d.slice(8))}</span>
          ${liste.slice(0, 3).map((z) => { const p = projekt(z.projektId); return `<span class="chip ${z.rechnungId ? 'abgerechnet' : ''}" style="${farbVars(p?.farbe)}">${esc(p?.name || '?')} ${z.art === 'stunden' ? zahl(z.stunden) + 'h' : (z.tage === 1 ? '' : '½')}${z.posten?.length ? ' +' + z.posten.length : ''}</span>`; }).join('')}
          ${liste.length > 3 ? `<span class="hinweis" style="font-size:.7rem">+${liste.length - 3}</span>` : ''}
        </button>`;
      }).join('')}
    </div>
    ${ab || aktiv ? '' : `<p class="hinweis kalender-tipp">${eintraege.length ? 'Tag antippen: <strong>eintragen, ändern oder löschen</strong>.' : 'Tippe auf den Tag, an dem du gearbeitet hast.'}</p>`}
    </div><div class="zeit-rechts">

    ${ab ? `
    <div class="karte" id="abrechnen-panel" style="margin-top:12px">
      <div class="kopf" style="margin-bottom:4px"><strong>E-Rechnung${abKunde !== null ? ` an ${esc(kunde(abKunde)?.name || 'Vorlage ohne Kunde')}` : ''}</strong>
        <button type="button" class="klein" id="ab-abbrechen">Abbrechen</button></div>
      ${markiert.length ? vorschau.map((p) => {
        const zs = markiert.filter((z) => p.ids.includes(z.id));
        const pr = projekt(zs[0].projektId);
        return `<div class="ab-pos">
          <div><span class="punkt" style="display:inline-block;vertical-align:-2px;background:${esc(pr?.farbe || '#888')}"></span> <strong>${esc(p.kurz)}</strong> <span class="hinweis">· ${esc(KATEGORIEN[p.kategorie])}</span></div>
          <div class="hinweis">Tage: ${tageListe(zs.map((z) => z.datum))}</div>
          <div class="ab-zeile"><span>${zahl(p.menge)} ${einheitLang(p.einheit, p.menge)} à ${p.einzelpreis ? geld(Math.round(p.einzelpreis * 100)) : '<span class="fehlt">Preis fehlt</span>'}</span>
            <strong class="betrag">${geld(Math.round(p.menge * p.einzelpreis * 100))}</strong></div>
        </div>`;
      }).join('') + `<div class="ab-zeile ab-summe"><span>Summe netto</span><span class="betrag">${geld(vorschauCent)}</span></div>
        <p class="hinweis">MwSt. wird im nächsten Schritt je nach Kunde berechnet.</p>
        ${(() => { const bs = [...new Set(markiert.map((z) => projekt(z.projektId)?.gekoppeltMit).filter((id) => projekt(id)))].map((id) => projekt(id).name);
          return bs.length ? `<p class="hinweis vorlage-kopplung">🔗 Danach machst du gleich die gekoppelte Rechnung fertig: ${bs.map((n) => `„${esc(n)}“`).join(', ')}</p>` : ''; })()}`
      : '<p class="hinweis">Tippe im Kalender die Tage an, die du abrechnen willst. Auswählbar sind nur Tage mit offenen Einträgen; schon abgerechnete sind durchgestrichen.</p>'}
      <button type="button" class="primaer" style="width:100%;margin-top:8px" id="ab-weiter" ${markiert.length ? '' : 'disabled'}>Weiter zur E-Rechnung →</button>
    </div>
    <div class="pinsel" role="status"><span><strong>${markiert.length}</strong> ${markiert.length === 1 ? 'Tag' : 'Tage'} · ${geld(vorschauCent)}</span>
      <button type="button" class="klein" id="ab-weiter2" ${markiert.length ? '' : 'disabled'}>Weiter</button></div>` : `
    <div class="karte" id="projekt-panel" style="margin-top:12px">
      <button type="button" class="primaer" style="width:100%" id="ab-start" ${offenAlle.length ? '' : 'disabled'}>E-Rechnung erstellen${offenAlle.length ? ` · ${offenAlle.length} ${offenAlle.length === 1 ? 'offener Tag' : 'offene Tage'}` : ''}</button>
      ${projekteListe.length ? `<details id="projekt-details" ${state.projekteZu ? '' : 'open'} style="margin-top:12px">
        <summary>Schnell eintragen <span class="hinweis">– Rechnungsvorlage antippen, dann mehrere Tage im Kalender</span></summary>
        ${projekteListe.map((p) => `<button type="button" class="pwahl ${p.id === state.aktivesProjekt ? 'an' : ''}" data-pw="${p.id}" style="--pfarbe:${esc(p.farbe)};${farbVars(p.farbe)}">
          <span class="punkt" style="background:${esc(p.farbe)}"></span>
          <span class="haupt"><strong>${esc(p.name)}${projekt(p.gekoppeltMit) ? `<span class="gekoppelt-plus" title="Erzeugt zusätzlich eine gekoppelte zweite Rechnung: ${esc(projekt(p.gekoppeltMit).name)}"> +</span>` : ''}</strong><br><span class="hinweis">${esc(kunde(p.kundeId)?.name || 'wechselnde Kunden')} · ${satzText(p)}</span></span>
          ${p.id === state.aktivesProjekt ? '<span class="badge">aktiv</span>' : ''}</button>`).join('')}
      </details>` : ''}
    </div>`}
    </div></div>
    ${aktiv ? `<div class="pinsel" role="status"><span class="punkt" style="background:${esc(aktiv.farbe)}"></span><span><strong>${esc(aktiv.name)}</strong>${state.pinselKunde && state.pinselKunde !== aktiv.kundeId ? ` · ${esc(kunde(state.pinselKunde)?.name || '')}` : ''} – Tage antippen</span><button type="button" class="klein" id="pinsel-aus">Fertig</button></div>` : ''}

    ${Object.keys(zusammen).length ? `<h2>${MONATE[mon - 1]} im Überblick</h2>
    <div class="karte"><table class="summe-tabelle"><thead><tr><th>Vorlage</th><th class="r">Tage</th><th class="r">Std.</th><th class="r">netto</th></tr></thead><tbody>
        ${Object.entries(zusammen).map(([pid, s]) => { const p = projekt(pid); return `<tr><td><span class="punkt" style="display:inline-block;vertical-align:-2px;background:${esc(p?.farbe || '#888')}"></span> ${esc(p?.name || '–')}${s.offen ? ` <span class="hinweis">(${s.offen} offen)</span>` : ''}</td><td class="r">${zahl(s.tage)}</td><td class="r">${zahl(s.stunden)}</td><td class="r betrag">${geld(s.cent)}</td></tr>`; }).join('')}
      </tbody></table></div>` : ''}`;

  $$('[data-nav]', view).forEach((b) => b.onclick = () => {
    const n = Number(b.dataset.nav);
    if (n === 0) { state.monat = heute().slice(0, 7); state.gewaehlt = heute(); }
    else { const d = new Date(jahr, mon - 1 + n, 1); state.monat = iso(d).slice(0, 7); }
    zeigeZeit();
  });
  $$('[data-tag]', view).forEach((b) => b.onclick = async () => {
    const d = b.dataset.tag;
    if (!d.startsWith(m)) state.monat = d.slice(0, 7);
    state.gewaehlt = d;
    if (ab) {
      // Abrechnungsmodus: alle offenen Einträge des Tages (eines Kunden) an-/abwählen
      const offenTag = (proTag[d] || []).filter((z) => !z.rechnungId && istAbrechenbar(z));
      if (!offenTag.length) return toast((proTag[d] || []).some((z) => z.rechnungId) ? 'Dieser Tag ist bereits abgerechnet.' : 'An diesem Tag gibt es nichts abzurechnen.');
      const ziel = abKunde ?? kundeVon(offenTag[0]);
      const passend = offenTag.filter((z) => kundeVon(z) === ziel);
      if (!passend.length) return toast('Dieser Tag gehört zu einem anderen Kunden. Eine E-Rechnung geht immer an einen Kunden.');
      if (passend.every((z) => ab.ids.has(z.id))) passend.forEach((z) => ab.ids.delete(z.id));
      else {
        passend.forEach((z) => ab.ids.add(z.id));
        if (passend.length < offenTag.length) toast('Andere Kunden an diesem Tag wurden nicht übernommen.');
      }
      return neuZeichnen();
    }
    if (aktiv) {
      // Schnell eintragen: Tag antippen = Tag mit der Projekt-Vorlage, nochmal antippen = wieder entfernen
      const pk = state.pinselKunde || aktiv.kundeId || '';
      const vorhanden = (proTag[d] || []).find((z) => z.projektId === aktiv.id && !z.rechnungId && kundeVonEintrag(z) === pk);
      if (vorhanden) { await db.loesche('zeiteintraege', vorhanden.id); toast(`${datumDe(d)} entfernt – nochmal antippen trägt ihn wieder ein.`); }
      else await db.speichere('zeiteintraege', { ...vorbelegung(aktiv, d), kundeId: pk });
      return neuZeichnen();
    }
    tagAntippen(d, proTag[d] || []);
  });
  $$('[data-pw]', view).forEach((b) => b.onclick = () => {
    const id = b.dataset.pw;
    if (state.aktivesProjekt === id) { state.aktivesProjekt = null; return neuZeichnen(); }
    const pp = projekt(id);
    if (pp.kundeId) { Object.assign(state, { aktivesProjekt: id, pinselKunde: pp.kundeId }); return neuZeichnen(); }
    pinselKundeDialog(pp, (kid) => { Object.assign(state, { aktivesProjekt: id, pinselKunde: kid, letzterEintragKunde: kid }); zeigeZeit({ behalteScroll: true }); });
  });
  $('#pinsel-aus')?.addEventListener('click', () => { state.aktivesProjekt = null; neuZeichnen(); });
  $('#projekt-details')?.addEventListener('toggle', (e) => { state.projekteZu = !e.target.open; });
  $('#ab-start')?.addEventListener('click', () => { state.abrechnen = { ids: new Set() }; neuZeichnen(); aktualisiereCoach(); });
  $('#ab-abbrechen')?.addEventListener('click', () => { state.abrechnen = null; neuZeichnen(); aktualisiereCoach(); });
  const weiter = () => {
    if (!markiert.length) return;
    if (!abKunde) return toast('Für diese Tage ist kein Kunde eingetragen – Tag antippen und einen Kunden wählen.');
    state.vorauswahl = { kundeId: abKunde, ids: markiert.map((z) => z.id) };
    state.abrechnen = null;
    location.hash = '#rechnung-neu';
  };
  $('#ab-weiter')?.addEventListener('click', weiter);
  $('#ab-weiter2')?.addEventListener('click', weiter);
  $('#neu-eintrag').onclick = () => tagAntippen(state.gewaehlt, proTag[state.gewaehlt] || [], true);
  if (scrollY) window.scrollTo(0, scrollY);
  aktualisiereCoach();
}

const satzText = (p) => {
  const art = abrechnungVon(p) === 'stunde' ? 'stunden' : 'tag';
  const s = satzVon(p, art);
  return s ? `${geld(Math.round(s * 100))}/${art === 'stunden' ? 'Std.' : 'Tag'}` : 'kein Preis';
};

/** Tag angetippt: fragt der Reihe nach ab, was noch fehlt (Kunde → Projekt → Arbeitstag). */
function tagAntippen(d, liste, immerNeu = false) {
  const aktiveProjekte = state.projekte.filter((p) => !p.archiviert);
  if (!state.kunden.length) {
    return kundeDialog({}, (k) => { if (k) projektDialog({ kundeId: k.id }, null, { datum: d, gefuehrt: true, kundeId: k.id }); }, { gefuehrt: true, datum: d });
  }
  if (!aktiveProjekte.length) return projektDialog({}, null, { datum: d, gefuehrt: true });
  if (liste.length && !immerNeu) return tagDialog(d, liste);
  eintragDialog({ datum: d });
}

function tagDialog(d, liste) {
  oeffneDialog(`
    <h2>${wochentag(d)}, ${datumDe(d)} <span class="hinweis">${liste.length} ${liste.length === 1 ? 'Eintrag' : 'Einträge'}</span></h2>
    <div class="tag-eintraege">${liste.map((z) => {
      const p = projekt(z.projektId);
      const zeit = z.art === 'stunden' ? `${z.start}–${z.ende} Uhr${z.pauseMin ? `, ${z.pauseMin} Min. Pause` : ''}` : (z.tage === 1 ? 'ganzer Tag' : 'halber Tag');
      return `<div class="tag-eintrag" data-id="${z.id}">
        <div class="tag-eintrag-kopf"><span class="punkt" style="background:${esc(p?.farbe || '#888')}"></span>
          <div class="haupt"><div class="titel ${z.rechnungId ? 'durch' : ''}">${esc(p?.name || 'Ohne Vorlage')}</div>
          <div class="unter">${esc(kunde(kundeVonEintrag(z))?.name || 'kein Kunde')} · ${zeit}</div>
          ${z.posten?.length ? `<div class="unter">+ ${z.posten.map((po) => esc(po.bezeichnung)).join(', ')}</div>` : ''}</div>
          <span class="betrag">${geld(tagesSumme(z))}</span></div>
        <div class="aktionen tag-eintrag-knoepfe">${z.rechnungId
          ? '<span class="badge">abgerechnet</span><button type="button" class="klein" data-aendern>Ansehen</button>'
          : '<button type="button" class="klein" data-aendern>✎ Ändern</button><button type="button" class="klein gefahr" data-loeschen>🗑 Löschen</button>'}</div>
      </div>`;
    }).join('')}</div>
    <div class="fuss"><button type="submit" value="abbrechen">Schließen</button><button type="submit" value="neu" class="primaer">+ Weiterer Eintrag</button></div>`, {
    onOpen(form) {
      $$('.tag-eintrag', form).forEach((el) => {
        const z = liste.find((x) => x.id === el.dataset.id);
        $('[data-aendern]', el).onclick = () => { dialog.close(); eintragDialog(z); };
        $('[data-loeschen]', el)?.addEventListener('click', async () => {
          if (!(await bestaetige(`„${projekt(z.projektId)?.name || 'Eintrag'}“ am ${datumDe(d)} löschen?`))) return;
          await db.loesche('zeiteintraege', z.id);
          dialog.close();
          toast('Eintrag gelöscht.');
          zeigeZeit({ behalteScroll: true });
        });
      });
    },
    onSubmit(daten, form, btn) { if (btn?.value === 'neu') setTimeout(() => eintragDialog({ datum: d }), 0); return true; },
  });
}

/** Schnell eintragen mit einer Vorlage für wechselnde Kunden: einmal fragen, für wen. */
function pinselKundeDialog(p, danach) {
  oeffneDialog(`
    <h2>Für wen trägst du „${esc(p.name)}“ ein?</h2>
    <p class="hinweis">Danach tippst du einfach die Tage im Kalender an.</p>
    ${auswahl('kundeId', 'Kunde *', [['', '— Kunde wählen —'], ...state.kunden.map((k) => [k.id, k.name]), ['__neu__', '＋ Neuer Kunde …']], state.letzterEintragKunde || '')}
    <div class="fuss"><button type="submit" value="abbrechen" formnovalidate>Abbrechen</button><button type="submit" class="primaer">Los – Tage antippen</button></div>`, {
    onOpen(form) {
      form.kundeId.onchange = () => { if (form.kundeId.value !== '__neu__') return; dialog.close(); kundeDialog({}, (k) => { if (k) danach(k.id); }); };
    },
    onSubmit(d) {
      if (!d.kundeId || d.kundeId === '__neu__') { toast('Bitte einen Kunden wählen.'); return false; }
      danach(d.kundeId);
      return true;
    },
  });
}

function stundenAus(start, ende, pauseMin) {
  if (!start || !ende) return 0;
  const [h1, m1] = start.split(':').map(Number); const [h2, m2] = ende.split(':').map(Number);
  let min = h2 * 60 + m2 - (h1 * 60 + m1);
  if (min < 0) min += 24 * 60; // über Mitternacht
  return Math.max(0, Math.round(((min - num(pauseMin)) / 60) * 100) / 100);
}

/**
 * Liste zusätzlicher Posten (Azubi, Anfahrt, Gerät, Material …) – im Arbeitstag und als Projekt-Vorlage.
 * Kein verschachtelter Dialog: neue Einträge lassen sich direkt "für die Liste merken".
 */
function postenEditor(box, liste, { stunden = () => 0, zeit = () => STANDARD_ZEIT, onChange = () => {}, gesperrt = false } = {}) {
  const katalog = () => KATEGORIE_REIHE.map((k) => [k, state.leistungen.filter((l) => kategorieVon(l) === k)]).filter(([, ls]) => ls.length);
  const summeText = (po) => geld(Math.round(postenMenge(po, stunden()) * num(po.einzelpreis) * 100));
  const dis = gesperrt ? 'disabled' : '';
  const einheitAuswahl = (po) => `<select data-p="einheit" ${dis}>${[...new Set([...state.einheiten, po.einheit])].filter(Boolean).map((e) => `<option ${e === po.einheit ? 'selected' : ''}>${esc(e)}</option>`).join('')}</select>`;
  const zeichne = () => {
    box.innerHTML = `${liste.map((po, i) => {
      const std = po.einheit === 'Std.';
      return `
      <div class="posten ${std ? 'posten-person' : ''}" data-i="${i}">
        <div class="posten-kopf">
          <input data-p="bezeichnung" data-pflicht value="${esc(po.bezeichnung)}" placeholder="${std ? 'z. B. Azubi, Monteur, Assistenz' : 'z. B. Anfahrt, Heckenschere, Kupferrohr'}" aria-label="Bezeichnung" ${dis}>
          ${gesperrt ? '' : '<button type="button" class="icon-btn gefahr" data-weg aria-label="Posten entfernen" title="Posten entfernen">🗑</button>'}
        </div>
        ${std ? `
        <label class="check klein-check"><input type="checkbox" data-p="gleicheZeit" ${po.gleicheZeit ? 'checked' : ''} ${dis}> gleiche Arbeitszeit wie oben</label>
        ${po.gleicheZeit ? '' : `<div class="reihe zeit-reihe">
          <div class="feld"><label>Von</label><input type="time" data-p="start" data-pflicht value="${esc(po.start || '')}" ${dis}></div>
          <div class="feld"><label>Bis</label><input type="time" data-p="ende" data-pflicht value="${esc(po.ende || '')}" ${dis}></div>
          <div class="feld"><label>Pause (Min.)</label><input data-p="pauseMin" value="${esc(po.pauseMin ?? 0)}" inputmode="numeric" ${dis}></div></div>`}
        <div class="posten-zahlen">
          <div><label>Stunden</label><div class="posten-anzeige" data-anzeige="menge">${zahl(postenMenge(po, stunden()))} Std.</div></div>
          <div><label>Einheit</label>${einheitAuswahl(po)}</div>
          <div><label>Stundenlohn € <span class="pflicht-tag">Pflicht</span></label><input data-p="einzelpreis" data-pflicht value="${po.einzelpreis ? zahl(po.einzelpreis) : ''}" inputmode="decimal" placeholder="z. B. 28" ${dis}></div>
          <div class="r"><label>Summe</label><div class="betrag posten-summe">${summeText(po)}</div></div>
        </div>` : `
        <div class="posten-zahlen">
          <div><label>Menge</label><input data-p="menge" value="${zahl(postenMenge(po, stunden()))}" inputmode="decimal" ${dis}></div>
          <div><label>Einheit</label>${einheitAuswahl(po)}</div>
          <div><label>Preis € <span class="pflicht-tag">Pflicht</span></label><input data-p="einzelpreis" data-pflicht value="${po.einzelpreis ? zahl(po.einzelpreis) : ''}" inputmode="decimal" placeholder="0,00" ${dis}></div>
          <div class="r"><label>Summe</label><div class="betrag posten-summe">${summeText(po)}</div></div>
        </div>`}
        <div class="posten-fuss">
          <select data-p="kategorie" class="kat-wahl" aria-label="Kategorie" ${dis}>${KATEGORIE_REIHE.map((k) => `<option value="${k}" ${k === kategorieVon(po) ? 'selected' : ''}>${KATEGORIEN[k]}</option>`).join('')}</select>
          ${!gesperrt && !po.leistungId ? `<button type="button" class="link-btn" data-merken ${po.bezeichnung.trim() ? '' : 'hidden'}>☆ für die Liste merken</button>` : ''}
        </div>
      </div>`;
    }).join('')}
      ${gesperrt ? '' : `<select data-neu class="posten-neu" aria-label="Posten hinzufügen"><option value="">＋ Posten hinzufügen …</option>
        ${katalog().map(([k, ls]) => `<optgroup label="${KATEGORIEN[k]}">${ls.map((l) => `<option value="${l.id}">${esc(l.name)} – ${geld(Math.round(l.einzelpreis * 100))}/${esc(l.einheit)}</option>`).join('')}</optgroup>`).join('')}
        <optgroup label="Neu"><option value="__person__">Person nach Stunden (Azubi, Monteur …)</option><option value="__frei__">Sonstiges frei eingeben (Anfahrt, Material …)</option></optgroup></select>`}`;

    $$('.posten', box).forEach((el) => {
      const po = liste[Number(el.dataset.i)];
      const aktualisiere = () => {
        $('.posten-summe', el).textContent = summeText(po);
        const anz = $('[data-anzeige=menge]', el);
        if (anz) anz.textContent = `${zahl(postenMenge(po, stunden()))} Std.`;
        const merk = $('[data-merken]', el);
        if (merk) merk.hidden = !po.bezeichnung.trim();
      };
      $$('[data-p]', el).forEach((inp) => {
        const ereignis = inp.type === 'checkbox' || inp.tagName === 'SELECT' ? 'change' : 'input';
        inp.addEventListener(ereignis, () => {
          const k = inp.dataset.p;
          po[k] = inp.type === 'checkbox' ? inp.checked : inp.value;
          if (k === 'einheit' && po.einheit === 'Std.' && po.gleicheZeit === undefined) po.gleicheZeit = true;
          if (k === 'gleicheZeit' && !po.gleicheZeit && !po.start) Object.assign(po, { ...zeit() }); // eigene Zeit: mit der Hauptzeit vorbelegen
          if (k === 'einheit' || k === 'gleicheZeit') { zeichne(); return onChange(); }
          aktualisiere();
          onChange();
        });
      });
      $('[data-weg]', el)?.addEventListener('click', () => { liste.splice(Number(el.dataset.i), 1); zeichne(); onChange(); });
      $('[data-merken]', el)?.addEventListener('click', async () => {
        const l = await db.speichere('leistungen', { angelegtAm: new Date().toISOString(), name: po.bezeichnung.trim(), einheit: po.einheit,
          einzelpreis: num(po.einzelpreis), mwstSatz: po.mwstSatz ?? 19, kategorie: kategorieVon(po) });
        await ladeStammdaten();
        po.leistungId = l.id;
        toast(`„${l.name}“ steht jetzt in deiner Positionen-Liste.`);
        zeichne();
      });
    });
    $('[data-neu]', box)?.addEventListener('change', (e) => {
      const v = e.target.value;
      if (v === '__person__') liste.push({ bezeichnung: '', einheit: 'Std.', gleicheZeit: true, menge: 0, einzelpreis: 0, mwstSatz: 19, kategorie: 'arbeit' });
      else if (v === '__frei__') liste.push({ bezeichnung: '', menge: 1, einheit: 'Stk.', einzelpreis: 0, mwstSatz: 19, kategorie: 'sonstiges' });
      else { const l = leistung(v); if (!l) return; liste.push(ausLeistung(l)); }
      zeichne(); onChange();
      if (v.startsWith('__')) $$('[data-p=bezeichnung]', box).at(-1)?.focus();
    });
  };
  zeichne();
  return { zeichne };
}

/** Arbeitstag erfassen: Hauptarbeit (Uhrzeit + Pause oder Tag) plus beliebige Posten. */
function eintragDialog(z, opt = {}) {
  const aktiveProjekte = state.projekte.filter((p) => !p.archiviert || p.id === z.projektId);
  if (!aktiveProjekte.length) return projektDialog({}, null, { datum: z.datum || heute(), gefuehrt: true });
  const neu = !z.id;
  if (neu && !opt.entwurf) {
    const p0 = projekt(z.projektId) || projekt(state.letztesProjekt) || aktiveProjekte[0];
    const gewuenschterKunde = z.kundeId;
    z = vorbelegung(p0.archiviert ? aktiveProjekte[0] : p0, z.datum || heute());
    if (!z.kundeId) z.kundeId = gewuenschterKunde || state.letzterEintragKunde || '';
  } else z = { ...z, posten: (z.posten || []).map((po) => ({ ...po })) };
  const p = projekt(z.projektId);
  const gesperrt = z.rechnungId ? 'disabled' : '';
  const posten = z.posten;
  oeffneDialog(`
    <h2>${neu ? 'Arbeitstag eintragen' : 'Arbeitstag'} <span class="hinweis">${wochentag(z.datum)}, ${datumDe(z.datum)}</span></h2>
    ${z.rechnungId ? '<p class="warnung">Dieser Tag ist bereits abgerechnet und kann nicht mehr geändert werden.</p>' : ''}
    <div class="feld"><label>Rechnungsvorlage</label>
      <div class="vorlagen-wahl" role="radiogroup" aria-label="Rechnungsvorlage">
        ${aktiveProjekte.map((x) => `<button type="button" class="vwahl ${x.id === z.projektId ? 'an' : ''}" data-vorlage="${x.id}" ${gesperrt} role="radio" aria-checked="${x.id === z.projektId}">
          <span class="punkt" style="background:${esc(x.farbe || '#888')}"></span><span>${esc(x.name)}<small>${esc(kunde(x.kundeId)?.name || 'wechselnde Kunden')}</small></span></button>`).join('')}
        ${gesperrt ? '' : '<button type="button" class="vwahl neu" data-vorlage="__neu__">＋ Neue Vorlage</button>'}
      </div>
      <select name="projektId" hidden>${[...aktiveProjekte.map((x) => x.id), '__neu__'].map((v) => `<option value="${v}" ${v === z.projektId ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
    ${auswahl('kundeId', 'Kunde *', [['', '— Kunde wählen —'], ...state.kunden.map((k) => [k.id, k.name]), ...(gesperrt ? [] : [['__neu__', '＋ Neuer Kunde …']])], kundeVonEintrag(z), gesperrt)}
    <input type="hidden" name="datum" value="${esc(z.datum)}">
    <div class="haupt-karte">
      <div class="haupt-titel"><strong>${esc(hauptName(p))}</strong>
        <div class="segment" role="radiogroup"><button type="button" data-art="stunden" ${gesperrt}>Nach Stunden</button><button type="button" data-art="tag" ${gesperrt}>Nach Tagen</button></div></div>
      <input type="hidden" name="art" value="${z.art}">
      <div data-bereich="stunden" class="reihe zeit-reihe">
        ${feld('start', 'Von *', z.start || STANDARD_ZEIT.start, `type="time" ${gesperrt}`)}
        ${feld('ende', 'Bis *', z.ende || STANDARD_ZEIT.ende, `type="time" ${gesperrt}`)}
        ${feld('pauseMin', 'Pause (Min.)', z.pauseMin ?? 0, `inputmode="numeric" ${gesperrt}`)}
      </div>
      <div data-bereich="tag">${auswahl('tage', 'Umfang', [[1, 'Ganzer Tag'], [0.5, 'Halber Tag']], z.tage || 1, gesperrt)}</div>
      <div class="reihe">${feld('satz', '<span id="satz-label">Preis pro Stunde</span> (€ netto) *', '', `inputmode="decimal" placeholder="z. B. 45" ${gesperrt}`)}<p class="hinweis satz-hinweis">gilt für die ganze Vorlage</p></div>
      <p class="rechnung-zeile" id="haupt-rechnung"></p>
    </div>
    <h3 class="dialog-h3">Was kommt dazu? <span class="hinweis">Azubi mit eigenem Stundenlohn, Anfahrt, Gerät, Material … (optional)</span></h3>
    <div id="posten-box"></div>
    ${feld('beschreibung', 'Notiz / Tätigkeit (optional, steht auf der E-Rechnung)', z.beschreibung || '', `placeholder="z. B. Hecke geschnitten, Bad-Armatur getauscht" ${gesperrt}`)}
    <details class="mehr"><summary>Mehr</summary>
      <label class="check"><input type="checkbox" name="abrechenbar" ${istAbrechenbar(z) ? 'checked' : ''} ${gesperrt}> Abrechenbar (sonst nur zur eigenen Zeiterfassung)</label></details>
    <div class="tagessumme"><span>Tagessumme netto</span><strong class="betrag" id="tagessumme"></strong></div>
    <div class="fuss">
      ${!neu && !z.rechnungId ? '<button type="submit" value="loeschen" class="gefahr" formnovalidate>Löschen</button>' : '<span></span>'}
      <div class="aktionen"><button type="submit" value="abbrechen" formnovalidate>${z.rechnungId ? 'Schließen' : 'Abbrechen'}</button>${z.rechnungId ? '' : '<button type="submit" value="speichern" class="primaer">Speichern</button>'}</div>
    </div>`, {
    onOpen(form) {
      const stunden = () => stundenAus(form.start.value, form.ende.value, form.pauseMin.value);
      const menge = () => (form.art.value === 'stunden' ? stunden() : num(form.tage.value));
      const editor = postenEditor($('#posten-box', form), posten, { stunden, zeit: () => ({ start: form.start.value, ende: form.ende.value, pauseMin: form.pauseMin.value }), onChange: () => rechne(), gesperrt: !!gesperrt });
      const rechne = () => {
        const art = form.art.value;
        const satz = num(form.satz.value);
        const einheit = art === 'stunden' ? 'Std.' : einheitLang('Tag', menge());
        $('#haupt-rechnung', form).innerHTML = satz
          ? `${zahl(menge())} ${einheit} × ${geld(Math.round(satz * 100))} = <strong>${geld(Math.round(menge() * satz * 100))}</strong>`
          : `${zahl(menge())} ${einheit} – <span class="fehlt">Preis fehlt</span>`;
        const extras = posten.reduce((s, po) => s + postenMenge(po, stunden()) * num(po.einzelpreis), 0);
        $('#tagessumme', form).textContent = geld(Math.round((menge() * satz + extras) * 100));
      };
      const setArt = (art) => {
        form.art.value = art;
        $$('[data-art]', form).forEach((b) => b.classList.toggle('an', b.dataset.art === art));
        $$('[data-bereich]', form).forEach((d) => d.hidden = d.dataset.bereich !== art);
        $('#satz-label', form).textContent = art === 'stunden' ? 'Preis pro Stunde' : 'Preis pro Tag';
        const s = satzVon(projekt(form.projektId.value), art);
        form.satz.value = s ? zahl(s) : '';
        rechne();
      };
      $$('[data-art]', form).forEach((b) => b.onclick = () => setArt(b.dataset.art));
      $$('[data-vorlage]', form).forEach((b) => b.onclick = () => {
        form.projektId.value = b.dataset.vorlage;
        $$('[data-vorlage]', form).forEach((x) => { x.classList.toggle('an', x === b); x.setAttribute('aria-checked', x === b); });
        form.projektId.dispatchEvent(new Event('change'));
      });
      ['start', 'ende', 'pauseMin', 'tage', 'satz'].forEach((n) => form[n].addEventListener(n === 'tage' ? 'change' : 'input', () => { editor.zeichne(); rechne(); }));
      // aktueller Stand, damit nach "＋ Neuer Kunde" nichts verloren geht
      const entwurf = () => ({ ...z, datum: form.datum.value, projektId: form.projektId.value === '__neu__' ? z.projektId : form.projektId.value,
        kundeId: form.kundeId.value === '__neu__' ? (z.kundeId || '') : form.kundeId.value, art: form.art.value, start: form.start.value, ende: form.ende.value,
        pauseMin: num(form.pauseMin.value), tage: num(form.tage.value), beschreibung: form.beschreibung.value, posten });
      form.kundeId.addEventListener('change', () => {
        if (form.kundeId.value !== '__neu__') return;
        const e = entwurf();
        dialog.close();
        kundeDialog({}, (k) => eintragDialog({ ...e, kundeId: k ? k.id : e.kundeId }, { entwurf: true }));
      });
      form.projektId.addEventListener('change', () => {
        const v = form.projektId.value;
        if (v === '__neu__') { dialog.close(); return projektDialog({}, null, { datum: form.datum.value || z.datum, kundeId: form.kundeId.value }); }
        const fest = projekt(v)?.kundeId;
        if (neu) { dialog.close(); return eintragDialog({ datum: form.datum.value, projektId: v, kundeId: fest || form.kundeId.value }); } // Vorlage des Projekts laden
        if (fest) form.kundeId.value = fest;
        setArt(form.art.value);
      });
      setArt(z.art);
    },
    async onSubmit(d, form, btn) {
      if (z.rechnungId) return true;
      if (btn?.value === 'loeschen') {
        if (!(await bestaetige('Diesen Arbeitstag löschen?'))) return false;
        await db.loesche('zeiteintraege', z.id);
        return zeigeZeit({ behalteScroll: true });
      }
      if (!d.datum) { toast('Bitte Datum angeben.'); return false; }
      if (form.abrechenbar.checked && (!d.kundeId || d.kundeId === '__neu__')) { toast('Bitte einen Kunden wählen – an ihn geht später die E-Rechnung.'); return false; }
      const pr = projekt(d.projektId);
      const std = d.art === 'stunden';
      const stunden = std ? stundenAus(d.start, d.ende, d.pauseMin) : 0;
      if (std && !stunden) { toast('Von/Bis prüfen – das ergibt 0 Stunden.'); return false; }
      const erster = !(await db.alle('zeiteintraege')).length;
      await db.speichere('zeiteintraege', {
        id: z.id, datum: d.datum, projektId: d.projektId, kundeId: d.kundeId === '__neu__' ? '' : d.kundeId, art: d.art, beschreibung: d.beschreibung.trim(),
        abrechenbar: form.abrechenbar.checked === (pr?.abrechenbar !== false) ? null : form.abrechenbar.checked, rechnungId: null,
        ...(std ? { start: d.start, ende: d.ende, pauseMin: num(d.pauseMin), stunden, tage: 0 } : { tage: num(d.tage), stunden: 0 }),
        posten: posten.filter((po) => po.bezeichnung.trim() || num(po.einzelpreis))
          .map((po) => ({ ...po, bezeichnung: po.bezeichnung.trim(), menge: postenMenge(po, stunden), einzelpreis: num(po.einzelpreis), kategorie: kategorieVon(po) })),
      });
      // Preis gilt fürs Projekt
      const satz = num(d.satz);
      if (satz && satz !== satzVon(pr, d.art)) await db.speichere('projekte', { ...pr, [std ? 'stundensatz' : 'tagessatz']: satz });
      state.letztesProjekt = d.projektId; state.letzterEintragKunde = d.kundeId;
      state.gewaehlt = d.datum; state.monat = d.datum.slice(0, 7);
      await ladeStammdaten();
      if (erster) toast('Klasse – dein erster Arbeitstag ist eingetragen! ✨');
      if (location.hash.startsWith('#zeit') || !location.hash) zeigeZeit({ behalteScroll: true }); else location.hash = '#zeit';
    },
  });
}

// ================= KUNDEN =================
async function zeigeKunden() {
  view.innerHTML = `
    <div class="kopf"><button class="primaer" id="neu">+ Kunde</button><h1>Kunden</h1></div>
    <div class="karte">${state.kunden.length ? `<ul class="liste">${state.kunden.map((k) => {
      const pr = state.projekte.filter((p) => p.kundeId === k.id && !p.archiviert);
      return `<li class="klickbar" data-id="${k.id}"><div class="haupt"><div class="titel">${esc(k.name)}</div>
      <div class="unter">${esc([k.plz, k.ort].filter(Boolean).join(' '))}${k.land && k.land !== 'DE' ? ' · ' + esc(LAENDER[k.land] || k.land) : ''}${k.ustId ? ' · ' + esc(k.ustId) : ''}${pr.length ? ' · Vorlagen: ' + pr.map((p) => esc(p.name)).join(', ') : ''}</div></div>
      <span class="badge">${esc(STEUERARTEN[steuerartVorschlag(state.profil, k)].label)}</span></li>`;
    }).join('')}</ul>`
      : '<div class="leer">Noch keine Kunden.<br>Am einfachsten: im Kalender auf einen Arbeitstag tippen – die App fragt dann nach dem Kunden.</div>'}</div>`;
  $('#neu').onclick = () => kundeDialog({});
  $$('[data-id]', view).forEach((li) => li.onclick = () => kundeDialog(kunde(li.dataset.id)));
}

/**
 * Kunde anlegen/bearbeiten. danach(kunde | null) nach Speichern bzw. Abbrechen,
 * wenn der Dialog aus einer anderen Maske kommt. ctx.gefuehrt: freundliche Einleitung beim ersten Mal.
 */
function kundeDialog(k, danach, ctx = {}) {
  const neu = !k.id;
  const naechsteNr = `K-${String(state.kunden.length + 1).padStart(4, '0')}`;
  const projekteK = neu ? [] : state.projekte.filter((p) => p.kundeId === k.id);
  const mehrOffen = (k.land && k.land !== 'DE') || k.ustId || k.leitwegId;
  oeffneDialog(`
    ${ctx.gefuehrt ? `<p class="fuehrung">Du willst den <strong>${wochentag(ctx.datum)}, ${datumDe(ctx.datum)}</strong> eintragen. Zuerst: <strong>Für wen hast du gearbeitet?</strong></p>` : ''}
    <h2>${neu ? 'Neuer Kunde' : 'Kunde bearbeiten'}</h2>
    ${feld('name', 'Name oder Firma *', k.name, 'required autocomplete="organization" placeholder="z. B. Familie Meier, Studio XY GmbH"')}
    ${feld('strasse', 'Straße und Hausnummer', k.strasse, 'autocomplete="street-address"')}
    <div class="reihe">${feld('plz', 'PLZ', k.plz, 'autocomplete="postal-code" inputmode="numeric"')}${feld('ort', 'Ort', k.ort)}</div>
    <details class="mehr" ${mehrOffen ? 'open' : ''}><summary>Weitere Angaben <span class="hinweis">Ausland, USt-IdNr., E-Mail, Leitweg-ID …</span></summary>
      ${auswahl('land', 'Land', landOptionen, k.land || 'DE')}
      <div class="reihe">${feld('ustId', 'USt-IdNr. (falls Firma)', k.ustId, 'placeholder="z. B. ATU12345678"')}${feld('steuernummer', 'Steuernummer', k.steuernummer)}</div>
      <div class="reihe">${feld('email', 'E-Mail', k.email, 'type="email"')}${feld('kundennummer', 'Kundennr. (optional)', k.kundennummer ?? (neu ? naechsteNr : ''))}</div>
      ${feld('leitwegId', 'Leitweg-ID <span class="hinweis">(nur bei Behörden – für die XRechnung)</span>', k.leitwegId, 'placeholder="z. B. 05315-12345-12" autocomplete="off"')}
      <p class="hinweis" id="steuer-hinweis"></p>
    </details>
    ${neu || danach ? '' : `
      <h3 class="dialog-h3">Rechnungsvorlagen</h3>
      ${projekteK.length ? `<ul class="liste kompakt">${projekteK.map((p) => `<li><span class="punkt" style="background:${esc(p.farbe)}"></span><div class="haupt">${esc(p.name)}${p.archiviert ? ' <span class="hinweis">(archiviert)</span>' : ''}</div><span class="hinweis">${satzText(p)}</span></li>`).join('')}</ul>` : '<p class="hinweis">Noch keine Rechnungsvorlagen.</p>'}
      <div class="aktionen"><button type="submit" value="projekt" class="klein">+ Vorlage für diesen Kunden</button><button type="submit" value="rechnung" class="klein">E-Rechnung für diesen Kunden</button></div>`}
    <div class="fuss">${neu ? '<span></span>' : '<button type="submit" value="loeschen" class="gefahr" formnovalidate>Löschen</button>'}
      <div class="aktionen"><button type="submit" value="abbrechen" formnovalidate>Abbrechen</button><button type="submit" class="primaer">${ctx.gefuehrt ? 'Weiter →' : 'Speichern'}</button></div></div>`, {
    onOpen(form) {
      const upd = () => $('#steuer-hinweis', form).textContent = `Steuerart auf E-Rechnungen: ${STEUERARTEN[steuerartVorschlag(state.profil, { land: form.land.value, ustId: form.ustId.value })].label}`;
      form.land.onchange = upd; form.ustId.oninput = upd; upd();
      if (neu) setTimeout(() => form.name.focus(), 50);
    },
    onCancel: () => danach?.(null),
    async onSubmit(d, form, btn) {
      if (btn?.value === 'loeschen') {
        if (state.projekte.some((p) => p.kundeId === k.id)) { toast('Kunde hängt noch an Rechnungsvorlagen – bitte zuerst umhängen.'); return false; }
        if ((await db.alle('zeiteintraege')).some((z) => z.kundeId === k.id)) { toast('Für diesen Kunden gibt es Arbeitstage – er kann nicht gelöscht werden.'); return false; }
        if (!(await bestaetige(`Kunde „${k.name}“ löschen?`))) return false;
        await db.loesche('kunden', k.id);
        return route();
      }
      if (!d.name.trim()) { toast('Bitte einen Namen eingeben.'); return false; }
      const gespeichert = await db.speichere('kunden', { angelegtAm: new Date().toISOString(), ...k,
        ...Object.fromEntries(Object.entries(d).map(([a, b]) => [a, b.trim()])), ustId: d.ustId.replace(/\s/g, '').toUpperCase() });
      await ladeStammdaten();
      if (btn?.value === 'projekt') { setTimeout(() => projektDialog({ kundeId: gespeichert.id }), 0); return true; }
      if (btn?.value === 'rechnung') { location.hash = `#rechnung-neu?kunde=${gespeichert.id}`; return true; }
      if (ctx.gefuehrt) toast('Super! 👍 Jetzt noch, was du gemacht hast.');
      if (danach) { setTimeout(() => danach(gespeichert), 0); return true; }
      route();
    },
  });
}

// ================= PROJEKTE =================
async function zeigeProjekte() {
  const aktiv = state.projekte.filter((p) => !p.archiviert);
  const archiv = state.projekte.filter((p) => p.archiviert);
  const offen = (await db.alle('zeiteintraege')).filter((z) => !z.rechnungId && istAbrechenbar(z));
  const gf = (p) => (gewerbeAktiv() ? ` · ${esc(geschaeftLabel(p.geschaeft))}` : '');
  const karte = (p) => {
    const pos = vorlagePositionen(p);
    const netto = pos.reduce((a, x) => a + Math.round(x.menge * x.einzelpreis * 100), 0);
    const nOffen = offen.filter((z) => z.projektId === p.id).length;
    const partner = state.projekte.filter((x) => x.gekoppeltMit === p.id && x.id !== p.id);
    const std = abrechnungVon(p) === 'stunde' ? stundenAus(zeitVon(p).start, zeitVon(p).ende, zeitVon(p).pauseMin) : 0;
    return `<div class="vorlage-karte" style="--f:${esc(p.farbe)}">
      <button type="button" class="vorlage-haupt" data-id="${p.id}">
        <span class="vorlage-name"><span class="punkt" style="background:${esc(p.farbe)}"></span>${esc(p.name)}${p.abrechenbar === false ? ' <span class="badge storniert" style="text-decoration:none">intern</span>' : ''}</span>
        <span class="vorlage-unter">${esc(kunde(p.kundeId)?.name || 'wechselnde Kunden')}${gf(p)}</span>
        ${projekt(p.gekoppeltMit) ? `<span class="vorlage-unter vorlage-kopplung">🔗 + ${esc(projekt(p.gekoppeltMit).name)}</span>` : ''}
        ${partner.length ? `<span class="vorlage-unter hinweis">🔗 zweite Rechnung zu ${partner.map((x) => esc(x.name)).join(', ')}</span>` : ''}
        <span class="vorlage-unter">${pos.length} Position${pos.length === 1 ? '' : 'en'} · <b>${geld(netto)}</b> netto je Tag${std ? ` (${zahl(std)} Std.)` : ''}</span>
      </button>
      <div class="vorlage-fuss"><button type="button" class="primaer klein" data-rechnung="${p.id}">Rechnung daraus</button>
        ${nOffen ? `<a class="link vorlage-offen" href="#zeit">${nOffen} offene${nOffen === 1 ? 'r' : ''} Tag${nOffen === 1 ? '' : 'e'} →</a>` : ''}</div>
    </div>`;
  };
  view.innerHTML = `
    <div class="kopf vorlagen-kopf"><div><h1>Rechnungsvorlagen</h1><p class="hinweis" style="margin:4px 0 0">Was du immer wieder zusammen abrechnest – Kunde, Geschäft und Positionen. Daraus entsteht die Rechnung mit einem Klick oder über den <a class="link" href="#zeit">Kalender</a>.</p></div><button class="primaer akzent" id="neu">+ Neue Vorlage</button></div>
    ${aktiv.length ? `<div class="vorlagen-raster">${aktiv.map(karte).join('')}</div>`
      : '<div class="karte leer">Noch keine Rechnungsvorlagen.<br>Zum Beispiel „Editor“: Tagessatz pro Drehtag – gekoppelt mit „Schnittplatz“. Dann im Kalender nur noch die Tage antippen.<br><br><button class="primaer" id="neu2">Erste Vorlage anlegen</button></div>'}
    ${archiv.length ? `<h2>Archiviert</h2><div class="karte"><ul class="liste">${archiv.map((p) => `<li class="klickbar" data-id="${p.id}"><span class="punkt" style="background:${esc(p.farbe)}"></span><div class="haupt"><div class="titel">${esc(p.name)}</div><div class="unter">${esc(kunde(p.kundeId)?.name || 'wechselnde Kunden')}</div></div></li>`).join('')}</ul></div>` : ''}`;
  $('#neu').onclick = () => projektDialog({});
  $('#neu2')?.addEventListener('click', () => projektDialog({}));
  $$('[data-id]', view).forEach((el) => el.onclick = () => projektDialog(projekt(el.dataset.id)));
  $$('[data-rechnung]', view).forEach((b) => b.onclick = () => rechnungAusVorlage(projekt(b.dataset.rechnung)));
}

/** Ein virtueller Arbeitstag einer Vorlage (heute) – daraus entstehen Positionen und Kopplung wie im Kalender. */
const vorlageTag = (p) => ({ ...vorbelegung(p, heute()), id: `vorlage-${p.id}` });
const vorlagePositionen = (p) => positionenAusEintraegen([vorlageTag(p)], true).map(({ ids, ...x }) => ({ ...x, beschreibung: x.beschreibung.replace(/ – [^–]*$/, '') }));
/** „Rechnung daraus“: neue E-Rechnung mit den Positionen der Vorlage (1 Tag); die gekoppelte Vorlage folgt danach. */
function rechnungAusVorlage(p) {
  if (!p) return;
  state.vorlage = { typ: 'ausVorlage', vorlageId: p.id, name: p.name, kundeId: p.kundeId || '', geschaeft: p.geschaeft || null,
    projektName: p.name, leistungsmonat: heute().slice(0, 7), positionen: vorlagePositionen(p) };
  if (location.hash === '#rechnung-neu') route(); else location.hash = '#rechnung-neu';
}

/** Zuletzt angelegter Kunde (Vorgabe für neue Projekte); bei nur einem Kunden dieser. */
function letzterKundeId() {
  if (state.kunden.length === 1) return state.kunden[0].id;
  return state.kunden.filter((k) => k.angelegtAm).sort((a, b) => b.angelegtAm.localeCompare(a.angelegtAm))[0]?.id || '';
}
const leistungOptionen = () => state.leistungen.map((l) => [l.id, `${l.name} (${geld(Math.round(l.einzelpreis * 100))}/${l.einheit})`]);

/**
 * Projekt anlegen/bearbeiten. ctx.datum: der erste Arbeitstag wird gleich mit eingetragen
 * (Uhrzeit + Pause direkt hier). Die Projekt-Vorlage legt fest, was jeden Tag dazukommt.
 */
function projektDialog(p, danach, ctx = {}) {
  const neu = !p.id;
  const datum = neu ? ctx.datum : null;
  const farbe = p.farbe || FARBEN[state.projekte.length % FARBEN.length];
  const kundeVorgabe = p.kundeId ?? (neu ? letzterKundeId() : '');
  const art0 = abrechnungVon(p);
  const zeit = zeitVon(p);
  const extras = (p.extras || []).map((po) => ({ ...po }));
  oeffneDialog(`
    ${ctx.gefuehrt ? `<p class="fuehrung">${datum ? `Für <strong>${wochentag(datum)}, ${datumDe(datum)}</strong>: ` : ''}<strong>Was hast du gemacht – und wie rechnest du ab?</strong></p>` : ''}
    <h2>${neu ? 'Neue Rechnungsvorlage' : 'Rechnungsvorlage bearbeiten'}</h2>
    <p class="hinweis" style="margin-top:-6px">Tipp: Für Kunden, die nur einmal kommen, eine Vorlage mit <strong>„wechselnde Kunden“</strong> anlegen (z. B. „Sanitär-Einsatz“) – den Kunden wählst du dann beim Eintragen.</p>
    ${feld('name', 'Name der Vorlage *', p.name, 'required placeholder="z. B. Gartenpflege Meier, Bad-Sanierung, Doku Alpen"')}
    ${auswahl('kundeId', 'Kunde', [['', '— wechselnde Kunden (beim Eintragen wählen) —'], ...state.kunden.map((k) => [k.id, k.name]), ['__neu__', '＋ Neuer Kunde …']], kundeVorgabe)}
    <div class="feld"><label>Wie rechnest du deine Arbeit ab?</label>
      <div class="segment"><button type="button" data-abr="stunde">pro Stunde</button><button type="button" data-abr="tag">pro Tag</button></div>
      <input type="hidden" name="abrechnung" value="${art0}"></div>
    <div class="reihe">
      ${feld('satz', '<span id="satz-label">Preis pro Stunde</span> (€ netto) *', '', 'inputmode="decimal" placeholder="z. B. 45"')}
      ${auswahl('leistungId', 'Position 01', [['', 'Name wie Vorlage'], ...leistungOptionen()], p.leistungId)}
    </div>
    ${datum ? `<div class="haupt-karte"><strong>Gearbeitet am ${wochentag(datum)}, ${datumDe(datum)}</strong>
        <div data-abr-bereich="stunde" class="reihe zeit-reihe">${feld('start', 'Von', zeit.start, 'type="time"')}${feld('ende', 'Bis', zeit.ende, 'type="time"')}${feld('pauseMin', 'Pause (Min.)', zeit.pauseMin, 'inputmode="numeric"')}</div>
        <div data-abr-bereich="tag">${auswahl('tage', 'Umfang', [[1, 'Ganzer Tag'], [0.5, 'Halber Tag']], 1)}</div>
        <p class="rechnung-zeile" id="erster-rechnung"></p></div>`
      : `<div data-abr-bereich="stunde"><label class="label">Übliche Arbeitszeit <span class="hinweis">(Vorschlag für neue Tage)</span></label>
        <div class="reihe zeit-reihe">${feld('start', 'Von', zeit.start, 'type="time"')}${feld('ende', 'Bis', zeit.ende, 'type="time"')}${feld('pauseMin', 'Pause (Min.)', zeit.pauseMin, 'inputmode="numeric"')}</div></div>`}
    <details class="mehr" ${extras.length ? 'open' : ''}><summary>Kommt jeden Arbeitstag etwas dazu? <span class="hinweis">Azubi, Anfahrt, Gerät … (optional)</span></summary>
      <p class="hinweis">Diese Posten stehen dann bei jedem neuen Tag schon drin – du passt nur noch an.</p>
      <div id="extras-box"></div></details>
    ${(() => {
      const andere = state.projekte.filter((x) => x.id !== p.id && (!x.archiviert || x.id === p.gekoppeltMit));
      const gfLabel = (x) => geschaeftLabel(x.geschaeft);
      return `<details class="mehr" ${p.gekoppeltMit || gfId(p.geschaeft) ? 'open' : ''}><summary>🔗 Zweite Rechnung koppeln & Geschäftsfeld <span class="hinweis">(optional)</span></summary>
      ${auswahl('gekoppeltMit', 'Zweite Rechnung koppeln', [['', '— keine —'], ...andere.map((x) => [x.id, `${x.name} (${gfLabel(x)})`])], p.gekoppeltMit || '')}
      <p class="hinweis" style="margin-top:-4px">Rechnest du diese Vorlage ab, macht Bexeta direkt danach die zweite Rechnung aus der gekoppelten Vorlage fertig – mit denselben Tagen (z. B. Editor → Schnittplatz, Kameramann → Kamera-Equipment). Hat sie keinen eigenen Kunden, bekommt sie den Kunden der ersten Rechnung.${andere.length ? '' : ' <strong>Leg dafür zuerst die zweite Vorlage an</strong> (z. B. „Schnittplatz“).'}</p>
      ${auswahl('geschaeft', 'Geschäftsfeld dieser Vorlage', geschaeftOptionen(), gfId(p.geschaeft) || '')}
      ${gewerbeAktiv() ? '' : '<p class="hinweis" style="margin-top:-4px">Weitere Geschäftsfelder legst du auf der Rechnung mit „＋“ oder unter <a class="link" href="#profil">Profil</a> → „Mehrere Geschäftsfelder“ an.</p>'}
    </details>`;
    })()}
    <details class="mehr"><summary>Farbe & Weiteres</summary>
      <div class="feld"><label>Farbe im Kalender</label><div class="farben">
        ${FARBEN.map((f) => `<button type="button" data-farbe="${f}" style="background:${f}" aria-label="Farbe ${f}"></button>`).join('')}
        <input type="color" name="farbe" value="${esc(farbe)}" aria-label="Eigene Farbe"></div></div>
      <label class="check"><input type="checkbox" name="abrechenbar" ${p.abrechenbar !== false ? 'checked' : ''}> Arbeitstage standardmäßig abrechenbar</label>
      ${neu ? '' : `<label class="check"><input type="checkbox" name="archiviert" ${p.archiviert ? 'checked' : ''}> Archiviert (nicht mehr in der Auswahl)</label>`}
    </details>
    <div class="fuss">${neu ? '<span></span>' : '<button type="submit" value="loeschen" class="gefahr" formnovalidate>Löschen</button>'}
      <div class="aktionen"><button type="submit" value="abbrechen" formnovalidate>Abbrechen</button><button type="submit" class="primaer">${datum ? 'Arbeitstag speichern' : 'Speichern'}</button></div></div>`, {
    onOpen(form) {
      const mark = () => $$('[data-farbe]', form).forEach((b) => b.classList.toggle('an', b.dataset.farbe === form.farbe.value));
      $$('[data-farbe]', form).forEach((b) => b.onclick = () => { form.farbe.value = b.dataset.farbe; mark(); });
      form.farbe.oninput = mark; mark();
      const stunden = () => stundenAus(form.start?.value, form.ende?.value, form.pauseMin?.value);
      const rechne = () => {
        const ziel = $('#erster-rechnung', form);
        if (!ziel) return;
        const stundeArt = form.abrechnung.value === 'stunde';
        const menge = stundeArt ? stunden() : num(form.tage.value);
        const satz = num(form.satz.value);
        const extra = extras.reduce((s, po) => s + postenMenge(po, stunden()) * num(po.einzelpreis), 0);
        ziel.innerHTML = `${zahl(menge)} ${stundeArt ? 'Std.' : einheitLang('Tag', menge)}${satz ? ` × ${geld(Math.round(satz * 100))} = <strong>${geld(Math.round(menge * satz * 100))}</strong>` : ''}${extra ? ` · mit Posten: <strong>${geld(Math.round((menge * satz + extra) * 100))}</strong>` : ''}`;
      };
      const editor = postenEditor($('#extras-box', form), extras, { stunden, zeit: () => ({ start: form.start?.value || STANDARD_ZEIT.start, ende: form.ende?.value || STANDARD_ZEIT.ende, pauseMin: form.pauseMin?.value ?? STANDARD_ZEIT.pauseMin }), onChange: rechne });
      const setAbr = (abr) => {
        form.abrechnung.value = abr;
        $$('[data-abr]', form).forEach((b) => b.classList.toggle('an', b.dataset.abr === abr));
        $$('[data-abr-bereich]', form).forEach((d) => d.hidden = d.dataset.abrBereich !== abr);
        $('#satz-label', form).textContent = abr === 'stunde' ? 'Preis pro Stunde' : 'Preis pro Tag';
        const s = satzVon(p, abr === 'stunde' ? 'stunden' : 'tag');
        form.satz.value = s ? zahl(s) : '';
        rechne();
      };
      $$('[data-abr]', form).forEach((b) => b.onclick = () => setAbr(b.dataset.abr));
      ['start', 'ende', 'pauseMin', 'satz'].forEach((n) => form[n]?.addEventListener('input', () => { editor.zeichne(); rechne(); }));
      form.tage?.addEventListener('change', rechne);
      form.leistungId.onchange = () => {
        const l = leistung(form.leistungId.value);
        if (!l) return;
        setAbr(l.einheit === 'Std.' ? 'stunde' : 'tag');
        form.satz.value = zahl(l.einzelpreis);
        rechne();
      };
      form.kundeId.onchange = () => {
        if (form.kundeId.value !== '__neu__') return;
        const e = { ...p, name: form.name.value, farbe: form.farbe.value, abrechnung: form.abrechnung.value, extras, leistungId: form.leistungId.value,
          gekoppeltMit: form.gekoppeltMit.value || null, geschaeft: form.geschaeft.value || null,
          [form.abrechnung.value === 'stunde' ? 'stundensatz' : 'tagessatz']: num(form.satz.value) || null };
        dialog.close();
        kundeDialog({}, (k) => projektDialog({ ...e, kundeId: k ? k.id : kundeVorgabe }, danach, ctx));
      };
      setAbr(art0);
      if (neu) setTimeout(() => form.name.focus(), 50);
    },
    onCancel: () => danach?.(null),
    async onSubmit(d, form, btn) {
      if (btn?.value === 'loeschen') {
        const benutzt = (await db.alle('zeiteintraege')).some((z) => z.projektId === p.id);
        if (benutzt) { toast('Die Vorlage hat Arbeitstage – stattdessen unter „Farbe & Weiteres“ archivieren.'); return false; }
        if (!(await bestaetige(`Rechnungsvorlage „${p.name}“ löschen?`))) return false;
        await db.loesche('projekte', p.id);
        for (const x of state.projekte.filter((x) => x.gekoppeltMit === p.id)) await db.speichere('projekte', { ...x, gekoppeltMit: null });
        await ladeStammdaten();
        return route();
      }
      if (!d.name.trim()) { toast('Bitte einen Namen für die Vorlage eingeben.'); return false; }
      const stundeArt = d.abrechnung === 'stunde';
      const satz = num(d.satz);
      if (!satz && !(await bestaetige('Noch kein Preis eingetragen – trotzdem speichern?\n(Du kannst ihn später nachtragen.)'))) return false;
      const gespeichert = await db.speichere('projekte', { ...p, name: d.name.trim(),
        kundeId: d.kundeId && d.kundeId !== '__neu__' ? d.kundeId : null, leistungId: d.leistungId || null,
        abrechnung: d.abrechnung, [stundeArt ? 'stundensatz' : 'tagessatz']: satz || null, farbe: d.farbe,
        arbeitszeit: d.start ? { start: d.start, ende: d.ende, pauseMin: num(d.pauseMin) } : p.arbeitszeit,
        extras: extras.filter((po) => po.bezeichnung.trim() || num(po.einzelpreis)).map((po) => ({ ...po, bezeichnung: po.bezeichnung.trim(), einzelpreis: num(po.einzelpreis), kategorie: kategorieVon(po) })),
        abrechenbar: form.abrechenbar.checked, archiviert: !!form.archiviert?.checked,
        gekoppeltMit: d.gekoppeltMit && d.gekoppeltMit !== p.id ? d.gekoppeltMit : null, geschaeft: gfId(d.geschaeft) });
      await ladeStammdaten();
      if (datum) {
        // ersten Arbeitstag gleich mit eintragen
        const z = vorbelegung(gespeichert, datum);
        z.kundeId = gespeichert.kundeId || ctx.kundeId || state.letzterEintragKunde || letzterKundeId();
        if (stundeArt) Object.assign(z, { art: 'stunden', start: d.start, ende: d.ende, pauseMin: num(d.pauseMin), stunden: stundenAus(d.start, d.ende, d.pauseMin), tage: 0 });
        else Object.assign(z, { art: 'tag', tage: num(d.tage), stunden: 0 });
        z.posten = z.posten.map((po) => ({ ...po, menge: postenMenge(po, z.stunden) }));
        const erster = !(await db.alle('zeiteintraege')).length;
        await db.speichere('zeiteintraege', z);
        state.letztesProjekt = gespeichert.id; state.gewaehlt = datum; state.monat = datum.slice(0, 7);
        toast(erster ? 'Prima – dein erster Arbeitstag ist eingetragen! 🎉' : 'Vorlage angelegt und Arbeitstag eingetragen.');
        if (location.hash.startsWith('#zeit') || !location.hash) zeigeZeit({ behalteScroll: true }); else location.hash = '#zeit';
        return true;
      }
      if (danach) { setTimeout(() => danach(gespeichert), 0); return true; }
      route();
    },
  });
}

// ================= POSITIONEN (Leistungskatalog) + EINHEITEN =================
async function zeigePositionen() {
  view.innerHTML = `
    <div class="kopf"><button class="primaer" id="neu">+ Position</button>
      <div><h1>${positionenName()}</h1><p class="hinweis" style="margin:4px 0 0">Deine eigenen Leistungen mit Standardpreis – in E-Rechnungen und Rechnungsvorlagen nur noch auswählen</p></div></div>
    <div class="karte tabelle-wrap">${state.leistungen.length ? `<table class="tabelle"><thead><tr><th>Name</th><th>Einheit</th><th class="r">${state.profil.bruttoPreise ? 'Preis inkl. MwSt.' : 'Preis netto'}</th><th class="r">MwSt</th><th class="nur-breit">Verwendet in</th></tr></thead><tbody>
      ${[...state.leistungen].sort(katSort).map((l, i, arr) => `${i === 0 || kategorieVon(arr[i - 1]) !== kategorieVon(l) ? `<tr class="kat-zeile"><td colspan="5">${KATEGORIEN[kategorieVon(l)]}</td></tr>` : ''}<tr class="klickbar" data-id="${l.id}"><td>${esc(l.name)}</td><td>${esc(l.einheit)}</td><td class="r betrag">${geld(Math.round(l.einzelpreis * (state.profil.bruttoPreise ? 1 + l.mwstSatz / 100 : 1) * 100))}</td><td class="r">${l.mwstSatz} %</td>
        <td class="nur-breit hinweis">${state.projekte.filter((p) => p.leistungId === l.id).map((p) => esc(p.name)).join(', ') || '—'}</td></tr>`).join('')}
      </tbody></table>` : '<div class="leer">Noch keine Positionen. Lege z. B. „Azubi · Std. · 28 €“ oder „Anfahrt · km · 0,40 €“ an – oder merke sie dir direkt beim Eintragen eines Arbeitstags.</div>'}</div>

    <h2>Einheiten</h2>
    <div class="karte">
      <div class="einheiten">${state.einheiten.map((e) => `<span class="einheit-chip">${esc(e)}<button type="button" data-weg="${esc(e)}" aria-label="${esc(e)} entfernen">×</button></span>`).join('')}</div>
      <form id="einheit-neu" class="aktionen" style="margin-top:12px"><input name="e" placeholder="Neue Einheit, z. B. Drehtag" style="max-width:260px" aria-label="Neue Einheit"><button type="submit">Hinzufügen</button></form>
    </div>`;
  $('#neu').onclick = () => leistungDialog({});
  $$('tr[data-id]', view).forEach((tr) => tr.onclick = () => leistungDialog(leistung(tr.dataset.id)));
  $$('[data-weg]', view).forEach((b) => b.onclick = async () => {
    const e = b.dataset.weg;
    if (state.leistungen.some((l) => l.einheit === e)) return toast(`„${e}“ wird von einer Position verwendet.`);
    await db.speichereEinheiten(state.einheiten.filter((x) => x !== e));
    route();
  });
  $('#einheit-neu').onsubmit = async (ev) => {
    ev.preventDefault();
    const e = ev.target.e.value.trim();
    if (!e) return;
    await db.speichereEinheiten([...state.einheiten, e]);
    route();
  };
}

function leistungDialog(l, danach) {
  const neu = !l.id;
  const einheiten = [...new Set([...state.einheiten, ...(l.einheit ? [l.einheit] : [])])];
  oeffneDialog(`
    <h2>${neu ? 'Neue Position' : 'Position bearbeiten'}</h2>
    ${feld('name', 'Name *', l.name, 'required placeholder="z. B. Azubi, Anfahrt, Heckenschere (Miete), Kupferrohr"')}
    <div class="reihe">
      ${auswahl('einheit', 'Einheit', einheiten.map((e) => [e, e]), l.einheit || 'Tag')}
      ${feld('einzelpreis', `<span id="preis-art">${state.profil.bruttoPreise ? 'Preis inkl. MwSt.' : 'Preis netto'}</span> (€) *`, l.einzelpreis == null || l.einzelpreis === '' ? '' : zahl(state.profil.bruttoPreise ? l.einzelpreis * (1 + Number(l.mwstSatz ?? 19) / 100) : l.einzelpreis), 'inputmode="decimal" placeholder="z. B. 450"')}
      ${auswahl('mwstSatz', 'MwSt', [[19, '19 %'], [7, '7 %']], l.mwstSatz ?? 19)}
    </div>
    <label class="check"><input type="checkbox" name="bruttoEingabe" ${state.profil.bruttoPreise ? 'checked' : ''}> Preis ist <strong>inkl. MwSt.</strong> (z. B. Verkaufspreis für Privatkunden)</label>
    ${auswahl('kategorie', 'Kategorie (sortiert die E-Rechnung)', KATEGORIE_REIHE.map((k) => [k, KATEGORIEN[k]]), kategorieVon(l))}
    ${neu ? '' : `<p class="hinweis">Verwendet in Vorlagen: ${state.projekte.filter((p) => p.leistungId === l.id).map((p) => esc(p.name)).join(', ') || 'keinem'}</p>`}
    <div class="fuss">${neu ? '<span></span>' : '<button type="submit" value="loeschen" class="gefahr" formnovalidate>Löschen</button>'}
      <div class="aktionen"><button type="submit" value="abbrechen" formnovalidate>Abbrechen</button><button type="submit" class="primaer">Speichern</button></div></div>`, {
    onCancel: () => danach?.(null),
    async onSubmit(d, form, btn) {
      if (btn?.value === 'loeschen') {
        if (state.projekte.some((p) => p.leistungId === l.id)) { toast('Position wird in einer Rechnungsvorlage verwendet.'); return false; }
        if (!(await bestaetige(`Position „${l.name}“ löschen?`))) return false;
        await db.loesche('leistungen', l.id);
        return route();
      }
      if (!d.name.trim()) { toast('Name fehlt.'); return false; }
      const gespeichert = await db.speichere('leistungen', { angelegtAm: new Date().toISOString(), ...l,
        name: d.name.trim(), einheit: d.einheit, mwstSatz: Number(d.mwstSatz), kategorie: d.kategorie,
        einzelpreis: form.bruttoEingabe.checked ? Math.round((num(d.einzelpreis) / (1 + Number(d.mwstSatz) / 100)) * 10000) / 10000 : num(d.einzelpreis) });
      await ladeStammdaten();
      if (danach) { setTimeout(() => danach(gespeichert), 0); return true; }
      route();
    },
  });
}

// ================= RECHNUNGEN =================
// ---------- Mahnwesen, Export, Datensicherung ----------
// ---------- Testversion ----------
const TEST_LIMIT = 10;
/** Nur beim Entwickeln auf dem eigenen Rechner – öffentlich nie sichtbar. */
const LOKAL = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(location.hostname);
const istTest = () => state.lizenz?.status !== 'aktiv';
const testAnzahl = async () => (await db.alle('rechnungen')).filter((r) => r.test).length;
function testHinweisHtml(anzahl) {
  if (!istTest()) return '';
  const rest = Math.max(0, TEST_LIMIT - anzahl);
  return `<div class="karte test-hinweis"><div><strong>Testversion</strong> · ${rest ? `noch <strong>${rest} von ${TEST_LIMIT}</strong> E-Rechnungen frei` : 'alle Test-Rechnungen verbraucht'} · PDFs mit Wasserzeichen
      <br><span class="hinweis">${KAUF_AKTIV ? 'Gefällt dir Bexeta? Nach dem Kauf bleiben alle Kunden, Positionen und Vorlagen erhalten – nichts neu eintippen.' : 'Bereit für echte Rechnungen? „Richtig starten“ löscht die Testdaten und richtet Bexeta mit deinen Daten ein.'}</span></div>
    <div class="aktionen">${KAUF_AKTIV ? `<button type="button" class="primaer klein" data-kaufen>Bexeta kaufen – ${preisText()}</button><button type="button" class="klein" data-lizenz>Lizenz eingeben</button>` : richtigStartenKnopf()}</div></div>`;
}
// ---------- Kauf (PayPal) ----------
const AGB_URL = 'https://bexeta.de/agb';
const preisText = () => (state.kaufPreis ? `${state.kaufPreis.replace(/\.00$/, '').replace('.', ',')} €` : '49 €');
cloud.kaufInfo().then((i) => { state.kaufPreis = i.preis; state.kaufBereit = i.bereit; }).catch(() => {});
document.addEventListener('click', (e) => { if (e.target.closest?.('[data-kaufen]')) { e.preventDefault(); kaufDialog(); } });

async function kaufDialog() {
  if (!istTest()) return meldungDialog('Du hast schon die Vollversion ✓', 'Bexeta ist auf diesem Gerät freigeschaltet.');
  const info = await cloud.kaufInfo().catch(() => null);
  if (info) { state.kaufPreis = info.preis; state.kaufBereit = info.bereit; }
  oeffneDialog(`<h2>Bexeta Vollversion</h2>
    <p class="kauf-preis"><strong>${preisText()}</strong> einmalig · <strong>kein Abo</strong></p>
    <ul class="kauf-liste">
      <li>Unbegrenzt E-Rechnungen und Angebote – ohne Wasserzeichen</li>
      <li>Auf allen Geräten synchron, <strong>Ende-zu-Ende verschlüsselt</strong></li>
      <li>Alles aus der Testversion bleibt erhalten</li>
    </ul>
    <label class="check kauf-zustimmung"><input type="checkbox" name="zustimmung"> <span>Ich stimme den <a href="${AGB_URL}" target="_blank" rel="noopener">AGB</a> zu und verlange, dass Bexeta sofort bereitgestellt wird. Mir ist bekannt, dass mein Widerrufsrecht erlischt, sobald ich den Lizenzcode erhalte.</span></label>
    <p class="hinweis">Du bezahlst sicher über PayPal. Danach kommst du automatisch hierher zurück und bekommst sofort deinen Lizenzcode – zusätzlich per E-Mail.</p>
    <p class="fehler-text" id="kauf-fehler" ${info && !info.bereit ? '' : 'hidden'}>${info && !info.bereit ? 'Der Kauf ist gerade noch nicht möglich – bitte später noch einmal.' : ''}</p>
    <div class="fuss"><span></span><div class="aktionen"><button type="submit" value="abbrechen" formnovalidate>Abbrechen</button><button type="submit" class="primaer" id="kauf-los">Weiter zu PayPal</button></div></div>`, {
    async onSubmit(d, form) {
      const los = $('#kauf-los', form);
      const fehler = (t) => { Object.assign($('#kauf-fehler', form), { textContent: t, hidden: false }); los.disabled = false; los.textContent = 'Weiter zu PayPal'; return false; };
      if (!d.zustimmung) return fehler('Bitte bestätige zuerst das Häkchen oben.');
      los.disabled = true; los.textContent = 'Einen Moment …';
      try {
        const { orderId, url } = await cloud.kaufStarten();
        if (!url) return fehler('PayPal hat keine Bezahlseite geliefert – bitte noch einmal.');
        await db.speichere('meta', { orderId, am: Date.now() }, 'offeneBestellung');
        location.href = url;
        return false;
      } catch (e) { console.error(e); return fehler(e.message); }
    },
  });
}

/** Rückkehr von PayPal: ?kauf=ok&token=ORDER… bzw. ?kauf=abbruch */
async function kaufRueckkehr() {
  const q = new URLSearchParams(location.search);
  const kauf = q.get('kauf');
  const offen = await db.hole('meta', 'offeneBestellung');
  if (kauf) history.replaceState(null, '', location.pathname + location.hash);
  if (kauf === 'abbruch') { await db.loesche('meta', 'offeneBestellung'); setTimeout(() => toast('Kauf abgebrochen – es wurde nichts abgebucht.'), 600); return; }
  if (kauf !== 'ok') return;
  const orderId = q.get('token') || offen?.orderId;
  if (orderId) await kaufFertigstellen(orderId);
}
async function kaufFertigstellen(orderId) {
  oeffneDialog(`<h2>Zahlung wird abgeschlossen …</h2><p>Einen Moment – wir holen deinen Lizenzcode.</p>`);
  try {
    const { code, email, mail } = await cloud.kaufAbschliessen(orderId);
    await db.speichere('meta', { code, email }, 'gekauft');
    await db.loesche('meta', 'offeneBestellung');
    dialog.close();
    kaufErfolgDialog(code, email, mail);
  } catch (e) {
    console.error(e);
    dialog.close();
    oeffneDialog(`<h2>Das hat nicht geklappt</h2><p>${esc(e.message)}</p>
      <p class="hinweis">Wurde bei PayPal schon Geld abgebucht, bekommst du deinen Lizenzcode auf jeden Fall – versuche es noch einmal oder schreib uns mit der Bestellnummer <strong>${esc(orderId)}</strong>.</p>
      <div class="fuss"><span></span><div class="aktionen"><button type="submit" value="abbrechen" formnovalidate>Schließen</button><button type="submit" class="primaer">Erneut versuchen</button></div></div>`,
    { onSubmit() { setTimeout(() => kaufFertigstellen(orderId), 0); return true; } });
  }
}
function kaufErfolgDialog(code, email, mail) {
  oeffneDialog(`<h2>🎉 Danke für deinen Kauf!</h2>
    <p>Hier ist dein persönlicher Lizenzcode:</p>
    <div class="wh-code">${esc(code)}</div>
    <div class="aktionen"><button type="button" id="kauf-kopieren">Kopieren</button></div>
    <p class="hinweis">${mail === 'verschickt' && email ? `Wir haben ihn dir auch an <strong>${esc(email)}</strong> geschickt.` : 'Bitte notiere ihn dir oder kopiere ihn – du brauchst ihn auf weiteren Geräten nicht, nur einmal zum Freischalten.'}</p>
    <p>Jetzt legst du noch dein Konto an – alles aus der Testversion wird übernommen.</p>
    <div class="fuss"><span></span><div class="aktionen"><button type="submit" class="primaer">Jetzt freischalten</button></div></div>`, {
    onOpen(form) { $('#kauf-kopieren', form).onclick = async () => { try { await navigator.clipboard.writeText(code); toast('Kopiert.'); } catch { toast('Bitte von Hand abschreiben.'); } }; },
    onSubmit() { setTimeout(() => kontoDialog('neu', { email, code }), 0); return true; },
  });
}
// ---------- Konto: Freischalten, Anmelden, Passwort, Wiederherstellung ----------
const PASSWORT_MIN = 10;
const lizenzDialog = async () => kontoDialog('neu', (await db.hole('meta', 'gekauft')) || {});
function kontoDialog(modus = 'neu', vorbelegt = {}) {
  const titel = { neu: 'Bexeta freischalten', anmelden: 'Anmelden', vergessen: 'Passwort vergessen' }[modus];
  const knopf = { neu: 'Konto anlegen & freischalten', anmelden: 'Anmelden', vergessen: 'Link schicken' }[modus];
  oeffneDialog(`<h2>${titel}</h2>
    ${modus === 'neu' ? '<p class="hinweis">Gib den Lizenzcode aus deiner Kauf-E-Mail ein und lege ein Konto an. Alles, was du in der Testversion angelegt hast, wird übernommen und <strong>Ende-zu-Ende verschlüsselt</strong> gesichert – nicht einmal wir können es lesen.</p>' : ''}
    ${modus === 'anmelden' ? '<p class="hinweis">Mit deinem Bexeta-Konto – zum Beispiel auf einem zweiten Gerät. Deine Daten werden danach hierher übertragen.</p>' : ''}
    ${modus === 'vergessen' ? '<p class="hinweis">Wir schicken dir einen Link, mit dem du ein neues Passwort festlegst. Deine Daten bleiben erhalten.</p>' : ''}
    ${feld('email', 'E-Mail *', vorbelegt.email || state.lizenz?.email || '', 'type="email" autocomplete="email" required')}
    ${modus !== 'vergessen' ? feld('passwort', modus === 'neu' ? `Passwort * <span class="hinweis">(mind. ${PASSWORT_MIN} Zeichen)</span>` : 'Passwort *', '', `type="password" autocomplete="${modus === 'neu' ? 'new-password' : 'current-password'}" required`) : ''}
    ${modus === 'neu' ? feld('passwort2', 'Passwort wiederholen *', '', 'type="password" autocomplete="new-password" required') : ''}
    ${modus === 'neu' ? feld('code', 'Lizenzcode *', vorbelegt.code || '', 'placeholder="BEX-XXXX-XXXX-XXXX-XXXX" autocomplete="off" required') : ''}
    ${modus === 'anmelden' ? `<div id="code-feld" ${vorbelegt.code ? '' : 'hidden'}>${feld('code', 'Lizenzcode', vorbelegt.code || '', 'placeholder="BEX-XXXX-XXXX-XXXX-XXXX" autocomplete="off"')}</div>` : ''}
    <p class="konto-wechsel">${modus === 'neu' ? '<button type="button" class="link-btn" data-modus="anmelden">Ich habe schon ein Konto</button>' : '<button type="button" class="link-btn" data-modus="neu">Neues Konto mit Lizenzcode</button>'}
      ${modus === 'anmelden' ? ' · <button type="button" class="link-btn" data-modus="vergessen">Passwort vergessen?</button>' : ''}</p>
    <p class="fehler-text" id="konto-fehler" hidden></p>
    <div class="fuss"><span></span><div class="aktionen"><button type="submit" value="abbrechen" formnovalidate>Abbrechen</button><button type="submit" class="primaer" id="konto-los">${knopf}</button></div></div>`, {
    onOpen(form) { $$('[data-modus]', form).forEach((b) => b.onclick = () => { const email = form.email.value; dialog.close(); kontoDialog(b.dataset.modus, { email, code: form.code?.value }); }); },
    async onSubmit(d, form) {
      const los = $('#konto-los', form);
      const fehler = (t) => { Object.assign($('#konto-fehler', form), { textContent: t, hidden: false }); los.disabled = false; los.textContent = knopf; return false; };
      const email = (d.email || '').trim();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fehler('Bitte eine gültige E-Mail-Adresse eingeben.');
      los.disabled = true; los.textContent = 'Einen Moment …';
      try {
        if (modus === 'vergessen') {
          await cloud.passwortVergessen(email);
          setTimeout(() => meldungDialog('E-Mail ist unterwegs', `Wenn es zu <strong>${esc(email)}</strong> ein Konto gibt, bekommst du gleich einen Link. Öffne ihn <strong>auf diesem Gerät</strong>, dann legst du dein neues Passwort fest.`), 0);
          return true;
        }
        if (modus === 'neu') {
          if ((d.passwort || '').length < PASSWORT_MIN) return fehler(`Das Passwort braucht mindestens ${PASSWORT_MIN} Zeichen.`);
          if (d.passwort !== d.passwort2) return fehler('Die beiden Passwörter sind nicht gleich.');
          if (!d.code?.trim()) return fehler('Bitte den Lizenzcode aus deiner Kauf-E-Mail eingeben.');
          await db.speichere('meta', d.code.trim(), 'vorgemerkterCode');
          const sofort = await cloud.registrieren(email, d.passwort);
          if (!sofort) {
            setTimeout(() => meldungDialog('Bitte bestätige deine E-Mail', `Wir haben dir an <strong>${esc(email)}</strong> einen Bestätigungslink geschickt. Öffne ihn <strong>auf diesem Gerät</strong> – danach meldest du dich hier an. Dein Lizenzcode ist vorgemerkt.`), 0);
            return true;
          }
        } else {
          await cloud.anmelden(email, d.passwort);
        }
        const code = d.code?.trim() || (await db.hole('meta', 'vorgemerkterCode')) || '';
        let erg;
        try { erg = await cloud.einrichten(d.passwort, code); } catch (e) {
          if (e.codeFehlt) { $('#code-feld', form)?.removeAttribute('hidden'); return fehler('Für dieses Konto ist noch keine Lizenz eingelöst – bitte den Lizenzcode eingeben.'); }
          throw e;
        }
        await db.loesche('meta', 'vorgemerkterCode');
        setTimeout(() => kontoFertig(erg.wiederherstellung), 0);
        return true;
      } catch (e) { console.error(e); return fehler(e.message); }
    },
  });
}
function meldungDialog(titel, text) {
  oeffneDialog(`<h2>${titel}</h2><p>${text}</p><div class="fuss"><span></span><div class="aktionen"><button type="submit" class="primaer">OK</button></div></div>`);
}
/** Nach erfolgreicher Freischaltung/Anmeldung: Wiederherstellungsschlüssel zeigen (erstes Mal), Abgleich starten. */
async function kontoFertig(wiederherstellung) {
  await ladeStammdaten();
  syncStarten();
  if (wiederherstellung) wiederherstellungsDialog(wiederherstellung);
  else toast('Angemeldet ✓ Deine Daten werden abgeglichen.');
  route();
}
function wiederherstellungsDialog(code) {
  const email = cloud.nutzer()?.email || '';
  const text = `Bexeta – Wiederherstellungsschlüssel\n\nKonto: ${email}\nSchlüssel: ${code}\nErstellt am: ${datumDe(heute())}\n\nBewahre diesen Schlüssel sicher auf (ausgedruckt oder im Passwort-Manager).\nDu brauchst ihn nur, wenn du dein Passwort vergisst UND auf keinem Gerät mehr angemeldet bist.\nOhne Passwort und ohne diesen Schlüssel kann niemand – auch Bexeta nicht – deine Daten wiederherstellen.`;
  oeffneDialog(`<h2>🔑 Dein Wiederherstellungsschlüssel</h2>
    <p>Deine Daten sind <strong>Ende-zu-Ende verschlüsselt</strong> – nicht einmal wir können sie lesen. Vergisst du dein Passwort, setzt du es einfach per E-Mail zurück. Nur wenn du dann auf <strong>keinem</strong> Gerät mehr angemeldet bist, brauchst du diesen Schlüssel:</p>
    <div class="wh-code">${esc(code)}</div>
    <div class="aktionen"><button type="button" id="wh-datei">Als Datei speichern</button><button type="button" id="wh-drucken">Drucken</button><button type="button" id="wh-kopieren">Kopieren</button></div>
    <label class="check"><input type="checkbox" name="ok"> Ich habe den Schlüssel sicher aufbewahrt.</label>
    <div class="fuss"><span></span><div class="aktionen"><button type="submit" class="primaer">Fertig</button></div></div>`, {
    onOpen(form) {
      $('#wh-datei', form).onclick = () => herunterladen(new Blob([text], { type: 'text/plain' }), 'Bexeta-Wiederherstellungsschluessel.txt');
      $('#wh-kopieren', form).onclick = async () => { try { await navigator.clipboard.writeText(code); toast('Kopiert.'); } catch { toast('Bitte von Hand abschreiben.'); } };
      $('#wh-drucken', form).onclick = () => {
        const w = window.open('', '_blank');
        if (!w) return toast('Bitte Pop-ups erlauben oder „Als Datei speichern“ nutzen.');
        w.document.write(`<pre style="font:16px/1.5 system-ui;padding:40px;white-space:pre-wrap">${esc(text)}</pre>`); w.document.close(); w.print();
      };
    },
    onSubmit(d) {
      if (!d.ok) { toast('Bitte bestätige, dass du den Schlüssel gespeichert hast.'); return false; }
      toast('Fertig ✓ Deine Daten werden verschlüsselt gesichert.');
      return true;
    },
  });
}
async function neuesPasswortDialog(nachLink = false) {
  const hatSchluessel = !!(await cloud.datenschluessel());
  oeffneDialog(`<h2>${nachLink ? 'Neues Passwort festlegen' : 'Passwort ändern'}</h2>
    ${feld('passwort', `Neues Passwort * <span class="hinweis">(mind. ${PASSWORT_MIN} Zeichen)</span>`, '', 'type="password" autocomplete="new-password" required')}
    ${feld('passwort2', 'Neues Passwort wiederholen *', '', 'type="password" autocomplete="new-password" required')}
    <div id="wh-feld" ${hatSchluessel ? 'hidden' : ''}>${feld('wiederherstellung', 'Wiederherstellungsschlüssel', '', 'placeholder="XXXXX-XXXXX-…" autocomplete="off"')}
      <p class="hinweis">Auf diesem Gerät ist dein Schlüssel nicht gespeichert. Gib den Wiederherstellungsschlüssel ein – oder öffne den Link auf einem Gerät, auf dem du noch angemeldet bist.</p></div>
    <p class="fehler-text" id="pw-fehler" hidden></p>
    <div class="fuss"><span></span><div class="aktionen"><button type="submit" value="abbrechen" formnovalidate>Abbrechen</button><button type="submit" class="primaer" id="pw-los">Speichern</button></div></div>`, {
    async onSubmit(d, form) {
      const los = $('#pw-los', form);
      const fehler = (t) => { Object.assign($('#pw-fehler', form), { textContent: t, hidden: false }); los.disabled = false; los.textContent = 'Speichern'; return false; };
      if ((d.passwort || '').length < PASSWORT_MIN) return fehler(`Das Passwort braucht mindestens ${PASSWORT_MIN} Zeichen.`);
      if (d.passwort !== d.passwort2) return fehler('Die beiden Passwörter sind nicht gleich.');
      los.disabled = true; los.textContent = 'Einen Moment …';
      try {
        await cloud.passwortSetzen(d.passwort, d.wiederherstellung || '');
        const erg = await cloud.einrichten(d.passwort, '');
        setTimeout(() => { toast('Neues Passwort gespeichert ✓'); kontoFertig(erg.wiederherstellung); }, 0);
        return true;
      } catch (e) {
        if (e.whFehlt) { $('#wh-feld', form).hidden = false; return fehler(e.message); }
        console.error(e); return fehler(e.message);
      }
    },
  });
}

// ---------- Abgleich im Hintergrund ----------
let syncTimer = null; let syncBaldTimer = null; let syncAn = false;
function syncStarten() {
  if (!cloud.angemeldet()) return;
  db.setzeNummernQuelle((kreis, schluessel, mindestens) => cloud.naechsteNummer(kreis, schluessel, mindestens));
  const lauf = async () => {
    try {
      const erg = await cloud.abgleichen();
      if (erg?.runter) { await ladeStammdaten(); if (!dialog.open && !['rechnung-neu', 'angebot-neu'].includes(state.route)) route(); }
    } catch (e) { console.warn('Abgleich:', e.message); }
  };
  if (!syncAn) {
    syncAn = true;
    window.addEventListener('online', lauf);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) lauf(); });
  }
  clearInterval(syncTimer); syncTimer = setInterval(lauf, 60000);
  lauf();
}
/** Nach Änderungen kurz warten, dann abgleichen (mehrere Änderungen werden zusammengefasst). */
function syncBald() {
  if (!cloud.angemeldet()) return;
  clearTimeout(syncBaldTimer);
  syncBaldTimer = setTimeout(() => cloud.abgleichen().catch((e) => console.warn('Abgleich:', e.message)), 2500);
}
cloud.beiStatus((status, info) => {
  const el = $('#sync-status'); if (!el) return;
  el.hidden = false;
  el.className = `sync-status ${status}`;
  el.textContent = status === 'laeuft' ? '⟳ Abgleich …' : status === 'ok' ? `☁︎ gesichert ${new Date(info).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}` : '⚠ nicht abgeglichen';
  el.title = status === 'fehler' ? info : 'Deine Daten sind Ende-zu-Ende verschlüsselt gesichert.';
});

function testLimitErreicht() {
  view.innerHTML = `<div class="karte test-ende"><h1 style="margin-top:0">Deine 10 Test-Rechnungen sind verbraucht 🎉</h1>
    <p>Du hast Bexeta ausführlich ausprobiert. Mit dem Kauf schreibst du unbegrenzt E-Rechnungen ohne Wasserzeichen – mit echter, fortlaufender Nummer.</p>
    <p><strong>Alles bleibt erhalten:</strong> Kunden, Positionen, Vorlagen, Design und Profil werden nach dem Kauf übernommen.</p>
    <div class="aktionen">${KAUF_AKTIV ? `<button type="button" class="primaer" data-kaufen>Bexeta kaufen – einmalig ${preisText()}</button><button type="button" data-lizenz>Lizenz eingeben</button>` : richtigStartenKnopf('primaer')}<a class="btn" href="#rechnungen">Zurück</a></div></div>`;
  $$('[data-lizenz]', view).forEach((b) => b.onclick = lizenzDialog);
}

const DOK_TITEL = { storno: 'Stornorechnung', abschlag: 'Abschlagsrechnung', schluss: 'Schlussrechnung' };
const dokTitel = (r) => DOK_TITEL[r.typ] || 'E-Rechnung';
/** Was der Kunde (noch) zahlen muss: bei der Schlussrechnung abzüglich der Abschläge. */
const zahlbetrag = (r) => r.zahlbetragCent ?? r.bruttoCent;
/** Abschlagsrechnung als Abzugsposten für die Schlussrechnung (mit Netto/MwSt je Steuersatz für den Export). */
const abschlagEintrag = (x) => {
  const s = berechne(x.positionen, x.steuerart, x.rabattProzent);
  return { id: x.id, nummer: x.nummer, datum: x.datum, nettoCent: s.nettoCent, mwstCent: s.mwstCent, bruttoCent: s.bruttoCent,
    gruppen: s.steuerGruppen.map((g) => ({ satz: g.satz, nettoCent: g.basisCent, steuerCent: g.steuerCent })) };
};
const STATUS_TEXT = { offen: 'offen', versendet: 'versendet', bezahlt: 'bezahlt', storniert: 'storniert', storno: 'Storno' };
const MAHN_TITEL = ['', 'Zahlungserinnerung', '1. Mahnung', '2. Mahnung', 'Letzte Mahnung'];
const istOffen = (r) => r.status === 'offen' || r.status === 'versendet';
const tageUeberfaellig = (r) => (istOffen(r) && !r.test && r.faelligAm && r.faelligAm < heute()
  ? Math.round((new Date(heute() + 'T12:00') - new Date(r.faelligAm + 'T12:00')) / 864e5) : 0);
const mahnTitel = (stufe) => MAHN_TITEL[Math.min(stufe, 4)];

function mahnBereichHtml(r) {
  if (!istOffen(r)) return '';
  const tage = tageUeberfaellig(r);
  const liste = r.mahnungen || [];
  const naechste = liste.length + 1;
  return `<h2>Zahlungserinnerung & Mahnung</h2>
    <div class="karte">
      ${tage ? `<p class="warnung" style="margin-top:0">Seit <strong>${tage} ${tage === 1 ? 'Tag' : 'Tagen'}</strong> überfällig (fällig am ${datumKurz(r.faelligAm)}).</p>`
        : `<p class="hinweis" style="margin-top:0">${r.faelligAm ? `Fällig am ${datumKurz(r.faelligAm)}.` : 'Kein Fälligkeitsdatum.'} Ist die Zahlung danach nicht da, schickst du hier mit einem Tipp eine freundliche Erinnerung.</p>`}
      ${liste.length ? `<ul class="liste kompakt">${liste.map((m, i) => `<li><div class="haupt"><div class="titel">${mahnTitel(m.stufe)} vom ${datumKurz(m.datum)}</div>
        <div class="unter">Frist bis ${datumKurz(m.frist)}${m.gebuehrCent ? ` · Mahngebühr ${geld(m.gebuehrCent)}` : ''}</div></div>
        <span class="aktionen"><button type="button" class="link-btn" data-mahn-senden="${i}">Senden…</button><button type="button" class="link-btn" data-mahn-pdf="${i}">PDF / Teilen</button></span></li>`).join('')}</ul>` : ''}
      <button type="button" ${tage ? 'class="primaer"' : ''} data-a="mahnung">${mahnTitel(naechste)} erstellen…</button>
    </div>`;
}

async function mahnungPdf(r, m) {
  const { pdf } = await erzeugeMahnungPdf({ ...r, absender: { ...r.absender, ...state.profil } }, m, await pdfDeps());
  return new Blob([pdf], { type: 'application/pdf' });
}
const mahnDateiname = (r, m) => `${mahnTitel(m.stufe).replace(/\W+/g, '_')}_${r.nummer.replace(/[^\w.-]+/g, '_')}.pdf`;

function mahnungDialog(r) {
  const stufe = (r.mahnungen || []).length + 1;
  const gebuehrVorschlag = stufe >= 2 ? (state.profil.mahngebuehr ?? 5) : 0;
  oeffneDialog(`
    <h2>${mahnTitel(stufe)} <span class="hinweis">zu ${esc(r.nummer)}</span></h2>
    <p class="hinweis">${stufe === 1 ? 'Eine freundliche Erinnerung – ohne Gebühr. Die meisten Kunden haben es einfach vergessen.' : 'Die Rechnung ist weiterhin offen. Eine Mahngebühr ist üblich, aber freiwillig.'}</p>
    <div class="reihe">
      ${feld('fristTage', 'Neue Frist (Tage ab heute)', 7, 'inputmode="numeric"')}
      ${feld('gebuehr', 'Mahngebühr (€)', gebuehrVorschlag ? zahl(gebuehrVorschlag) : '', 'inputmode="decimal" placeholder="0"')}
    </div>
    <p class="hinweis">Offener Betrag: <strong>${geld(zahlbetrag(r))}</strong> zzgl. Mahngebühr. Das Schreiben verwendet dein aktuelles Design.</p>
    <div class="fuss"><span></span><div class="aktionen"><button type="submit" value="abbrechen" formnovalidate>Abbrechen</button><button type="submit" class="primaer">Erstellen</button></div></div>`, {
    async onSubmit(d) {
      const m = { stufe, datum: heute(), frist: plusTage(heute(), Math.max(1, num(d.fristTage) || 7)), gebuehrCent: Math.round(num(d.gebuehr) * 100) };
      const aktuell = await db.hole('rechnungen', r.id);
      await db.speichere('rechnungen', { ...aktuell, mahnungen: [...(aktuell.mahnungen || []), m] });
      try { await teilen(await mahnungPdf(aktuell, m), mahnDateiname(aktuell, m), `${mahnTitel(stufe)} ${aktuell.nummer}`); } catch (e) { console.error(e); }
      toast(`${mahnTitel(stufe)} erstellt.`);
      route();
    },
  });
}

/** Rechnung stornieren: eigene Stornorechnung (eigene Nummer, Bezug auf das Original, Beträge negativ). */
async function stornoErstellen(r) {
  const { id, status, bezahltAm, mahnungen, erstelltAm, nummer, ...rest } = r;
  const sr = { ...rest, typ: 'storno', nummer: '', datum: heute(), stornoVon: { id: r.id, nummer: r.nummer, datum: r.datum },
    zeiteintragIds: [], faelligAm: null, skontoProzent: 0, skontoTage: 0 };
  const s = berechne(sr.positionen, sr.steuerart, sr.rabattProzent);
  Object.assign(sr, { nettoCent: -s.nettoCent, mwstCent: -s.mwstCent, bruttoCent: -s.bruttoCent, zahlbetragCent: -(s.bruttoCent - vorauszahlungCent(sr)) });
  const deps = await pdfDeps();
  const { rechnung } = await db.rechnungAnlegen(sr, async (rr) => (await erzeugeZugferdPdf(rr, deps)).pdf);
  await db.rechnungStornieren(r.id, { id: rechnung.id, nummer: rechnung.nummer });
  return rechnung;
}

// ---------- Export für den Steuerberater ----------
const csvZahl = (c) => (c / 100).toFixed(2).replace('.', ',');
const csvFeld = (s) => { const t = String(s ?? ''); return /[;"\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
async function exportDialog() {
  const rechnungen = await db.alle('rechnungen');
  if (!rechnungen.length) return toast('Noch keine E-Rechnungen zum Exportieren.');
  const jahre = [...new Set(rechnungen.map((r) => r.datum.slice(0, 4)))].sort().reverse();
  const zeitraeume = [['jahr', 'ganzes Jahr'], ['q1', '1. Quartal'], ['q2', '2. Quartal'], ['q3', '3. Quartal'], ['q4', '4. Quartal'],
    ...MONATE.map((m, i) => [`m${String(i + 1).padStart(2, '0')}`, m])];
  const jetztQ = `q${Math.ceil(Number(heute().slice(5, 7)) / 3)}`;
  oeffneDialog(`
    <h2>Export für den Steuerberater</h2>
    <p class="hinweis">Eine ZIP-Datei mit einer Liste aller E-Rechnungen (für Excel) und allen PDFs – einfach an deinen Steuerberater weitergeben.</p>
    <div class="reihe">${auswahl('jahr', 'Jahr', jahre.map((j) => [j, j]), jahre[0])}${auswahl('zeitraum', 'Zeitraum', zeitraeume, jahre[0] === heute().slice(0, 4) ? jetztQ : 'jahr')}</div>
    <div class="fuss"><span></span><div class="aktionen"><button type="submit" value="abbrechen" formnovalidate>Abbrechen</button><button type="submit" class="primaer">ZIP erstellen</button></div></div>`, {
    async onSubmit(d) {
      const z = d.zeitraum;
      const monatVon = z === 'jahr' ? 1 : z.startsWith('q') ? (Number(z[1]) - 1) * 3 + 1 : Number(z.slice(1));
      const monatBis = z === 'jahr' ? 12 : z.startsWith('q') ? monatVon + 2 : monatVon;
      const auswahlR = rechnungen.filter((r) => !r.test && r.datum.slice(0, 4) === d.jahr && Number(r.datum.slice(5, 7)) >= monatVon && Number(r.datum.slice(5, 7)) <= monatBis)
        .sort((a, b) => `${a.datum}${a.nummer}`.localeCompare(`${b.datum}${b.nummer}`));
      if (!auswahlR.length) { toast('In diesem Zeitraum gibt es keine E-Rechnungen.'); return false; }
      const kopf = ['Belegart', 'Nummer', 'Datum', 'Kunde', 'Kundennr.', 'USt-IdNr. Kunde', 'Steuerart', 'Netto', 'MwSt 19 %', 'MwSt 7 %', 'Brutto', 'Status', 'Bezahlt am', 'Bezug'];
      const zeilen = auswahlR.map((r) => {
        const s = berechne(r.positionen, r.steuerart, r.rabattProzent);
        const vz = r.typ === 'storno' ? -1 : 1;
        // Schlussrechnung: bereits mit den Abschlagsrechnungen erfasste Beträge abziehen (sonst doppelt)
        const ab = r.abschlaege || [];
        const abNetto = ab.reduce((x, e) => x + e.nettoCent, 0);
        const abMwst = (satz) => ab.reduce((x, e) => x + (e.gruppen || []).filter((g) => g.satz === satz).reduce((y, g) => y + g.steuerCent, 0), 0);
        const mwst = (satz) => s.steuerGruppen.filter((g) => g.satz === satz).reduce((x, g) => x + g.steuerCent, 0) - abMwst(satz);
        const belegart = r.typ === 'storno' ? `Stornorechnung${r.abschlaege?.length ? ' (Schlussrechnung)' : ''}` : DOK_TITEL[r.typ] || 'Rechnung';
        const bezug = [r.stornoVon ? `storniert ${r.stornoVon.nummer}` : r.stornoNummer ? `storniert durch ${r.stornoNummer}` : '', ab.length ? `abzgl. ${ab.map((e) => e.nummer).join(', ')}` : ''].filter(Boolean).join(' · ');
        return [belegart, r.nummer, datumDe(r.datum), r.kunde?.name, r.kunde?.kundennummer, r.kunde?.ustId,
          STEUERARTEN[r.steuerart]?.label, csvZahl(vz * (s.nettoCent - abNetto)), csvZahl(vz * mwst(19)), csvZahl(vz * mwst(7)), csvZahl(vz * (s.bruttoCent - vorauszahlungCent(r))),
          STATUS_TEXT[r.status] || r.status, r.bezahltAm ? datumDe(r.bezahltAm) : '', bezug];
      });
      const csv = '﻿' + [kopf, ...zeilen].map((z) => z.map(csvFeld).join(';')).join('\r\n') + '\r\n';
      const dateien = [{ name: 'E-Rechnungen.csv', daten: new TextEncoder().encode(csv) }];
      for (const r of auswahlR) {
        const blob = await pdfBlob(r);
        if (blob) dateien.push({ name: `PDF/${pdfDateiname(r)}`, daten: new Uint8Array(await blob.arrayBuffer()) });
      }
      const name = `E-Rechnungen_${d.jahr}${z === 'jahr' ? '' : '_' + (z.startsWith('q') ? z.toUpperCase() : z.slice(1))}.zip`;
      herunterladen(new Blob([zipErstellen(dateien)], { type: 'application/zip' }), name);
      toast(`${auswahlR.length} E-Rechnungen exportiert.`);
    },
  });
}

// ---------- Datensicherung ----------
async function sicherungSpeichern() {
  const daten = await db.exportiereAlles();
  herunterladen(new Blob([JSON.stringify(daten)], { type: 'application/json' }), `rechnungs-app-sicherung-${heute()}.json`);
  await db.speichere('meta', heute(), 'letzteSicherung');
}
/** Erinnerung, wenn die letzte Sicherung zu lange her ist – die Daten liegen nur auf diesem Gerät. */
async function sicherungsHinweis(name) {
  if (!['zeit', 'rechnungen'].includes(name)) return;
  const [rechnungen, letzte, spaeter] = await Promise.all([db.alle('rechnungen'), db.hole('meta', 'letzteSicherung'), db.hole('meta', 'sicherungSpaeter')]);
  if (!rechnungen.length) return;
  const tageSeit = (iso) => Math.round((new Date(heute() + 'T12:00') - new Date(iso.slice(0, 10) + 'T12:00')) / 864e5);
  const erste = rechnungen.map((r) => r.erstelltAm || r.datum).sort()[0];
  const alter = letzte ? tageSeit(letzte) : tageSeit(erste);
  if (alter < (letzte ? 30 : 7)) return;
  if (spaeter && tageSeit(spaeter) < 7) return;
  const box = document.createElement('div');
  box.className = 'karte sicherung-hinweis';
  box.innerHTML = `<div><strong>💾 ${letzte ? `Deine letzte Datensicherung ist ${alter} Tage her.` : 'Du hast deine Daten noch nie gesichert.'}</strong>
    <br><span class="hinweis">Alles liegt nur auf diesem Gerät. Speichere eine Sicherung, z. B. in deiner Cloud – E-Rechnungen musst du 8 Jahre aufbewahren.</span></div>
    <div class="aktionen"><button type="button" class="primaer klein" data-s="jetzt">Jetzt sichern</button><button type="button" class="klein" data-s="spaeter">Später</button></div>`;
  view.prepend(box);
  $('[data-s=jetzt]', box).onclick = async () => { await sicherungSpeichern(); box.remove(); toast('Sicherung gespeichert 👍'); };
  $('[data-s=spaeter]', box).onclick = async () => { await db.speichere('meta', heute(), 'sicherungSpaeter'); box.remove(); };
}


async function pdfBlob(r) {
  return (await db.hole('pdfs', r.id))?.pdf || (cloud.angemeldet() ? await cloud.pdfHolen(r.id).catch(() => null) : null);
}
const pdfDateiname = (r) => `${(DOK_TITEL[r.typ] || 'Rechnung').replace('E-', '')}_${r.nummer.replace(/[^\w.-]+/g, '_')}.pdf`;
function herunterladen(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
async function teilen(blob, name, titel) {
  const datei = new File([blob], name, { type: 'application/pdf' });
  if (navigator.canShare?.({ files: [datei] })) {
    try { await navigator.share({ files: [datei], title: titel }); } catch (e) { if (e.name !== 'AbortError') throw e; }
  } else herunterladen(blob, name);
}

// ---------- XRechnung (für Behörden, reine XML-Datei) ----------
const xrDateiname = (r) => `XRechnung_${r.nummer.replace(/[^\w.-]+/g, '_')}.xml`;
const xrVorgabe = (r) => r.xrechnung?.leitwegId || kunde(r.kundeId)?.leitwegId || r.kunde?.leitwegId || '';
/** XRechnung als Blob – oder { fehlt: [...] }, wenn Pflichtangaben fehlen. */
function xrechnungBlob(r, leitwegId) {
  const p = state.profil;
  const x = { leitwegId, telefon: r.absender?.telefon || p.telefon, email: r.absender?.email || p.email };
  const r2 = { ...r, absender: { ...r.absender, telefon: x.telefon, email: x.email },
    notiz: r.test ? [r.notiz, 'TESTRECHNUNG aus der Bexeta-Testversion – nicht zur Zahlung bestimmt'].filter(Boolean).join(' · ') : r.notiz };
  const fehlt = xrechnungFehlt(r2, x);
  return fehlt.length ? { fehlt } : { blob: new Blob([xrechnungXml(r2, x)], { type: 'application/xml' }) };
}
async function merkeLeitwegId(r, leitwegId) {
  const akt = await db.hole('rechnungen', r.id);
  if (akt) await db.speichere('rechnungen', { ...akt, xrechnung: { leitwegId } });
  const k = kunde(r.kundeId);
  if (k && !k.leitwegId && istLeitwegId(leitwegId)) { await db.speichere('kunden', { ...k, leitwegId }); await ladeStammdaten(); }
}
function xrechnungDialog(r) {
  const p = state.profil;
  const kontaktFehlt = !(r.absender?.telefon || p.telefon) || !(r.absender?.email || p.email);
  oeffneDialog(`<h2>XRechnung erstellen</h2>
    <p class="hinweis" style="margin-top:0">Die XRechnung ist das Format für <strong>Behörden und öffentliche Auftraggeber</strong> – eine XML-Datei nach dem Standard XRechnung 3.0. Du lädst sie im Rechnungsportal deines Auftraggebers hoch oder schickst sie per E-Mail. Firmen und Privatkunden bekommen einfach das PDF – das ist bereits eine E-Rechnung.</p>
    ${feld('leitwegId', 'Leitweg-ID *', xrVorgabe(r), 'placeholder="z. B. 05315-12345-12" autocomplete="off"')}
    <p class="hinweis" style="margin-top:-6px">Steht im Auftrag oder in der Bestellung der Behörde. Bei anderen Auftraggebern: deren Bestellnummer oder Referenz.</p>
    ${kontaktFehlt ? `<div class="reihe">${feld('telefon', 'Deine Telefonnummer *', p.telefon, 'type="tel"')}${feld('email', 'Deine E-Mail *', p.email, 'type="email"')}</div>
      <p class="hinweis" style="margin-top:-6px">Pflicht in der XRechnung – wird in deinem Profil gespeichert.</p>` : ''}
    <p class="fehler-text" id="xr-fehler" hidden></p>
    <div class="fuss"><span></span><div class="aktionen"><button type="submit" value="abbrechen" formnovalidate>Abbrechen</button><button type="submit" class="primaer">XRechnung herunterladen</button></div></div>`, {
    async onSubmit(d, form) {
      const fehler = (t) => { Object.assign($('#xr-fehler', form), { textContent: t, hidden: false }); return false; };
      const leitwegId = (d.leitwegId || '').trim();
      if (!leitwegId) return fehler('Bitte gib die Leitweg-ID ein.');
      if (kontaktFehlt) {
        if (!d.telefon.trim() || !d.email.trim()) return fehler('Bitte gib deine Telefonnummer und E-Mail an – beides ist in der XRechnung Pflicht.');
        await db.speichereProfil({ ...state.profil, telefon: d.telefon.trim(), email: d.email.trim() }); await ladeStammdaten();
      }
      const erg = xrechnungBlob(r, leitwegId);
      if (erg.fehlt) return fehler(`Für die XRechnung fehlt noch: ${erg.fehlt.join(', ')}.`);
      await merkeLeitwegId(r, leitwegId);
      herunterladen(erg.blob, xrDateiname(r));
      toast('XRechnung gespeichert.');
    },
  });
}

// ---------- Versand per E-Mail ----------
async function alsBase64(blob) {
  const b = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}
/** Ohne Bexeta-Versand: Teilen-Menü (Handy) bzw. Anhänge herunterladen + Mailprogramm öffnen. */
async function mitMailprogramm(an, betreff, text, dateien) {
  const files = dateien.map((f) => new File([f.blob], f.name, { type: f.blob.type }));
  if (navigator.canShare?.({ files })) {
    try { await navigator.share({ files, title: betreff, text }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  dateien.forEach((f) => herunterladen(f.blob, f.name));
  setTimeout(() => { location.href = `mailto:${encodeURIComponent(an)}?subject=${encodeURIComponent(betreff)}&body=${encodeURIComponent(text)}`; }, 400);
  toast('Die Datei ist heruntergeladen – häng sie in deinem Mailprogramm an.');
}
/**
 * Versand-Dialog: { titel, an, betreff, text, pdf: { name, blob() }, xml?: { name, an, erzeugen() }, gesendet?(an) }
 * Vollversion mit Konto: direkt aus Bexeta (Edge Function „versand“). Sonst: eigenes Mailprogramm.
 */
function versandDialog({ titel, an, betreff, text, pdf, xml = null, beilagen = [], gesendet }) {
  const p = state.profil;
  const direkt = !istTest() && cloud.angemeldet();
  const antwortAn = p.email || cloud.nutzer()?.email || '';
  oeffneDialog(`<h2>${esc(titel)}</h2>
    ${feld('an', 'An *', an, 'type="email" autocomplete="email" placeholder="kunde@beispiel.de"')}
    ${feld('betreff', 'Betreff', betreff)}
    <div class="feld"><label for="f-text">Nachricht</label><textarea id="f-text" name="text" rows="9">${esc(text)}</textarea></div>
    <div class="versand-anhang"><span aria-hidden="true">📎</span><div><strong>${esc(pdf.name)}</strong><br><small class="hinweis">${pdf.info || 'PDF'}</small></div></div>
    ${beilagen.map((b, i) => `<label class="check"><input type="checkbox" name="beilage${i}" ${b.an ? 'checked' : ''}> <span>🔗 ${b.text}</span></label>`).join('')}
    ${xml ? `<label class="check"><input type="checkbox" name="mitXml" ${xml.an ? 'checked' : ''}> Zusätzlich die <strong>XRechnung</strong> (XML) anhängen <span class="hinweis">– für Behörden</span></label>` : ''}
    ${direkt ? `<label class="check"><input type="checkbox" name="kopie" checked> Kopie an mich${cloud.nutzer()?.email ? ` (${esc(cloud.nutzer().email)})` : ''}</label>
      <p class="hinweis">Absender: „${esc(p.name)} über Bexeta“. Antworten deines Kunden gehen direkt an dich${antwortAn ? ` (${esc(antwortAn)})` : ''}. Die Datei wird nur für den Versand übertragen und nicht gespeichert.</p>`
    : `<p class="hinweis versand-test">${istTest() ? '<strong>Direkt aus Bexeta senden</strong> gibt es in der Vollversion. ' : '<strong>Direkt aus Bexeta senden</strong> kannst du, sobald du mit deinem Konto angemeldet bist (Profil). '}Jetzt geht es über dein eigenes Mailprogramm.</p>`}
    <p class="fehler-text" id="versand-fehler" hidden></p>
    <div class="fuss">${direkt ? '<button type="submit" value="mailprogramm" class="link-btn" formnovalidate>Lieber mit eigenem Mailprogramm</button>' : '<span></span>'}
      <div class="aktionen"><button type="submit" value="abbrechen" formnovalidate>Abbrechen</button><button type="submit" class="primaer" value="senden" id="versand-los">${direkt ? 'Jetzt senden' : 'Mailprogramm öffnen'}</button></div></div>`, {
    async onSubmit(d, form, btn) {
      const fehler = (t) => { Object.assign($('#versand-fehler', form), { textContent: t, hidden: false }); return false; };
      const empfaenger = (d.an || '').trim();
      const dateien = [{ name: pdf.name, blob: await pdf.blob() }];
      const mit = beilagen.filter((b, i) => d[`beilage${i}`]);
      for (const b of mit) dateien.push({ name: b.name, blob: await b.blob() });
      if (xml && d.mitXml) {
        const x = await xml.erzeugen();
        if (x.fehlt) return fehler(`Für die XRechnung fehlt noch: ${x.fehlt.join(', ')}. Tipp: einmal über „XRechnung (XML)…“ erstellen.`);
        dateien.push({ name: xml.name, blob: x.blob });
      }
      if (!direkt || btn?.value === 'mailprogramm') { await mitMailprogramm(empfaenger, d.betreff, d.text, dateien); for (const b of mit) await b.gesendet?.(empfaenger); return true; }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(empfaenger)) return fehler('Bitte gib die E-Mail-Adresse des Empfängers ein.');
      const los = $('#versand-los', form);
      los.disabled = true; los.textContent = 'Wird gesendet …';
      try {
        await cloud.versenden({ an: empfaenger, kopie: !!d.kopie, betreff: d.betreff, text: d.text, absenderName: p.name, antwortAn,
          anhaenge: await Promise.all(dateien.map(async (f) => ({ name: f.name, daten: await alsBase64(f.blob) }))) });
      } catch (e) { los.disabled = false; los.textContent = 'Jetzt senden'; return fehler(e.message); }
      toast(`Gesendet an ${empfaenger} ✓`);
      for (const b of mit) await b.gesendet?.(empfaenger);
      await gesendet?.(empfaenger);
      return true;
    },
  });
}
const versandEintrag = (an) => ({ am: new Date().toISOString(), an });
async function rechnungSenden(r) {
  const p = state.profil;
  const partner = (await Promise.all([r.gekoppeltId, ...(r.gekoppelte || []).map((g) => g.id)].filter(Boolean).map((id) => db.hole('rechnungen', id))))
    .filter((x) => x && x.status !== 'storniert' && x.typ !== 'storno');
  const alsVersendet = (id) => async (an) => {
    const akt = await db.hole('rechnungen', id);
    await db.speichere('rechnungen', { ...akt, status: akt.status === 'offen' ? 'versendet' : akt.status, versand: [...(akt.versand || []), versandEintrag(an)] });
  };
  const k = kunde(r.kundeId) || r.kunde || {};
  const storno = r.typ === 'storno';
  const gruss = `\n\nMit freundlichen Grüßen\n${p.name}`;
  const text = storno
    ? `Guten Tag,\n\nanbei erhalten Sie die Stornorechnung ${r.nummer} zu unserer Rechnung ${r.stornoVon?.nummer || ''}.${gruss}`
    : `Guten Tag,\n\nanbei erhalten Sie unsere ${r.typ === 'abschlag' ? 'Abschlagsrechnung' : 'Rechnung'} ${r.nummer} vom ${datumDe(r.datum)} über ${geld(zahlbetrag(r))}.`
      + `${r.faelligAm ? `\nBitte überweisen Sie den Betrag bis zum ${datumDe(r.faelligAm)}.` : ''}`
      + `${partner.length ? `\n\nAnbei außerdem ${partner.length === 1 ? 'die zugehörige Rechnung' : 'die zugehörigen Rechnungen'} ${partner.map((x) => `${x.nummer} über ${geld(zahlbetrag(x))}`).join(' und ')}.` : ''}`
      + `\n\nDie Rechnung ist eine E-Rechnung: Das PDF enthält die Rechnungsdaten zusätzlich maschinenlesbar.\n\nVielen Dank für Ihren Auftrag!${gruss}`;
  const lw = xrVorgabe(r);
  versandDialog({
    titel: `${dokTitel(r)} ${r.nummer} senden`, an: k.email || '', betreff: `${dokTitel(r).replace(/^E-/, '')} ${r.nummer} – ${r.absender?.name || p.name}`, text,
    pdf: { name: pdfDateiname(r), blob: () => pdfBlob(r), info: 'E-Rechnung (ZUGFeRD) – PDF mit eingebetteten Rechnungsdaten' },
    xml: { name: xrDateiname(r), an: !!lw, erzeugen: () => (lw ? xrechnungBlob(r, lw) : { fehlt: ['die Leitweg-ID'] }) },
    beilagen: storno ? [] : partner.map((x) => ({ name: pdfDateiname(x), blob: () => pdfBlob(x), an: x.kundeId === r.kundeId, gesendet: alsVersendet(x.id),
      text: `Gekoppelte Rechnung <strong>${esc(x.nummer)}</strong> mitschicken <span class="hinweis">(${esc(x.kunde?.name || '')} · ${geld(zahlbetrag(x))})</span>` })),
    gesendet: async (an) => {
      const akt = await db.hole('rechnungen', r.id);
      await db.speichere('rechnungen', { ...akt, status: akt.status === 'offen' ? 'versendet' : akt.status, versand: [...(akt.versand || []), versandEintrag(an)] });
      route();
    },
  });
}
function angebotSenden(a) {
  const p = state.profil;
  const k = kunde(a.kundeId) || a.kunde || {};
  versandDialog({
    titel: `Angebot ${a.nummer} senden`, an: k.email || '', betreff: `Angebot ${a.nummer} – ${p.name}`,
    text: `Guten Tag,\n\nvielen Dank für Ihre Anfrage. Anbei erhalten Sie unser Angebot ${a.nummer} über ${geld(a.bruttoCent)}.${a.gueltigBis ? `\nDas Angebot gilt bis zum ${datumDe(a.gueltigBis)}.` : ''}\n\nWir freuen uns auf Ihren Auftrag.\n\nMit freundlichen Grüßen\n${p.name}`,
    pdf: { name: angebotDateiname(a), blob: () => angebotPdfBlob(a), info: 'Angebot (PDF)' },
    gesendet: async (an) => { const akt = await db.hole('angebote', a.id); await db.speichere('angebote', { ...akt, versand: [...(akt.versand || []), versandEintrag(an)] }); route(); },
  });
}
function mahnungSenden(r, m) {
  const p = state.profil;
  const k = kunde(r.kundeId) || r.kunde || {};
  const titel = mahnTitel(m.stufe);
  versandDialog({
    titel: `${titel} senden`, an: k.email || '', betreff: `${titel} zur Rechnung ${r.nummer} – ${p.name}`,
    text: `Guten Tag,\n\nanbei erhalten Sie eine ${titel} zu unserer Rechnung ${r.nummer} vom ${datumDe(r.datum)}.\nBitte überweisen Sie den offenen Betrag bis zum ${datumDe(m.frist)}. Sollte sich Ihre Zahlung mit diesem Schreiben überschnitten haben, betrachten Sie es bitte als gegenstandslos.\n\nMit freundlichen Grüßen\n${p.name}`,
    pdf: { name: mahnDateiname(r, m), blob: () => mahnungPdf(r, m), info: `${titel} (PDF)` },
  });
}

async function zeigeRechnungen() {
  const sort = state.rSort || { feld: 'datum', richtung: 'desc' };
  const rechnungen = await db.alle('rechnungen');
  const wert = (r) => (sort.feld === 'betrag' ? r.bruttoCent : `${r.datum}|${r.erstelltAm || ''}`);
  rechnungen.sort((a, b) => (wert(a) > wert(b) ? 1 : wert(a) < wert(b) ? -1 : 0) * (sort.richtung === 'asc' ? 1 : -1));
  const offenSumme = rechnungen.filter((r) => istOffen(r) && !r.test).reduce((s, r) => s + zahlbetrag(r), 0);
  const tests = rechnungen.filter((r) => r.test).length;
  const ueberfaellig = rechnungen.filter((r) => tageUeberfaellig(r)).length;
  const kopf = (feldName, label) => `<button type="button" class="sortieren" data-sort="${feldName}">${label}${sort.feld === feldName ? (sort.richtung === 'asc' ? ' ▲' : ' ▼') : ''}</button>`;
  view.innerHTML = `${testHinweisHtml(tests)}${umschalter('rechnungen')}
    <div class="kopf"><a class="btn primaer" href="#rechnung-neu">+ Neue E-Rechnung</a>
      <div><h1>E-Rechnungen</h1><p class="hinweis" style="margin:4px 0 0">Ausgangsrechnungen${offenSumme ? ` · offen: <strong class="betrag">${geld(offenSumme)}</strong>` : ''}${ueberfaellig ? ` · <span class="rot">${ueberfaellig} überfällig</span>` : ''}</p></div>
      ${rechnungen.length ? '<button type="button" class="klein export-knopf" id="export-stb">Export für Steuerberater</button>' : ''}</div>
    <div class="karte tabelle-wrap">${rechnungen.length ? `<table class="tabelle"><thead><tr><th>Nr.</th><th>Kunde</th><th>${kopf('datum', 'Datum')}</th><th class="nur-breit">Projekt</th><th>Status</th><th class="r">${kopf('betrag', 'Brutto')}</th><th class="nur-breit"></th></tr></thead><tbody>
      ${rechnungen.map((r) => `<tr class="klickbar" data-id="${r.id}"><td class="nw"><a class="link" href="#rechnung?id=${r.id}">${esc(r.nummer)}</a>${r.typ && r.typ !== 'storno' ? `<br><span class="hinweis klein-typ">${DOK_TITEL[r.typ]}</span>` : ''}</td><td>${esc(r.kunde.name)}</td><td class="nw">${datumKurz(r.datum)}</td>
        <td class="nur-breit">${esc(r.projektName || '—')}</td><td>${r.test ? '<span class="badge test">Test</span> ' : ''}<span class="badge ${r.status}">${STATUS_TEXT[r.status] || r.status}</span>${tageUeberfaellig(r) ? ` <span class="badge ueberfaellig">${r.mahnungen?.length ? mahnTitel(r.mahnungen.length) : 'überfällig'}</span>` : ''}</td><td class="r betrag">${geld(zahlbetrag(r))}</td>
        <td class="nur-breit">${r.typ === 'storno' ? '' : `<button type="button" class="link-btn" data-dup="${r.id}">duplizieren</button>`}</td></tr>`).join('')}
      </tbody></table>` : '<div class="leer">Noch keine E-Rechnungen erstellt.<br>Im Kalender (Zeit) Arbeitstage eintragen und dort auf „E-Rechnung erstellen“ tippen.</div>'}</div>`;
  $$('[data-sort]', view).forEach((b) => b.onclick = () => {
    const f2 = b.dataset.sort;
    state.rSort = { feld: f2, richtung: sort.feld === f2 && sort.richtung === 'desc' ? 'asc' : 'desc' };
    zeigeRechnungen();
  });
  $$('tr[data-id]', view).forEach((tr) => tr.onclick = (e) => { if (!e.target.closest('[data-dup], a')) location.hash = `#rechnung?id=${tr.dataset.id}`; });
  $$('[data-dup]', view).forEach((b) => b.onclick = () => { state.vorlage = rechnungen.find((r) => r.id === b.dataset.dup); location.hash = '#rechnung-neu'; });
  $('#export-stb')?.addEventListener('click', exportDialog);
  $$('[data-lizenz]', view).forEach((b) => b.onclick = lizenzDialog);
  if (!istTest() && tests) {
    const k = document.createElement('p'); k.className = 'hinweis';
    k.innerHTML = `${tests} Test-Rechnung${tests === 1 ? '' : 'en'} aus der Testversion. <button type="button" class="link-btn" id="tests-weg">Alle Test-Rechnungen löschen</button>`;
    view.append(k);
    $('#tests-weg').onclick = async () => {
      if (!(await bestaetige(`${tests} Test-Rechnung(en) endgültig löschen? Das betrifft nur Rechnungen mit „TEST-“-Nummer.`))) return;
      for (const r of rechnungen.filter((x) => x.test)) { await db.loesche('rechnungen', r.id); await db.loesche('pdfs', r.id); }
      toast('Test-Rechnungen gelöscht.'); route();
    };
  }
}

/** HTML-Abbild der Rechnung – für die Live-Vorschau beim Schreiben und die Ansicht einer fertigen Rechnung. */
function rechnungsblattHtml(r) {
  const s = berechne(r.positionen, r.steuerart, r.rabattProzent);
  const storno = r.typ === 'storno';
  const g = (c) => geld(storno ? -c : c);
  const a = r.absender || {};
  const k = r.kunde || {};
  const mitMwst = s.art.kategorie === 'S';
  const mehrereKat = new Set(s.zeilen.map(kategorieVon)).size > 1;
  const meta = [];
  const ang = r.typ === 'angebot';
  if (storno && r.stornoVon) meta.push(['Storniert wird', `Rechnung ${r.stornoVon.nummer} vom ${datumDe(r.stornoVon.datum)}`]);
  if (ang) meta.push(['Gültig bis', datumDe(r.gueltigBis)]);
  else if (r.leistungsmonat) meta.push(['Leistungsdatum', monatsBereich(r.leistungsmonat, r.leistungsmonatBis) + (r.leistungstage ? ` – ${r.leistungstage}` : '')]);
  if (r.leistungszeitraum && !ang) meta.push(['Leistungszeitraum', r.leistungszeitraum]);
  if (r.projektName) meta.push(['Projekt', r.projektName]);
  const des = designVon(a.design);
  return `<div class="blatt-innen ${des.schrift === 'serif' ? 'blatt-serif' : ''}" style="--blatt-ak:${des.akzent}">${r.test ? '<div class="wasserzeichen" aria-hidden="true">TESTVERSION</div>' : ''}
    ${a.logo ? `<img class="blatt-logo" src="${esc(a.logo)}" alt="">` : ''}
    <div class="blatt-kopf">
      <div><strong>${esc(a.name || '— eigene Firmendaten unter Profil —')}</strong><br>${esc(a.strasse || '')}<br>${esc([a.plz, a.ort].filter(Boolean).join(' '))}
        ${a.steuernummer || a.ustId ? `<div class="hinweis">${[a.steuernummer && 'Steuernummer: ' + esc(a.steuernummer), a.ustId && 'USt-IdNr.: ' + esc(a.ustId)].filter(Boolean).join(' · ')}</div>` : ''}</div>
      <div class="r"><strong>${esc(k.name || '— Kunde wählen —')}</strong><br>${esc(k.strasse || '')}<br>${esc([k.plz, k.ort].filter(Boolean).join(' '))}
        ${k.land && k.land !== 'DE' ? '<br>' + esc(LAENDER[k.land] || k.land) : ''}${k.kundennummer ? `<div class="hinweis">Kundennr.: ${esc(k.kundennummer)}</div>` : ''}</div>
    </div>
    <h3 class="blatt-titel">${ang ? 'Angebot' : (DOK_TITEL[r.typ] || 'Rechnung').replace('E-', '')} ${esc(r.nummer || '')}</h3>
    <div class="blatt-meta"><div>${ang ? 'Angebotsdatum' : 'Rechnungsdatum'}: ${datumKurz(r.datum)}</div>${meta.map(([l, w]) => `<div><strong>${l}:</strong> ${esc(w)}</div>`).join('')}
      ${r.zahlungszielTage && !ang && !storno ? `<div>Zahlungsziel: ${r.zahlungszielTage} Tage${r.faelligAm ? ` (bis ${datumKurz(r.faelligAm)})` : ''}</div>` : ''}</div>
    <div class="tabelle-wrap"><table class="tabelle"><thead><tr><th>Pos.</th><th>Beschreibung</th><th>Menge</th><th class="r">Preis</th><th class="r">MwSt</th><th class="r">Gesamt</th></tr></thead><tbody>
      ${s.zeilen.length ? s.zeilen.map((p, i) => `${mehrereKat && (i === 0 || kategorieVon(s.zeilen[i - 1]) !== kategorieVon(p)) ? `<tr class="kat-zeile"><td colspan="6">${KATEGORIEN[kategorieVon(p)]}</td></tr>` : ''}<tr><td>${i + 1}</td><td>${esc(p.beschreibung)}</td><td class="nw">${zahl(p.menge)} ${esc(einheitLang(p.einheit, p.menge))}</td>
        <td class="r betrag">${g(Math.round(Number(p.einzelpreis) * 100))}</td><td class="r">${mitMwst ? zahl(p.mwstSatz) + ' %' : '–'}</td><td class="r betrag">${g(p.nettoCent)}</td></tr>`).join('')
        : '<tr><td colspan="6" class="hinweis">Noch keine Position eingetragen.</td></tr>'}
    </tbody></table></div>
    <div class="summen" style="margin-top:12px">${s.rabattCent ? `<div><span>Summe Positionen</span><span class="betrag">${g(s.positionenCent)}</span></div>
      <div><span>abzgl. ${zahl(s.rabattProzent)} % Rabatt</span><span class="betrag">${g(-s.rabattCent)}</span></div>` : ''}<div><span>Netto</span><span class="betrag">${g(s.nettoCent)}</span></div>
      ${mitMwst ? s.steuerGruppen.map((sg) => `<div><span>MwSt ${zahl(sg.satz)} %</span><span class="betrag">${g(sg.steuerCent)}</span></div>`).join('') : ''}
      <div class="gesamt"><span>Brutto</span><span class="betrag">${g(s.bruttoCent)}</span></div>
      ${(r.abschlaege || []).map((e) => `<div><span>abzgl. Abschlagsrechnung ${esc(e.nummer)} vom ${datumKurz(e.datum)}<br><small class="hinweis">netto ${geld(e.nettoCent)} + MwSt. ${geld(e.mwstCent)}</small></span><span class="betrag">${g(-e.bruttoCent)}</span></div>`).join('')}
      ${vorauszahlungCent(r) ? `<div class="gesamt"><span>Noch zu zahlen</span><span class="betrag">${g(s.bruttoCent - vorauszahlungCent(r))}</span></div>` : ''}</div>
    ${(() => {
      const a2 = r.absender || {}; const betragCent = s.bruttoCent - vorauszahlungCent(r);
      if (ang || storno || !a2.iban || a2.girocode === false || betragCent <= 0) return '';
      try { return `<div class="blatt-giro">${qrSvg(giroCodeText({ name: a2.kontoinhaber || a2.name, iban: a2.iban, bic: a2.bic, betragCent, zweck: `Rechnung ${r.nummer || ''}` }), 92)}<span class="hinweis">GiroCode – mit der Banking-App scannen und bezahlen</span></div>`; } catch { return ''; }
    })()}
    ${s.art.hinweis ? `<p class="hinweis">${esc(s.art.hinweis)}</p>` : ''}
    ${storno ? `<p>Hiermit stornieren wir die Rechnung ${esc(r.stornoVon?.nummer || '')} vom ${datumDe(r.stornoVon?.datum)} vollständig. Bereits gezahlte Beträge erstatten wir Ihnen.</p>` : ''}
    ${r.ausweis35a && !ang ? (() => { const ak = arbeitskosten35a(r.positionen, r.steuerart, r.rabattProzent); return ak ? `<p>Im Rechnungsbetrag enthaltene Arbeits-, Maschinen- und Fahrtkosten nach § 35a EStG: <strong>${g(ak)}</strong>${mitMwst ? ' (inkl. MwSt.)' : ''}.</p>` : ''; })() : ''}
    ${(() => { const sk = !ang && !storno ? skontoVon(r, s.bruttoCent - vorauszahlungCent(r)) : null; return sk ? `<p>Bei Zahlung bis zum ${datumDe(sk.bis)} gewähren wir ${zahl(sk.prozent)} % Skonto – Sie überweisen dann nur ${geld(sk.zahlbetragCent)}.</p>` : ''; })()}
    ${ang ? `<p>Dieses Angebot gilt bis zum ${datumDe(r.gueltigBis)}. Wir freuen uns auf Ihren Auftrag.</p>` : ''}
    ${r.notiz ? `<p>${esc(r.notiz)}</p>` : ''}</div>`;
}

async function zeigeRechnung(params) {
  const r = await db.hole('rechnungen', params.get('id'));
  if (!r) { view.innerHTML = '<div class="karte leer">E-Rechnung nicht gefunden.<br><br><a class="btn" href="#rechnungen">Zur Liste</a></div>'; return; }
  view.innerHTML = `
    <div class="kopf"><div><h1>${dokTitel(r)} ${esc(r.nummer)}</h1>
      <p class="hinweis" style="margin:4px 0 0"><span class="badge ${r.status}">${STATUS_TEXT[r.status] || r.status}</span> · ${esc(STEUERARTEN[r.steuerart].label)}${r.bezahltAm && r.status === 'bezahlt' ? ` · bezahlt am ${datumKurz(r.bezahltAm)}` : ''}
        ${r.stornoVon ? ` · storniert <a class="link" href="#rechnung?id=${r.stornoVon.id}">${esc(r.stornoVon.nummer)}</a>` : ''}${r.stornoId ? ` · storniert durch <a class="link" href="#rechnung?id=${r.stornoId}">${esc(r.stornoNummer)}</a>` : ''}
        ${r.gekoppeltId ? ` · 🔗 gekoppelt mit <a class="link" href="#rechnung?id=${r.gekoppeltId}">${esc(r.gekoppeltNummer)}</a>` : ''}${r.gekoppelte?.length ? ` · 🔗 gekoppelt mit ${r.gekoppelte.map((g) => `<a class="link" href="#rechnung?id=${g.id}">${esc(g.nummer)}</a>`).join(', ')}` : ''}</p></div>
      <div class="pdf-knopf"><span class="pdf-reihe"><button class="primaer" data-a="senden">Per E-Mail senden</button><button data-a="pdf">E-Rechnung speichern (PDF)</button></span><span class="hinweis">normal lesbar + E-Rechnung eingebettet</span>
        <span class="aktionen"><button type="button" class="link-btn" data-a="teilen">Teilen…</button><button type="button" class="link-btn" data-a="xrechnung">XRechnung (XML)…</button></span></div></div>
    ${r.versand?.length ? `<p class="hinweis versand-info">✓ Gesendet ${r.versand.map((v) => `am ${datumKurz(v.am.slice(0, 10))} an ${esc(v.an)}`).join(', ')}</p>` : ''}
    <div class="karte rechnungsblatt">${rechnungsblattHtml(r)}</div>
    ${mahnBereichHtml(r)}
    <div class="aktionen" style="margin-top:16px">
      ${r.status === 'offen' ? '<button data-a="versendet">Als versendet markieren</button>' : ''}
      ${r.status === 'offen' || r.status === 'versendet' ? `<span class="aktionen"><input type="date" id="bezahlt-am" value="${heute()}" style="width:auto" aria-label="Zahlungsdatum" title="Tatsächliches Zahlungsdatum"><button data-a="bezahlt">Als bezahlt markieren</button></span>` : ''}
      ${r.status === 'bezahlt' ? '<button data-a="offen">Wieder auf offen</button>' : ''}
      ${r.typ === 'storno' ? '' : '<button data-a="dup">Duplizieren</button>'}
      ${r.test ? '<button data-a="test-loeschen" class="gefahr">Test-Rechnung löschen</button>' : r.status !== 'storniert' && r.typ !== 'storno' ? '<button data-a="storno" class="gefahr">Stornieren…</button>' : ''}
      <a class="btn" href="#rechnungen">Zur Liste</a>
    </div>
    <p class="hinweis">${r.typ === 'storno' ? 'Diese Stornorechnung hebt die ursprüngliche Rechnung vollständig auf.' : 'Erstellte E-Rechnungen sind festgeschrieben (GoBD). Zum Korrigieren: stornieren (dabei entsteht eine Stornorechnung mit eigener Nummer) und mit „Duplizieren“ neu erstellen.'}</p>`;
  $$('[data-mahn-pdf]', view).forEach((b) => b.onclick = async () => {
    const m = r.mahnungen[Number(b.dataset.mahnPdf)];
    try { await teilen(await mahnungPdf(r, m), mahnDateiname(r, m), `${mahnTitel(m.stufe)} ${r.nummer}`); } catch (e) { console.error(e); toast(e.message); }
  });
  $$('[data-mahn-senden]', view).forEach((b) => b.onclick = () => mahnungSenden(r, r.mahnungen[Number(b.dataset.mahnSenden)]));
  $$('[data-a]', view).forEach((b) => b.onclick = async () => {
    try {
      const a = b.dataset.a;
      if (a === 'pdf') herunterladen(await pdfBlob(r), pdfDateiname(r));
      if (a === 'teilen') await teilen(await pdfBlob(r), pdfDateiname(r), `E-Rechnung ${r.nummer}`);
      if (a === 'senden') await rechnungSenden(r);
      if (a === 'xrechnung') xrechnungDialog(r);
      if (a === 'versendet' || a === 'offen') { await db.speichere('rechnungen', { ...r, status: a, bezahltAm: null }); route(); }
      if (a === 'bezahlt') { await db.speichere('rechnungen', { ...r, status: 'bezahlt', bezahltAm: $('#bezahlt-am').value || heute() }); toast('Als bezahlt markiert.'); route(); }
      if (a === 'dup') { state.vorlage = r; location.hash = '#rechnung-neu'; }
      if (a === 'mahnung') mahnungDialog(r);
      if (a === 'test-loeschen') {
        if (!(await bestaetige(`Test-Rechnung ${r.nummer} löschen?`))) return;
        await db.loesche('rechnungen', r.id); await db.loesche('pdfs', r.id); toast('Gelöscht.'); location.hash = '#rechnungen';
      }
      if (a === 'storno') {
        if (!(await bestaetige(`E-Rechnung ${r.nummer} stornieren?\n\nEs wird eine Stornorechnung mit eigener Nummer erstellt, die diese Rechnung vollständig aufhebt (GoBD). Die Zeiteinträge werden wieder abrechenbar.`))) return;
        b.disabled = true; b.textContent = 'Erstelle Stornorechnung …';
        const sr = await stornoErstellen(r);
        toast(`Stornorechnung ${sr.nummer} erstellt.`);
        location.hash = `#rechnung?id=${sr.id}`;
      }
    } catch (e) { console.error(e); toast(e.message); }
  });
}

// ---------- Rechnung schreiben ----------
/** Tage kompakt: "16.–18.11., 20.11.2026" – aufeinanderfolgende Tage zusammengefasst, Jahr nur einmal. */
function tageListe(daten) {
  const d = [...new Set(daten)].sort();
  if (!d.length) return '';
  const einJahr = d.every((x) => x.slice(0, 4) === d[0].slice(0, 4));
  const laeufe = [];
  for (const x of d) { const l = laeufe.at(-1); if (l && plusTage(l.bis, 1) === x) l.bis = x; else laeufe.push({ von: x, bis: x }); }
  const tm = (x) => `${x.slice(8)}.${x.slice(5, 7)}.`;
  return laeufe.map((l, i) => {
    const letzter = i === laeufe.length - 1;
    const ende = !einJahr || letzter ? datumDe(l.bis) : tm(l.bis);
    if (l.von === l.bis) return ende;
    const anfang = l.von.slice(0, 7) === l.bis.slice(0, 7) ? `${l.von.slice(8)}.` : (einJahr ? tm(l.von) : datumDe(l.von));
    return `${anfang}–${ende}`;
  }).join(', ');
}
const einheitLang = (einheit, menge) => (einheit === 'Tag' ? (Number(menge) === 1 ? 'Tag' : 'Tage') : einheit === 'Stunden' ? 'Std.' : einheit);

/**
 * Arbeitstage -> Rechnungspositionen. Hauptarbeit und jeder Posten (Azubi, Anfahrt, Material …) werden über
 * alle Tage zusammengefasst ("Azubi – 16.–18.11.2026 · 22,5 Std.") und nach Kategorie sortiert.
 */
function positionenAusEintraegen(eintraege, zusammenfassen) {
  const teile = [];
  for (const z of [...eintraege].sort((a, b) => a.datum.localeCompare(b.datum))) {
    const p = projekt(z.projektId);
    const std = z.art === 'stunden';
    const titel = hauptName(p);
    const zusatz = (p?.name && titel !== p.name ? ` · ${p.name}` : '') + (z.beschreibung ? ` · ${z.beschreibung}` : '');
    teile.push({ key: `h|${z.projektId}|${z.art}|${z.beschreibung || ''}`, titel, zusatz, einheit: std ? 'Std.' : 'Tag', menge: std ? z.stunden : z.tage,
      preis: satzVon(p, z.art), mwstSatz: leistung(p?.leistungId)?.mwstSatz ?? 19, kategorie: 'arbeit', datum: z.datum, id: z.id });
    for (const po of z.posten || []) {
      teile.push({ key: `p|${z.projektId}|${po.leistungId || po.bezeichnung}|${po.einheit}|${num(po.einzelpreis)}`, titel: po.bezeichnung || 'Posten', zusatz: '',
        einheit: po.einheit, menge: postenMenge(po, z.stunden), preis: num(po.einzelpreis), mwstSatz: po.mwstSatz ?? 19, kategorie: kategorieVon(po), datum: z.datum, id: z.id });
    }
  }
  const gruppen = new Map();
  for (const t of teile) {
    const key = zusammenfassen ? t.key : `${t.key}|${t.datum}`;
    const g = gruppen.get(key) || { ...t, key, menge: 0, daten: [], ids: [] };
    g.menge += Number(t.menge) || 0; g.daten.push(t.datum); if (!g.ids.includes(t.id)) g.ids.push(t.id);
    gruppen.set(key, g);
  }
  return [...gruppen.values()].sort(katSort).map((g) => ({
    key: g.key, haupt: g.key.startsWith('h|'), beschreibung: `${g.titel}${g.zusatz} – ${tageListe(g.daten)}`, kurz: g.titel,
    menge: Math.round(g.menge * 100) / 100, einheit: g.einheit, einzelpreis: g.preis, mwstSatz: g.mwstSatz, kategorie: g.kategorie, ids: g.ids,
  }));
}
const katSort = (a, b) => KATEGORIE_REIHE.indexOf(kategorieVon(a)) - KATEGORIE_REIHE.indexOf(kategorieVon(b));

const merkbar = (p) => !p.ids && p.beschreibung.trim() && !state.leistungen.some((l) => l.name.toLowerCase() === p.beschreibung.trim().toLowerCase());
const leerePosition = () => ({ beschreibung: '', menge: 1, einheit: 'Tag', einzelpreis: 0, mwstSatz: 19 });
const letzterTagImMonat = (ym) => { const [y, m] = ym.split('-').map(Number); return iso(new Date(y, m, 0)); };

/**
 * Letzter Check-up vor dem Erstellen (wie in der Buchhaltung): ein roter Pfeil wandert nacheinander über die
 * wichtigen Stellen, eine rote Sprechblase sagt, was zu prüfen ist. Jede Stelle wird direkt in der roten Blase
 * bestätigt („✓ Check – weiter“), nichts läuft von selbst weiter. „Nochmal ändern“ bricht ab, erst der letzte Haken erstellt.
 * schritte: [{ ziel: Element, frage, info, warn?, dauer?, ende?, oben? }]
 */
function pruefDurchgang(schritte, { okText, onOk }) {
  schritte = schritte.filter((s) => s.ziel);
  document.querySelectorAll('.checkup-pfeil, .checkup-blase, .checkup-leiste').forEach((e) => e.remove());
  const pfeil = document.createElement('div'); pfeil.className = 'checkup-pfeil';
  pfeil.innerHTML = '<svg viewBox="0 0 60 32" width="60" height="32" aria-hidden="true"><path d="M2 16h44M34 4l14 12-14 12" fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const blase = document.createElement('div'); blase.className = 'checkup-blase'; blase.setAttribute('role', 'status'); blase.setAttribute('aria-live', 'polite');
  document.body.append(pfeil, blase);
  let index = 0, markiert = null;

  function platzieren() {
    if (!markiert) return;
    const r = markiert.getBoundingClientRect();
    const bw = blase.offsetWidth, bh = blase.offsetHeight;
    if (schritte[index]?.oben) {   // Knopf unten im Bild: Pfeil zeigt von oben drauf, Blase darüber
      pfeil.style.left = `${r.left + r.width / 2 - 30}px`; pfeil.style.top = `${r.top - 74}px`;
      blase.style.left = `${Math.min(innerWidth - bw - 12, Math.max(12, r.left + r.width / 2 - bw / 2))}px`;
      blase.style.top = `${Math.max(8, r.top - 84 - bh)}px`;
      return;
    }
    const y = r.top + Math.min(r.height, 60) / 2;
    pfeil.style.top = `${y - 16}px`; pfeil.style.left = `${Math.max(4, r.left - 70)}px`;
    blase.style.left = `${Math.min(innerWidth - bw - 12, Math.max(12, r.left - 8))}px`;
    blase.style.top = `${r.bottom + 10}px`;
  }
  function zeigen() {
    const s = schritte[index];
    markiert?.classList.remove('checkup-ziel');
    markiert = s.ziel; markiert.classList.add('checkup-ziel');
    markiert.scrollIntoView({ behavior: 'smooth', block: 'center' });
    pfeil.classList.toggle('runter', !!s.oben);
    blase.innerHTML = `<small class="checkup-schritt">Letzter Check ${index + 1} von ${schritte.length}</small><b>${esc(s.frage)}</b><span>${esc(s.info || '')}</span>
      <div class="checkup-knoepfe">${s.ende ? `<button type="button" class="checkup-ok" data-cu="ok">${esc(okText)}</button>` : '<button type="button" class="checkup-weiter" data-cu="weiter">✓ Check – weiter</button>'}
        <button type="button" class="checkup-zurueck" data-cu="zurueck">Nochmal ändern</button></div>`;
    blase.classList.toggle('warn', !!s.warn);
    blase.querySelector('[data-cu="weiter"]')?.addEventListener('click', weiter);
    blase.querySelector('[data-cu="zurueck"]').onclick = beenden;
    const ok = blase.querySelector('[data-cu="ok"]'); if (ok) ok.onclick = () => { beenden(); onOk(); };
    pfeil.classList.remove('rein'); void pfeil.offsetWidth; pfeil.classList.add('rein');
    platzieren(); [150, 380, 700].forEach((ms) => setTimeout(platzieren, ms));
    blase.querySelector('.checkup-knoepfe button').focus({ preventScroll: true });   // Enter = bestätigen
  }
  function weiter() { if (index < schritte.length - 1) { index++; zeigen(); } }
  function beenden() {
    markiert?.classList.remove('checkup-ziel');
    pfeil.remove(); blase.remove();
    document.removeEventListener('scroll', platzieren, true); removeEventListener('resize', platzieren);
    document.removeEventListener('keydown', taste); removeEventListener('hashchange', beenden);
  }
  function taste(e) { if (e.key === 'Escape') beenden(); }
  document.addEventListener('scroll', platzieren, { capture: true, passive: true }); addEventListener('resize', platzieren);   // capture: auch wenn ein inneres Element scrollt
  document.addEventListener('keydown', taste); addEventListener('hashchange', beenden);
  if (!schritte.length) { beenden(); return onOk(); }
  zeigen();
}

/**
 * Gekoppelte Vorlagen (Vorlage A „🔗 + B“): Nach der Rechnung aus A entsteht eine zweite aus B –
 * mit denselben Tagen bzw. Stunden, B's Preis und B's täglichen Posten. Eine je gekoppelter Vorlage.
 */
function kopplungenFuer(rechnung, eintraege) {
  const jeB = new Map();
  for (const z of eintraege) {
    const b = projekt(projekt(z.projektId)?.gekoppeltMit);
    if (!b || b.id === z.projektId) continue;
    const v = { ...vorbelegung(b, z.datum), id: `kopplung-${z.id}`, tage: z.art === 'tag' ? z.tage : 1, beschreibung: '' };
    if (v.art === 'stunden' && z.art === 'stunden') Object.assign(v, { start: z.start, ende: z.ende, pauseMin: z.pauseMin, stunden: z.stunden });
    v.posten = v.posten.map((po) => ({ ...po, menge: postenMenge(po, v.stunden) }));
    (jeB.get(b.id) || jeB.set(b.id, []).get(b.id)).push(v);
  }
  return [...jeB.entries()].map(([bid, virt]) => {
    const b = projekt(bid);
    return {
      vonId: rechnung.id, vonNummer: rechnung.nummer, name: b.name, geschaeft: b.geschaeft || null,
      kundeId: b.kundeId || rechnung.kundeId, datum: rechnung.datum,
      positionen: positionenAusEintraegen(virt, true).map(({ ids, ...p }) => p),
      leistungstage: tageListe(virt.map((v) => v.datum)), leistungVon: rechnung.leistungVon, leistungBis: rechnung.leistungBis,
      leistungsmonat: rechnung.leistungsmonat, leistungsmonatBis: rechnung.leistungsmonatBis, projektName: rechnung.projektName || '',
    };
  });
}

async function zeigeNeueRechnung(params, alsAngebot = false) {
  const schonTests = await testAnzahl();
  if (istTest() && !alsAngebot && schonTests >= TEST_LIMIT) return testLimitErreicht();
  if (!state.kunden.length) {
    view.innerHTML = `<div class="karte leer">Noch kein Kunde vorhanden.<br><br><button class="primaer" id="k-neu">+ Ersten Kunden anlegen</button></div>`;
    $('#k-neu').onclick = () => kundeDialog({}, (k) => { if (k) zeigeNeueRechnung(new URLSearchParams(`kunde=${k.id}`)); });
    return;
  }
  const alleEintraege = await db.alle('zeiteintraege');
  const offen = alsAngebot ? [] : alleEintraege.filter((z) => !z.rechnungId && istAbrechenbar(z));
  const kundeVon = kundeVonEintrag;
  const kundenMitOffen = [...new Set(offen.map(kundeVon).filter(Boolean))];
  const vor = state.vorauswahl; state.vorauswahl = null; // aus dem Kalender
  const vorlage = state.vorlage; state.vorlage = null;   // "Duplizieren", Angebot kopieren, Angebot → Abschlags-/Schlussrechnung
  // Gekoppelte Zweit-Rechnung (z. B. Schnittplatz zur Editor-Rechnung): kommt direkt nach dem Erstellen der ersten
  const kopplung = alsAngebot ? null : state.kopplungen?.[0] || null;
  const ausAngebot = !alsAngebot && vorlage?.typ === 'angebot' ? vorlage : null;
  const abschlagVon = !alsAngebot && vorlage?.typ === 'abschlag' ? vorlage : null;
  const ausVorlage = !alsAngebot && vorlage?.typ === 'ausVorlage' ? vorlage : null;   // „Rechnung daraus“ (Rechnungsvorlagen)
  // Schlussrechnung: bereits gestellte Abschlagsrechnungen zu diesem Angebot werden abgezogen
  const abschlaege = ausAngebot ? (await db.alle('rechnungen')).filter((x) => x.angebotId === ausAngebot.id && x.typ === 'abschlag' && x.status !== 'storniert')
    .sort((x, y) => x.datum.localeCompare(y.datum)).map(abschlagEintrag) : [];

  const f = {
    nummer: '', nummerAuto: '',
    kundeId: vorlage?.kundeId || vor?.kundeId || params.get('kunde') || kundenMitOffen[0] || state.kunden[0].id,
    datum: heute(), zahlungszielTage: (ausAngebot ? null : vorlage?.zahlungszielTage) ?? state.profil.zahlungszielTage ?? 14,
    gueltigTage: (alsAngebot && vorlage?.gueltigTage) || state.profil.angebotGueltigTage || 30,
    rabattProzent: vorlage?.rabattProzent || '',
    skontoProzent: (ausAngebot ? null : vorlage?.skontoProzent) ?? state.profil.skontoProzent ?? '',
    skontoTage: (ausAngebot ? null : vorlage?.skontoTage) ?? state.profil.skontoTage ?? '',
    brutto: !!state.profil.bruttoPreise,
    leistungsmonat: vorlage?.leistungsmonat || '', leistungsmonatBis: vorlage?.leistungsmonatBis || '',
    leistungstage: '', projektName: vorlage?.projektName || '', notiz: vorlage?.notiz || '',
    steuerart: vorlage?.steuerart || null, zusammenfassen: true,
    ausgewaehlt: vor ? new Set(vor.ids) : (vorlage ? new Set() : null),
    positionen: vorlage ? vorlage.positionen.map((p) => ({ ...p })) : [],
    manuell: vorlage && !ausAngebot && !abschlagVon ? { leistungsmonat: true, projektName: true } : ausAngebot || abschlagVon ? { projektName: true } : {},
    // nur beim Duplizieren einer Rechnung übernehmen – sonst entscheidet die App (Privatkunde + Arbeitszeit)
    ausweis35a: vorlage && !alsAngebot && !ausAngebot && !abschlagVon ? (vorlage.ausweis35a ?? null) : null,
    gewaehlt: [], ohne: new Set(), // ohne = bewusst entfernte Posten aus der Zeiterfassung
    geschaeft: vorlage?.geschaeft || null,
  };
  if (kopplung) Object.assign(f, {
    kundeId: kopplung.kundeId, datum: kopplung.datum, ausgewaehlt: new Set(), positionen: kopplung.positionen.map((p) => ({ ...p })),
    leistungsmonat: kopplung.leistungsmonat, leistungsmonatBis: kopplung.leistungsmonatBis, projektName: kopplung.projektName,
    manuell: { leistungsmonat: true, projektName: true, geschaeft: true }, geschaeft: kopplung.geschaeft,
  });
  const kandidaten = () => offen.filter((z) => kundeVon(z) === f.kundeId).sort((a, b) => a.datum.localeCompare(b.datum));
  /** Aus Vorlage: geänderte Tage der Hauptposition (z. B. 3 Tage Editor) gelten auch für die gekoppelte Rechnung. */
  const vorlageTagMitMenge = () => {
    const tag = vorlageTag(projekt(ausVorlage.vorlageId));
    const haupt = f.positionen.find((x) => x.haupt);
    if (tag.art === 'tag' && haupt && num(haupt.menge) > 0) tag.tage = num(haupt.menge);
    return tag;
  };

  // Positionen aus den gewählten Zeiteinträgen neu aufbauen (freie Positionen bleiben erhalten)
  function syncZeit() {
    const kand = kandidaten();
    if (f.ausgewaehlt === null) f.ausgewaehlt = new Set(kand.map((z) => z.id));
    f.gewaehlt = kand.filter((z) => f.ausgewaehlt.has(z.id));
    const frei = f.positionen.filter((p) => !p.ids && (p.beschreibung.trim() || p.einzelpreis));
    f.positionen = [...positionenAusEintraegen(f.gewaehlt, f.zusammenfassen).filter((p) => !f.ohne.has(p.key)), ...frei];
    if (f.reihe) { const rang = (p) => { const r = f.reihe.indexOf(p.key || p); return r < 0 ? 1e6 : r; }; f.positionen.sort((a, b) => rang(a) - rang(b)); }
    if (!f.positionen.length) f.positionen.push(leerePosition());
    const daten = f.gewaehlt.map((z) => z.datum).sort();
    f.leistungstage = daten.length || !kopplung ? tageListe(daten) : kopplung.leistungstage;
    if (!f.manuell.geschaeft && f.gewaehlt.length) f.geschaeft = f.gewaehlt.map((z) => gfId(projekt(z.projektId)?.geschaeft)).find(Boolean) || null;
    if (!f.manuell.leistungsmonat) {
      f.leistungsmonat = daten[0]?.slice(0, 7) || f.leistungsmonat || f.datum.slice(0, 7);
      f.leistungsmonatBis = daten.length && daten.at(-1).slice(0, 7) !== daten[0].slice(0, 7) ? daten.at(-1).slice(0, 7) : '';
    }
    if (!f.manuell.projektName) {
      const namen = [...new Set(f.gewaehlt.map((z) => projekt(z.projektId)?.name).filter(Boolean))];
      f.projektName = namen.length === 1 ? namen[0] : '';
    }
  }

  function entwurf() {
    const k = kunde(f.kundeId) || {};
    const mitMwst = STEUERARTEN[f.steuerart].kategorie === 'S';
    const pos = f.positionen.filter((p) => p.beschreibung.trim() || p.einzelpreis);
    const daten = f.gewaehlt.map((z) => z.datum).sort();
    return {
      ...(istTest() ? { test: true } : {}),
      ...(alsAngebot ? { typ: 'angebot', gueltigTage: num(f.gueltigTage), gueltigBis: plusTage(f.datum, num(f.gueltigTage)) } : {}),
      ...(abschlagVon ? { typ: 'abschlag' } : {}),
      ...(abschlaege.length ? { typ: 'schluss', abschlaege } : {}),
      ...(ausAngebot || abschlagVon ? { angebotId: ausAngebot?.id || abschlagVon.angebotId } : {}),
      ausweis35a: !alsAngebot && (f.ausweis35a ?? (!k.ustId && ['inland', 'kleinunternehmer'].includes(f.steuerart) && pos.some((p) => kategorieVon(p) === 'arbeit'))),
      nummer: (f.nummer || f.nummerAuto).trim(), nummerManuell: !!f.nummer.trim(), datum: f.datum, kundeId: k.id, kunde: { ...k }, absender: absenderFuer(f.geschaeft), steuerart: f.steuerart,
      ...(gfId(f.geschaeft) ? { geschaeft: f.geschaeft } : {}),
      ...(kopplung ? { gekoppeltId: kopplung.vonId, gekoppeltNummer: kopplung.vonNummer } : {}),
      positionen: pos.map(({ ids, kurz, key, haupt, ...p }) => ({ ...p, kategorie: kategorieVon(p), beschreibung: p.beschreibung.trim(), menge: num(p.menge), einzelpreis: num(p.einzelpreis), mwstSatz: mitMwst ? Number(p.mwstSatz) : 0 })).sort(katSort),
      leistungsmonat: f.leistungsmonat, leistungsmonatBis: f.leistungsmonatBis && f.leistungsmonatBis !== f.leistungsmonat ? f.leistungsmonatBis : '',
      leistungVon: daten[0] || kopplung?.leistungVon || (f.leistungsmonat ? `${f.leistungsmonat}-01` : null),
      leistungBis: daten.at(-1) || kopplung?.leistungBis || (f.leistungsmonat ? letzterTagImMonat(f.leistungsmonatBis || f.leistungsmonat) : null),
      rabattProzent: num(f.rabattProzent), ...(alsAngebot ? {} : { skontoProzent: num(f.skontoProzent), skontoTage: num(f.skontoTage) }),
      leistungstage: f.leistungstage || '', projektName: f.projektName.trim(), notiz: f.notiz.trim(),
      zahlungszielTage: num(f.zahlungszielTage), faelligAm: plusTage(f.datum, num(f.zahlungszielTage)),
      zeiteintragIds: [...new Set(f.positionen.flatMap((p) => p.ids || []))],
    };
  }

  function fehlerListe(r) {
    const fehler = pruefe(f.steuerart, state.profil, r.kunde);
    if (!r.positionen.length) fehler.push('Noch keine Position eingetragen.');
    if (r.positionen.some((p) => !p.beschreibung)) fehler.push('Eine Position hat keine Beschreibung.');
    if (gewerbeAktiv() && new Set(f.gewaehlt.map((z) => gfId(projekt(z.projektId)?.geschaeft) || '')).size > 1) fehler.push('Arbeitstage aus verschiedenen Geschäftsfeldern sind gemischt – bitte getrennt abrechnen (unten Tage abwählen).');
    if (r.positionen.some((p) => !p.einzelpreis)) fehler.push('Eine Position hat keinen Preis.');
    if (!alsAngebot && !r.leistungsmonat) fehler.push('Leistungsmonat fehlt (Pflichtangabe Leistungszeitpunkt).');
    if (alsAngebot && !(num(f.gueltigTage) >= 1)) fehler.push('Bitte angeben, wie viele Tage das Angebot gilt.');
    return fehler;
  }

  // ---------- Die Rechnung selbst ist der Editor: antippen → Sprechblase → ändern ----------
  let blase = null; // { art: 'pos', p } | { art: 'kunde' | 'kopf' | 'meta' | 'summe' | 'notiz' }
  const neuAufbauen = () => { syncZeit(); renderForm(); };
  const uebernehme = (l, i) => { Object.assign(f.positionen[i], { beschreibung: l.name, einheit: l.einheit, einzelpreis: l.einzelpreis, mwstSatz: l.mwstSatz, kategorie: kategorieVon(l) }); delete f.positionen[i].bruttoPreis; };
  const mitMwstJetzt = () => STEUERARTEN[f.steuerart].kategorie === 'S';
  /** Positionen in der Reihenfolge, in der sie auf dem Blatt stehen (wie im Entwurf nach Kategorie sortiert). */
  const sichtbar = () => [...f.positionen].sort(katSort);
  const bruttoAnzeige = (p) => (!num(p.einzelpreis) ? '' : f.brutto && mitMwstJetzt() ? zahl(p.bruttoPreis ?? num(p.einzelpreis) * (1 + Number(p.mwstSatz || 0) / 100)) : zahl(p.einzelpreis));
  const preisSetzen = (p, wert) => {
    const x = num(/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(wert) ? wert.replace(/\./g, '') : wert);
    if (f.brutto && mitMwstJetzt()) { p.bruttoPreis = x; p.einzelpreis = String(Math.round((x / (1 + Number(p.mwstSatz || 0) / 100)) * 10000) / 10000); }
    else { p.einzelpreis = String(x); delete p.bruttoPreis; }
  };

  /** Geschäftsfeld anlegen („＋“), bearbeiten oder löschen (ausgewählten Knopf nochmal antippen). id: undefined = neu, '' = Hauptgeschäft. */
  function geschaeftsfeldDialog(id) {
    const p = state.profil;
    const neu = id === undefined;
    const haupt = id === '';
    const gf = neu || haupt ? null : geschaeftsfeld(id);
    if (!neu && !haupt && !gf) return;
    const erstes = neu && !gewerbeAktiv();
    oeffneDialog(`<h2>${neu ? 'Neues Geschäftsfeld' : haupt ? 'Hauptgeschäft' : 'Geschäftsfeld bearbeiten'}</h2>
      <p class="hinweis">${haupt ? `Oben auf der Rechnung steht beim Hauptgeschäft dein Name aus dem <a class="link" href="#profil">Profil</a>: <strong>${esc(p.name || '')}</strong>.`
        : 'Adresse, Steuernummer, Bank und Rechnungsnummern bleiben gleich – nur der Name oben auf der Rechnung wechselt.'}</p>
      ${haupt ? feld('labelHaupt', 'Kurzname *', p.labelHaupt || '', 'placeholder="z. B. Kameramann" autocomplete="off" required')
        : `${feld('kurz', 'Kurzname *', gf?.kurz || '', 'placeholder="z. B. Gerätevermietung" autocomplete="off" required')}
           ${feld('name', 'Name oben auf der Rechnung *', gf?.name || '', `placeholder="z. B. Gerätevermietung · ${esc(p.name || 'Max Muster')}" autocomplete="off" required`)}`}
      ${erstes ? feld('labelHaupt', `Und wie heißt dein Hauptgeschäft? <span class="hinweis">(Kopf: ${esc(p.name || '')})</span>`, p.labelHaupt || '', 'placeholder="z. B. Kameramann" autocomplete="off"') : ''}
      <div class="fuss">${gf ? '<button type="submit" value="loeschen" class="link-btn gf-loeschen" formnovalidate>🗑 Löschen</button>' : ''}
        <button type="submit" value="abbrechen" formnovalidate>Abbrechen</button><button type="submit" class="primaer">${neu ? 'Anlegen' : 'Speichern'}</button></div>`, {
      onSubmit: async (d, form, knopf) => {
        const alt = await db.holeProfil();
        const liste = geschaeftsfelder(alt);
        const w = (k) => String(d[k] || '').trim();
        let profil;
        if (knopf?.value === 'loeschen') {
          const vorlagen = state.projekte.filter((x) => x.geschaeft === gf.id).length;
          if (!(await bestaetige(`„${gf.kurz}“ löschen?${vorlagen ? `\n\n${vorlagen} Rechnungsvorlage(n) laufen dann über das Hauptgeschäft.` : ''}\nFertige Rechnungen bleiben unverändert.`))) return false;
          profil = { ...alt, geschaeftsfelder: liste.filter((x) => x.id !== gf.id) };
          if (f.geschaeft === gf.id) f.geschaeft = null;
          toast(`„${gf.kurz}“ gelöscht.`);
        } else if (haupt) {
          if (!w('labelHaupt')) { toast('Bitte einen Kurznamen eintragen.'); return false; }
          profil = { ...alt, labelHaupt: w('labelHaupt') };
          toast('Gespeichert ✓');
        } else {
          if (!w('kurz') || !w('name')) { toast('Bitte Kurzname und Namen für die Rechnung eintragen.'); return false; }
          if (gf) profil = { ...alt, geschaeftsfelder: liste.map((x) => (x.id === gf.id ? { ...x, kurz: w('kurz'), name: w('name') } : x)) };
          else {
            const nf = { id: neueGfId(), kurz: w('kurz'), name: w('name') };
            profil = { ...alt, geschaeftsfelder: [...liste, nf], ...(erstes && w('labelHaupt') ? { labelHaupt: w('labelHaupt') } : {}) };
            f.geschaeft = nf.id;
          }
          f.manuell.geschaeft = true;
          toast(gf ? 'Gespeichert ✓' : `„${w('kurz')}“ angelegt ✓ – ab jetzt einfach antippen.`);
        }
        await db.speichereProfil(profil);
        state.profil = profil;
        renderVorschau();
      },
    });
  }

  /** Neue Position (leer oder aus einer gespeicherten) anhängen und ihre Sprechblase öffnen. */
  function neuePositionAufBlatt(l) {
    const p = leerePosition();
    if (l) Object.assign(p, { beschreibung: l.name, einheit: l.einheit, einzelpreis: l.einzelpreis, mwstSatz: l.mwstSatz ?? 19, kategorie: kategorieVon(l) });
    else Object.assign(p, { einheit: 'Stk.', einzelpreis: '', kategorie: 'sonstiges' });
    f.positionen = f.positionen.filter((x) => String(x.beschreibung).trim() || num(x.einzelpreis) || x === blase?.p);
    f.positionen.push(p);
    oeffne({ art: 'pos', p });
  }

  function renderVorschau() {
    const r = entwurf();
    const mitMwst = mitMwstJetzt();
    const liste = sichtbar();
    // Für das Blatt auch leere, gerade erst angelegte Zeilen zeigen – sonst könnte man sie nicht antippen
    const blattR = { ...r, notiz: '', positionen: liste.map(({ ids, kurz, key, haupt, ...p }) => ({ ...p, kategorie: kategorieVon(p), beschreibung: String(p.beschreibung || '').trim() || '… (antippen und ausfüllen)',
      menge: num(p.menge), einzelpreis: num(p.einzelpreis), mwstSatz: mitMwst ? Number(p.mwstSatz) : 0 })) };
    const blatt = $('#blatt');
    blatt.innerHTML = `${rechnungsblattHtml(blattR)}
      <button type="button" class="blatt-notiz ${f.notiz ? 'hat' : ''}" data-zone="notiz">${f.notiz ? `✏️ ${esc(f.notiz)}` : '＋ Notiz oder Schlusstext (optional)'}</button>`;
    // Geschäftsfeld wie in der Buchhaltung, aber zum Antippen wie die Positionen – „＋“ legt ein neues an,
    // den ausgewählten Knopf nochmal antippen (✏️) = bearbeiten/löschen. Eigene Zeile über dem Briefkopf, damit der Kunde rechts bleibt.
    if (!alsAngebot) {
      const aktiv = gfId(f.geschaeft) || '';
      const felder = gewerbeAktiv() ? [['', geschaeftLabel(null)], ...geschaeftsfelder().map((g) => [g.id, g.kurz])] : [];
      $('.blatt-kopf', blatt)?.insertAdjacentHTML('beforebegin', `<div class="gf-chips" role="group" aria-label="Welches Geschäft stellt die Rechnung?">
        ${felder.map(([id, kurz]) => `<button type="button" class="ein-chip gf-chip ${id === aktiv ? 'an' : ''}" data-gf="${esc(id)}" aria-pressed="${id === aktiv}"
          title="${id === aktiv ? 'Nochmal antippen: bearbeiten oder löschen' : 'Auswählen'}">${esc(kurz)}${id === aktiv ? ' <span class="gf-stift" aria-label="bearbeiten">✏️</span>' : ''}</button>`).join('')}
        <button type="button" class="ein-chip neu gf-chip" data-gf-neu title="Neues Geschäftsfeld anlegen, z. B. Gerätevermietung">＋${felder.length ? '' : ' Geschäftsfeld'}</button></div>`);
      $$('[data-gf]', blatt).forEach((b) => b.onclick = (e) => {
        e.stopPropagation();
        if ((b.dataset.gf || '') === aktiv) return geschaeftsfeldDialog(aktiv);
        f.geschaeft = b.dataset.gf || null; f.manuell.geschaeft = true; renderVorschau();
      });
      $('[data-gf-neu]', blatt).onclick = (e) => { e.stopPropagation(); geschaeftsfeldDialog(); };
    }
    // „＋“ unter der letzten Position: neue Zeile direkt auf dem Blatt
    $('.tabelle tbody', blatt)?.insertAdjacentHTML('beforeend', '<tr class="pos-plus"><td colspan="6"><button type="button" class="pos-plus-knopf" data-pos-plus>＋ Position hinzufügen</button></td></tr>');
    $('[data-pos-plus]', blatt).onclick = (e) => { e.stopPropagation(); neuePositionAufBlatt(); };
    // Antippbare Zonen
    const zonen = { kunde: $('.blatt-kopf .r', blatt), kopf: $('.blatt-titel', blatt), meta: $('.blatt-meta', blatt), summe: $('.summen', blatt) };
    for (const [art, el] of Object.entries(zonen)) if (el) { el.dataset.zone = art; }
    $$('[data-zone]', blatt).forEach((el) => {
      el.classList.add('zone'); el.tabIndex = 0; el.setAttribute('role', 'button');
      el.classList.toggle('aktiv', blase?.art === el.dataset.zone);
      el.onclick = () => oeffne({ art: el.dataset.zone });
      el.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); el.click(); } };
    });
    $$('.tabelle tbody tr:not(.kat-zeile):not(.pos-plus)', blatt).forEach((tr, i) => {
      const p = liste[i];
      if (!p) return;
      tr.classList.add('zone', 'pos-zone'); tr.tabIndex = 0; tr.setAttribute('role', 'button'); tr.setAttribute('aria-label', `Position ${i + 1} ändern`);
      tr.classList.toggle('aktiv', blase?.art === 'pos' && blase.p === p);
      tr.onclick = () => oeffne({ art: 'pos', p });
      tr.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); tr.click(); } };
    });
    if (blase) platziere();
    const fehler = fehlerListe(r);
    $('#fehler').innerHTML = fehler.length ? `<div class="fehler">${fehler.map(esc).join('<br>')}</div>` : '';
    const knopf = $('#erstellen');
    knopf.disabled = fehler.length > 0;
    knopf.textContent = `🚀 ${alsAngebot ? 'Angebot' : 'E-Rechnung'} ${r.nummer} erstellen`;
  }

  /** Sprechblase unter die angetippte Stelle setzen (nach jedem Neuzeichnen). */
  function platziere() {
    const blatt = $('#blatt'); const pop = $('#blatt-pop');
    const anker = blase.art === 'pos'
      ? $$('.tabelle tbody tr.pos-zone', blatt)[sichtbar().indexOf(blase.p)]
      : $(`[data-zone="${blase.art}"]`, blatt);
    if (!anker) { blase = null; pop.hidden = true; return; }
    const w = $('#blatt-wrap').getBoundingClientRect(); const a = anker.getBoundingClientRect();
    pop.style.top = `${Math.round(a.bottom - w.top + 10)}px`;
    pop.style.setProperty('--pfeil', `${Math.max(24, Math.min(w.width - 40, a.left - w.left + Math.min(60, a.width / 2)))}px`);
  }
  function schliesse() { blase = null; $('#blatt-pop').hidden = true; renderVorschau(); }

  function oeffne(was) {
    blase = was;
    const pop = $('#blatt-pop');
    const k = kunde(f.kundeId);
    const mitMwst = mitMwstJetzt();
    const fuss = (links = '') => `<div class="ein-pop-fuss">${links || '<span></span>'}<button type="button" class="primaer klein" data-pop="ok">Fertig ✓</button></div>`;
    let html = '';
    if (was.art === 'pos') {
      const p = was.p;
      const vis = sichtbar(); const iv = vis.indexOf(p);
      const gleich = (d) => vis[iv + d] && kategorieVon(vis[iv + d]) === kategorieVon(p);
      html = `<div class="ein-pop-kopf"><span>${p.ids ? `Aus deinem Kalender · ${p.ids.length} ${p.ids.length === 1 ? 'Eintrag' : 'Einträge'}` : 'Position ändern'}</span>${reiheKnoepfe(gleich(-1), gleich(1))}</div>
        ${state.leistungen.length ? `<select class="pop-vorlage" data-vorlage aria-label="Gespeicherte Position übernehmen"><option value="">↺ Gespeicherte Position übernehmen…</option>
          ${state.leistungen.map((l) => `<option value="${l.id}">${esc(l.name)} (${geld(Math.round(l.einzelpreis * 100))}/${esc(l.einheit)})</option>`).join('')}<option value="__neu__">＋ Neue Position anlegen…</option></select>` : ''}
        <input class="ein-pop-text" data-p="beschreibung" value="${esc(p.beschreibung)}" placeholder="Was hast du gemacht oder verkauft?" aria-label="Beschreibung">
        <div class="ein-pop-reihe">
          <div class="ein-stepper"><button type="button" data-schritt="-1" aria-label="weniger">−</button><input data-p="menge" value="${zahl(p.menge)}" inputmode="decimal" aria-label="Menge"><button type="button" data-schritt="1" aria-label="mehr">+</button></div>
          <select data-p="einheit" aria-label="Einheit">${[...new Set([...state.einheiten, p.einheit].filter(Boolean))].map((e) => `<option ${e === p.einheit ? 'selected' : ''}>${esc(e)}</option>`).join('')}</select>
          <label class="ein-pop-preis"><span>à</span><input data-p="einzelpreis" value="${bruttoAnzeige(p)}" inputmode="decimal" placeholder="0,00" aria-label="Preis"><span>€${mitMwst ? (f.brutto ? ' inkl.' : ' netto') : ''}</span></label>
          ${mitMwst ? `<div class="mwst-wahl" role="group" aria-label="MwSt">${[19, 7].map((m) => `<button type="button" class="${Number(p.mwstSatz) === m ? 'an' : ''}" data-mwst="${m}">${m} %</button>`).join('')}</div>` : ''}
        </div>
        ${fuss(`<span class="pop-links"><button type="button" class="link-btn" data-pop="weg">🗑 Raus damit</button>${merkbar(p) ? '<button type="button" class="link-btn" data-pop="merken">☆ Merken</button>' : ''}</span>`)}`;
    } else if (was.art === 'kunde') {
      html = `<div class="ein-pop-kopf">Wer bekommt ${alsAngebot ? 'das Angebot' : 'die Rechnung'}?</div>
        <div class="ein-chips">${state.kunden.map((x) => `<button type="button" class="ein-chip ${x.id === f.kundeId ? 'an' : ''}" data-kunde="${x.id}">${esc(x.name)}${kundenMitOffen.includes(x.id) ? ' •' : ''}</button>`).join('')}
          <button type="button" class="ein-chip neu" data-kunde="__neu__">＋ Neuer Kunde</button>${k ? '<button type="button" class="ein-chip neu" data-kunde="__bearbeiten__">✏️ Adresse ändern</button>' : ''}</div>
        ${kundenMitOffen.length ? '<p class="hinweis">• = hat noch offene Arbeitstage im Kalender</p>' : ''}${fuss()}`;
    } else if (was.art === 'kopf') {
      html = `<div class="ein-pop-kopf">${alsAngebot ? 'Angebotsnummer' : 'Rechnungsnummer'}</div>
        <input class="ein-pop-text" data-k="nummer" value="${esc(f.nummer || f.nummerAuto)}" aria-label="Nummer" autocomplete="off">
        <p class="hinweis">Normalerweise so lassen – die Nummer vergibt Bexeta automatisch und lückenlos.${alsAngebot ? '' : ' Ändern nur, wenn du eine extern geschriebene Rechnung nachträgst.'}</p>
        ${gewerbeAktiv() ? `<label>Geschäftsfeld<select data-k="geschaeft">${geschaeftOptionen().map(([w, t]) => `<option value="${esc(w)}" ${w === (gfId(f.geschaeft) || '') ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>` : ''}${fuss()}`;
    } else if (was.art === 'meta') {
      html = `<div class="ein-pop-kopf">Daten ${alsAngebot ? 'zum Angebot' : 'zur Rechnung'}</div>
        <div class="pop-felder">
          <label>${alsAngebot ? 'Angebotsdatum' : 'Rechnungsdatum'}<input type="date" data-k="datum" value="${esc(f.datum)}"></label>
          ${alsAngebot ? `<label>Gültig (Tage)<input data-k="gueltigTage" value="${esc(f.gueltigTage)}" inputmode="numeric"></label>`
            : `<label>Leistungsmonat<input type="month" data-k="leistungsmonat" value="${esc(f.leistungsmonat)}"></label>
               <label>bis <span class="hinweis">(optional)</span><input type="month" data-k="leistungsmonatBis" value="${esc(f.leistungsmonatBis)}"></label>
               <label>Zahlungsziel (Tage)<input data-k="zahlungszielTage" value="${esc(f.zahlungszielTage)}" inputmode="numeric"></label>`}
          <label class="breit">Projekt <span class="hinweis">(optional)</span><input data-k="projektName" value="${esc(f.projektName)}" placeholder="z. B. Gartenpflege Frühjahr"></label>
        </div>${fuss()}`;
    } else if (was.art === 'summe') {
      html = `<div class="ein-pop-kopf">Summe, Steuer & Rabatt</div>
        <div class="pop-felder">
          <label class="breit">Steuer<select data-k="steuerart">${Object.entries(STEUERARTEN).map(([key, a]) => `<option value="${key}" ${key === f.steuerart ? 'selected' : ''}>${esc(a.label)}</option>`).join('')}</select></label>
          <label>Rabatt auf alles (%)<input data-k="rabattProzent" value="${esc(f.rabattProzent)}" inputmode="decimal" placeholder="0"></label>
          ${alsAngebot ? '' : `<label>Skonto (%)<input data-k="skontoProzent" value="${esc(f.skontoProzent)}" inputmode="decimal" placeholder="z. B. 2"></label>
            <label>Skonto innerhalb (Tage)<input data-k="skontoTage" value="${esc(f.skontoTage)}" inputmode="numeric" placeholder="z. B. 7"></label>`}
        </div>
        ${mitMwst ? `<label class="check"><input type="checkbox" data-c="brutto" ${f.brutto ? 'checked' : ''}> Preise <strong>inkl. MwSt.</strong> eingeben <span class="hinweis">(praktisch bei Privatkunden)</span></label>` : ''}
        ${alsAngebot ? '' : `<label class="check"><input type="checkbox" data-c="ausweis35a" ${entwurf().ausweis35a ? 'checked' : ''}> Arbeitskosten nach <strong>§ 35a EStG</strong> ausweisen <span class="hinweis">(Privatkunden setzen 20 % davon von der Steuer ab)</span></label>`}
        ${fuss()}`;
    } else if (was.art === 'notiz') {
      html = `<div class="ein-pop-kopf">Notiz oder Schlusstext</div>
        <textarea data-k="notiz" rows="3" placeholder="z. B. Vielen Dank für Ihren Auftrag!">${esc(f.notiz)}</textarea>${fuss()}`;
    }
    pop.innerHTML = html;
    pop.hidden = false;

    // --- Verdrahten
    $('[data-pop="ok"]', pop).onclick = schliesse;
    if (was.art === 'pos') {
      const p = was.p;
      $$('[data-p]', pop).forEach((el) => el.addEventListener(el.tagName === 'SELECT' ? 'change' : 'input', () => {
        if (el.dataset.p === 'einzelpreis') preisSetzen(p, el.value); else p[el.dataset.p] = el.value;
        renderVorschau();
      }));
      $$('[data-schritt]', pop).forEach((b) => b.onclick = () => {
        p.menge = Math.max(0, Math.round((num(p.menge) + Number(b.dataset.schritt)) * 100) / 100);
        $('[data-p="menge"]', pop).value = zahl(p.menge); renderVorschau();
      });
      $$('[data-mwst]', pop).forEach((b) => b.onclick = () => {
        p.mwstSatz = Number(b.dataset.mwst);
        if (f.brutto && p.bruttoPreis != null) preisSetzen(p, zahl(p.bruttoPreis));
        $$('[data-mwst]', pop).forEach((x) => x.classList.toggle('an', x === b)); renderVorschau();
      });
      $('[data-vorlage]', pop)?.addEventListener('change', (e) => {
        const v = e.target.value;
        if (v === '__neu__') return leistungDialog({ einheit: p.einheit }, (l) => { if (l) uebernehme(l, f.positionen.indexOf(p)); oeffne({ art: 'pos', p }); renderVorschau(); });
        const l = leistung(v);
        if (l) { uebernehme(l, f.positionen.indexOf(p)); oeffne({ art: 'pos', p }); renderVorschau(); }
      });
      $$('[data-reihe]', pop).forEach((b) => b.onclick = () => {
        const vis = sichtbar(); const q = vis[vis.indexOf(p) + Number(b.dataset.reihe)];
        if (!q || kategorieVon(q) !== kategorieVon(p)) return;
        const a = f.positionen.indexOf(p); const c = f.positionen.indexOf(q);
        [f.positionen[a], f.positionen[c]] = [f.positionen[c], f.positionen[a]];
        f.reihe = f.positionen.map((x) => x.key || x);
        renderVorschau(); oeffne({ art: 'pos', p });
      });
      $('[data-pop="merken"]', pop)?.addEventListener('click', () => leistungDialog({ name: p.beschreibung.trim(), einheit: p.einheit, einzelpreis: num(p.einzelpreis), mwstSatz: Number(p.mwstSatz) || 19 }, () => oeffne({ art: 'pos', p })));
      $('[data-pop="weg"]', pop).onclick = () => {
        // Hauptarbeit entfernen = Tage abwählen; einen Posten (z. B. Anfahrt) entfernen = nur diesen weglassen
        if (p.haupt) for (const id of p.ids || []) f.ausgewaehlt.delete(id);
        else if (p.key) f.ohne.add(p.key);
        f.positionen.splice(f.positionen.indexOf(p), 1);
        blase = null; toast('Weg damit. 🧹');
        neuAufbauen();
      };
      if (!p.beschreibung) $('.ein-pop-text', pop).focus({ preventScroll: true });
    }
    $$('[data-kunde]', pop).forEach((b) => b.onclick = () => {
      const v = b.dataset.kunde;
      if (v === '__neu__') return kundeDialog({}, (neuK) => { if (neuK) { f.kundeId = neuK.id; f.ausgewaehlt = null; f.steuerart = null; } neuAufbauen(); });
      if (v === '__bearbeiten__') return kundeDialog(k, () => { neuAufbauen(); });
      if (v === f.kundeId) return;
      f.kundeId = v; f.ausgewaehlt = null; f.steuerart = null; neuAufbauen();
    });
    $$('[data-k]', pop).forEach((el) => {
      const name = el.dataset.k;
      const sofort = ['datum', 'steuerart'].includes(name);   // ändern Nummer bzw. Steuer → alles neu aufbauen
      el.addEventListener(sofort || el.type === 'month' ? 'change' : 'input', () => {
        if (name === 'nummer') f.nummer = el.value === f.nummerAuto ? '' : el.value;
        else if (name === 'datum') f.datum = el.value || heute();
        else if (name === 'geschaeft') { f.geschaeft = el.value || null; f.manuell.geschaeft = true; }
        else { f[name] = el.value; if (name !== 'notiz' && name !== 'steuerart') f.manuell[name === 'leistungsmonatBis' ? 'leistungsmonat' : name] = true; }
        if (sofort) renderForm(); else renderVorschau();
      });
    });
    $$('[data-c]', pop).forEach((el) => el.onchange = () => { f[el.dataset.c] = el.checked; if (el.dataset.c === 'brutto') oeffne(blase); renderVorschau(); });
    renderVorschau();
    pop.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  async function renderForm() {
    const k = kunde(f.kundeId);
    f.steuerart ??= steuerartVorschlag(state.profil, k);
    f.nummerAuto = istTest()
      ? (alsAngebot ? `TEST-AN-${(await db.alle('angebote')).filter((x) => x.test).length + 1}` : `TEST-${schonTests + 1}`)
      : await db.naechsteNummerVorschau(f.datum, alsAngebot ? 'angebot' : 'rechnung');
    const kand = kandidaten();
    const titel = alsAngebot ? 'Neues Angebot' : abschlagVon ? 'Neue Abschlagsrechnung' : abschlaege.length ? 'Neue Schlussrechnung' : kopplung ? 'Gekoppelte E-Rechnung' : 'Neue E-Rechnung';
    const spruch = alsAngebot ? 'Erst mal unverbindlich – und <strong>nichts ist in Stein gemeißelt</strong> 🪨. Tipp aufs Angebot, wo du was ändern willst.'
      : '<strong>Nichts ist in Stein gemeißelt</strong> 🪨 – tipp einfach auf die Stelle, die du ändern willst: Kunde, Daten, jede Zeile, die Summe.';

    view.innerHTML = `
      ${istTest() ? testHinweisHtml(schonTests) : musterHinweisHtml()}
      ${kopplung ? `<div class="karte kopplung-hinweis">🔗 <strong>Zweite Rechnung zu ${esc(kopplung.vonNummer)}</strong> aus der Vorlage „${esc(kopplung.name)}“ – mit denselben Tagen (${esc(kopplung.leistungstage || '')}). Kurz prüfen und erstellen.${state.kopplungen.length > 1 ? ` Danach ${state.kopplungen.length === 2 ? 'kommt noch eine' : `kommen noch ${state.kopplungen.length - 1}`}.` : ''}
        <button type="button" class="link-btn" id="kopplung-weg">Diesmal überspringen</button></div>` : ''}
      <div class="kopf"><h1>${titel}${ausVorlage ? ` <span class="hinweis">(aus Vorlage „${esc(ausVorlage.name)}“)</span>` : vorlage ? ` <span class="hinweis">(${ausAngebot || abschlagVon ? 'zu Angebot' : 'Kopie von'} ${esc(vorlage.nummer)})</span>` : ''}</h1><a class="btn" id="neu-abbrechen" href="${alsAngebot ? '#angebote' : ausAngebot ? `#angebot?id=${ausAngebot.id}` : kopplung ? `#rechnung?id=${kopplung.vonId}` : '#rechnungen'}">Abbrechen</a></div>
      <p class="blatt-spruch">${spruch}</p>
      <div class="blatt-editor">
        <div class="ein-plus blatt-plus"><span class="hinweis">Noch was dazu?</span>
          ${state.leistungen.map((l) => `<button type="button" class="ein-chip" data-plus="${l.id}">＋ ${esc(l.name)}</button>`).join('')}
          <button type="button" class="ein-chip neu" data-plus="">＋ Eigene Zeile</button></div>
        <div class="blatt-wrap" id="blatt-wrap">
          <div class="blatt-tipp" aria-hidden="true">✏️ antippen zum Ändern</div>
          <div class="karte rechnungsblatt blatt-bearbeitbar" id="blatt"></div>
          <div class="ein-pop blatt-pop" id="blatt-pop" hidden></div>
        </div>
        ${abschlaege.length ? `<p class="hinweis">Schlussrechnung: ${abschlaege.length === 1 ? 'die Abschlagsrechnung' : `${abschlaege.length} Abschlagsrechnungen`} ${abschlaege.map((e) => esc(e.nummer)).join(', ')} ${abschlaege.length === 1 ? 'wird' : 'werden'} automatisch abgezogen.</p>` : ''}
        ${kand.length || f.gewaehlt.length ? `
        <details class="karte blatt-tage" ${f.gewaehlt.length !== kand.length ? 'open' : ''}>
          <summary><strong>📅 Arbeitstage aus dem Kalender</strong> <span class="hinweis">${f.gewaehlt.length} von ${kand.length} auf dieser Rechnung</span></summary>
          <label class="check"><input type="checkbox" id="alle" ${f.gewaehlt.length === kand.length ? 'checked' : ''}> Alle ${kand.length} offenen Einträge von ${esc(k?.name)}</label>
          <ul class="liste">${kand.map((z) => { const p = projekt(z.projektId); return `<li><input type="checkbox" data-z="${z.id}" ${f.ausgewaehlt.has(z.id) ? 'checked' : ''} aria-label="Eintrag ${datumDe(z.datum)}">
            <span class="punkt" style="background:${esc(p?.farbe)}"></span><div class="haupt"><div class="titel">${datumKurz(z.datum)} · ${esc(p?.name)}</div>
            <div class="unter">${esc(z.beschreibung || '')} ${eintragMenge(z)}</div></div></li>`; }).join('')}</ul>
          <label class="check"><input type="checkbox" id="zusammen" ${f.zusammenfassen ? 'checked' : ''}> Gleiche Tätigkeiten zu einer Position zusammenfassen</label>
        </details>` : ''}
        <div id="fehler"></div>
        <div class="aktionen blatt-los"><button class="primaer gross" id="erstellen">${alsAngebot ? 'Angebot' : 'E-Rechnung'} erstellen</button></div>
        <p class="hinweis">${alsAngebot ? 'Das Angebot findest du danach unter E-Rechnungen → Angebote. Wird es angenommen, machst du daraus mit einem Tipp die E-Rechnung.' : 'Erzeugt eine ZUGFeRD-PDF (Factur-X BASIC) mit eingebetteter XML. Danach ist die E-Rechnung festgeschrieben.'}</p>
      </div>`;

    $$('[data-lizenz]', view).forEach((b) => b.onclick = lizenzDialog);
    $('#neu-abbrechen').onclick = () => { if (kopplung) state.kopplungen = null; };
    $('#kopplung-weg')?.addEventListener('click', () => {
      state.kopplungen.shift();
      if (state.kopplungen.length) zeigeNeueRechnung(new URLSearchParams());
      else { state.kopplungen = null; location.hash = `#rechnung?id=${kopplung.vonId}`; }
    });
    // --- Zeiteinträge
    $('#alle')?.addEventListener('change', (e) => { f.ausgewaehlt = new Set(e.target.checked ? kand.map((z) => z.id) : []); neuAufbauen(); });
    $('#zusammen')?.addEventListener('change', (e) => { f.zusammenfassen = e.target.checked; neuAufbauen(); });
    $$('[data-z]').forEach((c) => c.onchange = () => { c.checked ? f.ausgewaehlt.add(c.dataset.z) : f.ausgewaehlt.delete(c.dataset.z); neuAufbauen(); });
    // --- Positionen dazunehmen
    $$('[data-plus]', view).forEach((b) => b.onclick = () => neuePositionAufBlatt(leistung(b.dataset.plus)));
    window.onresize = () => { if (blase) platziere(); };
    // --- Erstellen
    // Letzter Check-up wie in der Buchhaltung: roter Pfeil wandert über die wichtigen Stellen, dann erst erstellen
    $('#erstellen').onclick = () => {
      const r = entwurf();
      if (fehlerListe(r).length) return renderVorschau();
      if (f.ohneCheck) { f.ohneCheck = false; return erstellen($('#erstellen')); }   // Einrichtung: erstellt automatisch
      schliesse();
      const blatt = $('#blatt');
      const s = berechne(r.positionen, r.steuerart, r.rabattProzent);
      const k = r.kunde || {};
      const folgt = alsAngebot || kopplung ? [] : [...new Set([...f.gewaehlt.map((z) => projekt(z.projektId)?.gekoppeltMit), ausVorlage && projekt(ausVorlage.vorlageId)?.gekoppeltMit].filter((id) => projekt(id)))].map((id) => projekt(id).name);
      const wer = alsAngebot ? 'das Angebot' : 'die Rechnung';
      pruefDurchgang([
        ...(gewerbeAktiv() ? [{ ziel: $('.blatt-kopf > div', blatt), frage: 'Richtiges Geschäftsfeld?', info: r.absender.name }] : []),
        { ziel: $('.blatt-kopf .r', blatt), frage: 'Adresse stimmt?', info: [k.name, k.strasse, [k.plz, k.ort].filter(Boolean).join(' ')].filter(Boolean).join(', ') || '– fehlt! –', warn: !k.strasse },
        ...(alsAngebot ? [] : [{ ziel: $('.blatt-meta', blatt), frage: 'Leistungsdatum richtig?', info: r.leistungsmonat ? monatsBereich(r.leistungsmonat, r.leistungsmonatBis) + (r.leistungstage ? ` – ${r.leistungstage}` : '') : '– fehlt! –', warn: !r.leistungsmonat }]),
        { ziel: $('.blatt-meta', blatt), frage: 'Projektname?', info: r.projektName || '– leer –' },
        { ziel: $('.tabelle-wrap', blatt), frage: 'Positionen, Mengen und Einheiten checken!', info: r.positionen.map((p) => `${zahl(p.menge)} ${einheitLang(p.einheit, p.menge)} – ${p.beschreibung}`).join(' · ') || '– keine Position –', dauer: 3200 },
        { ziel: $('.summen', blatt), frage: 'Betrag passt?', info: `Gesamt ${geld(s.bruttoCent - vorauszahlungCent(r))} · ${STEUERARTEN[r.steuerart].label}` },
        ...(kopplung ? [{ ziel: $('.kopplung-hinweis'), frage: 'Gekoppelte Rechnung', info: `Gehört zu ${kopplung.vonNummer} – gleiche Tage: ${kopplung.leistungstage || ''}` }] : []),
        ...(folgt.length ? [{ ziel: $('.blatt-tage') || $('.summen', blatt), frage: 'Zweite Rechnung kommt mit!', info: `Danach machst du gleich ${folgt.map((n) => `„${n}“`).join(' und ')} fertig.` }] : []),
        { ziel: $('#erstellen'), frage: 'Alles gecheckt?', info: `Dann hier tippen – ${wer} wird erstellt und festgeschrieben.`, ende: true, oben: true },
      ], { okText: `✓ Alles richtig – ${alsAngebot ? 'Angebot' : 'Rechnung'} erstellen`, onOk: () => erstellen($('#erstellen')) });
    };
    const erstellen = async (knopf) => {
      const r = entwurf();
      if (fehlerListe(r).length) return renderVorschau();
      const e = { target: knopf };
      e.target.disabled = true; e.target.textContent = 'Erzeuge PDF…';
      try {
        const s = berechne(r.positionen, r.steuerart, r.rabattProzent);
        Object.assign(r, { nettoCent: s.nettoCent, mwstCent: s.mwstCent, bruttoCent: s.bruttoCent, zahlbetragCent: s.bruttoCent - vorauszahlungCent(r) });
        if (alsAngebot) {
          const neuA = await db.angebotAnlegen(r);
          toast(`Angebot ${neuA.nummer} erstellt.`);
          location.hash = `#angebot?id=${neuA.id}`;
          return;
        }
        const deps = await pdfDeps();
        const { rechnung } = await db.rechnungAnlegen(r, async (rr) => (await erzeugeZugferdPdf(rr, deps)).pdf);
        if (ausAngebot) await db.speichere('angebote', { ...ausAngebot, status: 'abgerechnet', rechnungId: rechnung.id, rechnungNummer: rechnung.nummer });
        if (abschlagVon) {
          const an = await db.hole('angebote', abschlagVon.angebotId);
          if (an && an.status === 'blase') await db.speichere('angebote', { ...an, status: 'angenommen' });
        }
        if (kopplung) {
          const a = await db.hole('rechnungen', kopplung.vonId);
          if (a) await db.speichere('rechnungen', { ...a, gekoppelte: [...(a.gekoppelte || []), { id: rechnung.id, nummer: rechnung.nummer }] });
          state.kopplungen.shift();
          if (state.kopplungen.length) { toast(`E-Rechnung ${rechnung.nummer} erstellt – jetzt die nächste gekoppelte.`); return zeigeNeueRechnung(new URLSearchParams()); }
          state.kopplungen = null;
          toast(`Gekoppelte E-Rechnung ${rechnung.nummer} erstellt.`);
          location.hash = `#rechnung?id=${kopplung.vonId}`;
          return;
        }
        const naechste = ausVorlage ? kopplungenFuer(rechnung, [vorlageTagMitMenge()]) : !vorlage && !ausAngebot && !abschlagVon ? kopplungenFuer(rechnung, f.gewaehlt) : [];
        if (naechste.length) {
          state.kopplungen = naechste;
          toast(`E-Rechnung ${rechnung.nummer} erstellt – jetzt die gekoppelte Rechnung.`);
          if (location.hash.startsWith('#rechnung-neu')) return zeigeNeueRechnung(new URLSearchParams());
          location.hash = '#rechnung-neu';
          return;
        }
        toast(`E-Rechnung ${rechnung.nummer} erstellt.`);
        location.hash = `#rechnung?id=${rechnung.id}`;
      } catch (err) {
        console.error(err); toast('Fehler: ' + err.message);
        e.target.disabled = false; e.target.textContent = 'Erneut versuchen';
      }
    };
    // Nach dem Neuaufbau eine offene Sprechblase wieder zeigen (Zeilen werden dabei neu erzeugt → die schließen wir)
    if (blase && blase.art !== 'pos') oeffne(blase); else { blase = null; renderVorschau(); }
  }

  syncZeit();
  if (state.positionenVorgabe) { f.positionen = state.positionenVorgabe.map((x) => ({ ...x })); state.positionenVorgabe = null; }
  await renderForm();
  if (params.get('auto') === '1') { history.replaceState(null, '', '#rechnung-neu'); f.ohneCheck = true; $('#erstellen')?.click(); }
}

let depsCache;
async function pdfDeps() {
  if (depsCache) return depsCache;
  const lade = async (u) => new Uint8Array(await (await fetch(u)).arrayBuffer());
  const [fontRegular, fontBold, fontSerif, fontSerifBold] = await Promise.all(['Vera.ttf', 'VeraBd.ttf', 'DejaVuSerif.ttf', 'DejaVuSerif-Bold.ttf'].map((f) => lade(`assets/fonts/${f}`)));
  depsCache = { PDFLib: window.PDFLib, fontkit: window.fontkit, fontRegular, fontBold, fontSerif, fontSerifBold };
  return depsCache;
}

// ================= DESIGN =================
/** Beispiel-Rechnung für die Galerie – mit deinen echten Firmendaten, sobald das Profil ausgefüllt ist. */
async function beispielRechnung(designId) {
  const p = state.profil;
  const absender = {
    ...p, design: designId,
    name: p.name || 'Dein Firmenname', strasse: p.strasse || 'Musterstraße 1', plz: p.plz || '12345', ort: p.ort || 'Musterstadt',
    steuernummer: p.steuernummer || (p.ustId ? '' : '12/345/67890'), iban: p.iban || 'DE02 1203 0000 0000 2020 51', bank: p.bank || 'Deine Bank',
  };
  return {
    nummer: await db.naechsteNummerVorschau(heute()), datum: heute(), zahlungszielTage: p.zahlungszielTage || 14,
    faelligAm: iso(new Date(Date.now() + (p.zahlungszielTage || 14) * 864e5)),
    steuerart: p.kleinunternehmer ? 'kleinunternehmer' : 'inland', leistungsmonat: '2026-11', leistungstage: '18.–20.11., 26.11.2026', projektName: 'Gartenpflege',
    kunde: { name: 'Familie Meier', strasse: 'Gartenweg 3', plz: '50667', ort: 'Köln', land: 'DE', kundennummer: 'K-0012' },
    absender,
    positionen: [
      { beschreibung: 'Gartenpflege – 16.–18.11.', menge: 22.5, einheit: 'Std.', einzelpreis: 45, mwstSatz: 19, kategorie: 'arbeit' },
      { beschreibung: 'Azubi – 16.–18.11.', menge: 22.5, einheit: 'Std.', einzelpreis: 28, mwstSatz: 19, kategorie: 'arbeit' },
      { beschreibung: 'Anfahrt', menge: 3, einheit: 'Pauschal', einzelpreis: 25, mwstSatz: 19, kategorie: 'fahrt' },
      { beschreibung: 'Heckenschere (Miete)', menge: 1, einheit: 'Tag', einzelpreis: 35, mwstSatz: 19, kategorie: 'geraet' },
      { beschreibung: 'Rindenmulch 50 l', menge: 6, einheit: 'Stk.', einzelpreis: 7.9, mwstSatz: 7, kategorie: 'material' },
    ],
  };
}

/** A4-Blatt (595 × 842 px = Punkte im PDF) im gewählten Design – Nachbau des PDF-Layouts aus pdf.js. */
function designBlattHtml(d, r) {
  const s = berechne(r.positionen, r.steuerart);
  const a = r.absender; const k = r.kunde;
  const mitMwst = s.art.kategorie === 'S';
  const adresse = [a.strasse, [a.plz, a.ort].filter(Boolean).join(' ')].filter(Boolean).join('  ·  ');
  const kontakt = [a.telefon && `Tel.: ${a.telefon}`, a.email, a.webseite].filter(Boolean).join('  ·  ');
  const logo = a.logo ? `<img class="db-logo" src="${esc(a.logo)}" alt="">` : '';
  let kopf;
  if (d.kopf === 'klassisch') {
    kopf = `${logo ? `<div class="db-logo-rechts">${logo}</div>` : ''}<div class="db-zeile"><span>${esc([a.name, adresse].join('  ·  '))}</span><span>Rechnungsdatum: ${datumKurz(r.datum)}</span></div>
      ${kontakt ? `<div class="db-grau">${esc(kontakt)}</div>` : ''}`;
  } else if (d.kopf === 'balken') {
    kopf = `<div class="db-balken"><div><div class="db-name">${esc(a.name)}</div><div>${esc(adresse)}</div>${kontakt ? `<div>${esc(kontakt)}</div>` : ''}</div>${logo ? `<span class="db-logo-kasten">${logo}</span>` : ''}</div>`;
  } else if (d.kopf === 'zentriert') {
    kopf = `<div class="db-mitte">${logo}<div class="db-name">${esc(a.name)}</div><div class="db-grau">${esc(adresse)}</div>${kontakt ? `<div class="db-grau">${esc(kontakt)}</div>` : ''}</div><div class="db-trenn"></div>`;
  } else {
    kopf = `<div class="db-zeile db-oben"><div><div class="db-name">${esc(a.name)}</div><div class="db-grau">${esc(adresse)}</div>${kontakt ? `<div class="db-grau">${esc(kontakt)}</div>` : ''}</div>${logo}</div>${d.kopf === 'linie' ? '<div class="db-dick"></div>' : ''}`;
  }
  const meta = [];
  if (d.kopf !== 'klassisch') meta.push(['Rechnungsdatum', datumKurz(r.datum)]);
  meta.push(['Leistungsdatum', monatsBereich(r.leistungsmonat) + (r.leistungstage ? ` – ${r.leistungstage}` : '')]);
  if (r.projektName) meta.push(['Projekt', r.projektName]);
  meta.push(['Zahlungsziel', `${r.zahlungszielTage} Tage`]);
  let letzte = null;
  const zeilen = s.zeilen.map((p, i) => {
    const kat = p.kategorie !== letzte ? `<tr class="db-kat"><td></td><td colspan="5">${esc((KATEGORIEN[p.kategorie] || '').toUpperCase())}</td></tr>` : '';
    letzte = p.kategorie;
    return `${kat}<tr class="db-pos"><td>${i + 1}</td><td>${esc(p.beschreibung)}</td><td>${zahl(p.menge)} ${esc(einheitLang(p.einheit, p.menge))}</td>
      <td class="r">${geld(Math.round(p.einzelpreis * 100))}</td><td class="r">${mitMwst ? zahl(p.mwstSatz) + ' %' : '–'}</td><td class="r">${geld(p.nettoCent)}</td></tr>`;
  }).join('');
  const bank = [a.kontoinhaber || a.name, a.bank, a.iban && `IBAN: ${a.iban}`, a.bic && `BIC: ${a.bic}`].filter(Boolean).join('  ·  ');
  const steuer = [a.steuernummer && `Steuernummer: ${a.steuernummer}`, a.ustId && `USt-IdNr.: ${a.ustId}`].filter(Boolean).join('  ·  ');
  return `<div class="dblatt dk-${d.kopf} dt-${d.tabelle} ds-${d.summe} ${d.schrift === 'serif' ? 'serif' : ''}" style="--ak:${d.akzent};--hell:${d.hell}">
    ${kopf}
    <div class="db-empf"><strong>${esc(k.name)}</strong><div>${esc(k.strasse)}</div><div>${esc(k.plz)} ${esc(k.ort)}</div>${k.kundennummer ? `<div class="db-klein">Kundennr.: ${esc(k.kundennummer)}</div>` : ''}</div>
    <div class="db-titel">Rechnung ${esc(r.nummer)}</div>
    <div class="db-meta">${meta.map(([l, w]) => `<div><b>${l}:</b> ${esc(w)}</div>`).join('')}</div>
    <table class="db-tab"><thead><tr><th>Pos.</th><th>Beschreibung</th><th>Menge</th><th class="r">Preis</th><th class="r">MwSt</th><th class="r">Gesamt</th></tr></thead><tbody>${zeilen}</tbody></table>
    <div class="db-summen"><div><span>Summe netto:</span><span>${geld(s.nettoCent)}</span></div>
      ${mitMwst ? s.steuerGruppen.map((g) => `<div><span>zzgl. MwSt. ${zahl(g.satz)} %:</span><span>${geld(g.steuerCent)}</span></div>`).join('') : ''}
      <div class="db-gesamt"><span>Gesamtbetrag:</span><span>${geld(s.bruttoCent)}</span></div></div>
    ${s.art.hinweis ? `<p class="db-hinweis">${esc(s.art.hinweis)}</p>` : ''}
    <p class="db-hinweis">Bitte überweisen Sie den Gesamtbetrag bis zum ${datumDe(r.faelligAm)} auf das unten angegebene Konto. Verwendungszweck: ${esc(r.nummer)}</p>
    <div class="db-fuss"><div>${esc(bank)}</div><div>${esc(steuer)}</div></div>
  </div>`;
}
/** Blatt in einen Rahmen beliebiger Breite einpassen. */
const skaliereBlaetter = (root = document) => $$('.blatt-rahmen', root).forEach((r) => r.style.setProperty('--s', r.clientWidth / 595));

async function zeigeDesign() {
  const aktuell = designVon(state.profil.design).id;
  const beispiele = Object.fromEntries(await Promise.all(DESIGNS.map(async (d) => [d.id, await beispielRechnung(d.id)])));
  const karte = (d) => `<button type="button" class="design-karte ${d.id === aktuell ? 'gewaehlt' : ''}" data-design="${d.id}" aria-label="Design ${esc(d.name)} ansehen">
      <div class="blatt-rahmen">${designBlattHtml(d, beispiele[d.id])}</div>
      <div class="design-name"><strong>${esc(d.name)}</strong>${d.id === aktuell ? ' <span class="badge">✓ Standard</span>' : ''}<br><span class="hinweis">${esc(d.beschreibung)}</span></div></button>`;
  const p = state.profil;
  view.innerHTML = `
    <div class="kopf"><div><h1>Design</h1><p class="hinweis" style="margin:4px 0 0">So sehen deine E-Rechnungen aus. Antippen zum Vergrößern, dann „Als Standard wählen“.</p></div></div>
    <div class="karte">
      <div class="feld" style="margin:0"><label>Dein Logo <span class="hinweis">(optional, erscheint auf jeder E-Rechnung)</span></label>
        <div class="logo-feld"><img id="logo-vorschau" alt="Dein Logo" ${p.logo ? `src="${esc(p.logo)}"` : 'hidden'}>
          <label class="btn klein" style="margin:0;color:var(--text)">${p.logo ? 'Logo ändern…' : 'Logo hochladen…'}<input type="file" id="logo-datei" accept="image/png,image/jpeg" hidden></label>
          <button type="button" class="link-btn" id="logo-weg" ${p.logo ? '' : 'hidden'}>entfernen</button></div></div>
    </div>
    <h2>Nüchtern <span class="hinweis">· schwarz-weiß</span></h2>
    <div class="design-galerie">${DESIGNS.filter((d) => d.gruppe === 'nuechtern').map(karte).join('')}</div>
    <h2>Farbig</h2>
    <div class="design-galerie">${DESIGNS.filter((d) => d.gruppe === 'bunt').map(karte).join('')}</div>
    <p class="hinweis">Das Design gilt für alle neuen E-Rechnungen. Bereits erstellte E-Rechnungen bleiben unverändert (GoBD).</p>`;
  skaliereBlaetter(view);
  window.onresize = () => skaliereBlaetter(view);
  $$('[data-design]', view).forEach((b) => b.onclick = () => designLupe(b.dataset.design, beispiele));
  $('#logo-datei').onchange = async (e) => {
    const datei = e.target.files[0]; if (!datei) return;
    try {
      await db.speichereProfil({ ...state.profil, logo: await bildVerkleinern(datei) });
      toast('Logo gespeichert 👍'); route();
    } catch { toast('Das Bild konnte nicht gelesen werden (bitte PNG oder JPG).'); }
  };
  $('#logo-weg').onclick = async () => { await db.speichereProfil({ ...state.profil, logo: null }); toast('Logo entfernt.'); route(); };
}

/** Großansicht eines Designs mit Blättern und „Als Standard wählen“.
 *  wahl(id): eigene Aktion statt „Als Standard wählen“ (Einrichtung: „Dieses Design nehmen“). */
function designLupe(id, beispiele, wahl = null) {
  let i = DESIGNS.findIndex((d) => d.id === id);
  let lupe = $('#lupe');
  if (!lupe) { lupe = Object.assign(document.createElement('dialog'), { id: 'lupe' }); document.body.append(lupe); }
  const zeichne = () => {
    const d = DESIGNS[i];
    const istStandard = designVon(state.profil.design).id === d.id;
    lupe.innerHTML = `<div class="lupe-kopf"><button type="button" class="icon-btn" data-l="zurueck" aria-label="Voriges Design">‹</button>
        <div class="lupe-titel"><strong>${esc(d.name)}</strong> <span class="hinweis">${i + 1} von ${DESIGNS.length} · ${esc(d.beschreibung)}</span></div>
        <button type="button" class="icon-btn" data-l="weiter" aria-label="Nächstes Design">›</button>
        <button type="button" class="icon-btn" data-l="zu" aria-label="Schließen">✕</button></div>
      <div class="lupe-blatt"><div class="blatt-rahmen">${designBlattHtml(d, beispiele[d.id])}</div></div>
      <div class="lupe-knoepfe">
        ${istStandard ? `<span class="badge gross-badge">${wahl ? '✓ Ausgewählt' : '✓ Das ist dein Standard'}</span>${wahl ? '<button type="button" class="primaer gross" data-l="zu">Weiter</button>' : ''}` : `<button type="button" class="primaer gross" data-l="standard">${wahl ? 'Dieses Design nehmen' : 'Als Standard wählen'}</button>`}
        <button type="button" data-l="pdf">Beispiel als PDF</button></div>`;
    skaliereBlaetter(lupe);
    $$('[data-l]', lupe).forEach((b) => b.onclick = async () => {
      const a = b.dataset.l;
      if (a === 'zu') return lupe.close();
      if (a === 'zurueck') { i = (i + DESIGNS.length - 1) % DESIGNS.length; return zeichne(); }
      if (a === 'weiter') { i = (i + 1) % DESIGNS.length; return zeichne(); }
      if (a === 'standard' && wahl) { lupe.close(); return wahl(d.id); }
      if (a === 'standard') {
        await db.speichereProfil({ ...state.profil, design: d.id });
        await ladeStammdaten();
        toast(`„${d.name}“ ist jetzt dein Standard-Design 👍`);
        lupe.close(); route();
      }
      if (a === 'pdf') {
        b.disabled = true; b.textContent = 'Wird erstellt …';
        try {
          const { pdf } = await erzeugeZugferdPdf(beispiele[d.id], await pdfDeps());
          const url = URL.createObjectURL(new Blob([pdf], { type: 'application/pdf' }));
          if (!window.open(url, '_blank')) herunterladen(new Blob([pdf], { type: 'application/pdf' }), `Beispiel-${d.name}.pdf`);
        } catch (err) { console.error(err); toast('Das Beispiel-PDF konnte nicht erstellt werden.'); }
        b.disabled = false; b.textContent = 'Beispiel als PDF';
      }
    });
  };
  lupe.onkeydown = (e) => {
    if (e.key === 'ArrowLeft') { i = (i + DESIGNS.length - 1) % DESIGNS.length; zeichne(); }
    if (e.key === 'ArrowRight') { i = (i + 1) % DESIGNS.length; zeichne(); }
  };
  lupe.onclick = (e) => { if (e.target === lupe) lupe.close(); };
  if (!lupe.open) lupe.showModal();
  zeichne();
}

// ================= PROFIL =================
// ================= ANGEBOTE =================
const umschalter = (aktiv) => `<div class="umschalter" role="tablist">
  <a href="#rechnungen" class="${aktiv === 'rechnungen' ? 'an' : ''}" role="tab">E-Rechnungen</a>
  <a href="#angebote" class="${aktiv === 'angebote' ? 'an' : ''}" role="tab">Angebote</a></div>`;
const ANGEBOT_STATUS = { offen: 'offen', angenommen: 'angenommen', abgelehnt: 'abgelehnt', abgerechnet: 'in E-Rechnung' };
const angebotDateiname = (a) => `Angebot_${a.nummer.replace(/[^\w.-]+/g, '_')}.pdf`;
async function angebotPdfBlob(a) {
  const { pdf } = await erzeugeAngebotPdf(a, await pdfDeps());
  return new Blob([pdf], { type: 'application/pdf' });
}

async function zeigeAngebote() {
  const angebote = (await db.alle('angebote')).sort((x, y) => `${y.datum}|${y.erstelltAm}`.localeCompare(`${x.datum}|${x.erstelltAm}`));
  const offenSumme = angebote.filter((a) => a.status === 'offen' || a.status === 'angenommen').reduce((s, a) => s + a.bruttoCent, 0);
  view.innerHTML = `${umschalter('angebote')}
    <div class="kopf"><a class="btn primaer" href="#angebot-neu">+ Neues Angebot</a>
      <div><h1>Angebote</h1><p class="hinweis" style="margin:4px 0 0">Kostenvoranschläge für deine Kunden${offenSumme ? ` · offen: <strong class="betrag">${geld(offenSumme)}</strong>` : ''}</p></div></div>
    <div class="karte tabelle-wrap">${angebote.length ? `<table class="tabelle"><thead><tr><th>Nr.</th><th>Kunde</th><th>Datum</th><th class="nur-breit">gültig bis</th><th>Status</th><th class="r">Brutto</th></tr></thead><tbody>
      ${angebote.map((a) => `<tr class="klickbar" data-id="${a.id}"><td class="nw"><a class="link" href="#angebot?id=${a.id}">${esc(a.nummer)}</a></td><td>${esc(a.kunde.name)}</td><td class="nw">${datumKurz(a.datum)}</td>
        <td class="nur-breit nw">${datumKurz(a.gueltigBis)}</td><td><span class="badge ${a.status}">${ANGEBOT_STATUS[a.status] || a.status}</span></td><td class="r betrag">${geld(a.bruttoCent)}</td></tr>`).join('')}
      </tbody></table>` : '<div class="leer">Noch keine Angebote.<br>Mit „+ Neues Angebot“ schreibst du einen Kostenvoranschlag – wird er angenommen, machst du daraus mit einem Tipp die E-Rechnung.</div>'}</div>`;
  $$('tr[data-id]', view).forEach((tr) => tr.onclick = (e) => { if (!e.target.closest('a')) location.hash = `#angebot?id=${tr.dataset.id}`; });
}

async function zeigeAngebot(params) {
  const a = await db.hole('angebote', params.get('id'));
  if (!a) { view.innerHTML = '<div class="karte leer">Angebot nicht gefunden.<br><br><a class="btn" href="#angebote">Zur Liste</a></div>'; return; }
  const abgerechnet = a.status === 'abgerechnet';
  const abschl = (await db.alle('rechnungen')).filter((x) => x.angebotId === a.id && x.typ === 'abschlag' && x.status !== 'storniert');
  view.innerHTML = `${umschalter('angebote')}
    <div class="kopf"><div><h1>Angebot ${esc(a.nummer)}</h1>
      <p class="hinweis" style="margin:4px 0 0"><span class="badge ${a.status}">${ANGEBOT_STATUS[a.status] || a.status}</span> · gültig bis ${datumKurz(a.gueltigBis)}
        ${abgerechnet && a.rechnungId ? ` · <a class="link" href="#rechnung?id=${a.rechnungId}">E-Rechnung ${esc(a.rechnungNummer || '')}</a>` : ''}</p></div>
      <div class="pdf-knopf"><span class="pdf-reihe"><button class="primaer" data-a="senden">Per E-Mail senden</button><button data-a="pdf">Angebot speichern (PDF)</button></span>
        <button type="button" class="link-btn" data-a="teilen">Teilen…</button></div></div>
    ${a.versand?.length ? `<p class="hinweis versand-info">✓ Gesendet ${a.versand.map((v) => `am ${datumKurz(v.am.slice(0, 10))} an ${esc(v.an)}`).join(', ')}</p>` : ''}
    ${abgerechnet ? '' : `<div class="karte angebot-umwandeln"><div><strong>${abschl.length ? 'Auftrag fertig?' : 'Auftrag bekommen?'}</strong><br><span class="hinweis">${abschl.length
        ? `Alle Positionen kommen in die Schlussrechnung – die Abschläge ${abschl.map((x) => esc(x.nummer)).join(', ')} werden automatisch abgezogen.`
        : 'Alle Positionen werden in eine neue E-Rechnung übernommen – du kannst sie dort noch anpassen. Bei großen Aufträgen vorher eine Abschlagsrechnung stellen.'}</span>
        ${abschl.length ? `<ul class="liste kompakt">${abschl.map((x) => `<li><a class="link" href="#rechnung?id=${x.id}">Abschlagsrechnung ${esc(x.nummer)}</a> · ${datumKurz(x.datum)} · ${geld(x.bruttoCent)} · ${STATUS_TEXT[x.status]}</li>`).join('')}</ul>` : ''}</div>
      <div class="aktionen"><button data-a="abschlag">Abschlagsrechnung…</button><button class="primaer" data-a="rechnung">${abschl.length ? 'Schlussrechnung erstellen →' : 'In E-Rechnung umwandeln →'}</button></div></div>`}
    <div class="karte rechnungsblatt">${rechnungsblattHtml(a)}</div>
    <div class="aktionen" style="margin-top:16px">
      ${a.status === 'offen' ? '<button data-a="angenommen">Als angenommen markieren</button><button data-a="abgelehnt">Als abgelehnt markieren</button>' : ''}
      ${a.status === 'angenommen' || a.status === 'abgelehnt' ? '<button data-a="offen">Wieder auf offen</button>' : ''}
      <button data-a="kopie">Kopieren</button>
      ${abgerechnet ? '' : '<button data-a="loeschen" class="gefahr">Löschen</button>'}
      <a class="btn" href="#angebote">Zur Liste</a>
    </div>`;
  $$('[data-a]', view).forEach((b) => b.onclick = async () => {
    try {
      const was = b.dataset.a;
      if (was === 'pdf') herunterladen(await angebotPdfBlob(a), angebotDateiname(a));
      if (was === 'teilen') await teilen(await angebotPdfBlob(a), angebotDateiname(a), `Angebot ${a.nummer}`);
      if (was === 'senden') angebotSenden(a);
      if (['angenommen', 'abgelehnt', 'offen'].includes(was)) { await db.speichere('angebote', { ...a, status: was }); route(); }
      if (was === 'kopie') { state.vorlage = a; location.hash = '#angebot-neu'; }
      if (was === 'rechnung') { state.vorlage = a; location.hash = '#rechnung-neu'; }
      if (was === 'abschlag') abschlagDialog(a, abschl);
      if (was === 'loeschen') {
        if (!(await bestaetige(`Angebot ${a.nummer} löschen?`))) return;
        await db.loesche('angebote', a.id); toast('Angebot gelöscht.'); location.hash = '#angebote';
      }
    } catch (err) { console.error(err); toast(err.message); }
  });
}

/** Abschlagsrechnung zu einem Angebot: Prozentsatz wählen, je Steuersatz eine Position. */
function abschlagDialog(an, bisher) {
  const s = berechne(an.positionen, an.steuerart, an.rabattProzent);
  const schonCent = bisher.reduce((x, r) => x + r.bruttoCent, 0);
  oeffneDialog(`
    <h2>Abschlagsrechnung <span class="hinweis">zu Angebot ${esc(an.nummer)}</span></h2>
    <p class="hinweis">Angebotssumme: <strong>${geld(s.bruttoCent)}</strong>${schonCent ? ` · bereits abgerechnet: ${geld(schonCent)}` : ''}. Die Abschläge werden später in der Schlussrechnung automatisch abgezogen.</p>
    ${feld('prozent', 'Abschlag (% der Angebotssumme)', bisher.length ? 20 : 30, 'inputmode="decimal"')}
    <p id="ab-vorschau" class="rechnung-zeile"></p>
    <div class="fuss"><span></span><div class="aktionen"><button type="submit" value="abbrechen" formnovalidate>Abbrechen</button><button type="submit" class="primaer">Weiter zur Abschlagsrechnung →</button></div></div>`, {
    onOpen(form) {
      const zeige = () => { const p = num(form.prozent.value); $('#ab-vorschau', form).innerHTML = `${zahl(p)} % = <strong>${geld(Math.round((s.bruttoCent * p) / 100))}</strong> brutto`; };
      form.prozent.oninput = zeige; zeige();
    },
    async onSubmit(d) {
      const p = num(d.prozent);
      if (!(p > 0 && p <= 100)) { toast('Bitte einen Prozentsatz zwischen 1 und 100 eingeben.'); return false; }
      const mehrere = s.steuerGruppen.length > 1;
      state.vorlage = {
        typ: 'abschlag', angebotId: an.id, nummer: an.nummer, kundeId: an.kundeId, steuerart: an.steuerart, projektName: an.projektName || '',
        positionen: s.steuerGruppen.map((g) => ({
          beschreibung: `Abschlag ${zahl(p)} % auf Angebot ${an.nummer}${an.projektName ? ` (${an.projektName})` : ''}${mehrere ? ` – Anteil ${zahl(g.satz)} % MwSt.` : ''}`,
          menge: 1, einheit: 'Pauschal', einzelpreis: Math.round((g.basisCent * p) / 100) / 100, mwstSatz: g.satz, kategorie: 'sonstiges',
        })),
      };
      setTimeout(() => { location.hash = '#rechnung-neu'; }, 0);
    },
  });
}

// ---------- Nummernkreise (E-Rechnungen und Angebote) ----------
const NR_TYPEN = {
  rechnung: { titel: 'Rechnungsnummern', mehrzahl: 'E-Rechnungen', naechstes: 'Deine nächste E-Rechnung', wort: 'Rechnungsnummer', vor: '', store: 'rechnungen',
    f: { art: 'nummernArt', format: 'nummernFormat', reset: 'nummernReset', letzte: 'letzteNummer', naechste: 'naechsteNr' } },
  angebot: { titel: 'Angebotsnummern', mehrzahl: 'Angebote', naechstes: 'Dein nächstes Angebot', wort: 'Angebotsnummer', vor: 'AN-', store: 'angebote',
    f: { art: 'angebotArt', format: 'angebotFormat', reset: 'angebotReset', letzte: 'angebotLetzte', naechste: 'angebotNaechste' } },
};
const nummernArten = (vor) => {
  const bsp = vor || 'RE-';
  return [
    { id: 'jahr', name: 'Jahr + Nummer', bsp: `${vor}2026-001`, text: 'beginnt jedes Jahr wieder bei 001', format: `${vor}{JJJJ}-{NNN}`, reset: 'jahr' },
    { id: 'monat', name: 'Jahr, Monat + Nummer', bsp: `${vor}2026-11-001`, text: 'zählt innerhalb des Jahres weiter', format: `${vor}{JJJJ}-{MM}-{NNN}`, reset: 'jahr' },
    { id: 'zaehlen', name: 'Einfach durchzählen', bsp: `${vor}1001, ${vor}1002 …`, text: 'eine Zahl, die immer weiterläuft', format: `${vor}{NNNN}`, reset: 'nie', start: 1001 },
    { id: 'fortfuehren', name: 'Bisherige Nummern fortführen', bsp: `${bsp}0815 → ${bsp}0816`, text: 'du hast schon welche geschrieben' },
    { id: 'eigen', name: 'Eigenes Format', bsp: `${bsp}{JJ}-{NNN}`, text: 'Aufbau selbst bestimmen' },
  ];
};
const nrArtVon = (p, typ) => {
  const T = NR_TYPEN[typ]; const fmt = p[T.f.format];
  // „Fortführen“ ist nur ein Einstieg: gespeichert wird daraus das eigene Format, weiter ab dem echten Zählerstand
  if (p[T.f.art] === 'fortfuehren') return 'eigen';
  return p[T.f.art] || (!fmt || fmt === nummernArten(T.vor)[0].format ? 'jahr' : 'eigen');
};
function nummernBlockHtml(typ, p) {
  const T = NR_TYPEN[typ]; const F = T.f; const art = nrArtVon(p, typ);
  return `<h2>${T.titel}</h2>
      <p class="hinweis" style="margin-top:0">Wie sollen deine ${T.mehrzahl} nummeriert werden? Jede Nummer wird nur einmal vergeben.</p>
      <div class="nr-arten">
        ${nummernArten(T.vor).map((n) => `<label class="nr-art"><input type="radio" name="${F.art}" value="${n.id}" ${art === n.id ? 'checked' : ''}>
          <span><span class="bsp">${esc(n.bsp)}</span><strong>${esc(n.name)}</strong><br><span class="hinweis">${esc(n.text)}</span></span></label>`).join('')}
      </div>
      <div data-nr="${typ}-fortfuehren" hidden>${feld(F.letzte, `Deine letzte ${T.wort}`, p[F.letzte] || '', `placeholder="z. B. ${T.vor || 'RE-'}2026-0147" autocomplete="off"`)}
        <p class="hinweis">Die App zählt einfach von dort weiter – mit deinem bisherigen Aufbau.</p></div>
      <div data-nr="${typ}-eigen" hidden><div class="reihe">${feld(F.format, 'Eigenes Format', p[F.format] || nummernArten(T.vor)[0].format, 'autocomplete="off"')}
        ${auswahl(F.reset, 'Laufende Nummer', [['jahr', 'beginnt jedes Jahr neu'], ['nie', 'zählt immer weiter']], p[F.reset] || 'jahr')}</div>
        <p class="hinweis">Bausteine: {JJJJ} Jahr · {JJ} Jahr kurz · {MM} Monat · {NNN} laufende Nummer (Anzahl N = Stellen). Beispiel: ${T.vor || 'RE-'}{JJ}{MM}-{NNN}</p></div>
      <div data-nr="${typ}-start">${feld(F.naechste, 'Nächste laufende Nummer', '', 'type="number" min="1" step="1" style="max-width:160px"')}</div>
      <p class="nr-ergebnis">${T.naechstes} bekommt die Nummer <strong data-nr="${typ}-vorschau">…</strong></p>`;
}
/** Verknüpft Auswahl, Felder und Vorschau eines Nummernblocks; liefert berechne() → { format, reset, naechste } | { fehler }. */
function nummernBlockLogik(form, typ, nk) {
  const T = NR_TYPEN[typ]; const F = T.f; const arten = nummernArten(T.vor);
  const jahr = Number(heute().slice(0, 4)); const monat = Number(heute().slice(5, 7));
  const el = (n) => form.elements[n];
  const teil = (n) => $(`[data-nr="${typ}-${n}"]`, form);
  const standVon = (reset) => nk[reset === 'nie' ? 'fortlaufend' : String(jahr)] || 0;
  const startVorschlag = (artId) => {
    const n = arten.find((x) => x.id === artId);
    const stand = standVon(n?.reset || el(F.reset).value);
    return stand ? stand + 1 : (n?.start || 1);
  };
  const berechne = () => {
    const artId = el(F.art).value;
    if (artId === 'fortfuehren') return { ...nummerFortfuehren(el(F.letzte).value, jahr), fortgefuehrt: true };
    const n = arten.find((x) => x.id === artId);
    const format = n?.format || el(F.format).value.trim();
    const reset = n?.reset || el(F.reset).value;
    if (!/\{N+\}/.test(format)) return { fehler: `${T.titel}: Im eigenen Format fehlt die laufende Nummer {NNN}.` };
    const naechste = Math.floor(num(el(F.naechste).value));
    if (!(naechste >= 1)) return { fehler: `${T.titel}: Bitte die nächste laufende Nummer eintragen (ab 1).` };
    return { format, reset, naechste };
  };
  const anzeigen = () => {
    const artId = el(F.art).value;
    teil('fortfuehren').hidden = artId !== 'fortfuehren';
    teil('eigen').hidden = artId !== 'eigen';
    teil('start').hidden = artId === 'fortfuehren';
    const e = berechne();
    teil('vorschau').textContent = !e.fehler ? db.formatiereNummer(e.format, jahr, e.naechste, monat)
      : artId === 'fortfuehren' && !el(F.letzte).value.trim() ? '– (erst letzte Nummer eintragen)' : '⚠ ' + e.fehler.replace(/^[^:]+: /, '');
  };
  el(F.naechste).value = startVorschlag(el(F.art).value);
  $$(`input[name="${F.art}"]`, form).forEach((r) => r.onchange = () => { el(F.naechste).value = startVorschlag(r.value); anzeigen(); });
  el(F.reset).onchange = () => { el(F.naechste).value = startVorschlag('eigen'); anzeigen(); };
  [el(F.naechste), el(F.letzte), el(F.format)].forEach((x) => x.oninput = anzeigen);
  anzeigen();
  return berechne;
}
/** Übernimmt einen Nummernblock ins Profil und setzt bei Bedarf den Zähler. Liefert einen Fehlertext oder ''. */
async function nummernUebernehmen(neu, typ, berechne) {
  const T = NR_TYPEN[typ]; const F = T.f;
  const nr = berechne();
  if (nr.fehler) return nr.fehler;
  neu[F.format] = nr.format; neu[F.reset] = nr.reset;
  if (nr.fortgefuehrt) { neu[F.art] = 'eigen'; neu[F.letzte] = ''; }
  delete neu[F.naechste];
  const jahr = Number(heute().slice(0, 4));
  const naechsteNummer = db.formatiereNummer(nr.format, jahr, nr.naechste, Number(heute().slice(5, 7)));
  const stand = (await db.holeNummernkreis(typ))[db.zaehlerSchluessel(neu, jahr, typ)] || 0;
  if (stand + 1 !== nr.naechste) {
    if ((await db.alle(T.store)).some((x) => x.nummer === naechsteNummer)) return `Die Nummer ${naechsteNummer} gibt es schon – bitte eine höhere Nummer wählen.`;
    await db.setzeNaechsteNummer(neu, jahr, nr.naechste, typ);
  }
  return '';
}

/** Aus der letzten bisherigen Nummer Format + nächste Nummer ableiten: „RE-2026-0147“ → RE-{JJJJ}-{NNNN}, weiter mit 148. */
function nummerFortfuehren(letzte, jahr) {
  const t = String(letzte || '').trim();
  if (!t) return { fehler: 'Bitte deine letzte Nummer eintragen.' };
  const m = t.match(/^(.*?)(\d+)(\D*)$/);
  if (!m) return { fehler: 'Die Nummer muss eine Zahl enthalten, z. B. RE-0815.' };
  let [, vorne, ziffern, hinten] = m;
  if (/[{}]/.test(vorne + hinten)) return { fehler: 'Bitte ohne geschweifte Klammern eingeben.' };
  // Steht ein Jahr vorne drin (dieses oder eines der letzten fünf), wird es zum Platzhalter – jedes Jahr beginnt die Zählung neu.
  // Stammt die letzte Nummer aus einem früheren Jahr („RE-2025-0147“ im Jahr 2026), geht es mit RE-2026-0001 los.
  const jm = vorne.match(/(^|\D)(20\d{2})(?=\D|$)/);
  const nrJahr = jm && Number(jm[2]) <= jahr && Number(jm[2]) >= jahr - 5 ? Number(jm[2]) : 0;
  if (nrJahr) vorne = vorne.replace(jm[0], `${jm[1]}{JJJJ}`);
  return { format: `${vorne}{${'N'.repeat(ziffern.length)}}${hinten}`, reset: nrJahr ? 'jahr' : 'nie', naechste: nrJahr && nrJahr < jahr ? 1 : Number(ziffern) + 1 };
}

/** Das Bexeta-Logo als Muster (PNG-Daten-URL, wie ein hochgeladenes Logo) */
let bexetaLogoCache = null;
async function bexetaLogo() {
  if (bexetaLogoCache) return bexetaLogoCache;
  await document.fonts?.ready;
  const c = Object.assign(document.createElement('canvas'), { width: 560, height: 160 });
  const g = c.getContext('2d');
  g.fillStyle = '#0E7C7B';
  g.beginPath(); g.roundRect(8, 8, 144, 144, 32); g.fill();
  g.fillStyle = '#fff'; g.font = 'bold 104px system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('B', 80, 86);
  g.fillStyle = '#0E7C7B'; g.textAlign = 'left'; g.font = 'bold 96px system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif';
  g.fillText('exeta', 160, 86);
  bexetaLogoCache = c.toDataURL('image/png');
  return bexetaLogoCache;
}
/** Logo auf eine handliche Größe bringen (PNG, max. 600 × 240 px) – hält Datenbank und PDF klein. */
async function bildVerkleinern(datei, maxB = 600, maxH = 240) {
  const url = URL.createObjectURL(datei);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const f = Math.min(1, maxB / img.width, maxH / img.height);
    const c = Object.assign(document.createElement('canvas'), { width: Math.round(img.width * f), height: Math.round(img.height * f) });
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/png');
  } finally { URL.revokeObjectURL(url); }
}

async function zeigeProfil() {
  const p = state.profil;
  const persistiert = await navigator.storage?.persisted?.();
  const nks = { rechnung: await db.holeNummernkreis('rechnung'), angebot: await db.holeNummernkreis('angebot') };
  view.innerHTML = `
    <div class="kopf"><h1>Profil & Einstellungen</h1></div>
    ${musterHinweisHtml()}
    <form id="profil" class="karte" novalidate>
      <h2 style="margin-top:0">Deine Firmendaten</h2>
      <p class="hinweis">Erscheinen automatisch auf jeder E-Rechnung. Rot markierte Felder sind Pflicht (§ 14 UStG).</p>
      ${feld('name', 'Name / Firma *', p.name, 'required autocomplete="organization"')}
      ${geschaeftsfelderHtml(p)}
      <div class="feld"><label>Logo <span class="hinweis">(optional – Aussehen der E-Rechnung unter <a class="link" href="#design">Design</a>)</span></label>
        <div class="logo-feld"><img id="logo-vorschau" alt="Dein Logo" ${p.logo ? `src="${esc(p.logo)}"` : 'hidden'}>
          <label class="btn klein" style="margin:0;color:var(--text)">${p.logo ? 'Logo ändern…' : 'Logo wählen…'}<input type="file" id="logo-datei" accept="image/png,image/jpeg" hidden></label>
          <button type="button" class="link-btn" id="logo-weg" ${p.logo ? '' : 'hidden'}>entfernen</button></div></div>
      ${feld('strasse', 'Straße und Hausnummer *', p.strasse, 'autocomplete="street-address"')}
      <div class="reihe">${feld('plz', 'PLZ *', p.plz)}${feld('ort', 'Ort *', p.ort)}</div>
      <details class="mehr"><summary>Kontakt & Land <span class="hinweis">(optional)</span></summary>
      ${auswahl('land', 'Land', landOptionen, p.land || 'DE')}
      <div class="reihe">${feld('email', 'E-Mail', p.email, 'type="email"')}${feld('telefon', 'Telefon', p.telefon, 'type="tel"')}</div>
      ${feld('webseite', 'Webseite', p.webseite)}</details>
      <h2>Steuer</h2>
      <p class="hinweis">Steuernummer vom Finanzamt <strong>oder</strong> USt-IdNr. – eins von beiden muss auf jede E-Rechnung.</p>
      <div class="reihe">${feld('steuernummer', 'Steuernummer <span class="pflicht-tag">eins von beiden</span>', p.steuernummer, 'placeholder="z. B. 217/5555/1234" data-pflicht-gruppe="steuer"')}${feld('ustId', 'USt-IdNr. <span class="pflicht-tag">eins von beiden</span>', p.ustId, 'placeholder="DE…" data-pflicht-gruppe="steuer"')}</div>
      <label class="check"><input type="checkbox" name="kleinunternehmer" ${p.kleinunternehmer ? 'checked' : ''}> Kleinunternehmer nach § 19 UStG (keine Umsatzsteuer)</label>
      <h2>Bankverbindung</h2>
      ${feld('iban', 'IBAN', p.iban, 'autocomplete="off" placeholder="DE00 0000 0000 0000 0000 00"')}
      <label class="check"><input type="checkbox" name="girocode" ${p.girocode !== false ? 'checked' : ''}> <strong>GiroCode</strong> auf E-Rechnungen drucken <span class="hinweis">(QR-Code: Kunde scannt mit der Banking-App, Betrag und IBAN sind schon ausgefüllt)</span></label>
      <details class="mehr"><summary>BIC, Bank, Kontoinhaber <span class="hinweis">(optional)</span></summary>
      <div class="reihe">${feld('bic', 'BIC', p.bic)}${feld('bank', 'Bank', p.bank)}</div>
      ${feld('kontoinhaber', 'Kontoinhaber (falls abweichend)', p.kontoinhaber)}</details>
      <div class="reihe">
        ${feld('zahlungszielTage', 'Standard-Zahlungsziel (Tage)', p.zahlungszielTage ?? 14, 'type="number" min="0"')}
        ${feld('skontoProzent', 'Standard-Skonto (%)', p.skontoProzent ?? '', 'inputmode="decimal" placeholder="z. B. 2"')}
        ${feld('skontoTage', 'Skonto innerhalb (Tage)', p.skontoTage ?? '', 'inputmode="numeric" placeholder="z. B. 7"')}
        ${feld('mahngebuehr', 'Mahngebühr ab 1. Mahnung (€)', p.mahngebuehr ?? 5, 'inputmode="decimal"')}
      </div>
      <label class="check"><input type="checkbox" name="bruttoPreise" ${p.bruttoPreise ? 'checked' : ''}> Ich verkaufe meist an <strong>Privatkunden</strong> – Preise inkl. MwSt. eingeben</label>

      ${nummernBlockHtml('rechnung', p)}
      ${nummernBlockHtml('angebot', p)}
      ${feld('angebotGueltigTage', 'Angebote gelten (Tage)', p.angebotGueltigTage ?? 30, 'type="number" min="1" style="max-width:140px"')}
      <div class="aktionen" style="justify-content:flex-end"><button class="primaer" type="submit">Speichern</button></div>
    </form>

    <h2>${KAUF_AKTIV ? 'Lizenz' : 'Version'}</h2>
    <div class="karte">${istTest()
      ? (KAUF_AKTIV ? `<p style="margin-top:0"><strong>Testversion</strong> – ${TEST_LIMIT} E-Rechnungen mit Wasserzeichen.</p><div class="aktionen"><button type="button" class="primaer" data-kaufen>Bexeta kaufen – ${preisText()}</button><button type="button" data-lizenz>Lizenz eingeben</button><button type="button" class="link-btn" data-konto="anmelden">Ich habe schon ein Konto</button></div>`
        : `<p style="margin-top:0"><strong>Testversion</strong> – ${TEST_LIMIT} E-Rechnungen mit Wasserzeichen, zum Ausprobieren.</p><p class="hinweis">„Richtig starten“ löscht die Testdaten auf diesem Gerät und richtet Bexeta mit deinen echten Daten ein.</p><div class="aktionen">${richtigStartenKnopf('primaer')}</div>`)
      : state.lizenz?.quelle === 'start' ? `<p style="margin-top:0"><strong>✓ Bexeta läuft</strong> · gestartet am ${datumDe(state.lizenz.seit.slice(0, 10))}</p><p class="hinweis">Von vorn beginnen: unten unter „Entwickler“ → „Alles zurücksetzen“.</p>`
      : `<p style="margin-top:0"><strong>✓ Vollversion</strong>${state.lizenz?.email ? ` · ${esc(state.lizenz.email)}` : ''}</p>
        ${cloud.angemeldet()
          ? `<p class="hinweis">Deine Daten werden <strong>Ende-zu-Ende verschlüsselt</strong> gesichert und zwischen deinen Geräten abgeglichen. <span id="sync-zuletzt"></span></p>
            <div class="aktionen"><button type="button" data-konto="sync">Jetzt abgleichen</button><button type="button" data-konto="passwort">Passwort ändern</button><button type="button" data-konto="wh">Neuer Wiederherstellungsschlüssel</button><button type="button" class="link-btn" data-konto="abmelden">Abmelden</button></div>`
          : state.lizenz?.quelle === 'konto' ? '<div class="aktionen"><button type="button" class="primaer" data-konto="anmelden">Anmelden</button></div>' : ''}`}</div>

    <h2>Was verkaufst du?</h2>
    <div class="karte"><p class="hinweis" style="margin-top:0">Danach richten sich Startseite, Rundgang, Assistent und die Beispiele. Alle Funktionen bleiben immer verfügbar.</p>
      ${taetigkeitKartenHtml(state.profil.taetigkeiten || [], 'taetigkeit')}
      <div class="aktionen"><button type="button" id="taetigkeit-speichern">Übernehmen</button></div></div>

    ${istTest() ? '' : `<h2>Bedienung</h2>
    <div class="karte"><p class="hinweis" style="margin-top:0">Ein Klick auf Kunden, Positionen, Vorlagen, Design oder Profil öffnet jeweils einen kurzen <strong>Assistenten</strong>. Oben rechts darin führt <strong>„Expertenmodus“</strong> zur vollständigen Ansicht – wie hier.</p>
      <div class="aktionen"><button type="button" id="voll-neu">Einrichtung noch einmal durchlaufen</button></div></div>`}

    <h2>Hilfe</h2>
    <div class="karte aktionen"><button type="button" id="rundgang-start">Rundgang noch einmal ansehen</button>
      <button type="button" id="assistent-start">Erste-Rechnung-Assistent wieder einblenden</button></div>

    <h2>Datensicherung</h2>
    <div class="karte">
      <p class="hinweis">Alle Daten liegen nur auf diesem Gerät (im Browser). Sichere sie regelmäßig als Datei – damit kannst du sie auch auf ein anderes Gerät übertragen.
      ${persistiert === false ? '<br><strong>Achtung:</strong> Der Browser darf die Daten bei Speicherknappheit löschen. Auf dem iPhone die App über „Teilen → Zum Home-Bildschirm“ installieren.' : ''}</p>
      <div class="aktionen">
        <button id="export">Sicherung exportieren (.json)</button>
        <label class="btn" style="margin:0;color:var(--text);font-size:1rem">Sicherung importieren<input type="file" id="import" accept="application/json,.json" hidden></label>
      </div>
      <p class="hinweis" style="margin-top:16px">Kunden, Positionen und Einheiten aus einer Zusatz-Datei <strong>hinzufügen</strong> (z. B. aus der Buchhaltung-App). Vorhandenes bleibt erhalten, Gleichnamiges wird übersprungen.</p>
      <label class="btn" style="margin:0;color:var(--text);font-size:1rem">Daten hinzufügen…<input type="file" id="import-zusatz" accept="application/json,.json" hidden></label>
    </div>

    <details class="mehr entwickler"><summary>Entwickler</summary>
    <div class="karte gefahr-karte">
      <p><strong>Alles zurücksetzen</strong> – löscht auf diesem Gerät alle Kunden, Positionen, Rechnungsvorlagen, Zeiten, E-Rechnungen und das Profil, dazu den Offline-Speicher. Die App startet danach wie beim allerersten Mal.</p>
      <p class="hinweis">Das kann nicht rückgängig gemacht werden. Vorher wird dir eine Sicherung angeboten.</p>
      <button type="button" class="gefahr" id="reset">Alles zurücksetzen…</button>
      ${LOKAL ? `<p class="hinweis" style="margin-top:16px"><strong>Nur lokal zum Entwickeln</strong> (öffentlich unsichtbar): Testversion/Vollversion umschalten.</p>
      <button type="button" id="dev-lizenz">${istTest() ? 'Als Vollversion markieren' : 'Zurück zur Testversion'}</button>` : ''}
    </div></details>`;

  // Rechnungs- und Angebotsnummern: Auswahl → Format, Zähler, Vorschau
  const form = $('#profil');
  const nrBerechnen = { rechnung: nummernBlockLogik(form, 'rechnung', nks.rechnung), angebot: nummernBlockLogik(form, 'angebot', nks.angebot) };

  let logo = p.logo || null;
  $('#logo-datei').onchange = async (e) => {
    const datei = e.target.files[0]; if (!datei) return;
    try {
      logo = await bildVerkleinern(datei);
      Object.assign($('#logo-vorschau'), { src: logo, hidden: false });
      $('#logo-weg').hidden = false;
      toast('Logo übernommen – zum Behalten unten auf „Speichern“ tippen.');
    } catch { toast('Das Bild konnte nicht gelesen werden (bitte PNG oder JPG).'); }
  };
  $('#logo-weg').onclick = () => { logo = null; $('#logo-vorschau').hidden = true; $('#logo-weg').hidden = true; };
  $('#rundgang-start').onclick = () => starteRundgang(1);
  const modusSetzen = async (m) => { modusSetze(m); await db.speichere('meta', 'fertig', 'vollEinrichtung'); state.assistentPause = 'profil'; toast(m === 'experte' ? 'Expertenmodus ist an.' : 'Der Assistent ist an.'); route(); };
  $('#modus-assistent') && ($('#modus-assistent').onclick = () => modusSetzen('assistent'));
  $('#modus-experte') && ($('#modus-experte').onclick = () => modusSetzen('experte'));
  $('#voll-neu') && ($('#voll-neu').onclick = () => starteRundgang(0));
  $$('[data-lizenz]', view).forEach((b) => b.onclick = lizenzDialog);
  db.hole('meta', 'syncstand').then((s) => { if (s?.zuletzt && $('#sync-zuletzt')) $('#sync-zuletzt').textContent = `Zuletzt abgeglichen: ${new Date(s.zuletzt).toLocaleString('de-DE')}.`; });
  $$('[data-konto]', view).forEach((b) => b.onclick = async () => {
    const was = b.dataset.konto;
    if (was === 'anmelden') return kontoDialog('anmelden');
    if (was === 'passwort') return neuesPasswortDialog(false);
    if (was === 'sync') { b.disabled = true; try { const e = await cloud.abgleichen(); toast(`Abgeglichen ✓${e?.hoch ? ` · ${e.hoch} hochgeladen` : ''}${e?.runter ? ` · ${e.runter} geladen` : ''}`); } catch (e) { toast(e.message); } return route(); }
    if (was === 'wh') {
      if (!(await bestaetige('Neuen Wiederherstellungsschlüssel erzeugen? Der bisherige wird damit ungültig.'))) return;
      try { wiederherstellungsDialog(await cloud.neuerWiederherstellungsschluessel()); } catch (e) { toast(e.message); }
    }
    if (was === 'abmelden') {
      if (!(await bestaetige('Abmelden? Deine Daten bleiben auf diesem Gerät, werden aber nicht mehr abgeglichen, bis du dich wieder anmeldest.'))) return;
      await cloud.abmelden(); db.setzeNummernQuelle(null); toast('Abgemeldet.'); route();
    }
  });
  if ($('#dev-lizenz')) $('#dev-lizenz').onclick = async () => {
    if (istTest()) await db.speichere('meta', { status: 'aktiv', quelle: 'entwickler', seit: new Date().toISOString() }, 'lizenz');
    else await db.loesche('meta', 'lizenz');
    for (const k of ['vollEinrichtung', 'einrichtungSchritt', 'einrichtungPause']) await db.loesche('meta', k);
    modusSetze('assistent');
    state.rundgangGeprueft = false;
    await ladeStammdaten(); toast(istTest() ? 'Testversion aktiv.' : 'Vollversion aktiv (nur Entwicklung).'); route();
  };
  $('#taetigkeit-speichern').onclick = async () => {
    const liste = $$('input[name="taetigkeit"]:checked').map((c) => c.value);
    if (!liste.length) return toast('Bitte mindestens eins ankreuzen.');
    await speichereTaetigkeiten(liste); toast('Übernommen 👍'); aktualisiereCoach();
  };
  $('#assistent-start').onclick = async () => { await db.speichere('meta', 'aktiv', 'onboarding'); await db.speichere('meta', [], 'coachErledigt'); toast('Der Assistent ist wieder da.'); aktualisiereCoach(); };
  $('#profil').onsubmit = async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(e.target));
    const neu = { ...p, ...ohneGfFelder(Object.fromEntries(Object.entries(d).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]))), ...geschaeftsfelderAusForm(d),
      kleinunternehmer: e.target.kleinunternehmer.checked, zahlungszielTage: num(d.zahlungszielTage),
      logo, ustId: d.ustId.replace(/\s/g, '').toUpperCase(), iban: d.iban.replace(/\s/g, '').toUpperCase().replace(/(.{4})/g, '$1 ').trim() };
    if (!neu.name || !neu.strasse || !neu.plz || !neu.ort) return toast('Bitte Name und Adresse ausfüllen.');
    if (!neu.steuernummer && !neu.ustId) return toast('Bitte Steuernummer oder USt-IdNr. eintragen – das ist Pflicht auf E-Rechnungen.');
    const warErsterStart = !profilOk();
    for (const typ of ['rechnung', 'angebot']) { const e = nrBerechnen[typ](); if (e.fehler) return toast(e.fehler); }
    for (const typ of ['rechnung', 'angebot']) { const fehler = await nummernUebernehmen(neu, typ, nrBerechnen[typ]); if (fehler) return toast(fehler); }
    neu.angebotGueltigTage = num(d.angebotGueltigTage) || 30;
    Object.assign(neu, { skontoProzent: num(d.skontoProzent) || '', skontoTage: num(d.skontoTage) || '', mahngebuehr: num(d.mahngebuehr), bruttoPreise: e.target.bruttoPreise.checked, girocode: e.target.girocode.checked });
    await db.speichereProfil(neu);
    navigator.storage?.persist?.();
    await ladeStammdaten();
    if (warErsterStart && (await db.hole('meta', 'onboarding')) !== 'fertig') {
      toast('Prima, dein Profil steht! 👍 Jetzt kommen deine Kunden.');
      location.hash = '#kunden';
    } else { toast('Profil gespeichert.'); route(); }
  };
  $('#export').onclick = async () => { await sicherungSpeichern(); toast('Sicherung gespeichert 👍'); };
  $('#reset').onclick = async () => {
    const anzahl = (await db.alle('rechnungen')).length;
    if (anzahl && window.confirm(`Es gibt ${anzahl} E-Rechnung(en). Vorher eine Sicherung als Datei speichern?`)) {
      herunterladen(new Blob([JSON.stringify(await db.exportiereAlles())], { type: 'application/json' }), `rechnungs-app-sicherung-${heute()}.json`);
    }
    if (!window.confirm('Wirklich ALLE Daten auf diesem Gerät löschen?')) return toast('Abgebrochen – nichts gelöscht.');
    try { await allesLoeschenUndNeu(); } catch (err) { toast(err.message); }
  };
  $('#import-zusatz').onchange = async (e) => {
    const datei = e.target.files[0]; if (!datei) return;
    try {
      const n = await db.importiereZusatz(JSON.parse(await datei.text()));
      toast(`Hinzugefügt: ${n.kunden} Kunden, ${n.leistungen} Positionen, ${n.einheiten} Einheiten${n.uebersprungen ? ` (${n.uebersprungen} schon vorhanden)` : ''}.`);
      route();
    } catch (err) { toast('Import fehlgeschlagen: ' + err.message); }
    e.target.value = '';
  };
  $('#import').onchange = async (e) => {
    const datei = e.target.files[0]; if (!datei) return;
    try {
      const daten = JSON.parse(await datei.text());
      if (!(await bestaetige(`Sicherung vom ${datumDe(daten.exportiertAm?.slice(0, 10))} importieren?\n\nAlle aktuellen Daten auf diesem Gerät werden dabei ERSETZT.`))) return;
      await db.importiereAlles(daten);
      toast('Sicherung importiert.'); route();
    } catch (err) { toast('Import fehlgeschlagen: ' + err.message); }
    e.target.value = '';
  };
}

// ---------- Start ----------
/** Statt einer leeren Seite: verständliche Meldung mit Ausweg. */
function startProblem(titel, text) {
  view.innerHTML = `<div class="karte start-problem"><h2 style="margin-top:0">${titel}</h2><p>${text}</p>
    <div class="aktionen"><button class="primaer" id="neu-laden">Seite neu laden</button></div></div>`;
  $('#neu-laden').onclick = () => location.reload();
}
window.addEventListener('datenbank-blockiert', () => startProblem('Die App ist noch woanders geöffnet',
  'Bexeta wurde aktualisiert und muss ihre Daten einmal umstellen. Dafür bitte <strong>alle anderen Tabs und Fenster von Bexeta schließen</strong> (auch eine installierte App im Dock) – danach lädt sie hier automatisch weiter. Deine Daten bleiben erhalten.'));
const startFehler = (err) => { console.error(err); if (!view.innerHTML.trim()) startProblem('Beim Start ist etwas schiefgegangen', `Bitte die Seite neu laden. Wenn das bleibt, schick diese Meldung an den Support:<br><code>${esc(err?.message || String(err))}</code>`); };
window.addEventListener('unhandledrejection', (e) => startFehler(e.reason));
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(console.warn);
cloud.laden().then(() => { if (cloud.angemeldet()) syncStarten(); }).catch(console.warn);
route().then(kaufRueckkehr).catch(startFehler);
