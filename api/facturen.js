// Vercel serverless functie: facturen per offerte beheren vanuit het
// dashboard (termijnfacturen op basis van een percentage van de offerte) en
// mailen naar de klant. Alleen toegankelijk met een geldige
// dashboard-sessie — met één uitzondering: de mailStatusWebhook-route
// hieronder, die door Resend zelf wordt aangeroepen (zie de signature-
// verificatie daar) en dus geen sessie heeft.
//
// Zit allemaal in één bestand (i.p.v. losse bestanden per actie) vanwege de
// limiet van 12 serverless functions op het Vercel Hobby-plan.
//
// bodyParser staat uit (zie module.exports.config onderaan) omdat die
// webhook de EXACTE ruwe request-body nodig heeft om de Resend-signature te
// verifiëren — de (weinige) andere routes die een JSON-body lezen doen dat
// daarom zelf via readJsonBody() i.p.v. het automatisch geparste req.body.

const crypto = require('crypto');
const { Resend } = require('resend');
const { put, list, del } = require('@vercel/blob');
const { requireSession } = require('./_lib/auth');
const { sql, ensureSchema } = require('./_lib/db');
const { berekenPrijsTotalen, formatEuro } = require('./_lib/prijs-helpers');
const { sendEmail } = require('./_lib/email');
const { esc, layout, button, signature, paragraphsHtml, resolveLogoUrl } = require('./_lib/email-templates');
const { genereerHerinneringstekst } = require('./_lib/factuur-herinnering-ai');
const { verstuurVerkoopfactuurNaarSnelstart } = require('./_lib/snelstart');
const { stuurBetaalBevestigingMail } = require('./_lib/factuur-betaald-mail');
const { GROOTBOEKREKENINGEN } = require('./_lib/grootboekrekeningen');
const { fillFactuurTemplate } = require('./_lib/factuur-template');
const { renderHtmlToPdf } = require('./_lib/pdf-renderer');
const { genereerMeerwerkOmschrijving } = require('./_lib/meerwerk-ai');

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJsonBody(req) {
  const raw = await readRawBody(req);
  if (!raw.length) return {};
  try {
    return JSON.parse(raw.toString('utf8'));
  } catch (err) {
    return {};
  }
}

// Vaste omzetrekening per bedrijf (8001 Rola / 8002 JL, zie
// grootboekrekeningen.js) — voor verkoopfacturen hoeft dit niet zoals bij
// inkoopfacturen per boeking gekozen te worden, elke factuur boekt op
// dezelfde omzetrekening van de factuurpartij.
function omzetGrootboeknummerVoor(factuurpartij) {
  const rekening = (GROOTBOEKREKENINGEN[factuurpartij] || []).find((r) => /verkopen/i.test(r.naam));
  return rekening ? rekening.nummer : null;
}

function str(v) {
  return typeof v === 'string' ? v.trim() : '';
}

// Zelfde opschoonlogica als bij het crediteren van een factuur hierboven —
// nu ook hergebruikt voor de (meerdere) prijsregels van een meerwerkfactuur.
function schoonPrijsregels(input) {
  return Array.isArray(input)
    ? input
        .map((r) => ({
          omschrijving: str(r && r.omschrijving),
          bedrag: Number(r && r.bedrag),
          btwPercentage: Number(r && r.btwPercentage) === 9 ? 9 : 21
        }))
        .filter((r) => r.omschrijving && Number.isFinite(r.bedrag) && r.bedrag > 0)
    : [];
}

function vandaagISO() {
  return new Date().toISOString().slice(0, 10);
}

// ISO-datum (yyyy-mm-dd, zoals een <input type="date"> oplevert) naar
// NL-weergave (dd-mm-jjjj) — nodig om een factuur-PDF-voorbeeld te bouwen
// vóórdat de factuur zelf is opgeslagen (zie meerwerkVoorbeeldMaken).
function fmtNLvanISO(iso) {
  if (!iso) return '';
  const d = new Date(String(iso).slice(0, 10) + 'T00:00:00');
  if (isNaN(d.getTime())) return '';
  return d.toLocaleDateString('nl-NL', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
}

function plusDagenISO(dagen) {
  const d = new Date();
  d.setDate(d.getDate() + dagen);
  return d.toISOString().slice(0, 10);
}

// Menselijke code voor een meerwerkformulier, afgeleid van het rij-id i.p.v.
// in een eigen kolom bijgehouden — kan dus nooit uit de pas gaan lopen met
// het echte id (zie meerwerk_formulieren in db.js).
function meerwerkFormulierCode(id) {
  return 'MW-' + String(id).padStart(4, '0');
}

// Vaste, niet door AI herschreven referentieregel bovenaan een
// meerwerkfactuur als er bij het aanmaken een meerwerkformulier is gekozen
// (zie "Meerwerkformulier"-keuze in dashboard.html) — wordt vóór de
// (optionele AI-)omschrijving gezet in zowel het PDF-voorbeeld
// (meerwerkVoorbeeldMaken hieronder) als de echte factuur (type:'meerwerk'),
// zodat voorbeeld en factuur altijd hetzelfde tonen. Geeft '' terug (niet
// null) als er geen formulier gekozen is, zodat de aanroeper altijd gewoon
// kan samenvoegen met de rest van de omschrijving.
async function meerwerkFormulierReferentieHtml(meerwerkFormulierId, klantId, bedrijfId) {
  if (!meerwerkFormulierId) return '';
  const { rows } = await sql`
    SELECT f.id, o.offerte_nummer
    FROM meerwerk_formulieren f
    LEFT JOIN offertes o ON o.id = f.offerte_id
    WHERE f.id = ${meerwerkFormulierId} AND f.klant_id = ${klantId} AND f.bedrijf_id = ${bedrijfId}
  `;
  if (!rows.length) return '';
  const code = meerwerkFormulierCode(rows[0].id);
  const offerteDeel = rows[0].offerte_nummer ? ` (offerte ${esc(rows[0].offerte_nummer)})` : '';
  return `<p>Meerwerk volgens meerwerkformulier ${esc(code)}${offerteDeel}.</p>`;
}

// Aantal dagen dat een vervaldatum al verstreken is (negatief/0 als de
// factuur nog niet vervallen is), gebruikt om de toon van de AI-herinnering
// te bepalen (zie factuur-herinnering-ai.js).
function dagenSindsVervaldatum(vervaldatum) {
  if (!vervaldatum) return 0;
  const vandaag = new Date();
  vandaag.setHours(0, 0, 0, 0);
  const vervalDate = new Date(String(vervaldatum).slice(0, 10) + 'T00:00:00');
  return Math.round((vandaag - vervalDate) / 86400000);
}

// Aantal werkdagen (ma-vr) ná de vervaldatum tot en met vandaag — bepaalt
// wanneer de automatische betalingsherinnering verstuurd wordt (zie
// handleCron): pas na 5 volle werkdagen, niet meteen na een weekend.
function werkdagenSindsVervaldatum(vervaldatum) {
  if (!vervaldatum) return 0;
  const vandaag = new Date();
  vandaag.setHours(0, 0, 0, 0);
  const d = new Date(String(vervaldatum).slice(0, 10) + 'T00:00:00');
  if (isNaN(d.getTime())) return 0;
  let count = 0;
  d.setDate(d.getDate() + 1);
  while (d <= vandaag) {
    const dow = d.getDay();
    if (dow !== 0 && dow !== 6) count++;
    d.setDate(d.getDate() + 1);
  }
  return count;
}

function getBaseUrl(req) {
  const proto = req.headers['x-forwarded-proto'] || 'https';
  const host = req.headers.host;
  return `${proto}://${host}`;
}

// Bedrijfskritische tabellen voor de dagelijkse backup (zie
// maakDagelijkseBackup hieronder). login_pogingen/login_2fa zijn bewust
// uitgesloten: tijdelijke beveiligingsdata, geen bedrijfsdata.
const BACKUP_BEWAARTERMIJN_DAGEN = 90;

// Dagelijkse export van alle bedrijfskritische tabellen naar blob-opslag,
// als vangnet naast de database zelf. Draait mee in de bestaande dagelijkse
// cron-taak (zie handleCron) i.p.v. een eigen cron-entry — scheelt een
// schaarse cron-slot op het Vercel Hobby-plan.
async function maakDagelijkseBackup() {
  const queries = {
    aanvragen: sql`SELECT * FROM aanvragen`,
    klanten: sql`SELECT * FROM klanten`,
    offertes: sql`SELECT * FROM offertes`,
    werkplanningen: sql`SELECT * FROM werkplanningen`,
    werkplanning_versies: sql`SELECT * FROM werkplanning_versies`,
    werkomschrijvingen: sql`SELECT * FROM werkomschrijvingen`,
    klant_documenten: sql`SELECT * FROM klant_documenten`,
    klant_notities: sql`SELECT * FROM klant_notities`,
    facturen: sql`SELECT * FROM facturen`,
    inkoop_facturen: sql`SELECT * FROM inkoop_facturen`,
    factuur_planningen: sql`SELECT * FROM factuur_planningen`,
    uren_registraties: sql`SELECT * FROM uren_registraties`,
    meerwerk_posten: sql`SELECT * FROM meerwerk_posten`,
    meerwerk_formulieren: sql`SELECT * FROM meerwerk_formulieren`,
    meerwerk_berichten: sql`SELECT * FROM meerwerk_berichten`
  };
  const namen = Object.keys(queries);
  const resultaten = await Promise.all(namen.map((naam) => queries[naam]));
  const tabellen = {};
  namen.forEach((naam, i) => { tabellen[naam] = resultaten[i].rows; });

  const vandaag = new Date().toISOString().slice(0, 10);
  await put(`backups/${vandaag}.json`, JSON.stringify({ gemaaktOp: new Date().toISOString(), tabellen }), {
    access: 'private',
    addRandomSuffix: false,
    contentType: 'application/json'
  });

  // Oude backups opruimen zodat blob-opslag niet ongelimiteerd blijft groeien.
  // Mislukt dit, dan staat de nieuwe backup van vandaag er wel al.
  try {
    const { blobs } = await list({ prefix: 'backups/' });
    const grens = Date.now() - BACKUP_BEWAARTERMIJN_DAGEN * 24 * 60 * 60 * 1000;
    for (const blob of blobs) {
      if (new Date(blob.uploadedAt).getTime() < grens) {
        await del(blob.url);
      }
    }
  } catch (err) {
    console.error('Opruimen oude backups mislukt (nieuwe backup staat wel klaar):', err);
  }
}

// Meldt problemen in de dagelijkse cron-taak per e-mail — zonder deze
// melding zouden gemiste herinneringen/termijnfacturen of een mislukte
// backup onopgemerkt blijven.
async function meldCronProblemen({ baseUrl, resultaat, fouten }) {
  const regels = [];
  if (resultaat.herinneringenMislukt) regels.push(`${resultaat.herinneringenMislukt} betalingsherinnering(en) niet verzonden`);
  if (resultaat.planningenMislukt) regels.push(`${resultaat.planningenMislukt} geplande termijnfactu(u)r(en) niet verwerkt`);
  if (resultaat.backupGemaakt === false) regels.push('De dagelijkse backup van de bedrijfsdata is niet gelukt');
  (fouten || []).forEach((f) => regels.push(f));
  if (!regels.length) return;

  await sendEmail({
    to: process.env.NOTIFICATION_EMAIL || 'info@rjbouwgroep.nl',
    subject: 'Let op: de dagelijkse factuurtaak had problemen',
    html: layout({
      title: 'Dagelijkse factuurtaak — problemen',
      bodyHtml:
        '<p>De automatische dagelijkse taak (betalingsherinneringen, geplande termijnfacturen en de backup) liep tegen het volgende aan:</p>' +
        `<ul>${regels.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>` +
        '<p>Controleer de Vercel-logs voor meer details.</p>'
    })
  });
}

// Bepaalt het eerstvolgende factuurnummer op basis van het hoogst gebruikte
// nummer (zelfde aanpak als bij offertenummers, zie offertes.js): pakt het
// trailing cijferblok, telt er 1 bij op, behoudt voorloopnullen/voorvoegsel.
function volgendeFactuurNummer(nummers) {
  let best = null;
  (nummers || []).forEach((nr) => {
    const m = /^(.*?)(\d+)$/.exec(String(nr || '').trim());
    if (!m) return;
    const value = parseInt(m[2], 10);
    if (!best || value > best.value) {
      best = { prefix: m[1], digits: m[2].length, value };
    }
  });
  if (!best) return new Date().getFullYear() + '-001';
  let nextStr = String(best.value + 1);
  while (nextStr.length < best.digits) nextStr = '0' + nextStr;
  return best.prefix + nextStr;
}

function parsePrijsregels(json) {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    return [];
  }
}

