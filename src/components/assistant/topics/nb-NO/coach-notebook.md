---
id: coach-notebook
title: Trener: din notatbok
summary: Hold styr på egne sjakkprinsipper, leksjoner knyttet til stillinger og studienotater i Studio, med daglige sikkerhetskopier og Markdown-eksport.
source: 6a6c0ad25072eb30
---

Åpne [[page:coach]] ({{label:SideBar.Coach}}) og bytt til [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) for å samle egne sjakkprinsipper, stillingsleksjoner og studienotater på ett sted. Notatboken starter tom, blir på denne datamaskinen og fungerer uten KI-tilkobling.

Notatboken har tre faner med tellere:
- {{label:Coach.Notebook.Tab.Principles}}: regler og vaner du vil spille etter. Sett opptil fem prinsipper i fokus slik at de vises først under {{label:Coach.Notebook.Focus.Heading}}. Studio anbefaler rundt tre; arkivering fjerner et prinsipp fra fokus.
- {{label:Coach.Notebook.Tab.Lessons}}: nøkkelstillinger med en valgfri trekkrekke og notater. Klikk {{label:Coach.Notebook.Action.OpenInAnalysis}} på et leksjonskort for å åpne stillingen og linjen i en ny analysefane.
- {{label:Coach.Notebook.Tab.Notes}}: frie studienotater, refleksjoner og påminnelser.

Klikk {{label:Coach.Notebook.Action.New}} for å opprette et innlegg, eller {{label:Coach.Notebook.Action.Edit}} på et kort for å endre det:
- Legg til en valgfri gruppe for å ordne kort under gruppeoverskrifter, med ugrupperte innlegg først. Eksisterende grupper foreslås automatisk.
- Skriv notater som ren tekst med enkel formatering: avsnitt, `-`- og `1.`-lister, `**fet**`, `*kursiv*` og innebygd kode i grave-aksenter.
- Bruk søkefeltet for å filtrere på tittel, notater, gruppe eller kilde.
- Bruk {{label:Coach.Notebook.Action.Archive}} for å skjule eldre innlegg, slå på {{label:Coach.Notebook.ShowArchived}} for å vise dem igjen, og klikk {{label:Coach.Notebook.Action.Restore}} for å hente dem tilbake. {{label:Coach.Notebook.Action.Delete}} spør én gang og sletter permanent.

For å lagre en stilling direkte fra et analysebrett åpner du {{label:Board.Action.More}} i topplinjen og velger {{label:Board.Action.SavePositionToNotebook}}. Studio fyller ut den valgte stillingen, brettretningen, opptil ti etterfølgende trekk og en kilde fra partidataene uten å endre partiet.

Åpne menyen {{label:Coach.Notebook.Menu.Label}} for eksport og sikkerhetskopier:
- Velg {{label:Coach.Notebook.Menu.Export}} for å lagre én Markdown-fil med alle aktive innlegg og et tillegg for arkiverte innlegg.
- Studio lagrer automatisk en daglig sikkerhetskopi før dagens første endring og beholder de sju nyeste kopiene. Menyen viser datoen for nyeste kopi.
- Hvis notatbokfilen blir skadet, lar Studio den være urørt og tilbyr to gjenopprettingsvalg: gjenopprett nyeste gyldige sikkerhetskopi, eller velg {{label:Coach.Notebook.Recovery.StartEmpty}}. Begge valgene tar vare på den skadede filen som en egen kopi.
