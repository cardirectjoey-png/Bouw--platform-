// Stelt een concept-betalingsherinnering op voor een openstaande factuur, in
// de toon passend bij hoe lang de betaaltermijn al verstreken is. Levert
// alleen platte tekst (geen HTML) op, die eerst in het dashboard bekeken en
// aangepast kan worden voordat 'm daadwerkelijk gemaild wordt (zie
// facturen.js: genereerHerinneringFactuurId genereert, mailFactuurId +
// customBericht verstuurt de — eventueel aangepaste — tekst). Gebruikt
// Claude Sonnet 5 via de Anthropic API — vereist ANTHROPIC_API_KEY.

const Anthropic = require('@anthropic-ai/sdk');

const TOOL = {
  name: 'herinnering_tekst',
  description: 'De tekst van de betalingsherinnering, als platte tekst.',
  input_schema: {
    type: 'object',
    properties: {
      bericht: {
        type: 'string',
        description: '2-4 korte alinea\'s platte tekst, gescheiden door een lege regel. Geen HTML, geen markdown, geen aanhef en geen ondertekening.'
      }
    },
    required: ['bericht']
  }
};

function toonInstructie(dagenTeLaat) {
  if (dagenTeLaat <= 0) {
    return 'De betaaltermijn is nog niet verlopen (of vandaag de vervaldag); schrijf een vriendelijke herinnering vlak voor de vervaldatum.';
  }
  if (dagenTeLaat <= 7) {
    return `De betaaltermijn is net verlopen (${dagenTeLaat} dagen); schrijf een vriendelijke herinnering die ervan uitgaat dat het per ongeluk vergeten is.`;
  }
  if (dagenTeLaat <= 30) {
    return `De betaaltermijn is al ${dagenTeLaat} dagen verlopen; schrijf een duidelijkere, iets dringendere herinnering met het verzoek op korte termijn te betalen.`;
  }
  return `De betaaltermijn is al ${dagenTeLaat} dagen verlopen; schrijf een formele, dringende laatste herinnering.`;
}

async function genereerHerinneringstekst({ klantnaam, factuurNummer, bedragLabel, vervaldatumLabel, dagenTeLaat, bedrijfsnaam }) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    const err = new Error('ANTHROPIC_API_KEY niet geconfigureerd');
    err.code = 'NO_API_KEY';
    throw err;
  }

  const client = new Anthropic({ apiKey });

  const response = await client.messages.create({
    model: 'claude-sonnet-5',
    max_tokens: 600,
    system: `Je schrijft voor ${bedrijfsnaam || 'RJ Bouwgroep'} (bouwbedrijf) een betalingsherinnering aan een klant, in zakelijk maar vriendelijk Nederlands ("wij"/"u", geen spreektaal). ${toonInstructie(dagenTeLaat)} Noem het factuurnummer en het bedrag. Schrijf geen aanhef ("Beste ...") en geen afsluiting/ondertekening — die worden er automatisch omheen gezet. Verzin geen extra toezeggingen zoals betalingsregelingen, kortingen of telefoonnummers.`,
    tools: [TOOL],
    tool_choice: { type: 'tool', name: 'herinnering_tekst' },
    messages: [{
      role: 'user',
      content: `Klant: ${klantnaam}\nFactuurnummer: ${factuurNummer || '(onbekend)'}\nBedrag: ${bedragLabel}\nVervaldatum: ${vervaldatumLabel}\nDagen te laat: ${dagenTeLaat}`
    }]
  });

  const toolUse = response.content.find((block) => block.type === 'tool_use');
  const bericht = toolUse && toolUse.input && toolUse.input.bericht;
  if (!bericht) {
    throw new Error('Geen resultaat ontvangen van Claude');
  }
  return bericht;
}

module.exports = { genereerHerinneringstekst };
