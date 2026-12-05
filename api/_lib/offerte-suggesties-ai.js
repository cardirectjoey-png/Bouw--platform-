// Kiest, op basis van de daadwerkelijke inhoud van een offerte, welke
// bestaande dienst- en blogpagina's interessant zijn om onderaan de
// offerte-mail aan de klant te tonen als "misschien ook interessant".
// Gebruikt Claude Sonnet 5 via de Anthropic API — vereist ANTHROPIC_API_KEY.
// Het model kiest verplicht uit CONTENT_CATALOG (via een enum in het
// tool-schema), zodat er nooit een verzonnen of niet-bestaande link in een
// klantmail terecht kan komen.

const Anthropic = require('@anthropic-ai/sdk');
const { CONTENT_CATALOG } = require('./content-catalog');

const SUGGESTIE_TOOL = {
  name: 'content_suggesties',
  description: 'De 2 tot 4 pagina\'s uit de aangeleverde lijst die het best aansluiten bij deze offerte, van meest naar minst relevant.',
  input_schema: {
    type: 'object',
    properties: {
      suggesties: {
        type: 'array',
        minItems: 2,
        maxItems: 4,
        items: { type: 'string', enum: CONTENT_CATALOG.map((c) => c.url) }
      }
    },
    required: ['suggesties']
  }
};

function offerteHtmlNaarTekst(html) {
  return String(html || '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 6000);
}

async function kiesRelevanteLinks({ offerteHtml, projectTekst }) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    const err = new Error('ANTHROPIC_API_KEY niet geconfigureerd');
    err.code = 'NO_API_KEY';
    throw err;
  }

  const catalogText = CONTENT_CATALOG.map((c) => `- ${c.url}: ${c.title} — ${c.description}`).join('\n');
  const client = new Anthropic({ apiKey });

  const response = await client.messages.create({
    model: 'claude-sonnet-5',
    max_tokens: 512,
    system: `Je kiest voor RJ Bouwgroep (bouwbedrijf) welke pagina's van de eigen website interessant zijn om onderaan een offerte-mail aan een klant te zetten, als "misschien ook interessant". Lees de inhoud van de offerte hieronder en kies uitsluitend uit de aangeleverde lijst de pagina's die het best aansluiten bij wat deze specifieke klant laat bouwen of verbouwen. Kies geen pagina's die inhoudelijk niets met dit project te maken hebben. Gebruik uitsluitend de exacte URL's uit de lijst, verzin geen andere.\n\nBeschikbare pagina's:\n${catalogText}`,
    tools: [SUGGESTIE_TOOL],
    tool_choice: { type: 'tool', name: 'content_suggesties' },
    messages: [{
      role: 'user',
      content: `Projectomschrijving van de klant: ${projectTekst || '(onbekend)'}\n\nInhoud van de offerte:\n${offerteHtmlNaarTekst(offerteHtml)}`
    }]
  });

  const toolUse = response.content.find((block) => block.type === 'tool_use');
  if (!toolUse) {
    throw new Error('Geen resultaat ontvangen van Claude');
  }

  const urls = Array.isArray(toolUse.input.suggesties) ? toolUse.input.suggesties : [];
  const links = urls
    .map((url) => CONTENT_CATALOG.find((c) => c.url === url))
    .filter(Boolean)
    .map((c) => ({ title: c.title, url: c.url }));

  if (!links.length) {
    throw new Error('Geen bruikbare suggesties ontvangen van Claude');
  }
  return links;
}

module.exports = { kiesRelevanteLinks };
