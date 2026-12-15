---
id: coach-notebook
title: Trener: din notatbok
summary: Hold styr på egne sjakkprinsipper, stillingsleksjoner, studienotater og partinotater med feiltelling i Studio, med daglige sikkerhetskopier og Markdown-eksport.
source: a7d835a9227462ef
---

Åpne [[page:coach]] ({{label:SideBar.Coach}}) og bytt til [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) for å samle egne sjakkprinsipper, stillingsleksjoner, studienotater og partinotater på ett sted. Notatboken starter tom, blir på denne datamaskinen og fungerer uten KI-tilkobling.

Notatboken har fire faner med tellere:
- {{label:Coach.Notebook.Tab.Principles}}: regler og vaner du vil spille etter. Sett opptil fem prinsipper i fokus med blinkknappen: et prinsipp i fokus viser en fylt blink og {{label:Coach.Notebook.Badge.InFocus}} på kortet, og kortet blir stående der det er. Når listen lastes, kommer prinsipper i fokus først. Studio anbefaler rundt tre; arkivering fjerner et prinsipp fra fokus. Et prinsipp viser «fulgt i N av M vurderte partier» over de ti nyeste partinotatene som vurderer det.
- {{label:Coach.Notebook.Tab.Lessons}}: nøkkelstillinger med en valgfri trekkrekke og notater. Klikk {{label:Coach.Notebook.Action.OpenInAnalysis}} på et leksjonskort for å åpne stillingen og linjen i en ny analysefane. Klikk {{label:LessonTraining.TrainLessons}} for å trene leksjonene med stilling under {{label:Puzzle.Source.Lessons}}, med skjult tittel.
- {{label:Coach.Notebook.Tab.Notes}}: frie studienotater, refleksjoner og påminnelser.
- {{label:Coach.Notebook.Tab.GameNotes}}: konklusjoner, lærdommer for enkelttrekk, prinsippvurderinger og en feiltelling for partiene dine.

Klikk {{label:Coach.Notebook.Action.New}} for å opprette et prinsipp, en leksjon eller et notat, eller {{label:Coach.Notebook.Action.Edit}} på et kort for å endre det:
- Legg til en valgfri gruppe for å ordne kort under gruppeoverskrifter, med ugrupperte innlegg først. Eksisterende grupper foreslås automatisk.
- I en leksjon spiller du trekkene i {{label:Coach.Notebook.Dialog.LineLabel}} på brettet ved siden av stillingen, eller skriver dem i feltet. {{label:Coach.Notebook.Dialog.TakeBack}} fjerner det siste trekket.
- Skriv notater som ren tekst med enkel formatering: avsnitt, `-`- og `1.`-lister, `**fet**`, `*kursiv*` og innebygd kode i grave-aksenter.
- Bruk søkefeltet for å filtrere på tittel, notater, gruppe eller kilde.
- Bruk {{label:Coach.Notebook.Action.Archive}} for å skjule eldre innlegg, slå på {{label:Coach.Notebook.ShowArchived}} for å vise dem igjen, og klikk {{label:Coach.Notebook.Action.Restore}} for å hente dem tilbake. {{label:Coach.Notebook.Action.Delete}} spør én gang og sletter permanent.

For å lagre en stilling direkte fra et analysebrett åpner du {{label:Board.Action.More}} i topplinjen og velger {{label:Board.Action.SavePositionToNotebook}}. Studio fyller ut den valgte stillingen, brettretningen, opptil ti etterfølgende trekk og en kilde fra partidataene uten å endre partiet.

