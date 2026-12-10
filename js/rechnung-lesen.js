// Alte Rechnungen auslesen (Einrichtung → „Deine Firmendaten“): Firmendaten, Bankverbindung, Kunden, Positionen.
// Alles passiert im Browser – die Dateien verlassen das Gerät nicht.
//
//   1. E-Rechnung (ZUGFeRD/Factur-X-PDF, XRechnung-XML): eingebettetes XML → exakte Daten.
//   2. Normale PDF: Text mit pdf.js (Mozilla, vendor/pdfjs) lesen und mit Regeln auswerten.
//      Was in jeder Rechnung gleich ist, gehört zu dir (Absender); was wechselt, sind Kunden.
// Gescannte Rechnungen (nur Bild, kein Text) lassen sich so nicht lesen.

// ---------------- Hilfen ----------------
const sauber = (t) => String(t ?? '').replace(/\s+/g, ' ').trim();
const schluessel = (t) => sauber(t).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
/** Deutsche Zahl „1.234,50“ → 1234.5 (auch „1234.50“). */
export function zahlDe(t) {
  t = String(t).replace(/\s|€|EUR/g, '');
  if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(t)) t = t.replace(/\./g, '').replace(',', '.');
  else if (/^-?\d+,\d+$/.test(t)) t = t.replace(',', '.');
  else if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) t = t.replace(/,/g, '');
  const n = Number(t);
  return Number.isFinite(n) ? n : NaN;
}

const EINHEIT_VON_CODE = { HUR: 'Std.', C62: 'Stk.', H87: 'Stk.', XPP: 'Stk.', EA: 'Stk.', DAY: 'Tag', KMT: 'km', LS: 'Pauschal', MON: 'Monat', WEE: 'Woche', MTR: 'm', MTK: 'm²', KGM: 'kg', LTR: 'l', MIN: 'Min.' };
/** Einheit aus dem Rechnungstext auf die Einheiten der App abbilden. */
export function einheitNormal(e) {
  const x = sauber(e).toLowerCase().replace(/\.$/, '');
  if (!x) return '';
  if (/^(std|stunde|stunden|h|stdn)$/.test(x)) return 'Std.';
  if (/^(stk|stück|st|stck|x)$/.test(x)) return 'Stk.';
  if (/^(tag|tage|tg)$/.test(x)) return 'Tag';
  if (/^(km|kilometer)$/.test(x)) return 'km';
  if (/^(pauschal|pausch|psch|pauschale|pa|ps|lfd)$/.test(x)) return 'Pauschal';
  if (/^(monat|monate|mon|mt)$/.test(x)) return 'Monat';
  if (/^(woche|wochen|wo)$/.test(x)) return 'Woche';
  if (/^(min|minute|minuten)$/.test(x)) return 'Min.';
  if (/^(m|lfm|m2|m²|qm|m3|m³|kg|g|t|l|liter)$/.test(x)) return x === 'qm' || x === 'm2' ? 'm²' : x === 'm3' ? 'm³' : x === 'liter' ? 'l' : x;
  return '';
}

/** IBAN-Prüfsumme (ISO 13616, mod 97). */
export function ibanGueltig(iban) {
  const s = String(iban).replace(/\s/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(s)) return false;
  if (s.startsWith('DE') && s.length !== 22) return false;
  const r = (s.slice(4) + s.slice(0, 4)).replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let rest = 0;
  for (const ch of r) rest = (rest * 10 + Number(ch)) % 97;
  return rest === 1;
}
const ibanFormat = (s) => s.replace(/\s/g, '').toUpperCase().replace(/(.{4})/g, '$1 ').trim();

// ---------------- E-Rechnung (XML) ----------------
const kinder = (el, name) => (el ? [...el.children].filter((c) => c.localName === name) : []);
/** Pfad „A/B/C“ über die lokalen Namen (Namensräume egal). */
function pfad(el, p) {
  let aktuell = [el];
  for (const teil of p.split('/')) aktuell = aktuell.flatMap((x) => kinder(x, teil));
  return aktuell;
}
const text = (el, p) => sauber(pfad(el, p)[0]?.textContent);

