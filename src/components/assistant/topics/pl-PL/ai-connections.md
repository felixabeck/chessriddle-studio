---
id: ai-connections
title: Coach i połączenia AI
summary: Połącz dostawcę AI lub model lokalny, aby włączyć Coach na tablicy analizy oraz Assistant.
source: 2f1cded08b44b24a
---

Połączenia AI zasilają zarówno Coach (na tablicy analizy), jak i Assistant. Zarządzaj swoimi połączeniami w [[settings-category:coach]] ({{label:Settings.AI}}).

Połączenie może też odczytać pozycję lekcji z obrazu w [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}): wysyłany jest tylko obraz, po komunikacie, który pyta raz dla każdego połączenia.

Aby dodać połączenie, wybierz jedną z tych opcji w [[settings-category:coach]]:
- {{label:Settings.Coach.SignIn.ChatGpt}}: zaloguj się za pomocą swojego konta ChatGPT w przeglądarce.
- {{label:Settings.Coach.SignIn.Grok}}: zaloguj się do Grok za pomocą kodu urządzenia (nieoficjalne).
- {{label:Settings.Coach.Connections.Add}}: podaj adres bazowy zgodny z OpenAI i opcjonalny klucz API. Dostępne są gotowe ustawienia dla OpenAI, Google Gemini, DeepSeek, Qwen, OpenRouter, Ollama i LM Studio.

Klucze i dane logowania są przechowywane w systemowym pęku kluczy na Twoim komputerze. Gdy zapisane jest co najmniej jedno połączenie, Assistant pojawia się w menu {{label:Menu.Help}} ({{label:Menu.Help.Assistant}}) oraz na pasku nawigacji ({{label:Navigation.Assistant}}).

Wybierz połączenie, model i poziom rozumowania w [[setting:coach-model]] ({{label:Settings.Coach.Model}}). Zarówno Coach, jak i Assistant odpowiadają przy użyciu tego jednego wyboru. Przycisk modelu obok {{label:Coach.Send}} w obu panelach pokazuje, który model odpowiada, i zmienia ten sam wybór; obok znajduje się {{label:Coach.NewConversation}}.

Użyj {{label:Settings.Coach.Connection.Check}} przy połączeniu, aby je sprawdzić i wyświetlić dostępne modele, lub {{label:Settings.Coach.Connection.Remove}}, aby je usunąć.

Aby używać Coach na tablicy analizy:
- Otwórz kartę {{label:Board.Tabs.Coach}} (lub naciśnij skrót {{label:Settings.Keybinds.Actions.COACH_TAB}}).
- Coach wymaga lokalnego silnika szachowego do weryfikacji wariantów analizy. Wybierz, z którego silnika korzysta, w [[setting:coach-engine]] ({{label:Settings.Coach.Engine}}), lub zainstaluj silnik w [[page:engines]] ({{label:SideBar.Engines}}).
- Zadawaj pytania o bieżącą pozycję. Przed pierwszą wiadomością do danego połączenia Studio wyświetla informację o tym, co jest wysyłane (pozycja, PGN bieżącej partii, analiza silnika, statystyki ruchów z bazy odniesienia jeśli jest wybrana oraz pasujące warianty z repertuaru).
- Na ciągi ruchów w odpowiedziach Coach można najechać kursorem lub kliknąć je, aby podejrzeć na miniszachownicy bez zmieniania partii. Kliknij {{label:Coach.InsertLine}} obok wariantu, aby wstawić go jako wariant.