En leksjon kan beholde et bilde av stillingen sin, for eksempel et skjermbilde fra en bok eller et nettkurs:
- I leksjonsdialogen klikker du {{label:Coach.Notebook.Picture.Paste}} (eller trykker Ctrl/Cmd+V utenfor et tekstfelt) eller {{label:Coach.Notebook.Picture.Choose}} for å velge en JPEG-, PNG- eller WebP-fil. Studio lagrer bildet med leksjonen på denne datamaskinen, også uten KI-tilkobling, og leksjonens kort viser det til leksjonen har en stilling. {{label:Coach.Notebook.Picture.Remove}} tar det bort fra leksjonen.
- For å sette stillingen på brettet selv klikker du {{label:Coach.Notebook.Dialog.SetUpPosition}}: dra brikker inn på brettet fra siden, dra en brikke av brettet for å fjerne den, velg {{label:Coach.Notebook.Dialog.SideToMove}} og klikk {{label:Coach.Notebook.SetUp.Apply}}. Bildet står ved siden av brettet mens du kopierer det.
- Med en KI-tilkobling klikker du knappen med navnet på tilkoblingen din for å lese stillingen. Når bildet ikke viser hvem som er i trekket, velger du først {{label:Coach.Notebook.Dialog.SideToMove}}; lesingen bruker valget ditt. Før det første bildet går til en tilkobling, spør Studio én gang ({{label:Coach.Notebook.Picture.Notice.Title}}).
- Stillingen vises i {{label:Coach.Notebook.Dialog.PositionLabel}}, og {{label:Common.Undo}} henter tilbake det feltet inneholdt før. Rett en feillest brikke i det feltet eller med {{label:Coach.Notebook.Dialog.SetUpPosition}}.

Med en KI-tilkobling kan du hente notater du fører andre steder, for eksempel et treningsdokument, inn i notatboken:
- Åpne menyen {{label:Coach.Notebook.Menu.Label}} og velg {{label:Coach.Notebook.Menu.Import}}. Velg et Word-dokument (.docx), en tekstfil (.txt) eller en Markdown-fil (.md), eller lim inn tekst. PDF-filer kan ikke importeres. Et bilde i et Word-dokument blir `[picture 1]`, `[picture 2]` og så videre i teksten og sendes ikke med den; Studio beholder opptil 200 bilder fra et dokument som små kopier mens du importerer.
- Dialogen viser størrelsen på teksten og hvor mange deler den leses i. Ingenting sendes før du klikker på knappen som nevner tilkoblingen din; da går teksten del for del til denne leverandøren. Hvis denne tilkoblingen ennå ikke har godtatt merknaden til Coach, tilbyr dialogen først {{label:PersonalCoach.ShowNotice}}.
- Modellen ordner notatene dine i prinsipper, leksjoner og notater med dine egne ord, og foreslår en treningsplan når notatene beskriver hvordan du trener. Den legger ikke til egne råd. Et forslag som handler om et avbildet brett, viser det bildet; klikk på det for å se det større.
- Deretter merker Studio forslag som allerede står i notatboken, og de senere kopiene av et forslag som står to ganger i teksten; disse er slått av fra start, og den første kopien forblir slått på, med mindre den allerede står i notatboken. Modellen merker også forslag som sier det samme eller motsier hverandre, med sin begrunnelse. Klikk på {{label:Coach.Import.SkipCompare}} for å åpne gjennomgangen uten modellens merker.
- I gjennomgangen slår du hvert forslag av eller på, og klikker på {{label:Coach.Import.Review.Edit}} for å endre tittel, notater, gruppe eller type. Se gjennom en foreslått plan med {{label:PersonalCoach.Proposal.Review}}, og se under {{label:Coach.Import.Review.NotImported}} hva som ble utelatt.
- For å gi et slikt forslag stillingen, klikk på knappen på det som nevner tilkoblingen din, eller les stillingene i alle bildene på én gang med knappen over forslagene. Først da sendes et bilde til den leverandøren, ett om gangen; {{label:Common.Stop}} avslutter lesingen. Den leste stillingen vises på et lite brett ved siden av bildet. Rett den i {{label:Coach.Notebook.Dialog.PositionLabel}}, med {{label:Coach.Notebook.Dialog.SideToMove}} eller {{label:Coach.Notebook.Dialog.FlipBoard}}, og klikk deretter {{label:Coach.Import.Picture.Use}}: forslaget blir en leksjon som åpnes med den stillingen. {{label:Coach.Import.Picture.NoPosition}} lar forslaget være som det var, og {{label:Coach.Import.Picture.UseAll}} tar hver lest stilling slik den står. Studio lagrer aldri et bilde: leksjonen beholder bare stillingen.
- {{label:Coach.Import.Save.Button}} lagrer alle påslåtte forslag på én gang som dine egne oppføringer, med en kilde som nevner importen, filen (eller innlimt tekst) og datoen. Ingenting lagres før det, og når du lukker gjennomgangen, spør Studio én gang.

