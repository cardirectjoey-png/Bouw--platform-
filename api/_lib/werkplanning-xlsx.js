// Bouwt een .xlsx-bestand van een werkplanning, met dezelfde celkleuren als
// op het Planning-tabblad — rechtstreeks te openen in zowel Excel als Google
// Sheets, met de opmaak intact (in tegenstelling tot de eerdere .csv-export,
// die alle kleuren/opmaak kwijtraakte).

const ExcelJS = require('exceljs');
const { werkdagenTussen, naarLokaleIsoDatum } = require('./werkplanning-ai');

// Zelfde kleurenpalet als PLANNING_KLEUREN in dashboard.html — hou deze twee
// gelijk, anders matcht de kleur van een werkzaamheid in het geëxporteerde
// bestand niet meer met hoe 'm op het scherm staat.
const PLANNING_KLEUREN = ['C9A45C', '6FAE8F', '6F93C9', 'C97A6F', 'A888C9', 'C9C06F', '6FC9C0', 'C96F9E', '8FAE6F', '9E8FC9'];
const DAGEN_LABELS = ['Ma', 'Di', 'Wo', 'Do', 'Vr'];

function mondayVan(datumIso) {
  const d = new Date(String(datumIso).slice(0, 10) + 'T00:00:00');
  const dag = d.getDay();
  d.setDate(d.getDate() + (dag === 0 ? -6 : 1 - dag));
  return naarLokaleIsoDatum(d);
}

// Zelfde ISO-8601-weeknummeralgoritme als isoWeekNummer() in dashboard.html.
function isoWeekNummer(datumIso) {
  const d = new Date(String(datumIso).slice(0, 10) + 'T00:00:00');
  const isoDag = d.getDay() || 7;
  d.setDate(d.getDate() + 4 - isoDag);
  const jaarStart = new Date(d.getFullYear(), 0, 1);
  return Math.ceil((((d - jaarStart) / 86400000) + 1) / 7);
}

function fmtDatumNl(datumIso) {
  const d = new Date(String(datumIso).slice(0, 10) + 'T00:00:00');
  return String(d.getDate()).padStart(2, '0') + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + d.getFullYear();
}

function fmtWeekLabel(weekStartIso) {
  const zo = new Date(String(weekStartIso).slice(0, 10) + 'T00:00:00');
  zo.setDate(zo.getDate() + 6);
  return 'Week ' + isoWeekNummer(weekStartIso) + ' (' + fmtDatumNl(weekStartIso) + ' t/m ' + fmtDatumNl(naarLokaleIsoDatum(zo)) + ')';
}

async function bouwWerkplanningXlsx({ titel, planning, bedrijfsnaam }) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = bedrijfsnaam || 'RJ Bouwgroep';
  workbook.created = new Date();
  const sheet = workbook.addWorksheet('Planning');

  const werkzaamheden = Array.isArray(planning.werkzaamheden) ? planning.werkzaamheden : [];
  const werkdagen = werkdagenTussen(planning.beginDatum, planning.eindDatum);
  const cellen = planning.cellen || {};
  const kolomAantal = Math.max(werkzaamheden.length + 1, 2);

  const titelRow = sheet.addRow([titel]);
  sheet.mergeCells(titelRow.number, 1, titelRow.number, kolomAantal);
  titelRow.font = { bold: true, size: 13 };

  // kleurIndex (als het dashboard 'm meestuurt) is de positie van deze
  // werkzaamheid in de VOLLEDIGE, ongefilterde planning — bij een
  // gefilterde export (zie planningExporteren) staat hier een smallere
  // selectie werkzaamheden in, en zonder kleurIndex zou de kleur dan per
  // ongeluk verschuiven t.o.v. wat er op het scherm staat.
  const kleurVoor = (w, i) => PLANNING_KLEUREN[(typeof w.kleurIndex === 'number' ? w.kleurIndex : i) % PLANNING_KLEUREN.length];

  const headerRow = sheet.addRow(['Week / Werkdag'].concat(werkzaamheden.map((w) => w.naam)));
  headerRow.font = { bold: true };
  headerRow.eachCell((cell, colNumber) => {
    cell.alignment = { vertical: 'middle', wrapText: true };
    if (colNumber > 1) {
      cell.border = { bottom: { style: 'medium', color: { argb: 'FF' + kleurVoor(werkzaamheden[colNumber - 2], colNumber - 2) } } };
    }
  });

  let huidigeWeekStart = null;
  werkdagen.forEach((datum) => {
    const weekStart = mondayVan(datum);
    if (weekStart !== huidigeWeekStart) {
      huidigeWeekStart = weekStart;
      const weekRow = sheet.addRow([fmtWeekLabel(weekStart)]);
      weekRow.font = { bold: true };
      weekRow.eachCell((cell) => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEDEDED' } };
      });
      sheet.mergeCells(weekRow.number, 1, weekRow.number, kolomAantal);
    }
    const dagIndex = new Date(datum + 'T00:00:00').getDay() - 1;
    const rowValues = [(DAGEN_LABELS[dagIndex] || '') + ' ' + fmtDatumNl(datum)].concat(werkzaamheden.map(() => ''));
    const row = sheet.addRow(rowValues);
    werkzaamheden.forEach((w, i) => {
      const aan = (cellen[w.id] || []).indexOf(datum) !== -1;
      if (aan) {
        row.getCell(i + 2).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + kleurVoor(w, i) } };
      }
    });
  });

  sheet.getColumn(1).width = 26;
  for (let i = 0; i < werkzaamheden.length; i++) sheet.getColumn(i + 2).width = 16;
  sheet.views = [{ state: 'frozen', xSplit: 1, ySplit: 2 }];

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer).toString('base64');
}

function escHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Zelfde opbouw (weken, dagen, kleuren) als bouwWerkplanningXlsx hierboven,
// maar als kant-en-klare HTML-tabel i.p.v. een .xlsx-bestand — gebruikt door
// de openbare, read-only planningsweergave (?planningToken= in
// offerte-publiek.js + werkplanning.html) zodat een klant/onderaannemer de
// planning kan inzien zonder in te loggen. Werkzaamheidnamen komen rechtstreeks
// van de gebruiker, dus altijd escapen voordat ze in de HTML terechtkomen.
function bouwWerkplanningHtml(planning) {
  const werkzaamheden = Array.isArray(planning.werkzaamheden) ? planning.werkzaamheden : [];
  const werkdagen = werkdagenTussen(planning.beginDatum, planning.eindDatum);
  const cellen = planning.cellen || {};
  const kolomAantal = werkzaamheden.length + 1;
  const kleurVoor = (w, i) => PLANNING_KLEUREN[(typeof w.kleurIndex === 'number' ? w.kleurIndex : i) % PLANNING_KLEUREN.length];

  if (!werkzaamheden.length) {
    return '<p style="color:#6b6659;">Geen werkzaamheden in deze planning.</p>';
  }

  // wp-th/wp-corner/wp-dag-label/wp-week-rij krijgen hun sticky-opmaak
  // (blijven vastgeplakt bovenin/links terwijl je in het rooster scrolt) van
  // de CSS in werkplanning.html zelf — hier alleen de klassen + de per-cel
  // DYNAMISCHE kleur (die kan niet in een vaste stylesheet-regel staan).
  const colGroup = '<col class="wp-col-corner">' + werkzaamheden.map(() => '<col class="wp-col-cel">').join('');
  const headCols = werkzaamheden.map((w, i) =>
    `<th class="wp-th" style="border-bottom:3px solid #${kleurVoor(w, i)};">${escHtml(w.naam)}</th>`
  ).join('');

  let bodyRows = '';
  let huidigeWeekStart = null;
  werkdagen.forEach((datum) => {
    const weekStart = mondayVan(datum);
    if (weekStart !== huidigeWeekStart) {
      huidigeWeekStart = weekStart;
      // Weeklabel in zijn eigen (smalle) cel + een losse colspan-vulcel voor
      // de rest van de rij i.p.v. één colspan-cel over de hele breedte —
      // zie de uitleg bij .wp-tabel td.wp-week-label in werkplanning.html.
      bodyRows += `<tr class="wp-week-rij"><td class="wp-week-label">${escHtml(fmtWeekLabel(weekStart))}</td><td colspan="${kolomAantal - 1}"></td></tr>`;
    }
    const dagIndex = new Date(datum + 'T00:00:00').getDay() - 1;
    const cellenHtml = werkzaamheden.map((w, i) => {
      const aan = (cellen[w.id] || []).indexOf(datum) !== -1;
      return `<td class="wp-cel"${aan ? ' style="background:#' + kleurVoor(w, i) + ';"' : ''}></td>`;
    }).join('');
    bodyRows += `<tr><td class="wp-dag-label">${escHtml((DAGEN_LABELS[dagIndex] || '') + ' ' + fmtDatumNl(datum))}</td>${cellenHtml}</tr>`;
  });

  return (
    '<div class="wp-tabel-wrap"><table class="wp-tabel"><colgroup>' + colGroup + '</colgroup>' +
    `<thead><tr><th class="wp-th wp-corner">Week / werkdag</th>${headCols}</tr></thead>` +
    `<tbody>${bodyRows}</tbody></table></div>`
  );
}

