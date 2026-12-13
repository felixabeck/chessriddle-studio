---
id: repertoires
title: Åpningsrepertoarer
summary: Opprett et repertoar, før det som filer eller som ett tre, importer og legg til linjer, navngi stillinger og jobb med én del, bygg dekning mot en referansedatabase, øv med tidsfordelt repetisjon, behold flere egne svar i én stilling og hold oversikt over åpne varianter og transponeringer. Lister viser linjene under en stilling og stillingene der du har flere egne trekk.
source: ca311f207b359a79
---

Repertoarer er PGN-filer av typen Repertoar som legger fanene {{label:Board.Tabs.Repertoire}} og {{label:Board.Tabs.Practice}} til analysebrettet. Brettet til et repertoar åpnes på {{label:Board.Tabs.Repertoire}}.

For å opprette et repertoar åpner du [[page:new-tab]] og klikker {{label:Home.Card.NewRepertoire.Title}} (eller oppretter en repertoarfil i [[page:library]]). Skriv inn et {{label:Common.Name}}, velg {{label:Common.WHITE}} eller {{label:Common.BLACK}}, velg eller lim inn en PGN under {{label:Home.Card.NewRepertoire.FromPgn}} om ønskelig, og klikk {{label:Common.Create}}. Du kan også importere en PGN fra {{label:Home.Card.ImportGame.Title}} med {{label:Import.SaveToCollection}} på og filtypen {{label:Files.FileType.Repertoire}}.

Bygg repertoaret ditt i fanen {{label:Board.Tabs.Repertoire}}:
- Klikk {{label:Board.Practice.Build.ImportPgn}} for å flette en PGN-fil eller innlimte partier inn i det åpne repertoaret (fungerer både med og uten referansedatabase).
- Angi en {{label:Databases.Settings.ReferenceDatabase}} i [[page:library]] slik at byggeren kan vise trekkfrekvenser og dekning.
- På et tomt repertoar kan du starte fra en av de innebygde malene i {{label:Board.Practice.Build.Presets}} eller legge inn trekk på brettet.
- Marker startstillingen for repertoaret med {{label:Board.Practice.Build.SetAsStart}} (eller høyreklikk et trekk i notasjonen og velg {{label:Menu.MarkAsStart}}). Treningen dekker da bare linjene under denne stillingen. Et repertoar som holdes som ett tre spør ikke etter en start: det rommer hele repertoaret ditt, og {{label:Board.Practice.Build.TrainPart}} trener én del av det i stedet.
- Tabellen viser hvert trekk repertoaret ditt har i den gjeldende stillingen, dine og motstanderens, også før og utenfor starten: navnet når trekket fører til en navngitt stilling, andel, partier og resultater fra referansedatabasen, linjene under det og {{label:Board.Practice.Build.YourCoverage}}. Databasens andre trekk er ett klikk unna under tabellen. Klikk på et trekk i repertoaret ditt for å følge det, eller på et annet trekk for å legge det til. Bruk {{label:Board.Practice.Build.NextGap}} og {{label:Board.Practice.Build.BiggestGap}} for å hoppe til udekkede svar fra motstanderen som er spilt i minst så mange partier som er satt under {{label:Board.Repertoire.Threshold}} i tabellens topp (også i [[setting:repertoire-depth]]).

Øv på repertoaret ditt i fanen {{label:Board.Tabs.Practice}}:
- Klikk {{label:Board.Practice.StartPractice}} for å øve på forfalte og nye stillinger med tidsfordelt repetisjon, eller {{label:Board.Practice.PracticeFullRepertoire}} for å gå gjennom hver stilling i repertoaret.
- Spill det forberedte trekket ditt på brettet. Hvis du står fast etter et feiltrekk, klikker du {{label:Board.Practice.ShowMove}}.
- Se over alle kort med {{label:Board.Practice.ShowAll}}, sjekk historikken med {{label:Board.Practice.ShowLogs}} eller nullstill fremdriften med {{label:Common.Reset}}.
- Treningsframdriften hører til hele repertoarfilen: alle partiene i den deler ett sett med kort. Fanen til et parti trener og teller kortene til det partiet, i partiets egen farge eller, for et parti uten farge, i repertoarets farge. {{label:Common.Reset}} starter alle partiene i filen på nytt, og {{label:Board.Practice.ShowLogs}} viser repetisjonene for hele filen.
- Repertoarer med kort til repetisjon vises også under {{label:Home.Library.Due}} på [[page:new-tab]].
- Konfigurer vurdering av tidsfordelt repetisjon og grenser for nye kort i [[settings-category:repertoire]] ([[setting:practice-grading]], [[setting:practice-new-per-session]]).

