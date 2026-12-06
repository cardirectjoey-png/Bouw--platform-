// Vercel serverless functie: offertes per klant beheren vanuit het
// dashboard. Alleen toegankelijk met een geldige dashboard-sessie.
// Aanmaken genereert een uniek, niet-raadbaar linkje (token) dat je zelf
// achter de "Akkoord"-knop in de offerte-HTML plakt die je naar de klant
// stuurt (zie offerte.html + api/offerte-publiek.js / offerte-akkoord.js).
//
// POST ondersteunt twee manieren om de offerte-HTML te vullen: zelf plakken
// (offerteHtml) of automatisch laten opstellen uit een losse platte tekst
// (werkomschrijvingTekst, via het vaste sjabloon + AI, zie offerte-ai.js).
// Dit zit in dit endpoint i.p.v. een los endpoint vanwege de limiet van 12
// serverless functions op het Vercel Hobby-plan.

const crypto = require('crypto');
const { requireSession } = require('./_lib/auth');
const { sql, ensureSchema } = require('./_lib/db');
const { fillOfferteTemplate, berekenPrijsTotalen, formatEuro, extractOfferteVelden, actueleVoorwaardenSectieHtml, vervangAlgemeneVoorwaardenInOfferteHtml } = require('./_lib/offerte-template');
const { genereerOfferteInhoud, maakWijzigingsplan, voerWijzigingsplanUit } = require('./_lib/offerte-ai');
const { genereerWerkplanning, pasWerkplanningAan } = require('./_lib/werkplanning-ai');
const { genereerWerkomschrijving } = require('./_lib/werkomschrijving-ai');
const { bouwWerkplanningXlsx, bouwWerkplanningPrintHtml } = require('./_lib/werkplanning-xlsx');
const { renderHtmlToPdf } = require('./_lib/pdf-renderer');
const { sendEmail } = require('./_lib/email');
const { esc: escHtmlMail, layout, button, signature, resolveLogoUrl } = require('./_lib/email-templates');

function getBaseUrl(req) {
  const proto = req.headers['x-forwarded-proto'] || 'https';
  const host = req.headers.host;
  return `${proto}://${host}`;
}

