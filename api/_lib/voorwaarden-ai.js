// Zet een geüploade algemene-voorwaarden-PDF om naar nette HTML voor de
// offerte-pagina, met Claude Sonnet 5 via de Anthropic API — vereist
// ANTHROPIC_API_KEY. Dit is juridische tekst: de instructie hieronder is
// bewust strikt dat de tekst LETTERLIJK overgenomen moet worden, nooit
// samengevat/herschreven. Het resultaat wordt nooit automatisch
// gepubliceerd (zie voorwaarden_concept_html in db.js en de
// profielVoorwaardenActie-route in auth.js) — de gebruiker keurt eerst goed.

const Anthropic = require('@anthropic-ai/sdk');

const SYSTEM_PROMPT = `Je zet de algemene voorwaarden van een bouwbedrijf, aangeleverd als bestand, om naar nette, semantische HTML voor gebruik op een offerte-pagina.

KRITIEK — dit is juridische tekst: transcribeer de tekst LETTERLIJK, woord voor woord, uit het aangeleverde document. Je mag NOOIT tekst samenvatten, inkorten, herschrijven, aanvullen of weglaten. De enige taak is het herkennen van de structuur (artikelen, leden/nummering, alinea's) en die omzetten naar HTML-opmaak — de inhoud zelf blijft exact zoals in het document.

Structuur:
- Elk artikel wordt een "<h2>Artikel N [titel]</h2>", gevolgd door de bijbehorende "<p>"-alinea's (één "<p>" per genummerd lid/alinea, inclusief het nummer zoals het in het document staat, bv. "1. ...").
- Gebruik uitsluitend deze tags: h2, p, strong, em, br, ul, li. Geen andere tags, geen class/style/id-attributen, geen scripts.
- Begin direct met het eerste artikel — geen extra titel/inleidende kop zoals "Algemene voorwaarden van [bedrijfsnaam]" nodig, die staat al boven dit blok op de pagina.
- Heeft het document een inleidende alinea vóór het eerste genummerde artikel, neem die dan over als een losse "<p>" vóór de eerste "<h2>".

Is het aangeleverde bestand duidelijk GEEN algemene voorwaarden (bv. een factuur, een heel ander soort contract, een onleesbare/lege scan), zet dan isVoorwaarden op false, laat html leeg en leg in opmerking kort uit waarom.`;

const TOOL = {
  name: 'voorwaarden_html',
  description: 'De omgezette algemene voorwaarden als HTML.',
  input_schema: {
    type: 'object',
    properties: {
      isVoorwaarden: { type: 'boolean', description: 'true als het document daadwerkelijk (een vorm van) algemene voorwaarden bevat.' },
      html: { type: 'string', description: 'De volledige, letterlijke tekst van de voorwaarden, omgezet naar HTML met uitsluitend h2/p/strong/em/br/ul/li-tags, zonder attributen.' },
      opmerking: { type: 'string', description: 'Alleen invullen als er iets mis is (geen voorwaarden, onleesbaar, lijkt onvolledig) — anders leeg laten.' }
    },
    required: ['isVoorwaarden']
  }
};

async function zetVoorwaardenOm({ base64Data, mediaType }) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    const err = new Error('ANTHROPIC_API_KEY niet geconfigureerd');
    err.code = 'NO_API_KEY';
    throw err;
  }

  const client = new Anthropic({ apiKey });

  // Zelfde aanpak als ontleedInkoopfactuur in inkoop-factuur-ai.js: een
  // content-type met extra parameters (bv. van een mailserver) zou een
  // strikte gelijkheidscheck laten mislukken.
  const mediaTypeBasis = String(mediaType || '').toLowerCase().split(';')[0].trim();
  const bestandsBlock = mediaTypeBasis === 'application/pdf'
    ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: base64Data } }
    : { type: 'image', source: { type: 'base64', media_type: mediaTypeBasis || 'image/jpeg', data: base64Data } };

  const response = await client.messages.create({
    model: 'claude-sonnet-5',
    max_tokens: 8000,
    system: SYSTEM_PROMPT,
    tools: [TOOL],
    tool_choice: { type: 'tool', name: 'voorwaarden_html' },
    messages: [{
      role: 'user',
      content: [bestandsBlock, { type: 'text', text: 'Zet deze algemene voorwaarden om naar HTML, zoals in de systeeminstructie beschreven.' }]
    }]
  });

  const toolUse = response.content.find((block) => block.type === 'tool_use');
  if (!toolUse || !toolUse.input) {
    throw new Error('Geen resultaat ontvangen van Claude');
  }
  return toolUse.input;
}

// Allowlist-sanitizer: deze HTML komt uiteindelijk op een publieke
// offerte-pagina van een klant terecht, dus wordt nooit ongefilterd
// opgeslagen — ongeacht wat het bestand of de AI opleverde. Verwijdert elke
// tag die niet expliciet is toegestaan (de tekst erbinnen blijft gewoon
// staan) en haalt van toegestane tags alle attributen weg (dus ook
// event-handlers zoals onclick).
const TOEGESTANE_TAGS = new Set(['h2', 'h3', 'p', 'strong', 'em', 'br', 'ul', 'ol', 'li']);

function saniteerVoorwaardenHtml(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\/?([a-zA-Z0-9]+)(?:\s[^>]*)?>/g, (match, tag) => {
      const naam = tag.toLowerCase();
      if (!TOEGESTANE_TAGS.has(naam)) return '';
      return match.startsWith('</') ? `</${naam}>` : `<${naam}>`;
    });
}

module.exports = { zetVoorwaardenOm, saniteerVoorwaardenHtml };
