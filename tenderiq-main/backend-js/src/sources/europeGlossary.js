"use strict";
/**
 * European languages → English keywords, so national tenders (French, German, Dutch,
 * Norwegian, Finnish, Polish, … Latvian, Estonian, Lithuanian titles) can be matched against the company keyword list
 * (Admin → Keywords, all in English). Nothing is translated for display — these words only
 * decide whether a tender matches and which sectors it shows under.
 *
 * Three kinds of entries:
 *  - "word" entries are whole words ("port" is not "transport" or "portage").
 *  - "start" entries start a word ("portow…", "hydrographi…").
 *  - "part" entries may sit inside a longer word: German / Dutch / Norwegian / Finnish glue
 *    words together ("Nassbaggerarbeiten", "kademuur", "sjøledning", "satamalaituri").
 * A few phrases are removed first so they don't count ("Flughafen" / "luchthaven" /
 * "lufthavn" = airport, not port; "Satamakatu" = a street name).
 *
 * Also: EU CPV codes → English words (every national portal gives CPV codes on most tenders;
 * the code says more than the title).
 */

// [regex body, English words, kind]  kind: 'word' (starts a word) | 'part' (anywhere)
const ENTRIES = [
    /* ---------------- French ---------------- */
    ['dragage|désenvasement|desenvasement|curage portuaire', 'dredging', 'word'],
    ['ports?|portuaires?', 'port', 'word'],
    ['quais?\\b', 'quay berth', 'word'],
    ['pontons?|appontements?|jetées?|estacades?', 'jetty', 'word'],
    ['digues?|brise-lames|épis|enrochements?', 'breakwater coastal protection', 'word'],
    ['travaux maritimes|ouvrages? maritimes?|maritimes?', 'marine maritime', 'word'],
    ['littoral|côtier|côtière|trait de côte|protection du littoral', 'coastal', 'word'],
    ['voies? navigables?|écluses?|canal|canaux', 'waterway navigation', 'word'],
    ['phares?', 'lighthouse', 'word'],
    ['navires?|bateaux?|vedettes?|remorqueurs?', 'vessel', 'word'],
    ['chantier naval|réparation navale', 'shipbuilding ship repair', 'word'],
    ['émissaires?|emissaires?|prises? d.eau', 'outfall pipeline intake pipeline', 'word'],
    ['canalisations?|conduites?|réseaux? d.eau|adduction', 'pipeline water supply', 'word'],
    ['eau potable|alimentation en eau', 'water supply', 'word'],
    ['assainissement|eaux usées', 'water supply', 'word'],
    ['plomberie|sanitaires?', 'plumbing', 'word'],
    ['pieux|pieu|fondations? profondes?|palplanches?', 'piling marine foundation', 'word'],
    ['forage dirigé|forages? horizonta', 'hdd horizontal directional drilling', 'start'],
    ['tunnels?|souterrain', 'tunnelling', 'word'],
    ['ponts?|passerelles?|ouvrages? d.art', 'bridge', 'word'],
    ['voirie|routes?|routières?|chaussées?', 'road', 'word'],
    ['autoroutes?', 'highway', 'word'],
    ['ferroviaires?|voies? ferrées?', 'railway', 'word'],
    ['métro|tramway', 'metro', 'word'],
    ['construction|constructions|travaux de construction|travaux de bâtiment|bâtiments?|réhabilitation|rénovation|extension|gros œuvre|gros-œuvre|génie civil|restructuration', 'construction building', 'word'],
    ['bathymétri|hydrographi|levés? topo', 'hydrographic survey bathymetric survey', 'start'],
    ['câbles? sous-marins?', 'subsea cable', 'word'],
    ['tranchées?', 'trenching', 'word'],

    /* ---------------- German ---------------- */
    ['nassbagger|baggerung|baggergut|unterhaltungsbagger|baggerarbeiten|sedimentmanagement|entschlammung', 'dredging', 'part'],
    ['hafen|häfen|hafenanlage', 'port', 'part'],
    ['kaimauer|kaianlage|kaje|uferwand', 'quay', 'part'],
    ['anleger|anlegestelle|steganlage|bootssteg|fähranleger|schiffsanleger', 'jetty', 'part'],
    ['wellenbrecher|mole\\b|molen\\b|buhne', 'breakwater', 'part'],
    ['küstenschutz|deich|deckwerk|uferschutz|uferbefestigung|ufersicherung|sturmflut', 'coastal protection', 'part'],
    // (not "Wehr": inside Feuerwehr / Bundeswehr; a weir is "Wehranlage")
    ['wasserbau|wasserstraße|wasserstrasse|schleuse|schifffahrt|binnenschiff|wehranlage|stauanlage', 'waterway navigation', 'part'],
    ['spundwand|rammarbeiten|bohrpfahl|pfahlgründung|pfähle|gründungsarbeiten', 'piling marine foundation', 'part'],
    ['rohrleitung|leitungsbau|pipeline|düker|druckleitung|transportleitung', 'pipeline', 'part'],
    ['horizontalbohr|spülbohr|hdd-', 'hdd horizontal directional drilling', 'part'],
    ['tunnel', 'tunnelling', 'part'],
    ['brücke|brücken|überführung', 'bridge', 'part'],
    ['straßenbau|fahrbahn|straßensanierung|straßenerneuerung|gehweg|radweg|verkehrsanlage', 'road', 'part'],
    ['autobahn|bundesstraße|bundesstrasse', 'highway', 'part'],
    ['eisenbahn|gleis|bahnstrecke|stellwerk|bahnübergang', 'railway', 'part'],
    ['u-bahn|stadtbahn|straßenbahn', 'metro', 'part'],
    ['neubau|umbau|sanierung|hochbau|tiefbau|gebäude|errichtung|erweiterung|rohbau|bauleistung|bauarbeiten', 'construction building', 'part'],
    ['trinkwasser|wasserversorgung|wasserleitung|wasserwerk', 'water supply', 'part'],
    ['sanitär|heizung, lüftung|sanitärinstallation', 'plumbing', 'part'],
    ['schiff|schiffe|fahrgastschiff|fähre|barkasse|schute|klappschute', 'vessel', 'part'],
    ['werft', 'shipbuilding ship repair', 'part'],
    ['schlepper', 'tug tugboat', 'part'],
    ['leuchtturm|seezeichen|tonnen', 'lighthouse navigation', 'part'],
    ['peilung|hydrograph|echolot|vermessung', 'hydrographic survey', 'part'],
    ['seekabel|offshore', 'subsea cable offshore', 'part'],
    ['kabelgraben|grabenarbeiten', 'trenching cable trenching', 'part'],
    ['baugrund|geotechni', 'marine geotechnical', 'part'],

    /* ---------------- Dutch ---------------- */
    // Dutch forms only: German "Bagger" alone is an excavator ("Baggerfahrer")
    ['baggeren|baggerwerk|baggerwerkzaamheden|onderhoudsbagger|baggerspecie|baggerdepot', 'dredging', 'part'],
    ['haven', 'port', 'part'],
    ['kademuur|kaden\\b|kade\\b', 'quay', 'part'],
    ['aanlegsteiger|aanlegplaats|ligplaats', 'jetty berth', 'part'],
    ['golfbreker|strekdam', 'breakwater', 'part'],
    ['kustverdediging|dijkversterking|dijk|oeverbescherming|oeververdediging|zandsuppletie', 'coastal protection', 'part'],
    ['waterbouw|vaarweg|vaarwegen|sluis|sluizen|kanaal|watergang', 'waterway navigation', 'part'],
    ['damwand|heiwerk|funderingspalen|palen\\b', 'piling', 'part'],
    ['pijpleiding|persleiding|transportleiding|leidingwerk', 'pipeline', 'part'],
    ['gestuurde boring', 'hdd horizontal directional drilling', 'part'],
    ['brug|bruggen|viaduct', 'bridge', 'part'],
    ['wegonderhoud|wegreconstructie|asfalt|verharding|rijbaan', 'road', 'part'],
    ['snelweg|rijksweg', 'highway', 'part'],
    ['spoor|spoorweg', 'railway', 'part'],
    ['nieuwbouw|renovatie|gebouw|verbouw|bouwkundig|aanbouw', 'construction building', 'part'],
    ['drinkwater|waterleiding', 'water supply', 'part'],
    ['schip|schepen|vaartuig|veerboot|veerpont', 'vessel', 'part'],
    ['scheepswerf|scheepsreparatie', 'shipbuilding ship repair', 'part'],
    ['sleepboot', 'tug tugboat', 'part'],
    ['vuurtoren|vuurtorens|betonning', 'lighthouse navigation', 'word'],

    /* ---------------- Norwegian ---------------- */
    ['mudring|mudre', 'dredging', 'part'],
    ['havn|havne', 'port', 'part'],
    ['kai\\b|kaier|kaien|kaifront|kaianlegg|kaikonstruksjon', 'quay', 'part'],
    // whole words ("OIKONOMOLOGOY" is not a molo)
    ['molo|moloen|moloer|moloanlegg|bølgebryter', 'breakwater', 'word'],
    ['brygge|flytebrygge|ferjekai|ferjeleie|tilleggskai', 'jetty berth', 'part'],
    ['sjøarbeid|marin\\b|marine', 'marine', 'part'],
    ['sjøledning|sjøledninger|undervannsledning', 'marine pipeline subsea pipeline', 'part'],
    ['utslippsledning|utslipp', 'outfall pipeline', 'part'],
    ['inntaksledning|sjøvannsinntak', 'intake pipeline cooling water intake', 'part'],
    ['ledningsanlegg|vann- og avløp|vann og avløp|va-anlegg|vannledning', 'pipeline water supply', 'part'],
    ['peling|peler\\b|spuntvegg|spunt', 'piling', 'part'],
    ['tunnel', 'tunnelling', 'part'],
    ['bru\\b|bruer|brua|broen|bro\\b', 'bridge', 'part'],
    ['vegbygging|veianlegg|veganlegg|fylkesveg|riksveg|asfalt|gang- og sykkelveg', 'road', 'part'],
    ['jernbane|sporveg|banenor', 'railway', 'part'],
    ['nybygg|ombygging|rehabilitering|totalentreprise|byggearbeid|tilbygg', 'construction building', 'part'],
    ['vannforsyning|vannverk', 'water supply', 'part'],
    // whole words: "Båtsfjord" is a town, "Vikingskipet" a stadium
    ['fartøy|fartøyer|fartøyet|båt|båter|båten|skip|skipet|skipene|ferje|ferjer|ferjen|arbeidsbåt|redningsbåt', 'vessel', 'word'],
    ['verft', 'shipbuilding ship repair', 'part'],
    ['slepebåt', 'tug tugboat', 'part'],
    ['fyr\\b|fyrlykt|navigasjonsinnretning', 'lighthouse navigation', 'part'],
    ['kystverket|farled|farvann', 'navigation waterway', 'part'],
    ['sjøkabel', 'subsea cable', 'part'],
    ['dybdemåling|sjømåling|hydrograf', 'hydrographic survey', 'part'],

    /* ---------------- Finnish ---------------- */
    ['ruoppa|ruoppaus', 'dredging', 'part'],
    ['satama', 'port', 'part'],
    ['laituri|laiturin|laiturit', 'quay jetty', 'part'],
    ['aallonmurtaja', 'breakwater', 'part'],
    ['rantarakenne|rantamuuri|rantojen|eroosiosuojaus', 'coastal protection', 'part'],
    // (not "kanava": also a TV / communication channel; not "väylä" alone: "pyöräilyväylä" is a cycle path)
    ['vesiväylä|väylänhoito|meriväylä|kanavan ruoppaus|sulun|sulkuportti', 'waterway navigation', 'part'],
    ['paalutus|paalu', 'piling', 'part'],
    ['putkisto|putkilinja|siirtoviemäri|siirtolinja|vesijohto|runkolinja', 'pipeline', 'part'],
    ['vesihuolto|talousvesi|vedenotto', 'water supply', 'part'],
    ['tunneli', 'tunnelling', 'part'],
    ['silta|sillan|siltojen', 'bridge', 'part'],
    ['katu|kadun|päällyste|tiesuunnitel|tieosuu|kevyen liikenteen', 'road', 'part'],
    ['moottoritie|valtatie', 'highway', 'part'],
    ['rautatie|ratapiha|raide|raitiotie', 'railway', 'part'],
    ['uudisrakennus|peruskorjaus|saneeraus|rakennusurakka|rakentaminen|laajennus', 'construction building', 'part'],
    ['putkiurakka|lvi-', 'plumbing', 'part'],
    // whole words only: "alus" is inside "alustava" (preliminary) and "alusta" (platform)
    ['alus|aluksen|alukset|aluksia|laiva|laivan|laivat|lautta|lautan|vene|veneen|veneet', 'vessel', 'word'],
    ['telakka', 'shipbuilding ship repair', 'part'],
    ['hinaaja', 'tug tugboat', 'part'],
    ['majakka|turvalaite', 'lighthouse navigation', 'part'],
    ['merikaapeli', 'subsea cable', 'part'],
    ['luotaus|syvyysmittaus|hydrografi', 'hydrographic survey', 'part'],

    /* ---------------- Polish (words keep their start, endings change: "start") ---------------- */
    ['pogłębian|bagrowan|odmulan', 'dredging desilting', 'start'],
    ['portu|port|porty|portach|porcie', 'port', 'word'],
    ['portow', 'port', 'start'],
    ['nabrzeż', 'quay', 'start'],
    ['falochron|ostrog', 'breakwater', 'start'],
    ['pomost|pirs|molo\\b|przystań|przystani', 'jetty', 'start'],
    ['umocnien|ochrona brzegu|ochrony brzegu|wybrzeż|opaska brzegowa', 'coastal protection', 'start'],
    // (not "morsk" alone: "Uniwersytet Morski" / "Morski Instytut" are names, not marine works)
    ['hydrotechniczn|budowli morskich|robót morskich|infrastruktury morskiej|portu morskiego|portów morskich|brzegu morskiego', 'marine maritime', 'start'],
    ['śródlądow|droga wodna|drogi wodnej|tor wodny|toru wodnego|śluza|śluzy|kanał', 'waterway navigation', 'start'],
    ['palowan|pale fundament|ścianka szczelna|ścianki szczelnej', 'piling', 'start'],
    ['rurociąg|przewód tłoczny|magistral', 'pipeline', 'start'],
    ['wodociąg|sieci wodociągow|stacji uzdatniania|ujęcie wody|ujęcia wody', 'water supply', 'start'],
    ['kanalizac', 'water supply', 'start'],
    // directional drilling only (not core drilling "przewierty rdzeniowe")
    ['przewiert sterowan|przewiertem sterowanym|przewiertu sterowanego|przewiertem horyzontaln|wiercenie kierunkow', 'hdd horizontal directional drilling', 'start'],
    // whole words: "zmywarka tunelowa" is a dishwasher
    ['tunel|tunelu|tunele|tunelów|tunelem|tunelach', 'tunnelling', 'word'],
    ['most\\b|mostu|mostów|wiadukt|kładk', 'bridge', 'start'],
    ['drog|ulic|jezdni|nawierzchni', 'road', 'start'],
    ['autostrad|ekspresow', 'highway', 'start'],
    ['kolej|torowisk|tramwaj', 'railway', 'start'],
    // (not "metro" alone: in Spanish / Italian it is also the unit "metre")
    ['linii metra|budowy metra|stacji metra|metra warszawskiego', 'metro', 'start'],
    ['budow|przebudow|rozbudow|remont|termomodernizac|modernizac', 'construction building', 'start'],
    ['instalacji wod-kan|instalacja sanitarn|instalacji sanitarn', 'plumbing', 'start'],
    ['statek|statku|jednostk[ai] pływając', 'vessel', 'start'],
    ['stoczni', 'shipbuilding ship repair', 'start'],
    ['holownik', 'tug tugboat', 'start'],
    ['latarni|oznakowania nawigac', 'lighthouse navigation', 'start'],
    ['hydrograf|batymetr|sondaż', 'hydrographic survey', 'start'],
    ['kabla podmorsk|kabel podmorski', 'subsea cable', 'start'],

    /* ---------------- Spanish (whole words / word starts) ---------------- */
    ['dragado|dragados|dragas?', 'dredging', 'word'],
    ['puertos?|portuari[oa]s?', 'port', 'word'],
    ['muelles?|atraques?|amarres?', 'quay berth', 'word'],
    ['pantalanes?|embarcaderos?|pasarela flotante', 'jetty', 'word'],
    ['diques?|escolleras?|rompeolas|espigones?', 'breakwater coastal protection', 'word'],
    ['obras marítimas|obra marítima|marítim[oa]s?', 'marine maritime', 'word'],
    // (not "costa" alone: names / places — "Bernat Costa", "Costa del Sol")
    ['costas|coster[oa]s?|litoral|playas?|regeneración de playa|frente marítimo', 'coastal', 'word'],
    ['emisarios? submarinos?|emisarios?|captación de agua de mar', 'outfall pipeline intake pipeline', 'word'],
    ['conducciones?|tuberías?|colectores?|abastecimiento de agua|red de abastecimiento', 'pipeline water supply', 'word'],
    ['saneamiento|depuradora|edar|alcantarillado', 'water supply', 'word'],
    ['fontanería', 'plumbing', 'word'],
    ['pilotes?|pilotaje|tablestacas?|cimentaciones? profundas?', 'piling marine foundation', 'word'],
    ['perforación horizontal dirigida|perforación dirigida', 'hdd horizontal directional drilling', 'word'],
    ['túnel|túneles|tunel', 'tunnelling', 'word'],
    ['puentes?|pasarelas?|viaductos?', 'bridge', 'word'],
    ['carreteras?|viales?|calzadas?|pavimentación|asfaltado|aglomerado', 'road', 'word'],
    ['autovías?|autopistas?', 'highway', 'word'],
    ['ferroviari[oa]s?|vías? férreas?|tranvía|cercanías', 'railway', 'word'],
    // (not "metro" alone: also the unit, "metro cuadrado")
    ['metro de madrid|metro de barcelona|metro de sevilla|metro de málaga|línea de metro|líneas de metro', 'metro', 'word'],
    ['obras? de construcción|construcción|edificios?|rehabilitación|reforma|ampliación|urbanización', 'construction building', 'word'],
    ['buques?|embarcaciones?|remolcadores?|lanchas?', 'vessel', 'word'],
    ['astilleros?|reparación naval', 'shipbuilding ship repair', 'word'],
    ['faros?|balizamiento|ayudas a la navegación', 'lighthouse navigation', 'word'],
    ['batimetrí|hidrográfic', 'hydrographic survey', 'start'],
    ['cables? submarinos?', 'subsea cable', 'word'],

    /* ---------------- Italian (whole words / word starts) ---------------- */
    ['dragaggio|dragaggi|escavo dei fondali|escavazione', 'dredging', 'word'],
    ['porto|porti|portuale|portuali|darsena|darsene', 'port', 'word'],
    ['banchina|banchine|ormeggio|ormeggi', 'quay berth', 'word'],
    ['pontile|pontili|molo|moli|approdo|approdi', 'jetty', 'word'],
    ['diga foranea|frangiflutti|scogliera|scogliere|pennelli|barriera soffolta', 'breakwater coastal protection', 'word'],
    ['opere marittime|opera marittima|marittim[oaie]', 'marine maritime', 'word'],
    ['difesa costiera|ripascimento|litorale|fascia costiera|erosione costiera', 'coastal protection coastal', 'word'],
    ['condotta sottomarina|condotte sottomarine|scarico a mare|presa a mare', 'marine pipeline outfall pipeline intake pipeline', 'word'],
    ['condotta|condotte|tubazioni?|acquedotto|rete idrica|adduzione', 'pipeline water supply', 'word'],
    ['fognatura|fognature|depuratore|depurazione|impianto idrico', 'water supply', 'word'],
    // (not "idraulico" alone: a truck's hydraulic system)
    ['impianto idraulico|impianti idraulici|impianti idrico-sanitari|impianto idrico-sanitario', 'plumbing', 'word'],
    ['pali|palificata|palificazione|palancole|fondazioni profonde', 'piling marine foundation', 'word'],
    ['perforazione orizzontale|trivellazione orizzontale controllata|toc', 'hdd horizontal directional drilling', 'word'],
    // (not "galleria" alone: also a gallery / shooting range "in galleria")
    ['galleria stradale|gallerie stradali|galleria ferroviaria|gallerie ferroviarie|galleria naturale|tunnel', 'tunnelling', 'word'],
    ['ponte|ponti|viadotto|viadotti|cavalcavia', 'bridge', 'word'],
    ['strada|strade|stradale|stradali|viabilità|asfaltatura|pavimentazione', 'road', 'word'],
    ['autostrada|autostrade|superstrada', 'highway', 'word'],
    ['ferrovia|ferroviari[oaie]|binari|tranvia|tranviaria', 'railway', 'word'],
    ['metropolitana', 'metro', 'word'],
    ['lavori di costruzione|costruzione|edificio|edifici|ristrutturazione|riqualificazione|ampliamento|manutenzione straordinaria|nuova costruzione|edilizi[oa]', 'construction building', 'word'],
    // (not "nave" alone: in Spanish a hall / warehouse — "nave multiusos")
    ['unità navale|unità navali|imbarcazione|imbarcazioni|rimorchiatore|rimorchiatori|motovedetta|motovedette', 'vessel', 'word'],
    ['cantiere navale|cantieri navali|riparazione navale', 'shipbuilding ship repair', 'word'],
    ['faro|fari|segnalamenti marittimi', 'lighthouse navigation', 'word'],
    ['batimetric|idrografic', 'hydrographic survey', 'start'],
    ['cavo sottomarino|cavi sottomarini', 'subsea cable', 'word'],

    /* ---------------- Danish ---------------- */
    ['uddybning|oprensning af havn|klapning|sedimentfjernelse', 'dredging', 'part'],
    ['havn|havne', 'port', 'part'],
    ['kaj\\b|kajen|kajer|kajanlæg|kajstrækning|kajkonstruktion|bolværk', 'quay', 'part'],
    ['mole\\b|molen|moler|bølgebryder', 'breakwater', 'part'],
    ['anløbsbro|bådebro|badebro|ponton|flydebro|færgeleje', 'jetty berth', 'part'],
    ['kystbeskyttelse|kystsikring|diger|digeanlæg|sandfodring', 'coastal protection', 'part'],
    ['spuns|pæleramning|pælefundering|nedramning', 'piling', 'part'],
    ['transportledning|trykledning|ledningsanlæg|ledningsarbejde|forsyningsledning|havledning|udløbsledning', 'pipeline', 'part'],
    ['vandforsyning|vandværk|drikkevand', 'water supply', 'part'],
    ['styret underboring|styret boring', 'hdd horizontal directional drilling', 'part'],
    ['tunnel', 'tunnelling', 'part'],
    ['bro|broen|broer|broerne|brokonstruktion|viadukt', 'bridge', 'word'],
    ['vejanlæg|vejarbejde|vejprojekt|vejbelægning|asfaltering|kørebane|vejforlægning', 'road', 'part'],
    ['motorvej', 'highway', 'part'],
    ['jernbane|sporarbejde|letbane', 'railway', 'part'],
    ['nybyggeri|renovering|ombygning|tilbygning|totalentreprise|hovedentreprise|byggeri|anlægsarbejde', 'construction building', 'part'],
    ['vvs-arbejde|vvs arbejde|vvs-installation', 'plumbing', 'part'],
    ['skib|skibe|fartøj|færge|færger|redningsbåd|arbejdsbåd', 'vessel', 'word'],
    ['skibsværft|værft', 'shipbuilding ship repair', 'part'],
    ['slæbebåd', 'tug tugboat', 'part'],
    ['fyrtårn|afmærkning af sejlløb|sejlrende', 'lighthouse navigation', 'part'],
    ['søkabel|havkabel', 'subsea cable', 'part'],

    /* ---------------- Portuguese (whole words / word starts) ---------------- */
    ['dragagem|dragagens|desassoreamento', 'dredging', 'word'],
    ['porto|portos|portuári[oa]s?|zona portuária|marina|marinas', 'port', 'word'],
    ['cais|ancoradouros?|atracação', 'quay berth', 'word'],
    ['pontões|pontão|passadiço flutuante', 'jetty', 'word'],
    ['molhes?|quebra-mar|quebra-mares|esporões|esporão|enrocamentos?', 'breakwater coastal protection', 'word'],
    ['obras marítimas|obra marítima|marítim[oa]s?', 'marine maritime', 'word'],
    ['orla costeira|costeir[oa]s?|litoral|defesa costeira|alimentação artificial de praias', 'coastal protection coastal', 'word'],
    ['emissário submarino|emissários submarinos|captação de água do mar', 'outfall pipeline intake pipeline', 'word'],
    ['condutas?|adutoras?|redes? de abastecimento|abastecimento de água|redes? de água', 'pipeline water supply', 'word'],
    ['saneamento|águas residuais|etar|drenagem', 'water supply', 'word'],
    ['estacas|estacaria|cortinas? de estacas|fundações indiretas', 'piling marine foundation', 'word'],
    ['túnel|túneis', 'tunnelling', 'word'],
    ['ponte|pontes|viaduto|viadutos|passagem superior', 'bridge', 'word'],
    ['estradas?|arruamentos?|pavimentação|repavimentação|rotunda|rodoviári[oa]s?|beneficiação da en|caminhos? municipa', 'road', 'word'],
    ['autoestrada|auto-estrada', 'highway', 'word'],
    ['ferroviári[oa]s?|via férrea|linha férrea', 'railway', 'word'],
    ['empreitada|empreitadas|construção|reconstrução|reabilitação|requalificação|ampliação|edifício|edifícios', 'construction building', 'word'],
    ['navios?|embarcações?|rebocadores?|lanchas?', 'vessel', 'word'],
    ['estaleiros? nava|reparação naval', 'shipbuilding ship repair', 'start'],
    ['faróis|farol|balizagem', 'lighthouse navigation', 'word'],
    ['batimétric|hidrográfic', 'hydrographic survey', 'start'],

    /* ---------------- Swedish ---------------- */
    ['muddring|muddra|muddrings', 'dredging', 'part'],
    // whole words / word starts only: town names end in -hamn (Kristinehamn, Oskarshamn, Karlshamn)
    ['hamn|hamnen|hamnar|hamnarna|hamnens', 'port', 'word'],
    ['hamnområde|hamnanläggning|hamnbassäng|hamnplan|hamnkaj', 'port', 'start'],
    ['kaj\\b|kajen|kajer|kajkonstruktion|kajanläggning', 'quay', 'part'],
    ['pir\\b|piren|brygga|bryggor|bryggan|flytbrygga|färjeläge', 'jetty berth', 'part'],
    ['vågbrytare', 'breakwater', 'part'],
    ['erosionsskydd|strandskydd|kustskydd|strandfodring', 'coastal protection', 'part'],
    ['sluss|slussar|slussen|kanal\\b|farled|farleden', 'waterway navigation', 'part'],
    ['spont|pålning|pålar\\b|grundläggning', 'piling', 'part'],
    ['va-ledning|va-ledningar|ledningsarbete|ledningsnät|vatten- och avlopp|vatten och avlopp|överföringsledning|sjöledning', 'pipeline water supply', 'part'],
    ['styrd borrning', 'hdd horizontal directional drilling', 'part'],
    ['tunnel', 'tunnelling', 'part'],
    ['bro|broar|bron|broarna|brokonstruktion|viadukt', 'bridge', 'word'],
    ['vägbygge|vägarbete|vägunderhåll|beläggning|gatuarbete|gatuarbeten|vägmarkering|ombyggnad av väg', 'road', 'part'],
    ['motorväg', 'highway', 'part'],
    ['järnväg|spårväg|spårarbete', 'railway', 'part'],
    ['nybyggnad|ombyggnad|tillbyggnad|renovering|byggentreprenad|totalentreprenad|anläggningsarbete|byggnation', 'construction building', 'part'],
    ['vvs-arbete|vvs-entreprenad|vvs-installation', 'plumbing', 'part'],
    ['fartyg|båt|båtar|färja|färjor|arbetsbåt', 'vessel', 'word'],
    ['varv\\b|varvet|fartygsreparation', 'shipbuilding ship repair', 'part'],
    ['bogserbåt', 'tug tugboat', 'part'],
    ['fyr\\b|fyrar|sjömärke|utmärkning', 'lighthouse navigation', 'part'],
    ['sjökabel', 'subsea cable', 'part'],

    /* ---------------- Czech (word starts) ---------------- */
    ['bagrován|bagrovac|odbahněn|odbahnění|těžba sediment', 'dredging', 'start'],
    // port word forms only: "přístavba" is a building extension
    ['přístav|přístavu|přístavy|přístavní|přístavech', 'port', 'word'],
    ['nábřež|nábřeží', 'quay', 'start'],
    ['přístaviště|plovoucí mol|molo\\b', 'jetty', 'start'],
    ['vodní cest|plavební|zdymadl|plavebn', 'waterway navigation', 'start'],
    ['protipovodň', 'waterway coastal protection', 'start'],
    // pile word forms only: "pilot" alone is also English ("Pilot Project"), "pilotáž" piloting
    ['mikropilot|piloty|pilotů|pilotové|pilotového|pilotových|štětov', 'piling', 'start'],
    ['potrubí|kanalizac|výtlačn|řad\\b|vodovodní řad', 'pipeline water supply', 'start'],
    ['vodovod|úpravn[ay] vody|čistírn[ay] odpadních vod|čov\\b', 'water supply', 'start'],
    ['tunel|tunelu|tunely', 'tunnelling', 'word'],
    ['most|mostu|mosty|mostní|lávk', 'bridge', 'start'],
    ['silnic|komunikac|vozovk|chodník|cyklostezk|parkovišt', 'road', 'start'],
    ['dálnic', 'highway', 'start'],
    ['železnic|železniční|trať|tratě|tramvaj', 'railway', 'start'],
    ['stavb|stavební|rekonstrukc|přestavb|výstavb|modernizac|zateplen|novostavb|přístavb', 'construction building', 'start'],
    ['zdravotechnik', 'plumbing', 'start'],
    ['loď|lodi|plavidl', 'vessel', 'start'],

    /* ---------------- Latvian (word starts) ---------------- */
    ['padziļināš|bagarēš|grunts izņemš', 'dredging', 'start'],
    // port word forms only ("lidosta" = airport is one word, so it does not match); not "osta" /
    // "ostu": Estonian "osta" = to buy, "ostu" = purchase
    ['ostas|ostā|ostai|ostām|ostās', 'port', 'word'],
    ['brīvost|ostas teritorij|zvejas ost', 'port', 'start'],
    ['piestātn|krastmal', 'quay berth', 'start'],
    ['mols|mola|molu|moli|molos', 'breakwater jetty', 'word'],
    ['viļņlauž', 'breakwater', 'start'],
    ['krasta nostiprin|krastu nostiprin|krasta aizsardz|piekrast', 'coastal protection', 'start'],
    ['kuģošan|ūdensceļ|slūž|kuģu ceļ', 'waterway navigation', 'start'],
    ['kuģ|laiv', 'vessel', 'start'],
    ['kuģu remont|kuģubūv', 'shipbuilding ship repair', 'start'],
    ['cauruļvad|ūdensvad|spiedvad|kanalizācij|maģistrāl[aā] vad', 'pipeline water supply', 'start'],
    ['ūdensapgād|notekūdeņ|attīrīšanas iekārt|ūdenssaimniec', 'water supply', 'start'],
    ['pāļ|rievsien', 'piling', 'start'],
    ['tunel', 'tunnelling', 'start'],
    ['tilt|satiksmes pārvad', 'bridge', 'start'],
    ['ceļa|ceļu|ceļš|ceļi|ielas|ielu|iela', 'road', 'word'],
    ['autoceļ|asfalt|ietv|gājēju cel|veloceliņ|stāvlauk|seguma atjaunoš|bruģ', 'road', 'start'],
    ['automaģistrāl', 'highway', 'start'],
    ['dzelzceļ|sliež|tramvaj', 'railway', 'start'],
    ['būvdarb|būvniecīb|pārbūv|jaunbūv|rekonstrukc|renovāc|celtniec|ēkas|ēku|energoefektivitāt', 'construction building', 'start'],
    ['santehnik', 'plumbing', 'start'],
    ['bāka|bākas|navigācijas zīm', 'lighthouse navigation', 'word'],

    /* ---------------- Estonian (word parts: Estonian glues words together) ---------------- */
    ['süvendus|süvenda|kaadamis', 'dredging', 'part'],
    ['sadam', 'port', 'part'],
    ['kaimüür|kairajatis|kaiehitis|sildumiskoh', 'quay berth', 'part'],
    // not "kai" alone: Lithuanian "kai" = when
    ['kaid|kaide|kaile|kaist|kaiala', 'quay', 'word'],
    ['paadisild|ujuvsild|slipp|ujuvkai', 'jetty', 'part'],
    ['muul|muuli|muulid|muulide', 'breakwater', 'word'],
    ['lainemurd', 'breakwater', 'part'],
    ['rannakindlust|kaldakindlust|rannikukaitse|kallaskindlust|kaldaerosioon', 'coastal protection', 'part'],
    ['laevatee|veetee|faarvaat', 'waterway navigation', 'part'],
    ['lüüs|lüüsi', 'waterway navigation', 'word'],
    ['laev|paat', 'vessel', 'part'],
    ['laevaremont|laevaehitus|dokk', 'shipbuilding ship repair', 'part'],
    ['torustik|survetoru|veetoru|kanalisatsioon|veevärk|reoveetrass|veetrass', 'pipeline water supply', 'part'],
    ['veevarustus|reoveepuhast|veepuhast|reovee', 'water supply', 'part'],
    ['vaiad|vaiade|vaiatöö|vaiavundament|sulundsein', 'piling', 'part'],
    ['tunnel', 'tunnelling', 'part'],
    // bridge word forms only ("sildid" = signs)
    ['sild|silla|sillad|sildade|silda|sillale|sillatöö', 'bridge', 'word'],
    ['viadukt|jalakäijate sild', 'bridge', 'part'],
    ['tee|teede|maantee|tänav|tänava|tänavate', 'road', 'word'],
    ['teelõig|teekat|kõnnitee|kergliiklustee|asfalt|ristmik|teeremont|teeehitus|tänavavalgust', 'road', 'part'],
    ['raudtee|trammitee|rööbas', 'railway', 'part'],
    ['ehitus|ehitamine|rekonstrueeri|renoveeri|remonttöö|hoone|püstitamin', 'construction building', 'part'],
    ['sanitaartehni|torutöö', 'plumbing', 'part'],
    ['tuletorn|navigatsioonimärk', 'lighthouse navigation', 'part'],

    /* ---------------- Lithuanian (word starts) ---------------- */
    // (not "gilinimas" alone: "žinių gilinimas" = deepening knowledge, a training course)
    ['dugno gilinim|akvatorijos gilinim|gilinimo darb|kanalo gilinim|farvaterio gilinim|dumbl', 'dredging', 'start'],
    // port word forms only ("uostymas" = smelling; "oro uostas" = airport is removed first)
    ['uostas|uosto|uoste|uostui|uostų|uostams|uostuose', 'port', 'word'],
    ['krantin', 'quay berth', 'start'],
    ['prieplauk|pirsas|pirso|švartavimo', 'jetty berth', 'start'],
    ['molas|molo|molų', 'breakwater', 'word'],
    ['bangolauž', 'breakwater', 'start'],
    ['kranto tvirtinim|krantų tvirtinim|kranto apsaug|pakrant', 'coastal protection', 'start'],
    ['vidaus vandens kel|laivyb|šliuz|farvater', 'waterway navigation', 'start'],
    ['laiv|valt', 'vessel', 'start'],
    ['laivų remont|laivų statyb', 'shipbuilding ship repair', 'start'],
    ['vamzdyn|vamzdži|nuotek|kanalizacij|slėgin', 'pipeline water supply', 'start'],
    ['vandentiek|vandenvald|vandens tiekim|vandenruoš', 'water supply', 'start'],
    ['polių|poliai|polius|poliais', 'piling', 'word'],
    ['špunt', 'piling', 'start'],
    ['tunel', 'tunnelling', 'start'],
    ['tilt|viaduk|estakad', 'bridge', 'start'],
    // (not "kelių" alone: also "several"; knee words are removed first)
    ['kelio|kelias|keliai|kelią|gatvės|gatvių|gatvę|gatvė', 'road', 'word'],
    ['kelių rekonstr|kelių remont|kelių tiesim|kelių prieži|kelių dang|šaligatv|asfalt|dviračių tak|automobilių stovėjimo aikštel', 'road', 'start'],
    ['automagistral', 'highway', 'start'],
    ['geležinkel|tramvaj', 'railway', 'start'],
    ['statyb|rekonstrukc|kapitalinis remont|remonto darb|renovac|pastat|modernizav', 'construction building', 'start'],
    ['santechnik', 'plumbing', 'start'],
    ['švytur|navigacinių ženkl', 'lighthouse navigation', 'start'],
];

