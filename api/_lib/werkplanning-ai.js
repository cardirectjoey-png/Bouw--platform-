// Laat Claude een globale werkplanning (Planning-tabblad) voorstellen of
// aanpassen voor een offerte: een rooster van hoofdwerkzaamheden x werkdagen,
// geen gedetailleerde planning per klein onderdeel. Zelfde
// tool-use-aanpak/model als offerte-ai.js — vereist ANTHROPIC_API_KEY.

const Anthropic = require('@anthropic-ai/sdk');

// Date -> "YYYY-MM-DD" op de lokale kalenderdag van het serverproces, nooit
// via toISOString(): die rekent eerst om naar UTC, wat in een proces dat
// niet op UTC draait een lokale middernacht een dag kan laten terugschuiven
// (zelfde bug als ooit in dashboard.html zat bij mondayVan/werkdagenTussen,
// zichtbaar voor een gebruiker in een tijdzone vóór op UTC zoals Nederland).
// Op Vercel draait TZ standaard al op UTC (dus hier nu geen zichtbaar
// verschil), maar dit maakt de uitkomst niet afhankelijk van die aanname.
function naarLokaleIsoDatum(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

// Alle werkdagen (ma t/m vr, geen weekend) tussen begin- en einddatum
// (beide inclusief) — context voor Claude (welke datums geldig zijn) én om
// het resultaat achteraf server-side te kunnen controleren/opschonen.
function werkdagenTussen(beginDatum, eindDatum) {
  const dagen = [];
  const d = new Date(String(beginDatum).slice(0, 10) + 'T00:00:00');
  const eind = new Date(String(eindDatum).slice(0, 10) + 'T00:00:00');
  if (isNaN(d.getTime()) || isNaN(eind.getTime())) return dagen;
  while (d <= eind) {
    const dow = d.getDay();
    if (dow >= 1 && dow <= 5) dagen.push(naarLokaleIsoDatum(d));
    d.setDate(d.getDate() + 1);
  }
  return dagen;
}

const WERKPLANNING_TOOL = {
  name: 'werkplanning_voorstel',
  description: 'De hoofdwerkzaamheden (in de juiste bouwvolgorde) en op welke werkdagen elke werkzaamheid gepland staat.',
  input_schema: {
    type: 'object',
    properties: {
      werkzaamheden: {
        type: 'array',
        description: 'Hoofdwerkzaamheden/grote bouwfases, in de juiste chronologische/logische bouwvolgorde — dit wordt de kolomvolgorde in het rooster.',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', description: 'Korte unieke code, bv. "w1", "w2" — nooit hergebruiken voor een andere werkzaamheid.' },
            naam: { type: 'string', description: 'Korte naam van de werkzaamheid/fase, bv. "Grondwerk" of "Fundering storten".' }
          },
          required: ['id', 'naam']
        }
      },
      cellen: {
        type: 'array',
        description: 'Voor elke werkdag waarop aan een werkzaamheid gewerkt wordt: welke werkzaamheid (via id) en welke datum. Meerdere werkzaamheden kunnen dezelfde datum hebben (parallel werk).',
        items: {
          type: 'object',
          properties: {
            werkzaamheidId: { type: 'string' },
            datum: { type: 'string', description: 'YYYY-MM-DD, moet exact overeenkomen met een datum uit de meegegeven lijst van werkdagen.' }
          },
          required: ['werkzaamheidId', 'datum']
        }
      }
    },
    required: ['werkzaamheden', 'cellen']
  }
};