function ciiPartei(party) {
  if (!party) return null;
  const adr = pfad(party, 'PostalTradeAddress')[0];
  const steuer = pfad(party, 'SpecifiedTaxRegistration').map((r) => kinder(r, 'ID')[0]).filter(Boolean);
  const kontakt = pfad(party, 'DefinedTradeContact')[0];
  return {
    name: text(party, 'Name'),
    strasse: text(adr, 'LineOne'), plz: text(adr, 'PostcodeCode'), ort: text(adr, 'CityName'), land: text(adr, 'CountryID') || 'DE',
    ustId: sauber(steuer.find((x) => x.getAttribute('schemeID') === 'VA')?.textContent),
    steuernummer: sauber(steuer.find((x) => x.getAttribute('schemeID') === 'FC')?.textContent),
    telefon: text(kontakt, 'TelephoneUniversalCommunication/CompleteNumber'),
    email: text(kontakt, 'EmailURIUniversalCommunication/URIID') || text(party, 'URIUniversalCommunication/URIID'),
  };
}
function ublPartei(party) {
  if (!party) return null;
  const adr = pfad(party, 'PostalAddress')[0];
  const steuer = pfad(party, 'PartyTaxScheme').map((x) => text(x, 'CompanyID')).filter(Boolean);
  return {
    name: text(party, 'PartyName/Name') || text(party, 'PartyLegalEntity/RegistrationName'),
    strasse: text(adr, 'StreetName'), plz: text(adr, 'PostalZone'), ort: text(adr, 'CityName'), land: text(adr, 'Country/IdentificationCode') || 'DE',
    ustId: steuer.find((x) => /^[A-Z]{2}[0-9A-Z]{8,12}$/.test(x.replace(/\s/g, ''))) || '',
    steuernummer: steuer.find((x) => !/^[A-Z]{2}/.test(x)) || '',
    telefon: text(party, 'Contact/Telephone'), email: text(party, 'Contact/ElectronicMail') || text(party, 'EndpointID'),
  };
}

/** XML einer E-Rechnung (CII oder UBL) → Ergebnis, sonst null. */
export function liesXml(xmlText) {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const wurzel = doc.documentElement;
  if (!wurzel || doc.getElementsByTagName('parsererror').length) return null;
  const e = { quelle: 'xml', verkaeufer: {}, bank: {}, kunden: [], positionen: [], kleinunternehmer: false };
  if (wurzel.localName === 'CrossIndustryInvoice') {
    // Rechnungsnummer (BT-1) und Datum (BT-2, Format 102 = JJJJMMTT); Gutschriften (381) zählen nicht
    if (text(wurzel, 'ExchangedDocument/TypeCode') !== '381') {
      e.nummer = text(wurzel, 'ExchangedDocument/ID');
      const d = text(wurzel, 'ExchangedDocument/IssueDateTime/DateTimeString');
      if (/^\d{8}$/.test(d)) e.datum = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
    }
    const tx = pfad(wurzel, 'SupplyChainTradeTransaction')[0];
    const ag = pfad(tx, 'ApplicableHeaderTradeAgreement')[0];
    e.verkaeufer = ciiPartei(pfad(ag, 'SellerTradeParty')[0]) || {};
    const k = ciiPartei(pfad(ag, 'BuyerTradeParty')[0]); if (k?.name) e.kunden.push(k);
    const st = pfad(tx, 'ApplicableHeaderTradeSettlement')[0];
    const pm = pfad(st, 'SpecifiedTradeSettlementPaymentMeans')[0];
    e.bank = { iban: text(pm, 'PayeePartyCreditorFinancialAccount/IBANID'), bic: text(pm, 'PayeeSpecifiedCreditorFinancialInstitution/BICID'), kontoinhaber: text(pm, 'PayeePartyCreditorFinancialAccount/AccountName') };
    e.kleinunternehmer = pfad(st, 'ApplicableTradeTax').some((t) => text(t, 'CategoryCode') === 'E' && /19/.test(text(t, 'ExemptionReason')));
    for (const z of pfad(tx, 'IncludedSupplyChainTradeLineItem')) {
      const menge = pfad(z, 'SpecifiedLineTradeDelivery/BilledQuantity')[0];
      const basis = Number(text(z, 'SpecifiedLineTradeAgreement/NetPriceProductTradePrice/BasisQuantity')) || 1;
      const preis = Number(text(z, 'SpecifiedLineTradeAgreement/NetPriceProductTradePrice/ChargeAmount')) / basis;
      const satz = text(z, 'SpecifiedLineTradeSettlement/ApplicableTradeTax/RateApplicablePercent');
      e.positionen.push({ name: text(z, 'SpecifiedTradeProduct/Name'), einheit: EINHEIT_VON_CODE[menge?.getAttribute('unitCode')] || 'Stk.',
        preis, mwstSatz: satz === '' ? null : Number(satz) });
    }
  } else if (wurzel.localName === 'Invoice' || wurzel.localName === 'CreditNote') {
    if (wurzel.localName === 'Invoice') {
      e.nummer = sauber(kinder(wurzel, 'ID')[0]?.textContent);
      const d = sauber(kinder(wurzel, 'IssueDate')[0]?.textContent);
      if (/^\d{4}-\d{2}-\d{2}$/.test(d)) e.datum = d;
    }
    e.verkaeufer = ublPartei(pfad(wurzel, 'AccountingSupplierParty/Party')[0]) || {};
    const k = ublPartei(pfad(wurzel, 'AccountingCustomerParty/Party')[0]); if (k?.name) e.kunden.push(k);
    const pm = pfad(wurzel, 'PaymentMeans')[0];
    e.bank = { iban: text(pm, 'PayeeFinancialAccount/ID'), bic: text(pm, 'PayeeFinancialAccount/FinancialInstitutionBranch/ID'), kontoinhaber: text(pm, 'PayeeFinancialAccount/Name') };
    for (const z of [...pfad(wurzel, 'InvoiceLine'), ...pfad(wurzel, 'CreditNoteLine')]) {
      const menge = pfad(z, 'InvoicedQuantity')[0] || pfad(z, 'CreditedQuantity')[0];
      const basis = Number(text(z, 'Price/BaseQuantity')) || 1;
      const satz = text(z, 'Item/ClassifiedTaxCategory/Percent');
      e.positionen.push({ name: text(z, 'Item/Name'), einheit: EINHEIT_VON_CODE[menge?.getAttribute('unitCode')] || 'Stk.',
        preis: Number(text(z, 'Price/PriceAmount')) / basis, mwstSatz: satz === '' ? null : Number(satz) });
    }
  } else return null;
  if (e.bank.iban) e.bank.iban = ibanFormat(e.bank.iban);
  e.positionen = e.positionen.filter((p) => p.name && Number.isFinite(p.preis));
  return e;
}

