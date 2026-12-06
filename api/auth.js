// Vercel serverless functie: dashboard-login en -logout samen in één bestand
// (i.p.v. losse login.js/logout.js) vanwege de limiet van 12 serverless
// functions op het Vercel Hobby-plan.
//
// Sinds het SaaS-platform-traject (fase 0, stap 3) is dit per bedrijf: elk
// bedrijf (zie de bedrijven-tabel) heeft een eigen wachtwoord en een eigen
// contact-e-mailadres voor de 2FA-code. Welk bedrijf, bepaalt ?bedrijf=
// (slug) in de URL — ontbreekt die (zoals bij het bestaande, ongewijzigde
// login.html/POST /api/auth), dan is dat 'rjbouwgroep': RJ Bouwgroep's
// eigen inloggen verandert hierdoor dus niet.
//
// Inloggen gaat in twee stappen (2FA):
// 1) POST { password } — bij een juist wachtwoord wordt een 6-cijferige
//    code gemaild naar het bedrijf zijn contact-e-mailadres en een
//    kortlevend, ondertekend "pending"-cookie gezet. Er is dan nog GEEN
//    sessie.
// 2) POST { code } — bij een juiste (nog geldige, niet te vaak foutief
//    geprobeerde) code wordt de echte sessie gestart, zoals voorheen.
// DELETE wist het session-cookie weer.
//
// Het wachtwoord van elk bedrijf staat gehasht (pgcrypto/bcrypt) in de
// database, nooit in platte tekst; hetzelfde geldt voor de 2FA-code.

const crypto = require('crypto');
const { put, del } = require('@vercel/blob');
const { sign, maakSessionToken, getCookie, klopt, requireSession } = require('./_lib/auth');
const { sql, ensureSchema } = require('./_lib/db');
const { sendEmail } = require('./_lib/email');
const { esc, layout, resolveLogoUrl } = require('./_lib/email-templates');
const { LETTERTYPE_OPTIES } = require('./_lib/huisstijl');
const { zetVoorwaardenOm, saniteerVoorwaardenHtml } = require('./_lib/voorwaarden-ai');

const SESSION_DURATION_MS = 1000 * 60 * 60 * 12; // 12 uur geldig
const TWEEDE_STAP_GELDIG_MS = 1000 * 60 * 10; // 10 minuten om de code in te vullen
const MAX_CODE_POGINGEN = 5;

// Ingebouwde brute-force-bescherming op het wachtwoord: na MAX_POGINGEN
// mislukte pogingen vanaf hetzelfde IP binnen VENSTER_MS moet er gewacht
// worden. Telt per IP (niet per bedrijf): wie met hetzelfde IP meerdere
// bedrijf-slugs probeert te raden, loopt alsnog tegen dezelfde limiet aan.
const VENSTER_MS = 15 * 60 * 1000; // 15 minuten
const MAX_POGINGEN = 5;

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

// Alleen a-z, 0-9 en - toegestaan: dit komt terug in de inlog-URL
// (?bedrijf=<slug>) van het nieuwe bedrijf, moet dus URL-vriendelijk zijn.
const SLUG_REGEX = /^[a-z0-9]+(-[a-z0-9]+)*$/;

function toBedrijfRecord(row) {
  return {
    id: String(row.id),
    naam: row.naam,
    slug: row.slug,
    status: row.status,
    contactEmail: row.contact_email,
    isPlatformbeheerder: row.is_platformbeheerder,
    aangemaaktOp: row.aangemaakt_op
  };
}

async function vindBedrijf(slug) {
  const { rows } = await sql`
    SELECT id, naam, slug, wachtwoord_hash, sessie_secret, contact_email, status, logo_url_email, website_url,
      accent_kleur, lettertype
    FROM bedrijven WHERE slug = ${slug}
  `;
  return rows[0] || null;
}

// Bouwt en verifieert het kortlevende "pending"-cookie tussen stap 1 en 2 —
// zelfde ondertekeningsprincipe als het echte sessie-cookie (zie
// maakSessionToken in _lib/auth.js), maar draagt ook het id van de
// bijbehorende login_2fa-rij mee i.p.v. alleen een verlooptijd.
function maakPendingToken(bedrijfId, loginId, exp, sessieSecret) {
  return `${bedrijfId}.${loginId}.${exp}.${sign(`${bedrijfId}.${loginId}.${exp}`, sessieSecret)}`;
}

function leesPendingToken(token, sessieSecret) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 4) return null;
  const [bedrijfId, loginId, exp, sig] = parts;
  if (!bedrijfId || !loginId || !exp || !sig || Date.now() > Number(exp)) return null;
  const expected = sign(`${bedrijfId}.${loginId}.${exp}`, sessieSecret);
  if (!klopt(sig, expected)) return null;
  return { bedrijfId: Number(bedrijfId), loginId: Number(loginId) };
}

function setSessionCookie(res, bedrijf) {
  const token = maakSessionToken(bedrijf.id, bedrijf.sessie_secret, SESSION_DURATION_MS);
  res.setHeader('Set-Cookie', [
    `dashboard_session=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${Math.floor(SESSION_DURATION_MS / 1000)}`,
    'dashboard_2fa_pending=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0'
  ]);
}

