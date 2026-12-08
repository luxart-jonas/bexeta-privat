// Erzeugt die ZUGFeRD/Factur-X-Rechnung als EINE PDF-Datei:
//  1. menschenlesbare Rechnung (Layout wie buchhaltung-app/backend/pdf_rechnung.py)
//  2. CII-XML (zugferd.js) als "factur-x.xml" eingebettet, AFRelationship=Data
//  3. PDF/A-3B-Metadaten (XMP inkl. Factur-X-Extension-Schema), OutputIntent
// Schritt 2+3 ist der Port von facturx.generate_from_binary() (Python).
//
// Läuft im Browser (window.PDFLib/window.fontkit aus /vendor) und in Node (Tests).
// Abhängigkeiten werden als Parameter übergeben, damit das Modul überall gleich läuft.

import { ciiXml, FACTURX_DATEINAME } from './zugferd.js';
import { berechne, euro, LAENDER, skontoVon, vorauszahlungCent, arbeitskosten35a } from './steuer.js';
import { qrMatrix, giroCodeText } from './qr.js';
import { erzeugeIccProfil } from './icc.js';
import { designVon } from './designs.js';

const MM = 72 / 25.4;
const datumDe = (iso) => (iso ? iso.split('-').reverse().join('.') : '');
/** Wie formatiere_datum_de der Buchhaltung-App: 23.11.26 */
const datumKurz = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(2, 4)}` : '');
const MONATE = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const monatText = (ym) => `${MONATE[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
/** "November 2026" bzw. "September – Oktober 2026" (wie formatiere_leistungsdatum) */
const monatsBereich = (von, bis) => (!bis || bis === von ? monatText(von)
  : von.slice(0, 4) === bis.slice(0, 4) ? `${MONATE[Number(von.slice(5, 7)) - 1]} – ${monatText(bis)}` : `${monatText(von)} – ${monatText(bis)}`);
const geld = (c) => euro(c).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ' €';
const zahl = (n) => String(Math.round(Number(n) * 100) / 100).replace('.', ',');

function einheitText(einheit, m) {
  const e = (einheit || 'Stk.').trim();
  if (Number(m) === 1) return e;
  const plural = { tag: 'Tage', stunde: 'Stunden', woche: 'Wochen', monat: 'Monate' };
  return plural[e.toLowerCase()] || e;
}

function umbrechen(text, font, groesse, breite) {
  const zeilen = [];
  for (const absatz of String(text || '').split('\n')) {
    let zeile = '';
    for (const wort of absatz.split(' ')) {
      const test = zeile ? `${zeile} ${wort}` : wort;
      if (font.widthOfTextAtSize(test, groesse) <= breite || !zeile) zeile = test;
      else { zeilen.push(zeile); zeile = wort; }
    }
    zeilen.push(zeile);
  }
  return zeilen;
}

const farbe = (rgb, hex) => rgb(parseInt(hex.slice(1, 3), 16) / 255, parseInt(hex.slice(3, 5), 16) / 255, parseInt(hex.slice(5, 7), 16) / 255);

async function zeichneRechnung(doc, r, fonts, rgb, design) {
  const D = design;
  const ang = r.typ === 'angebot';
  const storno = r.typ === 'storno';
  const mahn = r.typ === 'mahnung' ? r.mahnung : null;
  const vz = storno ? -1 : 1; // Stornorechnung: alle Beträge negativ
  const TANNE = farbe(rgb, D.akzent);
  const HELL = farbe(rgb, D.hell);
  const WEISS = rgb(1, 1, 1);
  const GRAU = rgb(0x6b / 255, 0x6b / 255, 0x63 / 255);
  const LINIE = rgb(0xe4 / 255, 0xe2 / 255, 0xda / 255);
  const SCHWARZ = rgb(0, 0, 0);
  const [B, H] = [595.28, 841.89];
  const rand = 20 * MM;
  const { regular: F, bold: FB } = fonts;
  const abs = r.absender;
  const k = r.kunde;
  const summen = berechne(r.positionen, r.steuerart, r.rabattProzent);
  const g = (c) => geld(vz * c);
  const vorausCent = vorauszahlungCent(r);
  const zahlbetragCent = summen.bruttoCent - vorausCent;
  const DOK_TITEL = { storno: 'Stornorechnung', abschlag: 'Abschlagsrechnung', schluss: 'Schlussrechnung', angebot: 'Angebot' };
  const mitMwst = summen.art.kategorie === 'S';

  let page = doc.addPage([B, H]);
  const text = (t, x, y, { font = F, size = 9, color = SCHWARZ, rechts = false } = {}) => {
    t = String(t ?? '');
    const xx = rechts ? x - font.widthOfTextAtSize(t, size) : x;
    page.drawText(t, { x: xx, y, size, font, color });
  };
  const linie = (y, { color = LINIE, dicke = 0.6, x1 = rand, x2 = B - rand } = {}) => page.drawLine({ start: { x: x1, y }, end: { x: x2, y }, thickness: dicke, color });
  const kasten = (x, y, w, h, color) => page.drawRectangle({ x, y, width: w, height: h, color });
  const mitte = (t, y, opt = {}) => text(t, (B - (opt.font || F).widthOfTextAtSize(String(t), opt.size || 9)) / 2, y, opt);
  // Seitendeko, die auf jeder Seite wiederkommt
  const deko = () => {
    if (D.kopf === 'streifen') kasten(0, 0, 7 * MM, H, TANNE);
    if (D.kopf === 'band') kasten(0, H - 4 * MM, B, 4 * MM, TANNE);
    if (r.test) {
      // Testversion: großes, helles Wasserzeichen quer über die Seite + Hinweis ganz oben
      const wz = 'TESTVERSION'; const gr = 78; const winkel = 36 * Math.PI / 180;
      const w = FB.widthOfTextAtSize(wz, gr); const h = gr * 0.7;
      // um die Seitenmitte gedreht (pdf-lib dreht um den Startpunkt der Grundlinie)
      page.drawText(wz, { x: B / 2 - (w / 2) * Math.cos(winkel) + (h / 2) * Math.sin(winkel), y: H / 2 - (w / 2) * Math.sin(winkel) - (h / 2) * Math.cos(winkel),
        size: gr, font: FB, color: rgb(0.9, 0.9, 0.88), rotate: fonts.degrees ? fonts.degrees(36) : undefined });
      const hinweis = 'Testversion von Bexeta – keine gültige Rechnung · bexeta.de';
      page.drawText(hinweis, { x: (B - F.widthOfTextAtSize(hinweis, 7.5)) / 2, y: 8 * MM, size: 7.5, font: F, color: rgb(0.75, 0.2, 0.15) });
    }
  };
  deko();

  const fusszeile = () => {
    const fy = rand;
    linie(fy + 10 * MM);
    const bank = [abs.kontoinhaber || abs.name, abs.bank, abs.iban && `IBAN: ${abs.iban}`, abs.bic && `BIC: ${abs.bic}`].filter(Boolean);
    if (abs.iban) text(bank.join('  ·  '), rand, fy + 5 * MM, { size: 8.5 });
    const st = [abs.steuernummer && `Steuernummer: ${abs.steuernummer}`, abs.ustId && `USt-IdNr.: ${abs.ustId}`].filter(Boolean);
    text(st.join('  ·  '), rand, fy, { size: 8.5 });
  };
  const neueSeite = () => { fusszeile(); page = doc.addPage([B, H]); deko(); return H - rand; };

  // Logo (optional)
  let y = H - rand;
  let logo = null;
  if (abs.logo?.startsWith('data:image/')) {
    try {
      const bytes = Uint8Array.from(atob(abs.logo.split(',')[1]), (c) => c.charCodeAt(0));
      const bild = abs.logo.startsWith('data:image/png') ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
      const s = Math.min((18 * MM) / bild.height, (60 * MM) / bild.width);
      logo = { bild, w: bild.width * s, h: bild.height * s };
    } catch { /* defektes Logo: Rechnung trotzdem erzeugen */ }
  }
  const zeigeLogo = (x, yOben) => logo && page.drawImage(logo.bild, { x, y: yOben - logo.h, width: logo.w, height: logo.h });
  const adresse = [abs.strasse, `${abs.plz} ${abs.ort}`].filter(Boolean).join('  ·  ');
  const kontakt = [abs.telefon && `Tel.: ${abs.telefon}`, abs.email, abs.webseite].filter(Boolean);
  const datumOben = D.kopf === 'klassisch';

  if (D.kopf === 'klassisch') {
    if (logo) { zeigeLogo(B - rand - logo.w, H - rand + 2 * MM); y = H - rand - logo.h - 2 * MM; }
    text([abs.name, abs.strasse, `${abs.plz} ${abs.ort}`].filter(Boolean).join('  ·  '), rand, y);
    text(`${ang ? 'Angebotsdatum' : mahn ? 'Datum' : 'Rechnungsdatum'}: ${datumKurz(mahn ? mahn.datum : r.datum)}`, B - rand, y, { rechts: true });
    if (kontakt.length) { y -= 4.5 * MM; text(kontakt.join('  ·  '), rand, y, { color: GRAU }); }
  } else if (D.kopf === 'balken') {
    const hoehe = 30 * MM;
    kasten(0, H - hoehe, B, hoehe, TANNE);
    text(abs.name || '', rand, H - 14 * MM, { font: FB, size: 17, color: WEISS });
    text(adresse, rand, H - 20 * MM, { size: 8.5, color: WEISS });
    if (kontakt.length) text(kontakt.join('  ·  '), rand, H - 24.5 * MM, { size: 8.5, color: WEISS });
    if (logo) {
      const p = 2 * MM;
      const lx = B - rand - logo.w, ly = H - (hoehe - logo.h) / 2;
      kasten(lx - p, ly - logo.h - p, logo.w + 2 * p, logo.h + 2 * p, WEISS);
      zeigeLogo(lx, ly);
    }
    y = H - hoehe - 6 * MM;
  } else if (D.kopf === 'zentriert') {
    if (logo) { zeigeLogo((B - logo.w) / 2, H - rand + 4 * MM); y = H - rand + 4 * MM - logo.h - 7 * MM; }
    mitte(abs.name || '', y, { font: FB, size: 16, color: TANNE });
    y -= 5.5 * MM; mitte(adresse, y, { size: 8.5, color: GRAU });
    if (kontakt.length) { y -= 4.2 * MM; mitte(kontakt.join('  ·  '), y, { size: 8.5, color: GRAU }); }
    y -= 4 * MM; linie(y, { color: TANNE, dicke: 0.8 });
  } else {
    // linie, band, streifen: Name groß links, Logo rechts
    if (D.kopf === 'band') y -= 3 * MM;
    const yLogo = y + 2 * MM;
    if (logo) zeigeLogo(B - rand - logo.w, yLogo);
    text(abs.name || '', rand, y - 3 * MM, { font: FB, size: 15, color: TANNE });
    y -= 9 * MM; text(adresse, rand, y, { size: 8.5, color: GRAU });
    if (kontakt.length) { y -= 4.2 * MM; text(kontakt.join('  ·  '), rand, y, { size: 8.5, color: GRAU }); }
    if (logo) y = Math.min(y, yLogo - logo.h);
    if (D.kopf === 'linie') { y -= 4 * MM; linie(y, { color: TANNE, dicke: 2 }); }
  }

  // Empfänger
  y -= 13.5 * MM;
  text(k.name, rand, y, { font: FB, size: 11 });
  const empf = [
    k.strasse,
    [k.plz, k.ort].filter(Boolean).join(' '),
    k.land && k.land.toUpperCase() !== 'DE' ? (LAENDER[k.land.toUpperCase()] || k.land).toUpperCase() : null,
  ].filter(Boolean);
  for (const z of empf) { y -= 5 * MM; text(z, rand, y, { size: 10 }); }
  const kd = [k.kundennummer && `Kundennr.: ${k.kundennummer}`, k.ustId && `USt-IdNr.: ${k.ustId}`].filter(Boolean);
  if (kd.length) { y -= 5 * MM; text(kd.join('  ·  '), rand, y); }

  // Titel
  y -= 15 * MM;
  const MAHN_TITEL = ['', 'Zahlungserinnerung', '1. Mahnung', '2. Mahnung', 'Letzte Mahnung'];
  text(mahn ? MAHN_TITEL[Math.min(mahn.stufe, 4)] : `${DOK_TITEL[r.typ] || 'Rechnung'} ${r.nummer}`, rand, y, { font: FB, size: 16, color: TANNE });
  y -= 7 * MM;
  const meta = [];
  if (!datumOben) meta.push([ang ? 'Angebotsdatum: ' : mahn ? 'Datum: ' : 'Rechnungsdatum: ', datumKurz(mahn ? mahn.datum : r.datum)]);
  if (mahn) {
    meta.push(['Rechnung: ', `${r.nummer} vom ${datumDe(r.datum)}`]);
    if (r.faelligAm) meta.push(['Fällig seit: ', datumDe(r.faelligAm)]);
  }
  if (storno && r.stornoVon) meta.push(['Storniert wird: ', `Rechnung ${r.stornoVon.nummer} vom ${datumDe(r.stornoVon.datum)}`]);
  if (ang) meta.push(['Gültig bis: ', datumDe(r.gueltigBis)]);
  // Wie Buchhaltung-App: Leistungsdatum als Kalendermonat (§ 31 Abs. 4 UStDV), optional Freitext-Zeitraum
  if (ang || mahn) { /* Angebot/Mahnung: kein Leistungsdatum */ } else if (r.leistungsmonat) meta.push(['Leistungsdatum: ', monatsBereich(r.leistungsmonat, r.leistungsmonatBis) + (r.leistungstage ? ` – ${r.leistungstage}` : '')]);
  else if (r.leistungVon) {
    const zr = r.leistungBis && r.leistungBis !== r.leistungVon ? `${datumDe(r.leistungVon)} – ${datumDe(r.leistungBis)}` : datumDe(r.leistungVon);
    meta.push([r.leistungBis && r.leistungBis !== r.leistungVon ? 'Leistungszeitraum: ' : 'Leistungsdatum: ', zr]);
  }
  if (r.leistungszeitraum && !mahn) meta.push(['Leistungszeitraum: ', r.leistungszeitraum]);
  if (r.projektName) meta.push(['Projekt: ', r.projektName]);
  if (r.zahlungszielTage && !ang && !storno && !mahn) meta.push(['Zahlungsziel: ', `${r.zahlungszielTage} Tage`]);
  meta.forEach(([label, wert], i) => {
    if (i > 0) y -= 5 * MM;
    text(label, rand, y, { font: FB });
    text(wert, rand + FB.widthOfTextAtSize(label, 9), y);
  });

  if (mahn) {
    const offenCent = zahlbetragCent + (mahn.gebuehrCent || 0);
    const absatz = (txt, opt = {}) => {
      for (const z of umbrechen(txt, opt.font || F, 10, B - 2 * rand)) { text(z, rand, y, { size: 10, ...opt }); y -= 5 * MM; }
      y -= 3 * MM;
    };
    y -= 14 * MM;
    absatz('Sehr geehrte Damen und Herren,');
    const betrag = geld(zahlbetragCent);
    absatz(mahn.stufe <= 1
      ? `sicher ist es Ihrer Aufmerksamkeit entgangen: Unsere Rechnung ${r.nummer} vom ${datumDe(r.datum)} über ${betrag} ist seit dem ${datumDe(r.faelligAm)} fällig. Bitte überweisen Sie den offenen Betrag bis zum ${datumDe(mahn.frist)}.`
      : mahn.stufe === 2
        ? `leider konnten wir bis heute keinen Zahlungseingang zu unserer Rechnung ${r.nummer} vom ${datumDe(r.datum)} feststellen. Bitte überweisen Sie den offenen Betrag${mahn.gebuehrCent ? ' einschließlich Mahngebühr' : ''} bis zum ${datumDe(mahn.frist)}.`
        : `trotz unserer bisherigen Erinnerungen ist die Rechnung ${r.nummer} vom ${datumDe(r.datum)} weiterhin offen. Bitte überweisen Sie den Gesamtbetrag bis spätestens ${datumDe(mahn.frist)}. Andernfalls sehen wir uns leider gezwungen, weitere Schritte einzuleiten.`);
    // kleine Aufstellung
    const lx = B - rand - 45 * MM;
    const zeile = (label, wert, fett) => { text(label, lx, y, { size: 10, rechts: true, font: fett ? FB : F }); text(wert, B - rand, y, { size: 10, rechts: true, font: fett ? FB : F, color: fett ? TANNE : SCHWARZ }); y -= 6 * MM; };
    y -= 2 * MM;
    zeile('Rechnungsbetrag:', betrag);
    if (mahn.gebuehrCent) zeile('Mahngebühr:', geld(mahn.gebuehrCent));
    linie(y + 3.5 * MM, { x1: lx - 40 * MM });
    zeile('Offener Betrag:', geld(offenCent), true);
    y -= 6 * MM;
    absatz(`Bitte überweisen Sie ${geld(offenCent)}${abs.iban ? ' auf das unten angegebene Konto' : ''}. Verwendungszweck: ${r.nummer}`);
    absatz('Sollten Sie die Zahlung bereits veranlasst haben, betrachten Sie dieses Schreiben bitte als gegenstandslos.');
    absatz('Mit freundlichen Grüßen');
    absatz(abs.name || '');
    fusszeile();
    return;
  }

  // Tabelle
  y -= 12 * MM;
  const sx = [rand, rand + 10 * MM, rand + 90 * MM, rand + 131 * MM, rand + 145 * MM, B - rand];
  const rechtsbuendig = [false, false, false, true, true, true];
  const kopf = () => {
    const gefuellt = D.tabelle === 'flaeche' || D.tabelle === 'hell' || D.tabelle === 'zebra';
    if (gefuellt) kasten(rand - 2 * MM, y - 2.6 * MM, B - 2 * rand + 4 * MM, 7.6 * MM, D.tabelle === 'flaeche' ? TANNE : HELL);
    const farbeKopf = D.tabelle === 'flaeche' ? WEISS : gefuellt ? TANNE : SCHWARZ;
    ['Pos.', 'Beschreibung', 'Menge', 'Preis', 'MwSt', 'Gesamt'].forEach((t, i) =>
      text(t, sx[i], y, { font: FB, rechts: rechtsbuendig[i], color: farbeKopf }));
    y -= (gefuellt ? 2.6 : 2) * MM;
    if (!gefuellt) linie(y);
  };
  kopf();
  const beschrBreite = sx[2] - sx[1] - 3 * MM;
  // Zwischenüberschriften (Arbeitszeit, Fahrtkosten, Material …), sobald mehr als eine Kategorie vorkommt
  const KAT = { arbeit: 'Arbeitszeit', fahrt: 'Fahrtkosten', geraet: 'Geräte & Miete', material: 'Material', waren: 'Waren & Produkte', sonstiges: 'Sonstiges' };
  const mehrereKat = new Set(summen.zeilen.map((p) => p.kategorie).filter(Boolean)).size > 1;
  let letzteKat = null;
  summen.zeilen.forEach((p, i) => {
    if (mehrereKat && p.kategorie && p.kategorie !== letzteKat) {
      if (y - 16 * MM < rand + 40 * MM) { y = neueSeite(); kopf(); }
      y -= (i === 0 ? 7 : 10) * MM;
      text((KAT[p.kategorie] || '').toUpperCase(), sx[1], y, { font: FB, size: 8, color: TANNE });
      y -= 1 * MM;
      letzteKat = p.kategorie;
    }
    const zeilen = umbrechen(p.beschreibung, F, 9.5, beschrBreite);
    const hoehe = 7 * MM + (zeilen.length - 1) * 4.2 * MM;
    if (y - hoehe < rand + 40 * MM) { y = neueSeite(); kopf(); }
    y -= 7 * MM;
    if (D.tabelle === 'zebra' && i % 2 === 1) kasten(rand - 2 * MM, y - (zeilen.length - 1) * 4.2 * MM - 2.2 * MM, B - 2 * rand + 4 * MM, (zeilen.length - 1) * 4.2 * MM + 6.6 * MM, HELL);
    const opt = { size: 9.5 };
    text(String(i + 1), sx[0], y, opt);
    zeilen.forEach((z, j) => text(z, sx[1], y - j * 4.2 * MM, opt));
    text(`${zahl(p.menge)} ${einheitText(p.einheit, p.menge)}`, sx[2], y, opt);
    text(g(Math.round(p.einzelpreis * 100)), sx[3], y, { ...opt, rechts: true });
    text(mitMwst ? `${zahl(p.mwstSatz)} %` : '–', sx[4], y, { ...opt, rechts: true });
    text(g(p.nettoCent), sx[5], y, { ...opt, rechts: true });
    y -= (zeilen.length - 1) * 4.2 * MM;
  });
  y -= 4 * MM; linie(y);

  // Summen
  if (y < rand + 60 * MM) y = neueSeite();
  const lx = B - rand - 35 * MM;
  y -= 10 * MM;
  const ySummen = y;
  if (summen.rabattCent) {
    text('Summe Positionen:', lx, y, { size: 10, rechts: true });
    text(g(summen.positionenCent), B - rand, y, { size: 10, rechts: true });
    y -= 6 * MM;
    text(`abzgl. ${zahl(summen.rabattProzent)} % Rabatt:`, lx, y, { size: 10, rechts: true });
    text(g(-summen.rabattCent), B - rand, y, { size: 10, rechts: true });
    y -= 6 * MM;
  }
  text('Summe netto:', lx, y, { size: 10, rechts: true });
  text(g(summen.nettoCent), B - rand, y, { size: 10, rechts: true });
  if (mitMwst) {
    for (const sg of summen.steuerGruppen) {
      y -= 6 * MM;
      text(`zzgl. MwSt. ${zahl(sg.satz)} %:`, lx, y, { size: 10, rechts: true });
      text(geld(vz * sg.steuerCent), B - rand, y, { size: 10, rechts: true });
    }
  }
  y -= 7 * MM;
  if (D.summe === 'box') {
    y -= 2 * MM;
    kasten(lx - 45 * MM, y - 3 * MM, B - rand - lx + 47 * MM, 9 * MM, TANNE);
    text('Gesamtbetrag:', lx, y, { font: FB, size: 12, rechts: true, color: WEISS });
    text(g(summen.bruttoCent), B - rand - 2 * MM, y, { font: FB, size: 12, color: WEISS, rechts: true });
  } else {
    if (D.summe === 'doppel') {
      linie(y + 5 * MM, { color: TANNE, x1: lx - 40 * MM }); linie(y + 4.2 * MM, { color: TANNE, x1: lx - 40 * MM });
    }
    text('Gesamtbetrag:', lx, y, { font: FB, size: 12, rechts: true });
    text(g(summen.bruttoCent), B - rand, y, { font: FB, size: 12, color: TANNE, rechts: true });
  }

  // Schlussrechnung: bereits berechnete Abschläge abziehen
  if (vorausCent) {
    y -= 8 * MM;
    for (const a of r.abschlaege) {
      text(`abzgl. Abschlagsrechnung ${a.nummer} vom ${datumKurz(a.datum)}:`, lx, y, { size: 10, rechts: true });
      text(g(-a.bruttoCent), B - rand, y, { size: 10, rechts: true });
      y -= 4 * MM;
      text(`(netto ${geld(a.nettoCent)} + MwSt. ${geld(a.mwstCent)})`, lx, y, { size: 8, rechts: true, color: GRAU });
      y -= 6 * MM;
    }
    text(storno ? 'Storno-Betrag:' : 'Noch zu zahlen:', lx, y, { font: FB, size: 12, rechts: true });
    text(g(zahlbetragCent), B - rand, y, { font: FB, size: 12, color: TANNE, rechts: true });
  }

  // GiroCode: QR zum Bezahlen mit der Banking-App (links neben den Summen)
  if (!ang && !storno && abs.iban && abs.girocode !== false && zahlbetragCent > 0) {
    try {
      const m = qrMatrix(giroCodeText({ name: abs.kontoinhaber || abs.name, iban: abs.iban, bic: abs.bic, betragCent: zahlbetragCent, zweck: `Rechnung ${r.nummer}` }));
      const groesse = 24 * MM; const modul = groesse / m.length;
      const qx = rand; const qy = ySummen + 4 * MM; // oberer Rand
      m.forEach((zeile, yy) => zeile.forEach((c, xx) => { if (c) kasten(qx + xx * modul, qy - (yy + 1) * modul, modul + 0.05, modul + 0.05, SCHWARZ); }));
      text('GiroCode – mit der Banking-App', qx + groesse + 3 * MM, qy - 9 * MM, { size: 7.5, color: GRAU });
      text('scannen und bezahlen', qx + groesse + 3 * MM, qy - 12.5 * MM, { size: 7.5, color: GRAU });
      y = Math.min(y, qy - groesse - 2 * MM);
    } catch { /* ohne QR weitermachen */ }
  }

  // Hinweise
  y -= 14 * MM;
  const hinweise = [];
  if (summen.art.hinweis) hinweise.push(summen.art.hinweis);
  if (ang) hinweise.push(`Dieses Angebot gilt bis zum ${datumDe(r.gueltigBis)}. Wir freuen uns auf Ihren Auftrag.`);
  if (storno) hinweise.push(`Hiermit stornieren wir die Rechnung ${r.stornoVon?.nummer || ''} vom ${datumDe(r.stornoVon?.datum)} vollständig. Bereits gezahlte Beträge erstatten wir Ihnen.`);
  if (r.ausweis35a && !ang) {
    const ak = arbeitskosten35a(r.positionen, r.steuerart, r.rabattProzent);
    if (ak) hinweise.push(`Im Rechnungsbetrag enthaltene Arbeits-, Maschinen- und Fahrtkosten nach § 35a EStG: ${geld(vz * ak)}${mitMwst ? ' (inkl. MwSt.)' : ''}.`);
  }
  const sk = !ang && !storno ? skontoVon(r, zahlbetragCent) : null;
  if (sk) hinweise.push(`Bei Zahlung bis zum ${datumDe(sk.bis)} gewähren wir ${zahl(sk.prozent)} % Skonto – Sie überweisen dann nur ${geld(sk.zahlbetragCent)}.`);
  if (r.faelligAm && !ang && !storno) hinweise.push(`Bitte überweisen Sie ${vorausCent ? `den Restbetrag von ${geld(zahlbetragCent)}` : 'den Gesamtbetrag'} bis zum ${datumDe(r.faelligAm)}${abs.iban ? ' auf das unten angegebene Konto' : ''}. Verwendungszweck: ${r.nummer}`);
  if (r.notiz) hinweise.push(r.notiz);
  for (const h of hinweise) {
    for (const z of umbrechen(h, F, 9, B - 2 * rand)) {
      if (y < rand + 15 * MM) y = neueSeite();
      text(z, rand, y); y -= 4.5 * MM;
    }
    y -= 2 * MM;
  }
  fusszeile();
}

function xmp({ titel, autor, betreff, zeit, producer }) {
  const e = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const urn = 'urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#';
  const prop = (n, d) => `
                <rdf:li rdf:parseType="Resource">
                  <pdfaProperty:name>${n}</pdfaProperty:name>
                  <pdfaProperty:valueType>Text</pdfaProperty:valueType>
                  <pdfaProperty:category>external</pdfaProperty:category>
                  <pdfaProperty:description>${d}</pdfaProperty:description>
                </rdf:li>`;
  return `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/" rdf:about="">
      <pdfaid:part>3</pdfaid:part>
      <pdfaid:conformance>B</pdfaid:conformance>
    </rdf:Description>
    <rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/" rdf:about="">
      <dc:title><rdf:Alt><rdf:li xml:lang="x-default">${e(titel)}</rdf:li></rdf:Alt></dc:title>
      <dc:creator><rdf:Seq><rdf:li>${e(autor)}</rdf:li></rdf:Seq></dc:creator>
      <dc:description><rdf:Alt><rdf:li xml:lang="x-default">${e(betreff)}</rdf:li></rdf:Alt></dc:description>
    </rdf:Description>
    <rdf:Description xmlns:pdf="http://ns.adobe.com/pdf/1.3/" rdf:about="">
      <pdf:Producer>${e(producer)}</pdf:Producer>
      <pdf:Keywords>ZUGFeRD, Factur-X, Invoice, Rechnung</pdf:Keywords>
    </rdf:Description>
    <rdf:Description xmlns:xmp="http://ns.adobe.com/xap/1.0/" rdf:about="">
      <xmp:CreatorTool>${e(producer)}</xmp:CreatorTool>
      <xmp:CreateDate>${zeit}</xmp:CreateDate>
      <xmp:ModifyDate>${zeit}</xmp:ModifyDate>
    </rdf:Description>
    <rdf:Description xmlns:pdfaExtension="http://www.aiim.org/pdfa/ns/extension/" xmlns:pdfaSchema="http://www.aiim.org/pdfa/ns/schema#" xmlns:pdfaProperty="http://www.aiim.org/pdfa/ns/property#" rdf:about="">
      <pdfaExtension:schemas>
        <rdf:Bag>
          <rdf:li rdf:parseType="Resource">
            <pdfaSchema:schema>Factur-X PDFA Extension Schema</pdfaSchema:schema>
            <pdfaSchema:namespaceURI>${urn}</pdfaSchema:namespaceURI>
            <pdfaSchema:prefix>fx</pdfaSchema:prefix>
            <pdfaSchema:property>
              <rdf:Seq>${prop('DocumentFileName', 'The name of the embedded XML document')}${prop('DocumentType', 'The type of the hybrid document in capital letters, e.g. INVOICE or ORDER')}${prop('Version', 'The actual version of the standard applying to the embedded XML document')}${prop('ConformanceLevel', 'The conformance level of the embedded XML document')}
              </rdf:Seq>
            </pdfaSchema:property>
          </rdf:li>
        </rdf:Bag>
      </pdfaExtension:schemas>
    </rdf:Description>
    <rdf:Description xmlns:fx="${urn}" rdf:about="">
      <fx:DocumentType>INVOICE</fx:DocumentType>
      <fx:DocumentFileName>${FACTURX_DATEINAME}</fx:DocumentFileName>
      <fx:Version>1.0</fx:Version>
      <fx:ConformanceLevel>BASIC</fx:ConformanceLevel>
    </rdf:Description>
  </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
}

async function md5(bytes) {
  // MD5 ist in WebCrypto nicht verfügbar; kompakte Implementierung (RFC 1321).
  const s = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
  const K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0);
  const len = bytes.length;
  const n = (((len + 8) >> 6) + 1) * 64;
  const m = new Uint8Array(n); m.set(bytes); m[len] = 0x80;
  const dv = new DataView(m.buffer);
  dv.setUint32(n - 8, (len * 8) >>> 0, true); dv.setUint32(n - 4, Math.floor(len / 2 ** 29), true);
  let [a0, b0, c0, d0] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
  for (let o = 0; o < n; o += 64) {
    let [A, Bb, C, D] = [a0, b0, c0, d0];
    for (let i = 0; i < 64; i++) {
      let F, g;
      if (i < 16) { F = (Bb & C) | (~Bb & D); g = i; }
      else if (i < 32) { F = (D & Bb) | (~D & C); g = (5 * i + 1) % 16; }
      else if (i < 48) { F = Bb ^ C ^ D; g = (3 * i + 5) % 16; }
      else { F = C ^ (Bb | ~D); g = (7 * i) % 16; }
      F = (F + A + K[i] + dv.getUint32(o + g * 4, true)) >>> 0;
      A = D; D = C; C = Bb;
      const sh = s[(i >> 4) * 4 + (i % 4)];
      Bb = (Bb + ((F << sh) | (F >>> (32 - sh)))) >>> 0;
    }
    a0 = (a0 + A) >>> 0; b0 = (b0 + Bb) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
  }
  const out = new Uint8Array(16); const ov = new DataView(out.buffer);
  [a0, b0, c0, d0].forEach((v, i) => ov.setUint32(i * 4, v, true));
  return out;
}

/**
 * @param r Rechnung (siehe README: Datenmodell)
 * @param deps { PDFLib, fontkit, fontRegular: Uint8Array, fontBold: Uint8Array }
 * @returns { pdf: Uint8Array, xml: string }
 */
export async function erzeugeZugferdPdf(r, { PDFLib, fontkit, fontRegular, fontBold, fontSerif, fontSerifBold }) {
  const { PDFDocument, PDFName, PDFString, PDFHexString, PDFArray, rgb } = PDFLib;
  const xml = ciiXml(r);
  const xmlBytes = new TextEncoder().encode(xml);
  const producer = 'Bexeta';
  const jetzt = new Date();

  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const design = designVon(r.absender?.design);
  const serif = design.schrift === 'serif' && fontSerif && fontSerifBold;
  const fonts = {
    regular: await doc.embedFont(serif ? fontSerif : fontRegular, { subset: true }),
    bold: await doc.embedFont(serif ? fontSerifBold : fontBold, { subset: true }),
  };
  fonts.degrees = PDFLib.degrees;
  await zeichneRechnung(doc, r, fonts, rgb, design);

  // Info-Dictionary (muss zu XMP passen – PDF/A)
  const art = { storno: 'Stornorechnung', abschlag: 'Abschlagsrechnung', schluss: 'Schlussrechnung' }[r.typ] || 'Rechnung';
  const titel = `${art} ${r.nummer}`;
  const betreff = `${art} ${r.nummer} vom ${datumDe(r.datum)}`;
  doc.setTitle(titel); doc.setAuthor(r.absender.name || ''); doc.setSubject(betreff);
  doc.setKeywords(['ZUGFeRD', 'Factur-X', 'Invoice', 'Rechnung']);
  doc.setProducer(producer); doc.setCreator(producer);
  doc.setCreationDate(jetzt); doc.setModificationDate(jetzt);

  const ctx = doc.context;
  const pdfDatum = (d) => {
    const p = (x) => String(x).padStart(2, '0');
    return `D:${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
  };

  // 1. Eingebettete XML-Datei
  const hex = (u8) => [...u8].map((b) => b.toString(16).padStart(2, '0')).join('');
  const params = ctx.obj({ Size: xmlBytes.length, ModDate: PDFString.of(pdfDatum(jetzt)), CheckSum: PDFHexString.of(hex(await md5(xmlBytes))) });
  const efStream = ctx.flateStream(xmlBytes, { Type: 'EmbeddedFile', Subtype: 'text/xml', Params: params });
  const efRef = ctx.register(efStream);
  const fileSpec = ctx.obj({
    Type: 'Filespec',
    F: PDFString.of(FACTURX_DATEINAME),
    UF: PDFHexString.fromText(FACTURX_DATEINAME),
    Desc: PDFString.of('Factur-X XML file'),
    AFRelationship: 'Data',
    EF: ctx.obj({ F: efRef, UF: efRef }),
  });
  const fsRef = ctx.register(fileSpec);
  doc.catalog.set(PDFName.of('Names'), ctx.obj({ EmbeddedFiles: ctx.obj({ Names: [PDFString.of(FACTURX_DATEINAME), fsRef] }) }));
  doc.catalog.set(PDFName.of('AF'), ctx.register(ctx.obj([fsRef])));
  doc.catalog.set(PDFName.of('PageMode'), PDFName.of('UseAttachments'));

  // 2. XMP-Metadaten (unkomprimiert)
  const zeit = jetzt.toISOString().replace(/\.\d+Z$/, 'Z');
  const xmpBytes = new TextEncoder().encode(xmp({ titel, autor: r.absender.name, betreff, zeit, producer }));
  const metaStream = ctx.stream(xmpBytes, { Type: 'Metadata', Subtype: 'XML', Length: xmpBytes.length });
  doc.catalog.set(PDFName.of('Metadata'), ctx.register(metaStream));

  // 3. OutputIntent mit RGB-ICC-Profil
  const icc = erzeugeIccProfil();
  const iccRef = ctx.register(ctx.flateStream(icc, { N: 3 }));
  const oi = ctx.obj({
    Type: 'OutputIntent', S: 'GTS_PDFA1',
    OutputConditionIdentifier: PDFString.of('sRGB'), Info: PDFString.of('sRGB'),
    DestOutputProfile: iccRef,
  });
  doc.catalog.set(PDFName.of('OutputIntents'), ctx.obj([ctx.register(oi)]));

  // 4. Datei-ID im Trailer (PDF/A-Pflicht)
  const id = PDFHexString.of(hex(await md5(new TextEncoder().encode(r.nummer + zeit))));
  ctx.trailerInfo.ID = ctx.obj([id, id]);

  const pdf = await doc.save({ useObjectStreams: false });
  return { pdf, xml };
}

/** Angebot als normales PDF (ohne E-Rechnungs-XML) – im gewählten Design. */
export async function erzeugeAngebotPdf(a, { PDFLib, fontkit, fontRegular, fontBold, fontSerif, fontSerifBold }) {
  const { PDFDocument, rgb } = PDFLib;
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const design = designVon(a.absender?.design);
  const serif = design.schrift === 'serif' && fontSerif && fontSerifBold;
  const fonts = {
    regular: await doc.embedFont(serif ? fontSerif : fontRegular, { subset: true }),
    bold: await doc.embedFont(serif ? fontSerifBold : fontBold, { subset: true }),
  };
  fonts.degrees = PDFLib.degrees;
  await zeichneRechnung(doc, { ...a, typ: 'angebot' }, fonts, rgb, design);
  doc.setTitle(`Angebot ${a.nummer}`); doc.setAuthor(a.absender?.name || ''); doc.setProducer('Bexeta'); doc.setCreator('Bexeta');
  return { pdf: await doc.save() };
}

/** Zahlungserinnerung / Mahnung als normales PDF im gewählten Design. */
export async function erzeugeMahnungPdf(r, mahnung, { PDFLib, fontkit, fontRegular, fontBold, fontSerif, fontSerifBold }) {
  const { PDFDocument, rgb } = PDFLib;
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const design = designVon(r.absender?.design);
  const serif = design.schrift === 'serif' && fontSerif && fontSerifBold;
  const fonts = {
    regular: await doc.embedFont(serif ? fontSerif : fontRegular, { subset: true }),
    bold: await doc.embedFont(serif ? fontSerifBold : fontBold, { subset: true }),
  };
  fonts.degrees = PDFLib.degrees;
  await zeichneRechnung(doc, { ...r, typ: 'mahnung', mahnung }, fonts, rgb, design);
  doc.setTitle(`Mahnung ${r.nummer}`); doc.setAuthor(r.absender?.name || ''); doc.setProducer('Bexeta'); doc.setCreator('Bexeta');
  return { pdf: await doc.save() };
}
