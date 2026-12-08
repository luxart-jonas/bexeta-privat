// Rechnungs-Designs: gelten für das PDF (pdf.js) und die Vorschau in der Galerie (app.js).
// Jedes Design ist nur eine Handvoll Einstellungen – das Layout bleibt rechtlich gleich (alle Pflichtangaben).
//
//   schrift  'sans' (Bitstream Vera) | 'serif' (DejaVu Serif)
//   kopf     'klassisch' Absenderzeile + Datum rechts (wie bisher)
//            'linie'     Name groß in Farbe, dicke Farblinie darunter
//            'balken'    farbiger Balken über die ganze Breite, Name weiß
//            'band'      schmales Farbband am oberen Rand
//            'zentriert' Name und Adresse mittig, feine Linie
//            'streifen'  farbiger Streifen am linken Seitenrand
//   tabelle  'linie' | 'flaeche' (Kopf farbig, Schrift weiß) | 'hell' (Kopf hell getönt) | 'zebra' (jede 2. Zeile getönt)
//   summe    'normal' | 'box' (Gesamtbetrag im Farbkasten) | 'doppel' (Doppellinie über dem Gesamtbetrag)

export const DESIGNS = [
  { id: 'schlicht', name: 'Schlicht', gruppe: 'nuechtern', beschreibung: 'Schwarz-weiß, klar, ohne Schnörkel',
    akzent: '#111111', hell: '#f1f1f1', schrift: 'sans', kopf: 'klassisch', tabelle: 'linie', summe: 'normal' },
  { id: 'kanzlei', name: 'Kanzlei', gruppe: 'nuechtern', beschreibung: 'Serifenschrift, mittig, seriös',
    akzent: '#111111', hell: '#f1f1f1', schrift: 'serif', kopf: 'zentriert', tabelle: 'linie', summe: 'doppel' },
  { id: 'kontrast', name: 'Kontrast', gruppe: 'nuechtern', beschreibung: 'Schwarzer Balken, kräftige Tabelle',
    akzent: '#111111', hell: '#ededed', schrift: 'sans', kopf: 'balken', tabelle: 'flaeche', summe: 'box' },
  { id: 'tuerkis', name: 'Türkis', gruppe: 'bunt', beschreibung: 'Türkis, klar und freundlich – der Standard',
    akzent: '#0e7c7b', hell: '#dff3f1', schrift: 'sans', kopf: 'linie', tabelle: 'hell', summe: 'normal' },
  { id: 'tanne', name: 'Tanne', gruppe: 'bunt', beschreibung: 'Dunkelgrün, ruhig',
    akzent: '#1e4038', hell: '#e8f1ed', schrift: 'sans', kopf: 'klassisch', tabelle: 'linie', summe: 'normal' },
  { id: 'ozean', name: 'Ozean', gruppe: 'bunt', beschreibung: 'Blauer Kopfbalken, frisch',
    akzent: '#1f5fa8', hell: '#e6eef8', schrift: 'sans', kopf: 'balken', tabelle: 'hell', summe: 'box' },
  { id: 'koralle', name: 'Koralle', gruppe: 'bunt', beschreibung: 'Warmes Rot mit Seitenstreifen',
    akzent: '#c8453f', hell: '#fbe9e7', schrift: 'sans', kopf: 'streifen', tabelle: 'flaeche', summe: 'normal' },
  { id: 'sonne', name: 'Sonne', gruppe: 'bunt', beschreibung: 'Orange, freundlich, mit Farblinie',
    akzent: '#d97a00', hell: '#fff1dc', schrift: 'sans', kopf: 'linie', tabelle: 'hell', summe: 'box' },
  { id: 'lavendel', name: 'Lavendel', gruppe: 'bunt', beschreibung: 'Violett, elegant mit Serifen',
    akzent: '#6b4fa3', hell: '#f1ecf9', schrift: 'serif', kopf: 'zentriert', tabelle: 'zebra', summe: 'doppel' },
  { id: 'petrol', name: 'Petrol', gruppe: 'bunt', beschreibung: 'Türkis mit Farbband, modern',
    akzent: '#0f7c80', hell: '#e2f2f2', schrift: 'sans', kopf: 'band', tabelle: 'zebra', summe: 'box' },
];

export const STANDARD_DESIGN = 'tuerkis';
export const designVon = (id) => DESIGNS.find((d) => d.id === id) || DESIGNS.find((d) => d.id === STANDARD_DESIGN);
