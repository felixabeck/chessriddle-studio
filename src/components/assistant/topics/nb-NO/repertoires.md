---
id: repertoires
title: Åpningsrepertoarer
summary: Opprett et repertoar, før det som filer eller som ett tre, importer og legg til linjer, navngi stillinger og jobb med én del, bygg dekning mot en referansedatabase, øv med tidsfordelt repetisjon og hold oversikt over åpne varianter, doble svar, transponeringer og gjennomgangsmerker.
source: d38ecd7d3adbeeaa
---

Repertoarer er PGN-filer av typen Repertoar som legger til fanen {{label:Board.Tabs.Practice}} på analysebrettet.

For å opprette et repertoar åpner du [[page:new-tab]] og klikker {{label:Home.Card.NewRepertoire.Title}} (eller oppretter en repertoarfil i [[page:library]]). Skriv inn et {{label:Common.Name}}, velg {{label:Common.WHITE}} eller {{label:Common.BLACK}}, velg eller lim inn en PGN under {{label:Home.Card.NewRepertoire.FromPgn}} om ønskelig, og klikk {{label:Common.Create}}. Du kan også importere en PGN fra {{label:Home.Card.ImportGame.Title}} med {{label:Import.SaveToCollection}} på og filtypen {{label:Files.FileType.Repertoire}}.

Bygg repertoaret ditt i {{label:Board.Tabs.Practice}} -> {{label:Board.Practice.Build}}:
- Klikk {{label:Board.Practice.Build.ImportPgn}} for å flette en PGN-fil eller innlimte partier inn i det åpne repertoaret (fungerer både med og uten referansedatabase).
- Angi en {{label:Databases.Settings.ReferenceDatabase}} i [[page:library]] slik at byggeren kan vise trekkfrekvenser og dekning.
- På et tomt repertoar kan du starte fra en av de innebygde malene i {{label:Board.Practice.Build.Presets}} eller legge inn trekk på brettet.
- Marker startstillingen for repertoaret med {{label:Board.Practice.Build.SetAsStart}} (eller høyreklikk et trekk i notasjonen og velg {{label:Menu.MarkAsStart}}).
- Klikk på trekk i {{label:Board.Practice.Build.OpponentMoves}} eller {{label:Board.Practice.Build.YourResponse}} for å legge til eller følge linjer. Bruk {{label:Board.Practice.Build.NextGap}} og {{label:Board.Practice.Build.BiggestGap}} for å hoppe til udekkede motstandersvar over minste antall partier satt i [[setting:repertoire-depth]].

Øv på repertoaret i {{label:Board.Tabs.Practice}} -> {{label:Board.Practice.Train}}:
- Klikk {{label:Board.Practice.StartPractice}} for å øve på forfalte og nye stillinger med tidsfordelt repetisjon, eller {{label:Board.Practice.PracticeFullRepertoire}} for å gå gjennom hver stilling i repertoaret.
- Spill det forberedte trekket ditt på brettet. Hvis du står fast etter et feiltrekk, klikker du {{label:Board.Practice.ShowMove}}.
- Se over alle kort med {{label:Board.Practice.ShowAll}}, sjekk historikken med {{label:Board.Practice.ShowLogs}} eller nullstill fremdriften med {{label:Common.Reset}}.
- Repertoarer med kort til repetisjon vises også under {{label:Home.Library.Due}} på [[page:new-tab]].
- Konfigurer vurdering av tidsfordelt repetisjon og grenser for nye kort i [[settings-category:repertoire]] ([[setting:practice-grading]], [[setting:practice-new-per-session]]).

I notasjonen på analysebrettet:
- En sidevariant som bare er ett trekk lang får en stiplet ramme som {{label:Notation.OpenVariation}} slik at du ser uferdige grener. Trykk hurtigtasten {{label:Settings.Keybinds.Actions.NEXT_OPEN_VARIATION}} for å hoppe til den neste.
- Når en stilling dukker opp i en annen gren av det samme repertoaret, vises et {{label:Notation.Transposition}}-ikon ved siden av trekket; klikk på det for å hoppe til den andre grenen.
- Når en importert PGN inneholder et annet svar for din side, legges det importerte trekket til som en variant og merkes som {{label:Notation.ReviewMove}}. Høyreklikk trekket og velg {{label:Menu.MarkAsReviewed}} for å fjerne merket.
- Når den samme stillingen har to forskjellige svar fra deg og det andre ikke blir beholdt, teller trestatistikklinjen det under {{label:TreeStats.DoubleReplies}}; klikk på antallet for å hoppe til det neste. Høyreklikk det andre svaret og velg {{label:Notation.KeepBoth}} for å beholde begge trekkene: stillingen forsvinner fra tellingen, og der begge svarene følger etter samme trekk, godtar treningen begge som riktige. {{label:Notation.StopKeepingBoth}} angrer det.