// Greek: titles are often in capitals without accents, so Greek is matched on text with the
// accents removed and in lower case (word parts). Left out: σκαφ- (σκαφή = digging / σκάφος =
// hull), οδικ- alone (περιοδικ- = periodic), φαρ- (too short).
const GREEK = [
    ['βυθοκορησ|εκβαθυνσ', 'dredging'],
    ['λιμαν|λιμεν', 'port'],
    ['κρηπιδωμα|προβλητ|μωλο|μολου|λιμενοβραχιον', 'quay jetty berth'],
    ['κυματοθραυστ|προσηνεμ|υπηνεμ', 'breakwater'],
    ['ακτογραμμ|παρακτι|διαβρωσ ακτ|προστασια ακτ', 'coastal protection coastal'],
    ['θαλασσι|ναυτιλ', 'marine maritime'],
    ['πλοι|λεμβ|ρυμουλκ', 'vessel'],
    ['καταθλιπτικ|αγωγου|αγωγων|αγωγος', 'pipeline'],
    ['υδρευσ|αποχετευσ|ευαρ|βιολογικου καθαρισμου', 'water supply'],
    ['υδραυλικ', 'plumbing'],
    ['πασσαλ|πασσαλοσανιδ', 'piling'],
    ['σηραγγ', 'tunnelling'],
    ['γεφυρ', 'bridge'],
    ['οδοποι|ασφαλτ|οδοστρωμ|οδικου δικτυου|οδικο δικτυο|πεζοδρομ', 'road'],
    ['σιδηροδρομ|τραμ', 'railway'],
    ['κατασκευ|ανακατασκευ|ανεγερσ|αποκαταστασ|ανακαινισ|επισκευη κτιρ|επισκευη και συντηρηση κτιρ|οικοδομ|κτιρι|ενεργειακη αναβαθμιση', 'construction building'],
    ['υποδομ', 'infrastructure'],
];
const stripGreek = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/ς/g, 'σ');
const GREEK_RX = GREEK.map(([body, en]) => [new RegExp(`(${stripGreek(body)})`, 'u'), en]);
const hasGreek = (s) => /[Ͱ-Ͽ]/.test(String(s || ''));

