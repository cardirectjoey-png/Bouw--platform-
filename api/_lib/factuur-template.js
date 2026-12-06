// Het vaste factuursjabloon van RJ Bouwgroep, in dezelfde stijl als het
// offertesjabloon (zie offerte-template.js) — zelfde huisstijl/CSS/logo,
// dezelfde prijssectie-opmaak (zie prijs-helpers.js). Facturen worden altijd
// verstuurd namens één van de twee onderliggende bedrijven (Rola
// Timmerwerken of JL Allround Timmerwerken), gekozen per klant.

const { escHtml, formatEuroMetTeken, bouwPrijsSectieHtml } = require('./prijs-helpers');
const { fontFamilyVoor, lightenHex } = require('./huisstijl');

// Exact de historische hardcoded waarden — zonder eigen accentkleur/
// lettertype (RJ Bouwgroep incluis) verandert er niets aan de PDF.
const ACCENT_KLEUR_STANDAARD = '#D4A017';
const ACCENT_KLEUR_LICHT_STANDAARD = '#f2d27a';

function resolveAccentKleur(accentKleur) {
  return /^#[0-9a-fA-F]{6}$/.test(accentKleur || '') ? accentKleur : ACCENT_KLEUR_STANDAARD;
}

function resolveAccentKleurLicht(accentKleur) {
  return /^#[0-9a-fA-F]{6}$/.test(accentKleur || '')
    ? lightenHex(accentKleur, 0.25)
    : ACCENT_KLEUR_LICHT_STANDAARD;
}

const BEDRIJVEN = {
  rola: {
    naam: 'Rola Timmerwerken',
    adres: 'Gustaaf de Smetstraat 18',
    straat: 'Gustaaf de Smetstraat 18',
    postcode: '5645 ET',
    stad: 'Eindhoven',
    postcodePlaats: '5645 ET Eindhoven',
    kvk: '17150996',
    btwNummer: 'NL001689673B94',
    iban: 'NL70 ABNA 0477 9883 34'
  },
  jl: {
    naam: 'JL Allround Timmerwerken',
    adres: 'Gustaaf de Smetstraat 18',
    straat: 'Gustaaf de Smetstraat 18',
    postcode: '5645 ET',
    stad: 'Eindhoven',
    postcodePlaats: '5645 ET Eindhoven',
    kvk: '64281493',
    btwNummer: 'NL002232726B59',
    iban: 'NL61 ABNA 0531 0722 31'
  }
};

function bedrijfVoor(factuurpartij) {
  return BEDRIJVEN[factuurpartij] || BEDRIJVEN.rola;
}