Skriv et partinotat fra et analysebrett uten å endre partiet:
- Åpne {{label:Board.Action.More}} og velg {{label:Board.Action.GameNote}} for å skrive eller redigere notatet for det åpne partiet.
- Klikk {{label:Board.Analysis.Report.Note}} på et nøkkeløyeblikk i panelet {{label:Board.Analysis.Report}} for å legge til en forhåndsutfylt lærdom for det trekket.
- Høyreklikk på et hovedlinjetrekk og velg {{label:Coach.Notebook.GameNote.AddTakeaway}} for å legge til en lærdom for det trekket. Trekk i sidevarianter har ikke dette valget.
- Skriv en {{label:Coach.Notebook.GameNote.ConclusionLabel}}, legg til {{label:Coach.Notebook.GameNote.TakeawaysLabel}} for hovedlinjetrekk eller hele partiet med en feiltype, og merk prinsippene i fokus for hånd som {{label:Coach.Notebook.GameNote.Kept}}, {{label:Coach.Notebook.GameNote.Broken}} eller {{label:Coach.Notebook.GameNote.NotRated}}.
- Studio starter med fire standard feiltyper på grensesnittspråket ditt: {{label:Coach.Notebook.GameNote.DefaultCategory.OwnCandidateMissed}}, {{label:Coach.Notebook.GameNote.DefaultCategory.OpponentCandidateMissed}}, {{label:Coach.Notebook.GameNote.DefaultCategory.CalculationError}} og {{label:Coach.Notebook.GameNote.DefaultCategory.EvaluationError}}. Velg {{label:Coach.Notebook.GameNote.ManageCategories}} i notatdialogen eller ved siden av tellingen for å legge til, gi nytt navn, endre rekkefølge eller fjerne kategorier; nytt navn beholder alle tall, mens fjerning beholder teksten i lærdommen og fjerner kategorien.
- Et partinotat hører til partiets trekk, ikke til en fil eller en databaseplass. To partier med samme trekk deler ett notat. Endrer du trekkene i et parti senere, starter det endrede partiet uten notat og det gamle notatet blir liggende under {{label:Coach.Notebook.Tab.GameNotes}}.

Med en KI-tilkobling kan partier du har kommentert selv, bli partinotater uten at du skriver dem på nytt:
- I fanen {{label:Coach.Notebook.Tab.GameNotes}} klikker du på {{label:Coach.GameImport.Entry}} og velger en kilde for partiene dine fra {{label:Coach.Section.MyGames}}. Hvis tilkoblingen ennå ikke har godtatt merknaden til Coach, tilbyr dialogen først {{label:PersonalCoach.ShowNotice}}.
- Studio går gjennom de nyeste 2000 partiene i den kilden på denne datamaskinen. Et parti leses bare når det er ditt og har minst 40 tegn med dine egne kommentarer. Et parti som allerede har et partinotat, utelates; av to partier med de samme trekkene leses bare det nyeste. Er hele partiet for langt til å sendes, går hovedvarianten med hver kommentar i den, men uten sidevariantene; et parti der hovedvarianten er for lang med kommentarene, utelates i stedet for å sendes uten dem. Dialogen viser hvor mange partier som ble gjennomgått og hvorfor partier ble utelatt.
- Ingenting sendes før du klikker på knappen som navngir tilkoblingen din. Deretter går hvert parti til den leverandøren med trekk, hoder og kommentarene dine, ett parti om gangen, høyst 200 partier per runde. Klikk på {{label:Coach.GameImport.Stop}} for å stoppe; partiene som er lest så langt, blir værende i gjennomgangen.
- Modellen bruker bare det du skrev i kommentarene dine. Den skriver en konklusjon og lærdommer med dine egne ord og legger ikke til egen vurdering eller egne råd. En lærdom får en av feiltypene dine bare når kommentaren din gjør det tydelig. Gamle partier får ingen prinsippvurderinger.
- I {{label:Coach.GameImport.Review.Title}} slår du hvert foreslått notat på eller av og redigerer konklusjonen og lærdommene. Listene under viser hvilke partier som ikke hadde noe å notere, og hvilke som ikke kunne leses.
- Lagre-knappen lagrer alle påslåtte notater på én gang. Ingenting lagres før det, et eksisterende partinotat overskrives aldri, og å lukke gjennomgangen spør én gang. Neste runde fortsetter med partiene som ennå ikke har et partinotat.

