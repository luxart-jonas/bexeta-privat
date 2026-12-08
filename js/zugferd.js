// Erzeugt die maschinenlesbare Rechnung als CII-XML (Factur-X/ZUGFeRD, Profil BASIC).
//
// 1:1-Port von buchhaltung-app/backend/zugferd.py (_cii_xml), ergänzt um:
//  - Steuerarten Reverse Charge (AE), Drittland (O), Kleinunternehmer (E)
//  - Land des Käufers aus den Kundendaten (vorher fest "DE")
//  - USt-IdNr. des Käufers (Pflicht bei Reverse Charge)
//  - Leistungszeitraum zusätzlich als BillingSpecifiedPeriod (BT-73/74)
//  - Lieferland (BT-80) und Verkäuferkennung (BT-29), damit die offiziellen
//    EN-16931-Schematron-Regeln ohne Fehler/Warnung durchlaufen
// Die Elementreihenfolge folgt dem offiziellen Factur-X-BASIC-XSD.

import { berechne, euro, skontoVon, vorauszahlungCent, arbeitskosten35a, STEUERARTEN } from './steuer.js';

// Deutsche Einheiten -> UN/CEFACT Recommendation 20 (aus zugferd.py übernommen)
const EINHEIT_CODES = {
  'stk.': 'C62', stk: 'C62', 'stück': 'C62',
  tag: 'DAY', tage: 'DAY',
  stunde: 'HUR', stunden: 'HUR', 'std.': 'HUR', std: 'HUR',
  pauschal: 'C62', km: 'KMT',
  monat: 'MON', monate: 'MON', woche: 'WEE', wochen: 'WEE', 'stz.': 'C62',
};
export const unitCode = (einheit) => EINHEIT_CODES[(einheit || '').trim().toLowerCase()] || 'C62';

export const FACTURX_DATEINAME = 'factur-x.xml';

const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const datumCii = (iso) => String(iso).replaceAll('-', '');
const menge = (m) => String(Math.round(Number(m) * 10000) / 10000);
/** Einzelpreis: 2 Nachkommastellen, bei Brutto-Umrechnung bis zu 4. */
const preis = (p) => { const x = Math.round(Number(p) * 10000) / 10000; return Number.isInteger(x * 100) ? x.toFixed(2) : String(x); };
const datumDe = (iso) => (iso ? iso.split('-').reverse().join('.') : '');

function adresse(a) {
  return `
        <ram:PostalTradeAddress>
          <ram:PostcodeCode>${esc(a.plz)}</ram:PostcodeCode>
          <ram:LineOne>${esc(a.strasse)}</ram:LineOne>
          <ram:CityName>${esc(a.ort)}</ram:CityName>
          <ram:CountryID>${esc((a.land || 'DE').toUpperCase())}</ram:CountryID>
        </ram:PostalTradeAddress>`;
}

// ---------- XRechnung (CII-Syntax, Standard 3.0 der KoSIT) ----------
// Für öffentliche Auftraggeber. Gleiche Rechnung, dazu die deutschen Pflichtangaben (BR-DE-*):
// Leitweg-ID (BT-10), Ansprechpartner mit Telefon und E-Mail (BG-6), elektronische Adressen
// von Verkäufer und Käufer (BT-34, BT-49), Zahlungsanweisung (BG-16).
export const XRECHNUNG_ID = 'urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0';
export const PEPPOL_PROZESS = 'urn:fdc:peppol.eu:2017:poacc:billing:01:1.0';
/** Sieht aus wie eine Leitweg-ID (Grobadressierung-Feinadressierung-Prüfziffer)? */
export const istLeitwegId = (x) => /^\d{2,12}(-[A-Za-z0-9]{1,30})?-\d{2}$/.test(String(x || '').trim());
/** Was fehlt für eine gültige XRechnung? Liefert eine Liste lesbarer Hinweise (leer = alles da). */
export function xrechnungFehlt(r, x = {}) {
  const abs = r.absender || {}; const k = r.kunde || {};
  const f = [];
  if (!String(x.leitwegId || '').trim()) f.push('Leitweg-ID bzw. Käuferreferenz');
  if (!String(x.telefon || abs.telefon || '').trim()) f.push('deine Telefonnummer');
  if (!String(x.email || abs.email || '').trim()) f.push('deine E-Mail-Adresse');
  if (!abs.iban) f.push('deine IBAN (Profil → Bankverbindung)');
  if (!abs.plz || !abs.ort) f.push('deine PLZ und dein Ort');
  if (!k.plz || !k.ort) f.push('PLZ und Ort des Kunden');
  if (!istLeitwegId(x.leitwegId) && !k.email) f.push('die E-Mail-Adresse des Kunden (oder eine Leitweg-ID)');
  return f;
}

