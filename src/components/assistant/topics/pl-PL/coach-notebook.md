---
id: coach-notebook
title: Trener: Twój notatnik
summary: Zbieraj własne zasady szachowe, lekcje powiązane z pozycją i notatki z nauki w Studio, z codziennymi kopiami zapasowymi i eksportem do Markdown.
source: 6a6c0ad25072eb30
---

Otwórz [[page:coach]] ({{label:SideBar.Coach}}) i przejdź do [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}), aby trzymać w jednym miejscu własne zasady gry, lekcje pozycyjne i notatki z nauki. Notatnik zaczyna pusty, pozostaje na tym komputerze i działa bez połączenia AI.

Notatnik ma trzy karty z licznikami:
- {{label:Coach.Notebook.Tab.Principles}}: reguły i nawyki, którymi chcesz się kierować. Wyróżnij do pięciu zasad w priorytecie, aby pojawiały się najpierw w sekcji {{label:Coach.Notebook.Focus.Heading}}. Studio zaleca około trzech; zarchiwizowanie zasady usuwa ją z priorytetu.
- {{label:Coach.Notebook.Tab.Lessons}}: kluczowe pozycje z opcjonalnym wariantem posunięć i notatkami. Kliknij {{label:Coach.Notebook.Action.OpenInAnalysis}} na karcie lekcji, aby otworzyć tę pozycję wraz z linią w nowej karcie analizy.
- {{label:Coach.Notebook.Tab.Notes}}: swobodne notatki z nauki, przemyślenia i przypomnienia.

Kliknij {{label:Coach.Notebook.Action.New}}, aby dodać wpis, lub {{label:Coach.Notebook.Action.Edit}} na karcie, aby go zmienić:
- Dodaj opcjonalną nazwę grupy, aby uporządkować karty pod nagłówkami grup (wpisy bez grupy są wyświetlane najpierw). Istniejące nazwy grup pojawiają się jako podpowiedzi.
- Pisz notatki zwykłym tekstem z lekkim formatowaniem: akapity, listy `-` i `1.`, `**pogrubienie**`, `*kursywa*` oraz kod w linii w grawisach.
- Użyj pola wyszukiwania, aby filtrować po tytule, notatkach, grupie lub źródle.
- Użyj {{label:Coach.Notebook.Action.Archive}}, aby ukryć nieaktywne wpisy, włącz {{label:Coach.Notebook.ShowArchived}}, aby znów je zobaczyć, i kliknij {{label:Coach.Notebook.Action.Restore}}, aby je przywrócić. {{label:Coach.Notebook.Action.Delete}} pyta raz i usuwa na stałe.

Aby zapisać pozycję bezpośrednio z szachownicy analizy, otwórz {{label:Board.Action.More}} na górnym pasku i wybierz {{label:Board.Action.SavePositionToNotebook}}. Studio wstępnie wypełni wybraną pozycję, orientację szachownicy, do dziesięciu kolejnych posunięć oraz źródło z nagłówków partii bez jej modyfikowania.

Otwórz menu {{label:Coach.Notebook.Menu.Label}}, aby eksportować lub sprawdzić kopie zapasowe:
- Wybierz {{label:Coach.Notebook.Menu.Export}}, aby zapisać jeden plik Markdown ze wszystkimi aktywnymi wpisami oraz dodatkiem ze wpisami zarchiwizowanymi.
- Studio automatycznie tworzy codzienną kopię zapasową przed pierwszą zmianą danego dnia i zachowuje siedem najnowszych kopii. Menu pokazuje datę najnowszej kopii.
- Jeśli plik notatnika zostanie uszkodzony, Studio pozostawia go nietkniętym i oferuje dwie akcje odzyskiwania: przywrócenie najnowszej poprawnej kopii zapasowej albo {{label:Coach.Notebook.Recovery.StartEmpty}}. Obie akcje zachowują uszkodzony plik jako osobną kopię.
