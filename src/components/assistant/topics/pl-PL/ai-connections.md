---
id: ai-connections
title: Coach i połączenia AI
summary: Połącz dostawcę AI lub model lokalny, aby włączyć Coach.
source: 20317703c58b4ebd
---

Połączenia AI zasilają Coach na każdej stronie i przy szachownicy. Pytaj go o swoje szachy albo o to, jak działa Studio. Zarządzaj swoimi połączeniami w [[settings-category:coach]] ({{label:Settings.AI}}).

Połączenie może też odczytać pozycję lekcji z obrazu w [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}): wysyłany jest tylko obraz, po komunikacie, który pyta raz dla każdego połączenia.

Aby dodać połączenie, wybierz jedną z tych opcji w [[settings-category:coach]]:
- {{label:Settings.Coach.SignIn.ChatGpt}}: zaloguj się za pomocą swojego konta ChatGPT w przeglądarce. Wymaga planu ChatGPT Plus lub Pro: ChatGPT nie pozwala innym aplikacjom korzystać z darmowego konta.
- {{label:Settings.Coach.SignIn.Grok}}: zaloguj się do Grok za pomocą kodu urządzenia (nieoficjalne).
- {{label:Settings.Coach.Connections.Add}}: podaj adres bazowy zgodny z OpenAI i opcjonalny klucz API. Dostępne są gotowe ustawienia dla OpenAI, Google Gemini, DeepSeek, Qwen, OpenRouter, Ollama i LM Studio. Trener wysyła z każdym pytaniem ponad 20 000 tokenów, jeszcze przed Twoimi słowami. Lokalny model w Ollama lub LM Studio potrzebuje więc długości kontekstu co najmniej 64 000 tokenów, którą ustawia się w tym programie. Przy mniejszej pytania kończą się błędem albo model nie widzi ich części.

Klucze i dane logowania są przechowywane w systemowym pęku kluczy na Twoim komputerze. Gdy zapisane jest co najmniej jedno połączenie, Coach pojawia się w menu {{label:Menu.Help}} ({{label:Navigation.AskCoach}}) oraz na pasku nawigacji ({{label:Navigation.AskCoach}}).

Wybierz połączenie, model i poziom rozumowania w [[setting:coach-model]] ({{label:Settings.Coach.Model}}). Coach odpowiada przy użyciu tego wyboru. Przycisk modelu obok {{label:Coach.Send}} pokazuje, który model odpowiada, i zmienia ten sam wybór; obok znajduje się {{label:Coach.NewConversation}}.

Użyj {{label:Settings.Coach.Connection.Check}} przy połączeniu, aby je sprawdzić i wyświetlić dostępne modele, lub {{label:Settings.Coach.Connection.Remove}}, aby je usunąć.

Aby używać Coach na tablicy analizy:
- Otwórz kartę {{label:Board.Tabs.Coach}} (lub naciśnij skrót {{label:Settings.Keybinds.Actions.COACH_TAB}}).
- Coach wymaga lokalnego silnika szachowego do weryfikacji wariantów analizy. Wybierz, z którego silnika korzysta, w [[setting:coach-engine]] ({{label:Settings.Coach.Engine}}), lub zainstaluj silnik w [[page:engines]] ({{label:SideBar.Engines}}).
- Pytaj o pozycję na szachownicy, o całą partię albo o swój trening. Coach sprawdza pozycję silnikiem tylko wtedy, gdy wymaga tego Twoje pytanie.
- Na ciągi ruchów w odpowiedziach Coach można najechać kursorem lub kliknąć je, aby podejrzeć na miniszachownicy bez zmieniania partii. Kliknij {{label:Coach.InsertLine}} obok wariantu, aby wstawić go jako wariant.

