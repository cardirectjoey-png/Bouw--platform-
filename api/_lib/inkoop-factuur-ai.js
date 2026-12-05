// Leest een geuploade inkoopfactuur (foto/scan/PDF van een leverancier) uit
// met Claude Sonnet 5 via de Anthropic API — vereist ANTHROPIC_API_KEY. Geeft
// de velden terug die het inkoopfactuur-formulier nodig heeft, zodat je alleen
// het bestand hoeft te uploaden en de rest ingevuld wordt.

const Anthropic = require('@anthropic-ai/sdk');
const { BEDRIJVEN, grootboekrekeningenVoor } = require('./grootboekrekeningen');

// Zelfde lijst als GROOTBOEK_CATEGORIEEN in dashboard.html — hou deze twee
// gelijk als je een categorie toevoegt/hernoemt, anders kan AI een categorie
// voorstellen die niet in de dropdown staat.
const GROOTBOEK_CATEGORIEEN = ['Materiaal & inkoop', 'Onderaanneming', 'Huur & leasing materieel', 'Onderhoud & reparatie', 'Brandstof & transport', 'Verzekeringen', 'Kantoorkosten & administratie', 'Overig'];

function rekeningschemaTekst(factuurpartij) {
  return grootboekrekeningenVoor(factuurpartij).map((r) => r.nummer + ' — ' + r.naam).join('\n');
}