function toRecord(row) {
  return {
    id: String(row.id),
    offerteId: row.offerte_id ? String(row.offerte_id) : null,
    klantId: row.klant_id ? String(row.klant_id) : null,
    factuurNummer: row.factuur_nummer,
    token: row.token,
    omschrijving: row.omschrijving,
    werkzaamhedenHtml: row.werkzaamheden_html || null,
    prijsregels: parsePrijsregels(row.prijsregels),
    bedragExcl: row.bedrag_excl,
    btwBedrag: row.btw_bedrag,
    bedragIncl: row.bedrag_incl,
    status: row.status,
    datumFactuur: row.datum_factuur,
    vervaldatum: row.vervaldatum,
    betaaldOp: row.betaald_op,
    verzondenOp: row.verzonden_op,
    // Gezet door de mailStatusWebhook-afhandeling (zie hierboven) zodra
    // Resend meldt dat de laatst verstuurde factuurmail niet is aangekomen
    // (bounced) of als spam gemarkeerd werd — leeg zolang daar niets over
    // gemeld is. Wordt weer leeggemaakt bij een nieuwe verstuurpoging.
    mailBounced: !!row.mail_bounced_op,
    mailBouncedOp: row.mail_bounced_op || null,
    mailBounceReden: row.mail_bounce_reden || null,
    creditVanFactuurId: row.credit_van_factuur_id ? String(row.credit_van_factuur_id) : null,
    creditReden: row.credit_reden || null,
    // Nummer/datum van de gecrediteerde factuur, meegeleverd via een
    // self-join (zie de SELECT-query's hieronder) zodat het dashboard een
    // "↩ Credit van factuur X"-label kan tonen zonder extra aanroep.
    creditVanNummer: row.credit_van_nummer || null,
    creditVanDatum: row.credit_van_datum || null,
    // Doorzetten naar Snelstart: altijd handmatig vanuit het
    // "Boekhouding"-tabblad, zie de snelstartVersturenFactuurId-actie
    // hieronder. snelstartStatus is 'niet_verstuurd' | 'bezig' | 'verstuurd' | 'mislukt'.
    snelstartStatus: row.snelstart_status || 'niet_verstuurd',
    snelstartVerzondenOp: row.snelstart_verzonden_op || null,
    snelstartBoekstukId: row.snelstart_boekstuk_id || null,
    snelstartFout: row.snelstart_fout || null
  };
}

function toPlanningRecord(row) {
  return {
    id: String(row.id),
    offerteId: String(row.offerte_id),
    percentage: Number(row.percentage),
    omschrijving: row.omschrijving,
    verstuurdatum: row.verstuurdatum,
    vervaldatum: row.vervaldatum,
    status: row.status,
    factuurId: row.factuur_id ? String(row.factuur_id) : null,
    fout: row.fout || null
  };
}

async function haalOfferteSamenvattingOp(offerteId, bedrijfId) {
  const { rows: offerteRows } = await sql`
    SELECT o.prijsregels FROM offertes o WHERE o.id = ${offerteId} AND o.bedrijf_id = ${bedrijfId}
  `;
  if (!offerteRows.length) return null;
  const offertePrijsregels = parsePrijsregels(offerteRows[0].prijsregels);
  const offerteTotaalIncl = berekenPrijsTotalen(offertePrijsregels).totaalIncl;

  const { rows: sumRows } = await sql`
    SELECT COALESCE(SUM(bedrag_incl), 0) AS totaal FROM facturen WHERE offerte_id = ${offerteId} AND bedrijf_id = ${bedrijfId}
  `;
  const totaalGefactureerd = Number(sumRows[0].totaal) || 0;
  const openstaand = Math.max(0, Math.round((offerteTotaalIncl - totaalGefactureerd) * 100) / 100);

  // Anders dan "openstaand" (nog niet gefactureerd deel van de offerte) is
  // dit wat van de AL VERSTUURDE facturen nog niet betaald is — gaat er pas
  // af zodra een factuur op status "Betaald" wordt gezet.
  const { rows: saldoRows } = await sql`
    SELECT COALESCE(SUM(bedrag_incl), 0) AS totaal FROM facturen WHERE offerte_id = ${offerteId} AND bedrijf_id = ${bedrijfId} AND status <> 'Betaald'
  `;
  const openstaandSaldo = Math.round((Number(saldoRows[0].totaal) || 0) * 100) / 100;

  return {
    offerteTotaalIncl,
    totaalGefactureerd,
    openstaand,
    openstaandPercentage: offerteTotaalIncl > 0 ? Math.round((openstaand / offerteTotaalIncl) * 1000) / 10 : 0,
    openstaandSaldo
  };
}

// Bepaalt het eerstvolgende factuurnummer voor een specifieke offerte (dus
// voor de factuurpartij van de klant erachter) — een kale, direct
// aanroepbare variant van de GET ?volgende=1-route hierboven, voor gebruik
// door de dagelijkse cron-taak (die geen HTTP-aanroep naar zichzelf doet).
async function volgendFactuurNummerVoorOfferte(offerteId, bedrijfId) {
  const { rows } = await sql`
    SELECT k.factuurpartij FROM offertes o JOIN klanten k ON k.id = o.klant_id WHERE o.id = ${offerteId} AND o.bedrijf_id = ${bedrijfId}
  `;
  const factuurpartij = rows.length ? rows[0].factuurpartij : null;
  const { rows: nrRows } = factuurpartij
    ? await sql`
        SELECT f.factuur_nummer FROM facturen f
        JOIN klanten k ON k.id = f.klant_id
        WHERE f.factuur_nummer IS NOT NULL AND k.factuurpartij = ${factuurpartij} AND f.bedrijf_id = ${bedrijfId}
      `
    : await sql`SELECT factuur_nummer FROM facturen WHERE factuur_nummer IS NOT NULL AND bedrijf_id = ${bedrijfId}`;
  return volgendeFactuurNummer(nrRows.map((r) => r.factuur_nummer));
}

