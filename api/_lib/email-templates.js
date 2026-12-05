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

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function layout({ title, bodyHtml, logoUrl }) {
  return `<!doctype html>
<html lang="nl">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="color-scheme" content="dark">
<meta name="supported-color-schemes" content="dark">
<title>${esc(title || 'RJ Bouwgroep')}</title>
</head>
<body style="margin:0;padding:0;background:#0b0f0d;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#0b0f0d" style="background:#0b0f0d;">
<tr><td align="center" style="padding:32px 12px;">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" bgcolor="#161c19" style="width:560px;max-width:100%;background:#161c19;border:1px solid #262e29;border-radius:16px;overflow:hidden;font-family:Arial,Helvetica,sans-serif;">

<tr><td bgcolor="#161c19" style="background:#161c19;padding:34px 32px 26px;text-align:center;">
  <img src="${esc(logoUrl)}" alt="RJ Bouwgroep" width="200" style="display:block;margin:0 auto;width:200px;max-width:70%;height:auto;">
</td></tr>

<tr><td style="height:4px;line-height:4px;font-size:0;background:linear-gradient(90deg,#c9a45c,#e0bd77,#c9a45c);" bgcolor="#c9a45c">&nbsp;</td></tr>

<tr><td style="padding:32px 32px;color:#f3efe7;font-size:22px;line-height:1.7;">
${bodyHtml}
</td></tr>

<tr><td bgcolor="#12100c" style="background:#12100c;border-top:1px solid #262e29;padding:18px 32px;text-align:center;color:#9ba39d;font-size:25px;">
  RJ Bouwgroep &middot; info@rjbouwgroep.nl &middot; <a href="https://rjbouwgroep.nl" style="color:#c9a45c;text-decoration:none;">rjbouwgroep.nl</a>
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

function button(text, url) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:26px auto 8px;">
  <tr><td bgcolor="#c9a45c" style="background:#c9a45c;border-radius:999px;">
    <a href="${esc(url)}" style="display:inline-block;padding:14px 32px;color:#161005;font-weight:700;font-size:20px;text-decoration:none;">${esc(text)}</a>
  </td></tr>
</table>`;
}

// Vaste afsluiting voor alle klant-mails.
function signature() {
  return (
    `<p style="margin-top:26px;color:#f3efe7;">Met vriendelijke groet,<br>` +
    `Ronald en Joey Lasaroms<br>` +
    `RJ Bouwgroep</p>`
  );
}

module.exports = { esc, layout, button, signature, paragraphsHtml };