// Maximale rolbreedte van de grootformaatprinter waar dit voor bedoeld is
// (gemeld door de gebruiker: 914mm, een gangbare rolbreedte bij
// printshops/plotters) — oorspronkelijk stond hier de A0-breedte (1189mm),
// maar die bleek te breed om daadwerkelijk af te drukken.
const PRINT_BREEDTE_MM = 914;

// Bouwt een losse, afdrukbare HTML-pagina van de hele werkplanning op groot
// formaat (liggend, op de maximale rolbreedte van de printer, zie
// PRINT_BREEDTE_MM) — voor de knop "Download groot formaat (PDF)" in
// dashboard.html (zie werkplanningExporterenPdf in offertes.js), bedoeld om
// op ware grootte te laten printen (bv. voor aan de wand op de
// bouwplaats). Altijd ÉÉN pagina, hoe lang de planning ook is: i.p.v. een
// vaste hóógte (die bij een langere planning gewoon over meerdere pagina's
// zou uitlopen) berekent deze functie zelf hoe hoog die ene pagina moet
// zijn, als een lang "rol"-formaat — zie de berekening hieronder.
// Hergebruikt bouwWerkplanningHtml() hierboven voor de tabel zelf (zelfde
// klassen/kleuren als de schermweergave), maar met eigen, veel grotere en
// niet-sticky CSS i.p.v. de scroll-opmaak van werkplanning.html — die is
// voor een scherm bedoeld, dit is voor papier. Paginaformaat komt uit de
// @page-regel hieronder; pdf-renderer.js rendert dit altijd met
// preferCSSPageSize, dus die bepaalt het daadwerkelijke PDF-formaat.
function bouwWerkplanningPrintHtml({ titel, planning }) {
  const tabelHtml = bouwWerkplanningHtml(planning);
  const periode = planning && planning.beginDatum && planning.eindDatum
    ? `${fmtDatumNl(planning.beginDatum)} t/m ${fmtDatumNl(planning.eindDatum)}`
    : '';

  // table-layout:fixed heeft EXPLICIETE kolombreedtes nodig (zie colgroup in
  // bouwWerkplanningHtml: .wp-col-corner/.wp-col-cel) — zonder die breedtes
  // verdeelt de browser de ruimte onvoorspelbaar over alle kolommen, met als
  // gevolg compleet kapotte, per-letter afbrekende tekst zodra er meerdere
  // werkzaamheden (kolommen) zijn. Vaste procentuele breedtes (i.p.v. vaste
  // pixels, zoals op het scherm, waar overflow:auto gewoon laat scrollen)
  // garanderen een totaal van 100% ongeacht het aantal kolommen, en de
  // kolombreedte bepaalt op zijn beurt hoeveel tekst (werkzaamheidnaam) nog
  // leesbaar past — vandaar ook de meeschalende tabelFontSize hieronder.
  const aantalWerkzaamheden = Array.isArray(planning && planning.werkzaamheden) ? planning.werkzaamheden.length : 0;
  const cornerPct = 13;
  const celPct = aantalWerkzaamheden > 0 ? (100 - cornerPct) / aantalWerkzaamheden : (100 - cornerPct);
  let tabelFontSize = 24;
  if (aantalWerkzaamheden > 8) tabelFontSize = 19;
  if (aantalWerkzaamheden > 14) tabelFontSize = 15;
  if (aantalWerkzaamheden > 20) tabelFontSize = 12;
  const labelFontSize = Math.max(10, Math.round(tabelFontSize * 0.85));
  const celHoogte = aantalWerkzaamheden > 20 ? 30 : aantalWerkzaamheden > 10 ? 38 : 48;

  // De hele planning moet op ÉÉN pagina (geen automatische paginering) —
  // i.p.v. een vaste hoogte (die bij een langere planning gewoon over
  // meerdere pagina's uitloopt) wordt de paginahoogte hier berekend op basis
  // van het daadwerkelijke aantal rijen, als één lang, liggend "rol"-formaat
  // (breedte blijft vast op PRINT_BREEDTE_MM hierboven). Met opzet royaal
  // afgerond (+12% marge) — beter een stuk witruimte onderaan dan dat een
  // rij per ongeluk net over de paginarand heen duwt en alsnog een 2e
  // pagina veroorzaakt.
  const werkdagen = werkdagenTussen(planning.beginDatum, planning.eindDatum);
  let weekRijen = 0;
  let huidigeWeekStart = null;
  werkdagen.forEach((datum) => {
    const ws = mondayVan(datum);
    if (ws !== huidigeWeekStart) { huidigeWeekStart = ws; weekRijen++; }
  });
  const dagRijHoogtePx = celHoogte + 2;
  const weekRijHoogtePx = Math.round(tabelFontSize * 1.8) + 16;
  const headerHoogtePx = Math.round(tabelFontSize * 3.4) + 24;
  const titelHoogtePx = 46 + 8 + 22 + 28 + 16;
  const inhoudHoogtePx = titelHoogtePx + headerHoogtePx
    + (werkdagen.length * dagRijHoogtePx)
    + (weekRijen * weekRijHoogtePx);
  const pxNaarMm = (px) => px * 25.4 / 96;
  const paginaHoogteMm = Math.round(30 + pxNaarMm(inhoudHoogtePx) * 1.12);

  return `<!doctype html>
<html lang="nl">
<head>
<meta charset="UTF-8">
<title>${escHtml(titel || 'Werkplanning')}</title>
<style>
  @page{size:${PRINT_BREEDTE_MM}mm ${paginaHoogteMm}mm;margin:15mm;}
  *{box-sizing:border-box;}
  body{margin:0;font-family:Arial,Helvetica,sans-serif;color:#111;}
  h1{font-size:46px;margin:0 0 8px;}
  .sub{font-size:22px;color:#6b6659;margin:0 0 28px;}
  .wp-tabel-wrap{overflow:visible;}
  .wp-tabel{border-collapse:collapse;width:100%;table-layout:fixed;font-size:${tabelFontSize}px;}
  .wp-tabel td, .wp-tabel th{border:1px solid #c7c2b4;word-break:break-word;overflow-wrap:break-word;}
  .wp-col-corner{width:${cornerPct}%;}
  .wp-col-cel{width:${celPct.toFixed(4)}%;}
  .wp-th{background:#fff;padding:8px 10px;text-align:left;font-weight:700;vertical-align:bottom;white-space:normal;}
  .wp-tabel th.wp-corner{color:#8a8577;font-size:${labelFontSize}px;white-space:nowrap;}
  .wp-dag-label{padding:6px 10px;color:#6b6659;font-size:${labelFontSize}px;white-space:nowrap;}
  .wp-tabel td.wp-week-label{padding:8px 10px;white-space:normal;}
  .wp-week-rij td{background:#f3f1ea;color:#8a6d3b;font-weight:700;}
  .wp-cel{height:${celHoogte}px;}
</style>
</head>
<body>
  <h1>${escHtml(titel || 'Werkplanning')}</h1>
  ${periode ? `<p class="sub">${escHtml(periode)}</p>` : ''}
  ${tabelHtml}
</body>
</html>`;
}

module.exports = { bouwWerkplanningXlsx, bouwWerkplanningHtml, bouwWerkplanningPrintHtml };