// ---------------- Normale PDF (Text) ----------------
let pdfjsLaden = null;
async function pdfjs() {
  if (!pdfjsLaden) pdfjsLaden = import('../vendor/pdfjs/pdf.min.js').then((m) => {
    m.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.js', import.meta.url).href;
    return m;
  });
  return pdfjsLaden;
}

/** Text einer Seite als Zeilen; jede Zeile besteht aus Zellen (Textblöcke mit Abstand dazwischen). */
async function seitenZeilen(seite, nr) {
  const { width, height } = seite.getViewport({ scale: 1 });
  const items = (await seite.getTextContent()).items.filter((i) => i.str && i.str.trim());
  const roh = items.map((i) => ({ s: i.str, x: i.transform[4], y: i.transform[5], w: i.width, h: Math.abs(i.transform[3]) || i.height || 10 }));
  roh.sort((a, b) => b.y - a.y || a.x - b.x);
  const zeilen = [];
  for (const it of roh) {
    const z = zeilen.find((l) => Math.abs(l.y - it.y) < Math.max(2, Math.min(l.h, it.h) * 0.45));
    if (z) z.items.push(it); else zeilen.push({ y: it.y, h: it.h, items: [it] });
  }
  return zeilen.map((z) => {
    z.items.sort((a, b) => a.x - b.x);
    const zellen = [];
    for (const it of z.items) {
      const letzte = zellen[zellen.length - 1];
      const luecke = letzte ? it.x - letzte.ende : Infinity;
      if (letzte && luecke < it.h * 1.2) { letzte.s += (luecke > it.h * 0.15 && !/\s$/.test(letzte.s) ? ' ' : '') + it.s; letzte.ende = it.x + it.w; }
      else zellen.push({ s: it.s, x: it.x, ende: it.x + it.w });
    }
    zellen.forEach((c) => { c.s = sauber(c.s); });
    return { seite: nr, y: z.y, yRel: z.y / height, xRel: (zellen[0]?.x || 0) / width, breite: width, h: z.h,
      zellen: zellen.filter((c) => c.s), text: zellen.map((c) => c.s).filter(Boolean).join('  ') };
  }).sort((a, b) => b.y - a.y);
}

