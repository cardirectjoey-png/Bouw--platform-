// Gedeelde HTML-opmaak voor de e-mails die de site verstuurt (via Resend, zie
// email.js). Donker thema in dezelfde kleuren als de rest van de site
// (dashboard.html, offerte.html): --bg #0b0f0d, --card #161c19, --gold
// #c9a45c, --text #f3efe7. Het logo (assets/logo-web.png) heeft een
// transparante achtergrond en kan dus rechtstreeks op het donkere vlak,
// zonder wit plaatje eronder.
//
// E-mailclients (vooral Outlook en de donkere modus van Apple Mail/
// Outlook.com) draaien kleuren van "lichte" HTML-mails nogal eens
// automatisch om, met een grauwe/foute uitstraling tot gevolg. Door de mail
// zelf al donker te ontwerpen (i.p.v. te vertrouwen op color-scheme-meta's
// die niet elke client even goed ondersteunt) blijft het resultaat overal
// consistent.

const { fontFamilyVoor, lightenHex } = require('./huisstijl');

// Valt terug op exact de historische hardcoded goudkleur (en bijpassende
// lichte glans-tint in de gradient) als een bedrijf nog geen eigen
// accentkleur heeft ingesteld (RJ Bouwgroep incluis) — zie accent_kleur op
// de bedrijven-tabel. Alleen bij een echt ingestelde, eigen accentkleur
// wordt de glans-tint berekend, zodat die altijd bij de gekozen kleur past
// (i.p.v. een losse gouden streep in bv. een blauwe balk).
const ACCENT_KLEUR_STANDAARD = '#c9a45c';
const ACCENT_KLEUR_GLANS_STANDAARD = '#e0bd77';

function resolveAccentKleur(accentKleur) {
  return /^#[0-9a-fA-F]{6}$/.test(accentKleur || '') ? accentKleur : ACCENT_KLEUR_STANDAARD;
}

function resolveAccentKleurGlans(accentKleur) {
  return /^#[0-9a-fA-F]{6}$/.test(accentKleur || '')
    ? lightenHex(accentKleur, 0.25)
    : ACCENT_KLEUR_GLANS_STANDAARD;
}

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// bedrijfsnaam/contactEmail/websiteUrl: van het bedrijf dat deze mail
// verstuurt (zie sessie.naam/contactEmail/websiteUrl via requireSession, of
// het eigen bedrijfsveld bij een publieke/sessieloze route) — geen van
// drieën is verplicht, zodat een bedrijf zonder (nog) ingevuld
// contactadres/website de mail nog steeds goed krijgt, alleen zonder die
// regel. logoUrl ontbreekt vaak (nieuw bedrijf zonder eigen logo): dan komt
// de bedrijfsnaam zelf, als tekst, in de kop te staan i.p.v. een
// <img>-tag.
function layout({ title, bodyHtml, logoUrl, bedrijfsnaam, contactEmail, websiteUrl, accentKleur, lettertype }) {
  const naam = bedrijfsnaam || 'Bouw Platform';
  const accent = resolveAccentKleur(accentKleur);
  const accentGlans = resolveAccentKleurGlans(accentKleur);
  const font = fontFamilyVoor(lettertype);
  const logoHtml = logoUrl
    ? `<img src="${esc(logoUrl)}" alt="${esc(naam)}" width="200" style="display:block;margin:0 auto;width:200px;max-width:70%;height:auto;">`
    : `<span style="display:block;color:#f3efe7;font-size:22px;font-weight:700;">${esc(naam)}</span>`;
  const footerParts = [esc(naam)];
  if (contactEmail) footerParts.push(esc(contactEmail));
  if (websiteUrl) footerParts.push(`<a href="${esc(websiteUrl)}" style="color:${accent};text-decoration:none;">${esc(websiteUrl.replace(/^https?:\/\//, ''))}</a>`);

  return `<!doctype html>
<html lang="nl">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="color-scheme" content="dark">
<meta name="supported-color-schemes" content="dark">
<title>${esc(title || naam)}</title>
</head>
<body style="margin:0;padding:0;background:#0b0f0d;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#0b0f0d" style="background:#0b0f0d;">
<tr><td align="center" style="padding:32px 12px;">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" bgcolor="#161c19" style="width:560px;max-width:100%;background:#161c19;border:1px solid #262e29;border-radius:16px;overflow:hidden;font-family:${font};">

<tr><td bgcolor="#161c19" style="background:#161c19;padding:34px 32px 26px;text-align:center;">
  ${logoHtml}
</td></tr>

<tr><td style="height:4px;line-height:4px;font-size:0;background:linear-gradient(90deg,${accent},${accentGlans},${accent});" bgcolor="${accent}">&nbsp;</td></tr>

<tr><td style="padding:32px 32px;color:#f3efe7;font-size:22px;line-height:1.7;">
${bodyHtml}
</td></tr>

<tr><td bgcolor="#12100c" style="background:#12100c;border-top:1px solid #262e29;padding:18px 32px;text-align:center;color:#9ba39d;font-size:25px;">
  ${footerParts.join(' &middot; ')}
</td></tr>

</table>
</td></tr>
</table>
</body>
</html>`;
}

// Zet platte tekst (alinea's gescheiden door een lege regel, zoals een
// AI-gegenereerde of handmatig getypte conceptmail) om in veilig geëscapete
// <p>-alinea's voor in de e-maillayout hierboven.
function paragraphsHtml(text) {
  return String(text || '')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`)
    .join('');
}

function button(text, url, accentKleur) {
  const accent = resolveAccentKleur(accentKleur);
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:26px auto 8px;">
  <tr><td bgcolor="${accent}" style="background:${accent};border-radius:999px;">
    <a href="${esc(url)}" style="display:inline-block;padding:14px 32px;color:#161005;font-weight:700;font-size:20px;text-decoration:none;">${esc(text)}</a>
  </td></tr>
</table>`;
}

// Afsluiting voor alle klant-mails, met de naam van het bedrijf dat de mail
// verstuurt.
function signature(bedrijfsnaam) {
  return (
    `<p style="margin-top:26px;color:#f3efe7;">Met vriendelijke groet,<br>` +
    `${esc(bedrijfsnaam || 'Bouw Platform')}</p>`
  );
}

// Logo-URL's in de bedrijven-tabel kunnen relatief zijn (zoals RJ
// Bouwgroep's '/assets/logo-web.png', dat op dit platform's eigen domein
// staat) of absoluut (een bedrijf dat ooit een eigen, extern gehost logo
// instelt) — een e-mail heeft altijd een absolute URL nodig, dus dit maakt
// daar in beide gevallen één van. Geeft null terug als er geen logo is.
function resolveLogoUrl(logoUrl, baseUrl) {
  if (!logoUrl) return null;
  return /^https?:\/\//i.test(logoUrl) ? logoUrl : `${baseUrl}${logoUrl}`;
}

module.exports = { esc, layout, button, signature, paragraphsHtml, resolveLogoUrl };
