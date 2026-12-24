---
id: play-against-engine
title: Gra przeciwko silnikowi
summary: Skonfiguruj partię przeciwko lokalnemu silnikowi lub innemu graczowi, ustaw kontrolę czasu oraz księgę debiutów i graj od dowolnej pozycji.
source: 99ededc7612811bf
---

Aby rozpocząć partię, otwórz [[page:new-tab]] i kliknij {{label:Home.Card.PlayChess.Button}}. Możesz też zagrać od dowolnej pozycji na tablicy analizy, klikając {{label:Board.Action.PlayFromHere}} na górnym pasku szachownicy lub klikając prawym przyciskiem ruch w notacji.

Przed rozpoczęciem partii:
- Dla każdej ze stron wybierz {{label:Board.Opponent.Human}} (z nazwą) lub {{label:Common.Engine}} (wskaż zainstalowany silnik z [[page:engines]] i dostosuj jego opcje UCI dla tej partii).
- Kliknij {{label:Board.Action.ChangeColors}}, aby zamienić Białe i Czarne.
- W {{label:Board.Opponent.TimeSettings}} strona ludzka wybiera {{label:GoMode.Time}} (z {{label:GoMode.Time}} i {{label:Board.Opponent.Increment}}) albo {{label:Board.Opponent.Unlimited}}. Strona silnika wybiera {{label:Board.Opponent.PerMove}}: myśli wtedy stały czas nad każdym ruchem (3 sekundy, jeśli tego nie zmienisz, albo zamiast tego głębokość lub liczbę węzłów), albo {{label:Board.Opponent.Clock}}: gra wtedy z zegarem jak człowiek. Gdy obie strony grają z zegarem, {{label:Board.Opponent.SameTimeControl}} utrzymuje ich czas taki sam: zmiana czasu jednej strony zmienia też czas drugiej. Opcja jest ukryta, gdy silnik gra z ustawieniem {{label:Board.Opponent.PerMove}}, bo taki silnik zachowuje własny czas.
- Dla strony silnika {{label:Board.Opponent.Strength}} daje wybór między {{label:Board.Opponent.FullStrength}} a {{label:Board.Opponent.LimitedStrength}}. Przy {{label:Board.Opponent.LimitedStrength}} suwak ustawia ranking, na którym gra silnik, na przykład około 1500 Elo. Pojawia się to tylko dla silników, które obsługują ograniczenie siły, takich jak Stockfish. Wątki CPU i rozmiar hasha silnika znajdziesz w {{label:Board.Opponent.AdvancedSettings}}. Maia nie ma pełnej siły: jej suwak ustawia ranking Lichess człowieka, którego naśladuje.
- Opcjonalnie zaznacz {{label:Board.Opponent.EnableOpeningBook}}, wybierz {{label:Board.Opponent.OpeningBookFile}} i ustaw {{label:Board.Opponent.OpeningBookMaxPlies}}. Księga PGN lub EPD daje partii losowy początek; nie jest używana, jeśli zaczynasz od własnej pozycji lub własnych posunięć.
- Użyj {{label:Board.Action.EditPosition}} w menu {{label:Board.Action.More}} na górnym pasku szachownicy (lub naciśnij `E`) przed startem, jeśli chcesz zagrać z własnej pozycji.
- Kliknij {{label:Board.Opponent.StartGame}}, aby rozpocząć.

W trakcie partii:
- Ruchy z wyprzedzeniem (premoves) są włączone podczas gry człowieka przeciwko silnikowi.
- Użyj {{label:Board.Action.TakeBack}} na górnym pasku szachownicy, aby cofnąć swój ostatni ruch.
- Kliknij {{label:Board.Opponent.Resign}} (lub {{label:Board.Opponent.Abort}} w meczu silnik kontra silnik), aby zakończyć partię.
- Kliknij {{label:Board.Analysis.Analyze}} w dowolnym momencie, aby przełączyć kartę w tryb analizy, lub {{label:Board.Analysis.Logs}}, aby obejrzeć dzienniki silnika.
- Po zakończeniu partii kliknij {{label:Home.NewGame}}, aby ustawić kolejną partię.

Aby skopiować partię jako PGN, wybierz {{label:Board.Action.CopyPgn}} w menu {{label:Board.Action.More}} (`Ctrl/Cmd+K`). Przed partią lub po niej {{label:Board.Action.PasteGame}} (`Ctrl/Cmd+V`, gdy szachownica ma fokus) otwiera PGN lub FEN ze schowka w nowej karcie analizy. Podczas trwającej partii ta opcja jest niedostępna.
