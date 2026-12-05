// Vercel serverless functie: documenten (facturen, offerte-PDF's, getekende
// voorwaarden) per klant. Bestanden worden opgeslagen in Vercel Blob (koppel
// dit onder Storage aan het project, net als de Postgres-database). We laten
// @vercel/blob zelf de credentials regelen (OIDC + BLOB_STORE_ID, of het
// oudere BLOB_READ_WRITE_TOKEN) in plaats van hier zelf op een specifieke
// env var te controleren — welke Vercel precies aanmaakt is niet aan ons.
// Alleen toegankelijk met een geldige dashboard-sessie — met één
// uitzondering: de inkoopMailWebhook-
// route hieronder, die door Resend zelf wordt aangeroepen (zie de svix-
// signature-verificatie daar) en dus geen sessie heeft.
//
// bodyParser staat uit (zie module.exports.config onderaan) omdat de webhook
// de EXACTE ruwe request-body nodig heeft om de signature te verifiëren —
// alle andere routes lezen hun JSON-body daarom zelf via readJsonBody().

const { put, del, get } = require('@vercel/blob');
const { Resend } = require('resend');
const { requireSession } = require('./_lib/auth');
const { sql, ensureSchema } = require('./_lib/db');
const { berekenPrijsTotalen } = require('./_lib/prijs-helpers');
const { ontleedInkoopfactuur, zoekVergelijkbareRekening } = require('./_lib/inkoop-factuur-ai');
const { GROOTBOEKREKENINGEN, BEDRIJVEN, grootboekrekeningenVoor, grootboekrekeningNaam } = require('./_lib/grootboekrekeningen');
const { verstuurInkoopfactuurNaarSnelstart } = require('./_lib/snelstart');

const PRULLENBAK_BEWAARTERMIJN_DAGEN = 30;

function toRecord(row) {
  return {
    id: String(row.id),
    klantId: String(row.klant_id),
    type: row.type,
    bestandsnaam: row.bestandsnaam,
    // Nooit de kale (publieke) Blob-URL teruggeven — die zou dan voor
    // iedereen die de link ooit te pakken krijgt bereikbaar zijn, ook zonder
    // in te loggen. In plaats daarvan een link naar dit endpoint zelf, dat
    // wél een geldige dashboard-sessie vereist (zie ?download= hieronder) en
    // het bestand zelf ophaalt en doorstuurt.
    url: '/api/documenten?download=' + row.id,
    geuploadOp: row.geupload_op,
    verwijderdOp: row.verwijderd_op
  };
}

function toInkoopRecord(row) {
  return {
    id: String(row.id),
    klantId: row.klant_id != null ? String(row.klant_id) : null,
    algemeneCategorie: row.algemene_categorie,
    leverancier: row.leverancier,
    leveranciersfactuurnummer: row.leveranciersfactuurnummer,
    omschrijving: row.omschrijving,
    prijsregels: parsePrijsregels(row.prijsregels),
    bedragExcl: Number(row.bedrag_excl),
    btwPercentage: Number(row.btw_percentage),
    btwSoort: row.btw_soort,
    grootboekCategorie: row.grootboek_categorie,
    btwBedrag: Number(row.btw_bedrag),
    bedragIncl: Number(row.bedrag_incl),
    factuurdatum: row.factuurdatum,
    factuurpartij: row.factuurpartij,
    grootboeknummer: row.grootboeknummer,
    grootboeknummerVoorstellen: parseGrootboekVoorstellen(row.grootboeknummer_voorstellen),
    bestandsnaam: row.bestandsnaam,
    url: row.blob_url ? ('/api/documenten?downloadInkoop=' + row.id) : null,
    status: row.status,
    afzender: row.afzender,
    aiOpmerking: row.ai_opmerking,
    aangemaaktOp: row.aangemaakt_op,
    // Zelfde Snelstart-status-machine als bij verkoopfacturen, zie
    // facturen.js — snelstartStatus is 'niet_verstuurd' | 'bezig' | 'verstuurd' | 'mislukt'.
    snelstartStatus: row.snelstart_status || 'niet_verstuurd',
    snelstartVerzondenOp: row.snelstart_verzonden_op || null,
    snelstartBoekstukId: row.snelstart_boekstuk_id || null,
    snelstartFout: row.snelstart_fout || null
  };
}

// Zelfde lijst als WERKNEMERS in dashboard.html — hou deze twee gelijk als
// er ooit een derde medewerker bijkomt, anders wijst de server een geldige
// naam uit het dashboard af.
const WERKNEMERS = ['Ronald', 'Joey'];

function toUrenRecord(row) {
  const dagen = {
    ma: Number(row.uren_ma) || 0,
    di: Number(row.uren_di) || 0,
    wo: Number(row.uren_wo) || 0,
    do: Number(row.uren_do) || 0,
    vr: Number(row.uren_vr) || 0,
    za: Number(row.uren_za) || 0,
    zo: Number(row.uren_zo) || 0
  };
  return {
    id: String(row.id),
    klantId: String(row.klant_id),
    medewerker: row.medewerker,
    weekStart: row.week_start,
    dagen: dagen,
    totaalUren: Math.round((dagen.ma + dagen.di + dagen.wo + dagen.do + dagen.vr + dagen.za + dagen.zo) * 100) / 100,
    omschrijving: row.omschrijving,
    aangemaaktOp: row.aangemaakt_op
  };
}

// Ruimt prullenbak-documenten op die al langer dan de bewaartermijn geleden
// "verwijderd" zijn: haalt eerst het bestand uit Blob-storage weg en
// verwijdert daarna pas de rij. Wordt aan het begin van elke aanroep gedaan
// (geen aparte cronjob nodig) — normaal gesproken zijn er geen kandidaten,
// dus dit kost dan alleen één simpele SELECT.
async function verwijderOudePrullenbakDocumenten() {
  const { rows } = await sql`
    SELECT id, blob_url FROM klant_documenten
    WHERE verwijderd_op IS NOT NULL AND verwijderd_op < now() - make_interval(days => ${PRULLENBAK_BEWAARTERMIJN_DAGEN})
  `;
  if (!rows.length) return;

  await Promise.all(rows.map(async (r) => {
    await del(r.blob_url).catch((err) => console.error('Verwijderen blob (prullenbak) mislukt:', err));
    await sql`DELETE FROM klant_documenten WHERE id = ${r.id}`;
  }));
}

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

// Zelfde aanpak als parsePrijsregels elders (offertes.js/facturen.js): JSON
// als TEXT opgeslagen, zelf ge(de)serialiseerd i.p.v. een jsonb-kolomtype.
function parseGrootboekVoorstellen(json) {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    return [];
  }
}

// Zelfde aanpak als parsePrijsregels in facturen.js/offertes.js: JSON als
// TEXT opgeslagen, zelf ge(de)serialiseerd i.p.v. een jsonb-kolomtype.
function parsePrijsregels(json) {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    return [];
  }
}

// Zelfde opschoonlogica als schoonPrijsregels in facturen.js, maar dan met
// 0% als geldig btw-tarief (bij inkoop komt dat regelmatig voor: een
// pallet-/statiegeldregel op 0% naast bouwmateriaal op 21%, of een hele
// factuur met verlegde/geen btw) — facturen.js laat 0 bewust vallen terug op
// 21%, want dat is daar nooit een geldig tarief voor RJ Bouwgroeps eigen
// verkoopfacturen.
function schoonInkoopPrijsregels(input) {
  return Array.isArray(input)
    ? input
        .map((r) => ({
          omschrijving: typeof (r && r.omschrijving) === 'string' ? r.omschrijving.trim() : '',
          bedrag: Number(r && r.bedrag),
          btwPercentage: Number(r && r.btwPercentage) === 9 ? 9 : (Number(r && r.btwPercentage) === 0 ? 0 : 21)
        }))
        // "!== 0" i.p.v. "> 0": een creditfactuur van een leverancier (bv. een
        // retour of een correctie) heeft negatieve bedragen — die moeten hier
        // doorkomen, anders verdwijnt zo'n factuur als lege/€0-regel en wordt
        // het minbedrag nergens (ook niet bij de gekoppelde klant) verrekend.
        // Zie ook bouwPrijsSectieHtml in prijs-helpers.js, die om dezelfde
        // reden al "!== 0" gebruikt voor creditfacturen aan klanten.
        .filter((r) => r.omschrijving && Number.isFinite(r.bedrag) && r.bedrag !== 0)
    : [];
}

