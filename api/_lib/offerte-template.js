// Het vaste offerte-sjabloon van RJ Bouwgroep (dezelfde HTML/CSS/JS-structuur
// die al gebruikt wordt voor elke handmatig opgestelde offerte). Bevat
// {{PLACEHOLDER}}-tokens die door offerte-genereren.js worden ingevuld:
// simpele velden via een rechtstreekse tekstvervanging, INTRODUCTIE_HTML en
// WERKZAAMHEDEN_HTML via de door Claude gestructureerde hoofdstukken.
//
// NIET WIJZIGEN (zelfde regel als in het sjabloon zelf): HTML-structuur, CSS
// en JavaScript, huisstijl/logo, algemene voorwaarden, akkoord-/PDF-functies.

const TEMPLATE = `<!--
============================================================
RJ BOUWGROEP HTML-OFFERTE MASTER
Versie: V25.0
Status: DEFINITIEF MASTERBESTAND
Geldigheid offerte: 14 dagen na offertedatum

AI-CONTRACT — VERPLICHT
NIET WIJZIGEN:
- HTML-structuur, CSS en JavaScript
- Huisstijl, logo en responsive werking
- Algemene voorwaarden
- Akkoordsectie en e-mailfunctie
- PDF-/printfuncties

ALLEEN WIJZIGEN:
- Klant- en projectgegevens
- Offertenummer en offertedatum
- Introductietekst en werkzaamheden
- Inclusief / exclusief / stelposten
- Prijzen en projectspecifieke inhoud

De volledige offerte moet als één zelfstandig HTML-bestand worden opgeleverd.
============================================================
-->
<!doctype html>
<html lang="nl">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Offerte {{KLANTNAAM}} {{OFFERTENUMMER}}</title>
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
    .intro{font-size:15px;margin:0 0 22px;}
    .section{border:1px solid var(--line);border-radius:16px;margin:18px 0;background:var(--card);overflow:hidden;break-inside:avoid;}
    .section h2{margin:0;padding:16px 20px;background:#f3f4f6;border-bottom:1px solid var(--line);font-size:20px;color:#111827;}
    .section-body{padding:18px 22px;}
    .section-body p{margin:0 0 12px;}
    .subheading{font-weight:700;color:#202938;margin:18px 0 9px;font-size:15px;border-bottom:1px dashed var(--line);padding-bottom:4px;}
    ul{margin:8px 0 14px 0;padding:0;list-style:none;}
    li{position:relative;margin:6px 0;padding-left:22px;}
    li:before{content:"";position:absolute;left:0;top:.65em;width:7px;height:7px;border-radius:50%;background:var(--accent);}
    .price-box{margin:28px 0;border-radius:18px;background:linear-gradient(135deg,#111827,#2c3444);color:#fff;padding:24px 28px;border:1px solid #111827;}
    .price-box .price-lines{display:flex;flex-direction:column;}
    .price-box .price-line{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:baseline;gap:4px 16px;padding:10px 0;border-bottom:1px solid rgba(255,255,255,.14);}
    .price-box .price-line:first-child{padding-top:0;}
    .price-box .price-line-label{flex:1;min-width:140px;font-size:14px;color:#fff;}
    .price-box .price-line-btw{font-size:12px;color:#aab0bd;white-space:nowrap;}
    .price-box .price-line-amount{font-size:14px;font-weight:600;white-space:nowrap;}
    .price-box .price-totals{display:flex;flex-direction:column;gap:6px;margin-top:16px;}
    .price-box .price-total-row{display:flex;justify-content:space-between;font-size:13.5px;color:#d6dae1;}
    .price-box .price-total-final{font-size:19px;font-weight:700;color:#fff;margin-top:8px;padding-top:12px;border-top:1px solid rgba(255,255,255,.25);}
    .price-box .price-empty{font-size:14px;color:#e6e8ee;}
    .button{display:inline-block;margin:10px 0 14px;background:#111827;color:#fff;text-decoration:none;font-weight:700;border-radius:999px;padding:11px 18px;border:1px solid #111827;box-shadow:0 8px 16px rgba(17,24,39,.14);}
    .button:hover{background:#2b3343;}
    .closing{margin-top:24px;color:#303847;}
    .sign-grid{display:grid;grid-template-columns:1fr 1fr;gap:28px;margin-top:24px;}
    .sign-card{border:1px solid var(--line);border-radius:14px;padding:18px;background:#fafafa;min-height:160px;}
    .line{border-bottom:1px solid #9aa1ad;height:28px;margin:8px 0 16px;}
    .footer-note{border-top:1px solid var(--line);padding-top:14px;margin-top:24px;color:var(--muted);font-size:13px;}

    .digital-accept{border:1px solid var(--line);border-radius:18px;background:#fbfcfd;padding:22px;margin:26px 0;break-inside:avoid;}
    .digital-accept h3{margin:0 0 10px;font-size:20px;color:#111827;}
    .digital-accept .help{color:var(--muted);font-size:13px;margin:0 0 18px;}
    .form-grid{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin:14px 0;}
    .field label{display:block;font-weight:700;font-size:13px;color:#202938;margin:0 0 6px;}
    .field input{width:100%;border:1px solid var(--line);border-radius:10px;padding:11px 12px;font-size:14px;background:#fff;}
    .agree-row{display:flex;gap:10px;align-items:flex-start;margin:14px 0;color:#303847;}
    .agree-row input{margin-top:3px;}
    .signature-pad-wrap{background:#fff;border:1px solid var(--line);border-radius:14px;padding:12px;margin:12px 0;}
    #signaturePad{width:100%;height:180px;border:1px dashed #a6adba;border-radius:10px;background:#fff;touch-action:none;display:block;}
    .sig-actions{display:flex;flex-wrap:wrap;gap:10px;margin-top:12px;}
    .action-button{cursor:pointer;display:inline-block;background:#111827;color:#fff;border:1px solid #111827;border-radius:999px;padding:11px 16px;font-weight:700;text-decoration:none;font-size:14px;}
    .action-button.secondary{background:#fff;color:#111827;}
    .action-button.gold{background:var(--accent);border-color:var(--accent);color:#111827;}
    .sig-preview{display:none;margin-top:12px;padding:12px;border-radius:12px;background:#fff8e1;border:1px solid #f1e2b8;font-size:13px;color:#303847;}


    .view-page.hidden{display:none;}
    a.hero-button, a.action-button{display:inline-flex;align-items:center;justify-content:center;text-decoration:none;}
    .view-page.hidden{display:none !important;}

    .terms-top-actions{margin-top:22px;display:flex;gap:12px;flex-wrap:wrap;}
    button.hero-button{cursor:pointer;font-family:inherit;font-size:14px;}
    .hero-actions{margin-top:22px;display:flex;gap:12px;flex-wrap:wrap}.hero-button{display:inline-flex;align-items:center;gap:8px;background:#fff;color:#111827;text-decoration:none;border-radius:999px;padding:11px 16px;font-weight:800;border:1px solid rgba(255,255,255,.25)}.hero-button.gold{background:var(--accent);color:#111827}.simple-accept{border:2px solid #e5d4b8;background:#fffaf3;border-radius:18px;padding:26px;margin-top:26px}.accept-grid{display:grid;grid-template-columns:1fr 1fr;gap:14px}.field label{font-weight:800;font-size:13px;display:block;margin-bottom:6px}.field input{width:100%;padding:12px;border:1px solid var(--line);border-radius:10px;font:inherit}.agree-row{display:flex;gap:10px;align-items:flex-start;margin:16px 0}.action-row{display:flex;gap:12px;flex-wrap:wrap;margin-top:16px}.action-button{border:0;border-radius:999px;padding:12px 18px;background:#111827;color:#fff;font-weight:800;text-decoration:none;cursor:pointer}.action-button.secondary{background:#fff;color:#111827;border:1px solid var(--line)}.action-button.gold{background:var(--accent);color:#111827}.mail-note{font-size:12px;color:var(--muted);margin-top:10px}.old-signature{display:none!important}

    .terms-embedded{scroll-margin-top:24px;background:#fffaf3;border-color:#eadbbd;}
    .terms-intro{color:var(--muted);margin-top:0;}
    .terms-content{background:#fff;border:1px solid var(--line);border-radius:18px;padding:24px;max-height:none;overflow:visible;}
    .terms-content .card{box-shadow:none;border:0;padding:0;background:transparent;margin:0;}
    .terms-content h1{font-size:24px;margin:0 0 18px;color:var(--ink);}
    .terms-content h2{font-size:18px;margin:22px 0 8px;color:var(--ink);border-bottom:1px solid var(--line);padding-bottom:6px;}
    .terms-content p{margin:0 0 10px;color:var(--ink);font-size:13px;}
    .terms-content .spacer{height:8px;}
    @media(max-width:640px){.terms-content{padding:16px}.terms-content h1{font-size:20px}.terms-content h2{font-size:16px}.action-row{flex-direction:column}.action-button{width:100%;text-align:center}.hero-actions{flex-direction:column}.hero-button{width:100%;justify-content:center}}


    /* Mobielvriendelijke pagina's/knoppen: werkt zonder afhankelijkheid van complexe JavaScript navigatie */
    .terms-overlay,.pdf-overlay{display:none;position:fixed;inset:0;z-index:9999;background:#e9ebef;overflow:auto;-webkit-overflow-scrolling:touch;padding:0 12px 32px;}
    .terms-overlay:target,.pdf-overlay:target{display:block;}
    .page-anchor{position:absolute;top:0;left:0;width:1px;height:1px;overflow:hidden;}
    a.action-button,a.hero-button{touch-action:manipulation;-webkit-tap-highlight-color:rgba(200,162,74,.25);}
    .pdf-help{background:#fffaf3;border:1px solid #e5d4b8;border-radius:16px;padding:22px;margin-top:18px;}
    .pdf-help ol{margin:10px 0 0 20px;line-height:1.7;}
    @supports (-webkit-touch-callout: none){.action-button,.hero-button{min-height:46px;}}

    @media print{*{-webkit-print-color-adjust:exact !important;print-color-adjust:exact !important;color-adjust:exact !important;}body{background:#fff}.page{box-shadow:none;margin:0;border-radius:0;max-width:none}.hero{border-radius:0}.section{break-inside:avoid}.button{border:1px solid #111827;color:#111827;background:#fff}.content{padding:28px}.price-box{break-inside:avoid}}
    @media(max-width:720px){.page{margin:0;border-radius:0}.hero,.content{padding-left:22px;padding-right:22px}.topbar{flex-direction:column}.meta-grid,.sign-grid{grid-template-columns:1fr}.doc-title{font-size:28px}}

.action-button.disabled{opacity:.55; cursor:not-allowed; filter:grayscale(.15);}

    .agree-check{width:auto !important;margin:14px 8px 0 0;transform:scale(1.15);}
    .condition-warning{margin:12px 0 0;color:#9a3412;background:#fff7ed;border:1px solid #fed7aa;border-radius:12px;padding:12px 14px;font-weight:700;}
    .mail-approval{display:inline-flex !important;}
    .mail-enabled{display:none !important;}
    .mail-disabled{display:inline-flex !important;}
    .simple-accept:has(#clientAgree:checked) .mail-enabled{display:inline-flex !important;}
    .simple-accept:has(#clientAgree:checked) .mail-disabled{display:none !important;}
    .simple-accept.agreement-checked .mail-enabled{display:inline-flex !important;}
    .simple-accept.agreement-checked .mail-disabled{display:none !important;}
    .action-button.disabled,.btn.disabled{opacity:.55; cursor:not-allowed; filter:grayscale(.15);}


    /* V25: vaste actieknoppen, print/PDF en mobiele optimalisatie */
    button.hero-button{appearance:none;-webkit-appearance:none;cursor:pointer;font-family:inherit;font-size:14px;}
    @page{size:A4;margin:12mm;}
    @media print{
      .hero-actions,.action-row,.terms-overlay,.pdf-overlay,.condition-warning{display:none !important;}
      body{background:#fff !important;-webkit-print-color-adjust:exact;print-color-adjust:exact;}
      .page{box-shadow:none !important;margin:0 !important;border-radius:0 !important;max-width:none !important;overflow:visible !important;}
      .hero{break-inside:avoid !important;page-break-inside:avoid !important;overflow:visible !important;}
      .topbar{display:flex !important;align-items:flex-start !important;justify-content:space-between !important;gap:12mm !important;width:100% !important;}
      .topbar>div{min-width:0 !important;flex:1 1 auto !important;}
      /* box-shadow niet ook resetten voor print zorgde voor een grijs
         "geestbeeld"-vak rond het logo in sommige PDF-viewers (bv. macOS
         Preview) — die renderen de vervaagde schaduw van deze pil als een
         effen grijs vlak i.p.v. een subtiele schaduw. */
      .logo{display:block !important;flex:0 1 52% !important;width:auto !important;max-width:52% !important;height:auto !important;max-height:32mm !important;object-fit:contain !important;object-position:center !important;box-shadow:none !important;}
      .section,.price-box{break-inside:avoid;page-break-inside:avoid;}
      a[href]:after{content:"" !important;}
    }


    .hero-actions.hero-actions-grid{
      display:grid;
      grid-template-columns:minmax(0,1fr) minmax(0,1fr);
      gap:12px;
      width:100%;
    }
    .hero-actions.hero-actions-grid > .hero-button{
      width:100%;
      min-width:0;
      min-height:44px;
      margin:0;
      justify-content:center;
      text-align:center;
    }
    @media(max-width:640px){
      .hero-actions.hero-actions-grid{
        grid-template-columns:minmax(0,1fr) minmax(0,1fr);
        gap:10px;
      }
    }

</style>
</head>
<body data-quote-number="{{OFFERTENUMMER}}" data-project-name="{{KLANTNAAM}}">
<div id="offerte" class="page-anchor"></div>
<div id="offerte-anchor"></div>
<div id="quotePage" class="view-page" data-page="offerte">
<div class="page">

<header class="hero"><div class="topbar"><div>
<h1 class="doc-title">OFFERTE {{OFFERTENUMMER}}</h1>
<p class="subtitle">{{BEDRIJFSNAAM}}</p>
</div>
{{LOGO_BLOCK}}
</div><div class="hero-actions hero-actions-grid">
  <a class="hero-button" href="#voorwaarden">Algemene voorwaarden</a>
  <a class="hero-button" href="#pdf-hulp">Opslaan als PDF</a>
  <button class="hero-button" type="button" onclick="rolaPrintOffer()">Offerte printen</button>
  {{WEBSITE_BUTTON}}
</div></header>
<main class="content">
<div class="meta-grid">
<div class="meta-card">
<h3>Opdrachtgever:</h3>
<p>{{KLANTNAAM}}</p>
<p>{{ADRES}}</p>
<p>{{POSTCODE_PLAATS}}</p>
</div>
<div class="meta-card">
<h3>Opdrachtnemer:</h3>
<p>{{BEDRIJFSNAAM}}</p>
<p>{{BEDRIJF_ADRES}}</p>
<p>{{BEDRIJF_POSTCODE_PLAATS}}</p>
</div>
</div>
<p><strong>Datum offerte: {{DATUM_OFFERTE}}</strong></p>
<p><strong>Offertenummer: {{OFFERTENUMMER}}</strong></p>
<div class="project-card"><strong>Project: {{PROJECT_TITEL}}</strong></div>
<!-- START AANPASBARE INTRODUCTIE -->
{{INTRODUCTIE_HTML}}
<!-- EINDE AANPASBARE INTRODUCTIE -->
<!-- START AANPASBARE WERKZAAMHEDEN -->
{{WERKZAAMHEDEN_HTML}}
<!-- EINDE AANPASBARE WERKZAAMHEDEN -->
<section class="price-box">
<!-- START AANPASBARE PRIJS -->
{{PRIJS_SECTIE_HTML}}
<!-- EINDE AANPASBARE PRIJS -->
</section>
<p class="closing">Offerte / werkopname onder voorbehoud van typefouten.</p>
<p class="closing">Offerte geldig gedurende 14 dagen na offertedatum.</p>
<p class="closing">Voor deze offerte gelden de algemene voorwaarden van {{BEDRIJFSNAAM}}.</p>

<div class="footer-note"><!-- FOOTER_START -->
<strong>RJ Bouwgroep</strong><br>
Samenwerking tussen:<br><br>
<strong>Rola Timmerwerken</strong><br>
KvK: 17150996<br>
BTW-nummer: NL001689673B94<br><br>
<strong>JL Allround Timmerwerken</strong><br>
KvK: 64281493<br>
BTW-nummer: NL002232726B59<br><br>
E-mail: Info@rjbouwgroep.nl
<!-- FOOTER_END --></div>
</main></div>
</div>
<div id="voorwaarden-anchor"></div>
<div id="voorwaarden" class="terms-overlay" data-page="voorwaarden">
  <div class="page">
    <header class="hero">
      <div class="topbar">
        <div>
          <h1 class="doc-title">ALGEMENE VOORWAARDEN</h1>
          <p class="subtitle">{{BEDRIJFSNAAM}}</p>
        </div>
        {{LOGO_BLOCK}}
      </div>
      <div class="terms-top-actions">
        <a class="hero-button gold" href="#offerte">Terug naar offerte</a>
      </div>
    </header>
    <main class="content">
      <section class="section terms-embedded" id="algemene-voorwaarden">
        <h2>Algemene voorwaarden</h2>
        <p class="terms-intro">Onderstaand staan de algemene voorwaarden behorende bij deze offerte.</p>
        <div class="terms-content">

    <section class="card"><div class="spacer"></div><!-- VOORWAARDEN_START --><h1>Algemene voorwaarden van RJ Bouwgroep</h1><p>Algemene voorwaarden van RJ Bouwgroep: is een platform c.q. samenwerkingsverband tussen twee zelfstandige eenmanszaken, te weten Rola Timmerwerken en JL Allround Timmerwerken</p><div class="spacer"></div><h2>Artikel 1 Toepasselijkheid en begripsbepalingen</h2><p>1. Deze voorwaarden zijn van toepassing op alle aanbiedingen en op alle overeenkomsten van koop en verkoop en/of tot het verrichten van werkzaamheden van de opdrachtnemer, gevestigd te Eindhoven, hierna te noemen “RJ Bouwgroep”. ( Onder Opdrachtnemer wordt verstaan de eenmanszaak (Rola Timmerwerken óf JL Allround Timmerwerken) die onder de handelsnaam RJ Bouwgroep de offerte heeft uitgebracht) </p><p>2. De koper cq. opdrachtgever zal in het navolgende worden aangeduid als wederpartij. Indien in het navolgende een bepaling specifiek ziet op de situatie waarin de wederpartij een natuurlijke persoon is die niet handelt in de uitoefening van een beroep of bedrijf, zal deze worden aangeduid als “de consument”. </p><p>3. Onder “schriftelijk” wordt in deze algemene voorwaarden tevens verstaan: Per e-mail of door ondertekening van de offert.. </p><p>4. Onder “annulering” wordt in deze algemene voorwaarden verstaan: het vóór aanvang van de uitvoering van de overeenkomst schriftelijk beëindigen van de overeenkomst door één der partijen. </p><p>5. Onder “opzegging” wordt in deze algemene voorwaarden verstaan: het na aanvang van de uitvoering van de overeenkomst schriftelijk beëindigen van de overeenkomst door één der partijen. </p><p>6. Deze algemene voorwaarden treden in werking zodra de wederpartij de offerte of opdrachtbevestiging (al dan niet digitaal) heeft ondertekend, of per e-mail expliciet akkoord heeft gegeven op de aanbieding waarin naar deze voorwaarden is verwezen. </p><p>7. Deze algemene voorwaarden zijn ook van toepassing op verbintenissen met RJ Bouwgroep voor de uitvoering waarvan door RJ Bouwgroep gebruik is gemaakt van het inhuren van derden. </p><p>8. Indien enige bepaling van deze algemene voorwaarden nietig is c.q. wordt vernietigd, zullen de overige bepalingen van deze algemene voorwaarden volledig van kracht blijven. </p><div class="spacer"></div><h2>Artikel 2 Aanbiedingen</h2><p>1. Alle aanbiedingen van RJ Bouwgroep – in welke vorm ook gedaan – zijn vrijblijvend. </p><p>2. Indien de wederpartij een vrijblijvend aanbod van RJ Bouwgroep aanvaardt, heeft RJ Bouwgroep het recht om binnen vijf werkdagen na ontvangst van die aanvaarding het aanbod te herroepen, waardoor er geen overeenkomst tussen partijen tot stand is gekomen. </p><div class="spacer"></div><h2>Artikel 3 Overeenkomst</h2><p>1. De overeenkomst komt eerst tot stand nadat de opdracht door RJ Bouwgroep is aanvaard. </p><p>2. Mondelinge afspraken binden RJ Bouwgroep eerst nadat deze schriftelijk door RJ Bouwgroep zijn bevestigd, dan wel zodra RJ Bouwgroep met instemming van de wederpartij een aanvang met de uitvoeringshandelingen heeft gemaakt. </p><div class="spacer"></div><h2>Artikel 4 Prijzen</h2><p>1. Alle prijzen luiden, tenzij schriftelijk anders is overeengekomen, exclusief eventueel op de overeenkomst vallende belastingen, waaronder begrepen BTW en eventuele kosten. </p><p>2. Indien tussen de datum van het sluiten van de overeenkomst en de uitvoering van de overeenkomst de kostprijs van de bestelde zaken c.q. de gebruikte materialen stijgt en/of door de overheid en/of vakorganisaties wijzigingen worden gebracht in lonen, arbeidsvoorwaarden of sociale verzekeringen e.d., is RJ Bouwgroep gerechtigd om deze verhogingen aan wederpartij door te berekenen. </p><p>3. Voor de met consument gesloten overeenkomst geldt, dat prijsverhogingen 3 maanden na totstandkoming van de overeenkomst mogen worden doorberekend c.q. in rekening gebracht. Bij prijsverhogingen binnen een kortere termijn dan 3 maanden, is de consument bevoegd de overeenkomst te ontbinden. </p><div class="spacer"></div><h2>Artikel 5 Inschakeling derden</h2><p>Indien en voor zover een goede uitvoering van de overeenkomst dit vereist, is RJ Bouwgroep gerechtigd werkzaamheden c.q. leveringen door derden te laten verrichten. </p><div class="spacer"></div><h2>Artikel 6 Regiewerk</h2><p>Indien RJ Bouwgroep een opdracht tot uitvoering van werkzaamheden, al dan niet onder bijleveren van materialen, van de wederpartij op regiebasis heeft aanvaard, dan is de administratie van RJ Bouwgroep bepalend voor het aantal gewerkte uren en verwerkte materialen. </p><div class="spacer"></div><h2>Artikel 7 Verplichtingen van wederpartij</h2><p>1. De wederpartij is verplicht: </p><p>a. de uitvoering van de werkzaamheden mogelijk te maken tijdens de normale werkuren van RJ Bouwgroep en onder de condities die voldoen aan de wettelijke veiligheidseisen en andere overheidsvoorschriften; </p><p>b. water en energie kosteloos beschikbaar te stellen aan RJ Bouwgroep; </p><p>2. De wederpartij dient er voor zorg te dragen dat, niet tot RJ Bouwgroep behorende, werkzaamheden van derden en/of leveringen tijdig worden verricht, zodat deze de uitvoering van de werkzaamheden van RJ Bouwgroep niet vertragen. Indien er een vertraging ontstaat die te wijten is aan de wederpartij (of doordat niet door RJ Bouwgroep behorende werkzaamheden/en of leveringen tijdig worden verricht) dan is RJ Bouwgroep gerechtigd de hiermee samenhangende kosten en/of wachtdagen/wachturen bij de wederpartij in rekening te brengen. </p><div class="spacer"></div><h2>Artikel 8 Meerwerk</h2><p>1. RJ Bouwgroep is gerechtigd meerwerk in rekening te brengen. </p><p>2. Onder “meerwerk” wordt verstaan de uitvoering van werk en/of de levering van zaken voor zover dit uitgaat boven de bij overeenkomst overeengekomen hoeveelheden arbeidsuren, zaken en opslagen, een en ander voor zover dit meerwerk het gevolg is van: - het schriftelijk of mondeling verzoek van of namens de wederpartij tot wijziging (of aanvulling) van de oorspronkelijke overeenkomst; - omstandigheden die voor RJ Bouwgroep bij het aangaan van de overeenkomst in redelijkheid niet te waren te voorzien zoals maar niet uitsluitend: </p><p>• De omstandigheid dat de wederpartij aan RJ Bouwgroep bij het aangaan van de overeenkomst niet alle relevante gegevens heeft verstrekt; </p><p>• Gewijzigde overheidsvoorschriften. </p><p>3. RJ Bouwgroep zal de wederpartij tijdig wijzen op een uit een meerwerk voortvloeiende prijswijziging, tenzij de wederpartij de prijswijziging uit zichzelf had moeten begrijpen. </p><div class="spacer"></div><h2>Artikel 9 Levering en uitvoering van de prestatie</h2><p>1. Opgegeven termijnen waarbinnen de werkzaamheden moeten zijn verricht en/of de zaken moeten zijn geleverd, kunnen nimmer worden beschouwd als fatale termijn, tenzij partijen uitdrukkelijk schriftelijk anders zijn overeengekomen. Indien RJ Bouwgroep zijn verplichtingen uit de overeenkomst niet c.q. niet tijdig nakomt, dient hij derhalve schriftelijk in gebreke te worden gesteld. </p><p>2. Bij levering in gedeelten wordt elke (oplevering) c.q. fase als een afzonderlijke transactie beschouwd en kan door RJ Bouwgroep per transactie worden gefactureerd. </p><p>3. Het risico betreffende de geleverde zaken gaat over op de wederpartij op het moment van levering. </p><div class="spacer"></div><h2>Artikel 10 Betaling</h2><p>1. Betaling dient steeds te geschieden op de factuurdatum, tenzij een andere betalingstermijn is overeengekomen. RJ Bouwgroep is gerechtigd om periodiek te factureren. </p><p>2. RJ Bouwgroep is gerechtigd om aan wederpartij voor aanvang van de werkzaamheden een voorschot in rekening te brengen van 10 % van de totale hoofdsom. Zolang een aan de wederpartij in rekening gebrachte voorschot niet is betaald, is RJ Bouwgroep gerechtigd om zijn werkzaamheden op te schorten totdat volledige betaling van deze factuur heeft plaatsgevonden. De wederpartij is niet gerechtigd de betaling op te schorten of te verrekenen. </p><p>3. RJ Bouwgroep RJ Bouwgroep is gerechtigd om op de startdatum van de werkzaamheden 10 % van de totale hoofdsom van het overeengekomen werk in rekening te brengen. Zolang een aan de wederpartij in rekening gebrachte factuur niet is betaald, is RJ Bouwgroep gerechtigd om zijn werkzaamheden op te schorten totdat volledige betaling van deze factuur heeft plaatsgevonden. De wederpartij is niet gerechtigd de betaling op te schorten of te verrekenen. </p><p>RJ Bouwgroep is gerechtigd om tijdens de werkzaamheden drie maal 25 % van de totale hoofdsom van het overeengekomen werk in rekening te brengen. Zolang een aan de wederpartij in rekening gebrachte factuur niet is betaald, is RJ Bouwgroep gerechtigd om zijn werkzaamheden op te schorten totdat volledige betaling heeft plaatsgevonden. </p><p>De wederpartij is niet gerechtigd de betaling op te schorten of te verrekenen. </p><p>RJ Bouwgroep is gerechtigd om bij de oplevering de laatste 5 % van de totale hoofdsom van het overeengekomen werk in rekening te brengen. </p><p>4. Indien de wederpartij in gebreke blijft in de tijdige betaling van een factuur, dan is de wederpartij van rechtswege in verzuim zonder dat RJ Bouwgroep wederpartij daarvoor in gebreke hoeft te stellen. </p><p>De wederpartij is alsdan de dan geldende wettelijke vertragingsrente verschuldigd aan wederpartij cumulatief te berekenen over de hoofdsom. Gedeelten van een maand worden in deze als volle maanden aangemerkt. </p><p>5. De wederpartij is daarnaast, nadat zij daartoe door RJ Bouwgroep is gemaand, ter zake buitengerechtelijke kosten aan RJ Bouwgroep verschuldigd van 15% van de som van de hoofdsom; </p><p>6. Ter keuze van RJ Bouwgroep kan in voorgaande of daarmee overeenstemmende omstandigheden, zonder nadere ingebrekestelling of rechterlijke tussenkomst, de overeenkomst geheel of gedeeltelijk worden ontbonden, al dan niet gecombineerd met een eis tot schadevergoeding. </p><div class="spacer"></div><h2>Artikel 11 Ontbinding/opschorting/verrekening en tussentijdse opzegging</h2><p>1. De wederpartij (niet zijnde de consument) doet afstand van alle rechten op (al dan niet gedeeltelijke) ontbinding van de overeenkomst ex artikel 6:265 e.v. BW of andere wettelijke bepalingen. </p><p>2. De wederpartij (niet zijnde de consument) doet afstand van alle rechten tot opschorting (uit welke hoofde dan ook) van zijn (betalings)verplichtingen jegens RJ Bouwgroep. </p><p>3. Indien de wederpartij, uit welke hoofde ook, een of meer tegenvorderingen op RJ Bouwgroep heeft, ziet de wederpartij af van het recht op verrekening met betrekking tot deze vorderingen(en). Genoemde afstand van het recht op verrekening geldt eveneens indien de wederpartij surséance van betaling aanvraagt of in staat van faillissement wordt verklaard </p><p>4. Ingeval de wederpartij de overeenkomst opzegt, is hij aan RJ Bouwgroep een door RJ Bouwgroep nader te bepalen vergoeding verschuldigd. De wederpartij is gehouden alle kosten, schaden alsmede nader te bepalingen vergoeding aan RJ Bouwgroep te vergoeden. </p><p>5. Ingeval de wederpartij de overeenkomst annuleert binnen 5 dagen vóór het afgesproken tijdstip van aanvang van werkzaamheden door RJ Bouwgroep, is RJ Bouwgroep gerechtigd om alle reeds door RJ Bouwgroep in het kader van de uitoefening van de overeenkomst gemaakte kosten op de wederpartij te verhalen. </p><div class="spacer"></div><h2>Artikel 12 Intellectuele eigendomsrechten</h2><p>1. De ontwerpen, tekeningen, monsters, modellen en dergelijke, die door of in opdracht van RJ Bouwgroep zijn vervaardigd en het daarop rustende auteursrecht zijn en blijven eigendom van RJ Bouwgroep. </p><p>2. De uitoefening van de in het vorige lid van dit artikel vermelde rechten – openbaarmaking of overdracht van gegevens daaronder begrepen- is zowel tijdens als na afloop van de uitvoering van de overeenkomst uitdrukkelijk en uitsluitend aan RJ Bouwgroep voorbehouden. </p><div class="spacer"></div><h2>Artikel 13 Garanties</h2><p>1. RJ Bouwgroep aanvaardt door de uitvoering van zijn verbintenis geen verdere aansprakelijkheden en geeft geen verdere garanties dan voor zover deze bij het aangaan van de overeenkomst schriftelijk door RJ Bouwgroep zijn toegezegd dan wel voor zover deze uit de wet voortvloeien. </p><p>2. De garantie strekt zicht niet uit tot gebreken ontstaan na overname door derden of gebreken ontstaan door onvoldoende onderhoud van de wederpartij of gebreken ontstaan als gevolg van de door de wederpartij aangebrachte veranderingen. </p><p>3. De hier genoemde garantie geldt voor een periode van 12 maanden na levering/uitvoering, tenzij partijen schriftelijk anders overeengekomen zijn en ziet enkel op de door RJ Bouwgroep geleverde goederen/diensten. </p><div class="spacer"></div><h2>Artikel 14 Aansprakelijkheid</h2><p>1. De aansprakelijkheid voor eventuele schade ontstaan tijdens de uitvoering van de werkzaamheden ligt uitsluitend bij de eenmanszaak waarmee de overeenkomst is gesloten. </p><p>2. De opdrachtgever vrijwaart de niet-contracterende partij van iedere aansprakelijkheid of schadeclaims met betrekking tot de uitgevoerde opdracht. </p><p>3. Indien RJ Bouwgroep aansprakelijk is, dan is deze aansprakelijkheid beperkt tot hetgeen hieronder in deze algemene voorwaarden is geregeld. </p><p>4. Beperkingen van de aansprakelijkheid van RJ Bouwgroep gelden in gelijke mate voor derden waarvan door RJ Bouwgroep bij de uitvoering van de verbintenis gebruik wordt gemaakt. </p><p>5. RJ Bouwgroep is nimmer aansprakelijk voor schade (uit welke hoofde dan ook) die het gevolg is handelen of nalaten van RJ Bouwgroep, behoudens voor zover er sprake is van opzet en/of bewuste roekeloosheid. </p><p>6. Onverminderd het bepaalde in de vorige leden van dit artikel is RJ Bouwgroep nimmer gehouden tot schadevergoeding welke meer bedraagt dan het verzekerde bedrag, voor zover de schade gedekt wordt door een door RJ Bouwgroep gesloten verzekering. </p><p>7. Indien en voor zover om welke reden dan ook geen uitkering krachtens bedoelde verzekering mocht plaatsvinden, is de aansprakelijkheid van RJ Bouwgroep – uit welke hoofde dan ook – beperkt tot het bedrag van de prijs van de geleverde zaken c.q. de verrichte werkzaamheden zoals partijen bij de totstandkoming van de overeenkomst zijn overeengekomen. </p><p>8. RJ Bouwgroep is nimmer aansprakelijk voor indirecte schade, daaronder begrepen gevolgschade, gederfde winst, gemiste besparingen en schade door bedrijfs-of andersoortige stagnatie. </p><p>9. RJ Bouwgroep is niet aansprakelijk voor schade als gevolg van gebreken of onjuistheden van zaken die van de wederpartij of door de wederpartij ingeschakelde derden afkomstig zijn. Tevens is RJ Bouwgroep niet aansprakelijk voor schade als gevolg van handelingen die door de wederpartij of door de wederpartij ingeschakelde derden zijn verricht. </p><p>10. RJ Bouwgroep is niet aansprakelijk voor fouten en gebreken in de door de door wederpartij verstrekte tekeningen, berekeningen, constructies, bestekken en uitvoeringsvoorschriften. </p><div class="spacer"></div><h2>Artikel 15 Eigendomsvoorbehoud</h2><p>1. Zolang de wederpartij niet volledig aan al zijn verplichtingen jegens RJ Bouwgroep heeft voldaan ter zake van de door RJ Bouwgroep aan de wederpartij geleverde of te leveren zaken, daarmee samenhangende werkzaamheden alsmede ter zake van de vorderingen wegens tekortschieten in de nakoming van zodanige overeenkomsten, blijven de geleverde zaken eigendom van RJ Bouwgroep. </p><p>2. Onverminderd de overige hem toekomende rechten wordt RJ Bouwgroep onherroepelijk door de wederpartij gemachtigd om, indien deze hem jegens RJ Bouwgroep aangegane betalingsverplichtingen niet of niet-tijdig nakomt, zonder enige ingebrekestelling of rechterlijke tussenkomst de door hem geleverde zaken terug te nemen of, indien deze aan roerende of onroerende zaken zijn gemonteerd, te demonteren en terug te nemen. </p><div class="spacer"></div><h2>Artikel 16 Overmacht</h2><p>1. Indien de uitvoering van de overeenkomst door overmacht wordt verhinderd of uitermate bezwaarlijk wordt, is RJ Bouwgroep gerechtigd te vorderen dat de overeenkomst aan de omstandigheden wordt aangepast dan wel de uitvoering van de overeenkomst voor de duur van de verhindering op te schorten. </p><p>2. De wederpartij kan aan de opschorting, wijziging of ontbinding van de uitvoering van de overeenkomst ten gevolge van overmacht nimmer enig recht op schadevergoeding ontlenen. </p><p>3. Opschorting, wijziging of ontbinding van de overeenkomst op grond van overmacht ontslaat de wederpartij niet van de verplichting tot betaling van hetgeen is geleverd en/of is uitgevoerd op het moment dat de overmachtssituatie intreedt. </p><div class="spacer"></div><h2>Artikel 17 Faillissement, surseance, WSNP</h2><p>RJ Bouwgroep is gerechtigd om de overeenkomst tussen partijen te ontbinden zonder dat rechterlijke tussenkomst en zonder dat enige ingebrekestelling zal zijn vereist, op het tijdstip waarop wederpartij in staat van faillissement wordt verklaard, in staat van surséance van betaling verkeert of tot de wettelijke schuldsaneringsregeling wordt toegelaten, tenzij de curator respectievelijk de bewindvoerder de uit de overeenkomst voortvloeiende verplichtingen als boedelschuld erkent en voor de nakoming van de overeenkomst zekerheid stelt. </p><div class="spacer"></div><h2>Artikel 18 Toepasselijk recht en forumkeuze</h2><p>1. Op alle overeenkomsten tussen RJ Bouwgroep en de wederpartij is Nederlands recht van toepassing. </p><p>2. Alleen de bevoegde rechter in het arrondissement Oost-Brabant is bevoegd van enig geschil tussen RJ Bouwgroep en de wederpartij kennis te nemen. </p><div class="spacer"></div><h2>Artikel 19 Contractpartij en Uitvoering</h2><p>1. RJ Bouwgroep is een platform c.q. samenwerkingsverband tussen twee zelfstandige eenmanszaken, te weten Rola Timmerwerken en JL Allround Timmerwerken </p><p>2. De overeenkomst komt uitsluitend tot stand met de eenmanszaak die de offerte heeft uitgebracht en de factuur verzendt (hierna te noemen: “de Hoofdaannemer”). </p><p>De andere eenmanszaak treedt eventueel slechts op als onderaannemer of hulppersoon, zonder dat hierdoor een contractuele band of hoofdelijke aansprakelijkheid jegens de opdrachtgever ontstaat. </p><!-- VOORWAARDEN_END --></section>

        </div>
      </section>
      <div class="action-row">
        <a class="action-button gold" href="#offerte">Terug naar offerte</a>
      </div>
    </main>
  </div>
</div>

<div id="pdf-hulp" class="pdf-overlay">
  <div class="page">
    <header class="hero">
      <div class="topbar">
        <div>
          <h1 class="doc-title">PDF / PRINTEN</h1>
          <p class="subtitle">Offerte opslaan of afdrukken</p>
        </div>
      </div>
      <div class="terms-top-actions">
        <a class="hero-button gold" href="#offerte">Terug naar offerte</a>
      </div>
    </header>
    <main class="content">
      <section class="section pdf-help">
        <h2>Offerte opslaan als PDF</h2>
        <p>Op telefoon, iPad en computer werkt PDF opslaan via de print- of deelopties van uw apparaat.</p>
        <div class="action-row">
          <button type="button" class="action-button gold" onclick="window.print();">Printvenster openen</button>
          <a class="action-button secondary" href="#offerte">Terug naar offerte</a>
        </div>
        <ol>
          <li><strong>iPhone / iPad:</strong> tik op <strong>Printvenster openen</strong>. Werkt dit niet in de gebruikte browser, open de offerte in Safari en kies via de deelknop <strong>Druk af</strong>. In de printvoorvertoning kunt u de pagina met twee vingers uitvergroten en daarna via de deelknop <strong>Bewaar in Bestanden</strong> kiezen.</li>
          <li><strong>Computer:</strong> gebruik <strong>Ctrl+P</strong> of <strong>Cmd+P</strong> en kies <strong>Opslaan als PDF</strong>.</li>
        </ol>
      </section>
    </main>
  </div>
</div>




<script>
function rolaPrintOffer(){
  /* iPhone/iPad Safari: print direct vanuit de tik-actie uitvoeren.
     Geen hash-/URL-wijziging vooraf, zodat de gebruikersactie behouden blijft. */
  try{
    window.print();
  }catch(e){
    try{ document.execCommand('print', false, null); }catch(_e){}
  }
  return false;
}
</script>
</body></html>`;