// Removed before matching: airports / street names that contain a "port" word
// (and city names ending in -haven / -hafen: Bremerhaven, Ludwigshafen … say nothing about the work)
const REMOVE = /saarbrücken\p{L}*|zweibrücken\p{L}*|osnabrück\p{L}*|innsbruck\p{L}*|bad brückenau|brückenau|švyturio g\.|švyturio gatv\p{L}*|piekrastes iel\p{L}*|oro uost\p{L}*|lidost\p{L}*|lennujaam\p{L}*|kelio sąnar\p{L}*|kelių sąnar\p{L}*|kelio protez\p{L}*|kelio endoprotez\p{L}*|sadama tn|sadama tänav|sadama \d|ostas iela|ostas ielā|uosto g\.|uosto gatv\p{L}*|statutární město most|město most|most nad|município do porto|câmara municipal do porto|cidade do porto|universidade do porto|politécnico do porto|área metropolitana do porto|metro do porto|vinho do porto|porto de mós|porto santo|hamngatan|københavns?|frederikshavns?|lufthavn|vejledning|brochure|ayuntamiento de astillero|el astillero|porto cristo|portocolom|puerto real|el puerto de santa maría|puerto del rosario|puerto de la cruz|puertollano|puerto lumbreras|flughafen|flughäfen|luchthaven|lufthavn|lentoasema|lotnisk|aéroport|aeroport|satamakatu|hafenstraße|hafenstrasse|havnegata|havneveien|rue du port|transport|sport|rapport|support|passeport|import|export|bremerhaven|wilhelmshaven|cuxhaven|ludwigshafen|friedrichshafen|offenbach|bremerhafen|scheveningen|harderwijk|zandvoort/giu;

