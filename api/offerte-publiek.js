// Vercel serverless functie: OPENBAAR (geen dashboard-sessie nodig).
// Geeft alleen de gegevens terug die nodig zijn om de offertepagina te
// tonen aan de klant die de link heeft. Het token is een lange, willekeurige
// string (zie api/offertes.js), dus alleen te raden is praktisch onmogelijk.

const { sql } = require('./_lib/db');
const { renderHtmlToPdf, veiligeBestandsnaam } = require('./_lib/pdf-renderer');
const { bouwWerkplanningHtml } = require('./_lib/werkplanning-xlsx');
const { sendEmail } = require('./_lib/email');
const { esc } = require('./_lib/email-templates');

function getBaseUrl(req) {
  const proto = req.headers['x-forwarded-proto'] || 'https';
  const host = req.headers.host;
  return `${proto}://${host}`;
}

module.exports = async function handler(req, res) {
  // Nooit cachen: dit endpoint moet altijd de actuele status/prijs teruggeven
  // (bv. vlak nadat de prijs in het dashboard is aangepast). Zonder deze
  // header kan een browser (vooral mobiel) een eerder bezoek aan dezelfde
  // link uit zijn eigen cache serveren i.p.v. opnieuw op te halen.
  res.setHeader('Cache-Control', 'no-store');

  // Openbare meer-/minderwerklijst van één klant (zie meerwerklijst.html en
  // de "Kopieer deelbare link"/"Mail link naar klant"-knoppen in
  // dashboard.html). Eigen token, los van het offerte-token hieronder — zie
  // klanten.meerwerklijst_token in db.js. Als enige van de hier afgehandelde
  // publieke paden ook een schrijvende actie (de klant kan hier een vraag/
  // suggestie achterlaten), dus deze tak controleert zijn eigen toegestane
  // methodes i.p.v. de "alleen GET"-check hieronder.
  if (req.query.meerwerkToken) {
    const meerwerkToken = typeof req.query.meerwerkToken === 'string' ? req.query.meerwerkToken.trim() : '';
    if (!meerwerkToken) {
      res.status(400).json({ error: 'meerwerkToken is verplicht' });
      return;
    }
    if (!sql) {
      res.status(500).json({ error: 'Server misconfigured' });
      return;
    }

    if (req.method === 'POST') {
      const tekst = typeof (req.body && req.body.tekst) === 'string' ? req.body.tekst.trim() : '';
      if (!tekst) {
        res.status(400).json({ error: 'Vul eerst een vraag of suggestie in' });
        return;
      }
      try {
        const { rows } = await sql`
          SELECT k.id, k.klantnaam, k.bedrijf_id, b.contact_email AS bedrijf_contact_email
          FROM klanten k JOIN bedrijven b ON b.id = k.bedrijf_id
          WHERE k.meerwerklijst_token = ${meerwerkToken}
        `;
        if (!rows.length) {
          res.status(404).json({ error: 'Lijst niet gevonden' });
          return;
        }
        await sql`INSERT INTO meerwerk_berichten (klant_id, tekst, bedrijf_id) VALUES (${rows[0].id}, ${tekst}, ${rows[0].bedrijf_id})`;
        const notificationEmail = rows[0].bedrijf_contact_email || process.env.NOTIFICATION_EMAIL || 'info@rjbouwgroep.nl';
        await sendEmail({
          to: notificationEmail,
          subject: `Nieuwe vraag/suggestie van ${rows[0].klantnaam || 'klant'} (meer-/minderwerk)`,
          html:
            `<p><strong>${esc(rows[0].klantnaam || 'Een klant')}</strong> heeft een vraag/suggestie achtergelaten bij het meer-/minderwerkoverzicht:</p>` +
            `<p>${esc(tekst).replace(/\n/g, '<br>')}</p>`
        }).catch((err) => console.error('Meldmail nieuwe meerwerkbericht mislukt:', err));
        res.status(200).json({ ok: true });
      } catch (err) {
        console.error('Opslaan meerwerkbericht mislukt:', err);
        res.status(502).json({ error: 'Versturen mislukt' });
      }
      return;
    }

    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET, POST');
      res.status(405).json({ error: 'Method not allowed' });
      return;
    }

    try {
      const { rows } = await sql`
        SELECT k.klantnaam,
          COALESCE(
            (SELECT json_agg(json_build_object('omschrijving', p.omschrijving, 'bedrag', p.bedrag, 'aangemaaktOp', p.aangemaakt_op, 'formulierId', p.formulier_id) ORDER BY p.aangemaakt_op ASC)
             FROM meerwerk_posten p WHERE p.klant_id = k.id),
            '[]'
          ) AS posten
        FROM klanten k
        WHERE k.meerwerklijst_token = ${meerwerkToken}
      `;
      if (!rows.length) {
        res.status(404).json({ error: 'Lijst niet gevonden' });
        return;
      }
      const posten = rows[0].posten || [];
      const totaal = posten.reduce((sum, p) => sum + Number(p.bedrag), 0);
      res.status(200).json({ klantnaam: rows[0].klantnaam, posten, totaal });
    } catch (err) {
      console.error('Ophalen meerwerklijst mislukt:', err);
      res.status(502).json({ error: 'Ophalen mislukt' });
    }
    return;
  }

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  // Openbare, read-only weergave van één specifieke planning (hoofd of
  // detail) voor een klant/onderaannemer — zie werkplanning.html en de
  // "Kopieer deelbare link"-knop in dashboard.html. Los van het
  // offerte-token hieronder: een planning heeft zijn EIGEN token (zie
  // werkplanningen.token in db.js), dus deze link geeft nooit toegang tot de
  // hele offerte, alleen tot die ene planning.
  if (req.query.planningToken) {
    const planningToken = typeof req.query.planningToken === 'string' ? req.query.planningToken.trim() : '';
    if (!planningToken) {
      res.status(400).json({ error: 'planningToken is verplicht' });
      return;
    }
    if (!sql) {
      res.status(500).json({ error: 'Server misconfigured' });
      return;
    }
    try {
      const { rows } = await sql`
        SELECT w.naam, w.is_hoofd, w.data, o.offerte_nummer, k.klantnaam
        FROM werkplanningen w
        JOIN offertes o ON o.id = w.offerte_id
        JOIN klanten k ON k.id = o.klant_id
        WHERE w.token = ${planningToken}
      `;
      if (!rows.length) {
        res.status(404).json({ error: 'Planning niet gevonden' });
        return;
      }
      const r = rows[0];
      let data = null;
      try { data = JSON.parse(r.data); } catch (err) { data = null; }
      if (!data) {
        res.status(500).json({ error: 'Planning kon niet worden gelezen' });
        return;
      }
      res.status(200).json({
        isHoofd: r.is_hoofd,
        naam: r.naam,
        beginDatum: data.beginDatum,
        eindDatum: data.eindDatum,
        offerteNummer: r.offerte_nummer,
        klantnaam: r.klantnaam,
        planningHtml: bouwWerkplanningHtml(data)
      });
    } catch (err) {
      console.error('Ophalen openbare planning mislukt:', err);
      res.status(502).json({ error: 'Ophalen mislukt' });
    }
    return;
  }

  // Openbare, read-only weergave van één werkomschrijving/materialenlijst —
  // zie werkomschrijving.html en de "Printen"-knop in de mail
  // (werkomschrijvingMailen in offertes.js). Eigen token, los van het
  // offerte-token hieronder, dus deze link geeft nooit toegang tot de rest
  // van de offerte. Geeft BEWUST geen offerte-nummer/klantnaam/datums terug
  // — de klant vroeg om een kale afdruk met alleen het logo en de lijst
  // zelf, zie werkomschrijving.html.
  if (req.query.werkomschrijvingToken) {
    const woToken = typeof req.query.werkomschrijvingToken === 'string' ? req.query.werkomschrijvingToken.trim() : '';
    if (!woToken) {
      res.status(400).json({ error: 'werkomschrijvingToken is verplicht' });
      return;
    }
    if (!sql) {
      res.status(500).json({ error: 'Server misconfigured' });
      return;
    }
    try {
      const { rows } = await sql`SELECT titel, categorie, data FROM werkomschrijvingen WHERE token = ${woToken}`;
      if (!rows.length) {
        res.status(404).json({ error: 'Lijst niet gevonden' });
        return;
      }
      const r = rows[0];
      let data = null;
      try { data = JSON.parse(r.data); } catch (err) { data = null; }
      const regels = data && Array.isArray(data.regels) ? data.regels : [];
      res.status(200).json({
        titel: r.titel,
        categorie: r.categorie,
        regels: regels.map((regel) => ({
          tekst: regel.tekst || '',
          afgevinkt: !!regel.afgevinkt,
          leverancier: regel.leverancier || ''
        }))
      });
    } catch (err) {
      console.error('Ophalen openbare werkomschrijving mislukt:', err);
      res.status(502).json({ error: 'Ophalen mislukt' });
    }
    return;
  }

  const token = typeof req.query.token === 'string' ? req.query.token.trim() : '';
  if (!token) {
    res.status(400).json({ error: 'token is verplicht' });
    return;
  }

  // Geen ensureSchema() hier: dit is het klantgerichte laadpad (via de link
  // in de mail) en moet zo snel mogelijk zijn. Een offerte kan alleen
  // bestaan als het schema al is aangemaakt (via het dashboard), dus dat
  // hoeft hier niet nogmaals gecontroleerd te worden.
  if (!sql) {
    res.status(500).json({ error: 'Server misconfigured' });
    return;
  }

  if (req.query.pdf === '1') {
    // Directe "Download PDF"-knop in het dashboard: rendert de opgeslagen
    // offerte-HTML server-side naar een echte PDF — zelfde aanpak als bij
    // facturen (zie factuur-publiek.js), zodat de browser van de bezoeker
    // niet zelf een kop-/voettekst (tijdstip, bron-URL, paginanummer) kan
    // toevoegen. De opgeslagen offerte-HTML bevat zelf geen akkoord-blok
    // (dat wordt alleen door offerte.html er client-side bovenop gezet),
    // dus dit is vanzelf al een schone, losse offerte zonder interactieve
    // onderdelen.
    try {
      const { rows } = await sql`SELECT offerte_nummer, offerte_html FROM offertes WHERE token = ${token}`;
      if (!rows.length) { res.status(404).send('Offerte niet gevonden'); return; }
      const pdfBuffer = await renderHtmlToPdf(rows[0].offerte_html, getBaseUrl(req));
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="Offerte-${veiligeBestandsnaam(rows[0].offerte_nummer || token)}.pdf"`);
      res.status(200).send(pdfBuffer);
    } catch (err) {
      console.error('Genereren offerte-PDF mislukt:', err);
      // Tijdelijk ook de foutmelding zelf meesturen (i.p.v. alleen een vaste
      // tekst) zodat een mislukte PDF-generatie op productie te herleiden is
      // zonder in de Vercel-logs te hoeven kijken.
      res.status(502).send('PDF genereren mislukt: ' + (err && err.message ? err.message : String(err)));
    }
    return;
  }

  try {
    const { rows } = await sql`
      SELECT o.offerte_nummer, o.offerte_html, o.status, o.geaccepteerd_op,
             k.klantnaam, k.adres
      FROM offertes o
      JOIN klanten k ON k.id = o.klant_id
      WHERE o.token = ${token}
    `;
    if (!rows.length) {
      res.status(404).json({ error: 'Offerte niet gevonden' });
      return;
    }
    const r = rows[0];
    res.status(200).json({
      offerteNummer: r.offerte_nummer,
      offerteHtml: r.offerte_html,
      status: r.status,
      geaccepteerdOp: r.geaccepteerd_op,
      klantnaam: r.klantnaam,
      adres: r.adres
    });
  } catch (err) {
    console.error('Ophalen offerte mislukt:', err);
    res.status(502).json({ error: 'Ophalen mislukt' });
  }
};