const TEMPLATE = `<!doctype html>
<html lang="nl">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Factuur {{FACTUURNUMMER}} - {{KLANTNAAM}}</title>
  <style>
    :root{--ink:#172033;--muted:#5e6877;--line:#e6e8ee;--soft:#f6f7f9;--brand:#111827;--accent:{{ACCENT_KLEUR}};--accent-licht:{{ACCENT_KLEUR_LICHT}};--card:#ffffff;}
    *{box-sizing:border-box}
    body{margin:0;background:#e9ebef;color:var(--ink);font-family:{{LETTERTYPE}};line-height:1.5;font-size:14px;}
    .page{max-width:980px;margin:32px auto;background:#fff;box-shadow:0 18px 50px rgba(17,24,39,.12);border-radius:18px;overflow:hidden;}
    .hero{background:linear-gradient(135deg,#111827 0%,#2a2f3a 60%,#3f3a2a 100%);color:#fff;padding:38px 44px 30px;position:relative;}
    .hero:after{content:"";position:absolute;inset:auto 0 0 0;height:5px;background:linear-gradient(90deg,var(--accent),var(--accent-licht),var(--accent));}
    .topbar{display:flex;align-items:flex-start;justify-content:space-between;gap:24px;}
    .logo{background:#fff;border-radius:16px;padding:12px;max-height:125px;object-fit:contain;box-shadow:0 10px 24px rgba(0,0,0,.18);width:560px;max-width:100%;}
    .doc-title{font-size:34px;font-weight:800;letter-spacing:.06em;margin:0 0 6px;text-transform:uppercase;}
    .subtitle{font-size:15px;color:#d6dae1;margin:0;}
    .content{padding:34px 44px 70px;background:#fff;}
    .meta-grid{display:grid;grid-template-columns:1fr 1fr;gap:18px;margin-top:-10px;margin-bottom:24px;}
    .meta-card{background:var(--soft);border:1px solid var(--line);border-radius:14px;padding:18px 20px;}
    .meta-card h3{font-size:13px;text-transform:uppercase;letter-spacing:.08em;color:var(--muted);margin:0 0 8px;}
    .meta-card p{margin:2px 0;font-size:15px;}
    .project-card{border-left:5px solid var(--accent);background:#fff9e8;border-radius:12px;padding:16px 18px;margin:14px 0 26px;border-top:1px solid #f1e2b8;border-right:1px solid #f1e2b8;border-bottom:1px solid #f1e2b8;}
    .werkzaamheden-card{background:var(--soft);border:1px solid var(--line);border-radius:14px;padding:18px 20px;margin:0 0 26px;}
    .werkzaamheden-card h3{font-size:13px;text-transform:uppercase;letter-spacing:.08em;color:var(--muted);margin:0 0 10px;}
    .werkzaamheden-card p{margin:0 0 10px;font-size:14.5px;}
    .werkzaamheden-card ul{margin:0;padding-left:20px;}
    .werkzaamheden-card li{margin:0 0 6px;font-size:14.5px;}
    .werkzaamheden-card table{width:100%;border-collapse:collapse;}
    .werkzaamheden-card th{text-align:left;font-size:11.5px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);padding:0 10px 6px 0;border-bottom:1px solid var(--line);}
    .werkzaamheden-card th:last-child,.werkzaamheden-card td:last-child{text-align:right;padding-right:0;}
    .werkzaamheden-card td{font-size:14.5px;padding:7px 10px 7px 0;border-bottom:1px solid var(--line);vertical-align:top;}
    .werkzaamheden-card tr:last-child td{border-bottom:none;}
    .werkzaamheden-card p:last-child,.werkzaamheden-card ul:last-child,.werkzaamheden-card table:last-child{margin-bottom:0;}
    .price-box{margin:28px 0;border-radius:18px;background:linear-gradient(135deg,#111827,#2c3444);color:#fff;padding:24px 28px;border:1px solid #111827;}
    .price-box .price-lines{display:flex;flex-direction:column;}
    .price-box .price-line{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:baseline;gap:4px 16px;padding:10px 0;border-bottom:1px solid rgba(255,255,255,.14);}
    .price-box .price-line:first-child{padding-top:0;}
    .price-box .price-line-label{flex:1;min-width:140px;font-size:14px;color:#fff;white-space:pre-line;}
    .price-box .price-line-btw{font-size:12px;color:#aab0bd;white-space:nowrap;}
    .price-box .price-line-amount{font-size:14px;font-weight:600;white-space:nowrap;}
    .price-box .price-totals{display:flex;flex-direction:column;gap:6px;margin-top:16px;}
    .price-box .price-total-row{display:flex;justify-content:space-between;font-size:13.5px;color:#d6dae1;}
    .price-box .price-total-final{font-size:19px;font-weight:700;color:#fff;margin-top:8px;padding-top:12px;border-top:1px solid rgba(255,255,255,.25);}
    .price-box .price-empty{font-size:14px;color:#e6e8ee;}
    .betaal-info{background:var(--soft);border:1px solid var(--line);border-radius:14px;padding:18px 20px;margin:0 0 26px;font-size:14px;}
    .betaal-info strong{color:var(--ink);}
    .closing{margin-top:24px;color:#303847;}
    .footer-note{border-top:1px solid var(--line);padding-top:14px;margin-top:24px;color:var(--muted);font-size:13px;}
    .hero-actions{margin-top:22px;display:flex;gap:12px;flex-wrap:wrap;}
    .hero-button{display:inline-flex;align-items:center;gap:8px;background:#fff;color:#111827;text-decoration:none;border-radius:999px;padding:11px 16px;font-weight:800;border:1px solid rgba(255,255,255,.25);cursor:pointer;font-family:inherit;font-size:14px;}
    .hero-button.gold{background:var(--accent);color:#111827;}
    .action-button{cursor:pointer;display:inline-block;background:#111827;color:#fff;border:1px solid #111827;border-radius:999px;padding:11px 16px;font-weight:700;text-decoration:none;font-size:14px;}
    .action-button.secondary{background:#fff;color:#111827;}
    .status-pill{display:inline-flex;align-items:center;gap:6px;font-size:12.5px;font-weight:700;padding:5px 12px;border-radius:999px;margin-left:10px;vertical-align:middle;}
    /* Solide, ondoorzichtige achtergrond i.p.v. een transparante tint: dat
       laatste oogde op het donkere kopblok als een bijna onleesbare donkere
       vlek i.p.v. een duidelijk zichtbaar "betaald"-label. */
    .status-pill.betaald{background:#1f9d5c;color:#ffffff;}
    .status-pill.open{background:var(--accent);color:#171308;}
    .betaal-info.betaald{background:#eafbf1;border-color:#bbe8cc;}
    .betaal-info.betaald strong{color:#167a44;}
    /* Print/PDF: compacter dan het scherm, met als doel dat een factuur met
       een normaal aantal prijsregels (tot een stuk of 5-6) op precies één
       A4-pagina past — geen los tweede blad voor alleen de laatste regel of
       de betaalgegevens. */
    @page{size:A4;margin:10mm;}
    @media print{
      /* Zonder dit laten browsers standaard alle achtergrondkleuren en
         verlopen weg bij printen/"Opslaan als PDF" (het donkere kopblok, de
         gouden rand, het donkere prijsblok) — de factuur oogt dan grauw en
         vlak i.p.v. zoals op het scherm. */
      *{-webkit-print-color-adjust:exact !important;print-color-adjust:exact !important;color-adjust:exact !important;}
      body{background:#fff;font-size:11.5px;}
      .page{box-shadow:none;margin:0;border-radius:0;max-width:none}
      .hero{border-radius:0;padding:12px 24px 10px;}
      .hero-actions{display:none !important}
      /* Op een smal scherm (bv. printen vanaf de telefoon) staat het logo
         door de mobiele stijl hieronder normaal ónder de titel — dat kost
         een extra regel hoogte die een factuur net over 1 pagina heen kan
         duwen. Bij printen altijd naast elkaar, ongeacht schermbreedte. */
      .topbar{flex-direction:row !important;align-items:center !important;}
      /* box-shadow niet ook resetten voor print zorgde voor een grijs
         "geestbeeld"-vak rond het logo in sommige PDF-viewers (bv. macOS
         Preview) — die renderen de vervaagde schaduw van deze pil als een
         effen grijs vlak i.p.v. een subtiele schaduw. */
      .logo{width:170px;max-height:42px;padding:5px;box-shadow:none;}
      .doc-title{font-size:18px;margin-bottom:2px;}
      .subtitle{font-size:10.5px;}
      .status-pill{font-size:10px;padding:3px 8px;}
      .content{padding:12px 26px 16px;}
      .content>p{margin:3px 0;font-size:11px;}
      .meta-grid{gap:8px;margin-top:0;margin-bottom:10px;}
      .meta-card{padding:8px 10px;}
      .meta-card h3{font-size:9.5px;margin-bottom:3px;}
      .meta-card p{margin:1px 0;font-size:10.5px;}
      .project-card{padding:8px 10px;margin:6px 0 10px;}
      .werkzaamheden-card{padding:8px 10px;margin:0 0 10px;break-inside:avoid;}
      .werkzaamheden-card h3{font-size:9.5px;margin-bottom:4px;}
      .werkzaamheden-card p,.werkzaamheden-card li,.werkzaamheden-card td{font-size:10.5px;margin-bottom:4px;}
      .werkzaamheden-card th{font-size:9px;}
      .werkzaamheden-card td{padding:4px 8px 4px 0;}
      .price-box{margin:10px 0;padding:12px 14px;break-inside:avoid;}
      .price-box .price-line{padding:5px 0;}
      .price-box .price-line-label,.price-box .price-line-amount{font-size:11px;}
      .price-box .price-line-btw{font-size:9.5px;}
      .price-box .price-total-row{font-size:10.5px;}
      .price-box .price-total-final{font-size:14px;margin-top:5px;padding-top:6px;}
      .betaal-info{padding:8px 10px;margin:0 0 8px;font-size:10.5px;}
      .closing{margin-top:6px;font-size:10.5px;}
      .footer-note{padding-top:6px;margin-top:8px;font-size:9.5px;}
    }
    @media(max-width:720px){.page{margin:0;border-radius:0}.hero,.content{padding-left:22px;padding-right:22px}.topbar{flex-direction:column}.meta-grid{grid-template-columns:1fr}.doc-title{font-size:28px}}
  </style>
</head>
<body>
<div class="page">
<header class="hero"><div class="topbar"><div>
<h1 class="doc-title">{{DOC_TITEL}} {{FACTUURNUMMER}}</h1>
<p class="subtitle">{{BEDRIJFSNAAM}}{{STATUS_PILL}}</p>
</div>
{{LOGO_BLOCK}}
</div><div class="hero-actions">
  <button class="hero-button" type="button" onclick="window.print()">Factuur printen / als PDF opslaan</button>
</div></header>
<main class="content">
<div class="meta-grid">
<div class="meta-card">
<h3>Van:</h3>
<p><strong>{{BEDRIJFSNAAM}}</strong></p>
<p>{{BEDRIJF_ADRES}}</p>
<p>{{BEDRIJF_POSTCODE_PLAATS}}</p>
<p>KvK: {{BEDRIJF_KVK}}</p>
<p>Btw-nummer: {{BEDRIJF_BTW}}</p>
</div>
<div class="meta-card">
<h3>Aan:</h3>
<p>{{KLANTNAAM}}</p>
<p>{{ADRES}}</p>
<p>{{POSTCODE_PLAATS}}</p>
</div>
</div>
<p><strong>Factuurnummer: {{FACTUURNUMMER}}</strong></p>
<p><strong>Factuurdatum: {{DATUM_FACTUUR}}</strong></p>
{{VERVALDATUM_REGEL_HTML}}
{{CREDIT_REFERENTIE_HTML}}
{{REFERENTIE_HTML}}
{{WERKZAAMHEDEN_HTML}}
<section class="price-box">
{{PRIJS_SECTIE_HTML}}
</section>
{{BETAALINFO_HTML}}
<p class="closing">Voor deze factuur gelden de algemene voorwaarden van {{BEDRIJFSNAAM}}.</p>
<div class="footer-note">
<strong>{{BEDRIJFSNAAM}}</strong><br>
{{BEDRIJF_ADRES}}, {{BEDRIJF_POSTCODE_PLAATS}}<br>
KvK: {{BEDRIJF_KVK}} &middot; Btw-nummer: {{BEDRIJF_BTW}}<br>
E-mail: Info@rjbouwgroep.nl
</div>
</main>
</div>
</body></html>`;

