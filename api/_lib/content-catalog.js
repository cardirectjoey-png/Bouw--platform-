// Lijst van bestaande dienst- en blogpagina's op de site, met een korte
// omschrijving per pagina. Dient als vaste "kies uit deze lijst"-bron voor
// de AI-suggesties in de offerte-mail (zie offerte-suggesties-ai.js) zodat
// er nooit een verzonnen of niet-bestaande link in een klantmail terecht kan
// komen.

const CONTENT_CATALOG = [
  { url: '/aanbouw-uitbouw.html', title: 'Aanbouw & uitbouw', description: 'Dienstpagina met aanbouwcalculator en richtprijzen voor een aanbouw of uitbouw.' },
  { url: '/badkamers.html', title: 'Badkamers', description: 'Dienstpagina met badkamercalculator, van sloop tot laatste kitnaad.' },
  { url: '/complete-verbouwing.html', title: 'Complete verbouwing', description: 'Dienstpagina voor een complete woningverbouwing, één aanspreekpunt van sloop tot oplevering.' },
  { url: '/garage-bouwen.html', title: 'Garage bouwen', description: 'Dienstpagina voor het laten bouwen van een vrijstaande garage.' },
  { url: '/keukens.html', title: 'Keukens', description: 'Dienstpagina voor een nieuwe keuken met bouwkundige aanpassingen zoals een muurdoorbraak.' },
  { url: '/kozijnen-deuren.html', title: 'Kozijnen & deuren', description: 'Dienstpagina voor nieuwe kozijnen en deuren in hout, aluminium of kunststof.' },
  { url: '/nieuwbouw.html', title: 'Nieuwbouw', description: 'Dienstpagina voor het laten bouwen van een nieuwbouwwoning.' },
  { url: '/overkappingen.html', title: 'Overkappingen', description: 'Dienstpagina voor een houten overkapping op maat voor in de tuin.' },
  { url: '/staalconstructies.html', title: 'Staalconstructies', description: 'Dienstpagina voor staalconstructies bij muurdoorbraken en dragende wanden.' },
  { url: '/tuinhuis-berging.html', title: 'Tuinhuis & berging', description: 'Dienstpagina voor een tuinhuis of berging op maat in hout.' },
  { url: '/vloeren.html', title: 'Vloeren', description: 'Dienstpagina voor een nieuwe tegelvloer of pvc-vloer.' },
  { url: '/diensten.html', title: 'Al onze diensten', description: 'Overzicht van alle diensten van RJ Bouwgroep, voor als niets specifieks aansluit.' },
  { url: '/blog/aanbouw-kosten.html', title: 'Aanbouw kosten & richtprijzen', description: 'Blog: richtprijzen, kostenfactoren en veelgemaakte fouten bij het begroten van een aanbouw.' },
  { url: '/blog/badkamer-kosten.html', title: 'Badkamer kosten & richtprijzen', description: 'Blog: richtprijzen, kostenfactoren en veelgemaakte fouten bij het begroten van een badkamer.' },
  { url: '/blog/badkamer-verbouwen-checklist.html', title: 'Badkamer verbouwen: checklist', description: 'Blog: richtprijzen, IP-waarden voor verlichting en een complete checklist voor een badkamerverbouwing.' },
  { url: '/blog/complete-verbouwing-proces.html', title: 'Complete verbouwing: het proces', description: 'Blog: het 5-stappenproces, realistische doorlooptijden en veelgemaakte fouten bij een complete verbouwing.' },
  { url: '/blog/keuken-kosten.html', title: 'Keuken kosten & richtprijzen', description: 'Blog: richtprijzen, kostenfactoren en veelgemaakte fouten bij het begroten van een nieuwe keuken.' }
];

module.exports = { CONTENT_CATALOG };