I notasjonen på analysebrettet:
- En sidevariant som bare er ett trekk lang får en stiplet ramme som {{label:Notation.OpenVariation}} slik at du ser uferdige grener. Trykk hurtigtasten {{label:Settings.Keybinds.Actions.NEXT_OPEN_VARIATION}} for å hoppe til den neste.
- Når en stilling dukker opp i en annen gren av det samme repertoaret, vises et {{label:Notation.Transposition}}-ikon ved siden av trekket; klikk på det for å hoppe til den andre grenen.
- På slutten av en linje der stillingen fortsetter i en annen gren, går piltasten til høyre videre der. Så lenge du blir i den grenen, tar piltasten til venstre deg tilbake til slutten av linjen du kom fra; etter et klikk et annet sted går den tilbake gjennom den andre grenen.

Flere egne svar:
Et repertoar har ofte mer enn ett eget svar i en stilling, for eksempel to forberedte svar så motstanderen ikke kan forberede seg mot ett. Det er normalt: på trening teller hvert eget svar som repertoaret har i en stilling som riktig, og treningen går videre fra trekket du spilte. En stilling du ser for første gang, lærer det første svaret. Vil du beholde et trekk i repertoaret som en linje du ikke spiller, merk det som en feil (?, ?? eller ?!): treningen teller det da som feil og spør aldri om det.

Lister over treet:
- {{label:Board.Repertoire.Lines.Open}} under tabellen i fanen {{label:Board.Tabs.Repertoire}} viser hver linje under den gjeldende stillingen, én per rad: trekkene nummerert herfra, det dypeste navnet på linjen og antall trekk. Tegnet for trekkomstilling markerer en linje som er lagret i en annen trekkrekkefølge, eller som fortsetter et annet sted i treet. Dobbeltklikk på en linje, eller trykk Enter, for å åpne den på et nytt analysebrett; endringer der endrer ikke repertoaret.
- Klikk på linjer for å velge dem (Shift+klikk for et område, eller {{label:Board.Repertoire.Lines.SelectAll}}) og slett dem samlet. Bekreftelsen sier hvor mange linjer og trekk som forsvinner; {{label:Settings.Keybinds.Actions.UNDO}} (`Ctrl/Cmd+Z`) henter dem tilbake. Slik fjerner du også modellpartier eller andre linjer du ikke vil ha i treet.
- {{label:Board.Repertoire.Replies.Open}} viser stillingene der repertoaret ditt har mer enn ett eget trekk; trekk merket ?, ?? eller ?! teller ikke. Klikk på en stilling eller et av trekkene for å gå dit; listen forblir åpen, så du kan endre eller slette et trekk i notasjonen og fortsette. {{label:Board.Repertoire.Replies.Confirm}} skjuler bare en oppføring i denne listen: filen din og øvingen forblir som de er, og oppføringen vises igjen når trekkene endres. Listen vises bare når du åpner den, og teller ingenting andre steder.