const { escHtml, formatEuro, berekenPrijsTotalen, bouwPrijsSectieHtml } = require('./prijs-helpers');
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

// Logo in de kop (lichte achtergrond, zie .logo in de CSS hierboven): een
// <img> als het bedrijf een logo_url heeft ingesteld (zie bedrijven-tabel/
// Platform-tabblad), anders gewoon de bedrijfsnaam als tekst in hetzelfde
// vlak — nooit een kapotte afbeelding voor een bedrijf zonder eigen logo.
function logoBlockHtml(bedrijfsnaam, logoUrl) {
  return logoUrl
    ? `<img class="logo" src="${escHtml(logoUrl)}" alt="${escHtml(bedrijfsnaam)} logo">`
    : `<div class="logo" style="display:flex;align-items:center;justify-content:center;font-weight:800;font-size:22px;color:#111827;">${escHtml(bedrijfsnaam)}</div>`;
}

// "Bezoek website"-knop: alleen als het bedrijf een website_url heeft
// ingesteld, anders valt de knop gewoon weg.
function websiteButtonHtml(websiteUrl) {
  return websiteUrl
    ? `<a class="hero-button" href="${escHtml(websiteUrl)}" target="_blank" rel="noopener">Bezoek website</a>`
    : '';
}

// Generiek "Opdrachtnemer"-footerblok (naam/adres/KvK/btw/e-mail), voor elk
// bedrijf dat niet RJ Bouwgroep is — die behoudt de eigen, hardcoded
// Rola/JL-samenwerkingstekst (zie FOOTER_START/FOOTER_END in TEMPLATE
// hierboven en isRjBouwgroep hieronder). Een lege regel (bv. geen KvK/btw
// ingevuld) wordt gewoon weggelaten i.p.v. een leeg label te tonen.
function opdrachtnemerFooterHtml(fields) {
  const bedrijfsnaam = fields.bedrijfsnaam || 'RJ Bouwgroep';
  const regels = [`<strong>${escHtml(bedrijfsnaam)}</strong>`];

  const adresRegel = [fields.bedrijfAdres, fields.bedrijfPostcodePlaats].filter(Boolean).map(escHtml).join(', ');
  if (adresRegel) regels.push(adresRegel);

  const kvkBtwDelen = [];
  if (fields.bedrijfKvk) kvkBtwDelen.push(`KvK: ${escHtml(fields.bedrijfKvk)}`);
  if (fields.bedrijfBtw) kvkBtwDelen.push(`Btw-nummer: ${escHtml(fields.bedrijfBtw)}`);
  if (kvkBtwDelen.length) regels.push(kvkBtwDelen.join(' &middot; '));

  if (fields.contactEmail) regels.push(`E-mail: ${escHtml(fields.contactEmail)}`);

  return regels.join('<br>\n');
}