function normaliseerBtwSoort(value) {
  return value === 'verlegd' || value === 'geen_btw' ? value : 'normaal';
}

function normaliseerFactuurpartij(value) {
  return value === 'jl' || value === 'rola' ? value : null;
}

// AI-voorstellen komen als [{nummer, reden}] terug (zie inkoop-factuur-ai.js)
// en worden zo ook naar de database geschreven; wat vanuit het dashboard
// terugkomt via een formulier kan alleen {nummer, naam} zijn (geen reden
// meer relevant na het opslaan) — in allebei de gevallen nemen we alleen het
// nummer serieus en zoeken de naam zelf op in het eigen rekeningschema, nooit
// een meegestuurde naam vertrouwen.
function normaliseerGrootboekVoorstellen(waarde, factuurpartij) {
  if (!Array.isArray(waarde) || !factuurpartij) return [];
  const chart = grootboekrekeningenVoor(factuurpartij);
  return waarde
    .map((v) => chart.find((r) => r.nummer === String(v && v.nummer)))
    .filter(Boolean)
    .slice(0, 3);
}

// Alleen PDF/foto-bijlagen zijn kandidaat-inkoopfacturen — andere bijlagen
// (bv. een handtekening-afbeelding in de mailhandtekening) negeren we.
function isFactuurBijlage(bestandsnaam) {
  return !!bestandsnaam && /\.(pdf|jpe?g|png)$/i.test(bestandsnaam);
}

// De content-type die een mailserver bij een bijlage meestuurt is niet altijd
// betrouwbaar (soms generiek zoals "application/octet-stream", soms met extra
// parameters) — de bestandsextensie liegt niet, dus die krijgt voorrang. Dit
// was de meest waarschijnlijke reden dat een per e-mail binnengekomen PDF
// slecht (of helemaal niet) werd uitgelezen: bij een verkeerd media_type wijst
// Claude's API het bestand af en blijft de factuur met lege velden staan.
function mediaTypeVoor(bestandsnaam, gerapporteerdType) {
  const naam = String(bestandsnaam || '').toLowerCase();
  if (naam.endsWith('.pdf')) return 'application/pdf';
  if (naam.endsWith('.png')) return 'image/png';
  if (naam.endsWith('.jpg') || naam.endsWith('.jpeg')) return 'image/jpeg';
  return gerapporteerdType || 'application/pdf';
}

// Leest één factuurbestand met AI uit, zet het in Blob-opslag en slaat het op
// als "ter controle"-inkoopfactuur (nog zonder klant). Gebruikt door zowel de
// mailwebhook hieronder als de handmatige sleep-meerdere-facturen-upload
// (zie de terControleUpload-route) — dezelfde afhandeling, alleen de bron van
// het bestand verschilt (e-mailbijlage vs. rechtstreeks geüpload bestand).
// Faalt de AI-uitleg, dan komt de factuur alsnog (met lege velden) in de
// ter-controle-wachtrij terecht, nooit stilzwijgend verloren — maar zegt de
// AI expliciet dat het bijgevoegde bestand helemaal geen inkoopfactuur is
// (bv. een meegestuurde reclame-afbeelding of ongerelateerde bijlage in een
// e-mail), dan wordt er bewust niets opgeslagen: anders vervuilt elke
// niet-factuur-bijlage die toevallig binnenkomt de wachtrij, terwijl 'm
// toch nooit iemand zou accepteren.
async function slaTerControleInkoopfactuurOp({ bestandsnaam, buffer, mediaType, afzender, resendAttachmentId, bedrijfId }) {
  let gegevens = {};
  try {
    gegevens = await ontleedInkoopfactuur({ base64Data: buffer.toString('base64'), mediaType: mediaTypeVoor(bestandsnaam, mediaType) });
  } catch (err) {
    console.error('Ter-controle-inkoopfactuur: AI-uitlezen mislukt (velden blijven leeg, wel ter controle opgeslagen):', err);
  }

  if (gegevens.isInkoopfactuur === false) {
    console.log('Ter-controle-inkoopfactuur overgeslagen (AI: geen inkoopfactuur):', bestandsnaam, '—', gegevens.aiOpmerking || '(geen toelichting)');
    return { skipped: true, reden: gegevens.aiOpmerking || 'Dit bestand lijkt geen inkoopfactuur te zijn.' };
  }

  const blob = await put(`inkoopfacturen/ter-controle/${Date.now()}-${bestandsnaam}`, buffer, {
    access: 'private',
    addRandomSuffix: true
  });

  const btwSoort = normaliseerBtwSoort(gegevens.btwSoort);
  const leverancier = gegevens.leverancier || ('Onbekend (' + afzender + ')');
  const prijsregels = schoonInkoopPrijsregels(gegevens.prijsregels);
  // Btw-soort 'verlegd'/'geen_btw' betekent per definitie 0% over de hele
  // factuur — ook als AI de regels toch op een ander tarief zette (zou niet
  // moeten gebeuren, maar dit voorkomt dat zo'n vergissing alsnog btw
  // berekent die niet op de factuur staat).
  const prijsregelsVoorOpslag = btwSoort === 'normaal' ? prijsregels : prijsregels.map((r) => Object.assign({}, r, { btwPercentage: 0 }));
  const totalen = berekenPrijsTotalen(prijsregelsVoorOpslag);
  const gebruikteTarieven = Array.from(new Set(prijsregelsVoorOpslag.map((r) => r.btwPercentage)));
  const btwPercentageVoorOpslag = gebruikteTarieven.length === 1 ? gebruikteTarieven[0] : 21;
  const factuurpartij = ['jl', 'rola'].includes(gegevens.factuurpartij) ? gegevens.factuurpartij : null;
  const voorstellen = Array.isArray(gegevens.grootboeknummerVoorstellen) ? gegevens.grootboeknummerVoorstellen : [];
  const grootboeknummer = voorstellen.length ? voorstellen[0].nummer : null;

  const { rows } = await sql`
    INSERT INTO inkoop_facturen
      (klant_id, leverancier, leveranciersfactuurnummer, omschrijving, prijsregels, bedrag_excl, btw_percentage, btw_soort,
       grootboek_categorie, ai_opmerking, btw_bedrag, bedrag_incl, factuurdatum, bestandsnaam, blob_url, status, afzender, resend_attachment_id,
       factuurpartij, grootboeknummer, grootboeknummer_voorstellen, bedrijf_id)
    VALUES
      (NULL, ${leverancier}, ${gegevens.leveranciersfactuurnummer || null}, ${gegevens.omschrijving || null}, ${JSON.stringify(prijsregelsVoorOpslag)}, ${totalen.subtotaal},
       ${btwPercentageVoorOpslag}, ${btwSoort}, ${gegevens.grootboekCategorie || null}, ${gegevens.aiOpmerking || null}, ${totalen.btwTotaal}, ${totalen.totaalIncl},
       ${gegevens.factuurdatum || new Date().toISOString().slice(0, 10)},
       ${bestandsnaam}, ${blob.url}, 'ter_controle', ${afzender}, ${resendAttachmentId || null},
       ${factuurpartij}, ${grootboeknummer}, ${JSON.stringify(voorstellen)}, ${bedrijfId})
    RETURNING *
  `;
  return rows[0];
}

