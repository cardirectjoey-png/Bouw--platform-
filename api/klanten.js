// Vercel serverless functie: klanten (CRM). Lijst ophalen, handmatig een
// nieuwe klant toevoegen, en gegevens/status van een klant bijwerken.
// Losse, gedateerde notities lopen via /api/klant-notities.
// Alleen toegankelijk met een geldige dashboard-sessie (zie /api/auth).

const crypto = require('crypto');
const { del } = require('@vercel/blob');
const { requireSession } = require('./_lib/auth');
const { sql, ensureSchema } = require('./_lib/db');
const { berekenPrijsTotalen } = require('./_lib/prijs-helpers');
const { sendEmail } = require('./_lib/email');
const { layout, button, signature, esc: escMail, resolveLogoUrl } = require('./_lib/email-templates');

function getBaseUrl(req) {
  const proto = req.headers['x-forwarded-proto'] || 'https';
  const host = req.headers.host;
  return `${proto}://${host}`;
}

function str(v) {
  return typeof v === 'string' ? v.trim() : '';
}

// Zelfde afleiding als meerwerkFormulierCode in facturen.js (geen losse
// kolom, dus hier bewust hetzelfde kleine stukje logica herhaald i.p.v. een
// cross-bestand-afhankelijkheid voor één regel code).
function meerwerkFormulierCode(id) {
  return 'MW-' + String(id).padStart(4, '0');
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

function toRecord(row, omzetPerKlant) {
  return {
    id: String(row.id),
    Klantnaam: row.klantnaam,
    Telefoonnummer: row.telefoonnummer,
    'E-mailadres': row.email,
    Adres: row.adres,
    Postcode: row.postcode,
    Stad: row.stad,
    Project: row.project,
    Factuurpartij: row.factuurpartij,
    Status: row.status,
    Notities: (row.notities_lijst || []).map(function (n) {
      return { id: String(n.id), tekst: n.tekst, aangemaaktOp: n.aangemaaktOp };
    }),
    MeerwerkPosten: (row.meerwerk_posten_lijst || []).map(function (p) {
      return {
        id: String(p.id),
        omschrijving: p.omschrijving,
        bedrag: p.bedrag === null || p.bedrag === undefined ? null : Number(p.bedrag),
        aangemaaktOp: p.aangemaaktOp,
        formulierId: p.formulierId == null ? null : String(p.formulierId)
      };
    }),
    MeerwerkFormulieren: (row.meerwerk_formulieren_lijst || []).map(function (f) {
      return {
        id: String(f.id),
        code: meerwerkFormulierCode(f.id),
        offerteId: f.offerteId == null ? null : String(f.offerteId),
        offerteNummer: f.offerteNummer || null,
        aangemaaktOp: f.aangemaaktOp,
        open: f.geslotenOp == null,
        gefactureerd: f.gefactureerdOp != null
      };
    }),
    MeerwerkBerichten: (row.meerwerk_berichten_lijst || []).map(function (b) {
      return { id: String(b.id), tekst: b.tekst, gelezenOp: b.gelezenOp, aangemaaktOp: b.aangemaaktOp };
    }),
    MeerwerklijstToken: row.meerwerklijst_token,
    // Winst per klant = omzet min inkoop, beide excl. btw (btw is geen omzet
    // of kosten). Omzet is het volledige bedrag van elke geaccepteerde
    // offerte (niet alleen wat er al daadwerkelijk van gefactureerd is —
    // anders oogt een nog niet volledig gefactureerde klus onterecht minder
    // winstgevend) plus los meerwerk (waarvoor geen offerte bestaat, dus
    // daar telt gewoon het daadwerkelijk gefactureerde bedrag, creditfacturen
    // erop tellen vanzelf negatief mee).
    OmzetExcl: Math.round((omzetPerKlant[row.id] || 0) * 100) / 100,
    InkoopExcl: Number(row.inkoop_excl) || 0
  };
}

// Geeft het openstaande meerwerkformulier van deze klant/offerte terug
// (gesloten_op IS NULL — "offerte_id IS NOT DISTINCT FROM" i.p.v. "=" zodat
// ook een formulier zónder offerte (offerteId NULL) als match telt), en
// maakt er eentje aan als die er nog niet is. Zie meerwerkpostToevoegen
// hieronder: normaal blijft er dus gewoon één formulier per klant/offerte
// openstaan waar alle meerwerk in verzameld wordt, totdat het handmatig
// (meerwerkformulierAfsluiten) of automatisch (bij het factureren, zie
// facturen.js) wordt afgesloten.
async function zorgVoorOpenMeerwerkFormulier(klantId, offerteId, bedrijfId) {
  const { rows: open } = await sql`
    SELECT id, offerte_id, aangemaakt_op FROM meerwerk_formulieren
    WHERE klant_id = ${klantId} AND bedrijf_id = ${bedrijfId} AND gesloten_op IS NULL AND offerte_id IS NOT DISTINCT FROM ${offerteId}
    ORDER BY aangemaakt_op DESC LIMIT 1
  `;
  if (open.length) return open[0];
  const { rows: nieuw } = await sql`
    INSERT INTO meerwerk_formulieren (klant_id, offerte_id, bedrijf_id) VALUES (${klantId}, ${offerteId}, ${bedrijfId}) RETURNING id, offerte_id, aangemaakt_op
  `;
  return nieuw[0];
}

// Geeft het deelbare-linktoken van de meerwerklijst van een klant terug, en
// genereert er eentje (zelfde aanpak als zorgVoorWerkplanningToken/
// zorgVoorWerkomschrijvingToken in offertes.js) als deze klant er nog geen
// heeft — gedeeld door "Kopieer deelbare link" en "Mail link naar klant"
// hierboven.
async function zorgVoorMeerwerklijstToken(klantId, bedrijfId) {
  const { rows } = await sql`SELECT meerwerklijst_token FROM klanten WHERE id = ${klantId} AND bedrijf_id = ${bedrijfId}`;
  if (!rows.length) return null;
  let token = rows[0].meerwerklijst_token;
  if (!token) {
    token = crypto.randomBytes(9).toString('base64url');
    await sql`UPDATE klanten SET meerwerklijst_token = ${token} WHERE id = ${klantId} AND bedrijf_id = ${bedrijfId}`;
  }
  return token;
}

module.exports = async function handler(req, res) {
  // Nooit cachen: het dashboard haalt dit steeds opnieuw op na een wijziging
  // en moet dan altijd de actuele gegevens terugkrijgen, niet een eerder
  // bezoek aan dezelfde URL uit de browsercache.
  res.setHeader('Cache-Control', 'no-store');

  const sessie = await requireSession(req, res);
  if (!sessie) return;

  try {
    await ensureSchema();
  } catch (err) {
    console.error('Database niet bereikbaar:', err);
    res.status(500).json({ error: 'Server misconfigured', detail: String(err && err.message || err) });
    return;
  }

  // Meer-/minderwerklijst (los van een echte meerwerkfactuur): één of
  // meerdere nieuwe posten in één keer toevoegen aan de lopende lijst van
  // klantId (zie "+ Regel" in dashboard.html, waarmee meerdere omschrijving/
  // bedrag-regels tegelijk ingevuld kunnen worden). bedrag is positief voor
  // meerwerk, negatief voor minderwerk (zelfde teken-conventie als
  // credit-regels, zie prijs-helpers.js). Een bewust ingevulde 0 is toegestaan
  // (bv. werk dat 1-op-1 tegen ander werk is weggestreept) — leeg is iets
  // anders dan 0: dat wordt bedrag NULL ("bedrag volgt nog", later in te
  // vullen via de PATCH hieronder). Alle regels landen in het al openstaande
  // meerwerkformulier van deze klant/offerte (zie zorgVoorOpenMeerwerkFormulier
  // hieronder) — niet een nieuw formulier per indiening: een meerwerkformulier
  // is de optelling van ALLE meerwerk tot het wordt afgesloten/gefactureerd,
  // meestal pas aan het eind van het project.
  if (req.method === 'POST' && req.query.meerwerkpostToevoegen) {
    const body = req.body || {};
    const klantId = parseInt(body.klantId, 10);
    const offerteId = body.offerteId ? parseInt(body.offerteId, 10) : null;
    const regelsRuw = Array.isArray(body.regels) ? body.regels : [];
    const regels = [];
    for (const r of regelsRuw) {
      const omschrijving = str(r && r.omschrijving);
      if (!omschrijving) continue;
      const bedragRuw = r && r.bedrag;
      const heeftBedrag = !(bedragRuw === null || bedragRuw === undefined || bedragRuw === '');
      if (heeftBedrag && !Number.isFinite(Number(bedragRuw))) {
        res.status(400).json({ error: `Ongeldig bedrag bij "${omschrijving}"` });
        return;
      }
      regels.push({ omschrijving, bedrag: heeftBedrag ? Number(bedragRuw) : null });
    }
    if (!klantId || !regels.length) {
      res.status(400).json({ error: 'klantId en minstens één regel met een omschrijving zijn verplicht' });
      return;
    }
    try {
      const { rows: klantCheck } = await sql`SELECT id FROM klanten WHERE id = ${klantId} AND bedrijf_id = ${sessie.bedrijfId}`;
      if (!klantCheck.length) { res.status(404).json({ error: 'Klant niet gevonden' }); return; }
      if (offerteId) {
        const { rows: offerteCheck } = await sql`SELECT id FROM offertes WHERE id = ${offerteId} AND klant_id = ${klantId} AND bedrijf_id = ${sessie.bedrijfId}`;
        if (!offerteCheck.length) { res.status(400).json({ error: 'Deze offerte hoort niet bij deze klant' }); return; }
      }
      const formulier = await zorgVoorOpenMeerwerkFormulier(klantId, offerteId, sessie.bedrijfId);
      const geinsert = await Promise.all(regels.map((r) => sql`
        INSERT INTO meerwerk_posten (klant_id, omschrijving, bedrag, formulier_id, bedrijf_id)
        VALUES (${klantId}, ${r.omschrijving}, ${r.bedrag}, ${formulier.id}, ${sessie.bedrijfId})
        RETURNING id, omschrijving, bedrag, aangemaakt_op
      `));
      const posten = geinsert.map(({ rows }) => ({ id: String(rows[0].id), omschrijving: rows[0].omschrijving, bedrag: rows[0].bedrag === null ? null : Number(rows[0].bedrag), aangemaaktOp: rows[0].aangemaakt_op, formulierId: String(formulier.id) }));
      res.status(200).json({
        posten,
        formulier: { id: String(formulier.id), code: meerwerkFormulierCode(formulier.id), offerteId: formulier.offerte_id == null ? null : String(formulier.offerte_id), aangemaaktOp: formulier.aangemaakt_op }
      });
    } catch (err) {
      console.error('Opslaan meerwerkposten mislukt:', err);
      res.status(502).json({ error: 'Opslaan mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  // Sluit het openstaande meerwerkformulier van deze klant handmatig af
  // (zie "Formulier afsluiten" in dashboard.html) — bv. omdat er nu toch
  // tussentijds gefactureerd gaat worden, of om gewoon bewust een knip aan
  // te brengen. Nieuwe posten (ook voor dezelfde offerte) komen daarna in
  // een vers formulier terecht, zie zorgVoorOpenMeerwerkFormulier hieronder.
  // Zet GEEN gefactureerd_op: dat gebeurt alleen echt bij het aanmaken van
  // een factuur (zie facturen.js), een handmatige afsluiting betekent niet
  // per se dat het al gefactureerd is.
  if (req.method === 'POST' && req.query.meerwerkformulierAfsluiten) {
    const body = req.body || {};
    const formulierId = parseInt(body.formulierId, 10);
    const klantId = parseInt(body.klantId, 10);
    if (!formulierId || !klantId) { res.status(400).json({ error: 'formulierId en klantId zijn verplicht' }); return; }
    try {
      const { rowCount } = await sql`UPDATE meerwerk_formulieren SET gesloten_op = now() WHERE id = ${formulierId} AND klant_id = ${klantId} AND bedrijf_id = ${sessie.bedrijfId} AND gesloten_op IS NULL`;
      if (!rowCount) { res.status(404).json({ error: 'Niet gevonden, of al afgesloten' }); return; }
      res.status(200).json({ ok: true });
    } catch (err) {
      console.error('Afsluiten meerwerkformulier mislukt:', err);
      res.status(502).json({ error: 'Afsluiten mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  // Werkt een al bestaande post bij: omschrijving (bv. een typefout
  // herstellen) en bedrag in één keer (zie "Bewerken" in dashboard.html) —
  // bedrag mag leeg/null blijven ("bedrag volgt nog"), een bewuste 0 is ook
  // toegestaan.
  if (req.method === 'PATCH' && req.query.meerwerkpostId) {
    const postId = parseInt(req.query.meerwerkpostId, 10);
    const body = req.body || {};
    const omschrijving = typeof body.omschrijving === 'string' ? body.omschrijving.trim() : '';
    const bedrag = (body.bedrag === null || body.bedrag === '' || body.bedrag === undefined) ? null : Number(body.bedrag);
    if (!postId || !omschrijving || (bedrag !== null && !Number.isFinite(bedrag))) {
      res.status(400).json({ error: 'meerwerkpostId en een omschrijving zijn verplicht; bedrag moet leeg of een geldig getal zijn' });
      return;
    }
    try {
      const { rowCount } = await sql`UPDATE meerwerk_posten SET omschrijving = ${omschrijving}, bedrag = ${bedrag} WHERE id = ${postId} AND bedrijf_id = ${sessie.bedrijfId}`;
      if (!rowCount) { res.status(404).json({ error: 'Niet gevonden' }); return; }
      res.status(200).json({ ok: true });
    } catch (err) {
      console.error('Bijwerken meerwerkpost mislukt:', err);
      res.status(502).json({ error: 'Bijwerken mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  if (req.method === 'DELETE' && req.query.meerwerkpostId) {
    const postId = parseInt(req.query.meerwerkpostId, 10);
    if (!postId) { res.status(400).json({ error: 'meerwerkpostId is verplicht' }); return; }
    try {
      const { rowCount } = await sql`DELETE FROM meerwerk_posten WHERE id = ${postId} AND bedrijf_id = ${sessie.bedrijfId}`;
      if (!rowCount) { res.status(404).json({ error: 'Niet gevonden' }); return; }
      res.status(200).json({ ok: true });
    } catch (err) {
      console.error('Verwijderen meerwerkpost mislukt:', err);
      res.status(502).json({ error: 'Verwijderen mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  // Markeert een door de klant achtergelaten vraag/suggestie (zie
  // meerwerkToken-tak in offerte-publiek.js) als gelezen — alleen vanuit het
  // dashboard, de klant zelf kan dit niet terugdraaien.
  if (req.method === 'PATCH' && req.query.meerwerkberichtId) {
    const berichtId = parseInt(req.query.meerwerkberichtId, 10);
    if (!berichtId) { res.status(400).json({ error: 'meerwerkberichtId is verplicht' }); return; }
    try {
      const { rowCount } = await sql`UPDATE meerwerk_berichten SET gelezen_op = now() WHERE id = ${berichtId} AND bedrijf_id = ${sessie.bedrijfId} AND gelezen_op IS NULL`;
      if (!rowCount) { res.status(404).json({ error: 'Niet gevonden' }); return; }
      res.status(200).json({ ok: true });
    } catch (err) {
      console.error('Bijwerken meerwerkbericht mislukt:', err);
      res.status(502).json({ error: 'Bijwerken mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  // Geeft het deelbare-linktoken van de meerwerklijst van een klant terug, en
  // genereert er eentje (zelfde aanpak als werkplanningen/werkomschrijvingen,
  // zie offertes.js) als deze klant er nog geen heeft.
  if (req.method === 'POST' && req.query.meerwerklijstToken) {
    const klantId = parseInt((req.body || {}).klantId, 10);
    if (!klantId) { res.status(400).json({ error: 'klantId is verplicht' }); return; }
    try {
      const token = await zorgVoorMeerwerklijstToken(klantId, sessie.bedrijfId);
      if (!token) { res.status(404).json({ error: 'Klant niet gevonden' }); return; }
      res.status(200).json({ token });
    } catch (err) {
      console.error('Ophalen deel-token mislukt:', err);
      res.status(502).json({ error: 'Mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  // "Mail link naar klant" — stuurt de deelbare /meerwerklijst.html-link naar
  // het e-mailadres van de klant (zelfde foutmelding als bij "Mail offerte"/
  // "Mail planning" als dat ontbreekt, zie offertes.js).
  if (req.method === 'POST' && req.query.meerwerklijstMailen) {
    const klantId = parseInt((req.body || {}).klantId, 10);
    if (!klantId) { res.status(400).json({ error: 'klantId is verplicht' }); return; }
    try {
      const { rows } = await sql`SELECT klantnaam, email FROM klanten WHERE id = ${klantId} AND bedrijf_id = ${sessie.bedrijfId}`;
      if (!rows.length) { res.status(404).json({ error: 'Klant niet gevonden' }); return; }
      const klant = rows[0];
      if (!klant.email) {
        res.status(400).json({ error: 'Deze klant heeft geen e-mailadres. Vul dat eerst in via "Bewerken" op het klantkaartje.' });
        return;
      }
      const token = await zorgVoorMeerwerklijstToken(klantId, sessie.bedrijfId);
      const baseUrl = getBaseUrl(req);
      const link = `${baseUrl}/meerwerklijst.html?token=${encodeURIComponent(token)}`;
      await sendEmail({
        to: klant.email,
        subject: `Overzicht meer-/minderwerk — ${sessie.naam}`,
        fromName: sessie.naam,
        replyTo: sessie.contactEmail,
        html: layout({
          title: 'Overzicht meer-/minderwerk',
          bedrijfsnaam: sessie.naam,
          contactEmail: sessie.contactEmail,
          websiteUrl: sessie.websiteUrl,
          logoUrl: resolveLogoUrl(sessie.logoUrlEmail, baseUrl),
          accentKleur: sessie.accentKleur,
          lettertype: sessie.lettertype,
          bodyHtml:
            `<p>Beste ${escMail(klant.klantnaam || '')},</p>` +
            `<p>Via de onderstaande link kunt u op elk moment het overzicht van het meer-/minderwerk bij uw project inzien, met de bedragen en het actuele totaal. Heeft u een vraag of suggestie, dan kunt u die direct op die pagina achterlaten.</p>` +
            button('Bekijk meer-/minderwerk', link, sessie.accentKleur) +
            signature(sessie.naam)
        })
      });
      res.status(200).json({ ok: true });
    } catch (err) {
      console.error('Mailen meerwerklijst mislukt:', err);
      res.status(502).json({ error: 'Mailen mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  if (req.method === 'GET') {
    try {
      const [{ rows }, { rows: akkoordOffertes }, { rows: meerwerkTotalen }] = await Promise.all([
        sql`
          SELECT k.*,
            COALESCE(
              (SELECT json_agg(json_build_object('id', n.id, 'tekst', n.tekst, 'aangemaaktOp', n.aangemaakt_op) ORDER BY n.aangemaakt_op DESC)
               FROM klant_notities n WHERE n.klant_id = k.id),
              '[]'
            ) AS notities_lijst,
            COALESCE(
              (SELECT json_agg(json_build_object('id', p.id, 'omschrijving', p.omschrijving, 'bedrag', p.bedrag, 'aangemaaktOp', p.aangemaakt_op, 'formulierId', p.formulier_id) ORDER BY p.aangemaakt_op DESC)
               FROM meerwerk_posten p WHERE p.klant_id = k.id),
              '[]'
            ) AS meerwerk_posten_lijst,
            COALESCE(
              (SELECT json_agg(json_build_object('id', f.id, 'offerteId', f.offerte_id, 'offerteNummer', o.offerte_nummer, 'aangemaaktOp', f.aangemaakt_op, 'geslotenOp', f.gesloten_op, 'gefactureerdOp', f.gefactureerd_op) ORDER BY f.aangemaakt_op DESC)
               FROM meerwerk_formulieren f LEFT JOIN offertes o ON o.id = f.offerte_id WHERE f.klant_id = k.id),
              '[]'
            ) AS meerwerk_formulieren_lijst,
            COALESCE(
              (SELECT json_agg(json_build_object('id', b.id, 'tekst', b.tekst, 'gelezenOp', b.gelezen_op, 'aangemaaktOp', b.aangemaakt_op) ORDER BY b.aangemaakt_op DESC)
               FROM meerwerk_berichten b WHERE b.klant_id = k.id),
              '[]'
            ) AS meerwerk_berichten_lijst,
            COALESCE((SELECT SUM(i.bedrag_excl) FROM inkoop_facturen i WHERE i.klant_id = k.id), 0) AS inkoop_excl
          FROM klanten k
          WHERE k.bedrijf_id = ${sessie.bedrijfId}
          ORDER BY k.klantnaam ASC LIMIT 100
        `,
        sql`SELECT klant_id, prijsregels FROM offertes WHERE status = 'Akkoord' AND bedrijf_id = ${sessie.bedrijfId}`,
        sql`SELECT klant_id, COALESCE(SUM(bedrag_excl), 0) AS totaal FROM facturen WHERE offerte_id IS NULL AND bedrijf_id = ${sessie.bedrijfId} GROUP BY klant_id`
      ]);

      const omzetPerKlant = {};
      akkoordOffertes.forEach(function (o) {
        const totalen = berekenPrijsTotalen(parsePrijsregels(o.prijsregels));
        omzetPerKlant[o.klant_id] = (omzetPerKlant[o.klant_id] || 0) + totalen.subtotaal;
      });
      meerwerkTotalen.forEach(function (r) {
        omzetPerKlant[r.klant_id] = (omzetPerKlant[r.klant_id] || 0) + Number(r.totaal);
      });

      res.status(200).json({ records: rows.map(function (row) { return toRecord(row, omzetPerKlant); }) });
    } catch (err) {
      console.error('Ophalen klanten mislukt:', err);
      res.status(502).json({ error: 'Ophalen mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  if (req.method === 'POST') {
    const body = req.body || {};
    const naam = str(body.naam);
    if (!naam) {
      res.status(400).json({ error: 'Naam is verplicht' });
      return;
    }
    const telefoon = str(body.telefoon) || null;
    const email = str(body.email) || null;
    const adres = str(body.adres) || null;
    const postcode = str(body.postcode) || null;
    const stad = str(body.stad) || null;
    const project = str(body.project) || null;
    const status = str(body.status) || null;
    const notities = str(body.notities) || null;

    try {
      const { rows } = await sql`
        INSERT INTO klanten (klantnaam, telefoonnummer, email, adres, postcode, stad, project, status, notities, bedrijf_id)
        VALUES (${naam}, ${telefoon}, ${email}, ${adres}, ${postcode}, ${stad}, ${project}, ${status}, ${notities}, ${sessie.bedrijfId})
        RETURNING *
      `;
      // Tweede argument (omzetPerKlant) leeg: een net aangemaakte klant heeft
      // per definitie nog geen offertes/meerwerk, dus omzet is gewoon 0 —
      // geen aparte aggregatiequery nodig zoals bij GET.
      res.status(200).json({ record: toRecord(rows[0], {}) });
    } catch (err) {
      console.error('Aanmaken klant mislukt:', err);
      res.status(502).json({ error: 'Aanmaken mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  if (req.method === 'PATCH') {
    const body = req.body || {};
    const id = parseInt(body.id, 10);
    if (!id) {
      res.status(400).json({ error: 'id is verplicht' });
      return;
    }

    const hasStatus = typeof body.status === 'string';
    const hasKlantnaam = typeof body.klantnaam === 'string';
    const hasTelefoon = typeof body.telefoon === 'string';
    const hasEmail = typeof body.email === 'string';
    const hasAdres = typeof body.adres === 'string';
    const hasPostcode = typeof body.postcode === 'string';
    const hasStad = typeof body.stad === 'string';
    const hasProject = typeof body.project === 'string';
    const hasFactuurpartij = typeof body.factuurpartij === 'string';
    if (!hasStatus && !hasKlantnaam && !hasTelefoon && !hasEmail && !hasAdres && !hasPostcode && !hasStad && !hasProject && !hasFactuurpartij) {
      res.status(400).json({ error: 'Niets om bij te werken' });
      return;
    }
    if (hasKlantnaam && !str(body.klantnaam)) {
      res.status(400).json({ error: 'Naam mag niet leeg zijn' });
      return;
    }
    if (hasFactuurpartij && !['rola', 'jl'].includes(str(body.factuurpartij))) {
      res.status(400).json({ error: 'Factuurpartij moet "rola" of "jl" zijn' });
      return;
    }

    try {
      const { rows } = await sql`
        UPDATE klanten SET
          status = CASE WHEN ${hasStatus} THEN ${str(body.status)} ELSE status END,
          klantnaam = CASE WHEN ${hasKlantnaam} THEN ${str(body.klantnaam)} ELSE klantnaam END,
          telefoonnummer = CASE WHEN ${hasTelefoon} THEN ${str(body.telefoon) || null} ELSE telefoonnummer END,
          email = CASE WHEN ${hasEmail} THEN ${str(body.email) || null} ELSE email END,
          adres = CASE WHEN ${hasAdres} THEN ${str(body.adres) || null} ELSE adres END,
          postcode = CASE WHEN ${hasPostcode} THEN ${str(body.postcode) || null} ELSE postcode END,
          stad = CASE WHEN ${hasStad} THEN ${str(body.stad) || null} ELSE stad END,
          project = CASE WHEN ${hasProject} THEN ${str(body.project) || null} ELSE project END,
          factuurpartij = CASE WHEN ${hasFactuurpartij} THEN ${str(body.factuurpartij)} ELSE factuurpartij END
        WHERE id = ${id} AND bedrijf_id = ${sessie.bedrijfId} RETURNING *
      `;
      if (!rows.length) {
        res.status(404).json({ error: 'Niet gevonden' });
        return;
      }
      // Zelfde reden als bij het aanmaken hierboven: toRecord verwacht een
      // omzetPerKlant-kaart (voor OmzetExcl) als tweede argument. Zonder die
      // (dus omzetPerKlant undefined) crashte dit met "Cannot read properties
      // of undefined" zodra er een klant_id op werd opgezocht — de wijziging
      // zelf sloeg dan al wél op, alleen het teruggeven van de bijgewerkte
      // rij niet. De klantenlijst wordt na het opslaan toch via GET
      // herladen (met de echte omzet), dus hier is een lege kaart genoeg.
      res.status(200).json({ record: toRecord(rows[0], {}) });
    } catch (err) {
      console.error('Bijwerken klant mislukt:', err);
      res.status(502).json({ error: 'Bijwerken mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  if (req.method === 'DELETE') {
    const id = parseInt((req.query && req.query.id) || (req.body && req.body.id), 10);
    if (!id) {
      res.status(400).json({ error: 'id is verplicht' });
      return;
    }
    try {
      // Eerst eigenaarschap vaststellen, vóórdat er iets wordt opgehaald: de
      // klant_documenten/inkoop_facturen-queries hieronder filteren alleen op
      // klant_id, dus zonder deze check zou een id van een ANDER bedrijf hun
      // blob_urls ophalen — en, erger, straks ook echt laten verwijderen.
      const { rows: klantCheck } = await sql`SELECT id FROM klanten WHERE id = ${id} AND bedrijf_id = ${sessie.bedrijfId}`;
      if (!klantCheck.length) {
        res.status(404).json({ error: 'Niet gevonden' });
        return;
      }
      const { rows: docs } = await sql`SELECT blob_url FROM klant_documenten WHERE klant_id = ${id}`;
      const { rows: inkoopDocs } = await sql`SELECT blob_url FROM inkoop_facturen WHERE klant_id = ${id} AND blob_url IS NOT NULL`;
      const { rowCount } = await sql`DELETE FROM klanten WHERE id = ${id} AND bedrijf_id = ${sessie.bedrijfId}`;
      if (!rowCount) {
        res.status(404).json({ error: 'Niet gevonden' });
        return;
      }
      // Bestanden in Blob-storage vallen niet onder de database-cascade
      // (offertes/documenten/notities/inkoopfacturen-rijen wel, via ON DELETE CASCADE).
      await Promise.all(docs.concat(inkoopDocs).map((d) => del(d.blob_url).catch((err) => console.error('Verwijderen blob mislukt:', err))));
      res.status(200).json({ ok: true });
    } catch (err) {
      console.error('Verwijderen klant mislukt:', err);
      res.status(502).json({ error: 'Verwijderen mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  res.setHeader('Allow', 'GET, POST, PATCH, DELETE');
  res.status(405).json({ error: 'Method not allowed' });
};
