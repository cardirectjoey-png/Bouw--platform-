// Zet een losse, platte tekst met werkzaamheden om in nette offerte-HTML
// (introductie + genummerde hoofdstukken), in exact dezelfde opmaak als het
// vaste RJ Bouwgroep-offertesjabloon (zie offerte-template.js). Gebruikt
// Claude Sonnet 5 via de Anthropic API — vereist ANTHROPIC_API_KEY.
//
// Gebeurt in twee stappen i.p.v. één grote aanvraag:
//   1) een kort overzicht opstellen (introductie + hoofdstuktitels/scope);
//   2) elk hoofdstuk in het echt uitschrijven, PARALLEL (Promise.all).
// Bij een heel uitgebreide werkomschrijving (bv. een offerte van 20
// pagina's) zou stap 1+2 in één keer al snel te veel tokens/tijd nodig
// hebben — Vercel breekt een functie op het Hobby-plan na 60 sec sowieso
// af, ongeacht hoe hoog max_tokens staat. Door het per hoofdstuk parallel
// te doen blijft elke losse aanroep klein en snel, en bepaalt niet de som
// maar het traagste hoofdstuk de totale wachttijd.
//
// LET OP: stap 1 (het overzicht) is zelf NIET opgesplitst — die ene aanroep
// moet alle hoofdstuktitels + scope in één keer teruggeven, dus de omvang
// ervan schaalt niet met de lengte van de werkomschrijving maar met het
// AANTAL hoofdstukken dat wordt opgesteld. Een extra instructie die om veel
// (kleine) hoofdstukken vraagt (bv. "maak van elk punt een apart hoofdstuk,
// 1.1, 1.2, enz.") kan die ene aanroep dus alsnog tegen zijn eigen
// max_tokens laten aanlopen, ook bij een op zich niet bijzonder lange
// werkomschrijving — vandaar de ruime marge hieronder.

const Anthropic = require('@anthropic-ai/sdk');

const OPMAAK_REGELS = `Gebruik binnen een hoofdstuk uitsluitend <p>, <ul><li> en <strong> — geen andere tags, geen inline styles, geen klassen. Uitzondering: <a href="..."> mag, maar alleen als de extra instructie daar expliciet om vraagt (met target="_blank" rel="noopener" bij een externe link) — verzin nooit zelf een link, gebruik alleen een URL die letterlijk in de extra instructie staat. Schrijf in zakelijk, helder Nederlands, in dezelfde toon als een officiële offerte (geen spreektaal, geen "ik/we", gebruik "wij"/"de aannemer"/lijdende vorm).`;

function outlineSystemPrompt(bedrijfsnaam) {
  return `Je bereidt voor ${bedrijfsnaam} (bouwbedrijf) een offerte voor op basis van een losse, informele tekst met werkzaamheden. Dit is stap 1: je maakt nog geen volledige offerte, alleen een overzicht.

Lever op:
- Een korte introductie (2-4 zinnen, geen hoofdstuktitel) die het project in het kort omschrijft.
- Een lijst van logische, genummerde hoofdstukken/bouwfasen (bijvoorbeeld per bouwfase, per ruimte of per vakgebied) die samen de hele aangeleverde tekst dekken. Voor elk hoofdstuk: een titel en een korte scope-omschrijving (1-3 zinnen) van precies welk deel van de aangeleverde tekst daar hoort — dit wordt straks los per hoofdstuk in detail uitgeschreven, dus wees concreet en volledig over wat er in elk hoofdstuk moet komen.
- Verzin geen hoofdstukken die niets met de aangeleverde tekst te maken hebben, en laat niets uit de aangeleverde tekst weg — alles moet in precies één hoofdstuk terugkomen.`;
}