// Ontvangt de "email.received"-webhook van Resend zodra er een e-mail
// binnenkomt op het inkoop-adres (zie de setup-uitleg voor info@rjbouwgroep.nl
// — in de praktijk een los onderdomein met forwarding, niet info@ zelf, om de
// bestaande inbox niet te verstoren). Elke PDF/foto-bijlage wordt met AI
// uitgelezen (zie _lib/inkoop-factuur-ai.js) en als "ter controle"-
// inkoopfactuur opgeslagen (nog zonder klant) — pas zichtbaar/bruikbaar nadat
// iemand 'm in het Inkopen-tabblad accepteert of verwijdert.
async function handleInkoopMailWebhook(req, res) {
  const webhookSecret = process.env.RESEND_WEBHOOK_SECRET;
  const apiKey = process.env.RESEND_API_KEY;
  if (!webhookSecret || !apiKey) {
    console.error('Inkoop-mailwebhook: RESEND_WEBHOOK_SECRET/RESEND_API_KEY niet geconfigureerd');
    res.status(500).json({ error: 'Server misconfigured' });
    return;
  }

  const rawBody = (await readRawBody(req)).toString('utf8');
  const svixId = req.headers['svix-id'];
  const svixTimestamp = req.headers['svix-timestamp'];
  const svixSignature = req.headers['svix-signature'];

  const resend = new Resend(apiKey);
  let event;
  try {
    event = resend.webhooks.verify({
      payload: rawBody,
      headers: { id: svixId, timestamp: svixTimestamp, signature: svixSignature },
      webhookSecret
    });
  } catch (err) {
    console.error('Inkoop-mailwebhook: ongeldige signature:', err);
    res.status(401).json({ error: 'Ongeldige signature' });
    return;
  }

  // Meteen 200 teruggeven zodra de signature klopt: Resend verwacht een
  // snelle respons en probeert anders (onnodig) opnieuw. Andere event-types
  // dan email.received negeren we simpelweg.
  if (event.type !== 'email.received') {
    res.status(200).json({ ok: true, skipped: true });
    return;
  }

  try {
    await ensureSchema();
  } catch (err) {
    console.error('Inkoop-mailwebhook: database niet bereikbaar:', err);
    res.status(500).json({ error: 'Server misconfigured' });
    return;
  }

  // Eén gedeeld inkoop-mailadres voor het hele platform (nog geen eigen
  // adres per bedrijf, zie de toelichting bovenaan dit bestand) — tot dat
  // gebouwd is komt elke binnengekomen inkoopfactuur voorlopig bij RJ
  // Bouwgroep terecht, net als de publieke aanvraagformulieren zonder
  // ?bedrijf=-parameter (zie aanvragen.js).
  const { rows: rjBouwgroepRows } = await sql`SELECT id FROM bedrijven WHERE slug = 'rjbouwgroep'`;
  if (!rjBouwgroepRows.length) {
    console.error('Inkoop-mailwebhook: bedrijf "rjbouwgroep" niet gevonden');
    res.status(500).json({ error: 'Server misconfigured' });
    return;
  }
  const bedrijfId = rjBouwgroepRows[0].id;

  const data = event.data;
  const bijlagen = (data.attachments || []).filter((a) => isFactuurBijlage(a.filename));

  for (const bijlage of bijlagen) {
    try {
      // Dedupe: als Resend deze webhook-aanroep opnieuw doet (bv. na een
      // timeout), moet dezelfde bijlage niet twee keer als aparte
      // inkoopfactuur verschijnen.
      const { rows: bestaand } = await sql`SELECT id FROM inkoop_facturen WHERE resend_attachment_id = ${bijlage.id}`;
      if (bestaand.length) continue;

      const { data: attachmentData, error: attachmentErr } = await resend.emails.receiving.attachments.get({
        emailId: data.email_id,
        id: bijlage.id
      });
      if (attachmentErr || !attachmentData) {
        console.error('Inkoop-mailwebhook: ophalen bijlage mislukt:', attachmentErr);
        continue;
      }

      const bestandRes = await fetch(attachmentData.download_url);
      if (!bestandRes.ok) {
        console.error('Inkoop-mailwebhook: downloaden bijlage mislukt:', bestandRes.status);
        continue;
      }
      const buffer = Buffer.from(await bestandRes.arrayBuffer());

      await slaTerControleInkoopfactuurOp({
        bestandsnaam: bijlage.filename,
        buffer,
        mediaType: attachmentData.content_type,
        afzender: data.from,
        resendAttachmentId: bijlage.id,
        bedrijfId
      });
    } catch (err) {
      console.error('Inkoop-mailwebhook: verwerken bijlage mislukt:', err);
    }
  }

  res.status(200).json({ ok: true });
}

