// Vercel serverless functie: geeft de aanvragen uit de eigen database terug
// en laat de status van een aanvraag bijwerken (dashboard, met sessiecookie),
// en ontvangt (OPENBAAR, geen sessie nodig) het offerteformulier van de
// website en slaat dat op als nieuwe aanvraag. Dit laatste zit hier i.p.v.
// in een los bestand vanwege de limiet van 12 serverless functions op het
// Vercel Hobby-plan.

const { requireSession } = require('./_lib/auth');
const { sql, ensureSchema } = require('./_lib/db');
const { genereerAanvraagSamenvatting } = require('./_lib/aanvraag-ai');
const { sendEmail } = require('./_lib/email');
const { esc, layout, signature, resolveLogoUrl } = require('./_lib/email-templates');

// max: maximale lengte per veld — het formulier is openbaar, dus nooit
// onbeperkt lange tekst opslaan of naar de AI-samenvatting sturen.
function str(v, max = 200) {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

// Openbaar formulier: max. MAX_AANVRAGEN_PER_IP inzendingen per IP per
// AANVRAAG_VENSTER_MS (zie aanvraag_pogingen in _lib/db.js).
const AANVRAAG_VENSTER_MS = 60 * 60 * 1000; // 1 uur
const MAX_AANVRAGEN_PER_IP = 5;

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length) return fwd.split(',')[0].trim();
  return (req.socket && req.socket.remoteAddress) || '';
}

function getBaseUrl(req) {
  const proto = req.headers['x-forwarded-proto'] || 'https';
  const host = req.headers.host;
  return `${proto}://${host}`;
}

function toRecord(row) {
  return {
    id: String(row.id),
    Naam: row.naam,
    Telefoonnummer: row.telefoonnummer,
    'E-mailadres': row.email,
    'Postcode & plaats': row.postcode_plaats,
    Dienst: row.dienst,
    'Gewenste periode': row.gewenste_periode,
    'Indicatie budget': row.indicatie_budget,
    'Omschrijving project': row.omschrijving_project,
    Status: row.status,
    'Datum binnengekomen': row.datum_binnengekomen,
    'AI-samenvatting': row.ai_samenvatting
  };
}