const OUTLINE_TOOL = {
  name: 'offerte_overzicht',
  description: 'De introductie en de lijst van hoofdstukken (titel + scope) voor de offerte.',
  input_schema: {
    type: 'object',
    properties: {
      introductieHtml: {
        type: 'string',
        description: 'HTML met 2-4 <p>-paragrafen als korte introductie op het project.'
      },
      hoofdstukken: {
        type: 'array',
        description: 'De hoofdstukken, in de volgorde waarin ze in de offerte moeten komen.',
        items: {
          type: 'object',
          properties: {
            titel: { type: 'string', description: 'Titel van het hoofdstuk, zonder nummer ervoor — het nummer wordt er automatisch voor gezet.' },
            scope: { type: 'string', description: 'Welk deel van de aangeleverde tekst dit hoofdstuk moet dekken, concreet genoeg om er zelfstandig (zonder de rest van de offerte erbij) een volledig hoofdstuk van te schrijven.' }
          },
          required: ['titel', 'scope']
        }
      }
    },
    required: ['introductieHtml', 'hoofdstukken']
  }
};

function hoofdstukSystemPrompt(bedrijfsnaam) {
  return `Je schrijft voor ${bedrijfsnaam} (bouwbedrijf) één hoofdstuk van een offerte volledig uit, op basis van de volledige oorspronkelijke werkomschrijving en de scope die voor dit specifieke hoofdstuk is afgesproken. Schrijf uitsluitend het gevraagde hoofdstuk, niet de rest van de offerte.

Vaste opmaak, verplicht:
<section class="section"><h2>{nummer}. {titel}</h2><div class="section-body">
<p>Korte inleidende zin over dit onderdeel.</p>
<p>Werkzaamheden bestaan uit:</p>
<ul><li>Concrete werkzaamheid.</li><li>Nog een werkzaamheid.</li></ul>
</div></section>

${OPMAAK_REGELS}
Baseer de inhoud uitsluitend op het deel van de werkomschrijving dat bij de scope van dit hoofdstuk hoort — verzin geen werkzaamheden die niet in de tekst staan en niet duidelijk gebruikelijk zijn bij het genoemde werk.`;
}

function chapterTool(nummerOfLabel) {
  const omschrijving = typeof nummerOfLabel === 'number' ? 'hoofdstuk ' + nummerOfLabel : String(nummerOfLabel);
  return {
    name: 'offerte_hoofdstuk',
    description: 'De volledige HTML voor ' + omschrijving + ' van de offerte.',
    input_schema: {
      type: 'object',
      properties: {
        sectionHtml: {
          type: 'string',
          description: 'De complete <section class="section">...</section> voor dit ene hoofdstuk, inclusief het hoofdstuknummer in de titel.'
        }
      },
      required: ['sectionHtml']
    }
  };
}

function extraInstructieTekst(extraInstructie) {
  if (!extraInstructie) return '';
  return `\n\nExtra instructie van de gebruiker (volg deze zo goed mogelijk, alleen waar relevant voor dit deel):\n${extraInstructie}`;
}

// --- Later gericht laten aanvullen/aanpassen van een bestaande offerte -----
// (zonder de hele offerte opnieuw te laten opstellen) -----------------------

// Splitst de opgeslagen werkzaamhedenHtml (één of meer aaneengesloten
// <section class="section">...</section>-blokken) weer op in losse
// hoofdstukken, met hun huidige nummer en titel erbij — nodig om Claude
// gericht te kunnen laten kiezen welk hoofdstuk moet veranderen, zonder de
// ongemoeide hoofdstukken opnieuw te hoeven versturen/laten schrijven.
function parseSecties(werkzaamhedenHtml) {
  const matches = String(werkzaamhedenHtml || '').match(/<section\b[^>]*class="section"[\s\S]*?<\/section>/g) || [];
  return matches.map((html, index) => {
    const titelMatch = /<h2>\s*(?:\d+\.\s*)?([\s\S]*?)\s*<\/h2>/.exec(html);
    return { nummer: index + 1, titel: titelMatch ? titelMatch[1].trim() : ('Hoofdstuk ' + (index + 1)), html };
  });
}

// Overschrijft het hoofdstuknummer in de <h2> van een sectie — gebruikt na
// het inpassen/invoegen van hoofdstukken, zodat de nummering altijd
// aaneengesloten en correct is, ongeacht welk nummer Claude zelf noemde.
function renumberSectie(html, nieuwNummer) {
  return html.replace(/(<h2>)\s*(?:\d+\.\s*)?/, `$1${nieuwNummer}. `);
}