// Stap 1 geslaagd (wachtwoord klopt): maakt een nieuwe code aan, mailt die
// naar het contact-e-mailadres van dit bedrijf en zet het pending-cookie.
// Een eerder nog openstaande code (bv. van een vorige poging) wordt
// genegeerd — gewoon opnieuw het wachtwoord invullen stuurt altijd een
// verse code.
async function stuurTweedeStapCode(req, res, bedrijf, ip) {
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const codeHash = sign(code, bedrijf.sessie_secret);
  const verlooptOp = new Date(Date.now() + TWEEDE_STAP_GELDIG_MS);

  let id;
  try {
    await sql`DELETE FROM login_2fa WHERE verloopt_op < now()`;
    const { rows } = await sql`
      INSERT INTO login_2fa (ip, code_hash, verloopt_op) VALUES (${ip}, ${codeHash}, ${verlooptOp})
      RETURNING id
    `;
    id = rows[0].id;
  } catch (err) {
    console.error('Aanmaken inlogcode mislukt:', err);
    res.status(500).json({ error: 'Inloggen mislukt. Probeer het opnieuw.' });
    return;
  }

  const notificationEmail = bedrijf.contact_email || process.env.NOTIFICATION_EMAIL || 'info@rjbouwgroep.nl';
  const emailResult = await sendEmail({
    to: notificationEmail,
    subject: `Inlogcode voor het ${bedrijf.naam}-dashboard`,
    fromName: bedrijf.naam,
    html: layout({
      title: 'Inlogcode',
      bedrijfsnaam: bedrijf.naam,
      contactEmail: bedrijf.contact_email,
      websiteUrl: bedrijf.website_url,
      logoUrl: resolveLogoUrl(bedrijf.logo_url_email, getBaseUrl(req)),
      accentKleur: bedrijf.accent_kleur,
      lettertype: bedrijf.lettertype,
      bodyHtml:
        '<p>Er is zojuist met het juiste wachtwoord ingelogd op het dashboard. Vul onderstaande code in om het inloggen af te ronden:</p>' +
        '<p style="font-size:32px;font-weight:700;letter-spacing:6px;margin:24px 0;">' + esc(code) + '</p>' +
        '<p>Deze code is 10 minuten geldig. Heb jij dit zelf niet gedaan? Wijzig dan het wachtwoord.</p>'
    })
  });

  if (emailResult.skipped || emailResult.ok === false) {
    console.error('Versturen inlogcode mislukt:', emailResult.detail || 'e-mail niet geconfigureerd (RESEND_API_KEY/RESEND_FROM)');
    res.status(500).json({ error: 'Kon geen inlogcode versturen. Neem contact op met de beheerder.' });
    return;
  }

  res.setHeader(
    'Set-Cookie',
    `dashboard_2fa_pending=${maakPendingToken(bedrijf.id, id, Date.now() + TWEEDE_STAP_GELDIG_MS, bedrijf.sessie_secret)}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${Math.floor(TWEEDE_STAP_GELDIG_MS / 1000)}`
  );
  res.status(200).json({ ok: true, stap: 'code' });
}

// Stap 2: de ingevulde code tegen de opgeslagen (gehashte) code houden. Het
// pending-cookie zelf draagt het bedrijf_id, dus dat bedrijf wordt hier
// opnieuw opgehaald (i.p.v. meegegeven) om zeker te zijn van een actueel
// sessie_secret/status.
async function verifieerTweedeStapCode(req, res, code) {
  const ruwToken = getCookie(req, 'dashboard_2fa_pending');
  const parts = typeof ruwToken === 'string' ? ruwToken.split('.') : [];
  const bedrijfIdUitToken = parts.length === 4 ? Number(parts[0]) : null;

  let bedrijf = null;
  if (bedrijfIdUitToken) {
    try {
      const { rows } = await sql`
        SELECT id, naam, sessie_secret, contact_email, status
        FROM bedrijven WHERE id = ${bedrijfIdUitToken}
      `;
      bedrijf = rows[0] || null;
    } catch (err) {
      console.error('Ophalen bedrijf voor 2FA-verificatie mislukt:', err);
      res.status(500).json({ error: 'Inloggen mislukt. Probeer het opnieuw.' });
      return;
    }
  }

  const pending = bedrijf && bedrijf.status === 'actief'
    ? leesPendingToken(ruwToken, bedrijf.sessie_secret)
    : null;
  if (!pending) {
    res.status(401).json({ error: 'Je inlogpoging is verlopen. Vul opnieuw je wachtwoord in.' });
    return;
  }

  try {
    const { rows } = await sql`SELECT * FROM login_2fa WHERE id = ${pending.loginId}`;
    if (!rows.length || new Date(rows[0].verloopt_op).getTime() < Date.now()) {
      res.status(401).json({ error: 'Deze code is verlopen. Vul opnieuw je wachtwoord in.' });
      return;
    }
    const rij = rows[0];
    if (rij.pogingen >= MAX_CODE_POGINGEN) {
      res.status(429).json({ error: 'Te veel foute pogingen. Vul opnieuw je wachtwoord in voor een nieuwe code.' });
      return;
    }

    const ingevuld = typeof code === 'string' ? code.trim() : '';
    const submittedHash = sign(ingevuld, bedrijf.sessie_secret);
    const juist = klopt(submittedHash, rij.code_hash);

    if (!juist) {
      await sql`UPDATE login_2fa SET pogingen = pogingen + 1 WHERE id = ${rij.id}`;
      res.status(401).json({ error: 'Onjuiste code.' });
      return;
    }

    await sql`DELETE FROM login_2fa WHERE id = ${rij.id}`;
  } catch (err) {
    console.error('Verifiëren inlogcode mislukt:', err);
    res.status(500).json({ error: 'Inloggen mislukt. Probeer het opnieuw.' });
    return;
  }

  setSessionCookie(res, bedrijf);
  res.status(200).json({ ok: true });
}

