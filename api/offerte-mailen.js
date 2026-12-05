// Vercel serverless functie: stuurt (opnieuw) de offerte-link per e-mail naar
// de klant, met een "bedankt voor uw aanvraag"-tekst in de huisstijl. Wordt
// aangeroepen via de "Mail offerte"-knop op het klantkaartje in het
// dashboard. Alleen toegankelijk met een geldige dashboard-sessie.

const { requireSession } = require('./_lib/auth');
const { sql, ensureSchema } = require('./_lib/db');
const { sendEmail } = require('./_lib/email');
const { esc, layout, button, signature, pickRelatedLinks, relatedLinksBlock } = require('./_lib/email-templates');
const { kiesRelevanteLinks } = require('./_lib/offerte-suggesties-ai');

function getBaseUrl(req) {
  const proto = req.headers['x-forwarded-proto'] || 'https';
  const host = req.headers.host;
  return `${proto}://${host}`;
}

module.exports = async function handler(req, res) {
  const sessie = await requireSession(req, res);
  if (!sessie) return;

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const body = req.body || {};
  const offerteId = parseInt(body.offerteId, 10);
  if (!offerteId) {
    res.status(400).json({ error: 'offerteId is verplicht' });
    return;
  }

  try {
    await ensureSchema();
  } catch (err) {
    console.error('Database niet bereikbaar:', err);
    res.status(500).json({ error: 'Server misconfigured', detail: String(err && err.message || err) });
    return;
  }

  try {
    const { rows } = await sql`
      SELECT o.id, o.offerte_nummer, o.token, o.offerte_html, k.klantnaam, k.email, k.project
      FROM offertes o
      JOIN klanten k ON k.id = o.klant_id
      WHERE o.id = ${offerteId} AND o.bedrijf_id = ${sessie.bedrijfId}
    `;
    if (!rows.length) {
      res.status(404).json({ error: 'Offerte niet gevonden' });
      return;
    }
    const offerte = rows[0];

    if (!offerte.email) {
      res.status(400).json({ error: 'Deze klant heeft geen e-mailadres. Vul dat eerst in via "Bewerken" op het klantkaartje.' });
      return;
    }

    const baseUrl = getBaseUrl(req);
    const link = `${baseUrl}/offerte.html?token=${encodeURIComponent(offerte.token)}`;
    const offerteLabel = offerte.offerte_nummer ? `offerte ${offerte.offerte_nummer}` : 'uw offerte';

    // Laat Claude de daadwerkelijke offerte-inhoud lezen en daaruit de meest
    // relevante dienst-/blogpagina's voor déze klant kiezen. Lukt dat niet
    // (geen API-key, storing, timeout), dan valt terug op de eenvoudige
    // keyword-match op het projectveld zodat de mail hoe dan ook verstuurd
    // wordt.
    let relatedLinks;
    try {
      relatedLinks = await kiesRelevanteLinks({ offerteHtml: offerte.offerte_html, projectTekst: offerte.project });
    } catch (err) {
      console.warn('AI-suggesties voor gerelateerde content mislukt, gebruik fallback:', err && err.message);
      relatedLinks = pickRelatedLinks(offerte.project);
    }

    const emailResult = await sendEmail({
      to: offerte.email,
      subject: `Uw offerte van RJ Bouwgroep — ${offerteLabel}`,
      html: layout({
        title: 'Uw offerte',
        logoUrl: `${baseUrl}/assets/logo-web.png`,
        bodyHtml:
          `<p>Beste ${esc(offerte.klantnaam || '')},</p>` +
          `<p>Bedankt voor uw aanvraag. Hierbij ontvangt u <strong>${esc(offerteLabel)}</strong> van RJ Bouwgroep. Via onderstaande knop kunt u de offerte bekijken; gaat u akkoord, dan kunt u dit gelijk op die pagina bevestigen.</p>` +
          button('Bekijk uw offerte', link) +
          `<p style="margin-top:26px;">Heeft u vragen? Neem gerust contact met ons op.</p>` +
          signature() +
          relatedLinksBlock(relatedLinks, baseUrl)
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

    const { rows: updated } = await sql`
      UPDATE offertes SET verzonden_op = now() WHERE id = ${offerteId} AND bedrijf_id = ${sessie.bedrijfId} RETURNING verzonden_op
    `;

    res.status(200).json({ ok: true, verzondenOp: updated[0].verzonden_op });
  } catch (err) {
    console.error('Mailen offerte mislukt:', err);
    res.status(502).json({ error: 'Mailen mislukt', detail: String(err && err.message || err) });
  }
};
