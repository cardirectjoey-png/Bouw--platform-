// Gedeelde databasehelper. Gebruikt de Postgres-database die je in Vercel
// onder Storage aan dit project koppelt (Neon-integratie). Vercel zet dan
// automatisch de env var DATABASE_URL (of POSTGRES_URL) klaar. Maakt de
// benodigde tabellen aan als ze nog niet bestaan, zodat er geen losse
// migratiestap nodig is.

const { neon } = require('@neondatabase/serverless');

const connectionString = process.env.DATABASE_URL || process.env.POSTGRES_URL;
const sql = connectionString ? neon(connectionString, { fullResults: true }) : null;

let schemaReady = null;

function ensureSchema() {
  if (!sql) {
    return Promise.reject(new Error('Geen DATABASE_URL/POSTGRES_URL geconfigureerd'));
  }
  if (!schemaReady) {
    // Alle migraties in één HTTP-round-trip (transactie) i.p.v. na elkaar:
    // dat laatste kostte op een koude serverless-start (bv. bij het openen
    // van een offertelink) al snel een paar honderd ms per losse query.
    schemaReady = sql.transaction([
      sql`
        CREATE TABLE IF NOT EXISTS aanvragen (
          id SERIAL PRIMARY KEY,
          naam TEXT NOT NULL,
          telefoonnummer TEXT,
          email TEXT,
          postcode_plaats TEXT,
          dienst TEXT,
          gewenste_periode TEXT,
          indicatie_budget TEXT,
          omschrijving_project TEXT,
          status TEXT NOT NULL DEFAULT 'Nieuw',
          datum_binnengekomen TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `,
      // Korte AI-samenvatting van de aanvraag voor op de leadkaart in het
      // dashboard (op verzoek gegenereerd, zie aanvraag-ai.js), zodat je niet
      // steeds de hele vrije-tekst-omschrijving hoeft te lezen.
      sql`ALTER TABLE aanvragen ADD COLUMN IF NOT EXISTS ai_samenvatting TEXT`,
      sql`
        CREATE TABLE IF NOT EXISTS klanten (
          id SERIAL PRIMARY KEY,
          klantnaam TEXT NOT NULL,
          telefoonnummer TEXT,
          email TEXT,
          adres TEXT,
          postcode TEXT,
          stad TEXT,
          project TEXT,
          status TEXT,
          notities TEXT,
          aangemaakt_op TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `,
      sql`ALTER TABLE klanten ADD COLUMN IF NOT EXISTS postcode TEXT`,
      sql`ALTER TABLE klanten ADD COLUMN IF NOT EXISTS stad TEXT`,
      // Bepaalt welk bedrijf (Rola Timmerwerken of JL Allround Timmerwerken)
      // op de facturen van deze klant komt te staan.
      sql`ALTER TABLE klanten ADD COLUMN IF NOT EXISTS factuurpartij TEXT NOT NULL DEFAULT 'rola'`,
      sql`
        CREATE TABLE IF NOT EXISTS offertes (
          id SERIAL PRIMARY KEY,
          klant_id INTEGER NOT NULL REFERENCES klanten(id) ON DELETE CASCADE,
          offerte_nummer TEXT,
          token TEXT NOT NULL UNIQUE,
          offerte_html TEXT NOT NULL,
          bedrag TEXT,
          status TEXT NOT NULL DEFAULT 'Open',
          aangemaakt_op TIMESTAMPTZ NOT NULL DEFAULT now(),
          geaccepteerd_op TIMESTAMPTZ,
          geaccepteerd_ip TEXT,
          verzonden_op TIMESTAMPTZ
        )
      `,
      sql`ALTER TABLE offertes ADD COLUMN IF NOT EXISTS verzonden_op TIMESTAMPTZ`,
      // Bewaart de losse prijsregels (omschrijving/bedrag/btw%) als JSON-tekst
      // waaruit de prijssectie van het offertesjabloon is opgebouwd.
      sql`ALTER TABLE offertes ADD COLUMN IF NOT EXISTS prijsregels TEXT`,
      // Werkplanning (Planning-tabblad): oorspronkelijk hooguit één planning
      // per offerte in deze kolom — vervangen door de werkplanningen-tabel
      // hieronder (meerdere planningen per offerte). Kolom blijft bestaan
      // (alleen gebruikt door de eenmalige migratie hieronder), niet meer
      // gelezen/geschreven door de rest van de code.
      sql`ALTER TABLE offertes ADD COLUMN IF NOT EXISTS werkplanning TEXT`,
      // Meerdere werkplanningen per offerte: de hoofdplanning (is_hoofd=true,
      // hooguit één per offerte) is de volledige planning voor de hele
      // projectperiode; detailplanningen (is_hoofd=false) zijn losse,
      // fijnmazigere uitwerkingen van een deelperiode (bv. "week 42") —
      // aangemaakt door vanuit een datum-/weekfilter op de hoofdplanning te
      // kiezen voor "Maak detailplanning van deze periode" en die vervolgens
      // zelfstandig verder te bewerken en op te slaan, zie planningMaak
      // Detailplanning in dashboard.html. Zelfde data-vorm als de oude
      // offertes.werkplanning-kolom hierboven, als JSON-tekst in `data`:
      // { beginDatum, eindDatum, werkzaamheden: [{id,naam}], cellen: {
      // werkzaamheidId: ["YYYY-MM-DD", ...] }, kolomBreedtes }.
      sql`
        CREATE TABLE IF NOT EXISTS werkplanningen (
          id SERIAL PRIMARY KEY,
          offerte_id INTEGER NOT NULL REFERENCES offertes(id) ON DELETE CASCADE,
          is_hoofd BOOLEAN NOT NULL DEFAULT false,
          naam TEXT,
          data TEXT NOT NULL,
          aangemaakt_op TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `,
      sql`CREATE INDEX IF NOT EXISTS werkplanningen_offerte_id_idx ON werkplanningen (offerte_id)`,
      // Eenmalige migratie: een al opgeslagen planning in de oude,
      // enkelvoudige offertes.werkplanning-kolom overzetten als
      // hoofdplanning-rij — alleen als die offerte nog geen rij in
      // werkplanningen heeft (idempotent, draait bij elke koude start
      // opnieuw, maar zet dan niets meer over).
      sql`
        INSERT INTO werkplanningen (offerte_id, is_hoofd, data)
        SELECT id, true, werkplanning FROM offertes
        WHERE werkplanning IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM werkplanningen w WHERE w.offerte_id = offertes.id)
      `,
      // Deelbare, openbare link naar een specifieke planning (hoofd of
      // detail) voor een klant/onderaannemer, zie werkplanning.html en de
      // ?planningToken=-tak in offerte-publiek.js — zelfde opzet als
      // offertes.token/facturen.token, maar hier bewust NULLABLE: een
      // planning krijgt pas een token op het moment dat iemand voor het
      // eerst op "Kopieer deelbare link" klikt (zie werkplanningToken in
      // offertes.js), niet al bij het aanmaken.
      sql`ALTER TABLE werkplanningen ADD COLUMN IF NOT EXISTS token TEXT UNIQUE`,
      // Versiegeschiedenis: vlak vóórdat een planning overschreven wordt
      // (handmatig opslaan, AI opnieuw laten genereren, AI-aanwijzing,
      // volgorde toepassen — alle lopen via opslaanWerkplanningRij in
      // offertes.js) wordt de staat van vóór die wijziging hier bewaard,
      // zodat "Terug naar vorige versie" (het pijltje naast de werkbalk-
      // knop) een ongelukje van een medewerker altijd kan terugdraaien.
      // Zelfde restoren-is-ook-een-wijziging-truc als bij een normale
      // save: het terugzetten snapshot't daardoor vanzelf ook de staat
      // vóór het terugzetten, dus nogmaals op "Terug" klikken herstelt op
      // zijn beurt dáár weer van (een soort ingebouwde redo).
      sql`
        CREATE TABLE IF NOT EXISTS werkplanning_versies (
          id SERIAL PRIMARY KEY,
          werkplanning_id INTEGER NOT NULL REFERENCES werkplanningen(id) ON DELETE CASCADE,
          data TEXT NOT NULL,
          aangemaakt_op TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `,
      sql`CREATE INDEX IF NOT EXISTS werkplanning_versies_werkplanning_id_idx ON werkplanning_versies (werkplanning_id, aangemaakt_op DESC)`,
      // Werkomschrijvingen: losse, AI-gegenereerde checklists per offerte
      // (bv. "Storten", "Elektra", "Loodgieter") — vrije titel + optionele
      // tips als AI-instructie, dan een lijst regels die de medewerker nog
      // kan aanvullen/afvinken/printen. Staan los van werkplanningen (geen
      // dag-rooster maar een checklist) maar horen bij dezelfde offerte en
      // kunnen door meerdere detailplanningen hergebruikt worden (zie
      // planningWerkomschrijvingenToevoegen in dashboard.html, die er een
      // AI-aanwijzing op de planning van maakt i.p.v. een apart datamodel).
      // Zelfde JSON-als-tekst-opslagvorm als werkplanningen.data:
      // { regels: [{ id, tekst, afgevinkt }] }.
      sql`
        CREATE TABLE IF NOT EXISTS werkomschrijvingen (
          id SERIAL PRIMARY KEY,
          offerte_id INTEGER NOT NULL REFERENCES offertes(id) ON DELETE CASCADE,
          titel TEXT NOT NULL,
          tips TEXT,
          data TEXT NOT NULL,
          aangemaakt_op TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `,
      // Onderscheidt een werk-checklist ('werkomschrijving', de oorspronkelijke
      // soort lijst, vandaar de default voor bestaande rijen) van een
      // materialenlijst/bestellijst ('materialen', zie "+ Nieuwe materialen-
      // lijst" in dashboard.html) — verder zelfde tabel/opslagvorm, alleen de
      // AI-prompt en wat tekst in de UI wijken af per categorie.
      sql`ALTER TABLE werkomschrijvingen ADD COLUMN IF NOT EXISTS categorie TEXT NOT NULL DEFAULT 'werkomschrijving'`,
      // Deelbare, openbare link naar één werkomschrijving/materialenlijst
      // (zie werkomschrijving.html en de ?werkomschrijvingToken=-tak in
      // offerte-publiek.js) — zelfde opzet als werkplanningen.token
      // hierboven: NULLABLE, pas gevuld zodra de "Mailen"-knop voor het
      // eerst een link nodig heeft (zie zorgVoorWerkomschrijvingToken in
      // offertes.js).
      sql`ALTER TABLE werkomschrijvingen ADD COLUMN IF NOT EXISTS token TEXT UNIQUE`,
      sql`CREATE INDEX IF NOT EXISTS werkomschrijvingen_offerte_id_idx ON werkomschrijvingen (offerte_id)`,
      sql`
        CREATE TABLE IF NOT EXISTS klant_documenten (
          id SERIAL PRIMARY KEY,
          klant_id INTEGER NOT NULL REFERENCES klanten(id) ON DELETE CASCADE,
          type TEXT NOT NULL DEFAULT 'Overig',
          bestandsnaam TEXT NOT NULL,
          blob_url TEXT NOT NULL,
          geupload_op TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `,
      // "Verwijderen" is een prullenbak: het document verdwijnt uit de
      // normale lijst maar blijft nog 30 dagen herstelbaar (zie
      // verwijderOudePrullenbakDocumenten in documenten.js) voordat het echt
      // (bestand + rij) weg is.
      sql`ALTER TABLE klant_documenten ADD COLUMN IF NOT EXISTS verwijderd_op TIMESTAMPTZ`,
      sql`
        CREATE TABLE IF NOT EXISTS klant_notities (
          id SERIAL PRIMARY KEY,
          klant_id INTEGER NOT NULL REFERENCES klanten(id) ON DELETE CASCADE,
          tekst TEXT NOT NULL,
          aangemaakt_op TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `,
      // Eenmalige migratie: het oude vrije-tekst "notities"-veld op klanten
      // (voordat er losse, gedateerde notities bestonden) overzetten naar een
      // eerste notitie in klant_notities, en daarna leegmaken zodat dit maar
      // één keer per klant gebeurt. Binnen dezelfde transactie, dus de UPDATE
      // ziet altijd het resultaat van de INSERT ervoor.
      sql`
        INSERT INTO klant_notities (klant_id, tekst, aangemaakt_op)
        SELECT id, notities, aangemaakt_op FROM klanten WHERE notities IS NOT NULL AND notities <> ''
      `,
      sql`
        UPDATE klanten SET notities = NULL WHERE notities IS NOT NULL AND notities <> ''
      `,
      sql`
        CREATE TABLE IF NOT EXISTS facturen (
          id SERIAL PRIMARY KEY,
          offerte_id INTEGER NOT NULL REFERENCES offertes(id) ON DELETE CASCADE,
          factuur_nummer TEXT,
          token TEXT NOT NULL UNIQUE,
          omschrijving TEXT,
          prijsregels TEXT NOT NULL,
          bedrag_excl NUMERIC NOT NULL,
          btw_bedrag NUMERIC NOT NULL,
          bedrag_incl NUMERIC NOT NULL,
          status TEXT NOT NULL DEFAULT 'Open',
          datum_factuur DATE NOT NULL DEFAULT CURRENT_DATE,
          vervaldatum DATE,
          betaald_op TIMESTAMPTZ,
          betaalmethode TEXT,
          mollie_payment_id TEXT,
          verzonden_op TIMESTAMPTZ,
          aangemaakt_op TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `,
      // Meerwerkfacturen horen niet bij een offerte (geen percentage van een
      // offertebedrag, gewoon los meerwerk voor een klant) — offerte_id mag
      // dus leeg zijn, met een rechtstreekse klant_id ernaast zodat elke
      // factuur (termijn of meerwerk) altijd zonder omweg via een offerte
      // aan een klant gekoppeld is.
      sql`ALTER TABLE facturen ALTER COLUMN offerte_id DROP NOT NULL`,
      sql`ALTER TABLE facturen ADD COLUMN IF NOT EXISTS klant_id INTEGER REFERENCES klanten(id) ON DELETE CASCADE`,
      sql`
        UPDATE facturen SET klant_id = (SELECT o.klant_id FROM offertes o WHERE o.id = facturen.offerte_id)
        WHERE facturen.klant_id IS NULL AND facturen.offerte_id IS NOT NULL
      `,
      sql`ALTER TABLE facturen ALTER COLUMN klant_id SET NOT NULL`,
      // Creditfactuur: verwijst naar de factuur die hij crediteert. Geen
      // ON DELETE CASCADE hier expres — als een creditfactuur bestaat, mag
      // de originele factuur niet zomaar verdwijnen (de creditering zou dan
      // los in de lucht komen te hangen).
      sql`ALTER TABLE facturen ADD COLUMN IF NOT EXISTS credit_van_factuur_id INTEGER REFERENCES facturen(id)`,
      sql`ALTER TABLE facturen ADD COLUMN IF NOT EXISTS credit_reden TEXT`,
      // Inkoopfacturen (van leveranciers) per klant/project, los van de
      // verkoopfacturen hierboven — samen geven ze de winst per klant (omzet
      // min inkoop), zie de aggregaten in klanten.js.
      sql`
        CREATE TABLE IF NOT EXISTS inkoop_facturen (
          id SERIAL PRIMARY KEY,
          klant_id INTEGER NOT NULL REFERENCES klanten(id) ON DELETE CASCADE,
          leverancier TEXT NOT NULL,
          omschrijving TEXT,
          bedrag_excl NUMERIC NOT NULL,
          btw_percentage NUMERIC NOT NULL DEFAULT 21,
          btw_bedrag NUMERIC NOT NULL,
          bedrag_incl NUMERIC NOT NULL,
          factuurdatum DATE NOT NULL DEFAULT CURRENT_DATE,
          bestandsnaam TEXT,
          blob_url TEXT,
          aangemaakt_op TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `,
      // Inkoopfacturen die automatisch uit een binnengekomen e-mail zijn
      // gehaald (zie de inkoopMailWebhook-route in documenten.js) hebben nog
      // geen klant — die staan met status 'ter_controle' en klant_id NULL in
      // de "ter controle"-sectie van het Inkopen-tabblad totdat iemand ze
      // accepteert (klant kiezen) of verwijdert.
      sql`ALTER TABLE inkoop_facturen ALTER COLUMN klant_id DROP NOT NULL`,
      sql`ALTER TABLE inkoop_facturen ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'bevestigd'`,
      sql`ALTER TABLE inkoop_facturen ADD COLUMN IF NOT EXISTS afzender TEXT`,
      // Voorkomt dubbele rijen als Resend dezelfde webhook-aanroep opnieuw
      // probeert (bv. na een trage/mislukte respons) — NULL (handmatig
      // toegevoegde inkoopfacturen) botst nooit met een unique-constraint.
      sql`ALTER TABLE inkoop_facturen ADD COLUMN IF NOT EXISTS resend_attachment_id TEXT`,
      sql`CREATE UNIQUE INDEX IF NOT EXISTS inkoop_facturen_resend_attachment_id_idx ON inkoop_facturen (resend_attachment_id) WHERE resend_attachment_id IS NOT NULL`,
      // Aanvullende velden zodat een inkoopfactuur later in één keer compleet
      // naar Snelstart door te zetten is: het factuurnummer van de
      // leverancier zelf (voor dubbele-detectie en audit-trail), de
      // btw-soort (in de bouw factureren onderaannemers vaak met verlegde
      // btw — zonder dit onderscheid klopt de btw-aangifte niet), en een
      // grove kostencategorie (later 1-op-1 te mappen naar een Snelstart-
      // grootboekrekening).
      sql`ALTER TABLE inkoop_facturen ADD COLUMN IF NOT EXISTS leveranciersfactuurnummer TEXT`,
      sql`ALTER TABLE inkoop_facturen ADD COLUMN IF NOT EXISTS btw_soort TEXT NOT NULL DEFAULT 'normaal'`,
      sql`ALTER TABLE inkoop_facturen ADD COLUMN IF NOT EXISTS grootboek_categorie TEXT`,
      // Korte AI-tip (bv. twijfel over de gekozen kostencategorie, een
      // onduidelijk bedrag) — alleen gevuld als AI daadwerkelijk iets
      // opmerkelijks zag, puur informatief, niet zelf te bewerken.
      sql`ALTER TABLE inkoop_facturen ADD COLUMN IF NOT EXISTS ai_opmerking TEXT`,
      // Niet elke inkoopfactuur hoort bij een specifieke klant/project (bv.
      // voorraad inkopen, of algemene bedrijfskosten) — klant_id mag dan NULL
      // blijven (al toegestaan sinds de ter-controle-wachtrij hierboven),
      // met dit veld erbij om aan te geven wélke "geen klant"-categorie het
      // is, zodat het overzicht "Voorraad"/"Anders" toont i.p.v. niets. NULL
      // betekent gewoon een normale, aan een klant gekoppelde inkoopfactuur.
      sql`ALTER TABLE inkoop_facturen ADD COLUMN IF NOT EXISTS algemene_categorie TEXT`,
      // Voor welk van de twee bedrijven (zelfde 'rola'/'jl' als klanten.factuurpartij
      // hierboven) deze inkoopfactuur in de boekhouding moet komen — AI leidt dit
      // waar mogelijk af uit naar wie de factuur geadresseerd is, maar blijft
      // aanpasbaar. grootboeknummer is het daadwerkelijke Snelstart-boekingsnummer
      // (bv. "4620"), grootboek_categorie hierboven is alleen de grove,
      // mensvriendelijke kostencategorie — dit is het exacte nummer waarmee het
      // straks naar Snelstart kan. grootboeknummer_voorstellen bewaart de door AI
      // voorgestelde top-3 (nummer+naam) zodat die na het accepteren nog zichtbaar
      // blijven i.p.v. opnieuw uitgerekend te moeten worden.
      sql`ALTER TABLE inkoop_facturen ADD COLUMN IF NOT EXISTS factuurpartij TEXT`,
      sql`ALTER TABLE inkoop_facturen ADD COLUMN IF NOT EXISTS grootboeknummer TEXT`,
      // Zelfde aanpak als prijsregels bij offertes/facturen: JSON als tekst
      // opgeslagen (i.p.v. een jsonb-kolom), zelf ge(de)serialiseerd in
      // documenten.js — geen aparte JSON-kolomtypen door de rest van deze
      // database heen.
      sql`ALTER TABLE inkoop_facturen ADD COLUMN IF NOT EXISTS grootboeknummer_voorstellen TEXT`,
      // Meerdere prijsregels (elk met een eigen btw-percentage) i.p.v. één
      // bedrag_excl/btw_percentage voor de hele factuur — nodig omdat een
      // inkoopfactuur vaak gemengde btw-tarieven bevat (bv. bouwmateriaal op
      // 21% met een los geprijsde pallet/statiegeld-regel op 0%). Zonder dit
      // werd zo'n factuur op één (verkeerd) tarief geforceerd, waardoor het
      // berekende totaal incl. btw niet meer klopte met het echte
      // factuurbedrag. bedrag_excl/btw_bedrag/bedrag_incl blijven bestaan als
      // optelsom over alle regels (voor bestaande sortering/weergave/
      // Snelstart-export), maar de regels zelf zijn nu de bron van de
      // waarheid. Zelfde JSON-als-tekst-aanpak als grootboeknummer_voorstellen
      // hierboven.
      sql`ALTER TABLE inkoop_facturen ADD COLUMN IF NOT EXISTS prijsregels TEXT`,
      // Bijhouden van mislukte dashboard-inlogpogingen per IP, om brute-force
      // wachtwoordpogingen af te remmen (zie api/auth.js). Serverless
      // functies delen geen geheugen tussen invocaties, dus dit moet in de
      // database staan i.p.v. een in-memory teller.
      sql`
        CREATE TABLE IF NOT EXISTS login_pogingen (
          id SERIAL PRIMARY KEY,
          ip TEXT NOT NULL,
          op TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `,
      sql`CREATE INDEX IF NOT EXISTS login_pogingen_ip_op_idx ON login_pogingen (ip, op)`,
      // Rate-limit voor het OPENBARE offerteformulier (zie api/aanvragen.js):
      // elke inzending kost een mail en een AI-aanroep, dus spam per IP
      // afremmen. Rijen ouder dan een dag worden daar meteen opgeruimd.
      sql`
        CREATE TABLE IF NOT EXISTS aanvraag_pogingen (
          id SERIAL PRIMARY KEY,
          ip TEXT NOT NULL,
          op TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `,
      sql`CREATE INDEX IF NOT EXISTS aanvraag_pogingen_ip_op_idx ON aanvraag_pogingen (ip, op)`,
      // Tweede stap van het inloggen (2FA): na een juist wachtwoord wordt
      // hier een (gehashte) 6-cijferige code met korte geldigheid in
      // opgeslagen, gemaild naar de beheer-inbox — zie handleTweedeStap in
      // api/auth.js. pogingen telt foute codes tegen dit specifieke rijtje,
      // zodat een 6-cijferige code niet simpelweg is te brute-forcen.
      sql`
        CREATE TABLE IF NOT EXISTS login_2fa (
          id SERIAL PRIMARY KEY,
          ip TEXT NOT NULL,
          code_hash TEXT NOT NULL,
          pogingen INTEGER NOT NULL DEFAULT 0,
          verloopt_op TIMESTAMPTZ NOT NULL,
          aangemaakt_op TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `,
      // Eén automatische, simpele betalingsherinnering per factuur (geen
      // escalatieladder — bewust maar één vriendelijk berichtje, zie de
      // dagelijkse cron-taak in facturen.js). NULL = nog niet verstuurd.
      sql`ALTER TABLE facturen ADD COLUMN IF NOT EXISTS herinnering1_verzonden_op TIMESTAMPTZ`,
      // Vooraf ingepland termijnschema voor een offerte: op de ingestelde
      // verstuurdatum maakt de dagelijkse cron-taak hier automatisch de
      // factuur van aan en verstuurt 'm — zie factuur_planningen hieronder.
      sql`
        CREATE TABLE IF NOT EXISTS factuur_planningen (
          id SERIAL PRIMARY KEY,
          offerte_id INTEGER NOT NULL REFERENCES offertes(id) ON DELETE CASCADE,
          percentage NUMERIC NOT NULL,
          omschrijving TEXT,
          verstuurdatum DATE NOT NULL,
          vervaldatum DATE NOT NULL,
          status TEXT NOT NULL DEFAULT 'gepland',
          factuur_id INTEGER REFERENCES facturen(id),
          fout TEXT,
          aangemaakt_op TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `,
      sql`CREATE INDEX IF NOT EXISTS factuur_planningen_offerte_id_idx ON factuur_planningen (offerte_id)`,
      sql`CREATE INDEX IF NOT EXISTS factuur_planningen_status_verstuurdatum_idx ON factuur_planningen (status, verstuurdatum)`,
      // Doorzetten naar Snelstart (zie _lib/snelstart.js) gebeurt altijd
      // handmatig, per factuur, vanuit het "Boekhouding"-tabblad — nooit
      // automatisch. snelstart_status is de bron van waarheid voor de
      // dubbel-versturen-blokkade: alleen 'niet_verstuurd' of 'mislukt' mag
      // opnieuw geclaimd worden (atomische UPDATE...WHERE in facturen.js/
      // documenten.js), 'bezig' en 'verstuurd' blokkeren een nieuwe poging.
      // snelstart_boekstuk_id bewaart het boekstuknummer dat Snelstart
      // teruggeeft (audit-trail), snelstart_fout de laatste foutmelding zodat
      // die in het dashboard te zien is na een mislukte poging.
      sql`ALTER TABLE facturen ADD COLUMN IF NOT EXISTS snelstart_status TEXT NOT NULL DEFAULT 'niet_verstuurd'`,
      sql`ALTER TABLE facturen ADD COLUMN IF NOT EXISTS snelstart_verzonden_op TIMESTAMPTZ`,
      sql`ALTER TABLE facturen ADD COLUMN IF NOT EXISTS snelstart_boekstuk_id TEXT`,
      sql`ALTER TABLE facturen ADD COLUMN IF NOT EXISTS snelstart_fout TEXT`,
      sql`ALTER TABLE inkoop_facturen ADD COLUMN IF NOT EXISTS snelstart_status TEXT NOT NULL DEFAULT 'niet_verstuurd'`,
      sql`ALTER TABLE inkoop_facturen ADD COLUMN IF NOT EXISTS snelstart_verzonden_op TIMESTAMPTZ`,
      sql`ALTER TABLE inkoop_facturen ADD COLUMN IF NOT EXISTS snelstart_boekstuk_id TEXT`,
      sql`ALTER TABLE inkoop_facturen ADD COLUMN IF NOT EXISTS snelstart_fout TEXT`,
      // Voor het signaleren van een niet-aangekomen factuurmail (zie de
      // mailStatusWebhook-afhandeling in facturen.js): resend_email_id is het
      // id dat Resend teruggeeft bij het versturen, zodat een latere bounce-/
      // klacht-webhook weer aan déze factuur te koppelen is. mail_bounced_op
      // blijft leeg zolang er niets mis is; wordt gezet zodra Resend meldt
      // dat de mail niet aangekomen is (of als spam geklasseerd werd).
      sql`ALTER TABLE facturen ADD COLUMN IF NOT EXISTS resend_email_id TEXT`,
      sql`ALTER TABLE facturen ADD COLUMN IF NOT EXISTS mail_bounced_op TIMESTAMPTZ`,
      sql`ALTER TABLE facturen ADD COLUMN IF NOT EXISTS mail_bounce_reden TEXT`,
      // AI-geschreven, nette omschrijving van het verrichte meerwerk (uit
      // losse aantekeningen van de medewerker), getoond als apart blok boven
      // de prijstabel op een meerwerkfactuur — zie meerwerk-ai.js en de
      // meerwerkVoorbeeldMaken-actie in facturen.js. Leeg bij termijn-
      // facturen en bij oudere meerwerkfacturen van vóór deze functie.
      sql`ALTER TABLE facturen ADD COLUMN IF NOT EXISTS werkzaamheden_html TEXT`,
      // Urenregistratie: per klant/karwij bijhouden hoeveel uur Ronald/Joey
      // in een week hebben gewerkt. Eén rij = één medewerker, één week, één
      // klant — een medewerker die in dezelfde week op meerdere klanten werkt
      // (zie het Uren-tabblad in dashboard.html) levert dus meerdere rijen op
      // met dezelfde week_start maar een andere klant_id. week_start is altijd
      // de maandag van die week (het dashboard rondt zelf af naar de
      // dichtstbijzijnde maandag), zodat weken onderling te groeperen/
      // vergelijken zijn zonder losse week-/jaarnummers te hoeven bijhouden.
      // Geen koppeling aan een specifieke offerte (zoals bij inkoopfacturen):
      // uren horen bij de klant/het karwij als geheel.
      sql`
        CREATE TABLE IF NOT EXISTS uren_registraties (
          id SERIAL PRIMARY KEY,
          klant_id INTEGER NOT NULL REFERENCES klanten(id) ON DELETE CASCADE,
          medewerker TEXT NOT NULL,
          week_start DATE NOT NULL,
          uren_ma NUMERIC NOT NULL DEFAULT 0,
          uren_di NUMERIC NOT NULL DEFAULT 0,
          uren_wo NUMERIC NOT NULL DEFAULT 0,
          uren_do NUMERIC NOT NULL DEFAULT 0,
          uren_vr NUMERIC NOT NULL DEFAULT 0,
          uren_za NUMERIC NOT NULL DEFAULT 0,
          uren_zo NUMERIC NOT NULL DEFAULT 0,
          omschrijving TEXT,
          aangemaakt_op TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `,
      sql`CREATE INDEX IF NOT EXISTS uren_registraties_klant_id_idx ON uren_registraties (klant_id)`,
      sql`CREATE INDEX IF NOT EXISTS uren_registraties_week_start_idx ON uren_registraties (week_start)`,
      // Meer-/minderwerklijst (Meer-/minderwerk-tabblad): een lopende lijst
      // losse posten per klant, bijgehouden ruim vóórdat (of zonder dat) er
      // ooit een factuur van gemaakt wordt — los van de bestaande
      // meerwerkfacturen hierboven (facturen met offerte_id NULL), die wél
      // meteen een echte factuur zijn. bedrag is positief voor meerwerk,
      // negatief voor minderwerk (zelfde teken-conventie als credit-regels
      // elsewhere, zie prijs-helpers.js).
      sql`
        CREATE TABLE IF NOT EXISTS meerwerk_posten (
          id SERIAL PRIMARY KEY,
          klant_id INTEGER NOT NULL REFERENCES klanten(id) ON DELETE CASCADE,
          omschrijving TEXT NOT NULL,
          bedrag NUMERIC NOT NULL,
          aangemaakt_op TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `,
      sql`CREATE INDEX IF NOT EXISTS meerwerk_posten_klant_id_idx ON meerwerk_posten (klant_id)`,
      // bedrag mag NULL zijn: "bedrag volgt nog" voor werk dat al wel als
      // post vastgelegd wil worden maar waarvan de prijs nog niet bekend is
      // (zie "Bedrag invullen" in dashboard.html) — anders dan een bewust
      // ingevulde 0 (bv. werk dat 1-op-1 tegen ander werk is weggestreept),
      // die wél blijft meetellen als een echte, maar waardeloze regel.
      sql`ALTER TABLE meerwerk_posten ALTER COLUMN bedrag DROP NOT NULL`,
      // Meerwerkformulier: groepeert de regel(s) van één "+ Post toevoegen"-
      // indiening (zie meerwerkpostToevoegen in klanten.js) onder één
      // koppelbare eenheid, met een eigen code (afgeleid van het id, zie
      // meerwerkFormulierCode in facturen.js — geen losse kolom, kan dus
      // nooit uit de pas lopen) en een optionele koppeling aan een offerte
      // van deze klant. Die code is wat je straks bij "Meerwerk factuur
      // aanmaken" kunt kiezen, zodat er automatisch "Meerwerk volgens
      // meerwerkformulier MW-000X" op de factuur komt te staan (zie
      // meerwerkFormulierReferentieHtml in facturen.js). offerte_id is
      // bewust NULLABLE (en zonder CASCADE): niet elke klant met meerwerk
      // heeft al een offerte, en een formulier moet een gekoppelde offerte
      // kunnen overleven als referentie, ook als die ooit verwijderd wordt.
      sql`
        CREATE TABLE IF NOT EXISTS meerwerk_formulieren (
          id SERIAL PRIMARY KEY,
          klant_id INTEGER NOT NULL REFERENCES klanten(id) ON DELETE CASCADE,
          offerte_id INTEGER REFERENCES offertes(id),
          aangemaakt_op TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `,
      sql`CREATE INDEX IF NOT EXISTS meerwerk_formulieren_klant_id_idx ON meerwerk_formulieren (klant_id)`,
      // Een meerwerkformulier is geen momentopname van één indiening, maar
      // verzamelt ALLE posten van een klant/offerte totdat het wordt
      // afgesloten — normaal gesproken blijft er dus gewoon één formulier
      // openstaan en verrekent men alles in één keer aan het eind. Alleen
      // als er tussentijds toch al eens gefactureerd wordt (of men wil
      // bewust een knip aanbrengen) sluit je 'm af, waarna de eerstvolgende
      // "+ Post toevoegen" vanzelf een nieuw formulier aanmaakt (zie
      // zorgVoorOpenMeerwerkFormulier in klanten.js).
      //
      // gesloten_op: stopt nieuwe posten (handmatig via "Formulier
      // afsluiten", of automatisch zodra het formulier op een factuur wordt
      // gebruikt) — zegt niets over of het al gefactureerd is.
      // gefactureerd_op: apart bijgehouden (niet hetzelfde moment als
      // gesloten_op per se, al worden ze in de praktijk wel samen gezet bij
      // het factureren): bepaalt welke formulieren nog te kiezen zijn bij
      // "Meerwerk factuur aanmaken" (zie meerwerkFormulierSelectHtml in
      // dashboard.html) — een al gefactureerd formulier verdwijnt daaruit,
      // zodat hetzelfde werk nooit twee keer gefactureerd kan worden.
      sql`ALTER TABLE meerwerk_formulieren ADD COLUMN IF NOT EXISTS gesloten_op TIMESTAMPTZ`,
      sql`ALTER TABLE meerwerk_formulieren ADD COLUMN IF NOT EXISTS gefactureerd_op TIMESTAMPTZ`,
      // NULLABLE: posten van vóór deze functie (en losse posten zonder
      // formulier) horen bij geen enkel formulier.
      sql`ALTER TABLE meerwerk_posten ADD COLUMN IF NOT EXISTS formulier_id INTEGER REFERENCES meerwerk_formulieren(id) ON DELETE CASCADE`,
      sql`CREATE INDEX IF NOT EXISTS meerwerk_posten_formulier_id_idx ON meerwerk_posten (formulier_id)`,
      // Deelbare, openbare link naar de meer-/minderwerklijst van één klant
      // (zie meerwerklijst.html en de ?meerwerkToken=-tak in
      // offerte-publiek.js) — zelfde opzet als werkplanningen.token/
      // werkomschrijvingen.token: NULLABLE, pas gevuld zodra "Kopieer
      // deelbare link"/"Mail link naar klant" voor het eerst een token nodig
      // heeft (zie zorgVoorMeerwerklijstToken in klanten.js). Eén link per
      // klant (niet per post): de klant ziet steeds de actuele, lopende
      // lijst, geen momentopname.
      sql`ALTER TABLE klanten ADD COLUMN IF NOT EXISTS meerwerklijst_token TEXT UNIQUE`,
      // Vragen/suggesties die een klant op de openbare meerwerklijst-pagina
      // achterlaat (zie meerwerklijst.html) — gelezen_op blijft NULL totdat
      // iemand in het dashboard op "Markeer als gelezen" klikt, zodat
      // nieuwe berichten als badge op het tabblad te zien zijn.
      sql`
        CREATE TABLE IF NOT EXISTS meerwerk_berichten (
          id SERIAL PRIMARY KEY,
          klant_id INTEGER NOT NULL REFERENCES klanten(id) ON DELETE CASCADE,
          tekst TEXT NOT NULL,
          gelezen_op TIMESTAMPTZ,
          aangemaakt_op TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `,
      sql`CREATE INDEX IF NOT EXISTS meerwerk_berichten_klant_id_idx ON meerwerk_berichten (klant_id)`,

      // === Multi-tenant fundament (SaaS-platform, fase 0) ===
      // bedrijven: de "tenants" — straks niet meer alleen RJ Bouwgroep, maar
      // meerdere aangesloten bouwbedrijven die ieder hun eigen, afgeschermde
      // data zien. RJ Bouwgroep wordt hieronder zelf als eerste bedrijf
      // aangemaakt (slug 'rjbouwgroep', is_platformbeheerder=true), zodat er
      // voor de bestaande werking NIETS verandert — alleen een latere
      // aanpassing aan de loginroute gaat hier straks naar kijken. Geen
      // wachtwoord-/brandingkolommen hier nog: die komen in een latere,
      // losse stap (login-per-bedrijf respectievelijk branding), dit hier is
      // bewust alleen het datamodel.
      sql`
        CREATE TABLE IF NOT EXISTS bedrijven (
          id SERIAL PRIMARY KEY,
          naam TEXT NOT NULL,
          slug TEXT NOT NULL UNIQUE,
          is_platformbeheerder BOOLEAN NOT NULL DEFAULT false,
          status TEXT NOT NULL DEFAULT 'actief',
          aangemaakt_op TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `,
      sql`
        INSERT INTO bedrijven (naam, slug, is_platformbeheerder)
        SELECT 'RJ Bouwgroep', 'rjbouwgroep', true
        WHERE NOT EXISTS (SELECT 1 FROM bedrijven WHERE slug = 'rjbouwgroep')
      `,

      // bedrijf_id op elke bedrijfsdata-tabel: rechtstreeks op elke tabel
      // (i.p.v. alleen op klanten en de rest via een join afleiden) zodat
      // geen enkele query straks een join kan "vergeten" om data van het ene
      // bedrijf aan het andere te laten zien — de belangrijkste eis uit het
      // platformonderzoek. Backfill is hier overal hetzelfde: op dit moment
      // hoort letterlijk alles bij RJ Bouwgroep (er is nog maar één
      // bedrijf), dus elke bestaande rij krijgt gewoon dat bedrijf_id. Een
      // index erbij omdat vrijwel elke toekomstige query hierop gaat
      // filteren. Geen ON DELETE CASCADE vanaf bedrijven: een bedrijf
      // "verwijderen" moet via het statusveld (zie hierboven), niet door in
      // één klap al zijn facturen/offertes mee te laten verdwijnen.
      sql`ALTER TABLE aanvragen ADD COLUMN IF NOT EXISTS bedrijf_id INTEGER REFERENCES bedrijven(id)`,
      sql`UPDATE aanvragen SET bedrijf_id = (SELECT id FROM bedrijven WHERE slug = 'rjbouwgroep') WHERE bedrijf_id IS NULL`,
      sql`ALTER TABLE aanvragen ALTER COLUMN bedrijf_id SET NOT NULL`,
      sql`CREATE INDEX IF NOT EXISTS aanvragen_bedrijf_id_idx ON aanvragen (bedrijf_id)`,

      sql`ALTER TABLE klanten ADD COLUMN IF NOT EXISTS bedrijf_id INTEGER REFERENCES bedrijven(id)`,
      sql`UPDATE klanten SET bedrijf_id = (SELECT id FROM bedrijven WHERE slug = 'rjbouwgroep') WHERE bedrijf_id IS NULL`,
      sql`ALTER TABLE klanten ALTER COLUMN bedrijf_id SET NOT NULL`,
      sql`CREATE INDEX IF NOT EXISTS klanten_bedrijf_id_idx ON klanten (bedrijf_id)`,

      sql`ALTER TABLE offertes ADD COLUMN IF NOT EXISTS bedrijf_id INTEGER REFERENCES bedrijven(id)`,
      sql`UPDATE offertes SET bedrijf_id = (SELECT id FROM bedrijven WHERE slug = 'rjbouwgroep') WHERE bedrijf_id IS NULL`,
      sql`ALTER TABLE offertes ALTER COLUMN bedrijf_id SET NOT NULL`,
      sql`CREATE INDEX IF NOT EXISTS offertes_bedrijf_id_idx ON offertes (bedrijf_id)`,

      sql`ALTER TABLE werkplanningen ADD COLUMN IF NOT EXISTS bedrijf_id INTEGER REFERENCES bedrijven(id)`,
      sql`UPDATE werkplanningen SET bedrijf_id = (SELECT id FROM bedrijven WHERE slug = 'rjbouwgroep') WHERE bedrijf_id IS NULL`,
      sql`ALTER TABLE werkplanningen ALTER COLUMN bedrijf_id SET NOT NULL`,
      sql`CREATE INDEX IF NOT EXISTS werkplanningen_bedrijf_id_idx ON werkplanningen (bedrijf_id)`,

      sql`ALTER TABLE werkomschrijvingen ADD COLUMN IF NOT EXISTS bedrijf_id INTEGER REFERENCES bedrijven(id)`,
      sql`UPDATE werkomschrijvingen SET bedrijf_id = (SELECT id FROM bedrijven WHERE slug = 'rjbouwgroep') WHERE bedrijf_id IS NULL`,
      sql`ALTER TABLE werkomschrijvingen ALTER COLUMN bedrijf_id SET NOT NULL`,
      sql`CREATE INDEX IF NOT EXISTS werkomschrijvingen_bedrijf_id_idx ON werkomschrijvingen (bedrijf_id)`,

      sql`ALTER TABLE klant_documenten ADD COLUMN IF NOT EXISTS bedrijf_id INTEGER REFERENCES bedrijven(id)`,
      sql`UPDATE klant_documenten SET bedrijf_id = (SELECT id FROM bedrijven WHERE slug = 'rjbouwgroep') WHERE bedrijf_id IS NULL`,
      sql`ALTER TABLE klant_documenten ALTER COLUMN bedrijf_id SET NOT NULL`,
      sql`CREATE INDEX IF NOT EXISTS klant_documenten_bedrijf_id_idx ON klant_documenten (bedrijf_id)`,

      sql`ALTER TABLE klant_notities ADD COLUMN IF NOT EXISTS bedrijf_id INTEGER REFERENCES bedrijven(id)`,
      sql`UPDATE klant_notities SET bedrijf_id = (SELECT id FROM bedrijven WHERE slug = 'rjbouwgroep') WHERE bedrijf_id IS NULL`,
      sql`ALTER TABLE klant_notities ALTER COLUMN bedrijf_id SET NOT NULL`,
      sql`CREATE INDEX IF NOT EXISTS klant_notities_bedrijf_id_idx ON klant_notities (bedrijf_id)`,

      sql`ALTER TABLE facturen ADD COLUMN IF NOT EXISTS bedrijf_id INTEGER REFERENCES bedrijven(id)`,
      sql`UPDATE facturen SET bedrijf_id = (SELECT id FROM bedrijven WHERE slug = 'rjbouwgroep') WHERE bedrijf_id IS NULL`,
      sql`ALTER TABLE facturen ALTER COLUMN bedrijf_id SET NOT NULL`,
      sql`CREATE INDEX IF NOT EXISTS facturen_bedrijf_id_idx ON facturen (bedrijf_id)`,

      sql`ALTER TABLE inkoop_facturen ADD COLUMN IF NOT EXISTS bedrijf_id INTEGER REFERENCES bedrijven(id)`,
      sql`UPDATE inkoop_facturen SET bedrijf_id = (SELECT id FROM bedrijven WHERE slug = 'rjbouwgroep') WHERE bedrijf_id IS NULL`,
      sql`ALTER TABLE inkoop_facturen ALTER COLUMN bedrijf_id SET NOT NULL`,
      sql`CREATE INDEX IF NOT EXISTS inkoop_facturen_bedrijf_id_idx ON inkoop_facturen (bedrijf_id)`,

      sql`ALTER TABLE factuur_planningen ADD COLUMN IF NOT EXISTS bedrijf_id INTEGER REFERENCES bedrijven(id)`,
      sql`UPDATE factuur_planningen SET bedrijf_id = (SELECT id FROM bedrijven WHERE slug = 'rjbouwgroep') WHERE bedrijf_id IS NULL`,
      sql`ALTER TABLE factuur_planningen ALTER COLUMN bedrijf_id SET NOT NULL`,
      sql`CREATE INDEX IF NOT EXISTS factuur_planningen_bedrijf_id_idx ON factuur_planningen (bedrijf_id)`,

      sql`ALTER TABLE uren_registraties ADD COLUMN IF NOT EXISTS bedrijf_id INTEGER REFERENCES bedrijven(id)`,
      sql`UPDATE uren_registraties SET bedrijf_id = (SELECT id FROM bedrijven WHERE slug = 'rjbouwgroep') WHERE bedrijf_id IS NULL`,
      sql`ALTER TABLE uren_registraties ALTER COLUMN bedrijf_id SET NOT NULL`,
      sql`CREATE INDEX IF NOT EXISTS uren_registraties_bedrijf_id_idx ON uren_registraties (bedrijf_id)`,

      sql`ALTER TABLE meerwerk_posten ADD COLUMN IF NOT EXISTS bedrijf_id INTEGER REFERENCES bedrijven(id)`,
      sql`UPDATE meerwerk_posten SET bedrijf_id = (SELECT id FROM bedrijven WHERE slug = 'rjbouwgroep') WHERE bedrijf_id IS NULL`,
      sql`ALTER TABLE meerwerk_posten ALTER COLUMN bedrijf_id SET NOT NULL`,
      sql`CREATE INDEX IF NOT EXISTS meerwerk_posten_bedrijf_id_idx ON meerwerk_posten (bedrijf_id)`,

      sql`ALTER TABLE meerwerk_formulieren ADD COLUMN IF NOT EXISTS bedrijf_id INTEGER REFERENCES bedrijven(id)`,
      sql`UPDATE meerwerk_formulieren SET bedrijf_id = (SELECT id FROM bedrijven WHERE slug = 'rjbouwgroep') WHERE bedrijf_id IS NULL`,
      sql`ALTER TABLE meerwerk_formulieren ALTER COLUMN bedrijf_id SET NOT NULL`,
      sql`CREATE INDEX IF NOT EXISTS meerwerk_formulieren_bedrijf_id_idx ON meerwerk_formulieren (bedrijf_id)`,

      sql`ALTER TABLE meerwerk_berichten ADD COLUMN IF NOT EXISTS bedrijf_id INTEGER REFERENCES bedrijven(id)`,
      sql`UPDATE meerwerk_berichten SET bedrijf_id = (SELECT id FROM bedrijven WHERE slug = 'rjbouwgroep') WHERE bedrijf_id IS NULL`,
      sql`ALTER TABLE meerwerk_berichten ALTER COLUMN bedrijf_id SET NOT NULL`,
      sql`CREATE INDEX IF NOT EXISTS meerwerk_berichten_bedrijf_id_idx ON meerwerk_berichten (bedrijf_id)`,

      // === Login per bedrijf (SaaS-platform, fase 0, stap 3) ===
      // wachtwoord_hash via pgcrypto (bcrypt) i.p.v. een eigen hash-
      // implementatie in Node. sessie_secret is een eigen, willekeurig
      // geheim per bedrijf (losstaand van het wachtwoord) waarmee sessie-
      // en 2FA-cookies ondertekend worden (zie api/auth.js) — zo hoeft het
      // wachtwoord zelf nergens als cryptografische sleutel te dienen.
      // contact_email is waar de 2FA-code van dit bedrijf naartoe gemaild
      // wordt. RJ Bouwgroep krijgt hieronder automatisch het bestaande
      // DASHBOARD_PASSWORD/NOTIFICATION_EMAIL mee, zodat er voor hen
      // niets verandert aan inloggen — wel moeten ze straks eenmalig
      // opnieuw inloggen, omdat de vorm van het sessiecookie wijzigt.
      sql`CREATE EXTENSION IF NOT EXISTS pgcrypto`,
      sql`ALTER TABLE bedrijven ADD COLUMN IF NOT EXISTS wachtwoord_hash TEXT`,
      sql`ALTER TABLE bedrijven ADD COLUMN IF NOT EXISTS sessie_secret TEXT`,
      sql`ALTER TABLE bedrijven ADD COLUMN IF NOT EXISTS contact_email TEXT`,
      sql`
        UPDATE bedrijven SET sessie_secret = encode(gen_random_bytes(32), 'hex')
        WHERE slug = 'rjbouwgroep' AND sessie_secret IS NULL
      `,
      sql`
        UPDATE bedrijven SET contact_email = ${process.env.NOTIFICATION_EMAIL || 'info@rjbouwgroep.nl'}
        WHERE slug = 'rjbouwgroep' AND contact_email IS NULL
      `,
      sql`
        UPDATE bedrijven SET wachtwoord_hash = crypt(${process.env.DASHBOARD_PASSWORD || ''}, gen_salt('bf'))
        WHERE slug = 'rjbouwgroep' AND wachtwoord_hash IS NULL
      `,

      // === Branding per bedrijf (SaaS-platform, fase 0, stap 5) ===
      // logo_url: logo voor offerte-/factuur-PDF's (lichte achtergrond) en
      // in e-mails die op een lichte kop renderen. logo_url_email: apart
      // logo voor de e-maillayout (donkere kop, zie email-templates.js) —
      // RJ Bouwgroep heeft daarvoor al een los, transparant logo
      // (logo-web.png) naast het PDF-logo (logo-offerte.png); een nieuw
      // bedrijf zonder eigen logo krijgt in plaats daarvan gewoon de
      // bedrijfsnaam als tekst getoond (zie de aanroepende code). Allebei
      // relatieve of absolute URL's: een relatief pad (zoals bij RJ
      // Bouwgroep) wordt door de aanroepende code zelf tegen de juiste
      // basis-URL opgelost waar dat nodig is (e-mail); in de PDF-sjablonen
      // kan een relatief pad rechtstreeks, want die renderen altijd op het
      // eigen domein van dit platform. website_url: optionele link voor de
      // "Bezoek website"-knop op de offerte — zonder ingevulde URL verdwijnt
      // die knop gewoon (zie offerte-template.js).
      sql`ALTER TABLE bedrijven ADD COLUMN IF NOT EXISTS logo_url TEXT`,
      sql`ALTER TABLE bedrijven ADD COLUMN IF NOT EXISTS logo_url_email TEXT`,
      sql`ALTER TABLE bedrijven ADD COLUMN IF NOT EXISTS website_url TEXT`,
      sql`
        UPDATE bedrijven SET logo_url = '/assets/logo-offerte.png'
        WHERE slug = 'rjbouwgroep' AND logo_url IS NULL
      `,
      sql`
        UPDATE bedrijven SET logo_url_email = '/assets/logo-web.png'
        WHERE slug = 'rjbouwgroep' AND logo_url_email IS NULL
      `,
      sql`
        UPDATE bedrijven SET website_url = 'https://www.rjbouwgroep.nl'
        WHERE slug = 'rjbouwgroep' AND website_url IS NULL
      `,

      // === Huisstijl per bedrijf (SaaS-platform, fase 0, stap 6) ===
      // accent_kleur: eigen accentkleur (hex, bv. "#c9a45c") voor knoppen/
      // randen/highlights in e-mails en PDF's. lettertype: sleutel uit de
      // vaste, websafe lijst in _lib/huisstijl.js (nooit een vrij font-
      // family-veld — alleen fonts die garandeerd goed renderen in zowel
      // e-mailclients als de Puppeteer-PDF-render). Allebei NULL toegestaan
      // (geen backfill nodig): de aanroepende code valt dan terug op de
      // bestaande, exacte hardcoded waarden (zie resolveAccentKleur/
      // fontFamilyVoor) — dus geen enkele visuele wijziging voor een bedrijf
      // dat dit nog niet heeft ingesteld, RJ Bouwgroep incluis.
      sql`ALTER TABLE bedrijven ADD COLUMN IF NOT EXISTS accent_kleur TEXT`,
      sql`ALTER TABLE bedrijven ADD COLUMN IF NOT EXISTS lettertype TEXT`,

      // === Opdrachtnemer-gegevens per bedrijf (SaaS-platform, fase 0, stap 7) ===
      // adres/postcode/stad/kvk_nummer/btw_nummer/iban: het eigen bedrijf
      // zoals dat op offertes/facturen moet staan (het "Opdrachtnemer"-blok).
      // RJ Bouwgroep blijft NULL: dat bedrijf heeft een eigen, afwijkend
      // "twee eenmanszaken"-systeem (Rola Timmerwerken/JL Allround
      // Timmerwerken, zie factuurpartij/BEDRIJVEN in factuur-template.js)
      // dat hier bewust niet in past — de aanroepende code gebruikt deze
      // kolommen alleen voor een bedrijf met slug != 'rjbouwgroep' en valt
      // anders terug op het bestaande, hardcoded RJ-sjabloon.
      sql`ALTER TABLE bedrijven ADD COLUMN IF NOT EXISTS adres TEXT`,
      sql`ALTER TABLE bedrijven ADD COLUMN IF NOT EXISTS postcode TEXT`,
      sql`ALTER TABLE bedrijven ADD COLUMN IF NOT EXISTS stad TEXT`,
      sql`ALTER TABLE bedrijven ADD COLUMN IF NOT EXISTS kvk_nummer TEXT`,
      sql`ALTER TABLE bedrijven ADD COLUMN IF NOT EXISTS btw_nummer TEXT`,
      sql`ALTER TABLE bedrijven ADD COLUMN IF NOT EXISTS iban TEXT`,

      // === Algemene voorwaarden per bedrijf (SaaS-platform, fase 0, stap 8) ===
      // voorwaarden_html: de live, goedgekeurde versie die in de offerte-PDF
      // verschijnt. voorwaarden_concept_html: een door AI omgezette versie
      // die nog op goedkeuring wacht (nooit automatisch gepubliceerd, zie
      // _lib/voorwaarden-ai.js en de profielVoorwaardenActie-route in
      // auth.js). voorwaarden_bestand_url: het originele geüploade bestand,
      // altijd bewaard als terugval, ook na publicatie van de HTML-versie.
      // Alle drie NULL voor RJ Bouwgroep: die behoudt de bestaande, volledig
      // hardcoded voorwaardentekst in offerte-template.js.
      sql`ALTER TABLE bedrijven ADD COLUMN IF NOT EXISTS voorwaarden_html TEXT`,
      sql`ALTER TABLE bedrijven ADD COLUMN IF NOT EXISTS voorwaarden_concept_html TEXT`,
      sql`ALTER TABLE bedrijven ADD COLUMN IF NOT EXISTS voorwaarden_bestand_url TEXT`
    ]);
  }
  return schemaReady;
}

module.exports = { sql, ensureSchema };