const PLZ_ORT = /^(?:D\s?-\s?)?(\d{5})\s+(\p{Lu}[\p{L}.\- ()/]{1,40})$/u;
const STRASSE = /^(?:\p{L}[\p{L}.\-' ]{1,48}\s?\d{1,4}\s?[a-zA-Z]?(?:\s?[-/]\s?\d{1,4}\s?[a-zA-Z]?)?|Postfach\s?\d+)$/u;
const KEIN_NAME = /rechnung|datum|seite|tel|fax|mail|www|http|iban|bic|steuer|ust|kunden|nr\.|nummer|betreff|lieferanschrift|rechnungsanschrift|^(herrn?|frau|firma|z\.?\s?hd\.?)$/i;

/** Adressen finden: Absenderzeile („Firma · Straße 1 · 12345 Ort“) und Adressblöcke (3 Zeilen untereinander). */
function adressen(zeilen) {
  const gefunden = [];
  // a) Absenderzeile / Fußzeile: alles in einer Zelle, getrennt durch · | • – oder Komma
  for (const z of zeilen) for (const c of z.zellen) {
    const teile = c.s.split(/\s*[·•|–—]\s*|\s+-\s+|,\s*/).map(sauber).filter(Boolean);
    for (let j = 1; j < teile.length; j++) {
      const m = teile[j].match(PLZ_ORT);
      if (!m || !STRASSE.test(teile[j - 1])) continue;
      const name = j >= 2 && !STRASSE.test(teile[j - 2]) && !KEIN_NAME.test(teile[j - 2]) ? teile[j - 2] : '';
      gefunden.push({ art: 'zeile', name, strasse: teile[j - 1], plz: m[1], ort: sauber(m[2]), z });
    }
  }
  // b) Block: Name / Straße / PLZ Ort untereinander (gleiche x-Position)
  const zellen = zeilen.flatMap((z) => z.zellen.map((c) => ({ ...c, z })));
  for (const c of zellen) {
    const m = c.s.match(PLZ_ORT);
    if (!m) continue;
    const darueber = zellen.filter((o) => o.z.seite === c.z.seite && o.z.y > c.z.y && o.z.y - c.z.y < c.z.h * 6 && Math.abs(o.x - c.x) < 12)
      .sort((a, b) => a.z.y - b.z.y);
    const str = darueber[0];
    if (!str || !STRASSE.test(str.s)) continue;
    const namen = darueber.slice(1, 4).filter((o) => !KEIN_NAME.test(o.s) && !PLZ_ORT.test(o.s) && !STRASSE.test(o.s) && !/\d{3,}/.test(o.s));
    // „Firma GmbH“ über „z. Hd. Herrn Meier“ → die Firma zählt
    const name = namen.length > 1 && /^(z\.?\s?hd|herr|frau|attn)/i.test(namen[0].s) ? namen[1].s : namen[0]?.s || '';
    if (!name) continue;
    gefunden.push({ art: 'block', name: name.replace(/^(herrn?|frau|firma)\s+/i, ''), strasse: str.s, plz: m[1], ort: sauber(m[2]), z: c.z, xRel: c.x / c.z.breite });
  }
  return gefunden;
}

const LAND_IBAN = /\b([A-Z]{2}\d{2}(?:\s?[A-Z0-9]){10,32})/g;
function ibansIn(t) {
  const liste = [];
  for (const m of t.matchAll(LAND_IBAN)) {
    const roh = m[1].replace(/\s/g, '');
    for (let n = Math.min(34, roh.length); n >= 15; n--) if (ibanGueltig(roh.slice(0, n))) { liste.push(ibanFormat(roh.slice(0, n))); break; }
  }
  return liste;
}

const SUMMENZEILE = /summe|gesamt|netto|brutto|mwst|ust\b|umsatzsteuer|übertrag|rabatt|skonto|zahlbar|betrag|abschlag|anzahlung|endbetrag|zwischen/i;
const ZAHL = /^-?\d{1,3}(?:\.\d{3})*(?:,\d{1,4})?$|^-?\d+(?:[.,]\d{1,4})?$/;
/** Positionszeile erkennen: Beschreibung … Menge [Einheit] Einzelpreis [MwSt %] Gesamt (Menge × Preis = Gesamt). */
function positionAusZeile(zeile, vorher) {
  const tokens = zeile.text.replace(/€|EUR/g, ' ').split(/\s+/).filter(Boolean);
  const zahlen = tokens.map((t, i) => ({ t, i, n: ZAHL.test(t) ? zahlDe(t) : NaN, prozent: tokens[i + 1] === '%' || /%$/.test(t) })).filter((x) => Number.isFinite(x.n) || /^\d+(,\d+)?%$/.test(x.t));
  const werte = zahlen.filter((x) => Number.isFinite(x.n) && !x.prozent);
  if (werte.length < 2) return null;
  const ges = werte[werte.length - 1];
  const satzToken = zahlen.find((x) => x.prozent || /%$/.test(x.t));
  const satz = satzToken ? zahlDe(satzToken.t.replace('%', '')) : null;
  for (let a = werte.length - 2; a >= 0; a--) {
    for (let b = a - 1; b >= -1; b--) {
      const einzel = werte[a].n; const menge = b >= 0 ? werte[b].n : 1;
      if (!(einzel > 0) || !(menge > 0)) continue;
      const soll = menge * einzel;
      const passt = (g) => Math.abs(soll - g) <= 0.011 + g * 0.002;
      if (!passt(ges.n) && !(satz && passt(ges.n / (1 + satz / 100)))) continue;
      // Beschreibung = alles vor der Menge (ohne Positionsnummer)
      const start = b >= 0 ? werte[b].i : werte[a].i;
      let name = sauber(tokens.slice(0, start).join(' ').replace(/^(pos\.?\s*)?\d{1,3}[.)]?\s+/i, ''));
      if (!name && vorher && !/\d+,\d{2}/.test(vorher.text)) name = sauber(vorher.text);
      if (!name || name.length < 2 || SUMMENZEILE.test(name) || /^\d/.test(name) && name.length < 4) return null;
      const einheitText = tokens.slice((b >= 0 ? werte[b].i : start) + 1, werte[a].i).find((t) => einheitNormal(t)) || tokens.slice(0, start).reverse().find((t) => einheitNormal(t));
      if (einheitText && name.endsWith(einheitText)) name = sauber(name.slice(0, -einheitText.length));
      if (b < 0 && werte.length > 2) continue;   // ohne Mengen-Spalte nur bei genau 2 Zahlen
      return { name, einheit: einheitNormal(einheitText) || (b < 0 ? 'Pauschal' : 'Stk.'), preis: einzel, mwstSatz: satz };
    }
  }
  return null;
}

// Rechnungsnummer im Text: „Rechnungsnummer: RE-2026-0147“, „Rechnungs-Nr. 2026/15“, „Rechnung Nr. 147“, „Re.-Nr.“ …
const NR_LABEL = /(?:^|[\s(|])(?:Rechnungs?\s?-?\s?(?:nummer|nr\.?|no\.?)|Rechnung\s+(?:Nr\.?|Nummer|No\.?)|Re\.?\s?-\s?Nr\.?|Belegs?\s?-?\s?(?:nummer|nr\.?)|Invoice\s+(?:No\.?|Number|#))\s*[:#]?\s*/i;
const DATUM_DE = /^\d{1,2}\.\d{1,2}\.\d{2,4}$/;
/** Erstes Wort, das wie eine Rechnungsnummer aussieht (mit Ziffer, kein Datum), sonst ''. */
function nummernWert(t) {
  const w = sauber(t).split(/\s+/)[0]?.replace(/[.,;:)]+$/, '') || '';
  return w && /\d/.test(w) && w.length <= 30 && !DATUM_DE.test(w) && /^[\p{L}\d][\p{L}\d\-/._]*$/u.test(w) ? w : '';
}
/** Rechnungsnummer: hinter der Beschriftung, in der Zelle daneben oder darunter (Tabellenkopf). Sonst Titel „Rechnung 2026-0147“. */
function nummerAusText(zeilen) {
  for (let i = 0; i < zeilen.length; i++) {
    const z = zeilen[i];
    for (let j = 0; j < z.zellen.length; j++) {
      const c = z.zellen[j];
      const m = c.s.match(NR_LABEL);
      if (!m) continue;
      const rest = c.s.slice(m.index + m[0].length);
      const wert = nummernWert(rest) || (!rest.trim() && nummernWert(z.zellen[j + 1]?.s));
      if (wert) return wert;
      // Wert steht in der nächsten Zeile unter der Beschriftung
      const unten = zeilen.slice(i + 1, i + 3).find((u) => u.seite === z.seite);
      const zelle = unten?.zellen.find((u) => Math.abs(u.x - c.x) < 40);
      if (zelle && nummernWert(zelle.s)) return nummernWert(zelle.s);
    }
  }
  for (const z of zeilen.filter((x) => x.seite === 1)) for (const c of z.zellen) {
    const m = c.s.match(/^(?:Rechnung|Invoice)\s+(\S+)$/i);
    if (m && nummernWert(m[1]) && /\d{2,}/.test(m[1])) return nummernWert(m[1]);
  }
  return '';
}
/** Rechnungsdatum als JJJJ-MM-TT (für „welche Rechnung ist die letzte?“). */
function datumAusText(alles) {
  const m = alles.match(/Rechnungsdatum[:\s]*(\d{1,2})\.(\d{1,2})\.(\d{2,4})/i) || alles.match(/\bDatum[:\s]*(\d{1,2})\.(\d{1,2})\.(\d{4})/i);
  if (!m) return '';
  const jahr = m[3].length === 2 ? `20${m[3]}` : m[3];
  return `${jahr}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
}

/** Normale PDF (Text) auswerten. */
function liesText(zeilen) {
  const alles = zeilen.map((z) => z.text).join('\n');
  const e = { quelle: 'text', verkaeufer: {}, bank: {}, kunden: [], positionen: [], adressen: adressen(zeilen), kleinunternehmer: /§\s?19\s?(abs\.?\s?1\s?)?UStG/i.test(alles) };
  e.nummer = nummerAusText(zeilen);
  e.datum = datumAusText(alles);
  e.ibans = ibansIn(alles);
  e.bank.iban = e.ibans[0] || '';
  e.bank.bic = alles.match(/\bBIC(?:\s*\/\s*SWIFT)?[:\s]*([A-Z]{4}\s?[A-Z]{2}\s?[A-Z0-9]{2}(?:\s?[A-Z0-9]{3})?)\b/)?.[1]?.replace(/\s/g, '') || '';
  e.bank.bank = sauber(alles.match(/(?:^|\s)(?:Bank(?:verbindung)?|Kreditinstitut|Institut)[:\s]+([\p{L}][\p{L} .&\-]{2,40}?)(?=\s{2}|\s*[·|,]|\s+IBAN|\s+BIC|\n|$)/mu)?.[1]);
  if (/^(iban|bic|kto|konto)/i.test(e.bank.bank)) e.bank.bank = '';
  // USt-IdNr. – die mit „Ihre …“ davor gehört dem Kunden
  e.ustIds = [...alles.matchAll(/\b(DE\s?\d{3}\s?\d{3}\s?\d{3})\b/g)]
    .map((m) => ({ id: m[1].replace(/\s/g, ''), fremd: /ihre|kunde|empfänger|leistungsempf/i.test(alles.slice(Math.max(0, m.index - 40), m.index)) }));
  e.steuernummer = sauber(alles.match(/(?:Steuer\s?-?\s?(?:nummer|nr\.?)|St\.?\s?-?\s?Nr\.?)[:\s]*(\d{2,3}\s?\/\s?\d{3,4}\s?\/\s?\d{4,5}|\d{2,3}\s\d{3,4}\s\d{4,5}|\d{10,13})/i)?.[1]);
  e.emails = [...alles.matchAll(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g)].map((m) => m[0].toLowerCase().replace(/\.$/, ''));
  e.telefone = [...alles.matchAll(/(?:Tel(?:efon)?|Fon|Mobil|Handy|Phone)\.?\s*:?\s*([+(]?\d[\d /()\-]{5,22}\d)/gi)].map((m) => sauber(m[1]));
  // Positionen
  zeilen.forEach((z, i) => { const p = positionAusZeile(z, zeilen[i - 1]); if (p) e.positionen.push(p); });
  return e;
}

/** Eine Datei lesen (PDF oder XML). */
async function liesDatei(datei) {
  const name = datei.name || '';
  if (/\.xml$/i.test(name) || /xml/.test(datei.type)) {
    const e = liesXml(await datei.text());
    if (!e) throw new Error('Diese XML-Datei ist keine E-Rechnung.');
    return { ...e, datei: name };
  }
  const lib = await pdfjs();
  const aufgabe = lib.getDocument({ data: new Uint8Array(await datei.arrayBuffer()), isEvalSupported: false, useSystemFonts: false });
  try {
    const doc = await aufgabe.promise;
    // 1. Eingebettete E-Rechnung (ZUGFeRD / Factur-X / XRechnung)
    // pdf.js ab Version 6: Map ohne Inhalt (Inhalt über getAttachmentContent), davor: Objekt mit content
    const anh = (await doc.getAttachments().catch(() => null)) || {};
    for (const [schl, a] of anh instanceof Map ? anh.entries() : Object.entries(anh)) {
      if (!/\.xml$/i.test(a.filename || schl || '')) continue;
      const inhalt = a.content || await doc.getAttachmentContent?.(schl).catch(() => null);
      const e = inhalt && liesXml(new TextDecoder().decode(inhalt));
      if (e) return { ...e, datei: name };
    }
    // 2. Text
    const zeilen = [];
    for (let n = 1; n <= Math.min(doc.numPages, 6); n++) zeilen.push(...await seitenZeilen(await doc.getPage(n), n));
    if (zeilen.length < 3) throw new Error('In dieser PDF steht kein lesbarer Text (vermutlich ein Scan oder Foto).');
    return { ...liesText(zeilen), datei: name };
  } finally { aufgabe.destroy(); }
}

// ---------------- Mehrere Rechnungen zusammenführen ----------------
const haeufigste = (liste) => {
  const n = new Map();
  for (const x of liste.filter(Boolean)) n.set(x, (n.get(x) || 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
};

/** Absender und Kunden aus den gefundenen Adressen bestimmen (über alle Dateien). */
function absenderUndKunden(texte) {
  const gruppen = new Map();   // schlüssel → { adr, dateien:Set, punkte }
  texte.forEach((e, d) => {
    for (const a of e.adressen) {
      const k = schluessel(a.plz + a.strasse);
      const g = gruppen.get(k) || { adr: a, dateien: new Set(), punkte: 0, namen: [] };
      g.dateien.add(d);
      g.namen.push(a.name);
      if (a.art === 'zeile') g.punkte += 3;                     // Absenderzeile über dem Anschriftfeld / Fußzeile
      if (a.z.yRel < 0.2) g.punkte += 1;                          // Fußzeile
      if (a.art === 'block' && a.z.seite === 1 && a.z.yRel > 0.55 && a.xRel < 0.45) g.punkte -= 2;   // Anschriftfeld links oben = Kunde
      if (a.art === 'block' && a.xRel > 0.5) g.punkte += 1;    // Briefkopf rechts
      if (!g.adr.name && a.name) g.adr = a;
      gruppen.set(k, g);
    }
  });
  const liste = [...gruppen.values()].map((g) => ({ ...g, punkte: g.punkte + (g.dateien.size - 1) * 4 + (g.namen.length > g.dateien.size ? 2 : 0) }));
  liste.sort((a, b) => b.punkte - a.punkte);
  const absender = liste[0] && (liste[0].punkte > 0 || texte.length > 1) ? liste[0] : null;
  const kunden = liste.filter((g) => g !== absender && g.adr.art === 'block' && g.adr.name)
    .map((g) => ({ name: haeufigste(g.namen) || g.adr.name, strasse: g.adr.strasse, plz: g.adr.plz, ort: g.adr.ort, land: 'DE' }));
  return { absender: absender ? { ...absender.adr, name: haeufigste(absender.namen.filter(Boolean)) } : null, kunden };
}

/**
 * Mehrere Rechnungen lesen und zusammenführen.
 * → { firma: {name, strasse, plz, ort, email, telefon, steuernummer, ustId, iban, bic, bank, kleinunternehmer},
 *     kunden: [...], positionen: [...], dateien: [{name, ok, quelle, fehler}] }
 */
export async function liesRechnungen(dateien, fortschritt = () => {}) {
  const ergebnisse = []; const status = [];
  for (const [i, d] of [...dateien].entries()) {
    fortschritt(i + 1, dateien.length, d.name);
    try { const e = await liesDatei(d); ergebnisse.push(e); status.push({ name: d.name, ok: true, quelle: e.quelle }); }
    catch (err) { console.warn(err); status.push({ name: d.name, ok: false, fehler: err?.message || 'Die Datei konnte nicht gelesen werden.' }); }
  }
  const xml = ergebnisse.filter((e) => e.quelle === 'xml');
  const texte = ergebnisse.filter((e) => e.quelle === 'text');
  const { absender, kunden: textKunden } = absenderUndKunden(texte);
  const v = xml.map((e) => e.verkaeufer);
  const wahl = (feld, ...weitere) => haeufigste(v.map((x) => x[feld])) || weitere.find(Boolean) || '';

  // Von dir: was in (fast) jeder Rechnung steht
  const ustText = haeufigste(texte.flatMap((e) => e.ustIds.filter((u) => !u.fremd).map((u) => u.id)));
  const emailText = (() => {
    const alle = texte.flatMap((e) => [...new Set(e.emails)]);
    return haeufigste(alle);
  })();
  const firma = {
    name: wahl('name', absender?.name), strasse: wahl('strasse', absender?.strasse), plz: wahl('plz', absender?.plz), ort: wahl('ort', absender?.ort),
    email: wahl('email', emailText), telefon: wahl('telefon', haeufigste(texte.flatMap((e) => e.telefone))),
    steuernummer: wahl('steuernummer', haeufigste(texte.map((e) => e.steuernummer))),
    ustId: wahl('ustId', ustText),
    iban: haeufigste(ergebnisse.map((e) => e.bank.iban)), bic: haeufigste(ergebnisse.map((e) => e.bank.bic)), bank: haeufigste(ergebnisse.map((e) => e.bank.bank)),
    kleinunternehmer: ergebnisse.length > 0 && ergebnisse.filter((e) => e.kleinunternehmer).length > ergebnisse.length / 2,
  };
  // Kunden: alle, die nicht du selbst sind (ohne Doppelte)
  const ich = schluessel(firma.name);
  const kunden = [];
  for (const k of [...xml.flatMap((e) => e.kunden), ...textKunden]) {
    if (!k.name || schluessel(k.name) === ich) continue;
    const alt = kunden.find((x) => schluessel(x.name) === schluessel(k.name));
    if (alt) { for (const f of Object.keys(k)) if (!alt[f] && k[f]) alt[f] = k[f]; } else kunden.push({ ...k });
  }
  // Positionen: gleiche Bezeichnung nur einmal (der zuletzt gelesene Preis gilt)
  const positionen = [];
  for (const p of ergebnisse.flatMap((e) => e.positionen)) {
    // „Gartenpflege – 16.–18.11.2026“ → „Gartenpflege“ (Leistungsdatum gehört nicht zur Position)
    const name = sauber(p.name).replace(/\s+[–-]\s+(?:\d{1,2}\.\s?(?:[–-]\s?\d{1,2}\.\s?)?\d{0,2}\.?\d{0,4}[\s,–-]*)+$/, '').slice(0, 120);
    if (!name || !(p.preis > 0)) continue;
    const alt = positionen.find((x) => schluessel(x.name) === schluessel(name));
    // 0 % kommt von Reverse Charge, Kleinunternehmer usw. – kein Steuersatz der Position
    const satz = Number.isFinite(p.mwstSatz) && p.mwstSatz > 0 ? p.mwstSatz : null;
    const neu = { name, einheit: p.einheit || 'Stk.', preis: Math.round(p.preis * 10000) / 10000, mwstSatz: satz ?? alt?.mwstSatz ?? null };
    if (alt) Object.assign(alt, neu); else positionen.push(neu);
  }
  return { firma, kunden, positionen, dateien: status, letzteNummer: letzteNummer(ergebnisse) };
}

/** Laufende Nummer am Ende („RE-2026-0147“ → 147). */
const laufende = (nr) => Number(String(nr).match(/(\d+)\D*$/)?.[1] || 0);
/**
 * Die zuletzt geschriebene Rechnung: neuestes Datum, bei gleichem/fehlendem Datum die höchste laufende Nummer.
 * Test-Rechnungen (TEST-…) zählen nicht. → { nummer, datum, alle: [Nummern] } oder null
 */
export function letzteNummer(ergebnisse) {
  const liste = ergebnisse.filter((e) => e.nummer && !/^TEST-/i.test(e.nummer)).map((e) => ({ nummer: e.nummer, datum: e.datum || '' }));
  if (!liste.length) return null;
  liste.sort((a, b) => (a.datum && b.datum && a.datum !== b.datum ? b.datum.localeCompare(a.datum) : laufende(b.nummer) - laufende(a.nummer)));
  return { ...liste[0], alle: [...new Set(liste.map((x) => x.nummer))] };
}
