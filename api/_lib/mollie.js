// Kleine helper rond de Mollie REST API (https://docs.mollie.com/reference/v2/payments-api)
// voor iDEAL-betalingen op facturen. Gebruikt de ingebouwde fetch (Node 18+,
// al elders in dit project gebruikt voor Resend, zie email.js) i.p.v. een
// aparte Mollie SDK, om geen extra dependency toe te voegen.
//
// Vereist MOLLIE_API_KEY (Vercel env var). Zolang die ontbreekt gooien beide
// functies een fout met code NO_API_KEY, zodat de aanroepende endpoint netjes
// kan afhandelen dat online betalen nog niet is ingesteld.

const MOLLIE_API_BASE = 'https://api.mollie.com/v2';

function apiKeyOrThrow() {
  // .trim() vangt een onzichtbare spatie of regeleinde op die makkelijk
  // meekomt bij het plakken van de key in Vercel — zonder trim geeft Mollie
  // dan de weinigzeggende "Invalid Authorization header" terug.
  const apiKey = (process.env.MOLLIE_API_KEY || '').trim();
  if (!apiKey) {
    const err = new Error('MOLLIE_API_KEY niet geconfigureerd');
    err.code = 'NO_API_KEY';
    throw err;
  }
  return apiKey;
}

async function createMolliePayment({ bedrag, omschrijving, redirectUrl, webhookUrl, metadata }) {
  const apiKey = apiKeyOrThrow();
  const res = await fetch(`${MOLLIE_API_BASE}/payments`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      amount: { currency: 'EUR', value: Number(bedrag).toFixed(2) },
      description: omschrijving,
      redirectUrl,
      webhookUrl,
      metadata,
      // Vast op iDEAL i.p.v. de klant tussen alle bij Mollie geactiveerde
      // methodes (bv. creditcard) te laten kiezen — past ook bij de tekst
      // "Betaal veilig online via iDEAL" op de factuurpagina zelf.
      method: 'ideal'
    })
  });
  const data = await res.json();
  if (!res.ok) {
    const err = new Error((data && data.detail) || 'Mollie-fout bij aanmaken betaling');
    err.mollie = data;
    throw err;
  }
  return data;
}

async function getMolliePayment(paymentId) {
  const apiKey = apiKeyOrThrow();
  const res = await fetch(`${MOLLIE_API_BASE}/payments/${encodeURIComponent(paymentId)}`, {
    headers: { Authorization: `Bearer ${apiKey}` }
  });
  const data = await res.json();
  if (!res.ok) {
    const err = new Error((data && data.detail) || 'Mollie-fout bij ophalen betaling');
    err.mollie = data;
    throw err;
  }
  return data;
}

module.exports = { createMolliePayment, getMolliePayment };