const SYSTEM_PROMPT = `Je haalt voor RJ Bouwgroep (bouwbedrijf) de gegevens uit een inkoopfactuur — een factuur die het bedrijf zelf van een leverancier (bouwmarkt, groothandel, onderaannemer, enz.) heeft ontvangen. Dit bestand komt automatisch uit een mailbox waar van alles binnenkomt (ook reclame, nieuwsbrieven, screenshots, onduidelijke foto's of facturen die niets met RJ Bouwgroep te maken hebben) — bepaal daarom eerst zelf of het bijgevoegde bestand ÜBERHAUPT een inkoopfactuur is (isInkoopfactuur), vóór je de rest invult. Een inkoopfactuur toont in elk geval een leverancier/afzender, een bedrag en meestal een factuur- of ordernummer en datum. Reclame-/promotiemateriaal, een productfoto, een screenshot zonder factuurgegevens, een verzendbevestiging of een compleet ongerelateerd document is GEEN inkoopfactuur — zet dan isInkoopfactuur op false, leg in aiOpmerking kort uit waarom, en laat de overige velden leeg (die worden dan toch niet gebruikt). Is het wél een factuur (ook als die ongebruikelijk is, bv. een buitenlandse leverancier of een aankoop die niet voor de hand ligt voor een bouwbedrijf), zet dan isInkoopfactuur op true en vul de rest zo nauwkeurig mogelijk in.

Let eerst op of dit een CREDITFACTUUR/CREDITNOTA is in plaats van een gewone inkoopfactuur — een leverancier stuurt die bij een retour, een prijscorrectie of het crediteren van een eerdere (foutieve) factuur, meestal duidelijk aangeduid met "creditfactuur", "creditnota", "credit-invoice" of een vergelijkbare vermelding, en het totaalbedrag staat er vaak al negatief op of met een minteken. Is dat het geval, zet dan het bedrag van elke prijsregel NEGATIEF (bv. -123.45 i.p.v. 123.45) — dat is het bedrag dat straks van de kosten bij de gekoppelde klant wordt afgetrokken, dus een creditfactuur met een positief bedrag zou het omgekeerde effect hebben. Bij een gewone (niet-crediterende) inkoopfactuur zijn bedragen altijd positief.

Vul prijsregels met één of meer regels (bedrag steeds EXCLUSIEF btw per regel, zie de opmerking hierboven over het teken bij een creditfactuur). Staat alles op de factuur op hetzelfde btw-tarief, dan is één regel met het totaalbedrag exclusief btw genoeg. BELANGRIJK: veel facturen van bouwmarkten/groothandels hebben GEMENGDE btw-tarieven op één factuur — bijvoorbeeld bouwmateriaal op 21% btw met daarnaast een los geprijsde pallet- of statiegeldregel op 0% btw. Zet zo'n factuur dan NIET geforceerd op één tarief (dat klopt dan niet meer met het echte totaalbedrag), maar splits 'm in losse prijsregels per tarief: bv. één regel "Bouwmaterialen" op 21% en één regel "Pallets/statiegeld" op 0%. De som van alle regels (bedrag + eigen btw erover) moet overeenkomen met het totaalbedrag INCLUSIEF btw dat daadwerkelijk op de factuur staat — reken dat zelf na vóór je antwoordt; klopt het niet, zoek dan uit welk bedrag/tarief je mist in plaats van een regel te verzinnen die toevallig uitkomt. Let ook goed op btwSoort: bouw-onderaannemers factureren vaak met "btw verlegd" (expliciet vermeld op de factuur, bv. "btw verlegd naar afnemer" of "0% - verleggingsregeling") — in dat geval is btwSoort 'verlegd' (niet 'normaal') en staat elke prijsregel op 0% btw. Kies voor grootboekCategorie de best passende kostencategorie uit de vaste lijst, gebaseerd op wie de leverancier is en wat er gekocht is (bv. een bouwmarkt/groothandel voor bouwmateriaal is meestal "Materiaal & inkoop", een andere zzp'er/aannemer die werk factureert is "Onderaanneming", een verzekeraar is "Verzekeringen", enz.) — kies alleen "Overig" als het écht nergens anders bij past. Gebruik voor factuurdatum het formaat YYYY-MM-DD. Als een veld écht niet te vinden is, laat het weg in plaats van te gokken. Vul aiOpmerking (bij een echte factuur) alleen in als je iets opmerkt dat de gebruiker echt zou willen weten (bv. het factuurnummer of bedrag is slecht leesbaar, de factuur lijkt onvolledig, het bedrag is ongebruikelijk hoog voor dit type aankoop, of je twijfelt aan de gekozen categorie) — laat dit veld leeg als er niets bijzonders is, verzin geen opmerking voor de vorm.

RJ Bouwgroep factureert onder twee verschillende handelsnamen die allebei een eigen boekhouding hebben: "${BEDRIJVEN.jl.naam}" (KvK ${BEDRIJVEN.jl.kvk}) en "${BEDRIJVEN.rola.naam}" (KvK ${BEDRIJVEN.rola.kvk}). Kijk op de factuur naar aan wie hij geadresseerd is (het klant-/afleveradres, "t.a.v.", een klant- of debiteurnummer, of een naam/KvK-nummer die met een van de twee overeenkomt) om te bepalen welk van de twee bedrijven deze inkoop betreft, en zet dat in factuurpartij ('jl' of 'rola'). Is dat niet uit de factuur af te leiden, laat factuurpartij dan gewoon weg — verzin het niet.

Vul grootboeknummerVoorstellen (maximaal 3, beste voorstel eerst) met rekeningen uit het rekeningschema van het bedrijf dat je in factuurpartij hebt gezet — het JL-schema als factuurpartij 'jl' is, het Rola-schema als factuurpartij 'rola'. Gebruik alleen nummers die letterlijk in dát schema voorkomen, verzin er geen. Weet je niet zeker welk van de twee bedrijven het is, kies dan het schema dat je het waarschijnlijkst acht (op basis van wie er meestal dit soort inkopen doet) en zet dat toch in factuurpartij als beste inschatting; is er echt geen enkele aanwijzing, laat dan zowel factuurpartij als grootboeknummerVoorstellen leeg.

Rekeningschema ${BEDRIJVEN.jl.naam} (nummer — naam):
${rekeningschemaTekst('jl')}

Rekeningschema ${BEDRIJVEN.rola.naam} (nummer — naam):
${rekeningschemaTekst('rola')}`;