// Gedeelde kern van het aanmaken van een termijnfactuur (percentage van een
// offerte) — gebruikt door zowel de directe "Nieuwe factuur"-actie in het
// dashboard als de dagelijkse cron-taak die geplande termijnen (zie
// factuur_planningen) omzet in echte facturen. err.validation=true betekent
// een gebruikersfout (aanroeper geeft dan 400/404 i.p.v. 502 terug).
async function maakTermijnFactuur({ offerteId, percentage, omschrijving, factuurNummer, datumFactuur, vervaldatum, bedrijfId }) {
  const { rows } = await sql`
    SELECT o.id, o.offerte_nummer, o.prijsregels, o.klant_id, k.klantnaam, k.adres, k.postcode, k.stad, k.project, k.factuurpartij
    FROM offertes o
    JOIN klanten k ON k.id = o.klant_id
    WHERE o.id = ${offerteId} AND o.bedrijf_id = ${bedrijfId}
  `;
  if (!rows.length) {
    const err = new Error('Offerte niet gevonden');
    err.validation = true; err.status = 404;
    throw err;
  }
  const offerte = rows[0];

  const offertePrijsregels = parsePrijsregels(offerte.prijsregels);
  if (!offertePrijsregels.length) {
    const err = new Error('Deze offerte heeft nog geen prijs ingevuld — vul eerst een prijs in voordat je een factuur maakt.');
    err.validation = true; err.status = 400;
    throw err;
  }

  const fractie = percentage / 100;
  const termijnLabel = omschrijving || `Termijn ${percentage}%`;
  // De omschrijving op de factuur is precies wat de gebruiker heeft ingevuld
  // — de offerte-regels (bv. "Aanbouw") worden alleen gebruikt om het
  // termijnbedrag correct te verdelen over de btw-tarieven van de offerte,
  // niet om aan de tekst te plakken. Per btw-tarief dus hoogstens één regel.
  const bedragPerTarief = {};
  offertePrijsregels
    .filter((r) => r && r.omschrijving && Number(r.bedrag) > 0)
    .forEach((r) => {
      const tarief = Number(r.btwPercentage) === 9 ? 9 : 21;
      bedragPerTarief[tarief] = (bedragPerTarief[tarief] || 0) + Number(r.bedrag) * fractie;
    });
  const factuurPrijsregels = Object.keys(bedragPerTarief).map((tarief) => ({
    omschrijving: termijnLabel,
    bedrag: Math.round(bedragPerTarief[tarief] * 100) / 100,
    btwPercentage: Number(tarief)
  }));
  const totalen = berekenPrijsTotalen(factuurPrijsregels);

  const samenvatting = await haalOfferteSamenvattingOp(offerteId, bedrijfId);
  if (totalen.totaalIncl > samenvatting.openstaand + 0.01) {
    const err = new Error(`Dit bedrag (€ ${formatEuro(totalen.totaalIncl)}) is hoger dan wat nog openstaat op deze offerte (€ ${formatEuro(samenvatting.openstaand)}).`);
    err.validation = true; err.status = 400;
    throw err;
  }

  const datumFactuurFinal = datumFactuur || vandaagISO();
  const vervaldatumFinal = vervaldatum || plusDagenISO(14);
  const token = crypto.randomBytes(9).toString('base64url');

  const { rows: inserted } = await sql`
    INSERT INTO facturen
      (klant_id, offerte_id, factuur_nummer, token, omschrijving, prijsregels, bedrag_excl, btw_bedrag, bedrag_incl, datum_factuur, vervaldatum, bedrijf_id)
    VALUES
      (${offerte.klant_id}, ${offerteId}, ${factuurNummer}, ${token}, ${termijnLabel}, ${JSON.stringify(factuurPrijsregels)},
       ${totalen.subtotaal}, ${totalen.btwTotaal}, ${totalen.totaalIncl}, ${datumFactuurFinal}, ${vervaldatumFinal}, ${bedrijfId})
    RETURNING *
  `;
  return inserted[0];
}

// Gedeelde kern van het mailen van een (concept)factuur — gebruikt door
// zowel de "Mail factuur"-knop in het dashboard als de cron-taak die een
// geplande termijnfactuur na het aanmaken ook meteen verstuurt.
async function stuurFactuurMailIntern({ factuurId, baseUrl, customBericht, bedrijfId }) {
  const { rows } = await sql`
    SELECT f.id, f.factuur_nummer, f.token, f.bedrag_incl, f.credit_van_factuur_id, k.klantnaam, k.email,
      b.naam AS bedrijfsnaam, b.contact_email AS bedrijf_contact_email, b.logo_url_email, b.website_url,
      b.accent_kleur, b.lettertype
    FROM facturen f
    JOIN klanten k ON k.id = f.klant_id
    JOIN bedrijven b ON b.id = f.bedrijf_id
    WHERE f.id = ${factuurId} AND f.bedrijf_id = ${bedrijfId}
  `;
  if (!rows.length) { const err = new Error('Factuur niet gevonden'); err.status = 404; throw err; }
  const factuur = rows[0];

  if (!factuur.email) {
    const err = new Error('Deze klant heeft geen e-mailadres. Vul dat eerst in via "Bewerken" op het klantkaartje.');
    err.status = 400;
    throw err;
  }

  const isCredit = !!factuur.credit_van_factuur_id;
  const link = `${baseUrl}/factuur.html?token=${encodeURIComponent(factuur.token)}`;
  const factuurLabel = factuur.factuur_nummer
    ? `${isCredit ? 'creditfactuur' : 'factuur'} ${factuur.factuur_nummer}`
    : (isCredit ? 'uw creditfactuur' : 'uw factuur');

  const bodyTekstHtml = customBericht
    ? paragraphsHtml(customBericht)
    : isCredit
      ? `<p>Hierbij ontvangt u <strong>${esc(factuurLabel)}</strong> van ${esc(factuur.bedrijfsnaam)}, ter waarde van &euro; ${esc(formatEuro(Math.abs(factuur.bedrag_incl)))} (incl. btw). Dit bedrag wordt verrekend met openstaande facturen, of anders met u afgestemd.</p>`
      : `<p>Hierbij ontvangt u <strong>${esc(factuurLabel)}</strong> van ${esc(factuur.bedrijfsnaam)}, ter waarde van &euro; ${esc(formatEuro(factuur.bedrag_incl))} (incl. btw). Via onderstaande knop kunt u de factuur bekijken en direct online betalen.</p>`;

  const emailResult = await sendEmail({
    to: factuur.email,
    subject: `Uw ${isCredit ? 'creditfactuur' : 'factuur'} van ${factuur.bedrijfsnaam} — ${factuurLabel}`,
    fromName: factuur.bedrijfsnaam,
    replyTo: factuur.bedrijf_contact_email,
    html: layout({
      title: isCredit ? 'Uw creditfactuur' : 'Uw factuur',
      bedrijfsnaam: factuur.bedrijfsnaam,
      contactEmail: factuur.bedrijf_contact_email,
      websiteUrl: factuur.website_url,
      logoUrl: resolveLogoUrl(factuur.logo_url_email, baseUrl),
      accentKleur: factuur.accent_kleur,
      lettertype: factuur.lettertype,
      bodyHtml:
        `<p>Beste ${esc(factuur.klantnaam || '')},</p>` +
        bodyTekstHtml +
        button(isCredit ? 'Bekijk uw creditfactuur' : 'Bekijk en betaal uw factuur', link, factuur.accent_kleur) +
        `<p style="margin-top:26px;">Heeft u vragen? Neem gerust contact met ons op.</p>` +
        signature(factuur.bedrijfsnaam)
    })
  });

  if (emailResult.skipped) { const err = new Error('E-mail is niet geconfigureerd (RESEND_API_KEY/RESEND_FROM ontbreken)'); err.status = 500; throw err; }
  if (emailResult.ok === false) { const err = new Error('Versturen mislukt'); err.status = 502; err.detail = emailResult.detail; throw err; }

  // resend_email_id bewaren (en een eerder gemelde bounce wissen — dit is
  // een nieuwe verstuurpoging) zodat een latere bounce-/klacht-webhook (zie
  // handleMailStatusWebhook hieronder) weer aan déze mail te koppelen is.
  const { rows: updated } = await sql`
    UPDATE facturen
    SET verzonden_op = now(), resend_email_id = ${emailResult.id || null}, mail_bounced_op = NULL, mail_bounce_reden = NULL
    WHERE id = ${factuurId} AND bedrijf_id = ${bedrijfId}
    RETURNING verzonden_op
  `;
  return { verzondenOp: updated[0].verzonden_op };
}

