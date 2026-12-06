// Kleine e-mailhelper via Resend (https://resend.com). Zolang RESEND_API_KEY
// en RESEND_FROM nog niet als environment variable in Vercel staan, wordt
// het versturen overgeslagen (met een duidelijke server-log) in plaats van
// de rest van de aanvraag te laten mislukken.
//
// RESEND_FROM moet exact de vorm "Naam <adres@domein.nl>" hebben, met een
// spatie tussen naam en adres en de scherpe haken erom — bv.
// "RJ Bouwgroep <info@rjbouwgroep.nl>". Zonder die opmaak (of met een
// underscore i.p.v. spatie) wordt de afzendernaam niet correct getoond.

// Reply-To-truc (branding per bedrijf, fase 2): zolang een bedrijf geen
// eigen geverifieerd verzenddomein heeft (zie het overlegdocument — dat
// vraagt SPF/DKIM-DNS-records en is een latere, optionele stap), blijft de
// e-mail technisch verstuurd vanaf het platform's eigen vaste, al
// geverifieerde adres (RESEND_FROM). Wat WEL meteen kan, zonder enige
// DNS-actie: de weergavenaam op de bedrijfsnaam zetten (zodat de
// e-mailclient van de klant "Bedrijfsnaam" toont i.p.v. "RJ Bouwgroep") en
// een Reply-To instellen op het eigen contact_email van het bedrijf (zodat
// een antwoord van de klant rechtstreeks bij het juiste bedrijf
// binnenkomt, niet bij het platform). Geeft het vaste RESEND_FROM-adres
// terug als fromName ontbreekt, of als RESEND_FROM niet de verwachte
// "Naam <adres>"-vorm heeft — dan verandert er dus niets.
function naarAfzender(fromName) {
  const from = process.env.RESEND_FROM;
  if (!fromName) return from;
  const match = /<([^>]+)>/.exec(from || '');
  return match ? `${fromName} <${match[1]}>` : from;
}

// attachments (optioneel): [{ filename, content }], met content als
// base64-tekst (bv. een PDF-buffer via buffer.toString('base64')) — exact
// het formaat dat de Resend-API verwacht. fromName/replyTo (optioneel): zie
// naarAfzender hierboven — van het bedrijf dat deze mail verstuurt.
async function sendEmail({ to, subject, html, attachments, fromName, replyTo }) {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM;

  if (!apiKey || !from) {
    console.warn('E-mail overgeslagen (RESEND_API_KEY/RESEND_FROM niet geconfigureerd):', subject, '->', to);
    return { skipped: true };
  }

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from: naarAfzender(fromName),
      to,
      subject,
      html,
      ...(replyTo ? { reply_to: replyTo } : {}),
      ...(attachments && attachments.length ? { attachments } : {})
    })
  });

  if (!res.ok) {
    const detail = await res.text();
    console.error('Resend-fout:', res.status, detail);
    return { skipped: false, ok: false, detail };
  }

  // Resend geeft het aangemaakte e-mail-id terug ({ id: "..." }) — nodig om
  // een latere bounce-/klacht-webhook (zie facturen.js) weer aan déze
  // specifieke verstuurde mail te kunnen koppelen.
  const data = await res.json().catch(() => null);
  return { skipped: false, ok: true, id: data && data.id };
}

module.exports = { sendEmail };
