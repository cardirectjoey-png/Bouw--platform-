// Laat Claude voor een offerte een checklist/werkomschrijving of een
// materialenlijst (bestellijst) opstellen: een lijst losse, afvinkbare punten
// rond een door de medewerker gekozen onderwerp (bv. "Storten" — wat moet er
// in de vloer liggen voordat er gestort wordt — "Elektra" — een volledig
// uitgeschreven werkomschrijving voor de elektromonteur — of, als
// materialenlijst, "Kozijnen" — welke kozijnen/onderdelen daarvoor besteld
// moeten worden). Zelfde tool-use-aanpak/model als werkplanning-ai.js —
// vereist ANTHROPIC_API_KEY.
//
// Bewust GEEN vaste set onderwerpen in het tool-schema of de prompt: titel +
// tips zijn allebei vrije tekst van de medewerker, zodat dit even goed werkt
// voor een voorbereidingscheck als voor een volledige vakomschrijving, zonder
// dat een nieuw soort onderwerp eerst in de code moet worden toegevoegd. Wel
// twee vaste CATEGORIEËN ('werkomschrijving' / 'materialen', zie categorie
// hieronder) met elk een eigen systeemprompt — een checklist met uitvoerbare
// stappen en een bestellijst met te bestellen materialen vragen allebei om
// een andere soort punt, ook al is de rest van de opzet (offerte als bron,
// hoofdstukken per bouwfase/ruimte, extractie boven generiek invullen) gelijk.

const Anthropic = require('@anthropic-ai/sdk');

const WERKOMSCHRIJVING_TOOL = {
  name: 'werkomschrijving_voorstel',
  description: 'Een checklist of materialenlijst van losse, concrete punten voor het gevraagde onderwerp.',
  input_schema: {
    type: 'object',
    properties: {
      regels: {
        type: 'array',
        description: 'De lijst-punten, in een logische volgorde (bv. eerst voorbereiding, dan uitvoering — of eerst de grootste/belangrijkste materialen).',
        items: {
          type: 'object',
          properties: {
            tekst: { type: 'string', description: 'Eén concreet, zelfstandig punt: bij een werkomschrijving een uitvoerbare stap, kort en praktisch zoals een vakman het zelf zou noteren; bij een materialenlijst één te bestellen materiaal/onderdeel, met aantal/maat/specificatie waar bekend. Geen kopjes/categorieën, elk punt staat op zichzelf.' }
          },
          required: ['tekst']
        }
      }
    },
    required: ['regels']
  }
};

function systemPromptWerkomschrijving(bedrijfsnaam) {
  return `Je stelt voor ${bedrijfsnaam} (bouwbedrijf) een checklist/werkomschrijving op voor een offerte, op basis van de offerte-inhoud, een door de medewerker gekozen titel/onderwerp, en eventuele extra aanwijzingen van de medewerker.

De titel bepaalt het soort lijst dat gevraagd wordt — bijvoorbeeld (niet uitputtend, pas je aan op wat de titel en de offerte daadwerkelijk vragen):
- Een VOORBEREIDINGS-/INBOUWCHECK voor een bouwfase (bv. "Storten"): welke voorzieningen moeten er al zitten vóór die fase afgerond/afgesloten wordt — bijvoorbeeld leidingen, afvoeren, stroomtoevoer, loodgieters- of elektrawerk dat in het beton/de wand moet zitten voordat die dichtgaat.
- Een VOLLEDIGE WERKOMSCHRIJVING per vakdiscipline (bv. "Elektra", "Loodgieter"): concrete, uitvoerbare punten voor dat vak — niet alleen "elektra aanleggen" maar wat dat voor dít project concreet inhoudt.

BELANGRIJK — haal zoveel mogelijk letterlijk uit de offerte, lees daarvoor de HELE offerte-inhoud door:
- De offerte is ingedeeld in hoofdstukken per bouwfase of per ruimte, NIET per vakdiscipline. Werkzaamheden voor het gevraagde onderwerp (bv. "Elektra") staan dus bijna nooit bij elkaar onder één hoofdstuk, maar verspreid over meerdere hoofdstukken — bv. "wandcontactdoos bijkeuken" in het hoofdstuk over de bijkeuken, "inbouwspots" in het hoofdstuk over de woonkamer, "aansluiting warmtepomp" in het hoofdstuk over de installaties, enzovoort. Lees daarom ALLE hoofdstukken door, niet alleen een hoofdstuk waarvan de titel toevallig op het onderwerp lijkt, en verzamel letterlijk elke regel die bij het onderwerp hoort.
- Zet elke gevonden, relevante offerteregel zo concreet en dicht mogelijk bij de oorspronkelijke tekst om in een eigen checklist-punt (bv. "Warm en koud water naar de keuken" i.p.v. een vage, algemene herformulering zoals "leidingen aanleggen") — behoud specifieke details uit de offerte (ruimtes, aantallen, apparatuur, merken) in plaats van ze te vervangen door generieke tekst.
- Vul pas aan met gangbare standaardpraktijk voor punten die logisch bij dit onderwerp horen maar echt nergens in de offerte terug te vinden zijn (bv. een meet- en inspectierapport, wat zelden expliciet in een offerte staat maar wel standaard bij dit vak hoort) — zet dat soort aanvullingen ACHTERAAN de lijst, na alle uit de offerte gehaalde punten, zodat voor de medewerker meteen duidelijk is wat uit de offerte komt en wat een aanvulling is.
- Vraagt de medewerker in de aanwijzingen expliciet om alles rond het onderwerp uit de offerte te halen (bv. "haal alle elektra-werkzaamheden uit de offerte"), dan is volledige, letterlijke extractie de hoofdtaak — een lijst die vooral uit generieke, niet-offertespecifieke punten bestaat is dan fout, ook al is hij op zichzelf vakinhoudelijk correct.

Richtlijnen voor elk punt:
- Kort, concreet en zelfstandig leesbaar — een vakman moet er zonder verdere uitleg mee aan de slag kunnen.
- Volg de tips van de medewerker zo goed mogelijk als die zijn meegegeven.
- Geef geen inleidende of afsluitende tekst, alleen de losse punten zelf.

Dit is een EERSTE, door een mens te controleren concept — geen definitief, gegarandeerd volledig document. De checklist wordt in het dashboard als concept getoond dat de medewerker nog kan aanvullen/afvinken/corrigeren vóórdat ermee gewerkt wordt.`;
}