// fields: klantnaam, adres, postcodePlaats, offerteNummer, datumOfferte,
// projectTitel, prijsregels (array, zie hierboven), introductieHtml,
// werkzaamhedenHtml (al kant-en-klare HTML, NIET escapen), bedrijfsnaam,
// optioneel logoUrl/websiteUrl/accentKleur/lettertype (branding, fase 0
// stap 5/6). Opdrachtnemer-gegevens (fase 0 stap 7): optioneel
// bedrijfAdres/bedrijfPostcodePlaats/bedrijfKvk/bedrijfBtw/contactEmail +
// isRjBouwgroep (boolean) — alleen bij isRjBouwgroep===false wordt het
// footerblok vervangen door opdrachtnemerFooterHtml(); anders (RJ
// Bouwgroep, of een oude/onbekende caller) blijft het bestaande, hardcoded
// Rola/JL-footerblok ongewijzigd staan. Algemene voorwaarden (fase 0 stap
// 8): optioneel voorwaardenHtml — alleen bij een echte waarde wordt de
// volledige voorwaardentekst vervangen; zonder blijft RJ Bouwgroep's eigen,
// volledige voorwaardentekst exact behouden.
function fillOfferteTemplate(fields) {
  let html = TEMPLATE
    .replace(/{{KLANTNAAM}}/g, escHtml(fields.klantnaam))
    .replace(/{{ADRES}}/g, escHtml(fields.adres))
    .replace(/{{POSTCODE_PLAATS}}/g, escHtml(fields.postcodePlaats))
    .replace(/{{OFFERTENUMMER}}/g, escHtml(fields.offerteNummer))
    .replace(/{{DATUM_OFFERTE}}/g, escHtml(fields.datumOfferte))
    .replace(/{{PROJECT_TITEL}}/g, escHtml(fields.projectTitel))
    .replace(/{{BEDRIJFSNAAM}}/g, escHtml(fields.bedrijfsnaam || 'RJ Bouwgroep'))
    .replace(/{{LOGO_BLOCK}}/g, logoBlockHtml(fields.bedrijfsnaam || 'RJ Bouwgroep', fields.logoUrl))
    .replace('{{WEBSITE_BUTTON}}', websiteButtonHtml(fields.websiteUrl))
    .replace(/{{ACCENT_KLEUR}}/g, resolveAccentKleur(fields.accentKleur))
    .replace(/{{ACCENT_KLEUR_LICHT}}/g, resolveAccentKleurLicht(fields.accentKleur))
    .replace(/{{LETTERTYPE}}/g, fontFamilyVoor(fields.lettertype))
    .replace(/{{BEDRIJF_ADRES}}/g, escHtml(fields.isRjBouwgroep === false ? (fields.bedrijfAdres || '') : 'Gustaaf de Smetstraat 18'))
    .replace(/{{BEDRIJF_POSTCODE_PLAATS}}/g, escHtml(fields.isRjBouwgroep === false ? (fields.bedrijfPostcodePlaats || '') : '5645 ET Eindhoven'))
    .replace('{{PRIJS_SECTIE_HTML}}', bouwPrijsSectieHtml(fields.prijsregels))
    .replace('{{INTRODUCTIE_HTML}}', fields.introductieHtml)
    .replace('{{WERKZAAMHEDEN_HTML}}', fields.werkzaamhedenHtml);

  if (fields.isRjBouwgroep === false) {
    html = html.replace(/<!-- FOOTER_START -->[\s\S]*<!-- FOOTER_END -->/, opdrachtnemerFooterHtml(fields));
  }
  if (fields.voorwaardenHtml) {
    html = html.replace(/<!-- VOORWAARDEN_START -->[\s\S]*<!-- VOORWAARDEN_END -->/, fields.voorwaardenHtml);
  }

  return html;
}

function unescHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

// Haalt de projecttitel en de aanpasbare introductie-/werkzaamheden-HTML uit
// een eerder opgeslagen offerte-HTML (via de vaste markers hierboven), zodat
// een offerte later bewerkt kan worden (bv. alleen de prijs aanpassen)
// zonder de AI de tekst opnieuw te hoeven laten schrijven — zie de PUT-route
// in offertes.js.
function extractOfferteVelden(offerteHtml) {
  const html = String(offerteHtml || '');
  const titelMatch = /<div class="project-card"><strong>Project: ([\s\S]*?)<\/strong><\/div>/.exec(html);
  const datumMatch = /<strong>Datum offerte: ([\s\S]*?)<\/strong>/.exec(html);
  const introMatch = /<!-- START AANPASBARE INTRODUCTIE -->([\s\S]*?)<!-- EINDE AANPASBARE INTRODUCTIE -->/.exec(html);
  const werkMatch = /<!-- START AANPASBARE WERKZAAMHEDEN -->([\s\S]*?)<!-- EINDE AANPASBARE WERKZAAMHEDEN -->/.exec(html);
  return {
    projectTitel: titelMatch ? unescHtml(titelMatch[1].trim()) : '',
    datumOfferte: datumMatch ? unescHtml(datumMatch[1].trim()) : '',
    introductieHtml: introMatch ? introMatch[1].trim() : '',
    werkzaamhedenHtml: werkMatch ? werkMatch[1].trim() : ''
  };
}