function wijzigingsplanSystemPrompt(bedrijfsnaam) {
  return `Je onderhoudt voor ${bedrijfsnaam} (bouwbedrijf) een al bestaande offerte. Een medewerker geeft een korte instructie om iets aan te passen of toe te voegen — jij bepaalt wat dat concreet betekent voor de offerte, zonder de offerte zelf al te herschrijven (dat gebeurt in een latere stap).

Voor elke gevraagde wijziging geef je op:
- "aanpassen": een bestaand hoofdstuk (op nummer) moet inhoudelijk veranderen.
- "nieuw": er moet een heel nieuw hoofdstuk komen, ná een opgegeven bestaand hoofdstuknummer (0 = helemaal vooraan, vóór hoofdstuk 1).
- "verwijderen": een bestaand hoofdstuk (op nummer) moet volledig verwijderd worden. Gebruik dit alléén als expliciet gevraagd wordt om een heel hoofdstuk weg te halen/te schrappen — niet als het om een inhoudelijke aanpassing van dat hoofdstuk gaat (dan is het "aanpassen"). De hoofdstuknummers van de overgebleven hoofdstukken worden automatisch weer oplopend gemaakt, dat hoef je zelf niet te doen.

Geef ook aan of de introductie zelf moet meeveranderen (bv. als een compleet nieuw onderdeel van het project wordt toegevoegd) — zo niet, laat dat veld op null staan.

Voer alleen uit wat de instructie vraagt. Verzin geen aanvullende wijzigingen die niet gevraagd zijn.`;
}

const WIJZIGINGSPLAN_TOOL = {
  name: 'offerte_wijzigingsplan',
  description: 'Welke hoofdstukken moeten worden aangepast of toegevoegd om de instructie uit te voeren.',
  input_schema: {
    type: 'object',
    properties: {
      nieuweIntroductieHtml: {
        type: ['string', 'null'],
        description: 'Als de instructie ook de introductie raakt: de volledige nieuwe introductie-HTML (2-4 <p>-paragrafen). Anders null om de bestaande introductie ongewijzigd te laten.'
      },
      wijzigingen: {
        type: 'array',
        description: 'Lijst van hoofdstukwijzigingen die nodig zijn om de instructie uit te voeren. Leeg als de instructie alleen de introductie raakt.',
        items: {
          type: 'object',
          properties: {
            type: { type: 'string', enum: ['aanpassen', 'nieuw', 'verwijderen'] },
            hoofdstukNummer: { type: ['number', 'null'], description: 'Verplicht bij type "aanpassen" of "verwijderen": nummer van het bestaande hoofdstuk dat moet veranderen of verwijderd moet worden.' },
            naHoofdstukNummer: { type: ['number', 'null'], description: 'Verplicht bij type "nieuw": na welk bestaand hoofdstuknummer dit nieuwe hoofdstuk moet komen (0 = helemaal vooraan).' },
            titel: { type: ['string', 'null'], description: 'Verplicht bij type "nieuw": titel van het nieuwe hoofdstuk.' },
            opdracht: { type: 'string', description: 'Concrete, zelfstandige opdracht voor wat er in dit hoofdstuk moet staan/veranderen, gebaseerd op de instructie — zo geformuleerd dat iemand die alleen dit leest (niet de rest van de instructie) precies weet wat te schrijven. Bij type "verwijderen": kort de reden (bv. "niet meer van toepassing, op verzoek verwijderd").' }
          },
          required: ['type', 'opdracht']
        }
      }
    },
    required: ['nieuweIntroductieHtml', 'wijzigingen']
  }
};

function hoofdstukAanpassenSystemPrompt(bedrijfsnaam) {
  return `Je herschrijft voor ${bedrijfsnaam} (bouwbedrijf) één bestaand hoofdstuk van een offerte, volgens een concrete opdracht. Pas alleen aan wat de opdracht vraagt — laat de rest van de inhoud van dit hoofdstuk ongewijzigd staan.

Vaste opmaak, verplicht (zelfde structuur als het huidige hoofdstuk):
<section class="section"><h2>{nummer}. {titel}</h2><div class="section-body">
<p>...</p>
<ul><li>...</li></ul>
</div></section>

${OPMAAK_REGELS}`;
}