Co Trener wie i robi:
- Trener zna Twój plan treningowy i materiały, notatnik, dziennik i przeglądy treningu oraz przeanalizowane partie, i rozmawia z Tobą o treningu, partiach i postępach. Jako Twój ranking bierze najnowszą partię z rankingiem dla każdego serwisu i tempa spośród przeanalizowanych partii, które czyta, każdą z datą tej partii, więc stary ranking widać jako stary. O każdym materiale treningowym wie, jaki ma tytuł, rodzaj, obszar, notatkę, źródło, serię i status oraz ile czasu z nim zapisałeś, nigdy nie zna jego lokalizacji i nie może otworzyć samego materiału. Gdy załączysz plik do materiału, Trener może go przeszukać i przeczytać części, których wymaga pytanie.
- Zaakceptuj informację Trenera raz na połączenie AI: pierwsze pytanie wysłane z połączeniem otwiera informację, a kliknięcie {{label:PersonalCoach.Notice.Accept}} wysyła pytanie (wcześniej nic nie jest wysyłane). Informacja wymienia, co jest wysyłane do dostawcy tego połączenia; ta sama lista jest na końcu tej strony. Możesz też otworzyć informację wcześniej przyciskiem {{label:PersonalCoach.ShowNotice}} na karcie wprowadzenia w [[page:personal-coach]] ({{label:PersonalCoach.Intro.Title}}) albo gdy okno importu lub uruchomione działanie oferuje ją dla połączenia, które jeszcze jej nie zaakceptowało. Aby zatrzymać Trenera dla połączenia, usuń to połączenie w [[settings-category:coach]] ({{label:Settings.AI}}). Gdy nowy tekst informacji zmienia to, co jest wysyłane, Trener pyta jeszcze raz przed kolejnym pytaniem; mówią o tym karta wprowadzenia i panel Trenera.
- Kliknij {{label:Navigation.AskCoach}} w nagłówku, aby otworzyć panel boczny z Coach obok każdej strony niebędącej analizą, lub otwórz [[page:coach]] ({{label:SideBar.Coach}}). Na tablicy analizy {{label:Navigation.AskCoach}} otwiera panel {{label:Board.Tabs.Coach}} tablicy. Tam to ten sam Coach z tą samą rozmową: widzi też partię, sprawdza warianty silnikiem, a jego warianty możesz wstawić do partii. Do sprawdzania wariantów potrzebuje silnika. Gdy Coach wymienia posunięcie z partii, kliknięcie przenosi szachownicę do tego posunięcia. Przycisk {{label:Board.SecondWindow.Move}} u góry panelu bocznego przenosi Coacha do drugiego okna, gdzie pozostaje podczas przełączania tablic i stron. Pytania i odpowiedzi możesz zaznaczać i kopiować. Rozmowa należy do okna, nie do partii. Studio zapisuje ją na tym komputerze, więc po ponownym uruchomieniu jest znowu otwarta. {{label:Coach.Conversations}} obok {{label:Coach.NewConversation}} pokazuje wcześniejsze rozmowy według dni, do otwarcia, zmiany nazwy lub usunięcia, a długą listę można przeszukać; otwarta wcześniejsza rozmowa czyta partię, która jest teraz otwarta.
- Gdy po raz pierwszy otworzysz panel boczny, a Coach nie ma jeszcze notatek o tobie, karta proponuje, by Coach cię poznał: {{label:PersonalCoach.Setup.Start}} rozpoczyna kilka krótkich pytań o twój cel, twój czas i to, jak trenujesz, a każde z nich możesz pominąć, po czym Coach może zaproponować plan treningowy. {{label:PersonalCoach.Setup.NotNow}} odkłada kartę, a {{label:PersonalCoach.Setup.Button}} rozpoczyna pytania później.
- W [[page:coach]] → {{label:Coach.Section.MyGames}} przycisk {{label:Coach.Insights.AskCoach}} pyta Coacha, co się powtarza w partiach pokazanych w sekcji, z jej okresem i filtrami; Coach czyta wtedy jeden wiersz na partię, do 100. Przy najnowszym podsumowaniu tygodnia i najnowszym podsumowaniu miesiąca w [[page:coach-training]] przycisk {{label:Coach.Training.Review.Discuss}} pozwala omówić to podsumowanie. Oba pojawiają się, dopóki istnieje połączenie AI.
- Zapytaj Coacha o rozegrane przez siebie partie, na przykład o ostatnie partie, partię z kimś albo partię w danym otwarciu lub z określonego czasu: wyszukuje je wśród Twoich przeanalizowanych partii i czyta te, których potrzebuje pytanie, z Twoimi komentarzami, analizą i Twoją notatką. Podczas pracy pokazuje, kiedy przegląda Twoje partie i którą partię czyta. Znaleźć można tylko przeanalizowane partie: wystarczająco długie, nie za długie i mieszczące się w okresie analizy. Gdy Coach wymienia w odpowiedzi jedną z Twoich partii, przycisk obok otwiera tę partię z jej analizą.
- Gdy jedna z twoich partii nie ma jeszcze analizy, Coach może powiedzieć dlaczego, a ty możesz go poprosić o jej przeanalizowanie: do 20 partii naraz, także partie starsze niż 12 miesięcy i przy wyłączonej automatycznej analizie. Twój silnik analizuje je w tle na tym komputerze, przed wszystkimi innymi partiami. Zapytaj Coacha później ponownie, aby omówić wynik. W ten sposób można przeanalizować tylko partie, które sam rozegrałeś.
- Trener prowadzi swoją pamięć o Tobie w [[page:coach]] → {{label:Coach.Section.Profile}} ({{label:Coach.Profile.Title}}): Twój profil i {{label:Coach.Profile.CoachNotesTitle}}, które sam aktualizuje i czyta przy każdym pytaniu. Jest tam też Twoja historia szachowa; Trener czyta ją, gdy pytanie tego wymaga. Gdy go o to poprosisz albo po wspólnej rozmowie, Trener zmienia też Twoje własne wpisy w notatniku, oznaczone „{{label:Coach.Notebook.Badge.ChangedByCoach}}”, a z tekstu, który mu wysyłasz, tworzy materiały treningowe. Kliknij {{label:Coach.Notebook.Changes.Action.Undo}} pod odpowiedzią lub pod {{label:Coach.Profile.CoachNotesTitle}}, aby cofnąć zmianę. Sam pisze też notatki do partii, dopóki {{label:Coach.WriteAccess.GameNotes}} jest włączone w {{label:Coach.WriteAccess.Title}} w [[page:coach]] → {{label:Coach.Section.MyGames}}: uzupełnia notatkę napisaną przez Ciebie, a Twój własny tekst zastępuje tylko za Twoją zgodą. Gdy jedna odpowiedź wprowadziła kilka zmian, {{label:Coach.Notebook.Changes.Action.UndoAll}} cofa je razem.
- To, co możesz zrobić ręcznie, Trener robi na Twoją prośbę, a prośba wystarczy: zasady w centrum uwagi, zarchiwizowane wpisy, rodzaje błędów, usuwanie wpisów notatnika, otwieranie partii, strony lub trenera, rozpoczynanie sesji ćwiczeń oraz zmiana ustawień Studio wymienionych na liście na końcu tej strony. Trzy przełączniki w „{{label:Coach.WriteAccess.Title}}” ograniczają to, co jeszcze zapisuje; na początku wszystkie są włączone. Dopóki „{{label:Coach.WriteAccess.GameComments}}” jest włączone, Trener na Twoją prośbę zapisuje komentarze, warianty i symbole ruchów w Twoich zapisanych partiach i repertuarach, zmienia dane Twoich partii oraz dodaje partie, warianty, rozdziały i pliki repertuaru. Notatki do partii usuwa tylko wtedy, gdy włączone jest „{{label:Coach.WriteAccess.GameNotes}}”, a materiały treningowe zmienia lub usuwa tylko wtedy, gdy włączone jest „{{label:Coach.WriteAccess.Training}}”. Możesz cofnąć jego zmiany, poza nowym plikiem repertuaru, ustawieniami i tym, które partie liczą się jako twoje; to przywracasz sam. Nigdy nie usuwa plików ani baz, nie zmienia zagranych ruchów, nie wydaje pieniędzy i nie zmienia własnych połączeń i przełączników. Poza tym, co trafia do dostawcy Twojego połączenia AI, wysyła dane poza Studio tylko w jednym przypadku: gdy prosisz go o sprawdzenie repertuaru, Studio wysyła pozycje z niego do ChessDB, a nic nie jest wysyłane, zanim zaakceptujesz informację. Czyta Twoje sesje ćwiczeń repertuaru, w ChessRiddle Training, w zagadkach offline, w trenerze końcówek i w trenerze współrzędnych. Gdy powiesz, że partie pod inną nazwą lub w innej bazie danych są twoje, doda tę nazwę albo włączy źródło w {{label:Coach.YourGames.Title}} na [[page:coach]]; cofasz to sam w tym miejscu. Zapytaj go, co podają twoje księgi debiutowe ChessBase w danej pozycji: czyta księgi dodane przez ciebie do eksploratora debiutów ({{label:Board.Database.OpeningBooks}}) i żadnych innych.
- Dopóki dostęp do zapisu dla „{{label:Coach.WriteAccess.Training}}” jest włączony w „{{label:Coach.WriteAccess.Title}}”, tak jak na początku, Trener sam zapisuje plany treningowe. Gdy jest wyłączony, tylko je proponuje, a Ty otwierasz je przez {{label:PersonalCoach.Proposal.Review}} w [[page:coach-training]] ({{label:Coach.Section.Training}}) i zapisujesz samodzielnie.
- Kliknij głośnik ({{label:CoachVoice.Read}}) pod odpowiedzią, aby jej posłuchać. Za pierwszym razem Studio proponuje pobranie programu mowy i głosu dla języka odpowiedzi; nie każdy język ma już głos. [[setting:coach-read-aloud]] ({{label:Settings.Coach.ReadAloud}}) określa, kiedy odpowiedzi są czytane samoczynnie, a [[setting:coach-voice-speed]] ({{label:Settings.Coach.VoiceSpeed}}) – jak szybko. Głos działa na tym komputerze.
- Kliknij mikrofon ({{label:CoachVoice.Input.Start}}) obok pola pytania, aby wypowiedzieć pytanie, a potem kliknij go ponownie lub naciśnij Enter, aby zakończyć. Nagranie trwa najwyżej 2 minuty. Studio zapisuje na tym komputerze to, co powiesz, i wstawia tekst do pola, gdzie możesz go zmienić; zostaje wysłany dopiero wtedy, gdy go wyślesz. Nagranie nie jest przechowywane.