Et repertoar som ett tre:
- Et repertoar kan holdes på to måter: som filer med kapitler (ett parti per kapittel), eller som ett tre i én enkelt fil som inneholder hver linje, kommentar og markering. Begge fungerer likt på brettet: trening, dekning, motstanderforberedelse og Coach leser dem likt.
- For å lage ett tre av filene dine åpner du [[page:library]], velger mappen som inneholder dem (eller velger ingenting, for filene i selve Biblioteket) og klikker {{label:Repertoire.Combine.Action}}. Kryss av filene, gi det nye repertoaret et navn og en farge, og klikk {{label:Repertoire.Combine.Submit}}.
- Sammenslåingen oppretter en ny fil. De opprinnelige filene dine blir ikke endret, flyttet eller slettet, og begge typene eksisterer side om side.
- Ingenting holder dem oppdatert mot hverandre: en endring i det sammenslåtte repertoaret når ikke filene, og en endring i en fil når ikke det sammenslåtte repertoaret. Et sammenslått repertoar kan ikke deles tilbake til filer.
- Treet starter fra utgangsstillingen. Kapitler i den andre fargen hoppes over; et kapittel som starter fra en annen stilling hektes på der den stillingen forekommer, eller rapporteres som ikke plassert.
- Kapitteltitler og filnavn blir stillingsnavn (se nedenfor). En kapitteltittel havner på trekket der kapittelet skiller lag med de andre kapitlene, én gang for alle kapitler med samme tittel. Et filnavn havner på stillingen kapitlene deler, men aldri på en stilling kapitlene fra en annen fil også passerer gjennom, slik som 1. e4; tekst som alle filnavn begynner med («Hvit_») utelates. Navnene er et første forslag: gi dem nytt navn eller fjern dem som du vil.
- En kapittelkommentar før det første trekket legges på stillingen som er navngitt etter det kapittelet, ikke i starten av hele treet.
- Treningsfremgang føres over: hver stilling beholder tidsplanen til den kopien du repeterte sist. Repetisjonshistorikken kopieres ikke. Så lenge de gamle filene også finnes, teller trening og forberedelse disse stillingene to ganger til du fjerner de gamle filene selv.
- Når to filer spiller ulike egne svar i samme stilling, blir begge stående, og treningen godtar hvert av dem.
- En rapport til slutt oppgir antall kapitler, linjer og navngitte stillinger, den overførte treningsfremgangen og eventuelle kapitler som ble hoppet over eller ikke plassert.
- Et repertoar som holdes som ett tre tar ikke imot et parti nummer to: brettet tilbyr ikke {{label:Board.Action.AddGame}}, og {{label:Databases.NewGame}} eller {{label:Board.Database.Save}} til filen blir avvist. I [[page:library]] viser kortet de navngitte stillingene; klikk én for å åpne treet der.

Les og Rediger, i et repertoar som holdes som ett tre:
- Treet åpnes i Les, slik at du kan se gjennom det uten å endre det. Et trekk du spiller på brettet eller klikker i en tabell følger repertoarets egne trekk. Et trekk repertoaret ikke har, blir ikke spilt: et varsel over trekkene nevner det og tilbyr {{label:Repertoire.Mode.AddThisMove}}, som bytter til Rediger og legger det til.
- I Les viser notasjonen bare trekkene fra starten til gjeldende trekk, med kommentarene sine. Høyrepilen følger trekket som spilles oftest i referansedatabasen når fanen {{label:Board.Tabs.Repertoire}} viser tallene sine, ellers det første trekket; under øving følger den kortet.
- Å slette et trekk eller linjer, importere en PGN, legge til linjer fra et annet brett, navngi en stilling og å angre eller gjøre om dette fungerer også i Les. De lagres med en gang, uansett innstillingen for automatisk lagring; hvis lagringen mislykkes, blir endringen tatt tilbake og grunnen vist.
- Å tegne på brettet, sette annotasjoner, fremheve en variant og all annen redigering krever Rediger: klikk {{label:Repertoire.Mode.Edit}} i notasjonens topplinje, eller høyreklikk et trekk og velg {{label:Repertoire.Mode.EditLinesFromHere}} for å redigere delen under det. Rediger viser hele treet og fungerer som før, inkludert automatisk lagring. {{label:Repertoire.Mode.Done}} lagrer og går tilbake til Les. En fane som åpnes på nytt med ulagrede endringer åpnes i Rediger.

