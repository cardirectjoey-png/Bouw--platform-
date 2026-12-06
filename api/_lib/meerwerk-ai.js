// Zet losse aantekeningen van een medewerker (vaak steekwoorden, soms met
// een bedrag per onderdeel erbij) om in een nette, leesbare omschrijving van
// het verrichte meerwerk, voor op een meerwerkfactuur. Gebruikt Claude
// Sonnet 5 via de Anthropic API — vereist ANTHROPIC_API_KEY.
//
// Staan er bedragen per onderdeel in de aantekeningen, dan mogen die (op
// uitdrukkelijk verzoek) wél letterlijk overgenomen worden, als nette tabel.
// Belangrijk: de AI rekent, telt of rondt daarbij nooit zelf iets op of uit —
// ze schrijft alleen exact over wat er al in de aantekeningen staat. Het
// daadwerkelijk gefactureerde (totaal)bedrag blijft altijd het bedrag dat de
// medewerker apart en zelf in het factuurformulier invult (zie facturen.js);
// de AI noemt zelf nooit een totaalbedrag, dat staat al los op de factuur.

const Anthropic = require('@anthropic-ai/sdk');

function systemPrompt(bedrijfsnaam) {
  return `Je schrijft voor ${bedrijfsnaam} (bouwbedrijf) een nette, zakelijke omschrijving van verricht meerwerk voor op een factuur, op basis van losse aantekeningen van een medewerker (vaak steekwoorden, soms met een bedrag per onderdeel erbij).

Zet de aantekeningen om in een duidelijk leesbare omschrijving: een korte inleidende zin over het meerwerk in het geheel, gevolgd door de afzonderlijke onderdelen.

Staan er in de aantekeningen GEEN bedragen per onderdeel, schrijf de onderdelen dan als een <ul><li>-opsomming.

Staan er in de aantekeningen WÉL bedragen per onderdeel (prijs, aantal × stuksprijs, uren × uurtarief, etc.), verwerk die dan als een nette tabel: <table> met per onderdeel een rij (<tr>), een kolom met de omschrijving (<td>) en een kolom met het bedrag/de berekening (<td>), met <th>-kopregel "Onderdeel" / "Bedrag (excl. btw)". Neem de bedragen, aantallen en berekeningen EXACT over zoals ze in de aantekeningen staan (bv. "7 uur x 52" blijft "7 uur × € 52,00", niet zelf uitrekenen tot "€ 364,00") — reken, tel of rond nooit zelf iets op of af. Is een bedrag bij een onderdeel onduidelijk of ontbreekt het (bv. een vraagteken), schrijf dan "nog te bepalen" in die cel — verzin nooit zelf een bedrag.

Vermeld in beide gevallen GEEN totaalbedrag/eindsom in de omschrijving zelf — dat staat al apart en leidend op de factuur.

Verzin geen werkzaamheden of onderdelen die niet in de aantekeningen staan. Schrijf in zakelijk, helder Nederlands (geen spreektaal, geen "ik/we", gebruik "wij"/"de aannemer"/lijdende vorm). Gebruik uitsluitend <p>, <ul><li>, <table>/<tr>/<th>/<td> en <strong> — geen andere tags, geen inline styles, geen klassen.`;
}

const TOOL = {
  name: 'meerwerk_omschrijving',
  description: 'De nette omschrijving van het meerwerk voor op de factuur.',
  input_schema: {
    type: 'object',
    properties: {
      omschrijvingHtml: {
        type: 'string',
        description: 'HTML met de omschrijving: een korte inleidende <p>, gevolgd door ofwel een <ul><li>-opsomming (geen bedragen in de aantekeningen) ofwel een <table> met per onderdeel een rij en de bedragen exact zoals in de aantekeningen (wél bedragen in de aantekeningen). Nooit een totaalbedrag erin.'
      }
    },
    required: ['omschrijvingHtml']
  }
};

async function genereerMeerwerkOmschrijving({ ruweTekst, feedback, bedrijfsnaam }) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    const err = new Error('ANTHROPIC_API_KEY niet geconfigureerd');
    err.code = 'NO_API_KEY';
    throw err;
  }

  const client = new Anthropic({ apiKey });
  let userContent = `Aantekeningen van de medewerker:\n${ruweTekst}`;
  if (feedback) {
    userContent += `\n\nEr is al een eerder voorstel gemaakt. Pas de omschrijving aan op basis van deze feedback van de medewerker op dat voorstel:\n${feedback}`;
  }

  const stream = client.messages.stream({
    model: 'claude-sonnet-5',
    max_tokens: 2000,
    system: systemPrompt(bedrijfsnaam || 'RJ Bouwgroep'),
    tools: [TOOL],
    tool_choice: { type: 'tool', name: TOOL.name },
    messages: [{ role: 'user', content: userContent }]
  });
  const response = await stream.finalMessage();

  if (response.stop_reason === 'max_tokens') {
    const err = new Error('De aantekeningen zijn te uitgebreid om in één keer te verwerken — probeer het compacter te houden.');
    err.code = 'MAX_TOKENS';
    throw err;
  }

  const toolUse = response.content.find((block) => block.type === 'tool_use');
  if (!toolUse || !toolUse.input.omschrijvingHtml) {
    throw new Error('Geen resultaat ontvangen van Claude');
  }
  return { omschrijvingHtml: toolUse.input.omschrijvingHtml };
}

module.exports = { genereerMeerwerkOmschrijving };