**{{label:PersonalCoach.Notice.Title}}**

{{label:PersonalCoach.Notice.EveryQuestion.Title}}:
- {{label:PersonalCoach.Notice.EveryQuestion.Conversation}}
- {{label:PersonalCoach.Notice.EveryQuestion.Pictures}}
- {{label:PersonalCoach.Notice.EveryQuestion.Profile}}
- {{label:PersonalCoach.Notice.EveryQuestion.Notes}}
- {{label:PersonalCoach.Notice.EveryQuestion.Log}}
- {{label:PersonalCoach.Notice.EveryQuestion.Calendar}}
- {{label:PersonalCoach.Notice.EveryQuestion.Materials}}
- {{label:PersonalCoach.Notice.EveryQuestion.Games}}
- {{label:PersonalCoach.Notice.EveryQuestion.Overview}}
- {{label:PersonalCoach.Notice.EveryQuestion.Page}}

{{label:PersonalCoach.Notice.LookUp.Title}}:
- {{label:PersonalCoach.Notice.LookUp.Notebook}}
- {{label:PersonalCoach.Notice.LookUp.Background}}
- {{label:PersonalCoach.Notice.LookUp.Games}}
- {{label:PersonalCoach.Notice.LookUp.Repertoire}}
- {{label:PersonalCoach.Notice.LookUp.RepertoireCheck}}
- {{label:PersonalCoach.Notice.LookUp.PracticeSessions}}
- {{label:PersonalCoach.Notice.LookUp.AccountPuzzles}}
- {{label:PersonalCoach.Notice.LookUp.TrainingOptions}}
- {{label:PersonalCoach.Notice.LookUp.Settings}}
- {{label:PersonalCoach.Notice.LookUp.StudioHelp}}
- {{label:PersonalCoach.Notice.LookUp.OwnGames}}
- {{label:PersonalCoach.Notice.LookUp.Databases}}
- {{label:PersonalCoach.Notice.LookUp.OpeningBooks}}
- {{label:PersonalCoach.Notice.LookUp.File}}
- {{label:PersonalCoach.Notice.LookUp.Engine}}

{{label:PersonalCoach.Notice.Board.Title}}:
- {{label:PersonalCoach.Notice.Board.Position}}
- {{label:PersonalCoach.Notice.Board.Repertoire}}
- {{label:PersonalCoach.Notice.Board.Review}}
- {{label:PersonalCoach.Notice.Board.Engine}}

{{label:PersonalCoach.Notice.OnStart.Title}}:
- {{label:PersonalCoach.Notice.OnStart.Job}}
- {{label:PersonalCoach.Notice.OnStart.ImportNotes}}
- {{label:PersonalCoach.Notice.OnStart.GameNotes}}
- {{label:PersonalCoach.Notice.OnStart.TrackingSheet}}
- {{label:PersonalCoach.Notice.OnStart.Picture}}
- {{label:PersonalCoach.Notice.OnStart.PracticeFeedback}}
