// Vercel serverless functie: OPENBAAR (geen dashboard-sessie nodig). Alles
// rond de publieke factuurpagina die de klant via de mail-link opent:
// - GET: geeft de factuur-HTML + status terug (bouwt de HTML live op uit de
//   opgeslagen prijsregels, zie hieronder waarom er geen snapshot bewaard
//   wordt); ververst onderweg de betaalstatus bij Mollie als er een lopende
//   betaling is.
// - POST: maakt een Mollie-betaling (iDEAL) aan voor de "Betaal nu"-knop.
// - POST met ?webhook=1: de callback die Mollie zelf aanroept na een
//   betaalpoging.
// Zit alles in één bestand (i.p.v. losse bestanden) vanwege de limiet van 12
// serverless functions op het Vercel Hobby-plan.

const { sql } = require('./_lib/db');
const { fillFactuurTemplate, bedrijfVoor } = require('./_lib/factuur-template');
const { createMolliePayment, getMolliePayment } = require('./_lib/mollie');
const { renderHtmlToPdf, veiligeBestandsnaam } = require('./_lib/pdf-renderer');
const { stuurBetaalBevestigingMail } = require('./_lib/factuur-betaald-mail');

function parsePrijsregels(json) {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    return [];
  }
}

// De databasedriver geeft DATE-kolommen terug als een echt JS Date-object
// (niet als tekst) — String(datum) daarop toepassen geeft dan geen
// parseerbare datumtekst, waardoor de datum leeg leek te blijven op de
// factuurpagina. Date-objecten dus rechtstreeks gebruiken i.p.v. eerst naar
// tekst om te zetten.
function fmtNL(datumWaarde) {
  if (!datumWaarde) return '';
  const d = datumWaarde instanceof Date ? datumWaarde : new Date(String(datumWaarde).slice(0, 10) + 'T00:00:00');
  if (isNaN(d.getTime())) return '';
  return d.toLocaleDateString('nl-NL', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
}

function getBaseUrl(req) {
  const proto = req.headers['x-forwarded-proto'] || 'https';
  const host = req.headers.host;
  return `${proto}://${host}`;
}

// De Mollie-koppeling (MOLLIE_API_KEY) staat vooralsnog alleen op het
// account van JL Allround Timmerwerken. Facturen namens Rola Timmerwerken
// krijgen dus (nog) geen "Betaal nu"-knop — pas zodra daar een eigen
// Mollie-account/koppeling voor is ingericht (aparte env var), zie
// createMolliePayment hieronder.
function magOnlineBetalen(factuur) {
  return factuur.factuurpartij === 'jl' && !!process.env.MOLLIE_API_KEY;
}

async function haalFactuurOp(token) {
  const { rows } = await sql`
    SELECT f.*, o.offerte_nummer, k.klantnaam, k.adres, k.postcode, k.stad, k.project, k.factuurpartij,
      orig.factuur_nummer AS credit_van_nummer, orig.datum_factuur AS credit_van_datum,
      b.naam AS bedrijfsnaam, b.logo_url, b.accent_kleur, b.lettertype, b.slug AS bedrijf_slug,
      b.adres AS bedrijf_adres, b.postcode AS bedrijf_postcode, b.stad AS bedrijf_stad,
      b.kvk_nummer, b.btw_nummer, b.iban
    FROM facturen f
    LEFT JOIN offertes o ON o.id = f.offerte_id
    JOIN klanten k ON k.id = f.klant_id
    JOIN bedrijven b ON b.id = f.bedrijf_id
    LEFT JOIN facturen orig ON orig.id = f.credit_van_factuur_id
    WHERE f.token = ${token}
  `;
  return rows[0] || null;
}

function bouwFactuurHtml(f) {
  // Meerwerkfacturen horen niet bij een offerte — dan duidelijk "Meerwerk"
  // i.p.v. het algemene projectlabel van de klant tonen.
  return fillFactuurTemplate({
    klantnaam: f.klantnaam || '',
    adres: f.adres || '',
    postcodePlaats: [f.postcode, f.stad].filter(Boolean).join(' '),
    factuurNummer: f.factuur_nummer,
    datumFactuur: fmtNL(f.datum_factuur),
    vervaldatum: fmtNL(f.vervaldatum),
    offerteNummer: f.offerte_nummer,
    projectTitel: f.offerte_nummer ? f.project : 'Meerwerk',
    prijsregels: parsePrijsregels(f.prijsregels),
    factuurpartij: f.factuurpartij,
    magOnlineBetalen: magOnlineBetalen(f),
    status: f.status,
    betaaldOp: fmtNL(f.betaald_op),
    werkzaamhedenHtml: f.werkzaamheden_html || '',
    isCreditfactuur: !!f.credit_van_factuur_id,
    creditVoorNummer: f.credit_van_nummer,
    creditVoorDatum: fmtNL(f.credit_van_datum),
    creditReden: f.credit_reden,
    bedrijfsnaam: f.bedrijfsnaam,
    logoUrl: f.logo_url,
    accentKleur: f.accent_kleur,
    lettertype: f.lettertype,
    opdrachtnemer: f.bedrijf_slug !== 'rjbouwgroep' ? {
      naam: f.bedrijfsnaam,
      adres: f.bedrijf_adres || '',
      postcodePlaats: [f.bedrijf_postcode, f.bedrijf_stad].filter(Boolean).join(' '),
      kvk: f.kvk_nummer || '',
      btwNummer: f.btw_nummer || '',
      iban: f.iban || ''
    } : undefined
  });
}

module.exports = async function handler(req, res) {
  // Nooit cachen: dit is het klantgerichte laadpad (bv. de betaalstatus na
  // Mollie) en moet altijd de actuele status/gegevens teruggeven, niet een
  // eerder bezoek aan dezelfde link uit de browsercache.
  res.setHeader('Cache-Control', 'no-store');

  // Geen ensureSchema() hier: dit is het klantgerichte laadpad en moet zo
  // snel mogelijk zijn. Een factuur kan alleen bestaan als het schema al
  // klaarstaat (aangemaakt via het dashboard).
  if (!sql) {
    res.status(500).json({ error: 'Server misconfigured' });
    return;
  }

  if (req.method === 'GET') {
    const token = typeof req.query.token === 'string' ? req.query.token.trim() : '';
    if (!token) {
      res.status(400).json({ error: 'token is verplicht' });
      return;
    }

    if (req.query.pdf === '1') {
      // Directe "Download PDF"-knop in het dashboard: rendert de factuur-HTML
      // server-side naar een echte PDF, i.p.v. de browser van de bezoeker
      // zijn eigen printvenster te laten openen — dat plakt er standaard zelf
      // een kop-/voettekst bij (paginatitel, tijdstip, bron-URL,
      // paginanummer) die niets met de factuur zelf te maken heeft.
      try {
        const factuur = await haalFactuurOp(token);
        if (!factuur) { res.status(404).send('Factuur niet gevonden'); return; }
        const pdfBuffer = await renderHtmlToPdf(bouwFactuurHtml(factuur), getBaseUrl(req));
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="Factuur-${veiligeBestandsnaam(factuur.factuur_nummer || token)}.pdf"`);
        res.status(200).send(pdfBuffer);
      } catch (err) {
        console.error('Genereren factuur-PDF mislukt:', err);
        // Tijdelijk ook de foutmelding zelf meesturen (i.p.v. alleen een
        // vaste tekst) zodat een mislukte PDF-generatie op productie te
        // herleiden is zonder in de Vercel-logs te hoeven kijken.
        res.status(502).send('PDF genereren mislukt: ' + (err && err.message ? err.message : String(err)));
      }
      return;
    }

    try {
      let factuur = await haalFactuurOp(token);
      if (!factuur) {
        res.status(404).json({ error: 'Factuur niet gevonden' });
        return;
      }

      // Een lopende betaling die nog "Open" staat live bij Mollie checken:
      // zo klopt de status ook meteen als de klant net terugkomt van de
      // betaalpagina en de webhook nog niet is verwerkt.
      if (factuur.status === 'Open' && factuur.mollie_payment_id) {
        try {
          const payment = await getMolliePayment(factuur.mollie_payment_id);
          if (payment.status === 'paid') {
            // "AND status <> 'Betaald'" + RETURNING: zo weten we zeker dat dit
            // precies de ene keer is dat de status overgaat, ook als deze
            // live-check en de Mollie-webhook elkaar overlappen — en wordt de
            // bedankmail dus nooit dubbel (of nooit) verstuurd.
            const { rows: bijgewerkt } = await sql`
              UPDATE facturen SET status = 'Betaald', betaald_op = now(), betaalmethode = ${payment.method || null}
              WHERE id = ${factuur.id} AND status <> 'Betaald'
              RETURNING id
            `;
            factuur = await haalFactuurOp(token);
            if (bijgewerkt.length) {
              await stuurBetaalBevestigingMail({ factuurId: factuur.id, baseUrl: getBaseUrl(req) });
            }
          } else if (['canceled', 'expired', 'failed'].includes(payment.status)) {
            await sql`UPDATE facturen SET mollie_payment_id = NULL WHERE id = ${factuur.id}`;
            factuur = await haalFactuurOp(token);
          }
        } catch (err) {
          // Mollie niet bereikbaar/geconfigureerd: gewoon de laatst bekende
          // status tonen, niet de hele pagina laten falen.
          console.error('Live Mollie-statuscheck mislukt:', err);
        }
      }

      res.status(200).json({
        factuurHtml: bouwFactuurHtml(factuur),
        status: factuur.status,
        factuurNummer: factuur.factuur_nummer,
        bedragIncl: factuur.bedrag_incl,
        klantnaam: factuur.klantnaam,
        betaaldOp: factuur.betaald_op,
        factuurpartij: factuur.factuurpartij,
        // Een creditfactuur (negatief bedrag) is niets om te betalen — de
        // publieke pagina laat dan geen "Betaal nu"-knop zien.
        isCreditfactuur: !!factuur.credit_van_factuur_id,
        mollieGeconfigureerd: magOnlineBetalen(factuur)
      });
    } catch (err) {
      console.error('Ophalen factuur mislukt:', err);
      res.status(502).json({ error: 'Ophalen mislukt' });
    }
    return;
  }

  if (req.method === 'POST') {
    if (req.query.webhook === '1') {
      // Mollie-webhook: stuurt form-encoded { id: 'tr_xxx' }. Status nooit uit
      // de callback zelf vertrouwen, altijd opnieuw ophalen bij Mollie.
      const paymentId = req.body && req.body.id;
      if (!paymentId) { res.status(400).end(); return; }
      try {
        const payment = await getMolliePayment(paymentId);
        if (payment.status === 'paid') {
          // Mollie kan dezelfde webhook meerdere keren aanroepen (retries) —
          // "AND status <> 'Betaald'" + RETURNING voorkomt dat de bedankmail
          // dan ook meerdere keren verstuurd wordt.
          const { rows: bijgewerkt } = await sql`
            UPDATE facturen SET status = 'Betaald', betaald_op = now(), betaalmethode = ${payment.method || null}
            WHERE mollie_payment_id = ${paymentId} AND status <> 'Betaald'
            RETURNING id
          `;
          if (bijgewerkt.length) {
            await stuurBetaalBevestigingMail({ factuurId: bijgewerkt[0].id, baseUrl: getBaseUrl(req) });
          }
        } else if (['canceled', 'expired', 'failed'].includes(payment.status)) {
          await sql`UPDATE facturen SET mollie_payment_id = NULL WHERE mollie_payment_id = ${paymentId} AND status <> 'Betaald'`;
        }
        res.status(200).end();
      } catch (err) {
        console.error('Verwerken Mollie-webhook mislukt:', err);
        // Toch 200 teruggeven: Mollie blijft anders eindeloos retries sturen
        // voor een fout die aan onze kant zit en die opnieuw proberen niet
        // oplost (bv. tijdelijk geen DATABASE_URL).
        res.status(200).end();
      }
      return;
    }

    // "Betaal nu"-knop op de factuurpagina: maakt een Mollie-betaling aan.
    const body = req.body || {};
    const token = typeof body.token === 'string' ? body.token.trim() : '';
    if (!token) {
      res.status(400).json({ error: 'token is verplicht' });
      return;
    }

    try {
      const factuur = await haalFactuurOp(token);
      if (!factuur) { res.status(404).json({ error: 'Factuur niet gevonden' }); return; }
      if (factuur.status === 'Betaald') {
        res.status(400).json({ error: 'Deze factuur is al betaald.' });
        return;
      }
      if (factuur.credit_van_factuur_id) {
        res.status(400).json({ error: 'Dit is een creditfactuur; hiervoor hoeft niet betaald te worden.' });
        return;
      }
      if (!magOnlineBetalen(factuur)) {
        res.status(400).json({
          error: factuur.factuurpartij === 'jl'
            ? 'Online betalen is nog niet ingesteld. Maak het bedrag over via de betaalgegevens op de factuur.'
            : 'Online betalen via iDEAL is voor facturen van Rola Timmerwerken nog niet beschikbaar. Maak het bedrag over via de betaalgegevens op de factuur.'
        });
        return;
      }

      const baseUrl = getBaseUrl(req);
      const bedrijf = bedrijfVoor(factuur.factuurpartij);
      const payment = await createMolliePayment({
        bedrag: factuur.bedrag_incl,
        omschrijving: `Factuur ${factuur.factuur_nummer || factuur.id} — ${bedrijf.naam}`,
        redirectUrl: `${baseUrl}/factuur.html?token=${encodeURIComponent(token)}`,
        webhookUrl: `${baseUrl}/api/factuur-publiek?webhook=1`,
        metadata: { factuurId: String(factuur.id) }
      });

      await sql`UPDATE facturen SET mollie_payment_id = ${payment.id} WHERE id = ${factuur.id}`;
      const checkoutUrl = payment._links && payment._links.checkout && payment._links.checkout.href;
      if (!checkoutUrl) { res.status(502).json({ error: 'Geen betaallink ontvangen van Mollie' }); return; }
      res.status(200).json({ checkoutUrl });
    } catch (err) {
      console.error('Aanmaken betaling mislukt:', err);
      res.status(502).json({ error: 'Aanmaken betaling mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  res.setHeader('Allow', 'GET, POST');
  res.status(405).json({ error: 'Method not allowed' });
};