// fields: klantnaam, adres, postcodePlaats, factuurNummer, datumFactuur,
// vervaldatum, offerteNummer, projectTitel, prijsregels, factuurpartij
// ('rola' of 'jl'), status ('Open'/'Betaald'), optioneel betaaldOp (NL-
// datumtekst, getoond in de betaalbevestiging als status 'Betaald' is),
// optioneel werkzaamhedenHtml (al kant-en-klare HTML, NIET escapen — zie
// meerwerk-ai.js — getoond als los blok boven de prijstabel, bv. bij een
// meerwerkfactuur). Voor een creditfactuur ook: isCreditfactuur (bool),
// creditVoorNummer/creditVoorDatum (van de gecrediteerde factuur) en
// optioneel creditReden. Optioneel opdrachtnemer (fase 0 stap 7): een
// bedrijf dat niet RJ Bouwgroep is geeft hier zijn eigen
// {naam, adres, postcodePlaats, kvk, btwNummer, iban} mee (uit het eigen
// bedrijfsprofiel) — dat overschrijft dan de interne Rola/JL-opzoeking
// hieronder. RJ Bouwgroep zelf geeft dit nooit mee en blijft dus het
// bestaande factuurpartij/BEDRIJVEN-systeem gebruiken.
// Logo in de kop: dit is het logo van de SaaS-tenant (het bedrijf dat het
// platform gebruikt — zie bedrijven.logo_url), NIET van de factuurpartij
// (bedrijf/bedrijfVoor hieronder, Rola/JL). Zonder logo_url valt dit terug
// op de tenant-naam als tekst, nooit op de factuurpartij-naam.
function logoBlockHtml(tenantNaam, logoUrl) {
  return logoUrl
    ? `<img class="logo" src="${escHtml(logoUrl)}" alt="${escHtml(tenantNaam)} logo">`
    : `<div class="logo" style="display:flex;align-items:center;justify-content:center;font-weight:800;font-size:22px;color:#111827;">${escHtml(tenantNaam)}</div>`;
}