function systemPromptMaterialen(bedrijfsnaam) {
  return `Je stelt voor ${bedrijfsnaam} (bouwbedrijf) een materialenlijst (bestellijst) op voor een offerte, op basis van de offerte-inhoud, een door de medewerker gekozen titel/onderwerp, en eventuele extra aanwijzingen van de medewerker.

De lijst bevat de materialen/onderdelen die voor dit onderwerp besteld moeten worden (bv. bij "Kozijnen": de kozijnen zelf met type/afmetingen, beslag, afdichting — bij "Sanitair": toilet, wastafel, kranen, leidingmateriaal). Elk punt is één te bestellen materiaal/onderdeel, met aantal/maat/specificatie als dat uit de offerte of de aanwijzingen is af te leiden.

BELANGRIJK — haal zoveel mogelijk letterlijk uit de offerte, lees daarvoor de HELE offerte-inhoud door:
- De offerte is ingedeeld in hoofdstukken per bouwfase of per ruimte, NIET per materiaalsoort. Materialen voor het gevraagde onderwerp staan dus bijna nooit bij elkaar onder één hoofdstuk, maar verspreid over meerdere hoofdstukken — bv. kozijnmateriaal genoemd in zowel het hoofdstuk over de woonkamer als dat over de slaapkamers. Lees daarom ALLE hoofdstukken door, niet alleen een hoofdstuk waarvan de titel toevallig op het onderwerp lijkt, en verzamel letterlijk elk materiaal/onderdeel dat bij het onderwerp hoort.
- Zet elk gevonden, relevant materiaal zo concreet en dicht mogelijk bij de oorspronkelijke offertetekst om in een eigen lijstpunt (met aantal/maat/specificatie als die er staat) — behoud specifieke details uit de offerte (ruimtes, aantallen, afmetingen, merken) in plaats van ze te vervangen door generieke tekst.
- Vul pas aan met materialen die logisch bij dit onderwerp horen maar echt nergens in de offerte terug te vinden zijn (bv. standaard bevestigings-/afdichtingsmateriaal, wat zelden expliciet in een offerte staat) — zet dat soort aanvullingen ACHTERAAN de lijst, na alle uit de offerte gehaalde punten, zodat voor de medewerker meteen duidelijk is wat uit de offerte komt en wat een aanvulling is.
- Vraagt de medewerker in de aanwijzingen expliciet om alle materialen rond het onderwerp uit de offerte te halen, dan is volledige, letterlijke extractie de hoofdtaak — een lijst die vooral uit generieke, niet-offertespecifieke punten bestaat is dan fout, ook al is hij op zichzelf inhoudelijk plausibel.

Richtlijnen voor elk punt:
- Kort, concreet en zelfstandig leesbaar — iemand moet er zonder verdere uitleg een bestelling mee kunnen plaatsen.
- Volg de tips van de medewerker zo goed mogelijk als die zijn meegegeven.
- Geef geen inleidende of afsluitende tekst, alleen de losse punten zelf.

Dit is een EERSTE, door een mens te controleren concept — geen definitief, gegarandeerd volledige bestellijst. De lijst wordt in het dashboard als concept getoond dat de medewerker nog kan aanvullen/afvinken/corrigeren vóórdat er daadwerkelijk besteld wordt.`;
}