function genererenSystemPrompt(bedrijfsnaam) {
  return `Je maakt voor ${bedrijfsnaam} (bouwbedrijf) een globale werkplanning voor een project, op basis van de offerte-inhoud en eventuele aanwijzingen van de medewerker.

Dit is een planning op hoofdlijnen, GEEN gedetailleerde planning: noem alleen de hoofdwerkzaamheden/grote bouwfases (bijvoorbeeld bij een aanbouw: grondwerk/graven, fundering, stellen/opbouw, metselwerk, dakconstructie, kozijnen/dichtzetten, installaties, afbouw, oplevering — pas dit aan op wat voor soort project het daadwerkelijk is volgens de offerte). Niet elk klein onderdeel uit de offerte hoeft een eigen werkzaamheid te worden — vat kleinere, samenhangende onderdelen samen tot één logische fase. Richtlijn: meestal 5 tot 12 werkzaamheden, nooit meer dan 16.

Zet de werkzaamheden in de juiste, logische bouwvolgorde (bv. eerst graven, dan funderen, dan stellen, dan metselen, enzovoort — een latere fase bouwt voort op een eerdere) — deze volgorde bepaalt de kolomvolgorde in het rooster en moet dus kloppen.

Verdeel de werkzaamheden daarna over de beschikbare werkdagen in de meegegeven lijst, in die logische volgorde, met een redelijke inschatting van hoeveel werkdagen elke fase ongeveer nodig heeft gezien de omvang van het project — grotere/duurdere onderdelen van de offerte verdienen meer werkdagen dan kleine. Werkzaamheden mogen na elkaar lopen (normaal) of een stuk overlappen als dat logisch is (bv. installaties tijdens de afbouwfase) — vermijd onnodige lege werkdagen waarop niets gepland staat, tenzij de planning duidelijk meer tijd nodig heeft dan de hoofdwerkzaamheden samen vullen. Gebruik uitsluitend datums uit de meegegeven lijst van werkdagen — nooit een weekenddag of een datum buiten de opgegeven periode.

Dit is een eerste voorstel dat de medewerker zelf nog handmatig kan aanpassen (vakjes aan/uit klikken, werkzaamheden toevoegen/verwijderen) — een redelijke, logische eerste invulling is voldoende, het hoeft niet perfect te zijn.`;
}

function aanpassenSystemPrompt(bedrijfsnaam) {
  return `Je past voor ${bedrijfsnaam} (bouwbedrijf) een al bestaande werkplanning aan volgens een instructie van de medewerker (bijvoorbeeld: een werkzaamheid toevoegen, een werkzaamheid verwijderen, of een werkzaamheid verder naar voren of naar achteren in de planning zetten).

Voer alleen uit wat de instructie vraagt — laat de rest van de planning zoveel mogelijk ongewijzigd. Geef de VOLLEDIGE nieuwe planning terug (alle werkzaamheden en alle ingevulde werkdagen), niet alleen het aangepaste deel. Voor een bestaande werkzaamheid die ongewijzigd blijft: houd hetzelfde id aan. Voor een nieuwe werkzaamheid: verzin een nog niet gebruikt id.

Let bij het verschuiven, toevoegen of verwijderen van een werkzaamheid op dat de bouwvolgorde van de hele planning logisch blijft kloppen (bv. fundering kan niet vóór het grondwerk komen) — schuif waar nodig ook andere werkzaamheden een beetje mee om dat kloppend te houden, en zorg dat de kolomvolgorde in je antwoord overeenkomt met de (eventueel aangepaste) bouwvolgorde.

Gebruik uitsluitend datums uit de meegegeven lijst van werkdagen — nooit een weekenddag of een datum buiten de opgegeven periode.`;
}

function aanwijzingenTekst(aanwijzingen) {
  if (!aanwijzingen) return '';
  return `\n\nAanwijzingen van de medewerker (volg deze zo goed mogelijk):\n${aanwijzingen}`;
}

// Zet het door Claude opgeleverde platte cellen-array om in de opslagvorm
// { werkzaamheidId: ["YYYY-MM-DD", ...] }, en filtert daarbij ongeldige
// verwijzingen (onbekend id, datum buiten de opgegeven werkdagenlijst) weg —
// een laatste controle, los van wat de tool-schema al afdwingt.
function naarOpslagvorm(werkzaamheden, cellen, geldigeWerkdagen) {
  const geldigeIds = new Set((Array.isArray(werkzaamheden) ? werkzaamheden : []).map((w) => w.id));
  const geldigeDatums = new Set(geldigeWerkdagen);
  const cellenPerWerkzaamheid = {};
  (Array.isArray(cellen) ? cellen : []).forEach((c) => {
    const werkzaamheidId = c && c.werkzaamheidId;
    const datum = c && String(c.datum || '').slice(0, 10);
    if (!geldigeIds.has(werkzaamheidId) || !geldigeDatums.has(datum)) return;
    if (!cellenPerWerkzaamheid[werkzaamheidId]) cellenPerWerkzaamheid[werkzaamheidId] = [];
    if (cellenPerWerkzaamheid[werkzaamheidId].indexOf(datum) === -1) cellenPerWerkzaamheid[werkzaamheidId].push(datum);
  });
  Object.keys(cellenPerWerkzaamheid).forEach((id) => cellenPerWerkzaamheid[id].sort());
  return cellenPerWerkzaamheid;
}