// Platform-tabblad (fase 0, stap 4): alleen zichtbaar/bruikbaar voor het
// platformbeheerder-account (RJ Bouwgroep), zie isPlatformbeheerder op de
// sessie. Zit in dit bestand i.p.v. een eigen api/platform.js, vanwege de
// limiet van 12 serverless functions op het Vercel Hobby-plan — dit project
// zit daar al tegenaan.
async function handlePlatformBedrijven(req, res, sessie) {
  if (!sessie.isPlatformbeheerder) {
    res.status(403).json({ error: 'Niet toegestaan' });
    return;
  }
  try {
    await ensureSchema();
    const { rows } = await sql`
      SELECT id, naam, slug, status, contact_email, is_platformbeheerder, aangemaakt_op
      FROM bedrijven ORDER BY aangemaakt_op ASC
    `;
    res.status(200).json({ bedrijven: rows.map(toBedrijfRecord) });
  } catch (err) {
    console.error('Ophalen bedrijven (platform) mislukt:', err);
    res.status(502).json({ error: 'Ophalen mislukt', detail: String(err && err.message || err) });
  }
}

// Nieuw bedrijf aanmaken: wachtwoord_hash via pgcrypto (zelfde als bij het
// eigen wachtwoord van RJ Bouwgroep) en een eigen, willekeurige sessie_secret
// — precies dezelfde kolommen als de bestaande backfill-migratie in db.js,
// nu voor een echt nieuw bedrijf i.p.v. RJ Bouwgroep zelf.
async function handlePlatformNieuwBedrijf(req, res, sessie, invoer) {
  if (!sessie.isPlatformbeheerder) {
    res.status(403).json({ error: 'Niet toegestaan' });
    return;
  }

  const naam = typeof invoer.naam === 'string' ? invoer.naam.trim() : '';
  const slug = typeof invoer.slug === 'string' ? invoer.slug.trim().toLowerCase() : '';
  const contactEmail = typeof invoer.contactEmail === 'string' ? invoer.contactEmail.trim() : '';
  const wachtwoord = typeof invoer.wachtwoord === 'string' ? invoer.wachtwoord : '';

  if (!naam || !SLUG_REGEX.test(slug) || slug.length < 2 || slug.length > 40 || !contactEmail.includes('@') || wachtwoord.length < 8) {
    res.status(400).json({
      error: 'Vul een naam, een geldige slug (alleen a-z, 0-9 en -, 2 tot 40 tekens), een e-mailadres en een wachtwoord van minstens 8 tekens in.'
    });
    return;
  }

  try {
    await ensureSchema();

    const { rows: bestaand } = await sql`SELECT id FROM bedrijven WHERE slug = ${slug}`;
    if (bestaand.length) {
      res.status(409).json({ error: 'Deze slug is al in gebruik — kies een andere.' });
      return;
    }

    const { rows } = await sql`
      INSERT INTO bedrijven (naam, slug, contact_email, wachtwoord_hash, sessie_secret, status)
      VALUES (${naam}, ${slug}, ${contactEmail}, crypt(${wachtwoord}, gen_salt('bf')), encode(gen_random_bytes(32), 'hex'), 'actief')
      RETURNING id, naam, slug, status, contact_email, is_platformbeheerder, aangemaakt_op
    `;
    const nieuw = rows[0];

    // Welkomstmail met de inlog-URL — mislukt dit (bv. e-mail niet
    // geconfigureerd), dan is het bedrijf alsnog aangemaakt; de
    // platformbeheerder kan de inloggegevens dan nog zelf doorgeven.
    try {
      const loginUrl = `${getBaseUrl(req)}/login.html?bedrijf=${encodeURIComponent(slug)}`;
      await sendEmail({
        to: contactEmail,
        subject: `Welkom — toegang tot het ${naam}-dashboard`,
        html: layout({
          title: 'Welkom',
          bodyHtml:
            `<p>Er is een dashboard-account voor <strong>${esc(naam)}</strong> aangemaakt.</p>` +
            `<p>Inloggen kan via: <a href="${esc(loginUrl)}">${esc(loginUrl)}</a><br>Gebruik het wachtwoord dat bij het aanmaken is ingesteld.</p>`
        })
      });
    } catch (err) {
      console.error('Versturen welkomstmail (platform) mislukt:', err);
    }

    res.status(200).json({ bedrijf: toBedrijfRecord(nieuw) });
  } catch (err) {
    console.error('Aanmaken bedrijf (platform) mislukt:', err);
    res.status(502).json({ error: 'Aanmaken mislukt', detail: String(err && err.message || err) });
  }
}

