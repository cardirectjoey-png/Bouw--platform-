// Rendert opgeslagen offerte-/factuur-HTML naar een echte PDF via een
// headless Chromium (i.p.v. te vertrouwen op de "Opslaan als PDF"-functie
// van de browser van de bezoeker — die voegt daarbij zelf altijd een
// kop-/voettekst toe met paginatitel, tijdstip, de bron-URL en paginanummer,
// wat niets met de factuur/offerte zelf te maken heeft en niet via CSS is
// uit te zetten). Gebruikt door de "Download PDF"-links in het dashboard,
// zie de pdf=1-afhandeling in factuur-publiek.js en offerte-publiek.js.
//
// @sparticuz/chromium levert een Chromium-binary die binnen de grootte- en
// omgevingsbeperkingen van een Vercel/Lambda-serverless-functie past.

// @sparticuz/chromium pakt de systeembibliotheken die Chromium nodig heeft
// (o.a. libnss3.so) alleen uit, en zet LD_LIBRARY_PATH er alleen naar, als
// het zichzelf herkent als "echte" AWS Lambda of Netlify (via specifieke
// env vars — zie build/helper.js in dat pakket). Vercel zet die vars niet,
// waardoor die bibliotheken zonder deze regels nooit worden uitgepakt en
// Chromium meteen crasht met "libnss3.so: cannot open shared object file".
// Door deze vars hier zelf te zetten vóór het inladen van het pakket, laten
// we het zowel de AL2- als de AL2023-bibliotheken meenemen; hieronder
// tellen we vervolgens beide libmappen zelf bij LD_LIBRARY_PATH op, zodat
// het werkt ongeacht welke van de twee de onderliggende Vercel-runtime
// daadwerkelijk nodig heeft.
process.env.AWS_EXECUTION_ENV ??= 'AWS_Lambda_nodejs18.x';
process.env.AWS_LAMBDA_JS_RUNTIME ??= 'nodejs20.x';

const chromium = require('@sparticuz/chromium');
const puppeteer = require('puppeteer-core');

process.env.LD_LIBRARY_PATH = Array.from(new Set(
  ['/tmp/al2/lib', '/tmp/al2023/lib', ...(process.env.LD_LIBRARY_PATH || '').split(':')].filter(Boolean)
)).join(':');

// Eén browser-instance hergebruiken zolang de serverless-functie "warm"
// blijft — een nieuwe Chromium opstarten kost een paar seconden, dat wil je
// niet bij elke download opnieuw doen.
let browserPromise = null;

async function getBrowser() {
  if (!browserPromise) {
    browserPromise = (async () => {
      const executablePath = await chromium.executablePath();
      return puppeteer.launch({
        args: chromium.args,
        defaultViewport: chromium.defaultViewport,
        executablePath,
        headless: chromium.headless
      });
    })().catch((err) => {
      // Bij een mislukte start niet blijven vasthouden aan de kapotte
      // promise — de eerstvolgende aanroep mag opnieuw proberen.
      browserPromise = null;
      throw err;
    });
  }
  return browserPromise;
}

// html: de complete factuur-/offerte-HTML, exact zoals die ook op het
// scherm te zien is. baseUrl: de site-basis-URL (zie getBaseUrl(req) in de
// aanroepende endpoints) — zonder een <base>-tag lost een browser het
// relatieve logo-pad ("/assets/logo-offerte.png") bij page.setContent() niet
// op (er is geen paginanavigatie geweest om een basis-URL van af te leiden),
// waardoor het logo een leeg wit vakje met kapotte-afbeelding-icoon werd.
// Geeft een Buffer met de PDF terug. preferCSSPageSize laat de eigen
// @page-regel van het sjabloon (formaat + marge) bepalen i.p.v. vaste
// Puppeteer-instellingen, zodat factuur- en offertesjabloon (met een iets
// andere marge) allebei automatisch goed worden opgemaakt.
async function renderHtmlToPdf(html, baseUrl) {
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    const htmlMetBasis = baseUrl
      ? html.replace('<head>', `<head><base href="${baseUrl}/">`)
      : html;
    await page.setContent(htmlMetBasis, { waitUntil: 'networkidle0' });
    const pdfBytes = await page.pdf({ printBackground: true, preferCSSPageSize: true });
    // page.pdf() geeft een Uint8Array terug, geen echte Node Buffer — zonder
    // deze omzetting stuurt res.send() hem (afhankelijk van de
    // Vercel-runtime) als JSON van losse bytes i.p.v. als binaire data mee,
    // wat een PDF oplevert die geen enkele viewer kan openen.
    return Buffer.from(pdfBytes);
  } finally {
    await page.close();
  }
}

// Voor een veilige Content-Disposition-bestandsnaam — factuur-/offertenummer
// bevat normaal alleen cijfers, maar niet blind vertrouwen op de databron.
function veiligeBestandsnaam(tekst) {
  return String(tekst || '').replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'document';
}

module.exports = { renderHtmlToPdf, veiligeBestandsnaam };
