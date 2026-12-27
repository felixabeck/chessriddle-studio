---
id: puzzles
title: Sjakknøtter og taktikktrening
summary: Løs taktikkoppgaver med nettbasert ChessRiddle-trening eller frakoblede oppgavedatabaser.
source: 2d4ef8ea80d2d71b
---

For å begynne å løse oppgaver åpner du [[page:new-tab]] og klikker {{label:Home.Card.Puzzle.Title}}.

Når ChessRiddle-trening er tilgjengelig, kan du bytte mellom {{label:Puzzle.Source.ChessRiddle}} og {{label:Puzzle.Source.Offline}} med kildevelgeren øverst i oppgavepanelet (eller klikke {{label:Puzzle.Source.UseOffline}} for å gå rett til frakoblede oppgaver). Velgeren tilbyr også {{label:Puzzle.Source.Lessons}} og vises selv når ChessRiddle-treningen ikke er tilgjengelig.

**{{label:Puzzle.Source.ChessRiddle}}** krever en tilkoblet ChessRiddle-konto (du kan koble til direkte fra oppgavepanelet eller på [[page:accounts]]):
- Velg {{label:Training.Tactics}}, {{label:Training.Positional}}, {{label:Training.Mixed}} eller {{label:Training.Mistakes}} i modusmenyen. En posisjonell oppgave løses med nøyaktig ett trekk.
- I {{label:Training.Mixed}} bestemmer du først om oppgaven er taktisk eller posisjonell. En feil gjetning gjør forsøket feil. {{label:Training.Settings.PositionalPercentage}} i innstillingene bestemmer hvor mange blandede oppgaver som er posisjonelle.
- Tre moduser trener deg i å se brettet i hodet. Det du trenger, står i panelet under treningskolonnen, der motoren vises etter at du har sendt inn.
  - {{label:Training.PreMoves}}: Panelet lister opp de siste trekkene, men brettet viser fortsatt stillingen før dem. Løs stillingen de fører til.
  - {{label:Training.Pieceless}}: Brettet er tomt, og panelet lister opp brikkene. {{label:Training.ShowPieces}} viser dem.
  - {{label:Training.OpeningBlunder}}: Ett trekk i listen {{label:Training.OpeningMoves}} var en feil av motstanderen. Velg det, og skriv så inn gjendrivelsen. Med {{label:Training.ShowOpeningMoves}} følger brettet listen. Med {{label:Training.Opening.All}} over listen kan du trene på én enkelt åpning eller variant.
  - Med {{label:Training.Voice.TurnOn}} øverst i panelet leser en stemme opp trekkene eller brikkene. `Mellomrom` starter den og setter den på pause. Til du skriver inn et trekk, går piltastene gjennom listen. Stemmen snakker engelsk.
  - Å vise brikkene eller trekkene, eller å be om et hint, gjør at forsøket ikke påvirker ratingen.
