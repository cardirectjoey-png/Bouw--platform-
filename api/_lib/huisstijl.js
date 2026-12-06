// Gedeelde huisstijl-helpers voor het bedrijfsprofiel (branding per bedrijf,
// fase 0, stap 6) — gebruikt door email-templates.js, offerte-template.js en
// factuur-template.js.
//
// Lettertype is bewust een vaste, korte lijst van websafe font-stacks, geen
// vrij tekstveld: dit moet zowel in e-mailclients (die externe/@font-face-
// fonts vaak negeren of blokkeren) als in de Puppeteer-PDF-render consistent
// renderen. Een stack die een bedrijf niet heeft, levert op geen enkel
// apparaat een kapotte of lege pagina op — hooguit een net wat ander
// fallback-font.
const LETTERTYPE_OPTIES = {
  arial: { label: 'Arial (standaard)', css: 'Arial,Helvetica,sans-serif' },
  georgia: { label: 'Georgia (klassiek)', css: "Georgia,'Times New Roman',serif" },
  verdana: { label: 'Verdana (ruim)', css: 'Verdana,Geneva,sans-serif' },
  trebuchet: { label: 'Trebuchet MS (modern)', css: "'Trebuchet MS',Tahoma,sans-serif" }
};

const LETTERTYPE_STANDAARD = 'arial';

// Geeft altijd een geldige CSS font-family-stack terug — bij een lege,
// onbekende of ontbrekende sleutel valt dit terug op exact de stack die
// voorheen overal hardcoded stond (Arial,Helvetica,sans-serif), zodat een
// bedrijf zonder gekozen lettertype (RJ Bouwgroep incluis) geen enkele
// visuele wijziging ziet.
function fontFamilyVoor(lettertype) {
  const optie = LETTERTYPE_OPTIES[lettertype];
  return optie ? optie.css : LETTERTYPE_OPTIES[LETTERTYPE_STANDAARD].css;
}

// Berekent een lichtere tint van een accentkleur, voor de "glans"-middenstop
// in de goud-gradients in hero's/knoppen (voorheen een vast, los goudkleurtje
// naast de accentkleur zelf — met een vrij te kiezen accentkleur moet die
// glans meekleuren, anders staat er bv. een losse gouden streep midden in
// een blauwe balk). amount = 0..1, hoeveel lichter (0.25 ≈ een duidelijk
// zichtbare glans, zonder wit te worden).
function lightenHex(hex, amount) {
  const match = /^#([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})$/.exec(hex);
  if (!match) return hex;
  const [r, g, b] = match.slice(1).map((h) => parseInt(h, 16));
  const mix = (kanaal) => Math.round(kanaal + (255 - kanaal) * amount);
  const naarHex = (kanaal) => mix(kanaal).toString(16).padStart(2, '0');
  return `#${naarHex(r)}${naarHex(g)}${naarHex(b)}`;
}

module.exports = { LETTERTYPE_OPTIES, LETTERTYPE_STANDAARD, fontFamilyVoor, lightenHex };