// Resend-webhook voor de bezorgstatus van VERSTUURDE factuurmails (bounced/
// complained) — een aparte webhook-inschrijving in Resend dan die voor
// INKOMENDE inkoopfactuur-mail (zie inkoopMailWebhook in documenten.js),
// met een eigen signing secret. Meldt in het dashboard dat een factuurmail
// niet is aangekomen (zie renderActielijst/renderFactuurRijDetail in
// dashboard.html), zodat dat niet onopgemerkt blijft — bv. bij een
// verkeerd/verouderd e-mailadres van de klant.
async function handleMailStatusWebhook(req, res) {
  const webhookSecret = process.env.RESEND_WEBHOOK_SECRET_FACTUREN;
  const apiKey = process.env.RESEND_API_KEY;
  if (!webhookSecret || !apiKey) {
    console.error('Factuur-mailstatuswebhook: RESEND_WEBHOOK_SECRET_FACTUREN/RESEND_API_KEY niet geconfigureerd');
    res.status(500).json({ error: 'Server misconfigured' });
    return;
  }

  const rawBody = (await readRawBody(req)).toString('utf8');
  const resend = new Resend(apiKey);
  let event;
  try {
    event = resend.webhooks.verify({
      payload: rawBody,
      headers: {
        id: req.headers['svix-id'],
        timestamp: req.headers['svix-timestamp'],
        signature: req.headers['svix-signature']
      },
      webhookSecret
    });
  } catch (err) {
    console.error('Factuur-mailstatuswebhook: ongeldige signature:', err);
    res.status(401).json({ error: 'Ongeldige signature' });
    return;
  }

  // Meteen 200 teruggeven zodra de signature klopt: Resend verwacht een
  // snelle respons en probeert anders (onnodig) opnieuw. Alleen bounced/
  // complained zijn relevant, andere event-types (sent/delivered/opened/
  // clicked/…) negeren we.
  if (event.type !== 'email.bounced' && event.type !== 'email.complained') {
    res.status(200).json({ ok: true, skipped: true });
    return;
  }

  try {
    await ensureSchema();
    const emailId = event.data && event.data.email_id;
    if (emailId) {
      const reden = event.type === 'email.complained'
        ? 'Gemarkeerd als spam door de ontvanger'
        : ((event.data.bounce && (event.data.bounce.message || event.data.bounce.type)) || 'Bezorging is mislukt');
      await sql`
        UPDATE facturen SET mail_bounced_op = now(), mail_bounce_reden = ${reden}
        WHERE resend_email_id = ${emailId}
      `;
    }
    res.status(200).json({ ok: true });
  } catch (err) {
    // Ook bij een eigen fout (bv. database niet bereikbaar) gewoon 200
    // teruggeven — zelfde reden als hierboven, dit is geen fout van Resend
    // om over te retryen.
    console.error('Factuur-mailstatuswebhook: verwerken mislukt:', err);
    res.status(200).json({ ok: false });
  }
}

// Dagelijkse geplande taak (zie vercel.json), aangeroepen door Vercel Cron
// met een Bearer-token (CRON_SECRET) i.p.v. een dashboard-sessie. Doet twee
// dingen: (1) één simpele betalingsherinnering sturen voor facturen die al
// 5 werkdagen te laat zijn, en (2) geplande termijnfacturen die vandaag (of
// eerder) verstuurd moeten worden daadwerkelijk aanmaken en mailen.
async function handleCron(req, res) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.authorization !== `Bearer ${secret}`) {
    res.status(401).json({ error: 'Niet geautoriseerd' });
    return;
  }

  try {
    await ensureSchema();
  } catch (err) {
    console.error('Database niet bereikbaar (cron):', err);
    await meldCronProblemen({
      baseUrl: getBaseUrl(req),
      resultaat: {},
      fouten: [`Database niet bereikbaar bij de dagelijkse taak: ${String((err && err.message) || err)}`]
    }).catch((melderr) => console.error('Melden van cron-probleem (database) mislukt:', melderr));
    res.status(500).json({ error: 'Server misconfigured' });
    return;
  }

  const baseUrl = getBaseUrl(req);
  const resultaat = { herinneringenVerstuurd: 0, herinneringenMislukt: 0, planningenVerzonden: 0, planningenMislukt: 0 };
  const fouten = [];

  try {
    const { rows: openFacturen } = await sql`
      SELECT f.id, f.factuur_nummer, f.token, f.bedrag_incl, f.vervaldatum, k.klantnaam, k.email,
        b.naam AS bedrijfsnaam, b.contact_email AS bedrijf_contact_email, b.logo_url_email, b.website_url,
        b.accent_kleur, b.lettertype
      FROM facturen f
      JOIN klanten k ON k.id = f.klant_id
      JOIN bedrijven b ON b.id = f.bedrijf_id
      WHERE f.status = 'Open' AND f.herinnering1_verzonden_op IS NULL
        AND f.vervaldatum IS NOT NULL AND f.credit_van_factuur_id IS NULL
    `;
    for (const f of openFacturen) {
      if (werkdagenSindsVervaldatum(f.vervaldatum) < 5 || !f.email) continue;
      try {
        const link = `${baseUrl}/factuur.html?token=${encodeURIComponent(f.token)}`;
        const factuurLabel = f.factuur_nummer ? `factuur ${f.factuur_nummer}` : 'uw factuur';
        const emailResult = await sendEmail({
          to: f.email,
          subject: `Betalingsherinnering — ${factuurLabel}`,
          fromName: f.bedrijfsnaam,
          replyTo: f.bedrijf_contact_email,
          html: layout({
            title: 'Betalingsherinnering',
            bedrijfsnaam: f.bedrijfsnaam,
            contactEmail: f.bedrijf_contact_email,
            websiteUrl: f.website_url,
            logoUrl: resolveLogoUrl(f.logo_url_email, baseUrl),
            accentKleur: f.accent_kleur,
            lettertype: f.lettertype,
            bodyHtml:
              `<p>Beste ${esc(f.klantnaam || '')},</p>` +
              `<p>Mogelijk is dit u ontschoten: <strong>${esc(factuurLabel)}</strong>, ter waarde van &euro; ${esc(formatEuro(f.bedrag_incl))}, hebben wij nog niet ontvangen.</p>` +
              `<p>Zou u het bedrag op korte termijn willen overmaken? Via onderstaande knop vindt u de factuur nogmaals terug.</p>` +
              button('Bekijk en betaal uw factuur', link, f.accent_kleur) +
              `<p style="margin-top:26px;">Heeft u de betaling al gedaan? Dan kunt u dit bericht als niet verzonden beschouwen.</p>` +
              signature(f.bedrijfsnaam)
          })
        });
        if (emailResult.skipped || emailResult.ok === false) throw new Error(emailResult.detail || 'E-mail niet verzonden');
        await sql`UPDATE facturen SET herinnering1_verzonden_op = now() WHERE id = ${f.id}`;
        resultaat.herinneringenVerstuurd++;
      } catch (err) {
        console.error('Automatische herinnering mislukt voor factuur', f.id, err);
        resultaat.herinneringenMislukt++;
      }
    }
  } catch (err) {
    console.error('Ophalen openstaande facturen voor herinnering mislukt:', err);
    fouten.push(`Ophalen openstaande facturen voor herinneringen mislukt: ${String((err && err.message) || err)}`);
  }

  try {
    const { rows: planningen } = await sql`
      SELECT * FROM factuur_planningen WHERE status = 'gepland' AND verstuurdatum <= CURRENT_DATE
    `;
    for (const p of planningen) {
      try {
        const factuurNummer = await volgendFactuurNummerVoorOfferte(p.offerte_id, p.bedrijf_id);
        const factuurRow = await maakTermijnFactuur({
          offerteId: p.offerte_id,
          percentage: Number(p.percentage),
          omschrijving: p.omschrijving,
          factuurNummer,
          datumFactuur: null,
          vervaldatum: String(p.vervaldatum).slice(0, 10),
          bedrijfId: p.bedrijf_id
        });
        await stuurFactuurMailIntern({ factuurId: factuurRow.id, baseUrl, bedrijfId: p.bedrijf_id });
        await sql`UPDATE factuur_planningen SET status = 'verzonden', factuur_id = ${factuurRow.id}, fout = NULL WHERE id = ${p.id}`;
        resultaat.planningenVerzonden++;
      } catch (err) {
        console.error('Verwerken geplande termijnfactuur mislukt voor planning', p.id, err);
        await sql`UPDATE factuur_planningen SET status = 'mislukt', fout = ${String(err && err.message || err)} WHERE id = ${p.id}`.catch(() => {});
        resultaat.planningenMislukt++;
      }
    }
  } catch (err) {
    console.error('Ophalen geplande termijnfacturen mislukt:', err);
    fouten.push(`Ophalen geplande termijnfacturen mislukt: ${String((err && err.message) || err)}`);
  }

  try {
    await maakDagelijkseBackup();
    resultaat.backupGemaakt = true;
  } catch (err) {
    console.error('Dagelijkse backup mislukt:', err);
    resultaat.backupGemaakt = false;
    fouten.push(`Dagelijkse backup van de bedrijfsdata mislukt: ${String((err && err.message) || err)}`);
  }

  if (resultaat.herinneringenMislukt || resultaat.planningenMislukt || resultaat.backupGemaakt === false || fouten.length) {
    await meldCronProblemen({ baseUrl, resultaat, fouten }).catch((err) => {
      console.error('Melden van cron-problemen mislukt:', err);
    });
  }

  res.status(200).json(resultaat);
}