function hoofdstukNieuwSystemPrompt(bedrijfsnaam) {
  return `Je schrijft voor ${bedrijfsnaam} (bouwbedrijf) een heel nieuw hoofdstuk voor een al bestaande offerte, volgens een concrete opdracht.

Vaste opmaak, verplicht:
<section class="section"><h2>{nummer}. {titel}</h2><div class="section-body">
<p>Korte inleidende zin over dit onderdeel.</p>
<p>Werkzaamheden bestaan uit:</p>
<ul><li>Concrete werkzaamheid.</li><li>Nog een werkzaamheid.</li></ul>
</div></section>

${OPMAAK_REGELS}`;
}

// Stap 1 (los aan te roepen): bepalen wélke hoofdstukken moeten veranderen —
// klein en snel, de ongemoeide hoofdstukken worden hier niet aan Claude
// voorgelegd. Levert het plan zelf op (voor stap 2, zie voerWijzigingsplanUit)
// én de bestaande hoofdstukken + hun titels (zodat de aanroeper een leesbare
// samenvatting kan opbouwen zonder zelf opnieuw te hoeven parsen).
async function maakWijzigingsplan({ projectTitel, werkzaamhedenHtml, instructie, bedrijfsnaam }) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    const err = new Error('ANTHROPIC_API_KEY niet geconfigureerd');
    err.code = 'NO_API_KEY';
    throw err;
  }

  const client = new Anthropic({ apiKey });
  const bestaandeSecties = parseSecties(werkzaamhedenHtml);
  if (!bestaandeSecties.length) {
    throw new Error('Kon de bestaande hoofdstukken niet uitlezen om aan te vullen.');
  }

  const hoofdstukkenOverzicht = bestaandeSecties.map((s) => `${s.nummer}. ${s.titel}`).join('\n');

  const plan = await tooluseCall(client, {
    system: wijzigingsplanSystemPrompt(bedrijfsnaam || 'RJ Bouwgroep'),
    tool: WIJZIGINGSPLAN_TOOL,
    maxTokens: 2000,
    userContent: `Project: ${projectTitel}\n\nHuidige hoofdstukken:\n${hoofdstukkenOverzicht}\n\nInstructie van de medewerker:\n${instructie}`
  });

  const wijzigingen = Array.isArray(plan.wijzigingen) ? plan.wijzigingen : [];
  if (!wijzigingen.length && !plan.nieuweIntroductieHtml) {
    throw new Error('Kon niet bepalen wat er aangepast moest worden op basis van deze instructie. Probeer preciezer te zijn (bv. welk hoofdstuk, of wat er precies toegevoegd moet worden).');
  }

  return { plan, bestaandeSecties, hoofdstukkenOverzicht };
}