// "\b" only knows a–z: "kaj\b" would match inside Latvian "klīniskajā" (ā is not a–z), so
// every "\b" in the entries means "no letter follows" (any alphabet)
const RX = ENTRIES.map(([raw, en, kind]) => [raw.replace(/\\b/g, '(?![\\p{L}])'), en, kind]).map(([body, en, kind]) => [
    kind === 'word' ? new RegExp(`(^|[^\\p{L}])(${body})(?![\\p{L}])`, 'iu')
        : kind === 'start' ? new RegExp(`(^|[^\\p{L}])(${body})`, 'iu')
            : new RegExp(`(${body})`, 'iu'),
    en,
]);

// CPV code (start of the code) → English words. Longest prefixes are checked first.
const CPV_WORDS = [
    ['45252124', 'dredging'], ['4524131', 'quay'], ['4524132', 'quay'], ['452413', 'jetty'], ['452414', 'dock'], ['452415', 'wharf'],
    ['45241', 'port harbour'], ['45242', 'marine'], ['45243', 'coastal protection breakwater'], ['45244', 'marine maritime'],
    ['45245', 'dredging'], ['45246', 'waterway coastal protection'], ['45247', 'waterway'], ['45248', 'marine'], ['45240', 'marine waterway'],
    ['452311', 'pipeline'], ['452312', 'pipeline'], ['452313', 'pipeline water supply'], ['45231', 'pipeline'],
    ['45232', 'pipeline water supply'], ['452212', 'tunnelling'], ['45221', 'bridge'], ['45233', 'road'], ['4523311', 'highway'],
    ['45234', 'railway'], ['452341', 'railway'], ['4523412', 'metro'], ['4526221', 'piling'], ['452622', 'piling marine foundation'],
    ['45332', 'plumbing'], ['45330', 'plumbing'], ['45210', 'building'], ['45220', 'infrastructure'], ['45200', 'construction'],
    ['45000', 'construction'], ['45', 'construction'], ['65100', 'water supply'], ['34500', 'vessel'], ['34510', 'vessel'],
    ['34520', 'vessel'], ['34512', 'vessel'], ['34513', 'tug tugboat'], ['50240', 'ship repair'], ['63720', 'shipping port'],
    ['63724', 'navigation'], ['63721', 'port'], ['63726', 'shipping'], ['60600', 'shipping'], ['71353', 'hydrographic survey'],
    ['713322', 'marine geotechnical'], ['71351', 'marine geotechnical'], ['3452', 'vessel'], ['35513', 'vessel'],
];
CPV_WORDS.sort((a, b) => b[0].length - a[0].length);

/** English words for CPV codes ("45241000-1", "45252124"). */
function cpvWords(codes) {
    const out = new Set();
    for (const raw of codes || []) {
        const code = String(raw || '').replace(/\D/g, '');
        if (!code) continue;
        const hit = CPV_WORDS.find(([prefix]) => code.startsWith(prefix));
        if (hit) hit[1].split(' ').forEach((w) => out.add(w));
    }
    return [...out].join(' ');
}

/** English keywords for a European-language text. */
function europeKeywords(text) {
    const s = String(text || '').replace(REMOVE, ' ');
    const out = new Set();
    for (const [rx, en] of RX) if (rx.test(s)) out.add(en);
    if (hasGreek(s)) {
        const g = stripGreek(s);
        for (const [rx, en] of GREEK_RX) if (rx.test(g)) out.add(en);
    }
    return [...out].join(' ');
}

module.exports = { europeKeywords, cpvWords };
