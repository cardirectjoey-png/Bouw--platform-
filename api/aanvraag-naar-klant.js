// Vercel serverless functie: zet een aanvraag om in een klant. Maakt een
// klant aan met de gegevens uit de aanvraag, legt de overige aanvraag-
// context (dienst, periode, budget, omschrijving) vast als eerste notitie,
// en verwijdert daarna de aanvraag (die dus bij "Aanvragen" verdwijnt en
// voortaan bij "Klanten" te vinden is). Alleen toegankelijk met een geldige
// dashboard-sessie (zie /api/auth).

const { requireSession } = require('./_lib/auth');
const { sql, ensureSchema } = require('./_lib/db');

module.exports = async function handler(req, res) {
  const sessie = await requireSession(req, res);
  if (!sessie) return;

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const body = req.body || {};
  const aanvraagId = parseInt(body.aanvraagId, 10);
  if (!aanvraagId) {
    res.status(400).json({ error: 'aanvraagId is verplicht' });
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
    const { rows } = await sql`SELECT * FROM aanvragen WHERE id = ${aanvraagId} AND bedrijf_id = ${sessie.bedrijfId}`;
    if (!rows.length) {
      res.status(404).json({ error: 'Aanvraag niet gevonden' });
      return;
    }
    const a = rows[0];

    const { rows: klantRows } = await sql`
      INSERT INTO klanten (klantnaam, telefoonnummer, email, adres, project, status, bedrijf_id)
      VALUES (${a.naam}, ${a.telefoonnummer}, ${a.email}, ${a.postcode_plaats}, ${a.dienst}, 'Nieuw', ${sessie.bedrijfId})
      RETURNING *
    `;
    const klant = klantRows[0];

    const contextLines = [];
    if (a.gewenste_periode) contextLines.push('Gewenste periode: ' + a.gewenste_periode);
    if (a.indicatie_budget) contextLines.push('Indicatie budget: ' + a.indicatie_budget);
    if (a.omschrijving_project) contextLines.push('Omschrijving: ' + a.omschrijving_project);
    if (contextLines.length) {
      await sql`
        INSERT INTO klant_notities (klant_id, tekst, bedrijf_id)
        VALUES (${klant.id}, ${'Overgezet vanuit aanvraag.\n' + contextLines.join('\n')}, ${sessie.bedrijfId})
      `;
    }

    await sql`DELETE FROM aanvragen WHERE id = ${aanvraagId} AND bedrijf_id = ${sessie.bedrijfId}`;

    res.status(200).json({ ok: true, klantId: String(klant.id) });
  } catch (err) {
    console.error('Doorsturen naar klant mislukt:', err);
    res.status(502).json({ error: 'Doorsturen mislukt', detail: String(err && err.message || err) });
  }
};