Et repertoar som ett tre:
- Et repertoar kan holdes på to måter: som filer med kapitler (ett parti per kapittel), eller som ett tre i én enkelt fil som inneholder hver linje, kommentar og markering. Begge fungerer likt på brettet: trening, dekning, motstanderforberedelse og Coach leser dem likt.
- For å lage ett tre av filene dine åpner du [[page:library]], velger mappen som inneholder dem og klikker {{label:Repertoire.Combine.Action}}. Kryss av filene, gi det nye repertoaret et navn og en farge, og klikk {{label:Repertoire.Combine.Submit}}.
- Sammenslåingen oppretter en ny fil. De opprinnelige filene dine blir ikke endret, flyttet eller slettet, og begge typene eksisterer side om side.
- Ingenting holder dem oppdatert mot hverandre: en endring i det sammenslåtte repertoaret når ikke filene, og en endring i en fil når ikke det sammenslåtte repertoaret. Et sammenslått repertoar kan ikke deles tilbake til filer.
- Treet starter fra utgangsstillingen. Kapitler i den andre fargen hoppes over; et kapittel som starter fra en annen stilling hektes på der den stillingen forekommer, eller rapporteres som ikke plassert.
- Kapitteltitler og filnavn blir stillingsnavn (se nedenfor). De er et første forslag: gi dem nytt navn eller fjern dem som du vil.
- Treningsfremgang føres over: hver stilling beholder tidsplanen til den kopien du repeterte sist. Repetisjonshistorikken kopieres ikke. Så lenge de gamle filene også finnes, teller trening og forberedelse disse stillingene to ganger til du fjerner de gamle filene selv.
- Der to filer spiller ulike svar fra deg i samme stilling, blir svaret som kom sist merket for gjennomgang. Løs det med {{label:Notation.KeepBoth}} eller ved å slette en av linjene; {{label:Menu.MarkAsReviewed}} fjerner bare merket.
- En rapport til slutt lister opp sammenslåtte kapitler, linjer, svar merket for gjennomgang, opprettede navn, kapitler som ble hoppet over eller ikke plassert, og overført fremgang.
- Et repertoar som holdes som ett tre tar ikke imot et parti nummer to: brettet tilbyr ikke {{label:Board.Action.AddGame}}, og {{label:Databases.NewGame}} eller {{label:Board.Database.Save}} til filen blir avvist. I [[page:library]] viser kortet de navngitte stillingene; klikk én for å åpne treet der.

For å hente linjer inn i et repertoar fra et hvilket som helst analysebrett velger du {{label:Repertoire.AddLines.Action}} fra brettets {{label:Board.Action.More}}-meny. Velg repertoaret og, for et repertoar med kapitler, kapittelet. Brettets trekk, kommentarer og merker flettes inn, og et svar fra deg som skiller seg fra repertoarets merkes for gjennomgang. Ingenting blir skrevet mens en åpen fane av det repertoarpartiet har ulagrede endringer eller en konflikt, når brettets startstilling ikke forekommer i repertoaret, eller når det ikke er noe nytt; hvis repertoaret endres mens linjene legges til, blir ingenting skrevet og du kan prøve igjen. En åpen fane av repertoaret uten ulagrede endringer viser de nye linjene av seg selv.

Navngitte stillinger og én del av treet:
- Høyreklikk et trekk i notasjonen og velg {{label:Notation.Name.NamePosition}} for å navngi stillingen det når, for eksempel «Najdorf». {{label:Notation.Name.Rename}} og {{label:Notation.Name.Remove}} endrer eller fjerner et navn.
- {{label:Board.Tabs.Practice}} -> {{label:Board.Practice.Build}} lister opp {{label:Board.Practice.Build.NamedPositions}} i trerekkefølge med linjer og forfalte kort, og trekklisten viser en kolonne {{label:Board.Practice.Build.Lines}}. Klikk en navngitt stilling for å gå dit og vise bare den delen; {{label:Board.Practice.Build.TrainPart}} i menyen dens øver bare på den delen.
- Høyreklikk et trekk og velg {{label:Notation.Focus.ShowLinesFromHere}} for å vise bare delen under det: trekkene som leder dit vises som én enkel linje med kommentarene sine, fulgt av alt nedenfor. {{label:Notation.Focus.ShowWhole}} i overskriften til notasjonen viser hele treet igjen.
- Når mer enn 400 trekk er i visningen, åpnes en navngitt stilling sammenslått som én rad med navn og antall linjer; klikk på raden for å folde den ut.
- Mens én del vises, teller og øver {{label:Board.Practice.Train}} bare kortene i den delen.

Grenser for et stort tre:
- Bibliotekssynkronisering laster opp et sammenslått repertoar som enhver annen fil. Nettstedet godtar maksimalt 20 000 trekk per parti, 40 nøstede varianter og 5 MB per fil, og viser verken stillingsnavn eller sammenfolding.
- Coach leser maksimalt rundt 8 KB av repertoaret nedenfor stillingen du spør om. Nær starten av et stort tre er det bare en del, og Coach får beskjed om dette.
- Et åpent tre lagres også i appens øktlagring. Et tre nær 100 000 trekk kan overskride denne lagringen; da varsler appen, mens selve filen forblir lagret.
