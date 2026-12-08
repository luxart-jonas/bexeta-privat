// Steuerlogik: welche MwSt-Art gilt für eine Rechnung, wie wird gerechnet,
// welche Codes gehen in die ZUGFeRD-XML (EN 16931, UNCL 5305 / VATEX).
//
// Alle Beträge werden in Cent gerechnet und erst bei der Ausgabe in Euro
// umgewandelt, damit keine Rundungsfehler entstehen (BR-CO-10 etc.).

export const STEUERARTEN = {
  inland: {
    label: 'Inland (mit MwSt.)',
    kategorie: 'S',
    saetze: [19, 7],
    hinweis: '',
  },
  eu_reverse_charge: {
    label: 'EU-Ausland, Reverse Charge',
    kategorie: 'AE',
    saetze: [0],
    hinweis: 'Steuerschuldnerschaft des Leistungsempfängers (Reverse Charge, § 13b UStG / Art. 196 MwStSystRL).',
    befreiungsCode: 'VATEX-EU-AE',
  },
  drittland: {
    label: 'Drittland (nicht steuerbar)',
    kategorie: 'O',
    saetze: [0],
    hinweis: 'Nicht im Inland steuerbare Leistung (§ 3a UStG).',
    befreiungsCode: 'VATEX-EU-O',
  },
  kleinunternehmer: {
    label: 'Kleinunternehmer § 19 UStG',
    kategorie: 'E',
    saetze: [0],
    hinweis: 'Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.',
    // Für § 19 UStG gibt es keinen eigenen VATEX-Code; der Begründungstext genügt.
  },
};

export const EU_LAENDER = [
  'AT', 'BE', 'BG', 'CY', 'CZ', 'DK', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'HU',
  'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK',
];

/** Vorschlag für die Steuerart aus Profil + Kunde. */
export function steuerartVorschlag(profil, kunde) {
  if (profil?.kleinunternehmer) return 'kleinunternehmer';
  const land = (kunde?.land || 'DE').toUpperCase();
  if (land === 'DE') return 'inland';
  if (EU_LAENDER.includes(land)) return kunde?.ustId ? 'eu_reverse_charge' : 'inland';
  return 'drittland';
}

export const cent = (euro) => Math.round(Number(euro || 0) * 100);
/** Summe bereits berechneter Abschlagsrechnungen (Schlussrechnung), brutto in Cent. */
export const vorauszahlungCent = (r) => (r.abschlaege || []).reduce((s, a) => s + (a.bruttoCent || 0), 0);

/**
 * § 35a EStG: im Rechnungsbetrag enthaltene Arbeits-, Maschinen- und Fahrtkosten (inkl. MwSt., nach Rabatt).
 * Material und Waren zählen nicht. Kategorie aus den Positionen (arbeit, fahrt, geraet).
 */
export function arbeitskosten35a(positionen, steuerart, rabattProzent = 0) {
  const s = berechne(positionen, steuerart, rabattProzent);
  const faktor = 1 - (s.rabattProzent || 0) / 100;
  return Math.round(s.zeilen.filter((z) => ['arbeit', 'fahrt', 'geraet'].includes(z.kategorie))
    .reduce((sum, z) => sum + z.nettoCent * faktor * (1 + z.mwstSatz / 100), 0));
}

/** Skonto-Frist (Datum) und Zahlbetrag mit Skonto. */
export function skontoVon(r, bruttoCent) {
  const p = Number(r.skontoProzent) || 0; const tage = Number(r.skontoTage) || 0;
  if (!(p > 0) || !(tage > 0)) return null;
  const d = new Date(r.datum + 'T12:00'); d.setDate(d.getDate() + tage);
  const bis = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const abzugCent = Math.round((bruttoCent * p) / 100);
  return { prozent: p, tage, bis, abzugCent, zahlbetragCent: bruttoCent - abzugCent };
}
export const euro = (c) => (c / 100).toFixed(2);