// Vaste markers rond de algemene-voorwaardensectie in het sjabloon, gebruikt
// om die sectie ook in AL BESTAANDE (eerder opgeslagen) offertes te kunnen
// vervangen zodra de voorwaardentekst hierboven wijzigt — zie
// vervangAlgemeneVoorwaardenInOfferteHtml en de backfillAlgemeneVoorwaarden-
// actie in offertes.js. "card" wordt nergens anders in het sjabloon gebruikt.
const VOORWAARDEN_START = '<section class="card">';
const VOORWAARDEN_EIND = '</section>\n\n        </div>\n      </section>\n      <div class="action-row">';

// De huidige voorwaardensectie (incl. de <section class="card">-tags zelf),
// rechtstreeks uit dit sjabloon gehaald — zodat een latere wijziging van de
// voorwaardentekst hierboven automatisch ook meegaat in de backfill, zonder
// dat de tekst ergens dubbel hoeft te worden onderhouden.
function actueleVoorwaardenSectieHtml() {
  const startIdx = TEMPLATE.indexOf(VOORWAARDEN_START);
  const eindIdx = TEMPLATE.indexOf(VOORWAARDEN_EIND, startIdx);
  if (startIdx === -1 || eindIdx === -1) {
    throw new Error('Kon de voorwaardensectie niet in het sjabloon vinden');
  }
  return TEMPLATE.slice(startIdx, eindIdx + '</section>'.length);
}