// Status van een ander bedrijf wijzigen (actief/geblokkeerd) — géén harde
// delete: zie de toelichting bij bedrijf_id in db.js (nooit cascaderen vanaf
// bedrijven). Het platformbeheerder-account zelf kan hier nooit mee
// geraakt worden, anders kan de platformbeheerder zichzelf buitensluiten.
async function handlePlatformBedrijfStatus(req, res, sessie, bedrijfId, nieuweStatus) {
  if (!sessie.isPlatformbeheerder) {
    res.status(403).json({ error: 'Niet toegestaan' });
    return;
  }
  if (!['actief', 'geblokkeerd'].includes(nieuweStatus)) {
    res.status(400).json({ error: 'status moet "actief" of "geblokkeerd" zijn' });
    return;
  }
  try {
    await ensureSchema();
    const { rows } = await sql`
      UPDATE bedrijven SET status = ${nieuweStatus}
      WHERE id = ${bedrijfId} AND is_platformbeheerder = false
      RETURNING id, naam, slug, status, contact_email, is_platformbeheerder, aangemaakt_op
    `;
    if (!rows.length) {
      res.status(404).json({ error: 'Bedrijf niet gevonden (of dit is het platformbeheer-account zelf, dat kan niet geblokkeerd worden).' });
      return;
    }
    res.status(200).json({ bedrijf: toBedrijfRecord(rows[0]) });
  } catch (err) {
    console.error('Bijwerken status bedrijf (platform) mislukt:', err);
    res.status(502).json({ error: 'Bijwerken mislukt', detail: String(err && err.message || err) });
  }
}

// === Bedrijfsprofiel (self-service huisstijl, fase 0, stap 6) ===
// In tegenstelling tot de Platform-tab hierboven (alleen de platformbeheerder,
// over ANDERE bedrijven) is dit elk ingelogd bedrijf over zijn EIGEN profiel —
// vandaar geen isPlatformbeheerder-check, alleen requireSession.

async function handleBedrijfsprofielOphalen(req, res, sessie) {
  try {
    await ensureSchema();
    const { rows } = await sql`
      SELECT naam, slug, contact_email, website_url, accent_kleur, lettertype, logo_url, logo_url_email,
        adres, postcode, stad, kvk_nummer, btw_nummer, iban,
        voorwaarden_html, voorwaarden_concept_html, voorwaarden_bestand_url
      FROM bedrijven WHERE id = ${sessie.bedrijfId}
    `;
    const bedrijf = rows[0];
    if (!bedrijf) {
      res.status(404).json({ error: 'Bedrijf niet gevonden' });
      return;
    }
    res.status(200).json({
      profiel: {
        naam: bedrijf.naam,
        slug: bedrijf.slug,
        contactEmail: bedrijf.contact_email,
        websiteUrl: bedrijf.website_url,
        accentKleur: bedrijf.accent_kleur,
        lettertype: bedrijf.lettertype,
        logoUrl: bedrijf.logo_url,
        logoUrlEmail: bedrijf.logo_url_email,
        adres: bedrijf.adres,
        postcode: bedrijf.postcode,
        stad: bedrijf.stad,
        kvkNummer: bedrijf.kvk_nummer,
        btwNummer: bedrijf.btw_nummer,
        iban: bedrijf.iban,
        // De HTML zelf (kan lang zijn) hoeft de client niet standaard te
        // downloaden — alleen of er iets staat, voor de statusweergave in
        // het dashboard. De concept-HTML (nog niet gepubliceerd) wel in
        // volle vorm teruggeven, want die moet juist bekeken/goedgekeurd
        // worden.
        heeftVoorwaarden: !!bedrijf.voorwaarden_html,
        voorwaardenConceptHtml: bedrijf.voorwaarden_concept_html,
        heeftVoorwaardenBestand: !!bedrijf.voorwaarden_bestand_url
      },
      lettertypeOpties: Object.entries(LETTERTYPE_OPTIES).map(([sleutel, optie]) => ({ sleutel, label: optie.label }))
    });
  } catch (err) {
    console.error('Ophalen bedrijfsprofiel mislukt:', err);
    res.status(502).json({ error: 'Ophalen mislukt', detail: String(err && err.message || err) });
  }
}