function fillFactuurTemplate(fields) {
  const bedrijf = fields.opdrachtnemer || bedrijfVoor(fields.factuurpartij);
  const tenantNaam = fields.bedrijfsnaam || bedrijf.naam;
  const referentieHtml = (fields.offerteNummer || fields.projectTitel)
    ? '<div class="project-card"><strong>' +
        (fields.projectTitel ? 'Project: ' + escHtml(fields.projectTitel) : 'Referentie') +
        (fields.offerteNummer ? ' (offerte ' + escHtml(fields.offerteNummer) + ')' : '') +
        '</strong></div>'
    : '';
  const werkzaamhedenHtml = fields.werkzaamhedenHtml
    ? '<div class="werkzaamheden-card"><h3>Uitgevoerde werkzaamheden</h3>' + fields.werkzaamhedenHtml + '</div>'
    : '';
  const statusPillHtml = fields.status === 'Betaald'
    ? ' <span class="status-pill betaald">&#10003; Betaald</span>'
    : '';

  const isCredit = !!fields.isCreditfactuur;
  const docTitel = isCredit ? 'CREDITFACTUUR' : 'FACTUUR';

  // Een creditfactuur kent geen betaaltermijn, dus geen vervaldatum-regel.
  const vervaldatumRegelHtml = (!isCredit && fields.vervaldatum)
    ? `<p><strong>Vervaldatum: ${escHtml(fields.vervaldatum)}</strong></p>`
    : '';

  const creditReferentieHtml = isCredit
    ? '<div class="project-card"><strong>Dit is een creditfactuur op factuur ' +
        escHtml(fields.creditVoorNummer || '') +
        (fields.creditVoorDatum ? ' d.d. ' + escHtml(fields.creditVoorDatum) : '') +
        '.</strong>' +
        (fields.creditReden ? '<br>Reden: ' + escHtml(fields.creditReden) : '') +
        '</div>'
    : '';

  // Bij een gewone factuur de vaste betaalinstructie met IBAN/vervaldatum;
  // bij een creditfactuur is er niets om over te maken — dat bedrag wordt
  // verrekend of terugbetaald, dus een ander, neutraal blokje.
  // Staat er boven dit blok al een "Betaal nu"-knop (online betalen via
  // iDEAL, zie magOnlineBetalen in factuur-publiek.js), dan is overmaken het
  // alternatief i.p.v. de instructie — anders (bv. Rola, nog geen eigen
  // Mollie-koppeling) is overmaken nog de enige optie en blijft de tekst
  // gewoon de instructie zelf.
  const betaalgegevensTekst = fields.magOnlineBetalen
    ? `Liever handmatig overmaken dan via iDEAL? Gebruik dan onderstaande gegevens: rekeningnummer <strong>${escHtml(bedrijf.iban)}</strong> t.n.v. ${escHtml(bedrijf.naam)}, onder vermelding van factuurnummer <strong>${escHtml(fields.factuurNummer)}</strong>${fields.vervaldatum ? `, uiterlijk op ${escHtml(fields.vervaldatum)}` : ''}.`
    : `Gelieve het totaalbedrag over te maken op <strong>${escHtml(bedrijf.iban)}</strong> t.n.v. ${escHtml(bedrijf.naam)}, onder vermelding van factuurnummer <strong>${escHtml(fields.factuurNummer)}</strong>${fields.vervaldatum ? `, uiterlijk op ${escHtml(fields.vervaldatum)}` : ''}.`;

  // Eenmaal betaald hoeft niemand meer te weten waarnaar over te maken —
  // de IBAN/betaalinstructie vervangen door een duidelijke bevestiging
  // i.p.v. verouderde betaalgegevens te blijven tonen.
  const betaalinfoHtml = (!isCredit && fields.status === 'Betaald')
    ? '<div class="betaal-info betaald"><p style="margin:0;"><strong>&#10003; Deze factuur is betaald</strong>' +
        (fields.betaaldOp ? ` op ${escHtml(fields.betaaldOp)}` : '') +
        '. Bedankt voor uw betaling!</p></div>'
    : isCredit
      ? '<div class="betaal-info"><p style="margin:0;"><strong>Dit bedrag wordt verrekend</strong> met openstaande facturen, of anders met u afgestemd.</p></div>'
      : '<div class="betaal-info">' +
          '<p style="margin:0 0 6px;"><strong>Betaalgegevens</strong></p>' +
          `<p style="margin:0;">${betaalgegevensTekst}</p>` +
        '</div>';

  return TEMPLATE
    .replace(/{{KLANTNAAM}}/g, escHtml(fields.klantnaam))
    .replace(/{{ADRES}}/g, escHtml(fields.adres))
    .replace(/{{POSTCODE_PLAATS}}/g, escHtml(fields.postcodePlaats))
    .replace(/{{FACTUURNUMMER}}/g, escHtml(fields.factuurNummer))
    .replace(/{{DATUM_FACTUUR}}/g, escHtml(fields.datumFactuur))
    .replace(/{{DOC_TITEL}}/g, docTitel)
    .replace(/{{BEDRIJFSNAAM}}/g, escHtml(bedrijf.naam))
    .replace(/{{BEDRIJF_ADRES}}/g, escHtml(bedrijf.adres))
    .replace(/{{BEDRIJF_POSTCODE_PLAATS}}/g, escHtml(bedrijf.postcodePlaats))
    .replace(/{{BEDRIJF_KVK}}/g, escHtml(bedrijf.kvk))
    .replace(/{{BEDRIJF_BTW}}/g, escHtml(bedrijf.btwNummer))
    .replace(/{{BEDRIJF_IBAN}}/g, escHtml(bedrijf.iban))
    .replace(/{{LOGO_BLOCK}}/g, logoBlockHtml(tenantNaam, fields.logoUrl))
    .replace(/{{ACCENT_KLEUR}}/g, resolveAccentKleur(fields.accentKleur))
    .replace(/{{ACCENT_KLEUR_LICHT}}/g, resolveAccentKleurLicht(fields.accentKleur))
    .replace(/{{LETTERTYPE}}/g, fontFamilyVoor(fields.lettertype))
    .replace('{{STATUS_PILL}}', statusPillHtml)
    .replace('{{VERVALDATUM_REGEL_HTML}}', vervaldatumRegelHtml)
    .replace('{{CREDIT_REFERENTIE_HTML}}', creditReferentieHtml)
    .replace('{{REFERENTIE_HTML}}', referentieHtml)
    .replace('{{WERKZAAMHEDEN_HTML}}', werkzaamhedenHtml)
    .replace('{{PRIJS_SECTIE_HTML}}', bouwPrijsSectieHtml(fields.prijsregels))
    .replace('{{BETAALINFO_HTML}}', betaalinfoHtml);
}

module.exports = { fillFactuurTemplate, BEDRIJVEN, bedrijfVoor };
