// Vercel serverless functie: OPENBAAR (geen dashboard-sessie nodig). Verwerkt
// het akkoord van de klant op een offerte: legt tijdstip + IP vast, zet de
// offerte en de klant op "Akkoord", en stuurt (indien Resend geconfigureerd
// is, zie api/_lib/email.js) een bevestigingsmail naar klant en eigenaar.

const { sql } = require('./_lib/db');
const { sendEmail } = require('./_lib/email');
const { esc, layout, signature, resolveLogoUrl } = require('./_lib/email-templates');

function getBaseUrl(req) {
  const proto = req.headers['x-forwarded-proto'] || 'https';
  const host = req.headers.host;
  return `${proto}://${host}`;
}

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length) return fwd.split(',')[0].trim();
  return req.socket && req.socket.remoteAddress || '';
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const body = req.body || {};
  const token = typeof body.token === 'string' ? body.token.trim() : '';
  const akkoordVoorwaarden = body.akkoordVoorwaarden === true;

  if (!token) {
    res.status(400).json({ error: 'token is verplicht' });
    return;
  }
  if (!akkoordVoorwaarden) {
    res.status(400).json({ error: 'Akkoord met de voorwaarden is verplicht' });
    return;
  }

  // Geen ensureSchema() hier: dit is klantgericht (akkoord geven vanaf de
  // offertepagina) en moet snel zijn. Een offerte kan alleen bestaan als het
  // schema al is aangemaakt (via het dashboard).
  if (!sql) {
    res.status(500).json({ error: 'Server misconfigured' });
    return;
  }

  try {
    const { rows } = await sql`
      SELECT o.id, o.klant_id, o.offerte_nummer, o.status, o.geaccepteerd_op,
             k.klantnaam, k.email, k.project,
             b.naam AS bedrijfsnaam, b.contact_email AS bedrijf_contact_email,
             b.logo_url_email, b.website_url, b.accent_kleur, b.lettertype
      FROM offertes o
      JOIN klanten k ON k.id = o.klant_id
      JOIN bedrijven b ON b.id = o.bedrijf_id
      WHERE o.token = ${token}
    `;
    if (!rows.length) {
      res.status(404).json({ error: 'Offerte niet gevonden' });
      return;
    }
    const offerte = rows[0];

    if (offerte.status === 'Akkoord') {
      res.status(200).json({ ok: true, alReadyGeaccepteerd: true, geaccepteerdOp: offerte.geaccepteerd_op });
      return;
    }

    const ip = getClientIp(req);
    await sql`
      UPDATE offertes SET status = 'Akkoord', geaccepteerd_op = now(), geaccepteerd_ip = ${ip}
      WHERE id = ${offerte.id}
    `;
    await sql`
      UPDATE klanten SET status = 'Akkoord' WHERE id = ${offerte.klant_id}
    `;

    const offerteLabel = offerte.offerte_nummer ? `offerte ${offerte.offerte_nummer}` : 'de offerte';
    const baseUrl = getBaseUrl(req);
    const notificationEmail = offerte.bedrijf_contact_email || process.env.NOTIFICATION_EMAIL || 'info@rjbouwgroep.nl';

    const emailResults = { klant: null, eigenaar: null };

    if (offerte.email) {
      emailResults.klant = await sendEmail({
        to: offerte.email,
        subject: `Bedankt voor uw akkoord — ${offerteLabel}`,
        fromName: offerte.bedrijfsnaam,
        replyTo: offerte.bedrijf_contact_email,
        html: layout({
          title: 'Bedankt voor uw akkoord',
          bedrijfsnaam: offerte.bedrijfsnaam,
          contactEmail: offerte.bedrijf_contact_email,
          websiteUrl: offerte.website_url,
          logoUrl: resolveLogoUrl(offerte.logo_url_email, baseUrl),
          accentKleur: offerte.accent_kleur,
          lettertype: offerte.lettertype,
          bodyHtml:
            `<p>Beste ${esc(offerte.klantnaam || '')},</p>` +
            `<p>Bedankt voor uw akkoord op <strong>${esc(offerteLabel)}</strong>. Wij hebben dit in goede orde ontvangen en nemen zo spoedig mogelijk contact met u op om de vervolgstappen te bespreken.</p>` +
            signature(offerte.bedrijfsnaam)
        })
      }).catch((err) => ({ ok: false, detail: String(err && err.message || err) }));
    }

    emailResults.eigenaar = await sendEmail({
      to: notificationEmail,
      subject: `Klant akkoord: ${offerte.klantnaam || 'onbekend'} — ${offerteLabel}`,
      html: `<p>${offerte.klantnaam || 'Een klant'} heeft zojuist akkoord gegeven op ${offerteLabel}.</p>` +
        `<p>IP-adres: ${ip}<br>Tijdstip: ${new Date().toLocaleString('nl-NL')}</p>`
    }).catch((err) => ({ ok: false, detail: String(err && err.message || err) }));

    res.status(200).json({ ok: true, emailResults });
  } catch (err) {
    console.error('Verwerken akkoord mislukt:', err);
    res.status(502).json({ error: 'Verwerken mislukt', detail: String(err && err.message || err) });
  }
};