// Stap 2 (los aan te roepen): voert een door maakWijzigingsplan opgeleverd
// (en eventueel door de gebruiker beoordeeld/bijgesteld) plan daadwerkelijk
// uit: schrijft de aangepaste/nieuwe hoofdstukken en voegt alles samen.
async function voerWijzigingsplanUit({ projectTitel, introductieHtml, werkzaamhedenHtml, plan, bedrijfsnaam }) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    const err = new Error('ANTHROPIC_API_KEY niet geconfigureerd');
    err.code = 'NO_API_KEY';
    throw err;
  }

  const client = new Anthropic({ apiKey });
  const bestaandeSecties = parseSecties(werkzaamhedenHtml);
  if (!bestaandeSecties.length) {
    throw new Error('Kon de bestaande hoofdstukken niet uitlezen om aan te vullen.');
  }
  const hoofdstukkenOverzicht = bestaandeSecties.map((s) => `${s.nummer}. ${s.titel}`).join('\n');

  const wijzigingen = Array.isArray(plan && plan.wijzigingen) ? plan.wijzigingen : [];
  const verwijderen = wijzigingen.filter((w) => w.type === 'verwijderen' && w.hoofdstukNummer != null);
  const verwijderenNummers = new Set(verwijderen.map((w) => w.hoofdstukNummer));
  // Een hoofdstuk dat ook verwijderd wordt, niet nog eens laten aanpassen.
  const aanpassen = wijzigingen.filter((w) => w.type === 'aanpassen' && w.hoofdstukNummer != null && !verwijderenNummers.has(w.hoofdstukNummer));
  const nieuw = wijzigingen.filter((w) => w.type === 'nieuw');

  // Als een nieuw hoofdstuk gepland staat na een hoofdstuk dat verwijderd
  // wordt, schuift het op naar het eerstvolgende hoofdstuk daarvóór dat wél
  // blijft staan (0 = helemaal vooraan) — anders zou het nergens meer
  // ingevoegd kunnen worden.
  function dichtstbijzijndeBehoudenNummer(nummer) {
    let huidig = nummer == null ? 0 : nummer;
    while (huidig > 0 && verwijderenNummers.has(huidig)) huidig -= 1;
    return huidig;
  }

  // Stap 2: per wijziging een losse, kleine aanroep — parallel (met een
  // bovengrens, zie mapMetBeperkteGelijktijdigheid, tegen het rate-limit-
  // risico bij veel wijzigingen tegelijk).
  const [aangepasteSecties, nieuweSecties] = await Promise.all([
    mapMetBeperkteGelijktijdigheid(aanpassen, 4, async (w) => {
      const bestaand = bestaandeSecties.find((s) => s.nummer === w.hoofdstukNummer);
      if (!bestaand) {
        throw new Error('Claude wilde hoofdstuk ' + w.hoofdstukNummer + ' aanpassen, maar dat hoofdstuk bestaat niet.');
      }
      const result = await tooluseCall(client, {
        system: hoofdstukAanpassenSystemPrompt(bedrijfsnaam || 'RJ Bouwgroep'),
        tool: chapterTool(bestaand.nummer),
        maxTokens: 4000,
        userContent: `Project: ${projectTitel}\n\nHuidig hoofdstuk ${bestaand.nummer} ("${bestaand.titel}"):\n${bestaand.html}\n\nOpdracht: ${w.opdracht}`
      });
      if (!result.sectionHtml) {
        throw new Error('Onvolledig resultaat ontvangen van Claude (aanpassen hoofdstuk ' + bestaand.nummer + ')');
      }
      return { naOrigineelNummer: bestaand.nummer, vervangt: bestaand.nummer, html: result.sectionHtml };
    }),
    mapMetBeperkteGelijktijdigheid(nieuw, 4, async (w) => {
      const naNummerGevraagd = w.naHoofdstukNummer != null ? w.naHoofdstukNummer : bestaandeSecties[bestaandeSecties.length - 1].nummer;
      const naNummer = dichtstbijzijndeBehoudenNummer(naNummerGevraagd);
      const result = await tooluseCall(client, {
        system: hoofdstukNieuwSystemPrompt(bedrijfsnaam || 'RJ Bouwgroep'),
        tool: chapterTool('het nieuwe hoofdstuk'),
        maxTokens: 4000,
        userContent: `Project: ${projectTitel}\n\nHuidige hoofdstukken (voor context, niet herschrijven):\n${hoofdstukkenOverzicht}\n\nSchrijf een nieuw hoofdstuk: "${w.titel || ''}".\nOpdracht: ${w.opdracht}`
      });
      if (!result.sectionHtml) {
        throw new Error('Onvolledig resultaat ontvangen van Claude (nieuw hoofdstuk "' + (w.titel || '') + '")');
      }
      return { naOrigineelNummer: naNummer, html: result.sectionHtml };
    })
  ]);

  // Stap 3: alles samenvoegen — bestaande, ongemoeide hoofdstukken blijven
  // exact zoals ze waren; aangepaste hoofdstukken vervangen hun origineel op
  // dezelfde plek; verwijderde hoofdstukken vallen weg; nieuwe hoofdstukken
  // worden na het opgegeven bestaande nummer ingevoegd (meerdere nieuwe op
  // dezelfde plek in de gegeven volgorde). De uiteindelijke nummering (zie
  // renumberSectie hieronder) is daardoor altijd weer aaneengesloten, ook als
  // er hoofdstukken verwijderd zijn.
  const vervangingen = new Map(aangepasteSecties.map((s) => [s.vervangt, s.html]));
  const volgorde = [{ origineelNummer: 0, html: null }, ...bestaandeSecties
    .filter((s) => !verwijderenNummers.has(s.nummer))
    .map((s) => ({ origineelNummer: s.nummer, html: vervangingen.get(s.nummer) || s.html }))];

  const uiteindelijkeSecties = [];
  volgorde.forEach((entry) => {
    if (entry.html) uiteindelijkeSecties.push(entry.html);
    nieuweSecties.filter((n) => n.naOrigineelNummer === entry.origineelNummer).forEach((n) => uiteindelijkeSecties.push(n.html));
  });

  const werkzaamhedenHtmlNieuw = uiteindelijkeSecties.map((html, index) => renumberSectie(html, index + 1)).join('\n');

  return {
    introductieHtml: plan.nieuweIntroductieHtml || introductieHtml,
    werkzaamhedenHtml: werkzaamhedenHtmlNieuw
  };
}