function vandaag() {
  return new Date().toLocaleDateString('nl-NL', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

function str(v) {
  return typeof v === 'string' ? v.trim() : '';
}

// Bepaalt het eerstvolgende offertenummer op basis van het hoogste al
// gebruikte nummer: pakt het trailing cijferblok, telt er 1 bij op en
// behoudt eventuele voorloopnullen en een eventueel voorvoegsel. Dient
// puur als handig voorstel — de gebruiker kan het altijd nog aanpassen.
function volgendeOfferteNummer(nummers) {
  let best = null;
  (nummers || []).forEach((nr) => {
    const m = /^(.*?)(\d+)$/.exec(String(nr || '').trim());
    if (!m) return;
    const value = parseInt(m[2], 10);
    if (!best || value > best.value) {
      best = { prefix: m[1], digits: m[2].length, value };
    }
  });
  if (!best) return '';
  let nextStr = String(best.value + 1);
  while (nextStr.length < best.digits) nextStr = '0' + nextStr;
  return best.prefix + nextStr;
}

// prijsregels uit het formulier opschonen: alleen regels met een geldig
// bedrag > 0 en btw 21 of 9 behouden.
function schoonPrijsregels(input) {
  if (!Array.isArray(input)) return [];
  return input
    .map((r) => ({
      omschrijving: str(r && r.omschrijving),
      bedrag: Number(r && r.bedrag),
      btwPercentage: Number(r && r.btwPercentage) === 9 ? 9 : 21
    }))
    .filter((r) => r.omschrijving && Number.isFinite(r.bedrag) && r.bedrag > 0);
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

function parseWerkplanning(json) {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (err) {
    return null;
  }
}

// Zet de rijen van een werkplanningen-query om in een { offerteId: [...] }
// map, hoofdplanning eerst (zie de ORDER BY is_hoofd DESC bij de aanroepen
// hiervan) — zodat toRecord() een offerte in één keer van zijn volledige
// planningenlijst kan voorzien zonder dat elke offerte een eigen query
// nodig heeft.
function groepeerWerkplanningen(rows) {
  const map = {};
  rows.forEach((row) => {
    const planning = Object.assign(
      { id: String(row.id), isHoofd: !!row.is_hoofd, naam: row.naam },
      parseWerkplanning(row.data) || {}
    );
    const key = String(row.offerte_id);
    if (!map[key]) map[key] = [];
    map[key].push(planning);
  });
  return map;
}

function parseWerkomschrijvingData(json) {
  if (!json) return { regels: [] };
  try {
    const parsed = JSON.parse(json);
    return parsed && typeof parsed === 'object' && Array.isArray(parsed.regels) ? parsed : { regels: [] };
  } catch (err) {
    return { regels: [] };
  }
}

// Zelfde opzet als groepeerWerkplanningen hierboven, voor de
// werkomschrijvingen-tabel (losse, AI-gegenereerde checklists per offerte —
// NIET te verwarren met het al bestaande werkomschrijvingTekst-veld
// hieronder bij het aanmaken/bewerken van een offerte, dat is de vrije
// brontekst waaruit de offerte-HTML zelf wordt opgesteld).
function groepeerWerkomschrijvingen(rows) {
  const map = {};
  rows.forEach((row) => {
    const lijst = Object.assign(
      { id: String(row.id), titel: row.titel, tips: row.tips, categorie: row.categorie || 'werkomschrijving', aangemaaktOp: row.aangemaakt_op },
      parseWerkomschrijvingData(row.data)
    );
    const key = String(row.offerte_id);
    if (!map[key]) map[key] = [];
    map[key].push(lijst);
  });
  return map;
}

// INSERT (planningId leeg — een nieuwe planning, bv. de eerste hoofdplanning
// van een offerte of een net met "Maak detailplanning van deze periode"
// gestarte, nog nooit opgeslagen detailplanning) of UPDATE (planningId
// gezet — een al bestaande hoofd- of detailplanning) van één rij in
// werkplanningen. Gedeeld door genereren/aanpassen/opslaan/terugzetten
// hieronder, die alleen verschillen in HOE de data-inhoud tot stand komt.
// isHoofd/naam worden alleen bij een INSERT gebruikt — eenmaal aangemaakt
// wisselt een planning niet meer van identiteit. Bij een UPDATE wordt de
// staat van vóór deze wijziging eerst weggeschreven naar
// werkplanning_versies (zie db.js) — dat is de enige plek waar dat gebeurt,
// dus elke wijziging via genereren/aanpassen/opslaan/terugzetten bouwt
// automatisch versiegeschiedenis op voor "Terug naar vorige versie".
async function opslaanWerkplanningRij({ offerteId, planningId, isHoofd, naam, data, bedrijfId }) {
  const json = JSON.stringify(data);
  if (planningId) {
    const { rows: huidig } = await sql`SELECT data FROM werkplanningen WHERE id = ${planningId} AND offerte_id = ${offerteId} AND bedrijf_id = ${bedrijfId}`;
    if (!huidig.length) {
      const err = new Error('Werkplanning niet gevonden');
      err.status = 404;
      throw err;
    }
    await sql`INSERT INTO werkplanning_versies (werkplanning_id, data) VALUES (${planningId}, ${huidig[0].data})`;
    // Niet onbeperkt laten groeien — de laatste 20 versies per planning zijn
    // meer dan genoeg om een ongelukje van een medewerker terug te draaien.
    await sql`
      DELETE FROM werkplanning_versies WHERE werkplanning_id = ${planningId} AND id NOT IN (
        SELECT id FROM werkplanning_versies WHERE werkplanning_id = ${planningId} ORDER BY aangemaakt_op DESC LIMIT 20
      )
    `;
    const { rows } = await sql`
      UPDATE werkplanningen SET data = ${json} WHERE id = ${planningId} AND offerte_id = ${offerteId} AND bedrijf_id = ${bedrijfId}
      RETURNING id, is_hoofd, naam
    `;
    return Object.assign({ id: String(rows[0].id), isHoofd: rows[0].is_hoofd, naam: rows[0].naam }, data);
  }
  const { rows } = await sql`
    INSERT INTO werkplanningen (offerte_id, is_hoofd, naam, data, bedrijf_id)
    VALUES (${offerteId}, ${!!isHoofd}, ${naam || null}, ${json}, ${bedrijfId})
    RETURNING id, is_hoofd, naam
  `;
  return Object.assign({ id: String(rows[0].id), isHoofd: rows[0].is_hoofd, naam: rows[0].naam }, data);
}

// Geeft het deelbare-linktoken van een planning terug, en genereert er
// eentje (zelfde aanpak als offertes/facturen, zie boven) als deze planning
// er nog geen heeft — gedeeld door "Kopieer deelbare link" en "Mail
// planning" hieronder, die allebei een werkende /werkplanning.html-link
// nodig hebben.
async function zorgVoorWerkplanningToken(planningId, bedrijfId) {
  const { rows } = await sql`SELECT token FROM werkplanningen WHERE id = ${planningId} AND bedrijf_id = ${bedrijfId}`;
  if (!rows.length) return null;
  let token = rows[0].token;
  if (!token) {
    token = crypto.randomBytes(9).toString('base64url');
    await sql`UPDATE werkplanningen SET token = ${token} WHERE id = ${planningId} AND bedrijf_id = ${bedrijfId}`;
  }
  return token;
}

// Zelfde aanpak als hierboven, voor de "Printen"-knop in de mail van een
// werkomschrijving/materialenlijst (zie werkomschrijvingMailen hieronder) —
// linkt naar werkomschrijving.html, een losse, openbare pagina met alleen
// het logo en de lijst zelf (geen offerte-/klantgegevens, geen datums),
// zodat de klant 'm met een echte "Printen"-knop kan afdrukken i.p.v. de
// (in e-mailclients onwerkbare) JS van een knop in de mail zelf.
async function zorgVoorWerkomschrijvingToken(werkomschrijvingId, bedrijfId) {
  const { rows } = await sql`SELECT token FROM werkomschrijvingen WHERE id = ${werkomschrijvingId} AND bedrijf_id = ${bedrijfId}`;
  if (!rows.length) return null;
  let token = rows[0].token;
  if (!token) {
    token = crypto.randomBytes(9).toString('base64url');
    await sql`UPDATE werkomschrijvingen SET token = ${token} WHERE id = ${werkomschrijvingId} AND bedrijf_id = ${bedrijfId}`;
  }
  return token;
}

// Haalt en controleert een offerte voor "AI laten aanvullen of een hoofdstuk
// aanpassen" (gebruikt door zowel het plan maken als het uitvoeren ervan).
// Gooit een Error met een .status erop als er iets niet klopt, zodat de
// aanroeper die rechtstreeks als response-status kan gebruiken.
async function laadOfferteVoorAanvullen(offerteId, bedrijfId) {
  const { rows } = await sql`SELECT * FROM offertes WHERE id = ${offerteId} AND bedrijf_id = ${bedrijfId}`;
  const offerte = rows[0];
  if (!offerte) {
    const err = new Error('Offerte niet gevonden');
    err.status = 404;
    throw err;
  }
  if (offerte.status === 'Akkoord') {
    const err = new Error('Deze offerte is al geaccepteerd en kan niet meer gewijzigd worden.');
    err.status = 409;
    throw err;
  }
  const velden = extractOfferteVelden(offerte.offerte_html);
  if (!velden.introductieHtml || !velden.werkzaamhedenHtml) {
    const err = new Error('Kon de bestaande offerte-inhoud niet uitlezen om aan te vullen. Vul in plaats daarvan een werkomschrijving in om de inhoud opnieuw te laten opstellen.');
    err.status = 400;
    throw err;
  }
  return { offerte, velden };
}

// Haalt en controleert beide offertes voor het samenvoegen (gebruikt door
// zowel het plan maken als het uitvoeren ervan, zie hieronder). Gooit een
// Error met een .status erop als er iets niet klopt, zodat de aanroeper die
// rechtstreeks als response-status kan gebruiken.
async function laadOffertesVoorSamenvoegen(doelId, bronId, bedrijfId) {
  const { rows: doelRows } = await sql`SELECT * FROM offertes WHERE id = ${doelId} AND bedrijf_id = ${bedrijfId}`;
  const { rows: bronRows } = await sql`SELECT * FROM offertes WHERE id = ${bronId} AND bedrijf_id = ${bedrijfId}`;
  const doel = doelRows[0];
  const bron = bronRows[0];
  if (!doel || !bron) {
    const err = new Error('Een van beide offertes is niet gevonden');
    err.status = 404;
    throw err;
  }
  if (doel.klant_id !== bron.klant_id) {
    const err = new Error('Beide offertes moeten van dezelfde klant zijn');
    err.status = 400;
    throw err;
  }
  if (doel.status === 'Akkoord') {
    const err = new Error('Deze offerte is al geaccepteerd en kan niet meer gewijzigd worden.');
    err.status = 409;
    throw err;
  }
  const doelVelden = extractOfferteVelden(doel.offerte_html);
  const bronVelden = extractOfferteVelden(bron.offerte_html);
  if (!doelVelden.introductieHtml || !doelVelden.werkzaamhedenHtml || !bronVelden.werkzaamhedenHtml) {
    const err = new Error('Kon de inhoud van een van beide offertes niet uitlezen om samen te voegen.');
    err.status = 400;
    throw err;
  }
  return { doel, bron, doelVelden, bronVelden };
}

function samenvoegInstructie(bronVelden) {
  return (
    'Dit is een andere offerte voor dezelfde klant. Doel: de huidige offerte aanvullen met wat er in de werkzaamheden hieronder staat, zonder dat er ook maar iets uit de huidige offerte verdwijnt of wordt ingekort — er mag alleen tekst bíjkomen.\n\n' +
    'Beoordeel per onderdeel uit de andere offerte hieronder:\n' +
    '- Hoort dit onderwerp al bij een bestaand hoofdstuk in de huidige offerte (zelfde ruimte/bouwfase/onderdeel, ook als het er anders geformuleerd staat)? Vul dan dát bestaande hoofdstuk aan met het ontbrekende deel (type "aanpassen") — de rest van dat hoofdstuk blijft exact zoals het was, er wordt alleen aan toegevoegd.\n' +
    '- Is het een onderwerp dat nog helemaal niet in de huidige offerte voorkomt? Maak daar dan een nieuw hoofdstuk voor (type "nieuw"), op een logische plek in de volgorde.\n' +
    '- Staat iets al (ook in andere bewoordingen) volledig in de huidige offerte? Laat dat hoofdstuk dan met rust.\n\n' +
    'Werkzaamheden uit de andere offerte:\n' + bronVelden.werkzaamhedenHtml
  );
}

// Zet een door maakWijzigingsplan opgeleverd plan om in leesbare platte
// tekst, zodat de gebruiker in het dashboard kan beoordelen wat er precies
// gaat gebeuren vóórdat het daadwerkelijk wordt doorgevoerd.
function samenvattingVanPlan(plan, bestaandeSecties) {
  const titelVanNummer = (nr) => {
    if (nr === 0 || nr == null) return null;
    const sectie = (bestaandeSecties || []).find((s) => s.nummer === nr);
    return sectie ? sectie.titel : null;
  };

  const regels = [];
  if (plan.nieuweIntroductieHtml) {
    regels.push('De introductietekst van de offerte wordt aangepast.');
  }
  (Array.isArray(plan.wijzigingen) ? plan.wijzigingen : []).forEach((w) => {
    if (w.type === 'aanpassen' && w.hoofdstukNummer != null) {
      const titel = titelVanNummer(w.hoofdstukNummer);
      regels.push('Hoofdstuk ' + w.hoofdstukNummer + (titel ? ' ("' + titel + '")' : '') + ' wordt aangevuld: ' + w.opdracht);
    } else if (w.type === 'verwijderen' && w.hoofdstukNummer != null) {
      const titel = titelVanNummer(w.hoofdstukNummer);
      regels.push('Hoofdstuk ' + w.hoofdstukNummer + (titel ? ' ("' + titel + '")' : '') + ' wordt volledig verwijderd' + (w.opdracht ? ' (' + w.opdracht + ')' : '') + '. De hoofdstukken erna worden opnieuw doorlopend genummerd.');
    } else if (w.type === 'nieuw') {
      const naTitel = titelVanNummer(w.naHoofdstukNummer);
      const plek = (w.naHoofdstukNummer === 0 || w.naHoofdstukNummer == null)
        ? 'vooraan'
        : 'na hoofdstuk ' + w.naHoofdstukNummer + (naTitel ? ' ("' + naTitel + '")' : '');
      regels.push('Nieuw hoofdstuk "' + (w.titel || '') + '" komt ' + plek + ': ' + w.opdracht);
    }
  });
  if (!regels.length) regels.push('Er worden geen wijzigingen voorgesteld.');
  return regels.map((r) => '- ' + r).join('\n');
}

// planningenMap (optioneel, zie groepeerWerkplanningen hierboven) voegt
// werkplanning/werkplanningen toe aan het record. Bewust WEGLATEN (niet op
// null/[] zetten) als er geen map is meegegeven: een aantal plekken hierna
// in dit bestand geeft toRecord()-resultaten terug die het dashboard met
// Object.assign in een al gecachet offerte-object plakt (bv. na het
// samenvoegen van offertes) — zouden deze velden daar altijd aanwezig zijn
// (ook als undefined), dan zou zo'n merge de al bekende planningenlijst van
// die offerte stilletjes wissen.
function toRecord(row, planningenMap, werkomschrijvingenMap) {
  const record = {
    id: String(row.id),
    klantId: String(row.klant_id),
    offerteNummer: row.offerte_nummer,
    token: row.token,
    bedrag: row.bedrag,
    prijsregels: row.prijsregels ? parsePrijsregels(row.prijsregels) : null,
    // Uit de opgeslagen offerte-HTML gehaald (zie extractOfferteVelden),
    // zodat het dashboard dit kan voorinvullen bij het bewerken van de
    // offerte zonder dat het apart in de database hoeft te staan.
    projectTitel: extractOfferteVelden(row.offerte_html).projectTitel,
    datumOfferte: extractOfferteVelden(row.offerte_html).datumOfferte,
    status: row.status,
    aangemaaktOp: row.aangemaakt_op,
    geaccepteerdOp: row.geaccepteerd_op,
    verzondenOp: row.verzonden_op
  };
  if (planningenMap) {
    const planningen = planningenMap[String(row.id)] || [];
    record.werkplanning = planningen.find((p) => p.isHoofd) || null;
    record.werkplanningen = planningen;
  }
  if (werkomschrijvingenMap) {
    record.werkomschrijvingen = werkomschrijvingenMap[String(row.id)] || [];
  }
  return record;
}

module.exports = async function handler(req, res) {
  // Nooit cachen: het dashboard haalt dit steeds opnieuw op na een wijziging
  // (bv. na het opslaan van een gewijzigde prijs) en moet dan altijd de
  // actuele gegevens terugkrijgen, niet een eerder bezoek aan dezelfde URL
  // uit de browsercache — anders lijkt een zojuist opgeslagen wijziging niet
  // aangekomen wanneer het bewerkformulier weer geopend wordt.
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

  if (req.method === 'GET') {
    if (req.query.volgende === '1') {
      try {
        const { rows } = await sql`SELECT offerte_nummer FROM offertes WHERE offerte_nummer IS NOT NULL AND bedrijf_id = ${sessie.bedrijfId}`;
        res.status(200).json({ volgendeNummer: volgendeOfferteNummer(rows.map((r) => r.offerte_nummer)) });
      } catch (err) {
        console.error('Bepalen volgend offertenummer mislukt:', err);
        res.status(502).json({ error: 'Mislukt', detail: String(err && err.message || err) });
      }
      return;
    }

    if (!req.query.klant_id) {
      // Geen klant_id: alle offertes van alle klanten samen, gebruikt door
      // het dashboardoverzicht (bv. "offertes die al > 14 dagen op reactie
      // wachten") zodat daar niet per klant apart voor opgehaald hoeft te
      // worden.
      try {
        const { rows } = await sql`
          SELECT o.*, k.klantnaam, k.email AS klant_email
          FROM offertes o
          JOIN klanten k ON k.id = o.klant_id
          WHERE o.bedrijf_id = ${sessie.bedrijfId}
          ORDER BY o.aangemaakt_op DESC
          LIMIT 300
        `;
        const { rows: planningRows } = await sql`
          SELECT id, offerte_id, is_hoofd, naam, data FROM werkplanningen
          WHERE bedrijf_id = ${sessie.bedrijfId}
          ORDER BY offerte_id, is_hoofd DESC, aangemaakt_op ASC
        `;
        const planningenMap = groepeerWerkplanningen(planningRows);
        const { rows: werkomschrijvingRows } = await sql`
          SELECT id, offerte_id, titel, tips, categorie, data, aangemaakt_op FROM werkomschrijvingen
          WHERE bedrijf_id = ${sessie.bedrijfId}
          ORDER BY offerte_id, aangemaakt_op ASC
        `;
        const werkomschrijvingenMap = groepeerWerkomschrijvingen(werkomschrijvingRows);
        res.status(200).json({
          // klantEmail: alleen gebruikt om in de "Mail planning"-keuzedialoog
          // (zie dashboard.html) te tonen náár welk adres er standaard
          // gemaild zou worden — welk adres daadwerkelijk gebruikt wordt
          // bepaalt de server (werkplanningMailen hieronder) zelf opnieuw.
          records: rows.map((row) => Object.assign(toRecord(row, planningenMap, werkomschrijvingenMap), { klantnaam: row.klantnaam, klantEmail: row.klant_email }))
        });
      } catch (err) {
        console.error('Ophalen alle offertes mislukt:', err);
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
        SELECT * FROM offertes WHERE klant_id = ${klantId} AND bedrijf_id = ${sessie.bedrijfId} ORDER BY aangemaakt_op DESC
      `;
      const { rows: planningRows } = await sql`
        SELECT id, offerte_id, is_hoofd, naam, data FROM werkplanningen
        WHERE bedrijf_id = ${sessie.bedrijfId} AND offerte_id IN (SELECT id FROM offertes WHERE klant_id = ${klantId} AND bedrijf_id = ${sessie.bedrijfId})
        ORDER BY offerte_id, is_hoofd DESC, aangemaakt_op ASC
      `;
      const planningenMap = groepeerWerkplanningen(planningRows);
      const { rows: werkomschrijvingRows } = await sql`
        SELECT id, offerte_id, titel, tips, categorie, data, aangemaakt_op FROM werkomschrijvingen
        WHERE bedrijf_id = ${sessie.bedrijfId} AND offerte_id IN (SELECT id FROM offertes WHERE klant_id = ${klantId} AND bedrijf_id = ${sessie.bedrijfId})
        ORDER BY offerte_id, aangemaakt_op ASC
      `;
      const werkomschrijvingenMap = groepeerWerkomschrijvingen(werkomschrijvingRows);
      res.status(200).json({ records: rows.map((row) => toRecord(row, planningenMap, werkomschrijvingenMap)) });
    } catch (err) {
      console.error('Ophalen offertes mislukt:', err);
      res.status(502).json({ error: 'Ophalen mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  if (req.method === 'POST' && req.body && req.body.backfillAlgemeneVoorwaarden) {
    // Eenmalige actie: de algemene voorwaarden in het sjabloon zijn gewijzigd
    // en moeten ook worden doorgevoerd in eerder aangemaakte offertes die de
    // klant nog niet heeft geaccepteerd. Geaccepteerde offertes (status
    // 'Akkoord') worden bewust met rust gelaten — dat is de versie waarmee de
    // klant heeft ingestemd. Introductie/werkzaamheden/prijs/klantgegevens
    // blijven voor elke offerte exact zoals ze waren; alleen de vaste
    // voorwaardensectie wordt vervangen (zie vervangAlgemeneVoorwaardenInOfferteHtml).
    try {
      const { rows } = await sql`SELECT id, offerte_html FROM offertes WHERE status != 'Akkoord' AND bedrijf_id = ${sessie.bedrijfId}`;
      const nieuweVoorwaarden = actueleVoorwaardenSectieHtml();
      let bijgewerkt = 0;
      const overgeslagenIds = [];
      for (const row of rows) {
        const nieuweHtml = vervangAlgemeneVoorwaardenInOfferteHtml(row.offerte_html, nieuweVoorwaarden);
        if (nieuweHtml == null) {
          overgeslagenIds.push(row.id);
          continue;
        }
        await sql`UPDATE offertes SET offerte_html = ${nieuweHtml} WHERE id = ${row.id} AND bedrijf_id = ${sessie.bedrijfId}`;
        bijgewerkt++;
      }
      res.status(200).json({ ok: true, totaalGecontroleerd: rows.length, bijgewerkt, overgeslagenIds });
    } catch (err) {
      console.error('Backfill algemene voorwaarden mislukt:', err);
      res.status(502).json({ error: 'Backfill mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  if (req.method === 'POST' && req.body && req.body.samenvoegenPlanMaken) {
    // Stap 1 van samenvoegen: nog niets opslaan, alleen een plan laten maken
    // (welke hoofdstukken aangevuld worden, welke nieuw bijkomen) en dat als
    // leesbare platte tekst teruggeven, zodat de gebruiker dit eerst kan
    // beoordelen — en desgewenst feedback geven, zie hieronder — voordat er
    // daadwerkelijk iets aan de offerte verandert (zie samenvoegenUitvoeren).
    const doelId = parseInt(req.body.samenvoegenDoelId, 10);
    const bronId = parseInt(req.body.samenvoegenBronId, 10);
    if (!doelId || !bronId || doelId === bronId) {
      res.status(400).json({ error: 'samenvoegenDoelId en samenvoegenBronId zijn verplicht en moeten verschillend zijn' });
      return;
    }

    let doel, doelVelden, bronVelden;
    try {
      ({ doel, doelVelden, bronVelden } = await laadOffertesVoorSamenvoegen(doelId, bronId, sessie.bedrijfId));
    } catch (err) {
      res.status(err.status || 502).json({ error: err.message });
      return;
    }

    let instructie = samenvoegInstructie(bronVelden);
    const feedback = str(req.body.feedback);
    if (feedback) {
      // De gebruiker heeft op een eerder voorstel gereageerd: het plan wordt
      // volledig opnieuw gemaakt (niet aangepast), maar dan met deze feedback
      // erbij als extra instructie.
      instructie += '\n\nEr is al een eerder voorstel gemaakt. Pas het plan aan op basis van deze feedback van de medewerker op dat voorstel:\n' + feedback;
    }

    let planResultaat;
    try {
      planResultaat = await maakWijzigingsplan({
        projectTitel: doelVelden.projectTitel,
        werkzaamhedenHtml: doelVelden.werkzaamhedenHtml,
        instructie,
        bedrijfsnaam: sessie.naam
      });
    } catch (err) {
      if (err.code === 'NO_API_KEY') {
        res.status(500).json({ error: 'AI-generatie is niet geconfigureerd (ANTHROPIC_API_KEY ontbreekt)' });
        return;
      }
      console.error('Plan maken voor samenvoegen mislukt:', err);
      res.status(502).json({ error: 'Plan maken mislukt', detail: String(err && err.message || err) });
      return;
    }

    const samenvatting = samenvattingVanPlan(planResultaat.plan, planResultaat.bestaandeSecties);
    res.status(200).json({ plan: planResultaat.plan, samenvatting });
    return;
  }

  if (req.method === 'POST' && req.body && req.body.samenvoegenUitvoeren) {
    // Stap 2 van samenvoegen: het in stap 1 beoordeelde/geaccordeerde plan nu
    // echt uitvoeren (hoofdstukken schrijven) en opslaan. De bron-offerte
    // zelf blijft gewoon bestaan; de gebruiker kan die zelf verwijderen via
    // de bestaande "Verwijderen"-knop als die niet meer nodig is.
    const doelId = parseInt(req.body.samenvoegenDoelId, 10);
    const bronId = parseInt(req.body.samenvoegenBronId, 10);
    const plan = req.body.plan;
    if (!doelId || !bronId || doelId === bronId || !plan || typeof plan !== 'object') {
      res.status(400).json({ error: 'samenvoegenDoelId, samenvoegenBronId en plan zijn verplicht' });
      return;
    }

    let doel, bron, doelVelden;
    try {
      ({ doel, bron, doelVelden } = await laadOffertesVoorSamenvoegen(doelId, bronId, sessie.bedrijfId));
    } catch (err) {
      res.status(err.status || 502).json({ error: err.message });
      return;
    }

    let klant;
    try {
      const { rows: klantRows } = await sql`SELECT * FROM klanten WHERE id = ${doel.klant_id} AND bedrijf_id = ${sessie.bedrijfId}`;
      if (!klantRows.length) {
        res.status(404).json({ error: 'Klant niet gevonden' });
        return;
      }
      klant = klantRows[0];
    } catch (err) {
      console.error('Ophalen klant mislukt:', err);
      res.status(502).json({ error: 'Ophalen klant mislukt', detail: String(err && err.message || err) });
      return;
    }

    let inhoud;
    try {
      inhoud = await voerWijzigingsplanUit({
        projectTitel: doelVelden.projectTitel,
        introductieHtml: doelVelden.introductieHtml,
        werkzaamhedenHtml: doelVelden.werkzaamhedenHtml,
        plan,
        bedrijfsnaam: sessie.naam
      });
    } catch (err) {
      if (err.code === 'NO_API_KEY') {
        res.status(500).json({ error: 'AI-generatie is niet geconfigureerd (ANTHROPIC_API_KEY ontbreekt)' });
        return;
      }
      console.error('AI-samenvoegen mislukt:', err);
      res.status(502).json({ error: 'AI-samenvoegen mislukt', detail: String(err && err.message || err) });
      return;
    }

    // Prijsregels mechanisch samenvoegen: alles van de doel-offerte behouden
    // en regels uit de bron-offerte toevoegen die (op omschrijving na) nog
    // niet voorkomen.
    const doelPrijsregels = parsePrijsregels(doel.prijsregels);
    const bronPrijsregels = parsePrijsregels(bron.prijsregels);
    const bestaandeOmschrijvingen = new Set(doelPrijsregels.map((r) => String(r.omschrijving || '').trim().toLowerCase()));
    const samengevoegdePrijsregels = doelPrijsregels.concat(
      bronPrijsregels.filter((r) => !bestaandeOmschrijvingen.has(String(r.omschrijving || '').trim().toLowerCase()))
    );

    const offerteHtml = fillOfferteTemplate({
      klantnaam: klant.klantnaam || '',
      adres: klant.adres || '',
      postcodePlaats: [klant.postcode, klant.stad].filter(Boolean).join(' '),
      offerteNummer: doel.offerte_nummer,
      datumOfferte: doelVelden.datumOfferte || vandaag(),
      projectTitel: doelVelden.projectTitel,
      prijsregels: samengevoegdePrijsregels,
      introductieHtml: inhoud.introductieHtml,
      werkzaamhedenHtml: inhoud.werkzaamhedenHtml,
      bedrijfsnaam: sessie.naam,
      logoUrl: sessie.logoUrl,
      websiteUrl: sessie.websiteUrl,
      accentKleur: sessie.accentKleur,
      lettertype: sessie.lettertype,
      isRjBouwgroep: sessie.slug === 'rjbouwgroep',
      bedrijfAdres: sessie.adres,
      bedrijfPostcodePlaats: [sessie.postcode, sessie.stad].filter(Boolean).join(' '),
      bedrijfKvk: sessie.kvkNummer,
      bedrijfBtw: sessie.btwNummer,
      contactEmail: sessie.contactEmail,
      voorwaardenHtml: sessie.voorwaardenHtml
    });

    const bedragLabel = samengevoegdePrijsregels.length
      ? '€ ' + formatEuro(berekenPrijsTotalen(samengevoegdePrijsregels).totaalIncl) + ' incl. btw'
      : null;
    const prijsregelsJson = samengevoegdePrijsregels.length ? JSON.stringify(samengevoegdePrijsregels) : null;

    try {
      const { rows } = await sql`
        UPDATE offertes
        SET offerte_html = ${offerteHtml}, bedrag = ${bedragLabel}, prijsregels = ${prijsregelsJson}
        WHERE id = ${doelId} AND bedrijf_id = ${sessie.bedrijfId}
        RETURNING *
      `;
      res.status(200).json({ record: toRecord(rows[0]) });
    } catch (err) {
      console.error('Samenvoegen offertes mislukt:', err);
      res.status(502).json({ error: 'Samenvoegen mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  if (req.method === 'POST' && req.body && req.body.aanvullenPlanMaken) {
    // Stap 1 van "AI laten aanvullen of een hoofdstuk aanpassen": net als bij
    // samenvoegen eerst alleen een plan laten maken en als leesbare platte
    // tekst teruggeven, zodat de gebruiker kan beoordelen wat er precies gaat
    // gebeuren, eventueel feedback kan geven, en pas na akkoord (zie
    // aanvullenUitvoeren) daadwerkelijk iets verandert aan de offerte.
    const offerteId = parseInt(req.body.offerteId, 10);
    const instructie = str(req.body.instructie);
    if (!offerteId || !instructie) {
      res.status(400).json({ error: 'offerteId en instructie zijn verplicht' });
      return;
    }

    let offerte, offerteVelden;
    try {
      ({ offerte, velden: offerteVelden } = await laadOfferteVoorAanvullen(offerteId, sessie.bedrijfId));
    } catch (err) {
      res.status(err.status || 502).json({ error: err.message });
      return;
    }

    let volledigeInstructie = instructie;
    const feedback = str(req.body.feedback);
    if (feedback) {
      // Net als bij samenvoegen: het plan wordt volledig opnieuw gemaakt
      // (niet aangepast), maar dan met deze feedback als extra instructie.
      volledigeInstructie += '\n\nEr is al een eerder voorstel gemaakt. Pas het plan aan op basis van deze feedback van de medewerker op dat voorstel:\n' + feedback;
    }

    let planResultaat;
    try {
      planResultaat = await maakWijzigingsplan({
        projectTitel: offerteVelden.projectTitel,
        werkzaamhedenHtml: offerteVelden.werkzaamhedenHtml,
        instructie: volledigeInstructie,
        bedrijfsnaam: sessie.naam
      });
    } catch (err) {
      if (err.code === 'NO_API_KEY') {
        res.status(500).json({ error: 'AI-generatie is niet geconfigureerd (ANTHROPIC_API_KEY ontbreekt)' });
        return;
      }
      console.error('Plan maken voor aanvullen mislukt:', err);
      res.status(502).json({ error: 'Plan maken mislukt', detail: String(err && err.message || err) });
      return;
    }

    const samenvatting = samenvattingVanPlan(planResultaat.plan, planResultaat.bestaandeSecties);
    res.status(200).json({ plan: planResultaat.plan, samenvatting });
    return;
  }

  if (req.method === 'POST' && req.body && req.body.aanvullenUitvoeren) {
    // Stap 2: het beoordeelde/geaccordeerde plan nu echt uitvoeren (hoofd-
    // stukken schrijven/aanpassen/verwijderen) en opslaan. Prijs, offerte-
    // nummer en datum blijven hierbij ongemoeid — dat zijn aparte velden die
    // via "Wijzigingen opslaan" gewijzigd worden.
    const offerteId = parseInt(req.body.offerteId, 10);
    const plan = req.body.plan;
    if (!offerteId || !plan || typeof plan !== 'object') {
      res.status(400).json({ error: 'offerteId en plan zijn verplicht' });
      return;
    }

    let offerte, offerteVelden;
    try {
      ({ offerte, velden: offerteVelden } = await laadOfferteVoorAanvullen(offerteId, sessie.bedrijfId));
    } catch (err) {
      res.status(err.status || 502).json({ error: err.message });
      return;
    }

    let klant;
    try {
      const { rows: klantRows } = await sql`SELECT * FROM klanten WHERE id = ${offerte.klant_id} AND bedrijf_id = ${sessie.bedrijfId}`;
      if (!klantRows.length) {
        res.status(404).json({ error: 'Klant niet gevonden' });
        return;
      }
      klant = klantRows[0];
    } catch (err) {
      console.error('Ophalen klant mislukt:', err);
      res.status(502).json({ error: 'Ophalen klant mislukt', detail: String(err && err.message || err) });
      return;
    }

    let inhoud;
    try {
      inhoud = await voerWijzigingsplanUit({
        projectTitel: offerteVelden.projectTitel,
        introductieHtml: offerteVelden.introductieHtml,
        werkzaamhedenHtml: offerteVelden.werkzaamhedenHtml,
        plan,
        bedrijfsnaam: sessie.naam
      });
    } catch (err) {
      if (err.code === 'NO_API_KEY') {
        res.status(500).json({ error: 'AI-generatie is niet geconfigureerd (ANTHROPIC_API_KEY ontbreekt)' });
        return;
      }
      console.error('AI-aanvulling mislukt:', err);
      res.status(502).json({ error: 'AI-aanvulling mislukt', detail: String(err && err.message || err) });
      return;
    }

    const bestaandePrijsregels = parsePrijsregels(offerte.prijsregels);

    const offerteHtml = fillOfferteTemplate({
      klantnaam: klant.klantnaam || '',
      adres: klant.adres || '',
      postcodePlaats: [klant.postcode, klant.stad].filter(Boolean).join(' '),
      offerteNummer: offerte.offerte_nummer,
      datumOfferte: offerteVelden.datumOfferte || vandaag(),
      projectTitel: offerteVelden.projectTitel,
      prijsregels: bestaandePrijsregels,
      introductieHtml: inhoud.introductieHtml,
      werkzaamhedenHtml: inhoud.werkzaamhedenHtml,
      bedrijfsnaam: sessie.naam,
      logoUrl: sessie.logoUrl,
      websiteUrl: sessie.websiteUrl,
      accentKleur: sessie.accentKleur,
      lettertype: sessie.lettertype,
      isRjBouwgroep: sessie.slug === 'rjbouwgroep',
      bedrijfAdres: sessie.adres,
      bedrijfPostcodePlaats: [sessie.postcode, sessie.stad].filter(Boolean).join(' '),
      bedrijfKvk: sessie.kvkNummer,
      bedrijfBtw: sessie.btwNummer,
      contactEmail: sessie.contactEmail,
      voorwaardenHtml: sessie.voorwaardenHtml
    });

    try {
      const { rows } = await sql`
        UPDATE offertes SET offerte_html = ${offerteHtml} WHERE id = ${offerteId} AND bedrijf_id = ${sessie.bedrijfId} RETURNING *
      `;
      res.status(200).json({ record: toRecord(rows[0]) });
    } catch (err) {
      console.error('Opslaan aangevulde offerte mislukt:', err);
      res.status(502).json({ error: 'Opslaan mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  if (req.method === 'POST' && req.body && req.body.inhoudOphalen) {
    // Levert de huidige introductie- en werkzaamheden-HTML van een offerte,
    // gebruikt om de "Zelf de tekst bewerken"-editor in het dashboard te
    // vullen voordat de gebruiker direct in de tekst gaat klikken/typen.
    const offerteId = parseInt(req.body.offerteId, 10);
    if (!offerteId) {
      res.status(400).json({ error: 'offerteId is verplicht' });
      return;
    }

    let velden;
    try {
      ({ velden } = await laadOfferteVoorAanvullen(offerteId, sessie.bedrijfId));
    } catch (err) {
      res.status(err.status || 502).json({ error: err.message });
      return;
    }

    res.status(200).json({
      introductieHtml: velden.introductieHtml,
      werkzaamhedenHtml: velden.werkzaamhedenHtml,
      projectTitel: velden.projectTitel
    });
    return;
  }

  if (req.method === 'POST' && req.body && req.body.werkplanningGenereren) {
    // Eerste voorstel voor een werkplanning (hoofd- of detailplanning), of
    // opnieuw laten genereren van een al bestaande — dat laatste overschrijft
    // alléén de inhoud van DIE ene planning (andere detailplanningen van deze
    // offerte blijven onaangeroerd, zie werkplanningen-tabel in db.js).
    const offerteId = parseInt(req.body.offerteId, 10);
    const planningId = req.body.planningId ? parseInt(req.body.planningId, 10) : null;
    const beginDatum = str(req.body.beginDatum);
    const eindDatum = str(req.body.eindDatum);
    const aanwijzingen = str(req.body.aanwijzingen);
    // isHoofd/naam zijn alleen relevant als planningId ontbreekt (nieuwe
    // rij) — de normale "nog geen planning"-flow laat die weg en krijgt dan
    // de standaard hoofdplanning.
    const isHoofd = req.body.isHoofd !== false;
    const naam = str(req.body.naam) || null;
    if (!offerteId || !/^\d{4}-\d{2}-\d{2}$/.test(beginDatum) || !/^\d{4}-\d{2}-\d{2}$/.test(eindDatum)) {
      res.status(400).json({ error: 'offerteId, beginDatum en eindDatum zijn verplicht' });
      return;
    }
    if (eindDatum < beginDatum) {
      res.status(400).json({ error: 'Einddatum kan niet vóór begindatum liggen' });
      return;
    }

    let offerte;
    try {
      const { rows } = await sql`SELECT * FROM offertes WHERE id = ${offerteId} AND bedrijf_id = ${sessie.bedrijfId}`;
      if (!rows.length) { res.status(404).json({ error: 'Offerte niet gevonden' }); return; }
      offerte = rows[0];
    } catch (err) {
      console.error('Ophalen offerte mislukt:', err);
      res.status(502).json({ error: 'Ophalen offerte mislukt', detail: String(err && err.message || err) });
      return;
    }

    const velden = extractOfferteVelden(offerte.offerte_html);

    let data;
    try {
      data = await genereerWerkplanning({
        projectTitel: velden.projectTitel,
        werkzaamhedenHtml: velden.werkzaamhedenHtml,
        aanwijzingen,
        beginDatum,
        eindDatum,
        bedrijfsnaam: sessie.naam
      });
    } catch (err) {
      if (err.code === 'NO_API_KEY') {
        res.status(500).json({ error: 'AI-generatie is niet geconfigureerd (ANTHROPIC_API_KEY ontbreekt)' });
        return;
      }
      console.error('Genereren werkplanning mislukt:', err);
      res.status(502).json({ error: 'Genereren werkplanning mislukt', detail: String(err && err.message || err) });
      return;
    }

    try {
      const werkplanning = await opslaanWerkplanningRij({ offerteId, planningId, isHoofd, naam, data, bedrijfId: sessie.bedrijfId });
      res.status(200).json({ werkplanning });
    } catch (err) {
      console.error('Opslaan werkplanning mislukt:', err);
      res.status(err.status || 502).json({ error: err.status === 404 ? err.message : 'Opslaan mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  if (req.method === 'POST' && req.body && req.body.werkplanningAanpassen) {
    // Gerichte aanpassing op een al bestaande werkplanning (bv. "voeg
    // sloopwerk toe vóór het grondwerk", "haal de schilderfase eruit", of de
    // automatisch opgestelde instructie na het handmatig verslepen van een
    // kolom — zie planningVolgordeToepassen in dashboard.html) i.p.v. alles
    // opnieuw te laten genereren. Gebruikt bewust de planning zoals de
    // gebruiker die nu op het scherm heeft staan (meegestuurd in de
    // aanvraag) i.p.v. de laatst opgeslagen versie uit de database — anders
    // zou AI werken op verouderde gegevens zodra er nog niet-opgeslagen
    // handmatige wijzigingen (vakjes, volgorde, kolombreedte) openstaan.
    const offerteId = parseInt(req.body.offerteId, 10);
    const planningId = req.body.planningId ? parseInt(req.body.planningId, 10) : null;
    const instructie = str(req.body.instructie);
    const huidigeWerkplanning = req.body.werkplanning;
    const isHoofd = req.body.isHoofd !== false;
    const naam = str(req.body.naam) || null;
    if (!offerteId || !instructie || !huidigeWerkplanning || typeof huidigeWerkplanning !== 'object' || !Array.isArray(huidigeWerkplanning.werkzaamheden)) {
      res.status(400).json({ error: 'offerteId, instructie en werkplanning zijn verplicht' });
      return;
    }

    let offerte;
    try {
      const { rows } = await sql`SELECT * FROM offertes WHERE id = ${offerteId} AND bedrijf_id = ${sessie.bedrijfId}`;
      if (!rows.length) { res.status(404).json({ error: 'Offerte niet gevonden' }); return; }
      offerte = rows[0];
    } catch (err) {
      console.error('Ophalen offerte mislukt:', err);
      res.status(502).json({ error: 'Ophalen offerte mislukt', detail: String(err && err.message || err) });
      return;
    }

    const velden = extractOfferteVelden(offerte.offerte_html);

    let data;
    try {
      data = await pasWerkplanningAan({
        projectTitel: velden.projectTitel,
        beginDatum: huidigeWerkplanning.beginDatum,
        eindDatum: huidigeWerkplanning.eindDatum,
        huidigeWerkzaamheden: huidigeWerkplanning.werkzaamheden,
        huidigeCellen: huidigeWerkplanning.cellen,
        instructie,
        bedrijfsnaam: sessie.naam
      });
    } catch (err) {
      if (err.code === 'NO_API_KEY') {
        res.status(500).json({ error: 'AI-generatie is niet geconfigureerd (ANTHROPIC_API_KEY ontbreekt)' });
        return;
      }
      console.error('Aanpassen werkplanning mislukt:', err);
      res.status(502).json({ error: 'Aanpassen werkplanning mislukt', detail: String(err && err.message || err) });
      return;
    }

    // pasWerkplanningAan kent alleen werkzaamheden/cellen — de losse
    // vakje-notities (zie planningCelNotitie in dashboard.html) komen niet
    // terug in het AI-resultaat. Dit is een GERICHTE aanpassing (geen
    // "overschrijft alles" regeneratie, zie de opmerking hierboven), dus
    // bestaande notities horen te overleven: overnemen uit wat de gebruiker
    // meestuurde, maar alleen voor werkzaamheden die na de aanpassing nog
    // bestaan — anders blijven er dode notities achter bij een werkzaamheid
    // die de AI net heeft verwijderd.
    if (huidigeWerkplanning.notities && typeof huidigeWerkplanning.notities === 'object') {
      const geldigeIds = new Set(data.werkzaamheden.map((w) => w.id));
      const notities = {};
      Object.keys(huidigeWerkplanning.notities).forEach((wId) => {
        if (geldigeIds.has(wId)) notities[wId] = huidigeWerkplanning.notities[wId];
      });
      if (Object.keys(notities).length) data.notities = notities;
    }

    try {
      const werkplanning = await opslaanWerkplanningRij({ offerteId, planningId, isHoofd, naam, data, bedrijfId: sessie.bedrijfId });
      res.status(200).json({ werkplanning });
    } catch (err) {
      console.error('Opslaan werkplanning mislukt:', err);
      res.status(err.status || 502).json({ error: err.status === 404 ? err.message : 'Opslaan mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  if (req.method === 'POST' && req.body && req.body.werkplanningOpslaan) {
    // Handmatige opslag van de sheet (vakjes aan/uit geklikt, werkzaamheid
    // toegevoegd/verwijderd/hernoemd zonder AI) — geen AI-aanroep, gewoon de
    // huidige staat overnemen zoals het dashboard die al in het geheugen
    // heeft (zelfde "stuur de volledige staat, overschrijf" aanpak als bv.
    // prijsregels elders in dit bestand).
    const offerteId = parseInt(req.body.offerteId, 10);
    const planningId = req.body.planningId ? parseInt(req.body.planningId, 10) : null;
    const werkplanning = req.body.werkplanning;
    const isHoofd = req.body.isHoofd !== false;
    const naam = str(req.body.naam) || null;
    if (!offerteId || !werkplanning || typeof werkplanning !== 'object' || !Array.isArray(werkplanning.werkzaamheden)) {
      res.status(400).json({ error: 'offerteId en werkplanning zijn verplicht' });
      return;
    }
    try {
      const opgeslagen = await opslaanWerkplanningRij({ offerteId, planningId, isHoofd, naam, data: werkplanning, bedrijfId: sessie.bedrijfId });
      res.status(200).json({ werkplanning: opgeslagen });
    } catch (err) {
      console.error('Opslaan werkplanning mislukt:', err);
      res.status(err.status || 502).json({ error: err.status === 404 ? err.message : 'Opslaan mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  if (req.method === 'POST' && req.body && req.body.werkplanningToken) {
    // Geeft het deelbare-linktoken van een al opgeslagen planning terug —
    // genereert er eentje (zelfde aanpak als bij offertes/facturen, zie
    // boven) als deze planning er nog geen heeft, zodat ook een planning van
    // vóór deze functie meteen een werkende link krijgt bij de eerste klik
    // op "Kopieer deelbare link" in dashboard.html.
    const offerteId = parseInt(req.body.offerteId, 10);
    const planningId = parseInt(req.body.planningId, 10);
    if (!offerteId || !planningId) {
      res.status(400).json({ error: 'offerteId en planningId zijn verplicht' });
      return;
    }
    try {
      const { rows: check } = await sql`SELECT id FROM werkplanningen WHERE id = ${planningId} AND offerte_id = ${offerteId} AND bedrijf_id = ${sessie.bedrijfId}`;
      if (!check.length) { res.status(404).json({ error: 'Werkplanning niet gevonden' }); return; }
      const token = await zorgVoorWerkplanningToken(planningId, sessie.bedrijfId);
      res.status(200).json({ token });
    } catch (err) {
      console.error('Ophalen deel-token mislukt:', err);
      res.status(502).json({ error: 'Mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  if (req.method === 'POST' && req.body && req.body.werkplanningMailen) {
    // "Mail planning"-knop in de werkbalk: stuurt de deelbare /werkplanning.
    // html-link per e-mail — naar het eigen e-mailadres van de klant van deze
    // offerte, of naar een zelf ingevuld adres (bv. een onderaannemer, zie
    // de keuzedialoog in dashboard.html). customEmail leeg/ontbrekend = val
    // terug op het e-mailadres van de klant, net als bij "Mail offerte"
    // (offerte-mailen.js) — zelfde foutmelding als daar als die ontbreekt.
    const offerteId = parseInt(req.body.offerteId, 10);
    const planningId = parseInt(req.body.planningId, 10);
    const customEmail = str(req.body.email);
    if (!offerteId || !planningId) {
      res.status(400).json({ error: 'offerteId en planningId zijn verplicht' });
      return;
    }
    try {
      const { rows } = await sql`
        SELECT w.naam, w.is_hoofd, o.offerte_nummer, k.klantnaam, k.email
        FROM werkplanningen w
        JOIN offertes o ON o.id = w.offerte_id
        JOIN klanten k ON k.id = o.klant_id
        WHERE w.id = ${planningId} AND w.offerte_id = ${offerteId} AND w.bedrijf_id = ${sessie.bedrijfId}
      `;
      if (!rows.length) { res.status(404).json({ error: 'Werkplanning niet gevonden' }); return; }
      const r = rows[0];
      const ontvanger = customEmail || r.email;
      if (!ontvanger) {
        res.status(400).json({ error: 'Deze klant heeft geen e-mailadres. Vul dat eerst in via "Bewerken" op het klantkaartje, of geef zelf een e-mailadres op.' });
        return;
      }

      const token = await zorgVoorWerkplanningToken(planningId, sessie.bedrijfId);
      const baseUrl = getBaseUrl(req);
      const link = `${baseUrl}/werkplanning.html?token=${encodeURIComponent(token)}`;
      const planningLabel = r.is_hoofd ? 'de planning' : `de detailplanning "${r.naam || ''}"`;
      const offerteLabel = r.offerte_nummer ? ` voor offerte ${r.offerte_nummer}` : '';
      // Bij een zelf ingevuld adres (bv. een onderaannemer) weten we geen
      // naam om mee aan te spreken — dan een neutrale begroeting i.p.v. te
      // doen alsof het de klant is.
      const begroeting = customEmail ? 'Hallo,' : `Beste ${escHtmlMail(r.klantnaam || '')},`;

      const emailResult = await sendEmail({
        to: ontvanger,
        subject: `Planning van ${sessie.naam}${offerteLabel}`,
        fromName: sessie.naam,
        replyTo: sessie.contactEmail,
        html: layout({
          title: 'Planning',
          bedrijfsnaam: sessie.naam,
          contactEmail: sessie.contactEmail,
          websiteUrl: sessie.websiteUrl,
          logoUrl: resolveLogoUrl(sessie.logoUrlEmail, baseUrl),
          accentKleur: sessie.accentKleur,
          lettertype: sessie.lettertype,
          bodyHtml:
            `<p>${begroeting}</p>` +
            `<p>Hierbij ontvangt u ${escHtmlMail(planningLabel)}${escHtmlMail(offerteLabel)} van ${escHtmlMail(sessie.naam)}. Via onderstaande knop kunt u het rooster bekijken.</p>` +
            button('Bekijk de planning', link, sessie.accentKleur) +
            `<p style="margin-top:26px;">Heeft u vragen? Neem gerust contact met ons op.</p>` +
            signature(sessie.naam)
        })
      });

      if (emailResult.skipped) {
        res.status(500).json({ error: 'E-mail is niet geconfigureerd (RESEND_API_KEY/RESEND_FROM ontbreken)' });
        return;
      }
      if (emailResult.ok === false) {
        res.status(502).json({ error: 'Versturen mislukt', detail: emailResult.detail });
        return;
      }
      res.status(200).json({ ok: true });
    } catch (err) {
      console.error('Mailen planning mislukt:', err);
      res.status(502).json({ error: 'Mailen mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  if (req.method === 'POST' && req.body && req.body.werkplanningTerug) {
    // "Terug naar vorige versie" (het pijltje naast de werkbalk-knop) — haalt
    // de meest recente snapshot uit werkplanning_versies terug en zet die als
    // de huidige inhoud (via opslaanWerkplanningRij, zie boven), en verwijdert
    // daarna die ene snapshot — anders zou nogmaals klikken niets verder
    // teruggaan. Het terugzetten zelf is óók een wijziging, dus
    // opslaanWerkplanningRij snapshot daarbij automatisch weer de staat van
    // vlak vóór het terugzetten — zo kan een volgende klik op "Terug" dát op
    // zijn beurt weer ongedaan maken.
    const offerteId = parseInt(req.body.offerteId, 10);
    const planningId = parseInt(req.body.planningId, 10);
    if (!offerteId || !planningId) {
      res.status(400).json({ error: 'offerteId en planningId zijn verplicht' });
      return;
    }
    try {
      const { rows } = await sql`
        SELECT wv.id, wv.data FROM werkplanning_versies wv
        JOIN werkplanningen w ON w.id = wv.werkplanning_id
        WHERE wv.werkplanning_id = ${planningId} AND w.bedrijf_id = ${sessie.bedrijfId}
        ORDER BY wv.aangemaakt_op DESC LIMIT 1
      `;
      if (!rows.length) {
        res.status(404).json({ error: 'Geen eerdere versie beschikbaar om naar terug te gaan' });
        return;
      }
      let vorigeData;
      try { vorigeData = JSON.parse(rows[0].data); } catch (err) { vorigeData = null; }
      if (!vorigeData) {
        res.status(500).json({ error: 'Vorige versie kon niet worden gelezen' });
        return;
      }
      const werkplanning = await opslaanWerkplanningRij({ offerteId, planningId, data: vorigeData, bedrijfId: sessie.bedrijfId });
      await sql`DELETE FROM werkplanning_versies WHERE id = ${rows[0].id}`;
      res.status(200).json({ werkplanning });
    } catch (err) {
      console.error('Terugzetten vorige versie mislukt:', err);
      res.status(err.status || 502).json({ error: err.status === 404 ? err.message : 'Terugzetten mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  if (req.method === 'POST' && req.body && req.body.werkplanningExporteren) {
    // Bouwt een .xlsx-bestand (met celkleuren, zie werkplanning-xlsx.js) van
    // de planning en geeft die als base64 terug — het dashboard zet dat zelf
    // om in een downloadlink (zelfde base64-aanpak als bij een meerwerk-PDF-
    // voorbeeld elders in dit dashboard). Gebruikt bewust de planning zoals
    // de gebruiker die nu op het scherm heeft (meegestuurd in de aanvraag),
    // niet de laatst opgeslagen versie uit de database — anders zou een
    // export vóór het klikken op "Wijzigingen opslaan" niet kloppen met wat
    // er op het scherm staat.
    const offerteId = parseInt(req.body.offerteId, 10);
    const werkplanning = req.body.werkplanning;
    if (!offerteId || !werkplanning || typeof werkplanning !== 'object' || !Array.isArray(werkplanning.werkzaamheden)) {
      res.status(400).json({ error: 'offerteId en werkplanning zijn verplicht' });
      return;
    }

    let offerte;
    try {
      const { rows } = await sql`SELECT * FROM offertes WHERE id = ${offerteId} AND bedrijf_id = ${sessie.bedrijfId}`;
      if (!rows.length) { res.status(404).json({ error: 'Offerte niet gevonden' }); return; }
      offerte = rows[0];
    } catch (err) {
      console.error('Ophalen offerte mislukt:', err);
      res.status(502).json({ error: 'Ophalen offerte mislukt', detail: String(err && err.message || err) });
      return;
    }

    const velden = extractOfferteVelden(offerte.offerte_html);
    const titel = (offerte.offerte_nummer || 'Offerte') + (velden.projectTitel ? ' — ' + velden.projectTitel : '');

    try {
      const base64 = await bouwWerkplanningXlsx({ titel, planning: werkplanning, bedrijfsnaam: sessie.naam });
      const bestandsnaam = 'Werkplanning_' + String(offerte.offerte_nummer || offerteId).replace(/[^a-z0-9_-]/gi, '_') + '.xlsx';
      res.status(200).json({ base64, bestandsnaam });
    } catch (err) {
      console.error('Exporteren werkplanning mislukt:', err);
      res.status(502).json({ error: 'Exporteren mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  if (req.method === 'POST' && req.body && req.body.werkplanningExporterenPdf) {
    // Zelfde aanpak als werkplanningExporteren hierboven (planning zoals nu
    // op het scherm staat, base64 terug, dashboard zet dat zelf om in een
    // downloadlink) — alleen i.p.v. een .xlsx-werkboek een PDF op groot
    // formaat (liggend, op de maximale rolbreedte van de printer), bedoeld
    // om in het echt te laten printen (bv. voor aan de wand op de
    // bouwplaats). Zie bouwWerkplanningPrintHtml in werkplanning-xlsx.js
    // voor de opmaak/paginaformaat.
    const offerteId = parseInt(req.body.offerteId, 10);
    const werkplanning = req.body.werkplanning;
    if (!offerteId || !werkplanning || typeof werkplanning !== 'object' || !Array.isArray(werkplanning.werkzaamheden)) {
      res.status(400).json({ error: 'offerteId en werkplanning zijn verplicht' });
      return;
    }

    let offerte;
    try {
      const { rows } = await sql`SELECT * FROM offertes WHERE id = ${offerteId} AND bedrijf_id = ${sessie.bedrijfId}`;
      if (!rows.length) { res.status(404).json({ error: 'Offerte niet gevonden' }); return; }
      offerte = rows[0];
    } catch (err) {
      console.error('Ophalen offerte mislukt:', err);
      res.status(502).json({ error: 'Ophalen offerte mislukt', detail: String(err && err.message || err) });
      return;
    }

    const velden = extractOfferteVelden(offerte.offerte_html);
    const titel = (offerte.offerte_nummer || 'Offerte') + (velden.projectTitel ? ' — ' + velden.projectTitel : '');

    try {
      const html = bouwWerkplanningPrintHtml({ titel, planning: werkplanning });
      const pdfBuffer = await renderHtmlToPdf(html, getBaseUrl(req));
      const bestandsnaam = 'Werkplanning_' + String(offerte.offerte_nummer || offerteId).replace(/[^a-z0-9_-]/gi, '_') + '_groot-formaat.pdf';
      res.status(200).json({ base64: pdfBuffer.toString('base64'), bestandsnaam });
    } catch (err) {
      console.error('Genereren PDF werkplanning (groot formaat) mislukt:', err);
      res.status(502).json({ error: 'PDF genereren mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  if (req.method === 'POST' && req.body && req.body.werkomschrijvingGenereren) {
    // Nieuwe checklist laten opstellen door AI op basis van de offerte-inhoud
    // + een door de medewerker gekozen titel/onderwerp en optionele tips —
    // zie _lib/werkomschrijving-ai.js. Maakt altijd een NIEUWE rij aan (geen
    // "opnieuw genereren" van een bestaande lijst, in tegenstelling tot
    // werkplanningGenereren): een checklist is klein genoeg dat opnieuw
    // beginnen met een nieuwe lijst net zo makkelijk is, en zo blijft een
    // eerdere, misschien al deels afgevinkte lijst altijd intact.
    const offerteId = parseInt(req.body.offerteId, 10);
    const titel = str(req.body.titel);
    const tips = str(req.body.tips);
    const categorie = req.body.categorie === 'materialen' ? 'materialen' : 'werkomschrijving';
    if (!offerteId || !titel) {
      res.status(400).json({ error: 'offerteId en titel zijn verplicht' });
      return;
    }

    let offerte;
    try {
      const { rows } = await sql`SELECT * FROM offertes WHERE id = ${offerteId} AND bedrijf_id = ${sessie.bedrijfId}`;
      if (!rows.length) { res.status(404).json({ error: 'Offerte niet gevonden' }); return; }
      offerte = rows[0];
    } catch (err) {
      console.error('Ophalen offerte mislukt:', err);
      res.status(502).json({ error: 'Ophalen offerte mislukt', detail: String(err && err.message || err) });
      return;
    }

    const velden = extractOfferteVelden(offerte.offerte_html);

    let data;
    try {
      data = await genereerWerkomschrijving({ projectTitel: velden.projectTitel, werkzaamhedenHtml: velden.werkzaamhedenHtml, titel, tips, categorie, bedrijfsnaam: sessie.naam });
    } catch (err) {
      if (err.code === 'NO_API_KEY') {
        res.status(500).json({ error: 'AI-generatie is niet geconfigureerd (ANTHROPIC_API_KEY ontbreekt)' });
        return;
      }
      console.error('Genereren werkomschrijving mislukt:', err);
      res.status(502).json({ error: 'Genereren werkomschrijving mislukt', detail: String(err && err.message || err) });
      return;
    }

    try {
      const { rows } = await sql`
        INSERT INTO werkomschrijvingen (offerte_id, titel, tips, categorie, data, bedrijf_id)
        VALUES (${offerteId}, ${titel}, ${tips || null}, ${categorie}, ${JSON.stringify(data)}, ${sessie.bedrijfId})
        RETURNING id, titel, tips, categorie, aangemaakt_op
      `;
      res.status(200).json({ werkomschrijving: Object.assign({ id: String(rows[0].id), titel: rows[0].titel, tips: rows[0].tips, categorie: rows[0].categorie, aangemaaktOp: rows[0].aangemaakt_op }, data) });
    } catch (err) {
      console.error('Opslaan werkomschrijving mislukt:', err);
      res.status(502).json({ error: 'Opslaan mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  if (req.method === 'POST' && req.body && req.body.werkomschrijvingOpslaan) {
    // Handmatige opslag (titel hernoemd, regel toegevoegd/verwijderd/bewerkt,
    // vinkje gezet) — geen AI-aanroep, net als werkplanningOpslaan hierboven.
    // werkomschrijvingId leeg = nieuwe, lege lijst zonder AI aanmaken (de
    // medewerker kan dan zelf vanaf nul regels toevoegen).
    const offerteId = parseInt(req.body.offerteId, 10);
    const werkomschrijvingId = req.body.werkomschrijvingId ? parseInt(req.body.werkomschrijvingId, 10) : null;
    const titel = str(req.body.titel);
    const data = req.body.data;
    const categorie = req.body.categorie === 'materialen' ? 'materialen' : 'werkomschrijving';
    if (!offerteId || !titel || !data || typeof data !== 'object' || !Array.isArray(data.regels)) {
      res.status(400).json({ error: 'offerteId, titel en data zijn verplicht' });
      return;
    }

    try {
      const json = JSON.stringify(data);
      if (werkomschrijvingId) {
        // Categorie wordt hier bewust niet overschreven — die staat al vast
        // vanaf het aanmaken (zie werkomschrijvingGenereren hierboven) en
        // RETURNING geeft 'm gewoon terug zoals die al in de rij stond.
        const { rows } = await sql`
          UPDATE werkomschrijvingen SET titel = ${titel}, data = ${json}
          WHERE id = ${werkomschrijvingId} AND offerte_id = ${offerteId} AND bedrijf_id = ${sessie.bedrijfId}
          RETURNING id, titel, tips, categorie, aangemaakt_op
        `;
        if (!rows.length) { res.status(404).json({ error: 'Werkomschrijving niet gevonden' }); return; }
        res.status(200).json({ werkomschrijving: Object.assign({ id: String(rows[0].id), titel: rows[0].titel, tips: rows[0].tips, categorie: rows[0].categorie, aangemaaktOp: rows[0].aangemaakt_op }, data) });
        return;
      }
      const { rows } = await sql`
        INSERT INTO werkomschrijvingen (offerte_id, titel, categorie, data, bedrijf_id)
        VALUES (${offerteId}, ${titel}, ${categorie}, ${json}, ${sessie.bedrijfId})
        RETURNING id, titel, tips, categorie, aangemaakt_op
      `;
      res.status(200).json({ werkomschrijving: Object.assign({ id: String(rows[0].id), titel: rows[0].titel, tips: rows[0].tips, categorie: rows[0].categorie, aangemaaktOp: rows[0].aangemaakt_op }, data) });
    } catch (err) {
      console.error('Opslaan werkomschrijving mislukt:', err);
      res.status(502).json({ error: 'Opslaan mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  if (req.method === 'POST' && req.body && req.body.werkomschrijvingMailen) {
    // "Mailen"-knop op een werkomschrijving/materialenlijst — naar het eigen
    // e-mailadres van de klant van deze offerte, of naar een zelf ingevuld
    // adres (bv. een onderaannemer/leverancier), zie de keuzedialoog in
    // dashboard.html. De regels staan rechtstreeks in de mail zelf (een
    // checklist/materialenlijst is kort genoeg om direct leesbaar te zijn),
    // mét een losse "Printen"-knop die naar de token-pagina werkomschrijving.
    // html linkt — een <button onclick="window.print()"> in de mail zelf zou
    // in de meeste e-mailclients niets doen (JS wordt eruit gefilterd), dus
    // de knop moet naar een echte webpagina met een werkende printknop
    // linken, net als "Mail planning" hierboven dat al voor het rooster doet.
    const offerteId = parseInt(req.body.offerteId, 10);
    const werkomschrijvingId = parseInt(req.body.werkomschrijvingId, 10);
    const customEmail = str(req.body.email);
    // Optioneel: alleen de regels van één leverancier mailen (zie het
    // filter-dropdown bij een materialenlijst in dashboard.html) — handig om
    // bijvoorbeeld rechtstreeks naar die leverancier zelf te mailen i.p.v.
    // de hele lijst naar de klant te sturen.
    const leverancierFilter = str(req.body.leverancier);
    if (!offerteId || !werkomschrijvingId) {
      res.status(400).json({ error: 'offerteId en werkomschrijvingId zijn verplicht' });
      return;
    }
    try {
      const { rows } = await sql`
        SELECT w.titel, w.categorie, w.data, o.offerte_nummer, k.klantnaam, k.email
        FROM werkomschrijvingen w
        JOIN offertes o ON o.id = w.offerte_id
        JOIN klanten k ON k.id = o.klant_id
        WHERE w.id = ${werkomschrijvingId} AND w.offerte_id = ${offerteId} AND w.bedrijf_id = ${sessie.bedrijfId}
      `;
      if (!rows.length) { res.status(404).json({ error: 'Lijst niet gevonden' }); return; }
      const r = rows[0];
      const ontvanger = customEmail || r.email;
      if (!ontvanger) {
        res.status(400).json({ error: 'Deze klant heeft geen e-mailadres. Vul dat eerst in via "Bewerken" op het klantkaartje, of geef zelf een e-mailadres op.' });
        return;
      }

      const data = parseWerkomschrijvingData(r.data);
      const isMaterialen = r.categorie === 'materialen';
      const filterActief = isMaterialen && !!leverancierFilter;
      const regelsAlles = data.regels || [];
      const regelsVoorMail = filterActief ? regelsAlles.filter((regel) => regel.leverancier === leverancierFilter) : regelsAlles;
      const soortLabel = isMaterialen ? 'Materialenlijst' : 'Werkomschrijving';
      const offerteLabel = r.offerte_nummer ? ` voor offerte ${r.offerte_nummer}` : '';
      const filterLabelPlain = filterActief ? ` (alleen ${leverancierFilter})` : '';
      const filterLabelHtml = filterActief ? ` (alleen ${escHtmlMail(leverancierFilter)})` : '';
      const begroeting = customEmail ? 'Hallo,' : `Beste ${escHtmlMail(r.klantnaam || '')},`;

      const regelsHtml = regelsVoorMail.map((regel) => {
        const leverancierHtml = isMaterialen && regel.leverancier
          ? ` <span style="display:inline-block;margin-left:8px;padding:2px 10px;border-radius:999px;background:#c9a45c;color:#161005;font-size:13px;font-weight:700;white-space:nowrap;">${escHtmlMail(regel.leverancier)}</span>`
          : '';
        return `<p style="margin:6px 0;padding:10px 14px;background:#1f2622;border-radius:8px;font-size:15px;line-height:1.5;">${regel.afgevinkt ? '&#9745;' : '&#9744;'} ${escHtmlMail(regel.tekst)}${leverancierHtml}</p>`;
      }).join('') || `<p style="font-size:15px;color:#9ba39d;">(${filterActief ? 'geen regels van deze leverancier' : 'nog geen regels'})</p>`;

      const token = await zorgVoorWerkomschrijvingToken(werkomschrijvingId, sessie.bedrijfId);
      const baseUrl = getBaseUrl(req);
      const printLink = `${baseUrl}/werkomschrijving.html?token=${encodeURIComponent(token)}` + (filterActief ? `&leverancier=${encodeURIComponent(leverancierFilter)}` : '');
      const emailResult = await sendEmail({
        to: ontvanger,
        subject: `${soortLabel}: ${r.titel}${offerteLabel}${filterLabelPlain}`,
        fromName: sessie.naam,
        replyTo: sessie.contactEmail,
        html: layout({
          title: soortLabel,
          bedrijfsnaam: sessie.naam,
          contactEmail: sessie.contactEmail,
          websiteUrl: sessie.websiteUrl,
          logoUrl: resolveLogoUrl(sessie.logoUrlEmail, baseUrl),
          accentKleur: sessie.accentKleur,
          lettertype: sessie.lettertype,
          bodyHtml:
            `<p>${begroeting}</p>` +
            `<p>Hierbij ontvangt u de ${escHtmlMail(soortLabel.toLowerCase())} "${escHtmlMail(r.titel)}"${escHtmlMail(offerteLabel)}${filterLabelHtml} van ${escHtmlMail(sessie.naam)}.</p>` +
            regelsHtml +
            button('Printen', printLink, sessie.accentKleur) +
            `<p style="margin-top:26px;">Heeft u vragen? Neem gerust contact met ons op.</p>` +
            signature(sessie.naam)
        })
      });

      if (emailResult.skipped) {
        res.status(500).json({ error: 'E-mail is niet geconfigureerd (RESEND_API_KEY/RESEND_FROM ontbreken)' });
        return;
      }
      if (emailResult.ok === false) {
        res.status(502).json({ error: 'Versturen mislukt', detail: emailResult.detail });
        return;
      }
      res.status(200).json({ ok: true });
    } catch (err) {
      console.error('Mailen werkomschrijving mislukt:', err);
      res.status(502).json({ error: 'Mailen mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  if (req.method === 'POST') {
    const body = req.body || {};
    const klantId = parseInt(body.klantId, 10);
    const werkomschrijvingTekst = str(body.werkomschrijvingTekst);
    const extraInstructie = str(body.extraInstructie);
    const offerteNummer = str(body.offerteNummer) || null;
    const bedrag = str(body.bedrag) || null;

    if (!klantId) {
      res.status(400).json({ error: 'klantId is verplicht' });
      return;
    }

    let offerteHtml;
    let bedragLabel = bedrag;
    let prijsregelsJson = null;

    if (werkomschrijvingTekst) {
      // Automatisch genereren uit het vaste sjabloon + AI-gestructureerde tekst.
      const projectTitel = str(body.projectTitel);
      if (!offerteNummer || !projectTitel) {
        res.status(400).json({ error: 'offerteNummer en projectTitel zijn verplicht' });
        return;
      }

      let klant;
      try {
        const { rows: klantRows } = await sql`SELECT * FROM klanten WHERE id = ${klantId} AND bedrijf_id = ${sessie.bedrijfId}`;
        if (!klantRows.length) {
          res.status(404).json({ error: 'Klant niet gevonden' });
          return;
        }
        klant = klantRows[0];
      } catch (err) {
        console.error('Ophalen klant mislukt:', err);
        res.status(502).json({ error: 'Ophalen klant mislukt', detail: String(err && err.message || err) });
        return;
      }

      let inhoud;
      try {
        inhoud = await genereerOfferteInhoud({ projectTitel, werkomschrijvingTekst, extraInstructie, bedrijfsnaam: sessie.naam });
      } catch (err) {
        if (err.code === 'NO_API_KEY') {
          res.status(500).json({ error: 'AI-generatie is niet geconfigureerd (ANTHROPIC_API_KEY ontbreekt)' });
          return;
        }
        console.error('AI-generatie mislukt:', err);
        res.status(502).json({ error: 'AI-generatie mislukt', detail: String(err && err.message || err) });
        return;
      }

      const prijsregels = schoonPrijsregels(body.prijsregels);

      offerteHtml = fillOfferteTemplate({
        klantnaam: klant.klantnaam || '',
        adres: klant.adres || '',
        postcodePlaats: [klant.postcode, klant.stad].filter(Boolean).join(' '),
        offerteNummer,
        datumOfferte: str(body.datumOfferte) || vandaag(),
        projectTitel,
        prijsregels,
        introductieHtml: inhoud.introductieHtml,
        werkzaamhedenHtml: inhoud.werkzaamhedenHtml,
        bedrijfsnaam: sessie.naam,
        logoUrl: sessie.logoUrl,
        websiteUrl: sessie.websiteUrl,
        accentKleur: sessie.accentKleur,
        lettertype: sessie.lettertype,
        isRjBouwgroep: sessie.slug === 'rjbouwgroep',
        bedrijfAdres: sessie.adres,
        bedrijfPostcodePlaats: [sessie.postcode, sessie.stad].filter(Boolean).join(' '),
        bedrijfKvk: sessie.kvkNummer,
        bedrijfBtw: sessie.btwNummer,
        contactEmail: sessie.contactEmail,
        voorwaardenHtml: sessie.voorwaardenHtml
      });

      bedragLabel = prijsregels.length
        ? '€ ' + formatEuro(berekenPrijsTotalen(prijsregels).totaalIncl) + ' incl. btw'
        : null;
      prijsregelsJson = prijsregels.length ? JSON.stringify(prijsregels) : null;
    } else {
      offerteHtml = str(body.offerteHtml);
      if (!offerteHtml) {
        res.status(400).json({ error: 'offerteHtml of werkomschrijvingTekst is verplicht' });
        return;
      }
    }

    // Kort maar nog steeds veilig genoeg (72 bits) om niet te raden of af
    // te lopen — belangrijk want dit linkje geeft toegang tot persoons-
    // gegevens en de mogelijkheid om juridisch akkoord te geven.
    const token = crypto.randomBytes(9).toString('base64url');

    try {
      const { rows } = await sql`
        INSERT INTO offertes (klant_id, offerte_nummer, token, offerte_html, bedrag, prijsregels, bedrijf_id)
        VALUES (${klantId}, ${offerteNummer}, ${token}, ${offerteHtml}, ${bedragLabel}, ${prijsregelsJson}, ${sessie.bedrijfId})
        RETURNING *
      `;
      res.status(200).json({ record: toRecord(rows[0]) });
    } catch (err) {
      console.error('Aanmaken offerte mislukt:', err);
      res.status(502).json({ error: 'Aanmaken mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  if (req.method === 'PUT') {
    // Een bestaande offerte bewerken (bv. prijs aanpassen na een gesprek met
    // de klant, of de werkomschrijving opnieuw laten opstellen). Mag alleen
    // zolang de klant nog geen akkoord heeft gegeven: eenmaal geaccepteerd is
    // de offerte een overeenkomst geworden (met vastgelegd tijdstip + IP als
    // bewijs, zie offerte-akkoord.js) en verandert die niet stilzwijgend meer
    // — daarvoor hoort een nieuwe (vervolg)offerte.
    const body = req.body || {};
    const id = parseInt(body.id, 10);
    if (!id) {
      res.status(400).json({ error: 'id is verplicht' });
      return;
    }

    let bestaande;
    try {
      const { rows } = await sql`SELECT * FROM offertes WHERE id = ${id} AND bedrijf_id = ${sessie.bedrijfId}`;
      if (!rows.length) {
        res.status(404).json({ error: 'Offerte niet gevonden' });
        return;
      }
      bestaande = rows[0];
    } catch (err) {
      console.error('Ophalen offerte mislukt:', err);
      res.status(502).json({ error: 'Ophalen offerte mislukt', detail: String(err && err.message || err) });
      return;
    }

    if (bestaande.status === 'Akkoord') {
      res.status(409).json({
        error: 'Deze offerte is al door de klant geaccepteerd en kan niet meer gewijzigd worden. Maak in plaats daarvan een nieuwe (vervolg)offerte aan.'
      });
      return;
    }

    const offerteNummer = str(body.offerteNummer) || bestaande.offerte_nummer;
    const werkomschrijvingTekst = str(body.werkomschrijvingTekst);
    const extraInstructie = str(body.extraInstructie);
    const handmatigeHtml = str(body.offerteHtml);
    const prijsregels = schoonPrijsregels(body.prijsregels);
    const bestaandeVelden = extractOfferteVelden(bestaande.offerte_html);

    let offerteHtml;
    let bedragLabel;
    let prijsregelsJson;

    if (handmatigeHtml) {
      // Handmatige volledige HTML-vervanging (zelfde pad als bij aanmaken).
      offerteHtml = handmatigeHtml;
      bedragLabel = prijsregels.length
        ? '€ ' + formatEuro(berekenPrijsTotalen(prijsregels).totaalIncl) + ' incl. btw'
        : (str(body.bedrag) || bestaande.bedrag);
      prijsregelsJson = prijsregels.length ? JSON.stringify(prijsregels) : bestaande.prijsregels;
    } else {
      const projectTitel = str(body.projectTitel) || bestaandeVelden.projectTitel;
      let introductieHtml = bestaandeVelden.introductieHtml;
      let werkzaamhedenHtml = bestaandeVelden.werkzaamhedenHtml;

      if (werkomschrijvingTekst) {
        if (!projectTitel) {
          res.status(400).json({ error: 'projectTitel is verplicht' });
          return;
        }
        try {
          const inhoud = await genereerOfferteInhoud({ projectTitel, werkomschrijvingTekst, extraInstructie, bedrijfsnaam: sessie.naam });
          introductieHtml = inhoud.introductieHtml;
          werkzaamhedenHtml = inhoud.werkzaamhedenHtml;
        } catch (err) {
          if (err.code === 'NO_API_KEY') {
            res.status(500).json({ error: 'AI-generatie is niet geconfigureerd (ANTHROPIC_API_KEY ontbreekt)' });
            return;
          }
          console.error('AI-generatie mislukt:', err);
          res.status(502).json({ error: 'AI-generatie mislukt', detail: String(err && err.message || err) });
          return;
        }
      } else if (str(body.introductieHtml) && str(body.werkzaamhedenHtml)) {
        // Handmatig in de tekst-editor bewerkte inhoud (zie "Zelf de tekst
        // bewerken" in het dashboard) — rechtstreeks overnemen, geen AI bij
        // betrokken. Komt hier terecht i.p.v. bij handmatigeHtml hierboven
        // omdat alleen de introductie/werkzaamheden vervangen worden, niet de
        // hele offerte-HTML (nummer, datum, prijs etc. blijven via dit pad
        // gewoon op de normale manier verwerkt).
        introductieHtml = str(body.introductieHtml);
        werkzaamhedenHtml = str(body.werkzaamhedenHtml);
      }
      // Let op: "gericht aanvullen/aanpassen door de AI" loopt niet meer via
      // deze PUT-route, maar via de eigen aanvullenPlanMaken/aanvullenUitvoeren
      // acties hieronder — daar ziet de gebruiker eerst een voorstel en moet
      // die akkoord geven vóórdat er iets verandert.

      if (!introductieHtml || !werkzaamhedenHtml) {
        res.status(400).json({
          error: 'Kon de bestaande offerte-inhoud niet uitlezen. Vul een werkomschrijving in om de inhoud opnieuw te laten opstellen.'
        });
        return;
      }

      let klant;
      try {
        const { rows: klantRows } = await sql`SELECT * FROM klanten WHERE id = ${bestaande.klant_id} AND bedrijf_id = ${sessie.bedrijfId}`;
        if (!klantRows.length) {
          res.status(404).json({ error: 'Klant niet gevonden' });
          return;
        }
        klant = klantRows[0];
      } catch (err) {
        console.error('Ophalen klant mislukt:', err);
        res.status(502).json({ error: 'Ophalen klant mislukt', detail: String(err && err.message || err) });
        return;
      }

      const eindePrijsregels = prijsregels.length ? prijsregels : parsePrijsregels(bestaande.prijsregels);

      offerteHtml = fillOfferteTemplate({
        klantnaam: klant.klantnaam || '',
        adres: klant.adres || '',
        postcodePlaats: [klant.postcode, klant.stad].filter(Boolean).join(' '),
        offerteNummer,
        datumOfferte: str(body.datumOfferte) || bestaandeVelden.datumOfferte || vandaag(),
        projectTitel,
        prijsregels: eindePrijsregels,
        introductieHtml,
        werkzaamhedenHtml,
        bedrijfsnaam: sessie.naam,
        logoUrl: sessie.logoUrl,
        websiteUrl: sessie.websiteUrl,
        accentKleur: sessie.accentKleur,
        lettertype: sessie.lettertype,
        isRjBouwgroep: sessie.slug === 'rjbouwgroep',
        bedrijfAdres: sessie.adres,
        bedrijfPostcodePlaats: [sessie.postcode, sessie.stad].filter(Boolean).join(' '),
        bedrijfKvk: sessie.kvkNummer,
        bedrijfBtw: sessie.btwNummer,
        contactEmail: sessie.contactEmail,
        voorwaardenHtml: sessie.voorwaardenHtml
      });

      bedragLabel = eindePrijsregels.length
        ? '€ ' + formatEuro(berekenPrijsTotalen(eindePrijsregels).totaalIncl) + ' incl. btw'
        : null;
      prijsregelsJson = eindePrijsregels.length ? JSON.stringify(eindePrijsregels) : null;
    }

    try {
      const { rows } = await sql`
        UPDATE offertes
        SET offerte_nummer = ${offerteNummer}, offerte_html = ${offerteHtml}, bedrag = ${bedragLabel}, prijsregels = ${prijsregelsJson}
        WHERE id = ${id} AND bedrijf_id = ${sessie.bedrijfId}
        RETURNING *
      `;
      res.status(200).json({ record: toRecord(rows[0]) });
    } catch (err) {
      console.error('Bijwerken offerte mislukt:', err);
      res.status(502).json({ error: 'Bijwerken mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  if (req.method === 'DELETE' && req.query && req.query.werkplanningId) {
    // Eén specifieke planning wissen (hoofd- of detailplanning) — de offerte
    // zelf blijft gewoon bestaan, in tegenstelling tot de generieke DELETE
    // hieronder die de hele offerte verwijdert. De hoofdplanning verwijderen
    // trekt ook alle detailplanningen van deze offerte mee weg: die zijn
    // eruit afgeleid (een deelperiode van de hoofdplanning) en hebben zonder
    // die context geen zelfstandige betekenis meer — "opnieuw beginnen"
    // betekent dus ook echt helemaal opnieuw.
    const planningId = parseInt(req.query.werkplanningId, 10);
    if (!planningId) { res.status(400).json({ error: 'id is verplicht' }); return; }
    try {
      const { rows } = await sql`SELECT offerte_id, is_hoofd FROM werkplanningen WHERE id = ${planningId} AND bedrijf_id = ${sessie.bedrijfId}`;
      if (!rows.length) { res.status(404).json({ error: 'Werkplanning niet gevonden' }); return; }
      if (rows[0].is_hoofd) {
        await sql`DELETE FROM werkplanningen WHERE offerte_id = ${rows[0].offerte_id} AND bedrijf_id = ${sessie.bedrijfId}`;
      } else {
        await sql`DELETE FROM werkplanningen WHERE id = ${planningId} AND bedrijf_id = ${sessie.bedrijfId}`;
      }
      res.status(200).json({ ok: true });
    } catch (err) {
      console.error('Verwijderen werkplanning mislukt:', err);
      res.status(502).json({ error: 'Verwijderen mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  if (req.method === 'DELETE' && req.query && req.query.werkomschrijvingId) {
    const werkomschrijvingId = parseInt(req.query.werkomschrijvingId, 10);
    if (!werkomschrijvingId) { res.status(400).json({ error: 'id is verplicht' }); return; }
    try {
      await sql`DELETE FROM werkomschrijvingen WHERE id = ${werkomschrijvingId} AND bedrijf_id = ${sessie.bedrijfId}`;
      res.status(200).json({ ok: true });
    } catch (err) {
      console.error('Verwijderen werkomschrijving mislukt:', err);
      res.status(502).json({ error: 'Verwijderen mislukt', detail: String(err && err.message || err) });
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
      await sql`DELETE FROM offertes WHERE id = ${id} AND bedrijf_id = ${sessie.bedrijfId}`;
      res.status(200).json({ ok: true });
    } catch (err) {
      console.error('Verwijderen offerte mislukt:', err);
      res.status(502).json({ error: 'Verwijderen mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  res.setHeader('Allow', 'GET, POST, PUT, DELETE');
  res.status(405).json({ error: 'Method not allowed' });
};

// Standaard staat een Vercel-functie maar op een paar seconden — het AI laten
// opstellen van een uitgebreide offerte (grote werkomschrijving, veel
// hoofdstukken) kan langer duren dan dat. 60s is het maximum op het Hobby-
// plan; ruim genoeg voor zelfs een grote offerte.
module.exports.config = { maxDuration: 60 };