Med en KI-tilkobling kan også en egen oversikt over partiene dine, for eksempel en tabell med én rad per parti, bli partinotater:
- I fanen {{label:Coach.Notebook.Tab.GameNotes}} klikker du {{label:Coach.SheetImport.Entry}}, velger kilden til partiene dine og så en Word-, tekst- eller Markdown-fil, eller limer inn teksten.
- Ingenting sendes før du klikker knappen som nevner tilkoblingen din. Deretter går oversikten til denne leverandøren del for del. Modellen kopierer bare det du skrev om hvert parti: dato, motstander, farge og resultat, all teksten din om partiet som konklusjon og en lærdom for hvert trekk teksten din nevner.
- Studio finner hvert parti blant partiene dine på denne datamaskinen etter dato, motstander, farge og resultat; partiene dine sendes ikke. Passer flere partier, velger du ett; en oppføring uten et parti fra deg lagres ikke.
- I {{label:Coach.SheetImport.Review.Title}} slår du hvert notat av eller på og redigerer det. Har et parti allerede et partinotat, legges teksten til under, og gjennomgangen viser resultatet. Tekst som allerede står i notatet, legges ikke til på nytt, og resten av notatet forblir som det er.

Bruk fanen {{label:Coach.Notebook.Tab.GameNotes}} til å gå gjennom notater og se mønstre:
- Søk etter spillernavn, konklusjon og tekst i lærdommer, rediger eller slett notater, eller vis stillingen for en lærdom på et lite brett.
- Klikk {{label:Common.OpenGame}} for å åpne en kopi av de lagrede trekkene i en ny analysefane (ikke ditt eget kommenterte parti). Klikk {{label:Coach.Notebook.Action.OpenInAnalysis}} på en lærdom for å åpne kopien ved det aktuelle trekket.
- {{label:Coach.Notebook.Tally.Title}} teller lærdommer per kategori over {{label:Coach.Notebook.Tally.WindowLast10}}, {{label:Coach.Notebook.Tally.WindowLast30}} eller {{label:Coach.Notebook.Tally.WindowAll}} partinotater og tegner stolper ved siden av tallene.

Åpne menyen {{label:Coach.Notebook.Menu.Label}} for eksport og sikkerhetskopier:
- Velg {{label:Coach.Notebook.Menu.Export}} for å lagre én Markdown-fil med alle aktive innlegg, et tillegg for arkiverte innlegg og partinotatene dine.
- Studio lagrer automatisk en daglig sikkerhetskopi før dagens første endring og beholder de sju nyeste kopiene. Før notatbokformatet oppgraderes for partinotater, lagrer Studio også en egen kopi (`notebook-before-v2.db3`) i sikkerhetskopimappen. Menyen viser datoen for nyeste kopi.
- Hvis notatbokfilen blir skadet, lar Studio den være urørt og tilbyr to gjenopprettingsvalg: gjenopprett nyeste gyldige sikkerhetskopi, eller velg {{label:Coach.Notebook.Recovery.StartEmpty}}. Begge valgene tar vare på den skadede filen som en egen kopi.