// Gemakswrapper die plan maken + plan uitvoeren direct na elkaar doet, zonder
// tussentijdse beoordeling — gebruikt door het "AI laten aanvullen of een
// hoofdstuk aanpassen"-veld bij het bewerken van een offerte, waar dat ene
// stapje volstaat.
async function wijzigOfferteInhoud({ projectTitel, introductieHtml, werkzaamhedenHtml, instructie, bedrijfsnaam }) {
  const { plan } = await maakWijzigingsplan({ projectTitel, werkzaamhedenHtml, instructie, bedrijfsnaam });
  return voerWijzigingsplanUit({ projectTitel, introductieHtml, werkzaamhedenHtml, plan, bedrijfsnaam });
}

function wacht(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Een 429 ("rate_limit_error") van Anthropic betekent dat er op dit moment te
// veel aanroepen tegelijk lopen voor deze organisatie — niet dat déze ene
// aanroep zelf iets mis heeft. Dat kan gebeuren doordat meerdere hoofdstukken
// parallel geschreven worden (zie mapMetBeperkteGelijktijdigheid hieronder)
// én doordat de rest van het dashboard evt. tegelijk ook AI-aanroepen doet.
// Robuust tegen verschillende foutvormen van de SDK: direct een .status, of
// de boodschap/tekstweergave die "rate_limit_error" bevat (zoals getoond in
// de foutmelding die de gebruiker te zien krijgt).
function isRateLimitError(err) {
  if (!err) return false;
  if (err.status === 429) return true;
  const tekst = String((err && err.message) || err);
  return tekst.includes('rate_limit_error') || tekst.includes('429');
}

// Eén aanroep naar Claude met een geforceerde tool-aanroep — gedeeld door de
// overzicht- en hoofdstuk-stap hieronder, inclusief dezelfde afhandeling van
// een afgekapt antwoord (stop_reason 'max_tokens') en een paar keer opnieuw
// proberen bij een tijdelijke rate-limit (zie isRateLimitError) — de in-
// flight aanroepen zijn dan meestal binnen enkele seconden klaar, waarna het
// gewoon weer lukt.
async function tooluseCall(client, { system, tool, maxTokens, userContent }) {
  const MAX_POGINGEN = 3;
  for (let poging = 1; poging <= MAX_POGINGEN; poging += 1) {
    let response;
    try {
      const stream = client.messages.stream({
        model: 'claude-sonnet-5',
        max_tokens: maxTokens,
        system,
        tools: [tool],
        tool_choice: { type: 'tool', name: tool.name },
        messages: [{ role: 'user', content: userContent }]
      });
      response = await stream.finalMessage();
    } catch (err) {
      if (isRateLimitError(err) && poging < MAX_POGINGEN) {
        await wacht(poging * 1500);
        continue;
      }
      throw err;
    }

    if (response.stop_reason === 'max_tokens') {
      const err = new Error('De werkomschrijving is te uitgebreid om in één keer te verwerken — probeer hem in twee kortere delen aan te leveren, of neem contact op om de limiet te verhogen.');
      err.code = 'MAX_TOKENS';
      throw err;
    }

    const toolUse = response.content.find((block) => block.type === 'tool_use');
    if (!toolUse) {
      throw new Error('Geen resultaat ontvangen van Claude');
    }
    return toolUse.input;
  }
}

// Voert fn() uit voor elk item in items, met maximaal `limiet` tegelijk in de
// lucht — i.p.v. Promise.all(items.map(fn)), wat bij veel items (bv. een
// offerte met tientallen hoofdstukken, zie de toelichting bovenaan dit
// bestand) alle aanroepen in één klap afvuurt en zo de concurrent-rate-limit
// van de Anthropic-organisatie kan raken (HTTP 429). Geeft de resultaten in
// dezelfde volgorde als de input terug, ook al lopen ze niet in die volgorde
// af.
async function mapMetBeperkteGelijktijdigheid(items, limiet, fn) {
  const resultaten = new Array(items.length);
  let volgendeIndex = 0;
  async function werker() {
    for (;;) {
      const index = volgendeIndex;
      volgendeIndex += 1;
      if (index >= items.length) return;
      resultaten[index] = await fn(items[index], index);
    }
  }
  const aantalWerkers = Math.max(1, Math.min(limiet, items.length));
  await Promise.all(Array.from({ length: aantalWerkers }, werker));
  return resultaten;
}

async function genereerOfferteInhoud({ projectTitel, werkomschrijvingTekst, extraInstructie, bedrijfsnaam }) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    const err = new Error('ANTHROPIC_API_KEY niet geconfigureerd');
    err.code = 'NO_API_KEY';
    throw err;
  }

  const client = new Anthropic({ apiKey });
  const extraTekst = extraInstructieTekst(extraInstructie);
  const naam = bedrijfsnaam || 'RJ Bouwgroep';

  // Stap 1: overzicht (introductie + hoofdstukindeling) — de omvang hiervan
  // schaalt met het AANTAL hoofdstukken, niet met de lengte van de
  // werkomschrijving (zie toelichting bovenaan dit bestand), vandaar een
  // ruimere limiet dan de losse hoofdstuk-aanroepen hieronder.
  const overzicht = await tooluseCall(client, {
    system: outlineSystemPrompt(naam),
    tool: OUTLINE_TOOL,
    maxTokens: 8000,
    userContent: `Project: ${projectTitel}\n\nRuwe tekst met werkzaamheden:\n${werkomschrijvingTekst}${extraTekst}`
  });

  const { introductieHtml, hoofdstukken } = overzicht;
  if (!introductieHtml || !Array.isArray(hoofdstukken) || !hoofdstukken.length) {
    throw new Error('Onvolledig resultaat ontvangen van Claude (overzicht)');
  }

  // Stap 2: elk hoofdstuk in het echt uitschrijven — parallel (maar met een
  // bovengrens, zie mapMetBeperkteGelijktijdigheid), zodat de totale wacht-
  // tijd bepaald wordt door het aantal hoofdstukken gedeeld door die grens,
  // niet door de som van allemaal — en zonder bij veel hoofdstukken alle
  // aanroepen in één klap af te vuren (rate-limit-risico).
  const secties = await mapMetBeperkteGelijktijdigheid(hoofdstukken, 4, async (hoofdstuk, index) => {
    const nummer = index + 1;
    const result = await tooluseCall(client, {
      system: hoofdstukSystemPrompt(naam),
      tool: chapterTool(nummer),
      maxTokens: 4000,
      userContent: `Project: ${projectTitel}\n\nVolledige oorspronkelijke werkomschrijving:\n${werkomschrijvingTekst}${extraTekst}\n\nSchrijf nu hoofdstuk ${nummer}: "${hoofdstuk.titel}".\nScope van dit hoofdstuk: ${hoofdstuk.scope}`
    });
    if (!result.sectionHtml) {
      throw new Error('Onvolledig resultaat ontvangen van Claude (hoofdstuk ' + nummer + ': "' + hoofdstuk.titel + '")');
    }
    return result.sectionHtml;
  });

  return { introductieHtml, werkzaamhedenHtml: secties.join('\n') };
}

module.exports = { genereerOfferteInhoud, wijzigOfferteInhoud, maakWijzigingsplan, voerWijzigingsplanUit, parseSecties };