/**
 * Berechnet Positions- und Rechnungssummen.
 * positionen: [{ menge, einzelpreis (Euro netto), mwstSatz }]
 * rabattProzent: Rabatt auf die ganze Rechnung (je Steuersatz abgezogen, E-Rechnung: BG-20)
 * Rückgabe in Cent. nettoCent = steuerpflichtiger Betrag NACH Rabatt; positionenCent = Summe der Positionen.
 */
export function berechne(positionen, steuerart, rabattProzent = 0) {
  const rabatt = Math.min(100, Math.max(0, Number(rabattProzent) || 0));
  const art = STEUERARTEN[steuerart] || STEUERARTEN.inland;
  const zeilen = positionen.map((p) => {
    const satz = art.kategorie === 'S' ? Number(p.mwstSatz ?? 19) : 0;
    const nettoCent = Math.round(Number(p.menge || 0) * Number(p.einzelpreis || 0) * 100);
    return { ...p, mwstSatz: satz, nettoCent };
  });
  const gruppen = new Map();
  for (const z of zeilen) {
    const g = gruppen.get(z.mwstSatz) || { satz: z.mwstSatz, positionenCent: 0 };
    g.positionenCent += z.nettoCent;
    gruppen.set(z.mwstSatz, g);
  }
  const steuerGruppen = [...gruppen.values()].map((g) => {
    const rabattCent = Math.round((g.positionenCent * rabatt) / 100);
    const basisCent = g.positionenCent - rabattCent;
    return { ...g, rabattCent, basisCent, kategorie: art.kategorie, steuerCent: Math.round((basisCent * g.satz) / 100) };
  });
  const positionenCent = zeilen.reduce((s, z) => s + z.nettoCent, 0);
  const rabattCent = steuerGruppen.reduce((s, g) => s + g.rabattCent, 0);
  const nettoCent = positionenCent - rabattCent;
  const mwstCent = steuerGruppen.reduce((s, g) => s + g.steuerCent, 0);
  return { zeilen, steuerGruppen, positionenCent, rabattProzent: rabatt, rabattCent, nettoCent, mwstCent, bruttoCent: nettoCent + mwstCent, art };
}

/** Prüft Pflichtangaben, die je nach Steuerart nötig sind. Gibt Liste von Fehlertexten zurück. */
export function pruefe(steuerart, profil, kunde) {
  const fehler = [];
  if (!profil?.name || !profil?.strasse || !profil?.plz || !profil?.ort) fehler.push('Eigene Firmendaten (Name, Adresse) im Profil fehlen.');
  if (!profil?.steuernummer && !profil?.ustId) fehler.push('Steuernummer oder USt-IdNr. im Profil fehlt (§ 14 UStG).');
  if (!kunde?.name) fehler.push('Kunde fehlt.');
  if (steuerart === 'eu_reverse_charge') {
    if (!kunde?.ustId) fehler.push('Reverse Charge: USt-IdNr. des Kunden ist Pflicht.');
    if (!profil?.ustId) fehler.push('Reverse Charge: eigene USt-IdNr. ist Pflicht.');
  }
  return fehler;
}

export const LAENDER = {
  DE: 'Deutschland', AT: 'Österreich', CH: 'Schweiz', BE: 'Belgien', BG: 'Bulgarien', CY: 'Zypern',
  CZ: 'Tschechien', DK: 'Dänemark', EE: 'Estland', ES: 'Spanien', FI: 'Finnland', FR: 'Frankreich',
  GR: 'Griechenland', HR: 'Kroatien', HU: 'Ungarn', IE: 'Irland', IT: 'Italien', LT: 'Litauen',
  LU: 'Luxemburg', LV: 'Lettland', MT: 'Malta', NL: 'Niederlande', PL: 'Polen', PT: 'Portugal',
  RO: 'Rumänien', SE: 'Schweden', SI: 'Slowenien', SK: 'Slowakei', GB: 'Vereinigtes Königreich',
  NO: 'Norwegen', LI: 'Liechtenstein', US: 'USA', CA: 'Kanada', AU: 'Australien', JP: 'Japan',
};