// contactEmail is verplicht (al verplicht bij het aanmaken van een bedrijf,
// zie handlePlatformNieuwBedrijf); de rest is optioneel — een lege waarde
// wist het veld (terug naar de ingebouwde standaard waar van toepassing,
// zie email-templates.js/offerte-template.js/factuur-template.js). kvk/btw/
// iban krijgen bewust geen strenge opmaakcontrole (internationale/afwijkende
// formaten bestaan) — kvkNummer is wel 8 cijfers, het standaard NL-formaat.
async function handleBedrijfsprofielUpdate(req, res, sessie, invoer) {
  const contactEmail = typeof invoer.contactEmail === 'string' ? invoer.contactEmail.trim() : '';
  const websiteUrl = typeof invoer.websiteUrl === 'string' ? invoer.websiteUrl.trim() : '';
  const accentKleur = typeof invoer.accentKleur === 'string' ? invoer.accentKleur.trim() : '';
  const lettertype = typeof invoer.lettertype === 'string' ? invoer.lettertype.trim() : '';
  const adres = typeof invoer.adres === 'string' ? invoer.adres.trim().slice(0, 200) : '';
  const postcode = typeof invoer.postcode === 'string' ? invoer.postcode.trim().slice(0, 20) : '';
  const stad = typeof invoer.stad === 'string' ? invoer.stad.trim().slice(0, 100) : '';
  const kvkNummer = typeof invoer.kvkNummer === 'string' ? invoer.kvkNummer.trim() : '';
  const btwNummer = typeof invoer.btwNummer === 'string' ? invoer.btwNummer.trim().slice(0, 30) : '';
  const iban = typeof invoer.iban === 'string' ? invoer.iban.trim().toUpperCase().slice(0, 34) : '';

  if (!contactEmail.includes('@')) {
    res.status(400).json({ error: 'Vul een geldig contact-e-mailadres in.' });
    return;
  }
  if (websiteUrl && !/^https?:\/\//i.test(websiteUrl)) {
    res.status(400).json({ error: 'Website-URL moet beginnen met http:// of https://' });
    return;
  }
  if (accentKleur && !/^#[0-9a-fA-F]{6}$/.test(accentKleur)) {
    res.status(400).json({ error: 'Accentkleur moet een geldige hexcode zijn, bv. #c9a45c' });
    return;
  }
  if (lettertype && !LETTERTYPE_OPTIES[lettertype]) {
    res.status(400).json({ error: 'Onbekend lettertype' });
    return;
  }
  if (kvkNummer && !/^\d{8}$/.test(kvkNummer)) {
    res.status(400).json({ error: 'KvK-nummer moet uit 8 cijfers bestaan' });
    return;
  }
  if (iban && !/^[A-Z0-9 ]{10,34}$/.test(iban)) {
    res.status(400).json({ error: 'IBAN ziet er niet geldig uit' });
    return;
  }

  try {
    await ensureSchema();
    const { rows } = await sql`
      UPDATE bedrijven SET
        contact_email = ${contactEmail},
        website_url = ${websiteUrl || null},
        accent_kleur = ${accentKleur || null},
        lettertype = ${lettertype || null},
        adres = ${adres || null},
        postcode = ${postcode || null},
        stad = ${stad || null},
        kvk_nummer = ${kvkNummer || null},
        btw_nummer = ${btwNummer || null},
        iban = ${iban || null}
      WHERE id = ${sessie.bedrijfId}
      RETURNING contact_email, website_url, accent_kleur, lettertype, adres, postcode, stad, kvk_nummer, btw_nummer, iban
    `;
    const bedrijf = rows[0];
    res.status(200).json({
      ok: true,
      profiel: {
        contactEmail: bedrijf.contact_email,
        websiteUrl: bedrijf.website_url,
        accentKleur: bedrijf.accent_kleur,
        lettertype: bedrijf.lettertype,
        adres: bedrijf.adres,
        postcode: bedrijf.postcode,
        stad: bedrijf.stad,
        kvkNummer: bedrijf.kvk_nummer,
        btwNummer: bedrijf.btw_nummer,
        iban: bedrijf.iban
      }
    });
  } catch (err) {
    console.error('Bijwerken bedrijfsprofiel mislukt:', err);
    res.status(502).json({ error: 'Bijwerken mislukt', detail: String(err && err.message || err) });
  }
}

// Een eigen geüploade blob staat altijd op het publieke Vercel Blob-domein;
// RJ Bouwgroep's eigen (relatieve) /assets/-paden mogen nooit per ongeluk
// als blob behandeld en "verwijderd" worden.
function isEigenBlobUrl(url) {
  return typeof url === 'string' && /^https:\/\/[a-z0-9-]+\.public\.blob\.vercel-storage\.com\//i.test(url);
}