async function roepClaudeAan(system, userContent) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    const err = new Error('ANTHROPIC_API_KEY niet geconfigureerd');
    err.code = 'NO_API_KEY';
    throw err;
  }

  const client = new Anthropic({ apiKey });
  const stream = client.messages.stream({
    model: 'claude-sonnet-5',
    max_tokens: 8000,
    system,
    tools: [WERKOMSCHRIJVING_TOOL],
    tool_choice: { type: 'tool', name: WERKOMSCHRIJVING_TOOL.name },
    messages: [{ role: 'user', content: userContent }]
  });
  const response = await stream.finalMessage();

  // Diagnose-info (stop_reason/content-bloktypes) wordt altijd gelogd, en bij
  // een lege uitkomst van ZOWEL hoofd- als terugvalpoging in een console.error
  // samengevat (zie genereerWerkomschrijving) — zodat een volgende keer dat
  // dit toch nog gebeurt, de serverlogs direct de echte oorzaak laten zien
  // i.p.v. dat daar weer naar gegokt moet worden.
  const blockTypes = (response.content || []).map((b) => b.type).join(',') || '(leeg)';
  const toolUse = (response.content || []).find((block) => block.type === 'tool_use');
  const diag = 'stop_reason=' + response.stop_reason + ' content_blocks=[' + blockTypes + ']' + (toolUse ? ' input_keys=' + Object.keys(toolUse.input || {}).join(',') : ' (geen tool_use-blok)');
  console.log('[werkomschrijving-ai] aanroep:', diag);

  if (response.stop_reason === 'max_tokens') {
    const err = new Error('De checklist is te uitgebreid om in één keer te verwerken — probeer een specifieker onderwerp.');
    err.code = 'MAX_TOKENS';
    throw err;
  }
  if (!toolUse) return { regels: [], diag };

  const ruweRegels = Array.isArray(toolUse.input && toolUse.input.regels) ? toolUse.input.regels : [];
  const regels = ruweRegels
    .map((r, i) => ({ id: 'r' + (i + 1), tekst: String((r && r.tekst) || '').trim(), afgevinkt: false }))
    .filter((r) => r.tekst);
  return { regels, diag };
}

// Puur in code opgebouwde, AI-onafhankelijke starterlijst — het allerlaatste
// vangnet als zowel de hoofd- als de terugvalpoging (zie hieronder) leeg
// blijven. Geen "mislukt"-doodlopend-pad meer: de medewerker krijgt altijd
// een werkende, zelf aan te vullen lijst, met een regel die eerlijk zegt dat
// het automatisch invullen niet lukte — in plaats van alleen een foutmelding
// zonder enig bruikbaar resultaat.
function placeholderRegels(titel) {
  return [
    { id: 'r1', tekst: `AI kon dit onderwerp (${titel}) niet automatisch invullen — vul hieronder zelf de punten aan.`, afgevinkt: false }
  ];
}

async function genereerWerkomschrijving({ projectTitel, werkzaamhedenHtml, titel, tips, categorie, bedrijfsnaam }) {
  const naam = bedrijfsnaam || 'RJ Bouwgroep';
  const isMaterialen = categorie === 'materialen';
  const systemPrompt = isMaterialen ? systemPromptMaterialen(naam) : systemPromptWerkomschrijving(naam);
  const soortLijst = isMaterialen ? 'materialenlijst' : 'checklist';

  const userContent =
    `Project: ${projectTitel || 'Onbekend project'}\n\n` +
    `Inhoud van de offerte (werkzaamheden):\n${werkzaamhedenHtml || '(geen offerte-inhoud beschikbaar)'}\n\n` +
    `Titel/onderwerp van deze ${soortLijst}: ${titel}` +
    (tips ? `\n\nAanwijzingen van de medewerker (volg deze zo goed mogelijk):\n${tips}` : '');

  const poging1 = await roepClaudeAan(systemPrompt, userContent);
  let regels = poging1.regels;
  let diag2 = null;

  if (!regels.length) {
    const fallbackSystem = isMaterialen
      ? `Je noemt voor ${naam} (bouwbedrijf) een algemene, in Nederland gangbare materialenlijst van minstens 5 te bestellen materialen/onderdelen voor het opgegeven onderwerp bij een bouwproject — puur op basis van standaard vakpraktijk. Kort, concreet, elk punt op zichzelf. Geen inleidende of afsluitende tekst.`
      : `Je noemt voor ${naam} (bouwbedrijf) een algemene, in Nederland gangbare checklist van minstens 5 punten voor het opgegeven onderwerp bij een bouwproject — puur op basis van standaard vakpraktijk. Kort, concreet, elk punt op zichzelf. Geen inleidende of afsluitende tekst.`;
    const fallbackContent = `Onderwerp: ${titel}` + (tips ? `\n\nAanwijzingen van de medewerker:\n${tips}` : '');
    const poging2 = await roepClaudeAan(fallbackSystem, fallbackContent);
    regels = poging2.regels;
    diag2 = poging2.diag;
  }

  if (!regels.length) {
    console.error('[werkomschrijving-ai] beide pogingen leeg, val terug op placeholder. poging1: ' + poging1.diag + (diag2 ? ' | poging2: ' + diag2 : ''));
    return { regels: placeholderRegels(titel) };
  }
  return { regels };
}

module.exports = { genereerWerkomschrijving };
