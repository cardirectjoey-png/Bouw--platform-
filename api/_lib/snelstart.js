// Kleine helper rond de Snelstart B2B-API (https://b2bapi-developer.snelstart.nl/)
// om een verkoop- of inkoopfactuur handmatig (nooit automatisch — dat gebeurt
// alleen als iemand in het "Boekhouding"-tabblad op "Versturen" klikt) door
// te zetten naar de boekhouding. Zelfde fetch/geen-SDK-aanpak als mollie.js.
//
// Rola Timmerwerken en JL Allround Timmerwerken zijn twee aparte Snelstart-
// dossiers, dus elk bedrijf heeft zijn eigen koppeling nodig: een
// abonnementssleutel (Developer Portal) én een maatwerksleutel (in Snelstart
// zelf onder Koppelingen > Maatwerk aan te maken, per dossier). Vercel env
// vars per bedrijf:
//   SNELSTART_JL_SUBSCRIPTION_KEY / SNELSTART_JL_MAATWERKSLEUTEL
//   SNELSTART_ROLA_SUBSCRIPTION_KEY / SNELSTART_ROLA_MAATWERKSLEUTEL
// Zolang die voor een bedrijf ontbreken, gooit dit bestand een fout met code
// NO_CREDENTIALS — de aanroepende route (facturen.js/documenten.js) vangt
// die op, zet de factuur terug naar 'mislukt' (nooit 'verstuurd') en toont de
// melding in het dashboard, dus er kan nooit stilzwijgend iets fout geboekt
// worden.
//
// LET OP — nog te verifiëren zodra er echte API-toegang is: het exacte
// veldschema van /v2/verkoopboekingen en /v2/inkoopboekingen (en het
// token-endpoint) kon vanuit deze omgeving niet bij het Developer Portal
// opgehaald worden (die staat achter een registratie + is hier netwerk-
// technisch niet bereikbaar). De structuur hieronder is gebaseerd op het wél
// gedocumenteerde patroon (bankboekingen: boekstuk/datum/omschrijving +
// boekingsregels) en moet gecontroleerd worden tegen de live Swagger op
// https://b2bapi-developer.snelstart.nl/ voordat dit écht in gebruik gaat —
// bij een verkeerd veld wijst Snelstart de aanvraag gewoon af (400), dat
// eindigt hier als een 'mislukt'-status met foutmelding, nooit als een
// (foutieve) boeking.

const SNELSTART_TOKEN_URL = process.env.SNELSTART_TOKEN_URL || 'https://b2bapi.snelstart.nl/v2/token';
const SNELSTART_API_BASE = process.env.SNELSTART_API_BASE || 'https://b2bapi.snelstart.nl/v2';

function credentialsVoor(factuurpartij) {
  const prefix = factuurpartij === 'jl' ? 'SNELSTART_JL_' : factuurpartij === 'rola' ? 'SNELSTART_ROLA_' : null;
  if (!prefix) {
    const err = new Error('Onbekende factuurpartij: ' + factuurpartij);
    err.code = 'ONBEKENDE_FACTUURPARTIJ';
    throw err;
  }
  const subscriptionKey = (process.env[prefix + 'SUBSCRIPTION_KEY'] || '').trim();
  const maatwerksleutel = (process.env[prefix + 'MAATWERKSLEUTEL'] || '').trim();
  if (!subscriptionKey || !maatwerksleutel) {
    const err = new Error('Snelstart-koppeling voor ' + factuurpartij + ' is nog niet ingesteld (ontbrekende env vars).');
    err.code = 'NO_CREDENTIALS';
    throw err;
  }
  return { subscriptionKey, maatwerksleutel };
}

// Toegangstokens zijn kortlevend (typisch ~1 uur) en per bedrijf verschillend
// — in-memory cache per serverless-instance is voldoende (net als
// schemaReady in db.js): een koude start vraagt gewoon een nieuw token op.
const tokenCache = new Map();

async function getToegangstoken(factuurpartij) {
  const cached = tokenCache.get(factuurpartij);
  if (cached && cached.verlooptOp > Date.now() + 30000) return cached.token;

  const { subscriptionKey, maatwerksleutel } = credentialsVoor(factuurpartij);
  const res = await fetch(SNELSTART_TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Ocp-Apim-Subscription-Key': subscriptionKey
    },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: maatwerksleutel })
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data || !data.access_token) {
    const err = new Error('Snelstart-inloggen mislukt voor ' + factuurpartij + (data && data.error_description ? ': ' + data.error_description : ''));
    err.code = 'TOKEN_MISLUKT';
    err.snelstart = data;
    throw err;
  }
  const token = data.access_token;
  const levensduurMs = (Number(data.expires_in) || 3600) * 1000;
  tokenCache.set(factuurpartij, { token, verlooptOp: Date.now() + levensduurMs });
  return token;
}

async function snelstartRequest(factuurpartij, path, body) {
  const { subscriptionKey } = credentialsVoor(factuurpartij);
  const token = await getToegangstoken(factuurpartij);
  const res = await fetch(SNELSTART_API_BASE + path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + token,
      'Ocp-Apim-Subscription-Key': subscriptionKey
    },
    body: JSON.stringify(body)
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const detail = (data && (data.title || data.error_description || data.message)) || res.statusText;
    const err = new Error('Snelstart wees de boeking af: ' + detail);
    err.code = 'SNELSTART_AFGEWEZEN';
    err.status = res.status;
    err.snelstart = data;
    throw err;
  }
  return data;
}