async function roepClaudeAan({ system, userContent }) {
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
    tools: [WERKPLANNING_TOOL],
    tool_choice: { type: 'tool', name: WERKPLANNING_TOOL.name },
    messages: [{ role: 'user', content: userContent }]
  });
  const response = await stream.finalMessage();

  if (response.stop_reason === 'max_tokens') {
    const err = new Error('De planning is te uitgebreid om in één keer te verwerken — probeer een kortere periode of minder werkzaamheden.');
    err.code = 'MAX_TOKENS';
    throw err;
  }
  const toolUse = response.content.find((block) => block.type === 'tool_use');
  if (!toolUse) throw new Error('Geen resultaat ontvangen van Claude');
  return toolUse.input;
}

// Eerste voorstel (of: opnieuw volledig laten genereren, wat de vorige
// planning van deze offerte overschrijft — zie offertes.js).
async function genereerWerkplanning({ projectTitel, werkzaamhedenHtml, aanwijzingen, beginDatum, eindDatum, bedrijfsnaam }) {
  const werkdagen = werkdagenTussen(beginDatum, eindDatum);
  if (!werkdagen.length) {
    throw new Error('Geen geldige werkdagen tussen de opgegeven begin- en einddatum.');
  }

  const userContent =
    `Project: ${projectTitel || 'Onbekend project'}\n\n` +
    `Inhoud van de offerte (werkzaamheden):\n${werkzaamhedenHtml || '(geen offerte-inhoud beschikbaar)'}\n\n` +
    `Periode: ${beginDatum} t/m ${eindDatum}.\n` +
    `Geldige werkdagen (ma t/m vr) in deze periode:\n${werkdagen.join(', ')}` +
    aanwijzingenTekst(aanwijzingen);

  const result = await roepClaudeAan({ system: genererenSystemPrompt(bedrijfsnaam || 'RJ Bouwgroep'), userContent });
  const werkzaamheden = Array.isArray(result.werkzaamheden) ? result.werkzaamheden : [];
  if (!werkzaamheden.length) {
    throw new Error('Kon geen werkzaamheden bepalen op basis van deze offerte.');
  }
  return {
    beginDatum,
    eindDatum,
    werkzaamheden: werkzaamheden.map((w) => ({ id: String(w.id), naam: String(w.naam || '').trim() || 'Werkzaamheid' })),
    cellen: naarOpslagvorm(werkzaamheden, result.cellen, werkdagen)
  };
}

// Gerichte aanpassing op een al bestaande planning (bv. "voeg sloopwerk toe
// vóór het grondwerk" of "haal de schilderfase eruit") — stuurt de huidige
// planning compact mee zodat Claude kan voortbouwen i.p.v. alles opnieuw te
// verzinnen.
async function pasWerkplanningAan({ projectTitel, beginDatum, eindDatum, huidigeWerkzaamheden, huidigeCellen, instructie, bedrijfsnaam }) {
  const werkdagen = werkdagenTussen(beginDatum, eindDatum);
  if (!werkdagen.length) {
    throw new Error('Geen geldige werkdagen tussen de opgegeven begin- en einddatum.');
  }

  const huidigeOverzicht = (Array.isArray(huidigeWerkzaamheden) ? huidigeWerkzaamheden : [])
    .map((w) => `${w.id} ${w.naam}: ${(huidigeCellen && huidigeCellen[w.id] || []).join(', ') || '(nog geen dagen ingepland)'}`)
    .join('\n');

  const userContent =
    `Project: ${projectTitel || 'Onbekend project'}\n\n` +
    `Periode: ${beginDatum} t/m ${eindDatum}.\n` +
    `Geldige werkdagen (ma t/m vr) in deze periode:\n${werkdagen.join(', ')}\n\n` +
    `Huidige planning (id naam: ingeplande datums):\n${huidigeOverzicht || '(nog leeg)'}\n\n` +
    `Instructie van de medewerker:\n${instructie}`;

  const result = await roepClaudeAan({ system: aanpassenSystemPrompt(bedrijfsnaam || 'RJ Bouwgroep'), userContent });
  const werkzaamheden = Array.isArray(result.werkzaamheden) ? result.werkzaamheden : [];
  if (!werkzaamheden.length) {
    throw new Error('Kon niet bepalen wat er aangepast moest worden op basis van deze instructie.');
  }
  return {
    beginDatum,
    eindDatum,
    werkzaamheden: werkzaamheden.map((w) => ({ id: String(w.id), naam: String(w.naam || '').trim() || 'Werkzaamheid' })),
    cellen: naarOpslagvorm(werkzaamheden, result.cellen, werkdagen)
  };
}

module.exports = { genereerWerkplanning, pasWerkplanningAan, werkdagenTussen, naarLokaleIsoDatum };