// Logo uploaden (variant 'pdf' → logo_url, variant 'email' → logo_url_email)
// of verwijderen (geen data meegegeven). Max 2MB, zelfde data-URL-aanpak als
// documenten.js. Slaat altijd op met access:'public' — in tegenstelling tot
// de klant-/inkoopdocumenten (access:'private') moet een logo rechtstreeks
// als <img src> bruikbaar zijn in e-mails aan derden en in de PDF-render.
async function handleBedrijfsprofielLogo(req, res, sessie, invoer) {
  if (invoer.variant !== 'pdf' && invoer.variant !== 'email') {
    res.status(400).json({ error: 'variant moet "pdf" of "email" zijn' });
    return;
  }
  const variant = invoer.variant;

  try {
    await ensureSchema();
    const { rows } = await sql`SELECT logo_url, logo_url_email FROM bedrijven WHERE id = ${sessie.bedrijfId}`;
    const huidige = rows[0];
    if (!huidige) {
      res.status(404).json({ error: 'Bedrijf niet gevonden' });
      return;
    }
    const huidigeUrl = variant === 'email' ? huidige.logo_url_email : huidige.logo_url;

    const base64data = typeof invoer.data === 'string' ? invoer.data : '';
    if (!base64data) {
      if (isEigenBlobUrl(huidigeUrl)) {
        await del(huidigeUrl).catch((err) => console.error('Verwijderen logo-blob mislukt:', err));
      }
      if (variant === 'email') {
        await sql`UPDATE bedrijven SET logo_url_email = NULL WHERE id = ${sessie.bedrijfId}`;
      } else {
        await sql`UPDATE bedrijven SET logo_url = NULL WHERE id = ${sessie.bedrijfId}`;
      }
      res.status(200).json({ ok: true, logoUrl: null });
      return;
    }

    const commaIdx = base64data.indexOf(',');
    const rawBase64 = base64data.slice(0, 30).includes(';base64') && commaIdx !== -1
      ? base64data.slice(commaIdx + 1)
      : base64data;

    let buffer;
    try {
      buffer = Buffer.from(rawBase64, 'base64');
    } catch (err) {
      res.status(400).json({ error: 'Ongeldige bestandsdata' });
      return;
    }
    if (buffer.length > 2 * 1024 * 1024) {
      res.status(400).json({ error: 'Logo is te groot (max 2MB)' });
      return;
    }

    const bestandsnaam = typeof invoer.bestandsnaam === 'string' && invoer.bestandsnaam.trim()
      ? invoer.bestandsnaam.trim()
      : 'logo.png';
    const blob = await put(`bedrijfsprofiel/${sessie.bedrijfId}/${variant}-${Date.now()}-${bestandsnaam}`, buffer, {
      access: 'public',
      addRandomSuffix: true
    });

    if (variant === 'email') {
      await sql`UPDATE bedrijven SET logo_url_email = ${blob.url} WHERE id = ${sessie.bedrijfId}`;
    } else {
      await sql`UPDATE bedrijven SET logo_url = ${blob.url} WHERE id = ${sessie.bedrijfId}`;
    }

    if (isEigenBlobUrl(huidigeUrl) && huidigeUrl !== blob.url) {
      await del(huidigeUrl).catch((err) => console.error('Verwijderen oude logo-blob mislukt:', err));
    }

    res.status(200).json({ ok: true, logoUrl: blob.url });
  } catch (err) {
    console.error('Uploaden bedrijfsprofiel-logo mislukt:', err);
    res.status(502).json({ error: 'Uploaden mislukt', detail: String(err && err.message || err) });
  }
}

// Algemene voorwaarden uploaden (fase 0 stap 8): het originele bestand gaat
// als terugval altijd (private) naar Vercel Blob, en wordt daarna meteen
// door AI omgezet naar HTML — maar dat resultaat komt NOOIT direct live:
// het landt in voorwaarden_concept_html, waar de gebruiker 'm eerst moet
// bekijken en goedkeuren (zie handleBedrijfsprofielVoorwaardenActie
// hieronder). access:'private', in tegenstelling tot het logo: dit bestand
// wordt nergens rechtstreeks als <img>/link getoond, puur bewaard als
// terugval.
async function handleBedrijfsprofielVoorwaarden(req, res, sessie, invoer) {
  const base64data = typeof invoer.data === 'string' ? invoer.data : '';
  if (!base64data) {
    res.status(400).json({ error: 'data is verplicht' });
    return;
  }

  const commaIdx = base64data.indexOf(',');
  const headerDeel = commaIdx !== -1 ? base64data.slice(0, commaIdx) : '';
  const mediaTypeMatch = /^data:([^;]+);base64$/.exec(headerDeel);
  const mediaType = mediaTypeMatch ? mediaTypeMatch[1] : 'application/pdf';
  const rawBase64 = commaIdx !== -1 ? base64data.slice(commaIdx + 1) : base64data;

  let buffer;
  try {
    buffer = Buffer.from(rawBase64, 'base64');
  } catch (err) {
    res.status(400).json({ error: 'Ongeldige bestandsdata' });
    return;
  }
  if (buffer.length > 3 * 1024 * 1024) {
    res.status(400).json({ error: 'Bestand is te groot (max 3MB)' });
    return;
  }

  let gegevens;
  try {
    gegevens = await zetVoorwaardenOm({ base64Data: rawBase64, mediaType });
  } catch (err) {
    if (err.code === 'NO_API_KEY') {
      res.status(500).json({ error: 'AI-conversie is niet geconfigureerd (ANTHROPIC_API_KEY ontbreekt)' });
      return;
    }
    console.error('Omzetten algemene voorwaarden mislukt:', err);
    res.status(502).json({ error: 'Omzetten mislukt', detail: String(err && err.message || err) });
    return;
  }

  if (!gegevens.isVoorwaarden || !gegevens.html) {
    res.status(400).json({ error: gegevens.opmerking || 'Dit bestand lijkt geen algemene voorwaarden te bevatten.' });
    return;
  }

  const conceptHtml = saniteerVoorwaardenHtml(gegevens.html);

  try {
    await ensureSchema();

    const bestandsnaam = typeof invoer.bestandsnaam === 'string' && invoer.bestandsnaam.trim()
      ? invoer.bestandsnaam.trim()
      : 'voorwaarden.pdf';
    const blob = await put(`bedrijfsprofiel/${sessie.bedrijfId}/voorwaarden-${Date.now()}-${bestandsnaam}`, buffer, {
      access: 'private',
      addRandomSuffix: true
    });

    await sql`
      UPDATE bedrijven SET voorwaarden_concept_html = ${conceptHtml}, voorwaarden_bestand_url = ${blob.url}
      WHERE id = ${sessie.bedrijfId}
    `;

    res.status(200).json({ ok: true, conceptHtml, opmerking: gegevens.opmerking || null });
  } catch (err) {
    console.error('Opslaan omgezette voorwaarden mislukt:', err);
    res.status(502).json({ error: 'Opslaan mislukt', detail: String(err && err.message || err) });
  }
}

