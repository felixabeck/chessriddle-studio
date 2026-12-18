---
id: chess-books
title: Schachbücher (PDF)
summary: Öffne ein Schachbuch als PDF neben dem Brett, klicke auf ein Diagramm, um seine Stellung aufs Brett zu bringen, und analysiere sie.
source: d92cada682162fe9
---

Um ein Schachbuch zu öffnen, wähle {{label:Menu.File}} -> {{label:Menu.File.OpenBook}} oder klicke in [[page:new-tab]] auf {{label:Home.Card.OpenBook.Button}} und wähle eine PDF-Datei. Das Buch öffnet sich in einem Analyse-Tab: links das Brett, rechts die Seiten im Bereich {{label:Board.Tabs.Book}}. Studio merkt sich die Seite, auf der du warst, auch nach einem Neustart.

- {{label:Book.FitPage}} zeigt eine ganze Seite, und das Mausrad blättert um. {{label:Book.FitWidth}} zeigt alle Seiten als eine lange Liste. Halte Strg (am Mac Cmd) gedrückt und drehe das Mausrad, um zu zoomen, oder nimm die Schaltflächen mit der Lupe.
- Deine letzten Bücher stehen in der Liste auf [[page:new-tab]] mit der Seite, auf der du warst, auch unter {{label:Home.Library.Books}}. Klicke auf eines, um dort weiterzulesen.
- {{label:Book.Contents.Title}} öffnet das Inhaltsverzeichnis des Buchs, und {{label:Book.Search.Open}} findet einen Text darin, wenn das PDF beides enthält. Ein gescanntes Buch enthält keinen Text zum Durchsuchen.
- Studio findet die Diagramme auf jeder Seite selbst. Bewege den Zeiger über ein Diagramm, um seinen Rahmen zu sehen, und klicke darauf.
- Hat ein Diagramm keinen Rahmen, klicke auf {{label:Book.SelectDiagram}} und ziehe einen Rahmen darum.
- Ein Dialog zeigt die erkannte Stellung. Vergleiche sie mit dem Buch, korrigiere bei Bedarf Felder, wähle, wer am Zug ist, und klicke auf {{label:Book.Dialog.Analyse}}. Zeigt das Buch das Brett aus Sicht von Schwarz, klicke zuerst auf {{label:Book.Dialog.TurnBoard}}.
- Die Stellung ersetzt die Partie auf dem Brett dieses Tabs. Hat diese Partie ungespeicherte Änderungen, fragt Studio vorher.
- Die Erkennung läuft auf diesem Computer und braucht keine KI-Verbindung. Mit einer KI-Verbindung in [[settings-category:coach]] kann der Dialog das Diagramm auch mit KI lesen. Vor dem ersten Lesen sagt Studio, was es sendet.
- Mit einer KI-Verbindung liest {{label:Book.Dialog.AnalyseWithMoves}} auch die Züge, die das Buch nach dem Diagramm angibt, von seiner Seite und, wenn der Text dort weitergeht, von der nächsten Seite. Studio prüft jeden Zug: Ein Zug, der nicht gespielt werden kann, beendet seine Linie und bleibt als Kommentar „Im Buch unklar“ stehen. Vor dem ersten Lesen sagt Studio, was es sendet.
- Wurde die Datei des Buchs verschoben oder umbenannt, bietet der Bereich {{label:Book.OpenAgain}} an.