For å hente linjer inn i et repertoar fra et hvilket som helst analysebrett velger du {{label:Repertoire.AddLines.Action}} fra brettets {{label:Board.Action.More}}-meny. Velg repertoaret og, for et repertoar med kapitler, kapittelet. Brettets trekk, kommentarer og merker slås sammen; et eget svar som avviker fra repertoarets, legges ved siden av, aldri i stedet, og treningen godtar begge. Ingenting blir skrevet mens en åpen fane av det repertoarpartiet har ulagrede endringer eller en konflikt, når brettets startstilling ikke forekommer i repertoaret, eller når det ikke er noe nytt; hvis repertoaret endres mens linjene legges til, blir ingenting skrevet og du kan prøve igjen. En åpen fane av repertoaret uten ulagrede endringer viser de nye linjene av seg selv.

Navngitte stillinger og én del av treet:
- Høyreklikk et trekk i notasjonen og velg {{label:Notation.Name.NamePosition}} for å navngi stillingen det når, for eksempel «Najdorf». {{label:Notation.Name.Rename}} og {{label:Notation.Name.Remove}} endrer eller fjerner et navn.
- Fanen {{label:Board.Tabs.Repertoire}} viser {{label:Board.Practice.Build.NamedPositions}} i treets rekkefølge med linjer og forfalte kort, og tabellen viser en kolonne {{label:Board.Practice.Build.Lines}}. Klikk på en navngitt stilling for å gå dit og bare vise den delen; {{label:Board.Practice.Build.TrainPart}} i menyen åpner {{label:Board.Tabs.Practice}} og øver bare på den delen.
- Dra en navngitt stilling etter håndtaket for å sette den i din egen rekkefølge blant navnene på samme nivå; på håndtaket løfter mellomrom den, piltastene flytter den og mellomrom slipper den. Navnene under den flyttes med. Rekkefølgen lagres i filen med en gang, også i lesemodus, og kortet i [[page:library]] viser den også. Et navn du ikke har plassert, kommer etter de plasserte i treets rekkefølge.
- En navngitt stilling uten en navngitt stilling over seg på sine egne trekk vises under den navngitte delen der linjen går over i den, så et navn du legger til etter å ha fulgt en trekkomstilling, blir værende hos åpningen du kom fra.
- I Rediger, høyreklikk et trekk og velg {{label:Notation.Focus.ShowLinesFromHere}} for å vise bare delen under det: trekkene som leder dit vises som én enkel linje med kommentarene sine, fulgt av alt nedenfor. {{label:Notation.Focus.ShowWhole}} i overskriften til notasjonen viser hele treet igjen.
- Når mer enn 400 trekk er i visningen, åpnes en navngitt stilling sammenslått som én rad med navn og antall linjer; klikk på raden for å folde den ut.
- {{label:Notation.CollapseAll}} i notasjonens topplinje slår sammen alle navngitte stillinger igjen og går tilbake til toppen av listen, slik at du ser den korte listen over åpningene dine. Brettet blir stående til du går til et annet trekk; sidevarianter blir som de er.
- Over trekkene står navnene på de navngitte stillingene dine på veien til det gjeldende trekket på én linje, den ytterste først, for eksempel «Caro-Kann › Fremstøt», etterfulgt av åpningens boknavn. Klikk på et navn for å gå tilbake til den stillingen; overskriften åpnes. Er det ingen navngitt stilling på veien, viser linjen bare boknavnet.
- Åpningstreet for den gjeldende stillingen er tabellen i fanen {{label:Board.Tabs.Repertoire}}. Et trekk med tegnet for trekkomstilling ligger der stillingen nås i en annen trekkfølge; et klikk fører dit. For å ha tabellen ved siden av notasjonen kan du trekke fanen ut av raden som et eget område.
- Mens én del vises, teller og øver {{label:Board.Tabs.Practice}} bare kortene i den delen.

Grenser for et stort tre:
- Bibliotekssynkronisering laster opp et sammenslått repertoar som enhver annen fil. Nettstedet godtar maksimalt 20 000 trekk per parti, 40 nøstede varianter og 5 MB per fil, og viser verken stillingsnavn eller sammenfolding.
- Coach leser maksimalt rundt 8 KB av repertoaret nedenfor stillingen du spør om. Nær starten av et stort tre er det bare en del, og Coach får beskjed om dette.
- Et åpent tre lagres også i appens øktlagring. Et tre nær 100 000 trekk kan overskride denne lagringen; da varsler appen, mens selve filen forblir lagret.