- I {{label:Training.Evaluation.Mode}} spiller du ingen trekk. Anslå motorens evaluering fra -5 til +5 med stolpen ved siden av brettet eller tallet i panelet. Pluss er bedre for Hvit. Anslaget kan avvike med 40 % av den virkelige verdien, og alltid med 0,7 bønder. {{label:Training.Settings.ShowMoves}} påvirker ikke ratingen her.
- I {{label:Training.Conversion.Mode}} står du klart bedre, i {{label:Training.Resistance.Mode}} står du dårligere. Finn det sterkeste trekket. Begge krever nøyaktig ett trekk, som kan være opptil 1 bonde dårligere enn det beste, og begge teller for den posisjonelle ratingen din.
- Etter en posisjonell oppgave, eller {{label:Training.Evaluation.Mode}}, {{label:Training.Conversion.Mode}} eller {{label:Training.Resistance.Mode}}, forteller {{label:Training.Explanation.Title}} med ord hvorfor løsningen virker, hvis chessriddle.com har en tekst. Klikk på trekket ved siden av for å se det på brettet. Etter en taktisk oppgave vises forklaringen bare hvis det første trekket ditt var feil, eller hvis du valgte {{label:Training.ShowSolution}} uten å legge inn et trekk.
- Utfør trekkene for begge sider på brettet og send inn løsningen din.
- Med en KI-tilkobling lar {{label:Training.CoachFeedback}} treneren se på oppgavene i den pågående økten din. Treneren ser hver variant du sendte inn, og hvorfor en oppgave gikk galt. Etter hver oppgave kan du skrive et kort notat til treneren: {{label:Training.Note.Title}} etter en feil oppgave, {{label:Training.Note.Add}} etter en løst, eller trykk `N`. Med {{label:Training.Settings.AskNote}} i innstillingene åpnes notatet av seg selv når du går videre etter en feil oppgave; {{label:TrainingRun.Skip}} går videre uten notat. Å lagre et notat starter ikke treneren. Treneren kan også skrive, endre eller fjerne et slikt notat når du ber om det. Be treneren når som helst om å gå gjennom treningen din for en uke eller en annen periode: Treneren får resultatene dine ved siden av perioden før, alle notatene dine og oppgavene du ikke løste. Når ChessRiddle-kontoen din er tilkoblet, er også oppgavene du løste på chessriddle.com, i appen eller i Studio på en annen datamaskin med. Ratede dueller teller også, avsluttede arenaer står for seg selv, og Riddle Streak og uratede dueller er ikke med. Når treneren nevner en av oppgavene dine, klikker du på nummeret for å åpne den på et analysebrett.
- Klikk {{label:Training.Settings.Title}} for å velge {{label:Training.Settings.Difficulty}}, {{label:Training.Settings.Motif}}, {{label:Training.Settings.ShowSolutionLength}}, {{label:Training.Settings.ShowTimer}} og {{label:Training.Settings.TimerMode}}.
- Klikk {{label:Training.Shortcuts.Title}} (eller trykk `?`) for å se hurtigtastene for trening.

**{{label:Puzzle.Source.Offline}}** bruker lokale oppgavedatabaser lagret i [[setting:puzzles-directory]]:
- Åpne databaselisten og velg {{label:Common.AddNew}} for å laste ned en oppgavedatabase fra katalogen, eller klikk {{label:Puzzle.ChooseLocalFolder}} for å velge en lokal mappe.
- Klikk {{label:SideBar.Settings}} (tannhjulikonet) for å angi {{label:Puzzle.RatingRange}}, filtrere etter {{label:Puzzle.Theme}} og slå av/på {{label:Puzzle.Progressive}}, {{label:Puzzle.HideRating}}, {{label:Puzzle.JumpToNextPuzzleImmediately}} og {{label:Puzzle.TrackPuzzleTime}}.
- {{label:Training.ReplyLabel}} ({{label:Training.Reply.Instant}}, {{label:Training.Reply.Normal}} eller {{label:Training.Reply.Slow}}) bestemmer hvor lenge Studio venter etter trekket ditt før det spiller motstanderens svar. Det er den samme innstillingen som i sluttspillfanen.
- Fjern den valgte oppgavedatabasen med {{label:Puzzle.DeleteDatabase}}.
- Med en KI-tilkobling kan den personlige treneren din lese det første resultatet av hver oppgave: trekkene du spilte, et hint eller den viste løsningen, og tiden.

**{{label:Puzzle.Source.Lessons}}** trener leksjonene i notatboken din som har en stilling, som kort:
- Brettet viser bare stillingen og hvem som er i trekket; tittelen på leksjonen er skjult til du viser den.
- Tenk gjennom stillingen og spill så ett trekk. Brettet er deretter låst til du klikker {{label:LessonTraining.Reveal}}. En leksjon uten trekkrekke går rett til {{label:LessonTraining.Reveal}}.
- Når den er vist, ser du tittelen, notatet ditt og den lagrede trekkrekken med ditt eget trekk som variant, og om trekket ditt var leksjonens. Brettet er fritt igjen, og motoren starter.
- Vurder deg selv med {{label:Board.Practice.Again}}, {{label:Board.Practice.Hard}}, {{label:Board.Practice.Good}} eller {{label:Board.Practice.Easy}}, eller trykk 1 til 4. Leksjoner du kan, kommer sjeldnere tilbake; en leksjon vurdert {{label:Board.Practice.Again}} kommer tilbake senere i samme økt.
- Velg {{label:LessonTraining.AllGroups}} eller én gruppe av leksjonene dine øverst.
