// Gedeelde sessie-helpers voor de dashboard-API's. Wordt gebruikt door
// login.js (zet het cookie) en door de beveiligde endpoints (controleren
// het cookie). Bestanden/mappen die met een underscore beginnen worden door
// Vercel niet als eigen route uitgerold.
//
// Sinds het SaaS-platform-traject (fase 0, stap 3) is dit per bedrijf: elk
// bedrijf heeft een eigen wachtwoord (zie bedrijven.wachtwoord_hash,
// geverifieerd via pgcrypto in api/auth.js) en een eigen sessie_secret —
// een willekeurig, van het wachtwoord losstaand geheim waarmee sessie- en
// 2FA-cookies ondertekend worden. Een cookie draagt daarom altijd het
// bedrijf_id mee (zelf-beschrijvend: "van welk bedrijf is dit token"),
// zodat requireSession weet welk sessie_secret het moet gebruiken om de
// handtekening te controleren.

const crypto = require('crypto');
const { sql, ensureSchema } = require('./db');

function sign(value, secret) {
  return crypto.createHmac('sha256', secret).update(value).digest('hex');
}

// Sessiecookie: "<bedrijfId>.<verlooptOp>.<handtekening>".
function maakSessionToken(bedrijfId, sessieSecret, duurMs) {
  const exp = Date.now() + duurMs;
  return `${bedrijfId}.${exp}.${sign(`${bedrijfId}.${exp}`, sessieSecret)}`;
}

function leesSessionToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [bedrijfId, exp, sig] = parts;
  if (!bedrijfId || !exp || !sig || Date.now() > Number(exp)) return null;
  return { bedrijfId: Number(bedrijfId), exp: Number(exp), sig };
}

function klopt(a, b) {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

function verifieerSessionSignature(parsed, sessieSecret) {
  return klopt(parsed.sig, sign(`${parsed.bedrijfId}.${parsed.exp}`, sessieSecret));
}

function getCookie(req, name) {
  const header = req.headers.cookie || '';
  const found = header
    .split(';')
    .map((c) => c.trim())
    .find((c) => c.startsWith(name + '='));
  return found ? decodeURIComponent(found.slice(name.length + 1)) : null;
}

// Controleert de sessie op het request. Stuurt zelf een 401 als de sessie
// ongeldig is en geeft dan `null` terug, zodat de aanroeper meteen kan
// stoppen met `if (!(await requireSession(req, res))) return;`. Geeft bij
// een geldige sessie het bedrijf terug (bedrijfId/naam/slug/
// isPlatformbeheerder) — nodig voor het Platform-tabblad en, in een latere
// stap, om elke query op bedrijf_id te filteren.
async function requireSession(req, res) {
  const parsed = leesSessionToken(getCookie(req, 'dashboard_session'));
  if (!parsed) {
    res.status(401).json({ error: 'Niet ingelogd' });
    return null;
  }

  let bedrijf;
  try {
    await ensureSchema();
    const { rows } = await sql`
      SELECT id, naam, slug, sessie_secret, is_platformbeheerder, status,
        contact_email, logo_url, logo_url_email, website_url, accent_kleur, lettertype,
        adres, postcode, stad, kvk_nummer, btw_nummer, iban, voorwaarden_html
      FROM bedrijven WHERE id = ${parsed.bedrijfId}
    `;
    bedrijf = rows[0];
  } catch (err) {
    console.error('Ophalen bedrijf voor sessiecontrole mislukt:', err);
    res.status(500).json({ error: 'Server misconfigured' });
    return null;
  }

  if (!bedrijf || !bedrijf.sessie_secret || bedrijf.status !== 'actief' || !verifieerSessionSignature(parsed, bedrijf.sessie_secret)) {
    res.status(401).json({ error: 'Niet ingelogd' });
    return null;
  }

  return {
    bedrijfId: bedrijf.id,
    naam: bedrijf.naam,
    slug: bedrijf.slug,
    isPlatformbeheerder: bedrijf.is_platformbeheerder,
    contactEmail: bedrijf.contact_email,
    logoUrl: bedrijf.logo_url,
    logoUrlEmail: bedrijf.logo_url_email,
    websiteUrl: bedrijf.website_url,
    accentKleur: bedrijf.accent_kleur,
    lettertype: bedrijf.lettertype,
    adres: bedrijf.adres,
    postcode: bedrijf.postcode,
    stad: bedrijf.stad,
    kvkNummer: bedrijf.kvk_nummer,
    btwNummer: bedrijf.btw_nummer,
    iban: bedrijf.iban,
    voorwaardenHtml: bedrijf.voorwaarden_html
  };
}

module.exports = { sign, maakSessionToken, leesSessionToken, verifieerSessionSignature, klopt, getCookie, requireSession };