module.exports = async function handler(req, res) {
  // Nooit cachen: het dashboard haalt dit steeds opnieuw op na een wijziging
  // en moet dan altijd de actuele gegevens terugkrijgen, niet een eerder
  // bezoek aan dezelfde URL uit de browsercache.
  res.setHeader('Cache-Control', 'no-store');

  // De dagelijkse cron-taak (zie vercel.json) roept dit aan zonder
  // dashboard-sessie, met een eigen Bearer-token — vóór requireSession dus.
  if (req.query.cron === '1') { return handleCron(req, res); }

  // Resend zelf roept dit aan (bounced/complained van een verstuurde
  // factuurmail) — ook zonder dashboard-sessie, met een eigen
  // signature-verificatie, vóór requireSession dus.
  if (req.method === 'POST' && req.query.mailStatusWebhook === '1') { return handleMailStatusWebhook(req, res); }

  const sessie = await requireSession(req, res);
  if (!sessie) return;

  try {
    await ensureSchema();
  } catch (err) {
    console.error('Database niet bereikbaar:', err);
    res.status(500).json({ error: 'Server misconfigured', detail: String(err && err.message || err) });
    return;
  }

  if (req.method === 'GET') {
    if (req.query.volgende === '1') {
      // Rola Timmerwerken en JL Allround Timmerwerken zijn twee aparte
      // boekhoudingen: hun facturen mogen elkaars nummerreeks niet kruisen,
      // dus wordt het volgende nummer per factuurpartij bepaald (via de
      // meegegeven klant of offerte) i.p.v. over alle facturen heen.
      try {
        let factuurpartij = null;
        const klantIdVoorVolgende = parseInt(req.query.klant_id, 10);
        const offerteIdVoorVolgende = parseInt(req.query.offerte_id, 10);
        if (klantIdVoorVolgende) {
          const { rows } = await sql`SELECT factuurpartij FROM klanten WHERE id = ${klantIdVoorVolgende} AND bedrijf_id = ${sessie.bedrijfId}`;
          if (rows.length) factuurpartij = rows[0].factuurpartij;
        } else if (offerteIdVoorVolgende) {
          const { rows } = await sql`
            SELECT k.factuurpartij FROM offertes o JOIN klanten k ON k.id = o.klant_id WHERE o.id = ${offerteIdVoorVolgende} AND o.bedrijf_id = ${sessie.bedrijfId}
          `;
          if (rows.length) factuurpartij = rows[0].factuurpartij;
        }

        const { rows } = factuurpartij
          ? await sql`
              SELECT f.factuur_nummer FROM facturen f
              JOIN klanten k ON k.id = f.klant_id
              WHERE f.factuur_nummer IS NOT NULL AND k.factuurpartij = ${factuurpartij} AND f.bedrijf_id = ${sessie.bedrijfId}
            `
          : await sql`SELECT factuur_nummer FROM facturen WHERE factuur_nummer IS NOT NULL AND bedrijf_id = ${sessie.bedrijfId}`;
        res.status(200).json({ volgendeNummer: volgendeFactuurNummer(rows.map((r) => r.factuur_nummer)) });
      } catch (err) {
        console.error('Bepalen volgend factuurnummer mislukt:', err);
        res.status(502).json({ error: 'Mislukt', detail: String(err && err.message || err) });
      }
      return;
    }

    if (!req.query.offerte_id && !req.query.klant_id) {
      // Geen offerte_id/klant_id: het overzichts-tabblad "Facturen" met alle
      // facturen (termijn- én meerwerkfacturen) van alle klanten samen.
      try {
        const { rows } = await sql`
          SELECT f.*, o.offerte_nummer, o.prijsregels AS offerte_prijsregels, k.id AS klant_id, k.klantnaam, k.project,
            k.factuurpartij,
            orig.factuur_nummer AS credit_van_nummer, orig.datum_factuur AS credit_van_datum
          FROM facturen f
          LEFT JOIN offertes o ON o.id = f.offerte_id
          JOIN klanten k ON k.id = f.klant_id
          LEFT JOIN facturen orig ON orig.id = f.credit_van_factuur_id
          WHERE f.bedrijf_id = ${sessie.bedrijfId}
          ORDER BY f.aangemaakt_op DESC
          LIMIT 200
        `;
        res.status(200).json({
          records: rows.map((row) => Object.assign(toRecord(row), {
            klantnaam: row.klantnaam,
            factuurpartij: row.factuurpartij,
            offerteNummer: row.offerte_nummer,
            project: row.project,
            // Het offertetotaal wordt met elke termijnfactuurregel meegestuurd
            // zodat het dashboard per offerte (client-side) kan uitrekenen
            // hoeveel er al gefactureerd is en hoeveel er nog openstaat,
            // zonder daarvoor per offerte een aparte aanroep te hoeven doen.
            // Meerwerkfacturen hebben geen offerte, dus geen plafond.
            offerteTotaalIncl: row.offerte_prijsregels ? berekenPrijsTotalen(parsePrijsregels(row.offerte_prijsregels)).totaalIncl : null
          }))
        });
      } catch (err) {
        console.error('Ophalen alle facturen mislukt:', err);
        res.status(502).json({ error: 'Ophalen mislukt', detail: String(err && err.message || err) });
      }
      return;
    }

    if (!req.query.offerte_id) {
      // klant_id zonder offerte_id: alleen de meerwerkfacturen van deze klant
      // (los van een offerte), voor de "Meerwerk factuur"-sectie op de
      // klantkaart.
      const klantId = parseInt(req.query.klant_id, 10);
      if (!klantId) { res.status(400).json({ error: 'klant_id is ongeldig' }); return; }
      try {
        const { rows } = await sql`
          SELECT f.*, orig.factuur_nummer AS credit_van_nummer, orig.datum_factuur AS credit_van_datum
          FROM facturen f
          LEFT JOIN facturen orig ON orig.id = f.credit_van_factuur_id
          WHERE f.klant_id = ${klantId} AND f.offerte_id IS NULL AND f.bedrijf_id = ${sessie.bedrijfId} ORDER BY f.aangemaakt_op DESC
        `;
        res.status(200).json({ records: rows.map(toRecord) });
      } catch (err) {
        console.error('Ophalen meerwerkfacturen mislukt:', err);
        res.status(502).json({ error: 'Ophalen mislukt', detail: String(err && err.message || err) });
      }
      return;
    }

    const offerteId = parseInt(req.query.offerte_id, 10);
    if (!offerteId) {
      res.status(400).json({ error: 'offerte_id is verplicht' });
      return;
    }
    try {
      const { rows } = await sql`
        SELECT f.*, orig.factuur_nummer AS credit_van_nummer, orig.datum_factuur AS credit_van_datum
        FROM facturen f
        LEFT JOIN facturen orig ON orig.id = f.credit_van_factuur_id
        WHERE f.offerte_id = ${offerteId} AND f.bedrijf_id = ${sessie.bedrijfId} ORDER BY f.aangemaakt_op DESC
      `;
      const samenvatting = await haalOfferteSamenvattingOp(offerteId, sessie.bedrijfId);
      const { rows: planningRows } = await sql`
        SELECT * FROM factuur_planningen WHERE offerte_id = ${offerteId} AND bedrijf_id = ${sessie.bedrijfId} ORDER BY verstuurdatum ASC
      `;
      res.status(200).json({ records: rows.map(toRecord), samenvatting, planningen: planningRows.map(toPlanningRecord) });
    } catch (err) {
      console.error('Ophalen facturen mislukt:', err);
      res.status(502).json({ error: 'Ophalen mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  if (req.method === 'POST') {
    const body = await readJsonBody(req);

    if (body.snelstartVersturenFactuurId) {
      // Handmatige, niet-automatische export naar Snelstart (zie
      // _lib/snelstart.js) — vanuit het "Boekhouding"-tabblad. De UPDATE
      // hieronder claimt de factuur atomisch: alleen als snelstart_status nu
      // 'niet_verstuurd' of 'mislukt' is slaat 'm om naar 'bezig' en geeft de
      // rij terug. Een tweede, gelijktijdige klik (of een dubbele
      // netwerkretry) vindt dan geen rij meer en wordt met 409 geweigerd —
      // dit is de daadwerkelijke blokkade tegen dubbel versturen, niet alleen
      // de knop die in het dashboard uitgeschakeld wordt.
      const factuurId = parseInt(body.snelstartVersturenFactuurId, 10);
      if (!factuurId) { res.status(400).json({ error: 'id is verplicht' }); return; }
      try {
        const { rows: claimRows } = await sql`
          UPDATE facturen SET snelstart_status = 'bezig'
          WHERE id = ${factuurId} AND bedrijf_id = ${sessie.bedrijfId} AND snelstart_status IN ('niet_verstuurd', 'mislukt')
          RETURNING id
        `;
        if (!claimRows.length) {
          const { rows: bestaandeRows } = await sql`SELECT * FROM facturen WHERE id = ${factuurId} AND bedrijf_id = ${sessie.bedrijfId}`;
          if (!bestaandeRows.length) { res.status(404).json({ error: 'Factuur niet gevonden' }); return; }
          res.status(409).json({
            error: bestaandeRows[0].snelstart_status === 'verstuurd'
              ? 'Deze factuur is al naar Snelstart verstuurd.'
              : 'Deze factuur wordt op dit moment al naar Snelstart verstuurd.',
            record: toRecord(bestaandeRows[0])
          });
          return;
        }

        const { rows } = await sql`
          SELECT f.*, k.klantnaam, k.factuurpartij, k.adres AS klant_adres, k.postcode AS klant_postcode,
            k.stad AS klant_stad, k.email AS klant_email
          FROM facturen f JOIN klanten k ON k.id = f.klant_id WHERE f.id = ${factuurId} AND f.bedrijf_id = ${sessie.bedrijfId}
        `;
        const row = rows[0];
        const factuurVoorSnelstart = Object.assign(toRecord(row), {
          klantnaam: row.klantnaam,
          factuurpartij: row.factuurpartij,
          klantAdres: row.klant_adres,
          klantPostcode: row.klant_postcode,
          klantStad: row.klant_stad,
          klantEmail: row.klant_email
        });
        const omzetGrootboeknummer = omzetGrootboeknummerVoor(row.factuurpartij);

        try {
          if (!omzetGrootboeknummer) throw Object.assign(new Error('Geen omzetrekening bekend voor bedrijf ' + row.factuurpartij), { code: 'GEEN_GROOTBOEKNUMMER' });
          const resultaat = await verstuurVerkoopfactuurNaarSnelstart(factuurVoorSnelstart, omzetGrootboeknummer);
          const { rows: updated } = await sql`
            UPDATE facturen SET snelstart_status = 'verstuurd', snelstart_verzonden_op = now(),
              snelstart_boekstuk_id = ${resultaat.boekstukId || null}, snelstart_fout = NULL
            WHERE id = ${factuurId} RETURNING *
          `;
          res.status(200).json({ record: toRecord(updated[0]) });
        } catch (sendErr) {
          const { rows: mislukt } = await sql`
            UPDATE facturen SET snelstart_status = 'mislukt', snelstart_fout = ${String(sendErr && sendErr.message || sendErr)}
            WHERE id = ${factuurId} RETURNING *
          `;
          console.error('Versturen factuur naar Snelstart mislukt:', sendErr);
          res.status(502).json({ error: String(sendErr && sendErr.message || sendErr), record: toRecord(mislukt[0]) });
        }
      } catch (err) {
        console.error('Versturen naar Snelstart mislukt:', err);
        res.status(502).json({ error: 'Versturen mislukt', detail: String(err && err.message || err) });
      }
      return;
    }

    if (body.genereerHerinneringFactuurId) {
      const factuurId = parseInt(body.genereerHerinneringFactuurId, 10);
      if (!factuurId) { res.status(400).json({ error: 'genereerHerinneringFactuurId is ongeldig' }); return; }
      try {
        const { rows } = await sql`
          SELECT f.factuur_nummer, f.bedrag_incl, f.vervaldatum, k.klantnaam
          FROM facturen f
          JOIN klanten k ON k.id = f.klant_id
          WHERE f.id = ${factuurId} AND f.bedrijf_id = ${sessie.bedrijfId}
        `;
        if (!rows.length) { res.status(404).json({ error: 'Factuur niet gevonden' }); return; }
        const f = rows[0];
        const dagenTeLaat = dagenSindsVervaldatum(f.vervaldatum);

        let bericht;
        try {
          bericht = await genereerHerinneringstekst({
            klantnaam: f.klantnaam,
            factuurNummer: f.factuur_nummer,
            bedragLabel: `€ ${formatEuro(f.bedrag_incl)}`,
            vervaldatumLabel: f.vervaldatum || '(onbekend)',
            dagenTeLaat,
            bedrijfsnaam: sessie.naam
          });
        } catch (err) {
          if (err.code === 'NO_API_KEY') {
            res.status(500).json({ error: 'AI-herinnering is niet geconfigureerd (ANTHROPIC_API_KEY ontbreekt)' });
            return;
          }
          console.error('AI-herinnering mislukt:', err);
          res.status(502).json({ error: 'AI-herinnering mislukt', detail: String(err && err.message || err) });
          return;
        }
        res.status(200).json({ bericht, dagenTeLaat });
      } catch (err) {
        console.error('Genereren herinnering mislukt:', err);
        res.status(502).json({ error: 'Mislukt', detail: String(err && err.message || err) });
      }
      return;
    }

    if (body.crediterenFactuurId) {
      // Maakt een creditfactuur aan die een eerdere factuur crediteert —
      // juridisch gewoon een factuur (art. 35a Wet OB), met een eigen
      // doorlopend factuurnummer en een expliciete verwijzing naar het
      // origineel. Nooit de originele factuur aanpassen/verwijderen, altijd
      // een nieuwe, negatieve factuur ernaast.
      const origineelId = parseInt(body.crediterenFactuurId, 10);
      if (!origineelId) { res.status(400).json({ error: 'crediterenFactuurId is ongeldig' }); return; }

      const factuurNummer = str(body.factuurNummer);
      const reden = str(body.reden) || null;
      const teCrediteren = Array.isArray(body.prijsregels)
        ? body.prijsregels
            .map((r) => ({
              omschrijving: str(r && r.omschrijving),
              bedrag: Number(r && r.bedrag),
              btwPercentage: Number(r && r.btwPercentage) === 9 ? 9 : 21
            }))
            .filter((r) => r.omschrijving && Number.isFinite(r.bedrag) && r.bedrag > 0)
        : [];

      if (!factuurNummer || !teCrediteren.length) {
        res.status(400).json({ error: 'Factuurnummer en minstens één te crediteren bedrag zijn verplicht' });
        return;
      }

      let origineel;
      try {
        const { rows } = await sql`SELECT * FROM facturen WHERE id = ${origineelId} AND bedrijf_id = ${sessie.bedrijfId}`;
        if (!rows.length) { res.status(404).json({ error: 'Te crediteren factuur niet gevonden' }); return; }
        origineel = rows[0];
      } catch (err) {
        console.error('Ophalen te crediteren factuur mislukt:', err);
        res.status(502).json({ error: 'Ophalen mislukt', detail: String(err && err.message || err) });
        return;
      }

      // De bedragen die de gebruiker invoert zijn positief ("hoeveel wil je
      // crediteren"); in de creditfactuur zelf worden ze negatief opgeslagen
      // zodat sommen (openstaand saldo, KPI's, "gefactureerd van offerte")
      // vanzelf correct verrekenen zonder ergens een uitzondering voor een
      // "credit"-type te hoeven inbouwen.
      const genegeerdePrijsregels = teCrediteren.map((r) => ({ ...r, bedrag: -r.bedrag }));
      const totalen = berekenPrijsTotalen(genegeerdePrijsregels);
      const datumFactuur = str(body.datumFactuur) || vandaagISO();
      const token = crypto.randomBytes(9).toString('base64url');
      const omschrijving = `Creditfactuur op ${origineel.factuur_nummer || 'factuur ' + origineel.id}`;

      try {
        const { rows } = await sql`
          INSERT INTO facturen
            (klant_id, offerte_id, factuur_nummer, token, omschrijving, prijsregels, bedrag_excl, btw_bedrag, bedrag_incl,
             datum_factuur, vervaldatum, credit_van_factuur_id, credit_reden, bedrijf_id)
          VALUES
            (${origineel.klant_id}, ${origineel.offerte_id}, ${factuurNummer}, ${token}, ${omschrijving}, ${JSON.stringify(genegeerdePrijsregels)},
             ${totalen.subtotaal}, ${totalen.btwTotaal}, ${totalen.totaalIncl}, ${datumFactuur}, NULL, ${origineel.id}, ${reden}, ${sessie.bedrijfId})
          RETURNING *
        `;
        res.status(200).json({ record: toRecord(rows[0]) });
      } catch (err) {
        console.error('Aanmaken creditfactuur mislukt:', err);
        res.status(502).json({ error: 'Aanmaken mislukt', detail: String(err && err.message || err) });
      }
      return;
    }

    if (body.mailFactuurId) {
      const factuurId = parseInt(body.mailFactuurId, 10);
      if (!factuurId) { res.status(400).json({ error: 'mailFactuurId is ongeldig' }); return; }
      try {
        // Optioneel: een handmatig getypte of AI-voorgestelde tekst (bv. een
        // betalingsherinnering, zie genereerHerinneringFactuurId hierboven)
        // i.p.v. het standaard "hierbij ontvangt u..."-bericht.
        const result = await stuurFactuurMailIntern({ factuurId, baseUrl: getBaseUrl(req), customBericht: str(body.customBericht), bedrijfId: sessie.bedrijfId });
        res.status(200).json({ ok: true, verzondenOp: result.verzondenOp });
      } catch (err) {
        console.error('Mailen factuur mislukt:', err);
        if (err.status) {
          res.status(err.status).json(err.detail ? { error: err.message, detail: err.detail } : { error: err.message });
        } else {
          res.status(502).json({ error: 'Mailen mislukt', detail: String(err && err.message || err) });
        }
      }
      return;
    }

    if (body.markeerBetaaldFactuurId) {
      // Handmatig een factuur op "Betaald" zetten. Altijd nodig voor Rola
      // Timmerwerken (geen Mollie-koppeling, dus nooit een automatische
      // webhook-bevestiging, zie factuur-publiek.js) — en ook bruikbaar bij
      // JL Allround, want niet elke klant gebruikt de Mollie-betaallink; een
      // deel maakt gewoon los over. Verstuurt bij de eerste overgang naar
      // Betaald de bedankmail (zie stuurBetaalBevestigingMail hieronder),
      // dus het dashboard vraagt hier eerst expliciet bevestiging voor.
      const factuurId = parseInt(body.markeerBetaaldFactuurId, 10);
      if (!factuurId) { res.status(400).json({ error: 'markeerBetaaldFactuurId is ongeldig' }); return; }
      try {
        const { rows } = await sql`
          UPDATE facturen SET status = 'Betaald', betaald_op = now(), betaalmethode = 'handmatig'
          WHERE id = ${factuurId} AND bedrijf_id = ${sessie.bedrijfId} AND status <> 'Betaald'
          RETURNING *
        `;
        if (!rows.length) {
          const { rows: bestaand } = await sql`SELECT * FROM facturen WHERE id = ${factuurId} AND bedrijf_id = ${sessie.bedrijfId}`;
          if (!bestaand.length) { res.status(404).json({ error: 'Factuur niet gevonden' }); return; }
          // Al betaald (bv. dubbelklik of tweede tabblad) — geen fout, gewoon
          // de huidige (al betaalde) factuur teruggeven. Geen nieuwe
          // bedankmail: die is al verstuurd bij de eerste overgang naar Betaald.
          res.status(200).json({ record: toRecord(bestaand[0]) });
          return;
        }
        // Dit is de eerste keer dat deze factuur op Betaald komt te staan —
        // nu pas (en precies één keer) de bedankmail met betaalde PDF sturen.
        await stuurBetaalBevestigingMail({ factuurId, baseUrl: getBaseUrl(req) });
        res.status(200).json({ record: toRecord(rows[0]) });
      } catch (err) {
        console.error('Handmatig markeren als betaald mislukt:', err);
        res.status(502).json({ error: 'Markeren als betaald mislukt', detail: String(err && err.message || err) });
      }
      return;
    }

    if (body.type === 'planTermijnen') {
      const offerteId = parseInt(body.offerteId, 10);
      const regels = Array.isArray(body.regels) ? body.regels : [];
      if (!offerteId || !regels.length) {
        res.status(400).json({ error: 'offerteId en minstens één termijn zijn verplicht' });
        return;
      }

      const schoneRegels = [];
      for (const r of regels) {
        const percentage = Number(r && r.percentage);
        const verstuurdatum = str(r && r.verstuurdatum);
        const vervaldatumRegel = str(r && r.vervaldatum);
        if (!percentage || percentage <= 0 || percentage > 100 || !verstuurdatum || !vervaldatumRegel) {
          res.status(400).json({ error: 'Elke termijn heeft een geldig percentage (1-100), verstuurdatum en vervaldatum nodig' });
          return;
        }
        if (vervaldatumRegel < verstuurdatum) {
          res.status(400).json({ error: 'De vervaldatum van een termijn kan niet vóór de verstuurdatum liggen' });
          return;
        }
        schoneRegels.push({ percentage, omschrijving: str(r && r.omschrijving) || null, verstuurdatum, vervaldatum: vervaldatumRegel });
      }

      try {
        const samenvatting = await haalOfferteSamenvattingOp(offerteId, sessie.bedrijfId);
        if (!samenvatting) { res.status(404).json({ error: 'Offerte niet gevonden' }); return; }

        // De optelsom mag, samen met wat er al gepland staat, niet boven wat
        // nog openstaat op de offerte komen — zelfde soort check als bij een
        // directe termijnfactuur (zie maakTermijnFactuur), nu vooraf over de
        // hele nieuwe planning heen.
        const { rows: bestaandePlanningen } = await sql`
          SELECT COALESCE(SUM(percentage), 0) AS totaal FROM factuur_planningen WHERE offerte_id = ${offerteId} AND bedrijf_id = ${sessie.bedrijfId} AND status = 'gepland'
        `;
        const alGepland = Number(bestaandePlanningen[0].totaal) || 0;
        const nieuwTotaal = schoneRegels.reduce((s, r) => s + r.percentage, 0);
        const totaalBedragNieuwEnGepland = (alGepland + nieuwTotaal) / 100 * samenvatting.offerteTotaalIncl;
        if (totaalBedragNieuwEnGepland > samenvatting.openstaand + 0.01) {
          res.status(400).json({
            error: `Deze planning (samen met al geplande termijnen) komt boven wat nog openstaat op deze offerte (€ ${formatEuro(samenvatting.openstaand)}).`
          });
          return;
        }

        const ingevoegd = [];
        for (const r of schoneRegels) {
          const { rows } = await sql`
            INSERT INTO factuur_planningen (offerte_id, percentage, omschrijving, verstuurdatum, vervaldatum, bedrijf_id)
            VALUES (${offerteId}, ${r.percentage}, ${r.omschrijving}, ${r.verstuurdatum}, ${r.vervaldatum}, ${sessie.bedrijfId})
            RETURNING *
          `;
          ingevoegd.push(toPlanningRecord(rows[0]));
        }
        res.status(200).json({ records: ingevoegd });
      } catch (err) {
        console.error('Plannen van termijnen mislukt:', err);
        res.status(502).json({ error: 'Plannen mislukt', detail: String(err && err.message || err) });
      }
      return;
    }

    if (body.meerwerkVoorbeeldMaken) {
      // Stap 1 van een meerwerkfactuur met AI-omschrijving: van losse
      // aantekeningen een nette omschrijving laten maken én meteen een
      // PDF-voorbeeld van de hele factuur renderen — er wordt hier nog
      // niets opgeslagen. Pas na "Akkoord, factuur aanmaken" (gewoon de
      // bestaande type:'meerwerk'-actie hierboven, met de goedgekeurde
      // omschrijving erbij) komt de factuur er echt.
      const klantId = parseInt(body.klantId, 10);
      const ruweTekst = str(body.ruweTekst);
      if (!klantId) {
        res.status(400).json({ error: 'klantId is verplicht' });
        return;
      }

      let klant;
      try {
        const { rows } = await sql`SELECT * FROM klanten WHERE id = ${klantId} AND bedrijf_id = ${sessie.bedrijfId}`;
        if (!rows.length) { res.status(404).json({ error: 'Klant niet gevonden' }); return; }
        klant = rows[0];
      } catch (err) {
        console.error('Ophalen klant mislukt:', err);
        res.status(502).json({ error: 'Ophalen klant mislukt', detail: String(err && err.message || err) });
        return;
      }

      // Geen losse aantekeningen ingevuld (bv. omdat alles al via een
      // gekozen meerwerkformulier is ingevuld, zie vulMeerwerkFormulierIn in
      // dashboard.html) — dan is er niets voor de AI om te herschrijven, en
      // is een lege omschrijvingHtml een prima, geldig PDF-voorbeeld (precies
      // zoals de echte factuur er dan ook uitziet, zie de "zonder
      // AI-omschrijving"-aanmaak hieronder).
      let omschrijvingHtml = '';
      if (ruweTekst) {
        try {
          const resultaat = await genereerMeerwerkOmschrijving({ ruweTekst, feedback: str(body.feedback), bedrijfsnaam: sessie.naam });
          omschrijvingHtml = resultaat.omschrijvingHtml;
        } catch (err) {
          if (err.code === 'NO_API_KEY') {
            res.status(500).json({ error: 'AI-generatie is niet geconfigureerd (ANTHROPIC_API_KEY ontbreekt)' });
            return;
          }
          console.error('AI-omschrijving meerwerk mislukt:', err);
          res.status(502).json({ error: 'Voorstel maken mislukt', detail: String(err && err.message || err) });
          return;
        }
      }

      // omschrijvingHtml zelf blijft hier bewust de kale AI-tekst (zonder
      // formulierreferentie) — dat is wat de client straks als
      // werkzaamhedenHtml teruggeeft bij "Akkoord, factuur aanmaken" (de
      // echte type:'meerwerk'-actie hieronder), die de referentieregel
      // zelf nog een keer (en alleen daar) toevoegt. Alleen de hier
      // gerenderde PDF-vóórbeeld krijgt 'm alvast te zien, zodat voorbeeld en
      // uiteindelijke factuur er straks hetzelfde uitzien.
      const formulierReferentieHtml = await meerwerkFormulierReferentieHtml(parseInt(body.meerwerkFormulierId, 10), klantId, sessie.bedrijfId);

      const prijsregels = schoonPrijsregels(body.prijsregels);

      const factuurHtml = fillFactuurTemplate({
        klantnaam: klant.klantnaam || '',
        adres: klant.adres || '',
        postcodePlaats: [klant.postcode, klant.stad].filter(Boolean).join(' '),
        factuurNummer: str(body.factuurNummer) || '(concept)',
        datumFactuur: fmtNLvanISO(str(body.datumFactuur) || vandaagISO()),
        vervaldatum: fmtNLvanISO(str(body.vervaldatum) || plusDagenISO(14)),
        offerteNummer: null,
        projectTitel: 'Meerwerk',
        prijsregels,
        factuurpartij: klant.factuurpartij,
        magOnlineBetalen: false,
        werkzaamhedenHtml: formulierReferentieHtml + omschrijvingHtml,
        bedrijfsnaam: sessie.naam,
        logoUrl: sessie.logoUrl,
        accentKleur: sessie.accentKleur,
        lettertype: sessie.lettertype,
        opdrachtnemer: sessie.slug !== 'rjbouwgroep' ? {
          naam: sessie.naam,
          adres: sessie.adres || '',
          postcodePlaats: [sessie.postcode, sessie.stad].filter(Boolean).join(' '),
          kvk: sessie.kvkNummer || '',
          btwNummer: sessie.btwNummer || '',
          iban: sessie.iban || ''
        } : undefined
      });

      try {
        const pdfBuffer = await renderHtmlToPdf(factuurHtml, getBaseUrl(req));
        res.status(200).json({ omschrijvingHtml, pdfBase64: pdfBuffer.toString('base64') });
      } catch (err) {
        console.error('Genereren PDF-voorbeeld meerwerk mislukt:', err);
        res.status(502).json({ error: 'PDF-voorbeeld maken mislukt', detail: String(err && err.message || err) });
      }
      return;
    }

    if (body.type === 'meerwerk') {
      // Losse meerwerkfactuur: niet gekoppeld aan een offerte(percentage).
      // omschrijving is een korte, overkoepelende naam (getoond in de lijst
      // in het dashboard); prijsregels zijn de daadwerkelijke factuurregels
      // (één of meerdere, zelfde formulier als bij een gewone factuur) en
      // bepalen samen het gefactureerde bedrag. werkzaamhedenHtml is
      // optioneel: de al door de medewerker goedgekeurde AI-omschrijving
      // (zie meerwerkVoorbeeldMaken hierboven) — wordt als apart blok boven
      // de prijs getoond, zie factuur-template.js. Is er geen AI-omschrijving
      // (de medewerker klikte direct op "Factuur aanmaken (zonder
      // AI-omschrijving)" zonder eerst een voorbeeld te maken) maar wél iets
      // getypt in het "losse aantekeningen"-veld, dan komt die tekst alsnog
      // op de factuur te staan — gewoon als platte tekst, in plaats van
      // stilletjes te verdwijnen.
      const klantId = parseInt(body.klantId, 10);
      const omschrijving = str(body.omschrijving);
      const factuurNummer = str(body.factuurNummer) || null;
      const ruweTekstZonderAi = str(body.ruweTekst);
      const werkzaamhedenBody = str(body.werkzaamhedenHtml) || (ruweTekstZonderAi ? paragraphsHtml(ruweTekstZonderAi) : '');
      const prijsregels = schoonPrijsregels(body.prijsregels);

      if (!klantId || !omschrijving || !factuurNummer || !prijsregels.length) {
        res.status(400).json({ error: 'Klant, omschrijving, factuurnummer en minstens één (geldige) prijsregel zijn verplicht' });
        return;
      }

      // De referentieregel wordt hier (en alleen hier, op de echte factuur)
      // toegevoegd — niet al in het PDF-voorbeeld-antwoord hierboven (zie de
      // toelichting daar), zodat 'm nooit per ongeluk dubbel op de factuur
      // terechtkomt als de medewerker eerst een voorbeeld heeft gemaakt.
      const formulierReferentieHtml = await meerwerkFormulierReferentieHtml(parseInt(body.meerwerkFormulierId, 10), klantId, sessie.bedrijfId);
      const werkzaamhedenHtml = (formulierReferentieHtml + werkzaamhedenBody) || null;

      try {
        const { rows: klantRows } = await sql`SELECT id FROM klanten WHERE id = ${klantId} AND bedrijf_id = ${sessie.bedrijfId}`;
        if (!klantRows.length) { res.status(404).json({ error: 'Klant niet gevonden' }); return; }
      } catch (err) {
        console.error('Ophalen klant mislukt:', err);
        res.status(502).json({ error: 'Ophalen klant mislukt', detail: String(err && err.message || err) });
        return;
      }

      const totalen = berekenPrijsTotalen(prijsregels);
      const datumFactuur = str(body.datumFactuur) || vandaagISO();
      const vervaldatum = str(body.vervaldatum) || plusDagenISO(14);
      const token = crypto.randomBytes(9).toString('base64url');

      try {
        const { rows } = await sql`
          INSERT INTO facturen
            (klant_id, offerte_id, factuur_nummer, token, omschrijving, prijsregels, bedrag_excl, btw_bedrag, bedrag_incl, datum_factuur, vervaldatum, werkzaamheden_html, bedrijf_id)
          VALUES
            (${klantId}, NULL, ${factuurNummer}, ${token}, ${omschrijving}, ${JSON.stringify(prijsregels)},
             ${totalen.subtotaal}, ${totalen.btwTotaal}, ${totalen.totaalIncl}, ${datumFactuur}, ${vervaldatum}, ${werkzaamhedenHtml}, ${sessie.bedrijfId})
          RETURNING *
        `;
        // Het gekozen meerwerkformulier (indien van toepassing) is nu
        // gefactureerd — sluit 'm af zodat nieuw meerwerk vanzelf in een
        // vers formulier terechtkomt (zie zorgVoorOpenMeerwerkFormulier in
        // klanten.js) en dit formulier niet nog een keer te kiezen is bij
        // "Meerwerk factuur aanmaken" (zie meerwerkFormulierSelectHtml in
        // dashboard.html, die alleen niet-gefactureerde formulieren toont).
        const meerwerkFormulierIdNum = parseInt(body.meerwerkFormulierId, 10);
        if (meerwerkFormulierIdNum) {
          await sql`
            UPDATE meerwerk_formulieren
            SET gesloten_op = COALESCE(gesloten_op, now()), gefactureerd_op = now()
            WHERE id = ${meerwerkFormulierIdNum} AND klant_id = ${klantId} AND bedrijf_id = ${sessie.bedrijfId}
          `;
        }
        res.status(200).json({ record: toRecord(rows[0]) });
      } catch (err) {
        console.error('Aanmaken meerwerkfactuur mislukt:', err);
        res.status(502).json({ error: 'Aanmaken mislukt', detail: String(err && err.message || err) });
      }
      return;
    }

    // Nieuwe (termijn)factuur aanmaken op basis van een percentage van de offerte.
    const offerteId = parseInt(body.offerteId, 10);
    const percentage = Number(body.percentage);
    const factuurNummer = str(body.factuurNummer) || null;

    if (!offerteId || !factuurNummer || !percentage || percentage <= 0 || percentage > 100) {
      res.status(400).json({ error: 'offerteId, factuurNummer en een geldig percentage (1-100) zijn verplicht' });
      return;
    }

    try {
      const factuurRow = await maakTermijnFactuur({
        offerteId,
        percentage,
        omschrijving: str(body.omschrijving),
        factuurNummer,
        datumFactuur: str(body.datumFactuur),
        vervaldatum: str(body.vervaldatum),
        bedrijfId: sessie.bedrijfId
      });
      res.status(200).json({ record: toRecord(factuurRow) });
    } catch (err) {
      if (err.validation) { res.status(err.status || 400).json({ error: err.message }); return; }
      console.error('Aanmaken factuur mislukt:', err);
      res.status(502).json({ error: 'Aanmaken mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  if (req.method === 'DELETE') {
    // In de praktijk stuurt het dashboard deze altijd als query-param mee,
    // nooit als body — readJsonBody() dus alleen als fallback, zodat een
    // eventuele aanroep met body niet stilzwijgend breekt.
    const deleteBody = await readJsonBody(req);
    const planningId = parseInt((req.query && req.query.planningId) || deleteBody.planningId, 10);
    if (planningId) {
      try {
        const { rows } = await sql`SELECT status FROM factuur_planningen WHERE id = ${planningId} AND bedrijf_id = ${sessie.bedrijfId}`;
        if (!rows.length) { res.status(404).json({ error: 'Niet gevonden' }); return; }
        if (rows[0].status === 'verzonden') {
          res.status(409).json({ error: 'Deze termijn is al verzonden en kan niet meer verwijderd worden.' });
          return;
        }
        await sql`DELETE FROM factuur_planningen WHERE id = ${planningId} AND bedrijf_id = ${sessie.bedrijfId}`;
        res.status(200).json({ ok: true });
      } catch (err) {
        console.error('Verwijderen planning mislukt:', err);
        res.status(502).json({ error: 'Verwijderen mislukt', detail: String(err && err.message || err) });
      }
      return;
    }

    const id = parseInt((req.query && req.query.id) || deleteBody.id, 10);
    if (!id) {
      res.status(400).json({ error: 'id is verplicht' });
      return;
    }
    try {
      // Een betaalde factuur is een fiscaal document (bewaarplicht) — die mag
      // normaal niet zomaar verdwijnen; verkeerd bedrag? Crediteer met een
      // nieuwe factuur i.p.v. de oorspronkelijke te wissen. Voor het geval
      // een factuur per ongeluk als betaald gemarkeerd raakt (bv. een
      // Mollie-testbetaling op een echte factuur) kan het dashboard dit
      // bewust doorbreken, maar alleen met een expliciete bevestiging
      // (?bevestigBetaaldeVerwijdering=1) — nooit stilzwijgend.
      const bevestigd = (req.query && req.query.bevestigBetaaldeVerwijdering === '1')
        || deleteBody.bevestigBetaaldeVerwijdering === true;
      const { rows: bestaande } = await sql`SELECT status FROM facturen WHERE id = ${id} AND bedrijf_id = ${sessie.bedrijfId}`;
      if (!bestaande.length) {
        res.status(404).json({ error: 'Niet gevonden' });
        return;
      }
      if (bestaande[0].status === 'Betaald' && !bevestigd) {
        res.status(409).json({ error: 'Een betaalde factuur kan niet zonder bevestiging verwijderd worden.' });
        return;
      }
      await sql`DELETE FROM facturen WHERE id = ${id} AND bedrijf_id = ${sessie.bedrijfId}`;
      res.status(200).json({ ok: true });
    } catch (err) {
      console.error('Verwijderen factuur mislukt:', err);
      res.status(502).json({ error: 'Verwijderen mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  res.setHeader('Allow', 'GET, POST, DELETE');
  res.status(405).json({ error: 'Method not allowed' });
};

// bodyParser uit: de mailStatusWebhook-route heeft de ruwe request-body
// nodig om de Resend-signature te verifiëren (zie handleMailStatusWebhook
// hierboven). De rest van dit bestand leest zijn JSON-body daarom zelf via
// readJsonBody() in plaats van via het normaal automatisch geparste req.body.
module.exports.config = { api: { bodyParser: false } };
