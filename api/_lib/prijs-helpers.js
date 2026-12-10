// Gedeelde prijs-/btw-helpers, gebruikt door zowel het offertesjabloon als
// het factuursjabloon (zie offerte-template.js / factuur-template.js) zodat
// de prijssectie er in beide overal identiek en consistent uitziet.

function escHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatEuro(n) {
  return Number(n || 0).toLocaleString('nl-NL', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// Zelfde als "€ " + formatEuro(n), maar met het minteken vóór het euroteken
// ("-€ 123,45" i.p.v. "€ -123,45") — nodig voor creditfacturen, waar
// bedragen negatief zijn.
function formatEuroMetTeken(n) {
  const bedrag = Number(n) || 0;
  return (bedrag < 0 ? '-' : '') + '&euro; ' + formatEuro(Math.abs(bedrag));
}

// prijsregels: [{ omschrijving, bedrag (getal, excl. btw), btwPercentage (21 of 9) }]
// Berekent het subtotaal excl. btw, de btw per tarief en het totaal incl. btw.
function berekenPrijsTotalen(prijsregels) {
  const regels = Array.isArray(prijsregels) ? prijsregels : [];
  let subtotaal = 0;
  const btwPerTarief = {};
  regels.forEach((r) => {
    const bedrag = Number(r.bedrag) || 0;
    // "|| 21" zou een expliciete 0 (0%-btw, bv. verlegde btw) stilzwijgend
    // vervangen door 21% — 0 is falsy in JS. Alleen bij een écht ontbrekend/
    // ongeldig percentage terugvallen op 21%.
    const opgegevenTarief = Number(r.btwPercentage);
    const tarief = opgegevenTarief === 9 || opgegevenTarief === 0 ? opgegevenTarief : 21;
    subtotaal += bedrag;
    btwPerTarief[tarief] = (btwPerTarief[tarief] || 0) + (bedrag * tarief / 100);
  });
  const btwTotaal = Object.values(btwPerTarief).reduce((a, b) => a + b, 0);
  return { subtotaal, btwPerTarief, btwTotaal, totaalIncl: subtotaal + btwTotaal };
}

// Bouwt de HTML voor de prijssectie (regels + subtotaal/btw/totaal), gebruikt
// binnen de gedeelde ".price-box"-stijl van beide sjablonen.
function bouwPrijsSectieHtml(prijsregels) {
  // "!== 0" i.p.v. "> 0": bij een creditfactuur zijn de bedragen negatief
  // (zie het crediterenFactuurId-pad in facturen.js).
  const regels = (Array.isArray(prijsregels) ? prijsregels : []).filter((r) => r && r.omschrijving && Number(r.bedrag) !== 0);
  if (!regels.length) {
    return '<div class="price-empty">Prijs wordt nog aangevuld.</div>';
  }

  const { subtotaal, btwPerTarief, totaalIncl } = berekenPrijsTotalen(regels);

  const regelsHtml = regels.map((r) => (
    '<div class="price-line">' +
      '<span class="price-line-label">' + escHtml(r.omschrijving) + '</span>' +
      '<span class="price-line-btw">' + escHtml(Number(r.btwPercentage) || 21) + '% btw</span>' +
      '<span class="price-line-amount">' + formatEuroMetTeken(r.bedrag) + '</span>' +
    '</div>'
  )).join('');

  const btwRegelsHtml = Object.keys(btwPerTarief).sort(function (a, b) { return b - a; }).map((tarief) => (
    '<div class="price-total-row"><span>Btw ' + escHtml(tarief) + '%</span><span>' + formatEuroMetTeken(btwPerTarief[tarief]) + '</span></div>'
  )).join('');

  return (
    '<div class="price-lines">' + regelsHtml + '</div>' +
    '<div class="price-totals">' +
      '<div class="price-total-row"><span>Subtotaal (excl. btw)</span><span>' + formatEuroMetTeken(subtotaal) + '</span></div>' +
      btwRegelsHtml +
      '<div class="price-total-row price-total-final"><span>Totaal (incl. btw)</span><span>' + formatEuroMetTeken(totaalIncl) + '</span></div>' +
    '</div>'
  );
}

module.exports = { escHtml, formatEuro, formatEuroMetTeken, berekenPrijsTotalen, bouwPrijsSectieHtml };
