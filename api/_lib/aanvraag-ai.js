// Vat een binnengekomen aanvraag (het vrije-tekstveld + de losse velden) in
// maximaal twee zinnen samen voor op de leadkaart in het dashboard, zodat je
// niet steeds de hele omschrijving hoeft te lezen om te zien waar het over
// gaat. Wordt op verzoek gegenereerd (knop op de leadkaart), niet automatisch
// bij elke pageload. Gebruikt Claude Sonnet 5 via de Anthropic API — vereist
// ANTHROPIC_API_KEY.

const Anthropic = require('@anthropic-ai/sdk');

function systemPrompt(bedrijfsnaam) {
  return `Je vat voor ${bedrijfsnaam} (bouwbedrijf) een binnengekomen aanvraag samen voor op het dashboard, zodat een medewerker in één oogopslag ziet wat de klant wil. Schrijf maximaal twee korte zinnen in zakelijk Nederlands: wat wil de klant precies (het project/de klus), en eventuele bijzonderheden zoals haast, een genoemd budget of iets dat opvalt. Geen aanhef, geen opsomming, geen aanbevelingen — alleen de samenvatting zelf. Baseer je uitsluitend op de aangeleverde gegevens, verzin niets.`;
}

const TOOL = {
  name: 'aanvraag_samenvatting',
  description: 'De korte samenvatting van de aanvraag, maximaal twee zinnen.',
  input_schema: {
    type: 'object',
    properties: {
      samenvatting: { type: 'string', description: 'Maximaal twee zinnen, platte tekst zonder opmaak.' }
    },
    required: ['samenvatting']
  }
};

async function genereerAanvraagSamenvatting({ naam, dienst, gewenstePeriode, indicatieBudget, omschrijvingProject, bedrijfsnaam }) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    const err = new Error('ANTHROPIC_API_KEY niet geconfigureerd');
    err.code = 'NO_API_KEY';
    throw err;
  }

  const client = new Anthropic({ apiKey });

  const gegevens = [
    naam ? `Naam: ${naam}` : null,
    dienst ? `Dienst: ${dienst}` : null,
    gewenstePeriode ? `Gewenste periode: ${gewenstePeriode}` : null,
    indicatieBudget ? `Indicatie budget: ${indicatieBudget}` : null,
    `Omschrijving van de klant: ${omschrijvingProject || '(geen vrije tekst ingevuld)'}`
  ].filter(Boolean).join('\n');

  const response = await client.messages.create({
    model: 'claude-sonnet-5',
    max_tokens: 300,
    system: systemPrompt(bedrijfsnaam || 'RJ Bouwgroep'),
    tools: [TOOL],
    tool_choice: { type: 'tool', name: 'aanvraag_samenvatting' },
    messages: [{ role: 'user', content: gegevens }]
  });

  const toolUse = response.content.find((block) => block.type === 'tool_use');
  const samenvatting = toolUse && toolUse.input && toolUse.input.samenvatting;
  if (!samenvatting) {
    throw new Error('Geen resultaat ontvangen van Claude');
  }
  return samenvatting;
}

module.exports = { genereerAanvraagSamenvatting };
