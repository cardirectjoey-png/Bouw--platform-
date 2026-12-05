// Rekeningschema (Snelstart-grootboeknummers) per bedrijf, voor het
// automatisch voorstellen en handmatig kiezen van het juiste boekingsnummer
// bij een inkoopfactuur — zodat een factuur straks in één keer goed naar
// Snelstart doorgezet kan worden i.p.v. daar nog handmatig ingeboekt te
// moeten worden. Rola Timmerwerken en JL Allround Timmerwerken hebben allebei
// een eigen boekhouding met eigen nummering, ook waar de omschrijvingen op
// elkaar lijken.
//
// Enige bron van deze data: de AI-uitlezing (inkoop-factuur-ai.js) en de
// omzetting bij het wisselen van bedrijf (documenten.js) gebruiken dit
// bestand rechtstreeks; dashboard.html haalt dezelfde lijst op via
// GET /api/documenten?grootboekrekeningen=1 in plaats van een eigen kopie bij
// te houden, dus een wijziging hier is meteen overal zichtbaar.
//
// LET OP: beide lijsten hieronder komen uit (mogelijk afgekapte)
// schermafbeeldingen van de gebruiker — controleer of er geen rijen
// ontbreken zodra een volledige lijst als tekst is aangeleverd.
const { BEDRIJVEN: FACTUUR_BEDRIJVEN } = require('./factuur-template');

const GROOTBOEKREKENINGEN = {
  jl: [
    { nummer: '1300', naam: 'Debiteuren' },
    { nummer: '1602', naam: 'Btw af te dragen hoog (verkopen)' },
    { nummer: '1604', naam: 'Btw af te dragen verlegd (verkopen)' },
    { nummer: '1612', naam: 'Btw te vorderen hoog (inkopen)' },
    { nummer: '1614', naam: 'Btw te vorderen verlegd (verkopen)' },
    { nummer: '1620', naam: 'Btw afdracht' },
    { nummer: '2100', naam: 'Tussenrekening balans' },
    { nummer: '4090', naam: 'Diverse pesoneelskosten' },
    { nummer: '4105', naam: 'Abonnementskosten' },
    { nummer: '4315', naam: 'Telefoon/fax' },
    { nummer: '4325', naam: 'Administratiekosten' },
    { nummer: '4400', naam: 'Autokosten' },
    { nummer: '4401', naam: 'rente autokosten financiering' },
    { nummer: '4411', naam: 'Reparatie en onderhoudskosten auto,s' },
    { nummer: '4412', naam: 'Verzekeringen' },
    { nummer: '4602', naam: 'Bankkosten' },
    { nummer: '4610', naam: 'Gereedschapkosten' },
    { nummer: '4620', naam: 'Materiaalkosten' },
    { nummer: '4640', naam: 'Werkkleding' },
    { nummer: '4690', naam: 'Diverse Algemene kosten' },
    { nummer: '8002', naam: 'Verkopen hoog' }
  ],
  rola: [
    { nummer: '1100', naam: 'A.B.N.-Amro nr. 47.79.88.334.' },
    { nummer: '1210', naam: 'btw op inkopen hoog' },
    { nummer: '1260', naam: 'verkoopbtw hoog' },
    { nummer: '1270', naam: 'btw op verkopen laag' },
    { nummer: '1299', naam: 'btw afdrachten' },
    { nummer: '1600', naam: 'debiteuren lopend boekjaar' },
    { nummer: '1604', naam: 'BTW af tedragen verlegd ( verkopen )' },
    { nummer: '1614', naam: 'BTW te vorderen verlegd ( verkopen)' },
    { nummer: '4090', naam: 'diverse personeelskosten' },
    { nummer: '4103', naam: 'telefoonkosten' },
    { nummer: '4105', naam: 'administratiekosten' },
    { nummer: '4409', naam: 'Autobelasting' },
    { nummer: '4410', naam: 'brandstofkosten' },
    { nummer: '4411', naam: 'reparatie- en onderhoudskosten auto\'s' },
    { nummer: '4490', naam: 'diverse autokosten' },
    { nummer: '4602', naam: 'bankkosten' },
    { nummer: '4610', naam: 'Gereedschapkosten' },
    { nummer: '4620', naam: 'Materiaalkosten' },
    { nummer: '4635', naam: 'Verzekeringskosten' },
    { nummer: '4690', naam: 'diverse algemene kosten' },
    { nummer: '8001', naam: 'Verkopen hoog' }
  ]
};

function grootboekrekeningenVoor(factuurpartij) {
  return GROOTBOEKREKENINGEN[factuurpartij] || [];
}

function grootboekrekeningNaam(factuurpartij, nummer) {
  const rekening = grootboekrekeningenVoor(factuurpartij).find((r) => r.nummer === String(nummer));
  return rekening ? rekening.naam : null;
}

module.exports = {
  GROOTBOEKREKENINGEN,
  BEDRIJVEN: FACTUUR_BEDRIJVEN,
  grootboekrekeningenVoor,
  grootboekrekeningNaam
};