// Concept goedkeuren (live zetten in voorwaarden_html) of verwerpen (alleen
// het concept wissen — een eerder gepubliceerde live versie, indien die er
// is, blijft gewoon staan totdat een nieuwe conversie goedgekeurd wordt).
async function handleBedrijfsprofielVoorwaardenActie(req, res, sessie, actie) {
  if (actie !== 'publiceren' && actie !== 'verwerpen') {
    res.status(400).json({ error: 'actie moet "publiceren" of "verwerpen" zijn' });
    return;
  }

  try {
    await ensureSchema();
    if (actie === 'publiceren') {
      const { rows } = await sql`
        UPDATE bedrijven SET voorwaarden_html = voorwaarden_concept_html, voorwaarden_concept_html = NULL
        WHERE id = ${sessie.bedrijfId} AND voorwaarden_concept_html IS NOT NULL
        RETURNING voorwaarden_html
      `;
      if (!rows.length) {
        res.status(400).json({ error: 'Er staat geen concept klaar om te publiceren.' });
        return;
      }
      res.status(200).json({ ok: true, voorwaardenHtml: rows[0].voorwaarden_html });
    } else {
      await sql`UPDATE bedrijven SET voorwaarden_concept_html = NULL WHERE id = ${sessie.bedrijfId}`;
      res.status(200).json({ ok: true });
    }
  } catch (err) {
    console.error('Verwerken voorwaarden-actie mislukt:', err);
    res.status(502).json({ error: 'Verwerken mislukt', detail: String(err && err.message || err) });
  }
}