module.exports = async function handler(req, res) {
  // Nooit cachen: het dashboard haalt dit steeds opnieuw op na een wijziging
  // en moet dan altijd de actuele gegevens terugkrijgen, niet een eerder
  // bezoek aan dezelfde URL uit de browsercache.
  res.setHeader('Cache-Control', 'no-store');

  try {
    await ensureSchema();
  } catch (err) {
    console.error('Database niet bereikbaar:', err);
    res.status(500).json({ error: 'Server misconfigured' });
    return;
  }

  if (req.method === 'POST') {
    // OPENBAAR: het offerteformulier van de website, geen sessie nodig. Welk
    // bedrijf, bepaalt ?bedrijf=<slug> — ontbreekt die (zoals bij de
    // bestaande, ongewijzigde website van RJ Bouwgroep), dan 'rjbouwgroep'.
    // Dit wordt later ook de ingang voor de "koppelen aan hun site"-widget
    // van een extern bedrijf.
    const body = req.body || {};

    // Honeypot-veld: onzichtbaar voor mensen, bots vullen het vaak toch in.
    if (body.website) {
      res.status(200).json({ ok: true });
      return;
    }

    const naam = str(body.naam, 120);
    const telefoon = str(body.telefoon, 40);
    if (!naam || !telefoon) {
      res.status(400).json({ error: 'Naam en telefoonnummer zijn verplicht' });
      return;
    }

    const email = str(body.email) || null;
    const postcode = str(body.postcode) || null;
    const type = str(body.type) || null;
    const periode = str(body.periode) || null;
    const budget = str(body.budget) || null;
    const bericht = str(body.bericht, 5000) || null;

    const slug = typeof req.query.bedrijf === 'string' && req.query.bedrijf.trim() ? req.query.bedrijf.trim() : 'rjbouwgroep';
    let bedrijf;
    try {
      const { rows } = await sql`
        SELECT id, naam, contact_email, logo_url_email, website_url, accent_kleur, lettertype
        FROM bedrijven WHERE slug = ${slug} AND status = 'actief'
      `;
      bedrijf = rows[0];
    } catch (err) {
      console.error('Opzoeken bedrijf bij aanvraag mislukt:', err);
      res.status(502).json({ error: 'Verzenden mislukt' });
      return;
    }
    if (!bedrijf) {
      res.status(400).json({ error: 'Onbekend bedrijf' });
      return;
    }

    // Rate-limit per IP. Lukt de check niet (database-probleem), dan de
    // aanvraag gewoon doorlaten: een echte klant mag nooit geweigerd worden
    // door een storing in deze extra beveiligingslaag.
    const ip = getClientIp(req);
    try {
      const vensterStart = new Date(Date.now() - AANVRAAG_VENSTER_MS);
      const { rows } = await sql`
        SELECT COUNT(*) AS aantal FROM aanvraag_pogingen WHERE ip = ${ip} AND op > ${vensterStart}
      `;
      if (Number(rows[0].aantal) >= MAX_AANVRAGEN_PER_IP) {
        res.status(429).json({ error: 'Te veel aanvragen verstuurd. Probeer het later opnieuw of neem telefonisch contact op.' });
        return;
      }
      await sql`INSERT INTO aanvraag_pogingen (ip) VALUES (${ip})`;
      await sql`DELETE FROM aanvraag_pogingen WHERE op < now() - interval '1 day'`;
    } catch (err) {
      console.error('Rate-limit-check aanvraagformulier mislukt (gaat door zonder limiet):', err);
    }

    try {
      await sql`
        INSERT INTO aanvragen
          (naam, telefoonnummer, email, postcode_plaats, dienst, gewenste_periode, indicatie_budget, omschrijving_project, status, bedrijf_id)
        VALUES
          (${naam}, ${telefoon}, ${email}, ${postcode}, ${type}, ${periode}, ${budget}, ${bericht}, 'Nieuw', ${bedrijf.id})
      `;
    } catch (err) {
      console.error('Opslaan aanvraag mislukt:', err);
      res.status(502).json({ error: 'Verzenden mislukt' });
      return;
    }

    // De aanvraag zelf staat al veilig in de database — een mislukte mail
    // mag dat succes niet alsnog verbergen, dus altijd ok:true teruggeven
    // ongeacht het resultaat hiervan. Wel eerst AWAITEN (i.p.v. op de
    // achtergrond laten lopen): een Vercel-functie kan meteen na het
    // antwoord bevriezen, waardoor een niet-afgewachte mail soms nooit
    // daadwerkelijk verstuurd wordt.
    const baseUrl = getBaseUrl(req);
    const notificationEmail = bedrijf.contact_email || process.env.NOTIFICATION_EMAIL || 'info@rjbouwgroep.nl';
    const dienstLabel = type ? ` — ${type}` : '';

    await sendEmail({
      to: notificationEmail,
      subject: `Nieuwe aanvraag: ${naam}${dienstLabel}`,
      html:
        `<p>Er is zojuist een nieuwe aanvraag binnengekomen via de website.</p>` +
        `<p><strong>${esc(naam)}</strong>${type ? ' — ' + esc(type) : ''}<br>` +
        `${telefoon ? esc(telefoon) + '<br>' : ''}${email ? esc(email) + '<br>' : ''}${postcode ? esc(postcode) : ''}</p>` +
        (periode || budget ? `<p>${periode ? 'Gewenste periode: ' + esc(periode) + '<br>' : ''}${budget ? 'Indicatie budget: ' + esc(budget) : ''}</p>` : '') +
        (bericht ? `<p>${esc(bericht).replace(/\n/g, '<br>')}</p>` : '')
    }).catch((err) => console.error('Interne meldmail nieuwe aanvraag mislukt:', err));

    if (email) {
      await sendEmail({
        to: email,
        subject: `Bedankt voor uw aanvraag — ${bedrijf.naam}`,
        fromName: bedrijf.naam,
        replyTo: bedrijf.contact_email,
        html: layout({
          title: 'Bedankt voor uw aanvraag',
          bedrijfsnaam: bedrijf.naam,
          contactEmail: bedrijf.contact_email,
          websiteUrl: bedrijf.website_url,
          logoUrl: resolveLogoUrl(bedrijf.logo_url_email, baseUrl),
          accentKleur: bedrijf.accent_kleur,
          lettertype: bedrijf.lettertype,
          bodyHtml:
            `<p>Beste ${esc(naam)},</p>` +
            `<p>Bedankt voor uw aanvraag bij ${esc(bedrijf.naam)}. Wij hebben deze in goede orde ontvangen en nemen binnen 1 werkdag contact met u op.</p>` +
            signature(bedrijf.naam)
        })
      }).catch((err) => console.error('Ontvangstbevestiging aanvraag mislukt:', err));
    }

    res.status(200).json({ ok: true });
    return;
  }

  // Vanaf hier: dashboard-functies, sessie verplicht.
  const sessie = await requireSession(req, res);
  if (!sessie) return;

  if (req.method === 'GET') {
    try {
      const { rows } = await sql`
        SELECT * FROM aanvragen WHERE bedrijf_id = ${sessie.bedrijfId} ORDER BY datum_binnengekomen DESC LIMIT 100
      `;
      res.status(200).json({ records: rows.map(toRecord) });
    } catch (err) {
      console.error('Ophalen aanvragen mislukt:', err);
      res.status(502).json({ error: 'Ophalen mislukt', detail: String(err && err.message || err) });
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

    if (body.genereerSamenvatting) {
      try {
        const { rows } = await sql`SELECT * FROM aanvragen WHERE id = ${id} AND bedrijf_id = ${sessie.bedrijfId}`;
        if (!rows.length) {
          res.status(404).json({ error: 'Niet gevonden' });
          return;
        }
        const aanvraag = rows[0];

        let samenvatting;
        try {
          samenvatting = await genereerAanvraagSamenvatting({
            naam: aanvraag.naam,
            dienst: aanvraag.dienst,
            gewenstePeriode: aanvraag.gewenste_periode,
            indicatieBudget: aanvraag.indicatie_budget,
            omschrijvingProject: aanvraag.omschrijving_project,
            bedrijfsnaam: sessie.naam
          });
        } catch (err) {
          if (err.code === 'NO_API_KEY') {
            res.status(500).json({ error: 'AI-samenvatting is niet geconfigureerd (ANTHROPIC_API_KEY ontbreekt)' });
            return;
          }
          console.error('AI-samenvatting mislukt:', err);
          res.status(502).json({ error: 'AI-samenvatting mislukt', detail: String(err && err.message || err) });
          return;
        }

        const { rows: updated } = await sql`
          UPDATE aanvragen SET ai_samenvatting = ${samenvatting} WHERE id = ${id} AND bedrijf_id = ${sessie.bedrijfId} RETURNING *
        `;
        res.status(200).json({ record: toRecord(updated[0]) });
      } catch (err) {
        console.error('Opslaan AI-samenvatting mislukt:', err);
        res.status(502).json({ error: 'Opslaan mislukt', detail: String(err && err.message || err) });
      }
      return;
    }

    const status = typeof body.status === 'string' ? body.status.trim() : '';
    if (!status) {
      res.status(400).json({ error: 'status is verplicht' });
      return;
    }

    try {
      const { rows } = await sql`
        UPDATE aanvragen SET status = ${status} WHERE id = ${id} AND bedrijf_id = ${sessie.bedrijfId} RETURNING *
      `;
      if (!rows.length) {
        res.status(404).json({ error: 'Niet gevonden' });
        return;
      }
      res.status(200).json({ record: toRecord(rows[0]) });
    } catch (err) {
      console.error('Bijwerken aanvraag mislukt:', err);
      res.status(502).json({ error: 'Bijwerken mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  res.setHeader('Allow', 'GET, POST, PATCH');
  res.status(405).json({ error: 'Method not allowed' });
};