const TOOL = {
  name: 'inkoopfactuur_gegevens',
  description: 'De gegevens die uit de inkoopfactuur zijn gehaald.',
  input_schema: {
    type: 'object',
    properties: {
      isInkoopfactuur: { type: 'boolean', description: 'true als het bijgevoegde bestand daadwerkelijk een inkoopfactuur is (leverancier, bedrag, doorgaans een factuur-/ordernummer); false bij reclame, een productfoto, een screenshot zonder factuurgegevens of iets anders dat geen factuur is.' },
      leverancier: { type: 'string', description: 'Naam van de leverancier (de partij die de factuur heeft gestuurd).' },
      leveranciersfactuurnummer: { type: 'string', description: 'Het factuurnummer zoals de leverancier het zelf op de factuur heeft gezet.' },
      omschrijving: { type: 'string', description: 'Korte omschrijving van de gekochte goederen/diensten, bv. "Hout en bevestigingsmateriaal".' },
      prijsregels: {
        type: 'array',
        maxItems: 8,
        description: 'Eén of meer prijsregels, elk met een eigen btw-percentage — zie de systeeminstructie. Meestal is één regel genoeg; splits alleen op bij écht gemengde btw-tarieven op dezelfde factuur.',
        items: {
          type: 'object',
          properties: {
            omschrijving: { type: 'string', description: 'Korte omschrijving van dit onderdeel/deze regel, bv. "Bouwmaterialen" of "Pallets/statiegeld".' },
            bedrag: { type: 'number', description: 'Bedrag van deze regel, exclusief btw, als getal met een punt als decimaalteken (geen euroteken). Negatief bij een creditfactuur/creditnota — zie de systeeminstructie.' },
            btwPercentage: { type: 'number', enum: [0, 9, 21], description: 'Btw-percentage van deze regel (0 bij btw verlegd/geen btw).' }
          },
          required: ['omschrijving', 'bedrag', 'btwPercentage']
        }
      },
      btwSoort: { type: 'string', enum: ['normaal', 'verlegd', 'geen_btw'], description: '"verlegd" als de factuur vermeldt dat de btw verlegd is naar de afnemer, "geen_btw" als er om een andere reden geen btw wordt berekend (bv. kleineondernemersregeling), anders "normaal".' },
      grootboekCategorie: { type: 'string', enum: GROOTBOEK_CATEGORIEEN, description: 'De best passende kostencategorie uit de vaste lijst — een voorstel, de gebruiker kan dit nog aanpassen.' },
      factuurdatum: { type: 'string', description: 'Factuurdatum in YYYY-MM-DD formaat.' },
      aiOpmerking: { type: 'string', description: 'Korte tip/opmerking als er iets opvalt dat de moeite waard is om te melden (bv. twijfel over de categorie, onduidelijke bedragen, onvolledige factuur). Leeg laten als er niets bijzonders is.' },
      factuurpartij: { type: 'string', enum: ['jl', 'rola'], description: 'Voor welk van de twee bedrijven (JL Allround Timmerwerken of Rola Timmerwerken) deze inkoopfactuur is, gebaseerd op naar wie de factuur geadresseerd is. Weglaten als dat niet duidelijk uit de factuur blijkt — niet gokken.' },
      grootboeknummerVoorstellen: {
        type: 'array',
        maxItems: 3,
        description: 'Maximaal 3 rekeningnummers uit het rekeningschema van de gekozen factuurpartij die het best passen bij deze inkoopfactuur, beste voorstel eerst — zie de systeeminstructie.',
        items: {
          type: 'object',
          properties: {
            nummer: { type: 'string', description: 'Het rekeningnummer, exact zoals in het meegegeven rekeningschema.' },
            reden: { type: 'string', description: 'Hele korte reden waarom dit past (een paar woorden).' }
          },
          required: ['nummer']
        }
      }
    },
    // Alleen isInkoopfactuur is altijd verplicht — bij false (geen factuur)
    // horen de overige velden juist leeg te blijven i.p.v. verzonnen te
    // worden, dus die kunnen niet ook verplicht zijn.
    required: ['isInkoopfactuur']
  }
};

