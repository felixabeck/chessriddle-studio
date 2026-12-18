---
id: chess-books
title: Sjakkbøker (PDF)
summary: Åpne en sjakkbok som PDF ved siden av brettet, klikk på et diagram for å sette stillingen på brettet, og analyser den.
source: d92cada682162fe9
---

For å åpne en sjakkbok velger du {{label:Menu.File}} -> {{label:Menu.File.OpenBook}} eller klikker {{label:Home.Card.OpenBook.Button}} i [[page:new-tab]] og velger en PDF-fil. Boken åpnes i en analysefane: brettet til venstre, sidene i panelet {{label:Board.Tabs.Book}} til høyre. Studio husker siden du var på, også etter en omstart.

- {{label:Book.FitPage}} viser én hel side, og musehjulet blar om. {{label:Book.FitWidth}} viser alle sidene som én lang liste. Hold Ctrl (Cmd på Mac) og drei musehjulet for å zoome, eller bruk knappene med forstørrelsesglasset.
- De siste bøkene dine står i listen på [[page:new-tab]] med siden du var på, også under {{label:Home.Library.Books}}. Klikk på en bok for å lese videre der.
- {{label:Book.Contents.Title}} åpner bokas innholdsfortegnelse, og {{label:Book.Search.Open}} finner en tekst i den, hvis PDF-en har dem. En skannet bok har ingen tekst å søke i.
- Studio finner diagrammene på hver side selv. Hold pekeren over et diagram for å se omrisset, og klikk på det.
- Hvis et diagram ikke har omriss, klikker du {{label:Book.SelectDiagram}} og tegner en ramme rundt det.
- En dialog viser den gjenkjente stillingen. Sammenlign den med boken, rett felt om nødvendig, velg hvem som er i trekket og klikk {{label:Book.Dialog.Analyse}}. Hvis boken viser brettet fra svarts side, klikker du først {{label:Book.Dialog.TurnBoard}}.
- Stillingen erstatter partiet på brettet i denne fanen. Hvis partiet har ulagrede endringer, spør Studio først.
- Gjenkjenningen skjer på denne datamaskinen og trenger ingen KI-tilkobling. Med en KI-tilkobling i [[settings-category:coach]] kan dialogen også lese diagrammet med KI. Før første lesing sier Studio hva den sender.
- Med en KI-tilkobling leser {{label:Book.Dialog.AnalyseWithMoves}} også trekkene boka gir etter diagrammet, fra siden og, hvis teksten fortsetter der, fra neste side. Studio sjekker hvert trekk: et trekk som ikke kan spilles, avslutter linjen sin og blir stående som kommentaren «Uklart i boka». Før første lesing sier Studio hva den sender.
- Hvis bokfilen ble flyttet eller fikk nytt navn, tilbyr panelet {{label:Book.OpenAgain}}.