// Vervangt de algemene-voorwaardensectie in een eerder opgeslagen offerte-HTML
// door de huidige (mogelijk nieuwere) sectie uit het sjabloon — de rest van de
// offerte (introductie, werkzaamheden, prijs, klantgegevens) blijft exact
// ongewijzigd. Geeft null terug als de vaste markers niet gevonden worden
// (bv. een offerte die via "Zelf HTML plakken" is aangemaakt en niet de
// standaard sjabloonstructuur volgt) — de aanroeper slaat die dan over i.p.v.
// de offerte-HTML te corrumperen.
function vervangAlgemeneVoorwaardenInOfferteHtml(offerteHtml, nieuweVoorwaardenSectieHtml) {
  const html = String(offerteHtml || '');
  const startIdx = html.indexOf(VOORWAARDEN_START);
  if (startIdx === -1) return null;
  const eindIdx = html.indexOf(VOORWAARDEN_EIND, startIdx);
  if (eindIdx === -1) return null;
  return html.slice(0, startIdx) + nieuweVoorwaardenSectieHtml + html.slice(eindIdx + '</section>'.length);
}

module.exports = {
  fillOfferteTemplate, berekenPrijsTotalen, formatEuro, extractOfferteVelden,
  actueleVoorwaardenSectieHtml, vervangAlgemeneVoorwaardenInOfferteHtml
};
