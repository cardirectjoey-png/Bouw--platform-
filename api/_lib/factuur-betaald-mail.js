// Stuurt de "bedankt voor uw betaling"-mail met de betaalde factuur als
// PDF-bijlage, zodra een factuur overgaat naar status 'Betaald' — zowel na
// een handmatige markering (markeerBetaaldFactuurId in facturen.js, voor
// Rola zonder Mollie-koppeling) als na een bevestigde Mollie-betaling
// (webhook/live-statuscheck in factuur-publiek.js). Wordt pas aangeroepen
// nadat de database-update al is bevestigd — de betaling is dan al 100%
// zeker een feit, dit is puur de follow-upmail erna.
//
// Een mislukking hier (bv. e-mail niet geconfigureerd, PDF-rendering faalt)
// wordt alleen gelogd en gooit bewust geen fout verder — de betaling zelf
// is al verwerkt en mag daardoor niet alsnog als mislukt ogen.

const { sql } = require('./db');
const { fillFactuurTemplate } = require('./factuur-template');
const { renderHtmlToPdf, veiligeBestandsnaam } = require('./pdf-renderer');
const { sendEmail } = require('./email');
const { esc, layout, signature, resolveLogoUrl } = require('./email-templates');
const { formatEuro } = require('./prijs-helpers');

function fmtNL(datumWaarde) {
  if (!datumWaarde) return '';
  const d = datumWaarde instanceof Date ? datumWaarde : new Date(String(datumWaarde).slice(0, 10) + 'T00:00:00');
  if (isNaN(d.getTime())) return '';
  return d.toLocaleDateString('nl-NL', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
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

async function stuurBetaalBevestigingMail({ factuurId, baseUrl }) {
  try {
    const { rows } = await sql`
      SELECT f.*, o.offerte_nummer, k.klantnaam, k.adres, k.postcode, k.stad, k.project, k.factuurpartij, k.email,
        b.naam AS bedrijfsnaam, b.contact_email AS bedrijf_contact_email, b.logo_url, b.logo_url_email, b.website_url,
        b.accent_kleur, b.lettertype, b.slug AS bedrijf_slug,
        b.adres AS bedrijf_adres, b.postcode AS bedrijf_postcode, b.stad AS bedrijf_stad,
        b.kvk_nummer, b.btw_nummer, b.iban
      FROM facturen f
      LEFT JOIN offertes o ON o.id = f.offerte_id
      JOIN klanten k ON k.id = f.klant_id
      JOIN bedrijven b ON b.id = f.bedrijf_id
      WHERE f.id = ${factuurId}
    `;
    const f = rows[0];
    if (!f) { console.error('Betaalbevestigingsmail: factuur niet gevonden:', factuurId); return; }
    // Een creditfactuur is geen betaling om voor te bedanken.
    if (f.credit_van_factuur_id) return;
    if (!f.email) { console.warn('Betaalbevestigingsmail overgeslagen: klant heeft geen e-mailadres (factuur ' + factuurId + ')'); return; }

    const factuurHtml = fillFactuurTemplate({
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
      magOnlineBetalen: false,
      werkzaamhedenHtml: f.werkzaamheden_html || '',
      status: 'Betaald',
      betaaldOp: fmtNL(f.betaald_op),
      isCreditfactuur: false,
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

    const pdfBuffer = await renderHtmlToPdf(factuurHtml, baseUrl);
    const factuurLabel = f.factuur_nummer ? `factuur ${f.factuur_nummer}` : 'uw factuur';

    const emailResult = await sendEmail({
      to: f.email,
      subject: `Bedankt voor uw betaling — ${factuurLabel}`,
      fromName: f.bedrijfsnaam,
      replyTo: f.bedrijf_contact_email,
      html: layout({
        title: 'Bedankt voor uw betaling',
        bedrijfsnaam: f.bedrijfsnaam,
        contactEmail: f.bedrijf_contact_email,
        websiteUrl: f.website_url,
        logoUrl: resolveLogoUrl(f.logo_url_email, baseUrl),
        accentKleur: f.accent_kleur,
        lettertype: f.lettertype,
        bodyHtml:
          `<p>Beste ${esc(f.klantnaam || '')},</p>` +
          `<p>Bedankt voor uw betaling van <strong>${esc(factuurLabel)}</strong>, ter waarde van &euro; ${esc(formatEuro(f.bedrag_incl))} (incl. btw). Wij hebben deze in goede orde ontvangen.</p>` +
          `<p>Bijgevoegd vindt u de factuur, met de betaalstatus erop vermeld.</p>` +
          signature(f.bedrijfsnaam)
      }),
      attachments: [{
        filename: `Factuur-${veiligeBestandsnaam(f.factuur_nummer || String(f.id))}.pdf`,
        content: pdfBuffer.toString('base64')
      }]
    });

    if (emailResult.skipped || emailResult.ok === false) {
      console.error('Versturen betaalbevestigingsmail mislukt:', emailResult.detail || '(e-mail niet geconfigureerd)');
    }
  } catch (err) {
    console.error('Versturen betaalbevestigingsmail mislukt:', err);
  }
}

module.exports = { stuurBetaalBevestigingMail };
