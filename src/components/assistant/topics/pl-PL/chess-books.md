---
id: chess-books
title: Książki szachowe (PDF)
summary: Otwórz książkę szachową w PDF obok szachownicy, kliknij diagram, aby przenieść jego pozycję na szachownicę, i ją analizuj.
source: d92cada682162fe9
---

Aby otworzyć książkę szachową, wybierz {{label:Menu.File}} -> {{label:Menu.File.OpenBook}} lub kliknij {{label:Home.Card.OpenBook.Button}} w [[page:new-tab]] i wybierz plik PDF. Książka otwiera się w karcie analizy: szachownica po lewej, strony w panelu {{label:Board.Tabs.Book}} po prawej. Studio zapamiętuje stronę, na której byłeś, także po ponownym uruchomieniu.

- {{label:Book.FitPage}} pokazuje jedną całą stronę, a kółko myszy przewraca strony. {{label:Book.FitWidth}} pokazuje wszystkie strony jako jedną długą listę. Przytrzymaj Ctrl (Cmd na Macu) i obracaj kółkiem, aby zmienić powiększenie, albo użyj przycisków z lupą.
- Twoje ostatnie książki są na liście w [[page:new-tab]] ze stroną, na której skończyłeś, także w {{label:Home.Library.Books}}. Kliknij książkę, aby czytać dalej od tego miejsca.
- {{label:Book.Contents.Title}} otwiera spis treści książki, a {{label:Book.Search.Open}} znajduje w niej tekst, jeśli PDF je zawiera. Zeskanowana książka nie ma tekstu do przeszukania.
- Studio samo znajduje diagramy na każdej stronie. Najedź wskaźnikiem na diagram, aby zobaczyć jego obramowanie, i kliknij go.
- Jeśli diagram nie ma obramowania, kliknij {{label:Book.SelectDiagram}} i narysuj wokół niego ramkę.
- Okno pokazuje rozpoznaną pozycję. Porównaj ją z książką, w razie potrzeby popraw pola, wybierz, kto jest na posunięciu, i kliknij {{label:Book.Dialog.Analyse}}. Jeśli książka pokazuje szachownicę od strony czarnych, najpierw kliknij {{label:Book.Dialog.TurnBoard}}.
- Pozycja zastępuje partię na szachownicy tej karty. Jeśli ta partia ma niezapisane zmiany, Studio najpierw pyta.
- Rozpoznawanie działa na tym komputerze i nie wymaga połączenia z AI. Z połączeniem AI w [[settings-category:coach]] okno może też odczytać diagram przez AI. Przed pierwszym odczytem Studio mówi, co wysyła.
- Z połączeniem AI {{label:Book.Dialog.AnalyseWithMoves}} odczytuje też ruchy, które książka podaje po diagramie, z jego strony i, jeśli tekst tam trwa dalej, z następnej strony. Studio sprawdza każdy ruch: ruch, którego nie da się zagrać, kończy swój wariant i zostaje jako komentarz „Niejasne w książce”. Przed pierwszym odczytem Studio pokazuje, co wysyła.
- Jeśli plik książki został przeniesiony lub zmieniono jego nazwę, panel oferuje {{label:Book.OpenAgain}}.
