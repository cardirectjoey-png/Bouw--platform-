// Vercel serverless functie: losse, gedateerde notities per klant toevoegen,
// wijzigen en verwijderen. De lijst zelf wordt meegeleverd via /api/klanten
// (GET). Alleen toegankelijk met een geldige dashboard-sessie (zie /api/auth).

const { requireSession } = require('./_lib/auth');
const { sql, ensureSchema } = require('./_lib/db');

module.exports = async function handler(req, res) {
  const sessie = await requireSession(req, res);
  if (!sessie) return;

  try {
    await ensureSchema();
  } catch (err) {
    console.error('Database niet bereikbaar:', err);
    res.status(500).json({ error: 'Server misconfigured', detail: String(err && err.message || err) });
    return;
  }

  if (req.method === 'POST') {
    const body = req.body || {};
    const klantId = parseInt(body.klantId, 10);
    const tekst = typeof body.tekst === 'string' ? body.tekst.trim() : '';
    if (!klantId || !tekst) {
      res.status(400).json({ error: 'klantId en tekst zijn verplicht' });
      return;
    }

    try {
      // Klant moet van hetzelfde bedrijf zijn als de ingelogde sessie —
      // anders zou een notitie aan een klant van een ander bedrijf
      // gekoppeld kunnen worden.
      const { rows: klantRows } = await sql`SELECT id FROM klanten WHERE id = ${klantId} AND bedrijf_id = ${sessie.bedrijfId}`;
      if (!klantRows.length) {
        res.status(404).json({ error: 'Klant niet gevonden' });
        return;
      }

      const { rows } = await sql`
        INSERT INTO klant_notities (klant_id, tekst, bedrijf_id) VALUES (${klantId}, ${tekst}, ${sessie.bedrijfId}) RETURNING *
      `;
      const row = rows[0];
      res.status(200).json({ record: { id: String(row.id), klantId: String(row.klant_id), tekst: row.tekst, aangemaaktOp: row.aangemaakt_op } });
    } catch (err) {
      console.error('Toevoegen notitie mislukt:', err);
      res.status(502).json({ error: 'Toevoegen mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  if (req.method === 'PATCH') {
    const body = req.body || {};
    const id = parseInt(body.id, 10);
    const tekst = typeof body.tekst === 'string' ? body.tekst.trim() : '';
    if (!id || !tekst) {
      res.status(400).json({ error: 'id en tekst zijn verplicht' });
      return;
    }

    try {
      const { rows } = await sql`
        UPDATE klant_notities SET tekst = ${tekst} WHERE id = ${id} AND bedrijf_id = ${sessie.bedrijfId} RETURNING *
      `;
      if (!rows.length) {
        res.status(404).json({ error: 'Niet gevonden' });
        return;
      }
      const row = rows[0];
      res.status(200).json({ record: { id: String(row.id), klantId: String(row.klant_id), tekst: row.tekst, aangemaaktOp: row.aangemaakt_op } });
    } catch (err) {
      console.error('Bijwerken notitie mislukt:', err);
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
      await sql`DELETE FROM klant_notities WHERE id = ${id} AND bedrijf_id = ${sessie.bedrijfId}`;
      res.status(200).json({ ok: true });
    } catch (err) {
      console.error('Verwijderen notitie mislukt:', err);
      res.status(502).json({ error: 'Verwijderen mislukt', detail: String(err && err.message || err) });
    }
    return;
  }

  res.setHeader('Allow', 'POST, PATCH, DELETE');
  res.status(405).json({ error: 'Method not allowed' });
};