module.exports = async function handler(req, res) {
  if (req.method === 'DELETE') {
    res.setHeader(
      'Set-Cookie',
      [
        'dashboard_session=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0',
        'dashboard_2fa_pending=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0'
      ]
    );
    res.status(200).json({ ok: true });
    return;
  }

  // "Wie ben ik" (elk ingelogd bedrijf) en het Platform-tabblad (alleen de
  // platformbeheerder) — allebei vereisen een geldige sessie, in
  // tegenstelling tot de inlogstappen onder POST hieronder.
  if (req.method === 'GET') {
    const sessie = await requireSession(req, res);
    if (!sessie) return;

    if (req.query.platformBedrijven === '1') {
      await handlePlatformBedrijven(req, res, sessie);
      return;
    }

    if (req.query.profiel === '1') {
      await handleBedrijfsprofielOphalen(req, res, sessie);
      return;
    }

    res.status(200).json({ naam: sessie.naam, slug: sessie.slug, isPlatformbeheerder: sessie.isPlatformbeheerder });
    return;
  }

  if (req.method === 'PATCH') {
    const sessie = await requireSession(req, res);
    if (!sessie) return;

    const body = req.body || {};

    if (body.profielUpdate && typeof body.profielUpdate === 'object') {
      await handleBedrijfsprofielUpdate(req, res, sessie, body.profielUpdate);
      return;
    }

    if (typeof body.profielVoorwaardenActie === 'string') {
      await handleBedrijfsprofielVoorwaardenActie(req, res, sessie, body.profielVoorwaardenActie);
      return;
    }

    const bedrijfId = parseInt(body.platformBedrijfId, 10);
    if (!bedrijfId) {
      res.status(400).json({ error: 'platformBedrijfId is verplicht' });
      return;
    }
    await handlePlatformBedrijfStatus(req, res, sessie, bedrijfId, body.status);
    return;
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST, PATCH, DELETE');
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  try {
    await ensureSchema();
  } catch (err) {
    // Niet meteen stoppen: bij stap 1 (wachtwoord) vangt de bedrijf-opzoek-
    // en rate-limit-check hieronder dit zelf af; bij stap 2 (code) loopt
    // een onbereikbare database alsnog vast op de eigen sql-aanroep daar,
    // die dat netjes afvangt met een duidelijke foutmelding.
    console.error('Database niet bereikbaar (login):', err);
  }

  const body = req.body || {};

  // Platform: nieuw bedrijf aanmaken — vereist een sessie van de
  // platformbeheerder, dus dit staat vóór de inlogstappen hieronder (die
  // juist GEEN sessie hebben of nodig hebben).
  if (body.platformNieuwBedrijf && typeof body.platformNieuwBedrijf === 'object') {
    const sessie = await requireSession(req, res);
    if (!sessie) return;
    await handlePlatformNieuwBedrijf(req, res, sessie, body.platformNieuwBedrijf);
    return;
  }

  // Bedrijfsprofiel: eigen logo uploaden/verwijderen — ook dit vereist een
  // sessie, en staat om dezelfde reden vóór de (sessieloze) inlogstappen.
  if (body.profielLogo && typeof body.profielLogo === 'object') {
    const sessie = await requireSession(req, res);
    if (!sessie) return;
    await handleBedrijfsprofielLogo(req, res, sessie, body.profielLogo);
    return;
  }

  // Bedrijfsprofiel: algemene voorwaarden uploaden/omzetten — zelfde reden
  // vóór de inlogstappen.
  if (body.profielVoorwaarden && typeof body.profielVoorwaarden === 'object') {
    const sessie = await requireSession(req, res);
    if (!sessie) return;
    await handleBedrijfsprofielVoorwaarden(req, res, sessie, body.profielVoorwaarden);
    return;
  }

  const ip = getClientIp(req);

  // Stap 2: er wordt een code ingevuld (i.p.v. een wachtwoord) — het
  // bedrijf zit al in het pending-cookie, hoeft hier niet opnieuw via de
  // bedrijf-queryparam bepaald te worden.
  if (typeof body.code === 'string') {
    await verifieerTweedeStapCode(req, res, body.code);
    return;
  }

  // Stap 1: welk bedrijf, en klopt het wachtwoord. ?bedrijf= ontbreekt bij
  // het bestaande, ongewijzigde login.html → 'rjbouwgroep', zodat RJ
  // Bouwgroep's eigen inloggen hierdoor niet verandert.
  const slug = typeof req.query.bedrijf === 'string' && req.query.bedrijf.trim() ? req.query.bedrijf.trim() : 'rjbouwgroep';
  let bedrijf;
  try {
    bedrijf = await vindBedrijf(slug);
  } catch (err) {
    console.error('Opzoeken bedrijf bij inloggen mislukt:', err);
    res.status(500).json({ error: 'Inloggen mislukt. Probeer het opnieuw.' });
    return;
  }
  if (!bedrijf || bedrijf.status !== 'actief' || !bedrijf.wachtwoord_hash || !bedrijf.sessie_secret) {
    res.status(401).json({ error: 'Onjuist wachtwoord' });
    return;
  }

  // Rate-limiting, met dezelfde bestaande aanpak (per IP, niet per bedrijf).
  let rateLimitActief = false;
  try {
    const vensterStart = new Date(Date.now() - VENSTER_MS);
    const { rows } = await sql`
      SELECT COUNT(*) AS aantal FROM login_pogingen WHERE ip = ${ip} AND op > ${vensterStart}
    `;
    rateLimitActief = true;
    if (Number(rows[0].aantal) >= MAX_POGINGEN) {
      res.status(429).json({ error: 'Te veel mislukte inlogpogingen. Probeer het over 15 minuten opnieuw.' });
      return;
    }
  } catch (err) {
    // Geen database beschikbaar: rate-limiting overslaan i.p.v. inloggen
    // helemaal te blokkeren — dit is een extra beveiligingslaag, niet de
    // enige.
    console.error('Rate-limit-check mislukt (login gaat door zonder limiet):', err);
  }

  const submitted = typeof body.password === 'string' ? body.password : '';
  let match = false;
  try {
    const { rows } = await sql`
      SELECT id FROM bedrijven WHERE id = ${bedrijf.id} AND wachtwoord_hash = crypt(${submitted}, wachtwoord_hash)
    `;
    match = rows.length > 0;
  } catch (err) {
    console.error('Wachtwoordcontrole mislukt:', err);
    res.status(500).json({ error: 'Inloggen mislukt. Probeer het opnieuw.' });
    return;
  }

  if (!match) {
    if (rateLimitActief) {
      try {
        await sql`INSERT INTO login_pogingen (ip) VALUES (${ip})`;
        // Meteen ook oude pogingen opruimen zodat de tabel niet blijft groeien.
        await sql`DELETE FROM login_pogingen WHERE op < now() - interval '1 day'`;
      } catch (err) {
        console.error('Vastleggen mislukte inlogpoging mislukt:', err);
      }
    }
    res.status(401).json({ error: 'Onjuist wachtwoord' });
    return;
  }

  if (rateLimitActief) {
    try {
      await sql`DELETE FROM login_pogingen WHERE ip = ${ip}`;
    } catch (err) {
      console.error('Opruimen inlogpogingen na succesvol inloggen mislukt:', err);
    }
  }

  // 2FA staat standaard aan (de beheer-inbox ontvangt weer mail — het
  // eerdere TransIP-probleem is opgelost). Noodgreep voor een volgende keer
  // dat de inbox geen mail ontvangt: zet DASHBOARD_SKIP_2FA op '1' in Vercel
  // om 2FA tijdelijk over te slaan. Wachtwoord blijft altijd verplicht.
  // (Geldt nog voor alle bedrijven gelijk — per-bedrijf instelbaar maken
  // kan een latere stap zijn, zodra dat ergens echt nodig blijkt.)
  if (process.env.DASHBOARD_SKIP_2FA === '1') {
    setSessionCookie(res, bedrijf);
    res.status(200).json({ ok: true });
    return;
  }

  await stuurTweedeStapCode(req, res, bedrijf, ip);
};