Aby korzystać ze swojego osobistego Coach:
- Twój osobisty Coach zna Twój plan treningowy i materiały, notatnik, dziennik i przeglądy treningu oraz przeanalizowane partie, i rozmawia z Tobą o treningu, partiach i postępach. Jako Twój ranking bierze najnowszą partię z rankingiem dla każdego serwisu i tempa spośród przeanalizowanych partii, które czyta, każdą z datą tej partii, więc stary ranking widać jako stary. O każdym materiale treningowym wie, jaki ma tytuł, rodzaj, obszar i notatkę, czy go ukończyłeś i ile czasu z nim zapisałeś, nigdy nie zna jego lokalizacji i nie może otworzyć samego materiału.
- Włączaj go dla każdego połączenia AI przyciskiem {{label:PersonalCoach.TurnOn}} na karcie powitalnej na stronie [[page:personal-coach]] ({{label:PersonalCoach.Intro.Title}}) lub w trybie {{label:PersonalCoach.Title}} panelu bocznego. Wyłączaj go dla wybranego połączenia w [[settings-category:coach]] ({{label:Settings.AI}}) → [[setting:coach-personal]] ({{label:Settings.Coach.PersonalCoach}}).
- Przed włączeniem Studio wyświetla informację o tym, co każde pytanie wysyła do dostawcy tego połączenia: Twoje pytanie i bieżącą rozmowę; notatki Coach; Twój plan treningowy; zasady w centrum uwagi; dziennik i przeglądy treningu wraz z materiałem każdej sesji; Twoje materiały treningowe z notatkami, informacją, czy są ukończone, i czasem poświęconym każdemu z nich; wpisy z notatnika i notatki do partii sprawdzane przez Coach; podsumowanie przeanalizowanych partii z datami, wynikami, nazwiskami przeciwników, rankingami obu graczy i informacją, czy partia została rozegrana na Lichess, na Chess.com czy gdzie indziej, wraz z Twoim najnowszym rankingiem dla każdego serwisu i tempa; oraz zawartość otwartej strony. Studio informuje Coach o tym, co pokazuje otwarta strona przy każdym pytaniu. Gdy pytasz z szachownicy analizy, pytanie wysyła też pozycję, partię z twoimi komentarzami, to, co twoje pliki repertuaru grają z tej pozycji, analizę partii i twoją notatkę do niej oraz to, co o pozycji mówią silnik i twoja baza referencyjna na tym komputerze. Gdy pytasz o rozegrane przez siebie partie, Coach wyszukuje je wśród twoich przeanalizowanych partii, a pytanie wysyła wtedy także te partie: ich ruchy, twoje komentarze w nich, ich analizę i twoją notatkę do nich.
- Po włączeniu kliknij {{label:Navigation.AskCoach}} w nagłówku, aby otworzyć panel boczny w trybie {{label:PersonalCoach.Title}} obok każdej strony niebędącej analizą (przełącznik u góry zmienia {{label:PersonalCoach.Title}} i {{label:Assistant.Title}}), lub otwórz [[page:coach]] ({{label:SideBar.Coach}}). Na tablicy analizy {{label:Navigation.AskCoach}} otwiera panel {{label:Board.Tabs.Coach}} tablicy, który odpowiada o pozycji. Tam to ten sam Coach z tą samą rozmową: widzi też partię, sprawdza warianty silnikiem, a jego warianty możesz wstawić do partii. Przy szachownicy potrzebuje silnika. Rozmowa należy do okna, nie do partii, i znika po ponownym uruchomieniu; rozmowa, którą panel {{label:Board.Tabs.Coach}} zapisał wcześniej z kartą, wraca, gdy wyłączysz osobistego Coacha.
- W [[page:coach]] → {{label:Coach.Section.MyGames}} przycisk {{label:Coach.Insights.AskCoach}} pyta Coacha, co się powtarza w partiach pokazanych w sekcji, z jej okresem i filtrami; Coach czyta wtedy jeden wiersz na partię, do 100. Przy najnowszym podsumowaniu tygodnia i najnowszym podsumowaniu miesiąca w [[page:coach-training]] przycisk {{label:Coach.Training.Review.Discuss}} pozwala omówić to podsumowanie. Oba pojawiają się tylko przy włączonym osobistym Coachu.
- Zapytaj Coacha o rozegrane przez siebie partie, na przykład o ostatnie partie, partię z kimś albo partię w danym otwarciu lub z określonego czasu: wyszukuje je wśród Twoich przeanalizowanych partii i czyta te, których potrzebuje pytanie, z Twoimi komentarzami, analizą i Twoją notatką. Podczas pracy pokazuje, kiedy przegląda Twoje partie i którą partię czyta. Znaleźć można tylko przeanalizowane partie: wystarczająco długie, nie za długie i mieszczące się w okresie analizy.
- Coach zapisuje notatki w [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) na karcie {{label:Coach.Notebook.Tab.CoachNotes}}, oznaczone jako „{{label:Coach.Notebook.Badge.WrittenByCoach}}”. Kliknij {{label:Coach.Notebook.Changes.Action.Undo}} pod odpowiedzią lub w {{label:Coach.Notebook.Tab.CoachNotes}}, aby cofnąć zmianę.
- Proponuje tylko plany treningowe, które otwierasz przez {{label:PersonalCoach.Proposal.Review}} w [[page:coach-training]] ({{label:Coach.Section.Training}}) i zapisujesz samodzielnie. Rozmowa nie jest zachowywana po zamknięciu okna.