// Btw-code: Snelstart werkt met eigen btw-codes i.p.v. kale percentages —
// welke code bij welk percentage/soort hoort verschilt mogelijk per dossier,
// dit is de meest gebruikelijke indeling (Nederlandse btw-aangifte-codes) en
// moet net als de rest hierboven bevestigd worden tegen het echte rekeningschema.
function btwCodeVoor(btwSoort, btwPercentage) {
  if (btwSoort === 'verlegd') return 'BTW_VERL';
  if (btwSoort === 'geen' || Number(btwPercentage) === 0) return 'BTW_0';
  if (Number(btwPercentage) === 9) return 'BTW_L_L';
  return 'BTW_H_L';
}

// factuur: record uit facturen.js (toRecord) aangevuld met klantnaam,
// factuurpartij, adres/postcode/stad/email van de klant (zie de JOIN in de
// aanroepende route) en het omzet-grootboeknummer (8001 Rola / 8002 JL, zie
// grootboekrekeningen.js).
async function verstuurVerkoopfactuurNaarSnelstart(factuur, omzetGrootboeknummer) {
  const body = {
    boekstuk: factuur.factuurNummer,
    datum: factuur.datumFactuur,
    omschrijving: factuur.omschrijving || ('Factuur ' + factuur.factuurNummer),
    relatie: {
      naam: factuur.klantnaam,
      adres: factuur.klantAdres || undefined,
      postcode: factuur.klantPostcode || undefined,
      plaats: factuur.klantStad || undefined,
      email: factuur.klantEmail || undefined
    },
    boekingsregels: [
      {
        grootboekRekening: omzetGrootboeknummer,
        omschrijving: factuur.omschrijving || ('Factuur ' + factuur.factuurNummer),
        bedrag: Number(factuur.bedragExcl),
        btwCode: btwCodeVoor('normaal', factuur.btwBedrag > 0 ? 21 : 0)
      }
    ]
  };
  const resultaat = await snelstartRequest(factuur.factuurpartij, '/verkoopboekingen', body);
  return { boekstukId: (resultaat && (resultaat.id || resultaat.boekstukId)) || null };
}

// inkoop: record uit documenten.js (toInkoopRecord) — grootboeknummer en
// btwSoort zijn al gekozen (handmatig of via AI-voorstel, zie
// inkoopBtwGrootboekVeldenHtml in dashboard.html) vóórdat deze functie
// aangeroepen wordt; zonder grootboeknummer weigert de aanroepende route de
// poging al (zie documenten.js), dus die is hier altijd aanwezig.
//
// Een inkoopfactuur kan meerdere prijsregels met elk een eigen btw-tarief
// hebben (bv. bouwmateriaal op 21% + een pallet-/statiegeldregel op 0% — zie
// de uitleg bij prijsregels in db.js). Snelstart boekt per grootboekregel
// met precies één btw-code, dus groeperen we de prijsregels per tarief en
// sturen één boekingsregel per groep — allemaal op hetzelfde (invoicebrede)
// grootboeknummer, want dat kiest de gebruiker nog steeds voor de factuur
// als geheel, niet per regel.
function groepeerPrijsregelsPerTarief(prijsregels) {
  const perTarief = new Map();
  (Array.isArray(prijsregels) ? prijsregels : []).forEach((r) => {
    const tarief = Number(r && r.btwPercentage) === 9 ? 9 : (Number(r && r.btwPercentage) === 0 ? 0 : 21);
    const bedrag = Number(r && r.bedrag) || 0;
    perTarief.set(tarief, (perTarief.get(tarief) || 0) + bedrag);
  });
  return Array.from(perTarief.entries()).map(([btwPercentage, bedrag]) => ({ btwPercentage, bedrag }));
}

async function verstuurInkoopfactuurNaarSnelstart(inkoop) {
  const groepen = groepeerPrijsregelsPerTarief(inkoop.prijsregels);
  // Oudere inkoopfacturen (van vóór de prijsregels-kolom) hebben geen
  // prijsregels — val dan terug op het ene bedrag_excl/btw_percentage dat ze
  // wel hebben, zodat die nog steeds naar Snelstart kunnen.
  const boekingsregels = (groepen.length ? groepen : [{ btwPercentage: Number(inkoop.btwPercentage) || 0, bedrag: Number(inkoop.bedragExcl) || 0 }])
    .map((g) => ({
      grootboekRekening: inkoop.grootboeknummer,
      omschrijving: inkoop.omschrijving || inkoop.leverancier,
      bedrag: g.bedrag,
      btwCode: btwCodeVoor(inkoop.btwSoort, g.btwPercentage)
    }));

  const body = {
    boekstuk: inkoop.leveranciersfactuurnummer || undefined,
    datum: inkoop.factuurdatum,
    omschrijving: inkoop.omschrijving || inkoop.leverancier,
    relatie: { naam: inkoop.leverancier },
    boekingsregels
  };
  const resultaat = await snelstartRequest(inkoop.factuurpartij, '/inkoopboekingen', body);
  return { boekstukId: (resultaat && (resultaat.id || resultaat.boekstukId)) || null };
}

module.exports = { verstuurVerkoopfactuurNaarSnelstart, verstuurInkoopfactuurNaarSnelstart };