module.exports = async function handler(req, res) {
  // Nooit cachen: het dashboard haalt dit steeds opnieuw op na een wijziging
  // en moet dan altijd de actuele gegevens terugkrijgen, niet een eerder
  // bezoek aan dezelfde URL uit de browsercache.
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'POST' && req.query.inkoopMailWebhook) {
    await handleInkoopMailWebhook(req, res);
    return;
  }

  const sessie = await requireSession(req, res);
  if (!sessie) return;

  try {
    await ensureSchema();
  } catch (err) {
    console.error('Database niet bereikbaar:', err);
    res.status(500).json({ error: 'Server misconfigured', detail: String(err && err.message || err) });
    return;
  }

  // Opportunistisch opruimen i.p.v. een aparte cronjob: normaal gesproken
  // levert de SELECT hierbinnen niets op, dus dit kost bijna nooit meer dan
  // één simpele query. Een mislukte opruiming mag de rest van de aanvraag
  // niet blokkeren.
  try {
    await verwijderOudePrullenbakDocumenten();
  } catch (err) {
    console.error('Opruimen prullenbak mislukt:', err);
  }

  if (req.method === 'GET') {
    if (req.query.downloadInkoop) {
      // Zelfde reden als bij ?download= hierboven: nooit de kale Blob-URL
      // rechtstreeks teruggeven, altijd via dit sessie-vereisende endpoint.
      const inkoopId = parseInt(req.query.downloadInkoop, 10);
      if (!inkoopId) { res.status(400).json({ error: 'id is ongeldig' }); return; }
      try {
        const { rows } = await sql`SELECT bestandsnaam, blob_url FROM inkoop_facturen WHERE id = ${inkoopId} AND bedrijf_id = ${sessie.bedrijfId}`;
        if (!rows.length || !rows[0].blob_url) { res.status(404).json({ error: 'Bestand niet gevonden' }); return; }
        const doc = rows[0];
        // De store staat op "private" toegang, dus het bestand moet met een
        // geauthenticeerde aanroep (get()) opgehaald worden — een kale fetch()
        // op de blob-URL zelf werkt niet meer (401/403) bij een private store.
        const blobResult = await get(doc.blob_url, { access: 'private' });
        if (!blobResult || !blobResult.stream) { res.status(502).json({ error: 'Ophalen bestand mislukt' }); return; }
        const buffer = Buffer.from(await new Response(blobResult.stream).arrayBuffer());
        const bestandsnaamVeilig = String(doc.bestandsnaam || 'inkoopfactuur').replace(/[^\x20-\x7E]/g, '_').replace(/"/g, "'");
        res.setHeader('Content-Type', blobResult.blob.contentType || 'application/octet-stream');
        res.setHeader('Content-Disposition', `inline; filename="${bestandsnaamVeilig}"`);
        res.status(200).send(buffer);
      } catch (err) {
        console.error('Downloaden inkoopfactuur-bestand mislukt:', err);
        res.status(502).json({ error: 'Downloaden mislukt', detail: String(err && err.message || err) });
      }
      return;
    }

    if (req.query.grootboekrekeningen) {
      // Statische data (geen database-aanroep nodig) — één bron in plaats van
      // een tweede, met de hand gelijkgehouden kopie in dashboard.html, zodat
      // een correctie op het rekeningschema nooit kan gaan schuiven tussen
      // server en dashboard.
      res.status(200).json({ rekeningen: GROOTBOEKREKENINGEN, bedrijven: BEDRIJVEN });
      return;
    }

    if (req.query.inkoopfacturen) {
      // Zonder klant_id: alle inkoopfacturen van alle klanten samen (plus de
      // nog niet aan een klant gekoppelde "ter controle"-inkoopfacturen uit
      // de mailwebhook hierboven), voor het eigen "Inkopen"-tabblad — met
      // klantnaam erbij (LEFT JOIN, want "ter controle" heeft nog geen
      // klant_id), zodat je in dat overzicht meteen ziet onder welke klant
      // elke inkoopfactuur valt.
      const klantId = req.query.klant_id ? parseInt(req.query.klant_id, 10) : null;
      try {
        const rows = klantId
          ? (await sql`SELECT * FROM inkoop_facturen WHERE klant_id = ${klantId} AND bedrijf_id = ${sessie.bedrijfId} ORDER BY factuurdatum DESC, id DESC`).rows
          : (await sql`
              SELECT i.*, k.klantnaam FROM inkoop_facturen i
              LEFT JOIN klanten k ON k.id = i.klant_id
              WHERE i.bedrijf_id = ${sessie.bedrijfId}
              ORDER BY (i.status = 'ter_controle') DESC, i.factuurdatum DESC, i.id DESC LIMIT 300
            `).rows;
        res.status(200).json({
          records: rows.map((row) => klantId ? toInkoopRecord(row) : Object.assign(toInkoopRecord(row), { klantnaam: row.klantnaam }))
        });
      } catch (err) {
        console.error('Ophalen inkoopfacturen mislukt:', err);
        res.status(502).json({ error: 'Ophalen mislukt', detail: String(err && err.message || err) });
      }
      return;
    }

    if (req.query.urenRegistraties) {
      // Zonder klant_id: alle urenregistraties van alle klanten samen, voor
      // het eigen "Uren"-tabblad — met klantnaam erbij, nieuwste week eerst.
      // Mét klant_id: alleen de regels van die ene klant, voor het
      // "Inkoop/Uren"-overzicht op de klantkaart.
      const urenKlantId = req.query.klant_id ? parseInt(req.query.klant_id, 10) : null;
      try {
        const rows = urenKlantId
          ? (await sql`SELECT * FROM uren_registraties WHERE klant_id = ${urenKlantId} AND bedrijf_id = ${sessie.bedrijfId} ORDER BY week_start DESC, id DESC`).rows
          : (await sql`
              SELECT u.*, k.klantnaam FROM uren_registraties u
              JOIN klanten k ON k.id = u.klant_id
              WHERE u.bedrijf_id = ${sessie.bedrijfId}
              ORDER BY u.week_start DESC, u.id DESC LIMIT 500
            `).rows;
        res.status(200).json({
          records: rows.map((row) => urenKlantId ? toUrenRecord(row) : Object.assign(toUrenRecord(row), { klantnaam: row.klantnaam }))
        });
      } catch (err) {
        console.error('Ophalen urenregistraties mislukt:', err);
        res.status(502).json({ error: 'Ophalen mislukt', detail: String(err && err.message || err) });
      }
      return;
    }

    if (req.query.download) {
      // Haalt het bestand zelf op bij Vercel Blob en stuurt het door, zodat
      // de (publieke, maar niet-geraden) Blob-URL nooit rechtstreeks in de
      // browser van de gebruiker terechtkomt — alleen bereikbaar met een
      // geldige dashboard-sessie (zie requireSession hierboven).
      const docId = parseInt(req.query.download, 10);
      if (!docId) { res.status(400).json({ error: 'download-id is ongeldig' }); return; }
      try {
        const { rows } = await sql`SELECT bestandsnaam, blob_url FROM klant_documenten WHERE id = ${docId} AND bedrijf_id = ${sessie.bedrijfId}`;
        if (!rows.length) { res.status(404).json({ error: 'Document niet gevonden' }); return; }
        const doc = rows[0];
        // Zie de gelijknamige opmerking bij ?downloadInkoop= hierboven: de
        // store staat op "private", dus get() i.p.v. een kale fetch().
        const blobResult = await get(doc.blob_url, { access: 'private' });
        if (!blobResult || !blobResult.stream) { res.status(502).json({ error: 'Ophalen bestand mislukt' }); return; }
        const buffer = Buffer.from(await new Response(blobResult.stream).arrayBuffer());
        const bestandsnaamVeilig = String(doc.bestandsnaam || 'document').replace(/[^\x20-\x7E]/g, '_').replace(/"/g, "'");
        res.setHeader('Content-Type', blobResult.blob.contentType || 'application/octet-stream');
        res.setHeader('Content-Disposition', `inline; filename="${bestandsnaamVeilig}"`);
        res.status(200).send(buffer);
      } catch (err) {
        console.error('Downloaden document mislukt:', err);
        res.status(502).json({ error: 'Downloaden mislukt', detail: String(err && err.message || err) });
      }
      return;
    }

    if (req.query.prullenbak) {
      // Alle verwijderde documenten van alle klanten samen, voor het
      // archief/prullenbak-scherm (bereikbaar via het "⋯"-menu) — net als
      // bij de creditfacturen daar geen aparte aanroep per klant voor nodig.
      try {
        const { rows } = await sql`
          SELECT d.*, k.klantnaam
          FROM klant_documenten d
          JOIN klanten k ON k.id = d.klant_id
          WHERE d.verwijderd_op IS NOT NULL AND d.bedrijf_id = ${sessie.bedrijfId}
          ORDER BY d.verwijderd_op DESC
          LIMIT 200
        `;
        res.status(200).json({
          records: rows.map((row) => Object.assign(toRecord(row), { klantnaam: row.klantnaam })),
          bewaartermijnDagen: PRULLENBAK_BEWAARTERMIJN_DAGEN
        });
      } catch (err) {
        console.error('Ophalen prullenbak mislukt:', err);
        res.status(502).json({ error: 'Ophalen mislukt', detail: String(err && err.message || err) });
      }
      return;
    }

    const klantId = parseInt(req.query.klant_id, 10);
    if (!klantId) {
      res.status(400).json({ error: 'klant_id is verplicht' });
      return;
    }
    try {
      const { rows } = await sql`
        SELECT * FROM klant_documenten WHERE klant_id = ${klantId} AND bedrijf_id = ${sessie.bedrijfId} AND verwijderd_op IS NULL ORDER BY geupload_op DESC
      `;
      res.status(200).json({ records: rows.map(toRecord) });
    } catch (err) {
      console.error('Ophalen documenten mislukt:', err);
      res.status(502).json({ error: 'Ophalen mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  if (req.method === 'POST') {
    const body = await readJsonBody(req);

    if (body.remapGrootboek) {
      // Wordt aangeroepen zodra je bij een inkoopfactuur van bedrijf wisselt
      // (bv. AI dacht JL, maar het blijkt Rola) terwijl er al een
      // grootboeknummer gekozen was: dat nummer hoort bij het rekeningschema
      // van het oude bedrijf en kan dus niet zomaar blijven staan. Zoekt (of
      // laat AI zoeken, zie zoekVergelijkbareRekening) de best passende
      // rekening in het rekeningschema van het nieuwe bedrijf. Schrijft nog
      // niets weg — dat gebeurt pas als je daarna echt opslaat.
      const naarBedrijf = normaliseerFactuurpartij(body.naarBedrijf);
      const vanBedrijf = normaliseerFactuurpartij(body.vanBedrijf);
      const huidigNummer = typeof body.nummer === 'string' ? body.nummer.trim() : '';
      if (!naarBedrijf) {
        res.status(400).json({ error: 'naarBedrijf is verplicht' });
        return;
      }
      const naarChart = grootboekrekeningenVoor(naarBedrijf);
      if (!naarChart.length) {
        res.status(200).json({ gevonden: false, opmerking: 'Voor ' + BEDRIJVEN[naarBedrijf].naam + ' is nog geen rekeningschema toegevoegd.' });
        return;
      }
      try {
        const huidigeNaam = vanBedrijf && huidigNummer ? grootboekrekeningNaam(vanBedrijf, huidigNummer) : null;
        const treffer = await zoekVergelijkbareRekening({
          omschrijving: typeof body.omschrijving === 'string' ? body.omschrijving : '',
          huidigeNaam,
          naarChart
        });
        if (treffer) {
          res.status(200).json({ gevonden: true, nummer: treffer.nummer, naam: treffer.naam });
        } else {
          res.status(200).json({ gevonden: false, opmerking: 'Geen passende rekening gevonden bij ' + BEDRIJVEN[naarBedrijf].naam + ' — kies er handmatig een.' });
        }
      } catch (err) {
        console.error('Grootboek-omzetting mislukt:', err);
        res.status(200).json({ gevonden: false, opmerking: 'Automatisch controleren mislukt — kies het nummer handmatig.' });
      }
      return;
    }

    if (body.ontleedInkoopfactuur) {
      // Leest alleen het bestand uit met AI (zie _lib/inkoop-factuur-ai.js) en
      // geeft de gevonden velden terug — schrijft nog niets naar de database.
      // Het inkoopfactuur-formulier vult zichzelf hiermee in; opslaan gebeurt
      // pas via de gewone POST hieronder (body.inkoopFactuur), zodat je de
      // door AI gevonden waardes nog even kunt controleren voordat ze vast
      // komen te staan.
      const base64dataOntleden = typeof body.data === 'string' ? body.data : '';
      if (!base64dataOntleden) {
        res.status(400).json({ error: 'data is verplicht' });
        return;
      }
      const commaIdxOntleden = base64dataOntleden.indexOf(',');
      const headerOntleden = commaIdxOntleden !== -1 ? base64dataOntleden.slice(0, commaIdxOntleden) : '';
      const mediaTypeMatch = headerOntleden.match(/^data:([^;]+);base64$/);
      const mediaType = mediaTypeMatch ? mediaTypeMatch[1] : 'application/pdf';
      const rawBase64Ontleden = commaIdxOntleden !== -1 ? base64dataOntleden.slice(commaIdxOntleden + 1) : base64dataOntleden;

      try {
        const gegevens = await ontleedInkoopfactuur({ base64Data: rawBase64Ontleden, mediaType });
        res.status(200).json({ gegevens });
      } catch (err) {
        console.error('Uitlezen inkoopfactuur mislukt:', err);
        const status = err.code === 'NO_API_KEY' ? 500 : 502;
        res.status(status).json({ error: 'Uitlezen mislukt', detail: String(err && err.message || err) });
      }
      return;
    }

    if (body.herlesenInkoopfactuur) {
      // Voor een al bevestigde inkoopfactuur het gekoppelde bestand opnieuw
      // door AI laten uitlezen — bv. als bij het eerste keer accepteren iets
      // mis is gegaan (zoals een factuur met gemengde btw-tarieven, zie de
      // uitleg bij prijsregels in db.js). Haalt het bestand zelf uit Blob-
      // opslag (de browser hoeft het dus niet opnieuw te uploaden) en geeft,
      // net als ontleedInkoopfactuur hierboven, alleen de gevonden velden
      // terug — er wordt nog niets opgeslagen, dat gebeurt pas na controle
      // via de gewone accepteerInkoop-route.
      const herlesenId = parseInt(body.id, 10);
      if (!herlesenId) {
        res.status(400).json({ error: 'id is verplicht' });
        return;
      }
      try {
        const { rows: herlesenRows } = await sql`SELECT bestandsnaam, blob_url FROM inkoop_facturen WHERE id = ${herlesenId} AND bedrijf_id = ${sessie.bedrijfId}`;
        if (!herlesenRows.length || !herlesenRows[0].blob_url) {
          res.status(404).json({ error: 'Geen bestand gekoppeld aan deze inkoopfactuur om opnieuw te laten uitlezen.' });
          return;
        }
        const herlesenDoc = herlesenRows[0];
        const herlesenBlob = await get(herlesenDoc.blob_url, { access: 'private' });
        if (!herlesenBlob || !herlesenBlob.stream) {
          res.status(502).json({ error: 'Ophalen bestand mislukt' });
          return;
        }
        const herlesenBuffer = Buffer.from(await new Response(herlesenBlob.stream).arrayBuffer());
        const herlesenMediaType = mediaTypeVoor(herlesenDoc.bestandsnaam, herlesenBlob.blob.contentType);
        const gegevens = await ontleedInkoopfactuur({ base64Data: herlesenBuffer.toString('base64'), mediaType: herlesenMediaType });
        res.status(200).json({ gegevens });
      } catch (err) {
        console.error('Opnieuw uitlezen inkoopfactuur mislukt:', err);
        const status = err.code === 'NO_API_KEY' ? 500 : 502;
        res.status(status).json({ error: 'Opnieuw uitlezen mislukt', detail: String(err && err.message || err) });
      }
      return;
    }

    if (body.terControleUpload) {
      // Voor het in één keer inslepen van meerdere facturen op het Inkopen-
      // tabblad: elk bestand komt — net als een via e-mail binnengekomen
      // factuur — eerst in de "ter controle"-wachtrij terecht (nog geen
      // klant gekozen), zodat je AI's uitlezing per factuur nog kan
      // controleren voordat hij meetelt. Hergebruikt dezelfde afhandeling als
      // de mailwebhook (zie slaTerControleInkoopfactuurOp hierboven).
      const bestandsnaamTc = typeof body.bestandsnaam === 'string' ? body.bestandsnaam.trim() : '';
      const base64dataTc = typeof body.data === 'string' ? body.data : '';
      if (!bestandsnaamTc || !base64dataTc) {
        res.status(400).json({ error: 'Bestandsnaam en data zijn verplicht' });
        return;
      }
      const commaIdxTc = base64dataTc.indexOf(',');
      const headerTc = commaIdxTc !== -1 ? base64dataTc.slice(0, commaIdxTc) : '';
      const mediaTypeMatchTc = headerTc.match(/^data:([^;]+);base64$/);
      const mediaTypeTc = mediaTypeMatchTc ? mediaTypeMatchTc[1] : 'application/pdf';
      const rawBase64Tc = commaIdxTc !== -1 ? base64dataTc.slice(commaIdxTc + 1) : base64dataTc;

      let bufferTc;
      try {
        bufferTc = Buffer.from(rawBase64Tc, 'base64');
      } catch (err) {
        res.status(400).json({ error: 'Ongeldige bestandsdata' });
        return;
      }
      if (bufferTc.length > 4 * 1024 * 1024) {
        res.status(400).json({ error: 'Bestand is te groot (max 4MB per bestand)' });
        return;
      }

      try {
        const row = await slaTerControleInkoopfactuurOp({
          bestandsnaam: bestandsnaamTc,
          buffer: bufferTc,
          mediaType: mediaTypeTc,
          afzender: 'Handmatig geüpload',
          bedrijfId: sessie.bedrijfId
        });
        if (row && row.skipped) {
          res.status(200).json({ skipped: true, reden: row.reden });
          return;
        }
        res.status(200).json({ record: toInkoopRecord(row) });
      } catch (err) {
        console.error('Ter-controle-upload mislukt:', err);
        res.status(502).json({ error: 'Uploaden/uitlezen mislukt', detail: String(err && err.message || err) });
      }
      return;
    }

    if (body.inkoopFactuur) {
      // Niet elke inkoopfactuur hoort bij een klant/project — "Voorraad" en
      // "Anders" zijn twee vaste algemene categorieën voor als dat niet zo
      // is (bv. voorraadinkoop, algemene bedrijfskosten). Precies één van
      // klantId/algemeneCategorie moet gekozen zijn.
      const klantIdRaw = parseInt(body.klantId, 10);
      const klantId = klantIdRaw > 0 ? klantIdRaw : null;
      const algemeneCategorie = ['voorraad', 'anders'].includes(body.algemeneCategorie) ? body.algemeneCategorie : null;
      const leverancier = typeof body.leverancier === 'string' ? body.leverancier.trim() : '';
      const leveranciersfactuurnummer = typeof body.leveranciersfactuurnummer === 'string' ? body.leveranciersfactuurnummer.trim() : '';
      const omschrijving = typeof body.omschrijving === 'string' ? body.omschrijving.trim() : '';
      const btwSoort = normaliseerBtwSoort(body.btwSoort);
      const prijsregelsRuw = schoonInkoopPrijsregels(body.prijsregels);
      // Bij verlegde btw of geen btw staat er geen btw-bedrag op de factuur
      // zelf — elke regel staat dan altijd op 0%, ongeacht wat is meegestuurd.
      const prijsregels = btwSoort === 'normaal' ? prijsregelsRuw : prijsregelsRuw.map((r) => Object.assign({}, r, { btwPercentage: 0 }));
      const grootboekCategorie = typeof body.grootboekCategorie === 'string' ? body.grootboekCategorie.trim() : '';
      const aiOpmerking = typeof body.aiOpmerking === 'string' ? body.aiOpmerking.trim() : '';
      const factuurdatum = (typeof body.factuurdatum === 'string' && body.factuurdatum.trim()) || new Date().toISOString().slice(0, 10);
      const bestandsnaamInkoop = typeof body.bestandsnaam === 'string' ? body.bestandsnaam.trim() : '';
      const base64dataInkoop = typeof body.data === 'string' ? body.data : '';
      const factuurpartij = normaliseerFactuurpartij(body.factuurpartij);
      const grootboeknummer = (typeof body.grootboeknummer === 'string' && body.grootboeknummer.trim()) || null;
      const grootboeknummerVoorstellen = normaliseerGrootboekVoorstellen(body.grootboeknummerVoorstellen, factuurpartij);

      if ((!klantId && !algemeneCategorie) || !leverancier || !prijsregels.length) {
        res.status(400).json({ error: 'Klant (of Voorraad/Anders), leverancier en minstens één geldige prijsregel zijn verplicht' });
        return;
      }

      if (klantId) {
        const { rows: klantCheckRows } = await sql`SELECT id FROM klanten WHERE id = ${klantId} AND bedrijf_id = ${sessie.bedrijfId}`;
        if (!klantCheckRows.length) { res.status(404).json({ error: 'Klant niet gevonden' }); return; }
      }

      const totalen = berekenPrijsTotalen(prijsregels);
      const gebruikteTarieven = Array.from(new Set(prijsregels.map((r) => r.btwPercentage)));
      const btwPercentage = gebruikteTarieven.length === 1 ? gebruikteTarieven[0] : 21;

      let blobUrl = null;
      if (base64dataInkoop && bestandsnaamInkoop) {
        const commaIdx = base64dataInkoop.indexOf(',');
        const rawBase64 = base64dataInkoop.slice(0, 30).includes(';base64') && commaIdx !== -1
          ? base64dataInkoop.slice(commaIdx + 1)
          : base64dataInkoop;
        let buffer;
        try {
          buffer = Buffer.from(rawBase64, 'base64');
        } catch (err) {
          res.status(400).json({ error: 'Ongeldige bestandsdata' });
          return;
        }
        if (buffer.length > 4 * 1024 * 1024) {
          res.status(400).json({ error: 'Bestand is te groot (max 4MB per bestand)' });
          return;
        }
        try {
          const blob = await put(`inkoopfacturen/${klantId || algemeneCategorie}/${Date.now()}-${bestandsnaamInkoop}`, buffer, {
            access: 'private',
            addRandomSuffix: true
          });
          blobUrl = blob.url;
        } catch (err) {
          console.error('Uploaden inkoopfactuur-bestand mislukt:', err);
          res.status(502).json({ error: 'Uploaden mislukt', detail: String(err && err.message || err) });
          return;
        }
      }

      try {
        const { rows } = await sql`
          INSERT INTO inkoop_facturen
            (klant_id, algemene_categorie, leverancier, leveranciersfactuurnummer, omschrijving, prijsregels, bedrag_excl, btw_percentage, btw_soort,
             grootboek_categorie, ai_opmerking, btw_bedrag, bedrag_incl, factuurdatum, bestandsnaam, blob_url,
             factuurpartij, grootboeknummer, grootboeknummer_voorstellen, bedrijf_id)
          VALUES
            (${klantId}, ${algemeneCategorie}, ${leverancier}, ${leveranciersfactuurnummer || null}, ${omschrijving || null}, ${JSON.stringify(prijsregels)}, ${totalen.subtotaal}, ${btwPercentage},
             ${btwSoort}, ${grootboekCategorie || null}, ${aiOpmerking || null}, ${totalen.btwTotaal}, ${totalen.totaalIncl}, ${factuurdatum}, ${bestandsnaamInkoop || null}, ${blobUrl},
             ${factuurpartij}, ${grootboeknummer}, ${JSON.stringify(grootboeknummerVoorstellen)}, ${sessie.bedrijfId})
          RETURNING *
        `;
        res.status(200).json({ record: toInkoopRecord(rows[0]) });
      } catch (err) {
        console.error('Aanmaken inkoopfactuur mislukt:', err);
        res.status(502).json({ error: 'Aanmaken mislukt', detail: String(err && err.message || err) });
      }
      return;
    }

    if (body.urenRegels) {
      // Eén week + medewerker kan over meerdere klanten/karwijen verdeeld
      // zijn (zie het Uren-tabblad in dashboard.html) — regels komt daarom
      // als array binnen en wordt in één keer als losse rijen weggeschreven,
      // allemaal met dezelfde medewerker/week. Per regel is minstens één dag
      // met uren > 0 vereist, anders heeft de rij geen zin.
      const medewerker = typeof body.medewerker === 'string' ? body.medewerker.trim() : '';
      const weekStart = typeof body.weekStart === 'string' ? body.weekStart.trim() : '';
      if (!WERKNEMERS.includes(medewerker)) {
        res.status(400).json({ error: 'Kies een geldige medewerker (' + WERKNEMERS.join(' of ') + ').' });
        return;
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(weekStart)) {
        res.status(400).json({ error: 'Week (maandag) is verplicht.' });
        return;
      }
      const regels = (Array.isArray(body.urenRegels) ? body.urenRegels : [])
        .map((r) => ({
          klantId: parseInt(r && r.klantId, 10),
          ma: Number(r && r.ma) || 0, di: Number(r && r.di) || 0, wo: Number(r && r.wo) || 0,
          do: Number(r && r.do) || 0, vr: Number(r && r.vr) || 0, za: Number(r && r.za) || 0, zo: Number(r && r.zo) || 0,
          omschrijving: (typeof (r && r.omschrijving) === 'string' && r.omschrijving.trim()) || null
        }))
        .filter((r) => r.klantId > 0 && (r.ma + r.di + r.wo + r.do + r.vr + r.za + r.zo) > 0);

      if (!regels.length) {
        res.status(400).json({ error: 'Minstens één regel met een klant en uren op minstens één dag is verplicht.' });
        return;
      }

      try {
        const { rows: eigenKlanten } = await sql`SELECT id FROM klanten WHERE bedrijf_id = ${sessie.bedrijfId} AND id = ANY(${regels.map((r) => r.klantId)})`;
        const eigenKlantIds = new Set(eigenKlanten.map((k) => k.id));
        if (regels.some((r) => !eigenKlantIds.has(r.klantId))) {
          res.status(404).json({ error: 'Eén of meer klanten in deze urenregels zijn niet gevonden' });
          return;
        }

        const aangemaakt = [];
        for (const r of regels) {
          const { rows } = await sql`
            INSERT INTO uren_registraties (klant_id, medewerker, week_start, uren_ma, uren_di, uren_wo, uren_do, uren_vr, uren_za, uren_zo, omschrijving, bedrijf_id)
            VALUES (${r.klantId}, ${medewerker}, ${weekStart}, ${r.ma}, ${r.di}, ${r.wo}, ${r.do}, ${r.vr}, ${r.za}, ${r.zo}, ${r.omschrijving}, ${sessie.bedrijfId})
            RETURNING *
          `;
          aangemaakt.push(toUrenRecord(rows[0]));
        }
        res.status(200).json({ records: aangemaakt });
      } catch (err) {
        console.error('Aanmaken urenregistratie mislukt:', err);
        res.status(502).json({ error: 'Aanmaken mislukt', detail: String(err && err.message || err) });
      }
      return;
    }

    const klantId = parseInt(body.klantId, 10);
    const bestandsnaam = typeof body.bestandsnaam === 'string' ? body.bestandsnaam.trim() : '';
    const type = typeof body.type === 'string' && body.type.trim() ? body.type.trim() : 'Overig';
    const base64data = typeof body.data === 'string' ? body.data : '';

    if (!klantId || !bestandsnaam || !base64data) {
      res.status(400).json({ error: 'klantId, bestandsnaam en data zijn verplicht' });
      return;
    }

    try {
      const { rows: klantCheckRows } = await sql`SELECT id FROM klanten WHERE id = ${klantId} AND bedrijf_id = ${sessie.bedrijfId}`;
      if (!klantCheckRows.length) { res.status(404).json({ error: 'Klant niet gevonden' }); return; }
    } catch (err) {
      console.error('Controleren klant mislukt:', err);
      res.status(502).json({ error: 'Controleren klant mislukt', detail: String(err && err.message || err) });
      return;
    }

    // data-URL prefix (bv. "data:application/pdf;base64,") eraf halen indien aanwezig
    const commaIdx = base64data.indexOf(',');
    const rawBase64 = base64data.slice(0, 30).includes(';base64') && commaIdx !== -1
      ? base64data.slice(commaIdx + 1)
      : base64data;

    let buffer;
    try {
      buffer = Buffer.from(rawBase64, 'base64');
    } catch (err) {
      res.status(400).json({ error: 'Ongeldige bestandsdata' });
      return;
    }
    if (buffer.length > 4 * 1024 * 1024) {
      res.status(400).json({ error: 'Bestand is te groot (max 4MB per bestand)' });
      return;
    }

    try {
      const blob = await put(`klanten/${klantId}/${Date.now()}-${bestandsnaam}`, buffer, {
        access: 'private',
        addRandomSuffix: true
      });

      const { rows } = await sql`
        INSERT INTO klant_documenten (klant_id, type, bestandsnaam, blob_url, bedrijf_id)
        VALUES (${klantId}, ${type}, ${bestandsnaam}, ${blob.url}, ${sessie.bedrijfId})
        RETURNING *
      `;
      res.status(200).json({ record: toRecord(rows[0]) });
    } catch (err) {
      console.error('Uploaden document mislukt:', err);
      res.status(502).json({ error: 'Uploaden mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  if (req.method === 'PATCH') {
    const body = await readJsonBody(req);

    if (body.bewerkUrenRegel) {
      const urenId = parseInt(body.id, 10);
      if (!urenId) { res.status(400).json({ error: 'id is verplicht' }); return; }
      try {
        const { rows: bestaandeUrenRows } = await sql`SELECT * FROM uren_registraties WHERE id = ${urenId} AND bedrijf_id = ${sessie.bedrijfId}`;
        if (!bestaandeUrenRows.length) { res.status(404).json({ error: 'Niet gevonden' }); return; }
        const bestaandeUren = bestaandeUrenRows[0];

        const urenKlantIdRaw = parseInt(body.klantId, 10);
        const urenKlantId = urenKlantIdRaw > 0 ? urenKlantIdRaw : bestaandeUren.klant_id;
        const urenMedewerker = typeof body.medewerker === 'string' && WERKNEMERS.includes(body.medewerker.trim())
          ? body.medewerker.trim() : bestaandeUren.medewerker;
        const urenWeekStart = (typeof body.weekStart === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.weekStart.trim()))
          ? body.weekStart.trim() : bestaandeUren.week_start;
        const dagVeld = (naam, kolom) => (body[naam] != null ? Number(body[naam]) || 0 : Number(bestaandeUren[kolom]) || 0);
        const ma = dagVeld('ma', 'uren_ma'), di = dagVeld('di', 'uren_di'), wo = dagVeld('wo', 'uren_wo'),
          doo = dagVeld('do', 'uren_do'), vr = dagVeld('vr', 'uren_vr'), za = dagVeld('za', 'uren_za'), zo = dagVeld('zo', 'uren_zo');
        const urenOmschrijving = typeof body.omschrijving === 'string' ? (body.omschrijving.trim() || null) : bestaandeUren.omschrijving;

        if ((ma + di + wo + doo + vr + za + zo) <= 0) {
          res.status(400).json({ error: 'Minstens één dag moet uren bevatten.' });
          return;
        }

        if (urenKlantId !== bestaandeUren.klant_id) {
          const { rows: urenKlantCheckRows } = await sql`SELECT id FROM klanten WHERE id = ${urenKlantId} AND bedrijf_id = ${sessie.bedrijfId}`;
          if (!urenKlantCheckRows.length) { res.status(404).json({ error: 'Klant niet gevonden' }); return; }
        }

        const { rows } = await sql`
          UPDATE uren_registraties SET
            klant_id = ${urenKlantId}, medewerker = ${urenMedewerker}, week_start = ${urenWeekStart},
            uren_ma = ${ma}, uren_di = ${di}, uren_wo = ${wo}, uren_do = ${doo}, uren_vr = ${vr}, uren_za = ${za}, uren_zo = ${zo},
            omschrijving = ${urenOmschrijving}
          WHERE id = ${urenId} AND bedrijf_id = ${sessie.bedrijfId}
          RETURNING *
        `;
        res.status(200).json({ record: toUrenRecord(rows[0]) });
      } catch (err) {
        console.error('Bijwerken urenregistratie mislukt:', err);
        res.status(502).json({ error: 'Bijwerken mislukt', detail: String(err && err.message || err) });
      }
      return;
    }

    if (body.snelstartVersturenInkoopId) {
      // Handmatige export naar Snelstart, zelfde atomische claim-aanpak als
      // bij verkoopfacturen (zie facturen.js): alleen 'niet_verstuurd' of
      // 'mislukt' kan geclaimd worden, dus een dubbele klik of retry vindt
      // geen rij meer en wordt met 409 geweigerd.
      const inkoopId = parseInt(body.snelstartVersturenInkoopId, 10);
      if (!inkoopId) { res.status(400).json({ error: 'id is verplicht' }); return; }
      try {
        const { rows: bestaandeRows } = await sql`SELECT * FROM inkoop_facturen WHERE id = ${inkoopId} AND bedrijf_id = ${sessie.bedrijfId}`;
        if (!bestaandeRows.length) { res.status(404).json({ error: 'Inkoopfactuur niet gevonden' }); return; }
        const bestaande = bestaandeRows[0];
        // "Ter controle"-inkoopfacturen (net binnengekomen via de mail, nog
        // niet door een mens bekeken) kunnen al een door AI voorgesteld
        // factuurpartij/grootboeknummer hebben (zie handleInkoopMailWebhook)
        // — zonder deze check zou zo'n ongecontroleerde factuur dus via de
        // API alsnog verstuurd kunnen worden, ook al toont het dashboard 'm
        // dan niet meer in de "Nog te versturen"-lijst.
        if (bestaande.status === 'ter_controle') {
          res.status(400).json({
            error: 'Deze inkoopfactuur staat nog "ter controle" — accepteer de factuur eerst op het Inkopen-tabblad voordat je die naar Snelstart verstuurt.',
            record: toInkoopRecord(bestaande)
          });
          return;
        }
        if (!bestaande.factuurpartij || !bestaande.grootboeknummer) {
          res.status(400).json({
            error: 'Kies eerst een factuurpartij en grootboeknummer voordat je deze inkoopfactuur naar Snelstart verstuurt.',
            record: toInkoopRecord(bestaande)
          });
          return;
        }

        const { rows: claimRows } = await sql`
          UPDATE inkoop_facturen SET snelstart_status = 'bezig'
          WHERE id = ${inkoopId} AND bedrijf_id = ${sessie.bedrijfId} AND snelstart_status IN ('niet_verstuurd', 'mislukt')
          RETURNING id
        `;
        if (!claimRows.length) {
          res.status(409).json({
            error: bestaande.snelstart_status === 'verstuurd'
              ? 'Deze inkoopfactuur is al naar Snelstart verstuurd.'
              : 'Deze inkoopfactuur wordt op dit moment al naar Snelstart verstuurd.',
            record: toInkoopRecord(bestaande)
          });
          return;
        }

        try {
          const resultaat = await verstuurInkoopfactuurNaarSnelstart(toInkoopRecord(bestaande));
          const { rows: updated } = await sql`
            UPDATE inkoop_facturen SET snelstart_status = 'verstuurd', snelstart_verzonden_op = now(),
              snelstart_boekstuk_id = ${resultaat.boekstukId || null}, snelstart_fout = NULL
            WHERE id = ${inkoopId} RETURNING *
          `;
          res.status(200).json({ record: toInkoopRecord(updated[0]) });
        } catch (sendErr) {
          const { rows: mislukt } = await sql`
            UPDATE inkoop_facturen SET snelstart_status = 'mislukt', snelstart_fout = ${String(sendErr && sendErr.message || sendErr)}
            WHERE id = ${inkoopId} RETURNING *
          `;
          console.error('Versturen inkoopfactuur naar Snelstart mislukt:', sendErr);
          res.status(502).json({ error: String(sendErr && sendErr.message || sendErr), record: toInkoopRecord(mislukt[0]) });
        }
      } catch (err) {
        console.error('Versturen inkoopfactuur naar Snelstart mislukt:', err);
        res.status(502).json({ error: 'Versturen mislukt', detail: String(err && err.message || err) });
      }
      return;
    }

    if (body.accepteerInkoop) {
      // Twee gebruiken van dezelfde actie: (1) een "ter controle"-
      // inkoopfactuur (uit de mailwebhook) accepteren — klant koppelen en
      // eventueel de door AI gevonden waardes corrigeren, waarna 'm meetelt
      // in de winst-berekening; (2) een al bevestigde inkoopfactuur later
      // gewoon bewerken (de klant staat er dan al op, maar wordt hier
      // gewoon opnieuw meegestuurd door het bewerkformulier).
      const id = parseInt(body.id, 10);
      const klantIdRaw = parseInt(body.klantId, 10);
      const klantId = klantIdRaw > 0 ? klantIdRaw : null;
      const algemeneCategorie = ['voorraad', 'anders'].includes(body.algemeneCategorie) ? body.algemeneCategorie : null;
      if (!id || (!klantId && !algemeneCategorie)) {
        res.status(400).json({ error: 'id en klantId (of Voorraad/Anders) zijn verplicht' });
        return;
      }
      try {
        const { rows: bestaandeRows } = await sql`SELECT * FROM inkoop_facturen WHERE id = ${id} AND bedrijf_id = ${sessie.bedrijfId}`;
        if (!bestaandeRows.length) { res.status(404).json({ error: 'Niet gevonden' }); return; }
        const bestaande = bestaandeRows[0];

        if (klantId) {
          const { rows: klantCheckRows } = await sql`SELECT id FROM klanten WHERE id = ${klantId} AND bedrijf_id = ${sessie.bedrijfId}`;
          if (!klantCheckRows.length) { res.status(404).json({ error: 'Klant niet gevonden' }); return; }
        }

        const leverancier = (typeof body.leverancier === 'string' && body.leverancier.trim()) || bestaande.leverancier;
        const leveranciersfactuurnummer = typeof body.leveranciersfactuurnummer === 'string'
          ? (body.leveranciersfactuurnummer.trim() || null)
          : bestaande.leveranciersfactuurnummer;
        const omschrijving = typeof body.omschrijving === 'string' ? (body.omschrijving.trim() || null) : bestaande.omschrijving;
        const btwSoort = body.btwSoort != null ? normaliseerBtwSoort(body.btwSoort) : normaliseerBtwSoort(bestaande.btw_soort);
        const prijsregelsRuw = Array.isArray(body.prijsregels) ? schoonInkoopPrijsregels(body.prijsregels) : parsePrijsregels(bestaande.prijsregels);
        // Bij verlegde btw of geen btw staat er geen btw-bedrag op de factuur
        // zelf — elke regel staat dan altijd op 0%, ongeacht wat is meegestuurd.
        const prijsregels = btwSoort === 'normaal' ? prijsregelsRuw : prijsregelsRuw.map((r) => Object.assign({}, r, { btwPercentage: 0 }));
        const grootboekCategorie = typeof body.grootboekCategorie === 'string' ? (body.grootboekCategorie.trim() || null) : bestaande.grootboek_categorie;
        const factuurdatum = (typeof body.factuurdatum === 'string' && body.factuurdatum.trim()) || bestaande.factuurdatum;
        const factuurpartij = typeof body.factuurpartij === 'string' ? normaliseerFactuurpartij(body.factuurpartij) : bestaande.factuurpartij;
        const grootboeknummer = typeof body.grootboeknummer === 'string' ? (body.grootboeknummer.trim() || null) : bestaande.grootboeknummer;

        if (!prijsregels.length) {
          res.status(400).json({ error: 'Minstens één geldige prijsregel is verplicht' });
          return;
        }

        const totalen = berekenPrijsTotalen(prijsregels);
        const gebruikteTarieven = Array.from(new Set(prijsregels.map((r) => r.btwPercentage)));
        const btwPercentage = gebruikteTarieven.length === 1 ? gebruikteTarieven[0] : 21;

        const { rows } = await sql`
          UPDATE inkoop_facturen SET
            klant_id = ${klantId}, algemene_categorie = ${algemeneCategorie}, status = 'bevestigd', leverancier = ${leverancier},
            leveranciersfactuurnummer = ${leveranciersfactuurnummer}, omschrijving = ${omschrijving}, prijsregels = ${JSON.stringify(prijsregels)},
            bedrag_excl = ${totalen.subtotaal}, btw_percentage = ${btwPercentage}, btw_soort = ${btwSoort},
            grootboek_categorie = ${grootboekCategorie}, btw_bedrag = ${totalen.btwTotaal}, bedrag_incl = ${totalen.totaalIncl},
            factuurdatum = ${factuurdatum}, factuurpartij = ${factuurpartij}, grootboeknummer = ${grootboeknummer}
          WHERE id = ${id} AND bedrijf_id = ${sessie.bedrijfId}
          RETURNING *
        `;
        res.status(200).json({ record: toInkoopRecord(rows[0]) });
      } catch (err) {
        console.error('Accepteren/bewerken inkoopfactuur mislukt:', err);
        res.status(502).json({ error: 'Opslaan mislukt', detail: String(err && err.message || err) });
      }
      return;
    }

    // Herstellen uit de prullenbak: alleen dit veld, geen ander gebruik voor
    // deze route op dit moment.
    const id = parseInt(body.id, 10);
    if (!id || !body.herstellen) {
      res.status(400).json({ error: 'id en herstellen zijn verplicht' });
      return;
    }
    try {
      const { rows } = await sql`
        UPDATE klant_documenten SET verwijderd_op = NULL WHERE id = ${id} AND bedrijf_id = ${sessie.bedrijfId} RETURNING *
      `;
      if (!rows.length) { res.status(404).json({ error: 'Niet gevonden' }); return; }
      res.status(200).json({ record: toRecord(rows[0]) });
    } catch (err) {
      console.error('Herstellen document mislukt:', err);
      res.status(502).json({ error: 'Herstellen mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  if (req.method === 'DELETE') {
    if (req.query.urenRegelId) {
      const urenRegelId = parseInt(req.query.urenRegelId, 10);
      if (!urenRegelId) { res.status(400).json({ error: 'id is verplicht' }); return; }
      try {
        const { rowCount } = await sql`DELETE FROM uren_registraties WHERE id = ${urenRegelId} AND bedrijf_id = ${sessie.bedrijfId}`;
        if (!rowCount) { res.status(404).json({ error: 'Niet gevonden' }); return; }
        res.status(200).json({ ok: true });
      } catch (err) {
        console.error('Verwijderen urenregistratie mislukt:', err);
        res.status(502).json({ error: 'Verwijderen mislukt', detail: String(err && err.message || err) });
      }
      return;
    }

    if (req.query.inkoopfactuurId) {
      // Geen prullenbak voor inkoopfacturen (in tegenstelling tot documenten
      // hierboven) — dit zijn correcties op kostenregels, geen documenten om
      // per ongeluk kwijt te raken.
      const inkoopId = parseInt(req.query.inkoopfactuurId, 10);
      if (!inkoopId) { res.status(400).json({ error: 'id is verplicht' }); return; }
      try {
        const { rows } = await sql`DELETE FROM inkoop_facturen WHERE id = ${inkoopId} AND bedrijf_id = ${sessie.bedrijfId} RETURNING blob_url`;
        if (!rows.length) { res.status(404).json({ error: 'Niet gevonden' }); return; }
        if (rows[0].blob_url) await del(rows[0].blob_url).catch((err) => console.error('Verwijderen blob mislukt:', err));
        res.status(200).json({ ok: true });
      } catch (err) {
        console.error('Verwijderen inkoopfactuur mislukt:', err);
        res.status(502).json({ error: 'Verwijderen mislukt', detail: String(err && err.message || err) });
      }
      return;
    }

    // Prullenbak i.p.v. meteen wissen: het bestand blijft nog
    // PRULLENBAK_BEWAARTERMIJN_DAGEN dagen staan (herstelbaar via het
    // archief), en wordt daarna vanzelf opgeruimd (zie
    // verwijderOudePrullenbakDocumenten hierboven) — geen aparte "weet je
    // het zeker"-timer of cronjob nodig.
    const body = await readJsonBody(req);
    const id = parseInt((req.query && req.query.id) || body.id, 10);
    if (!id) {
      res.status(400).json({ error: 'id is verplicht' });
      return;
    }
    try {
      const { rows } = await sql`
        UPDATE klant_documenten SET verwijderd_op = now() WHERE id = ${id} AND bedrijf_id = ${sessie.bedrijfId} RETURNING *
      `;
      if (!rows.length) { res.status(404).json({ error: 'Niet gevonden' }); return; }
      res.status(200).json({ ok: true });
    } catch (err) {
      console.error('Verwijderen document mislukt:', err);
      res.status(502).json({ error: 'Verwijderen mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  res.setHeader('Allow', 'GET, POST, PATCH, DELETE');
  res.status(405).json({ error: 'Method not allowed' });
};

// bodyParser uit: de webhook-route heeft de ruwe request-body nodig om de
// Resend-signature te verifiëren (zie handleInkoopMailWebhook hierboven).
// Alle andere routes in dit bestand lezen hun JSON-body daarom zelf via
// readJsonBody() in plaats van via het normaal automatisch geparste req.body.
module.exports.config = { api: { bodyParser: false } };