async function ontleedInkoopfactuur({ base64Data, mediaType }) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    const err = new Error('ANTHROPIC_API_KEY niet geconfigureerd');
    err.code = 'NO_API_KEY';
    throw err;
  }

  const client = new Anthropic({ apiKey });

  // Een binnengekomen bestand kan een content-type met extra parameters
  // meekrijgen (bv. "application/pdf;charset=binary" van een mailserver) —
  // een strikte gelijkheidscheck zou dat dan mislezen als afbeelding en
  // Claude's API zou zo'n media_type meteen afwijzen. Alleen het begin van
  // de waarde telt.
  const mediaTypeBasis = String(mediaType || '').toLowerCase().split(';')[0].trim();
  const bestandsBlock = mediaTypeBasis === 'application/pdf'
    ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: base64Data } }
    : { type: 'image', source: { type: 'base64', media_type: mediaTypeBasis || 'image/jpeg', data: base64Data } };

  const response = await client.messages.create({
    model: 'claude-sonnet-5',
    max_tokens: 1024,
    system: SYSTEM_PROMPT,
    tools: [TOOL],
    tool_choice: { type: 'tool', name: 'inkoopfactuur_gegevens' },
    messages: [{
      role: 'user',
      content: [bestandsBlock, { type: 'text', text: 'Haal de gegevens uit deze inkoopfactuur.' }]
    }]
  });

  const toolUse = response.content.find((block) => block.type === 'tool_use');
  if (!toolUse || !toolUse.input) {
    throw new Error('Geen resultaat ontvangen van Claude');
  }
  const gegevens = toolUse.input;

  // Nooit een gehallucineerd rekeningnummer laten doorsijpelen — alleen
  // nummers die écht in het rekeningschema van de gekozen factuurpartij
  // voorkomen tellen mee, met de naam er verplicht bij uit onze eigen lijst
  // (niet wat Claude zelf typte), zodat wat je straks naar Snelstart stuurt
  // altijd op een bestaande rekening wijst. Geen (herkende) factuurpartij ==
  // geen schema om tegen te controleren == geen voorstellen.
  const chart = grootboekrekeningenVoor(gegevens.factuurpartij);
  gegevens.grootboeknummerVoorstellen = Array.isArray(gegevens.grootboeknummerVoorstellen)
    ? gegevens.grootboeknummerVoorstellen
        .map((v) => chart.find((r) => r.nummer === String(v && v.nummer)))
        .filter(Boolean)
        .slice(0, 3)
    : [];

  return gegevens;
}

// Voor als je bij een inkoopfactuur alsnog van bedrijf wisselt (bv. AI dacht
// JL, maar het blijkt Rola): het eerder gekozen rekeningnummer hoort bij het
// oude rekeningschema en kan dus niet zomaar overgenomen worden. Probeert
// eerst een rekening met exact dezelfde naam in het nieuwe schema (goedkoop,
// geen AI-aanroep nodig); vindt hij die niet, dan laat Claude op basis van de
// omschrijving de best passende rekening uit het nieuwe schema kiezen.
async function zoekVergelijkbareRekening({ omschrijving, huidigeNaam, naarChart }) {
  if (!naarChart.length) return null;

  if (huidigeNaam) {
    const naamTreffer = naarChart.find((r) => r.naam.toLowerCase() === huidigeNaam.toLowerCase());
    if (naamTreffer) return naamTreffer;
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return null;

  const client = new Anthropic({ apiKey });
  const lijstTekst = naarChart.map((r) => r.nummer + ' — ' + r.naam).join('\n');
  const response = await client.messages.create({
    model: 'claude-sonnet-5',
    max_tokens: 256,
    system: 'Je kiest voor RJ Bouwgroep (bouwbedrijf) het best passende grootboeknummer uit een rekeningschema voor een inkoopfactuur, gebaseerd op de omschrijving. Kies alleen een nummer dat letterlijk in de meegegeven lijst voorkomt.',
    tools: [{
      name: 'kies_rekening',
      description: 'Het best passende rekeningnummer uit de meegegeven lijst.',
      input_schema: {
        type: 'object',
        properties: { nummer: { type: 'string', description: 'Exact het rekeningnummer uit de meegegeven lijst.' } },
        required: ['nummer']
      }
    }],
    tool_choice: { type: 'tool', name: 'kies_rekening' },
    messages: [{
      role: 'user',
      content: 'Omschrijving van de inkoopfactuur: "' + (omschrijving || huidigeNaam || '(geen omschrijving)') + '"\n\nRekeningschema:\n' + lijstTekst + '\n\nWelk rekeningnummer past het beste?'
    }]
  });

  const toolUse = response.content.find((block) => block.type === 'tool_use');
  const nummer = toolUse && toolUse.input && toolUse.input.nummer;
  return naarChart.find((r) => r.nummer === String(nummer)) || null;
}

module.exports = { ontleedInkoopfactuur, zoekVergelijkbareRekening };
