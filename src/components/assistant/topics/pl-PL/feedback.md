---
id: feedback
title: Opinie, dzienniki, czyszczenie zapisanych danych i aktualizacje
summary: Wyślij opinię, otwórz dzienniki aplikacji, przeładuj lub wyczyść zapisane dane, sprawdź wersję aplikacji i zainstaluj aktualizacje.
source: d54fc43e08ba6e57
---

Użyj [[feedback]] ({{label:Menu.Help.SendFeedback}}), aby zgłosić błąd, zasugerować funkcję, przesłać pochwałę lub podzielić się inną uwagą bezpośrednio z twórcą aplikacji.

Formularz opinii możesz otworzyć w dowolnym momencie przyciskiem {{label:Navigation.Feedback}} na pasku nawigacji lub przez {{label:Menu.Help}} -> {{label:Menu.Help.SendFeedback}}.

W formularzu możesz wybrać rodzaj zgłoszenia ({{label:Feedback.Type.Bug}}, {{label:Feedback.Type.Suggestion}}, {{label:Feedback.Type.Praise}} lub {{label:Feedback.Type.Other}}), wpisać wiadomość (od 10 do 5 000 znaków), opcjonalnie podać adres e-mail do odpowiedzi oraz opcjonalnie dołączyć zrzut ekranu ({{label:Feedback.TakeScreenshot}}) lub obraz ({{label:Feedback.ChooseImage}}). Wraz z wiadomością przesyłana jest wersja aplikacji oraz system operacyjny.

Gdy coś w Studio nie działa lub czegoś brakuje, Coach może przygotować wiadomość do Felixa, który tworzy Studio. Pojawia się ona na karcie pod odpowiedzią: wyślij ją przyciskiem {{label:PersonalCoach.Feedback.Send}}, zmień w formularzu opinii przyciskiem {{label:PersonalCoach.Feedback.Edit}} lub odrzuć przyciskiem {{label:PersonalCoach.Feedback.Decline}}. Całą wiadomość możesz przeczytać na karcie, a bez twojego kliknięcia nic nie zostanie wysłane.

Narzędzia diagnostyczne znajdują się w [[settings-category:advanced]] ({{label:Settings.Advanced}}):
- **Dzienniki**: otwórz [[setting:open-logs]] ({{label:Menu.Help.OpenLogs}}), aby otworzyć folder z plikami dzienników aplikacji.
- **Przeładuj**: otwórz [[setting:reload]] ({{label:Menu.View.Reload}}), aby przeładować okno aplikacji.
- **Wyczyść zapisane dane**: otwórz [[setting:clear-saved-data]] ({{label:Menu.Help.ClearSavedData}}), aby po potwierdzeniu usunąć ustawienia, listy kont i silników, układy szachownicy, przygotowania do przeciwników i otwarte karty. Partie z niezapisanymi zmianami zostaną utracone; pytanie podaje ich liczbę. Pliki PGN, bazy danych i postępy treningu pozostaną.

**Wersja aplikacji i aktualizacje**:
- Sprawdź zainstalowaną wersję, wersję Tauri i system operacyjny przez {{label:Menu.Help}} -> {{label:Menu.Help.About}} w menu aplikacji. Zainstalowana wersja jest też podana na samym dole [[page:settings]].
- Studio automatycznie sprawdza aktualizacje po uruchomieniu. Gdy dostępna jest aktualizacja, okno potwierdzenia pyta, czy ją pobrać. Następnie powiadomienie pokazuje postęp, a gdy aktualizacja jest gotowa, przycisk {{label:Updater.RestartNow}}. Studio nigdy nie uruchamia się ponownie samo. Jeśli karta może mieć niezapisane zmiany, przycisk nie uruchamia Studio ponownie: zapisz zmiany, a potem naciśnij go jeszcze raz. Bez użycia przycisku nowa wersja w systemach Linux i macOS uruchomi się przy następnym otwarciu Studio. W systemie Windows nie jest jeszcze zainstalowana i Studio zaproponuje ją wtedy ponownie.