/** XRechnung als XML. x = { leitwegId, ansprechpartner, telefon, email } */
export const xrechnungXml = (r, x) => ciiXml(r, { xr: x });

export function ciiXml(r, { xr = null } = {}) {
  const { zeilen, steuerGruppen, positionenCent, rabattProzent, rabattCent, nettoCent, mwstCent, bruttoCent, art } = berechne(r.positionen, r.steuerart, r.rabattProzent);
  const storno = r.typ === 'storno';
  const vorausCent = vorauszahlungCent(r);          // Schlussrechnung: bereits berechnete Abschläge
  const zahlbetragCent = bruttoCent - vorausCent;
  const abs = r.absender;
  const kunde = r.kunde;
  const ohneSatz = art.kategorie === 'O'; // BR-O-05: kein Steuersatz bei "nicht steuerbar"

  const steuerZeile = (satz) => `
        <ram:ApplicableTradeTax>
          <ram:TypeCode>VAT</ram:TypeCode>
          <ram:CategoryCode>${art.kategorie}</ram:CategoryCode>${ohneSatz ? '' : `
          <ram:RateApplicablePercent>${euro(satz * 100)}</ram:RateApplicablePercent>`}
        </ram:ApplicableTradeTax>`;

  const positionen = zeilen.map((p, i) => `
    <ram:IncludedSupplyChainTradeLineItem>
      <ram:AssociatedDocumentLineDocument>
        <ram:LineID>${i + 1}</ram:LineID>
      </ram:AssociatedDocumentLineDocument>
      <ram:SpecifiedTradeProduct>
        <ram:Name>${esc(p.beschreibung)}</ram:Name>
      </ram:SpecifiedTradeProduct>
      <ram:SpecifiedLineTradeAgreement>
        <ram:NetPriceProductTradePrice>
          <ram:ChargeAmount>${preis(p.einzelpreis)}</ram:ChargeAmount>
        </ram:NetPriceProductTradePrice>
      </ram:SpecifiedLineTradeAgreement>
      <ram:SpecifiedLineTradeDelivery>
        <ram:BilledQuantity unitCode="${unitCode(p.einheit)}">${menge(p.menge)}</ram:BilledQuantity>
      </ram:SpecifiedLineTradeDelivery>
      <ram:SpecifiedLineTradeSettlement>${steuerZeile(p.mwstSatz)}
        <ram:SpecifiedTradeSettlementLineMonetarySummation>
          <ram:LineTotalAmount>${euro(p.nettoCent)}</ram:LineTotalAmount>
        </ram:SpecifiedTradeSettlementLineMonetarySummation>
      </ram:SpecifiedLineTradeSettlement>
    </ram:IncludedSupplyChainTradeLineItem>`).join('');

  const steuerBloecke = steuerGruppen.map((g) => `
      <ram:ApplicableTradeTax>
        <ram:CalculatedAmount>${euro(g.steuerCent)}</ram:CalculatedAmount>
        <ram:TypeCode>VAT</ram:TypeCode>${art.hinweis ? `
        <ram:ExemptionReason>${esc(art.hinweis)}</ram:ExemptionReason>` : ''}
        <ram:BasisAmount>${euro(g.basisCent)}</ram:BasisAmount>
        <ram:CategoryCode>${art.kategorie}</ram:CategoryCode>${art.befreiungsCode ? `
        <ram:ExemptionReasonCode>${art.befreiungsCode}</ram:ExemptionReasonCode>` : ''}${ohneSatz ? '' : `
        <ram:RateApplicablePercent>${euro(g.satz * 100)}</ram:RateApplicablePercent>`}
      </ram:ApplicableTradeTax>`).join('');

  // Zeitraum (BT-73/74)
  const zeitraum = r.leistungVon ? `
      <ram:BillingSpecifiedPeriod>
        <ram:StartDateTime>
          <udt:DateTimeString format="102">${datumCii(r.leistungVon)}</udt:DateTimeString>
        </ram:StartDateTime>
        <ram:EndDateTime>
          <udt:DateTimeString format="102">${datumCii(r.leistungBis || r.leistungVon)}</udt:DateTimeString>
        </ram:EndDateTime>
      </ram:BillingSpecifiedPeriod>` : '';

  // Rabatt auf die ganze Rechnung: ein Nachlass je Steuersatz (BG-20)
  const nachlaesse = rabattCent ? steuerGruppen.filter((g) => g.rabattCent).map((g) => `
      <ram:SpecifiedTradeAllowanceCharge>
        <ram:ChargeIndicator>
          <udt:Indicator>false</udt:Indicator>
        </ram:ChargeIndicator>
        <ram:CalculationPercent>${Number(rabattProzent).toFixed(2)}</ram:CalculationPercent>
        <ram:BasisAmount>${euro(g.positionenCent)}</ram:BasisAmount>
        <ram:ActualAmount>${euro(g.rabattCent)}</ram:ActualAmount>
        <ram:Reason>Rabatt</ram:Reason>
        <ram:CategoryTradeTax>
          <ram:TypeCode>VAT</ram:TypeCode>
          <ram:CategoryCode>${art.kategorie}</ram:CategoryCode>${ohneSatz ? '' : `
          <ram:RateApplicablePercent>${euro(g.satz * 100)}</ram:RateApplicablePercent>`}
        </ram:CategoryTradeTax>
      </ram:SpecifiedTradeAllowanceCharge>`).join('') : '';

  // Zahlungsbedingungen (wie zugferd.py), dazu Skonto als Text + deutsches Kurzformat #SKONTO#
  const zb = [];
  const sk = storno ? null : skontoVon(r, zahlbetragCent);
  const bedingung = storno ? `Stornierung der Rechnung ${r.stornoVon?.nummer || ''}` : [
    r.zahlungszielTage ? `Zahlungsziel ${Number(r.zahlungszielTage)} Tage` : '',
    sk ? `Bei Zahlung bis ${datumDe(sk.bis)} ${String(sk.prozent).replace('.', ',')} % Skonto (Zahlbetrag ${euro(sk.zahlbetragCent).replace('.', ',')} EUR)` : '',
  ].filter(Boolean).join('. ') + (sk ? `\n#SKONTO#TAGE=${sk.tage}#PROZENT=${Number(sk.prozent).toFixed(2)}#\n` : '');
  if (bedingung) zb.push(`        <ram:Description>${esc(bedingung).replace(/\\n/g, '\n')}</ram:Description>`);
  if (r.faelligAm && !storno) zb.push(`        <ram:DueDateDateTime>\n          <udt:DateTimeString format="102">${datumCii(r.faelligAm)}</udt:DateTimeString>\n        </ram:DueDateDateTime>`);
  const zahlungsbedingung = zb.length ? `\n      <ram:SpecifiedTradePaymentTerms>\n${zb.join('\n')}\n      </ram:SpecifiedTradePaymentTerms>` : '';

  // IBAN (BIC bewusst weggelassen – im BASIC-Schema an dieser Stelle nicht erlaubt, siehe zugferd.py)
  const zahlungsmittel = abs.iban ? `
      <ram:SpecifiedTradeSettlementPaymentMeans>
        <ram:TypeCode>58</ram:TypeCode>
        <ram:PayeePartyCreditorFinancialAccount>
          <ram:IBANID>${esc(abs.iban.replace(/\s/g, '').toUpperCase())}</ram:IBANID>
        </ram:PayeePartyCreditorFinancialAccount>
      </ram:SpecifiedTradeSettlementPaymentMeans>` : '';

  // Steuerregistrierungen des Verkäufers. BR-O-02: bei "nicht steuerbar" keine USt-IdNr.
  const regs = [];
  if (abs.ustId && !ohneSatz) regs.push(`        <ram:SpecifiedTaxRegistration>\n          <ram:ID schemeID="VA">${esc(abs.ustId)}</ram:ID>\n        </ram:SpecifiedTaxRegistration>`);
  if (abs.steuernummer) regs.push(`        <ram:SpecifiedTaxRegistration>\n          <ram:ID schemeID="FC">${esc(abs.steuernummer)}</ram:ID>\n        </ram:SpecifiedTaxRegistration>`);
  const verkaeuferEmail = abs.email ? `
        <ram:URIUniversalCommunication>
          <ram:URIID schemeID="EM">${esc(abs.email)}</ram:URIID>
        </ram:URIUniversalCommunication>` : '';

  // BR-CO-26: Verkäufer muss identifizierbar sein (BT-29, -30 oder -31). Ohne nutzbare
  // USt-IdNr. (Kleinunternehmer ohne USt-IdNr., Drittland wegen BR-O-02) dient die
  // Steuernummer als Verkäuferkennung BT-29.
  const mitVerkaeuferUst = abs.ustId && !ohneSatz;
  const verkaeuferId = !mitVerkaeuferUst && (abs.verkaeuferId || abs.steuernummer)
    ? `\n        <ram:ID>${esc(abs.verkaeuferId || abs.steuernummer)}</ram:ID>` : '';

  const kaeuferId = kunde.kundennummer ? `\n        <ram:ID>${esc(kunde.kundennummer)}</ram:ID>` : '';
  const kaeuferAdresse = (kunde.strasse || kunde.plz || kunde.ort) ? adresse(kunde) : '';
  const kaeuferUst = (kunde.ustId && !ohneSatz) ? `
        <ram:SpecifiedTaxRegistration>
          <ram:ID schemeID="VA">${esc(kunde.ustId)}</ram:ID>
        </ram:SpecifiedTaxRegistration>` : '';

  // XRechnung: Ansprechpartner (BR-DE-2, -5, -6, -7) und elektronische Adressen (BT-34, BT-49)
  const xEmail = String(xr?.email || abs.email || '').trim();
  const kontakt = xr ? `
        <ram:DefinedTradeContact>
          <ram:PersonName>${esc(xr.ansprechpartner || abs.name)}</ram:PersonName>
          <ram:TelephoneUniversalCommunication>
            <ram:CompleteNumber>${esc(xr.telefon || abs.telefon)}</ram:CompleteNumber>
          </ram:TelephoneUniversalCommunication>
          <ram:EmailURIUniversalCommunication>
            <ram:URIID>${esc(xEmail)}</ram:URIID>
          </ram:EmailURIUniversalCommunication>
        </ram:DefinedTradeContact>` : '';
  const verkaeuferAdresseXr = `
        <ram:URIUniversalCommunication>
          <ram:URIID schemeID="EM">${esc(xEmail)}</ram:URIID>
        </ram:URIUniversalCommunication>`;
  const kaeuferElektronisch = xr ? `
        <ram:URIUniversalCommunication>
          <ram:URIID schemeID="${istLeitwegId(xr.leitwegId) ? '0204' : 'EM'}">${esc(istLeitwegId(xr.leitwegId) ? String(xr.leitwegId).trim() : kunde.email)}</ram:URIID>
        </ram:URIUniversalCommunication>` : '';

  const notizen = [];
  if (r.projektName) notizen.push(`Projekt: ${r.projektName}`);
  if (r.notiz) notizen.push(r.notiz);
  for (const a of r.abschlaege || []) notizen.push(`Abzüglich Abschlagsrechnung ${a.nummer} vom ${datumDe(a.datum)}: ${euro(a.bruttoCent).replace('.', ',')} EUR (netto ${euro(a.nettoCent).replace('.', ',')} EUR, MwSt. ${euro(a.mwstCent).replace('.', ',')} EUR)`);
  if (r.ausweis35a) notizen.push(`Enthaltene Arbeits-, Maschinen- und Fahrtkosten (§ 35a EStG): ${euro(arbeitskosten35a(r.positionen, r.steuerart, r.rabattProzent)).replace('.', ',')} EUR`);
  if (art.hinweis) notizen.push(art.hinweis);
  const notizBlock = notizen.map((n) => `
    <ram:IncludedNote>
      <ram:Content>${esc(n)}</ram:Content>
    </ram:IncludedNote>`).join('');

  return `<?xml version="1.0" encoding="UTF-8"?>
<rsm:CrossIndustryInvoice
    xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100"
    xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100"
    xmlns:qdt="urn:un:unece:uncefact:data:standard:QualifiedDataType:100"
    xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">
  <rsm:ExchangedDocumentContext>${xr ? `
    <ram:BusinessProcessSpecifiedDocumentContextParameter>
      <ram:ID>${PEPPOL_PROZESS}</ram:ID>
    </ram:BusinessProcessSpecifiedDocumentContextParameter>` : ''}
    <ram:GuidelineSpecifiedDocumentContextParameter>
      <ram:ID>${xr ? XRECHNUNG_ID : 'urn:cen.eu:en16931:2017#compliant#urn:factur-x.eu:1p0:basic'}</ram:ID>
    </ram:GuidelineSpecifiedDocumentContextParameter>
  </rsm:ExchangedDocumentContext>
  <rsm:ExchangedDocument>
    <ram:ID>${esc(r.nummer)}</ram:ID>
    <ram:TypeCode>${storno ? '381' : r.typ === 'abschlag' ? (xr ? '326' : '386') : '380'}</ram:TypeCode>
    <ram:IssueDateTime>
      <udt:DateTimeString format="102">${datumCii(r.datum)}</udt:DateTimeString>
    </ram:IssueDateTime>${notizBlock}
  </rsm:ExchangedDocument>
  <rsm:SupplyChainTradeTransaction>${positionen}
    <ram:ApplicableHeaderTradeAgreement>${xr ? `
      <ram:BuyerReference>${esc(String(xr.leitwegId).trim())}</ram:BuyerReference>` : ''}
      <ram:SellerTradeParty>${verkaeuferId}
        <ram:Name>${esc(abs.name)}</ram:Name>${xr ? kontakt : ''}${adresse(abs)}${xr ? verkaeuferAdresseXr : verkaeuferEmail}${regs.length ? '\n' + regs.join('\n') : ''}
      </ram:SellerTradeParty>
      <ram:BuyerTradeParty>${kaeuferId}
        <ram:Name>${esc(kunde.name)}</ram:Name>${kaeuferAdresse}${xr ? kaeuferElektronisch : ''}${kaeuferUst}
      </ram:BuyerTradeParty>
    </ram:ApplicableHeaderTradeAgreement>
    <ram:ApplicableHeaderTradeDelivery>
      <ram:ShipToTradeParty>
        <ram:PostalTradeAddress>
          <ram:CountryID>${esc((kunde.land || 'DE').toUpperCase())}</ram:CountryID>
        </ram:PostalTradeAddress>
      </ram:ShipToTradeParty>
    </ram:ApplicableHeaderTradeDelivery>
    <ram:ApplicableHeaderTradeSettlement>
      <ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>${storno && !xr ? '' : zahlungsmittel}${steuerBloecke}${zeitraum}${nachlaesse}${zahlungsbedingung}
      <ram:SpecifiedTradeSettlementHeaderMonetarySummation>
        <ram:LineTotalAmount>${euro(positionenCent)}</ram:LineTotalAmount>${rabattCent ? `
        <ram:AllowanceTotalAmount>${euro(rabattCent)}</ram:AllowanceTotalAmount>` : ''}
        <ram:TaxBasisTotalAmount>${euro(nettoCent)}</ram:TaxBasisTotalAmount>
        <ram:TaxTotalAmount currencyID="EUR">${euro(mwstCent)}</ram:TaxTotalAmount>
        <ram:GrandTotalAmount>${euro(bruttoCent)}</ram:GrandTotalAmount>
${vorausCent ? `        <ram:TotalPrepaidAmount>${euro(vorausCent)}</ram:TotalPrepaidAmount>
` : ''}        <ram:DuePayableAmount>${euro(zahlbetragCent)}</ram:DuePayableAmount>
      </ram:SpecifiedTradeSettlementHeaderMonetarySummation>${storno && r.stornoVon ? `
      <ram:InvoiceReferencedDocument>
        <ram:IssuerAssignedID>${esc(r.stornoVon.nummer)}</ram:IssuerAssignedID>
        <ram:FormattedIssueDateTime>
          <qdt:DateTimeString format="102">${datumCii(r.stornoVon.datum)}</qdt:DateTimeString>
        </ram:FormattedIssueDateTime>
      </ram:InvoiceReferencedDocument>` : ''}
    </ram:ApplicableHeaderTradeSettlement>
  </rsm:SupplyChainTradeTransaction>
</rsm:CrossIndustryInvoice>
`;
}

export { STEUERARTEN };
