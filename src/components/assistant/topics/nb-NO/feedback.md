---
id: feedback
title: Tilbakemelding, logger, fjerne lagrede data og oppdateringer
summary: Send tilbakemelding, åpne programlogger, last inn på nytt eller fjern lagrede data, sjekk appversjon og installer oppdateringer.
source: d54fc43e08ba6e57
---

Bruk [[feedback]] ({{label:Menu.Help.SendFeedback}}) til å melde fra om feil, foreslå funksjoner, sende ros eller dele andre tilbakemeldinger direkte med utvikleren.

Du kan åpne tilbakemeldingsskjemaet når som helst fra knappen {{label:Navigation.Feedback}} i navigasjonslinjen eller via {{label:Menu.Help}} -> {{label:Menu.Help.SendFeedback}}.

I tilbakemeldingsskjemaet kan du velge kategori ({{label:Feedback.Type.Bug}}, {{label:Feedback.Type.Suggestion}}, {{label:Feedback.Type.Praise}} eller {{label:Feedback.Type.Other}}), skrive en melding (10 til 5 000 tegn), eventuelt oppgi en e-postadresse for svar og eventuelt legge ved et skjermbilde ({{label:Feedback.TakeScreenshot}}) eller et bilde ({{label:Feedback.ChooseImage}}). Appversjonen og operativsystemet ditt sendes sammen med meldingen.

Når noe i Studio ikke fungerer eller mangler, kan Coach forberede en melding til Felix, som lager Studio. Den står på et kort under svaret: send den med {{label:PersonalCoach.Feedback.Send}}, endre den i tilbakemeldingsskjemaet med {{label:PersonalCoach.Feedback.Edit}}, eller avslå den med {{label:PersonalCoach.Feedback.Decline}}. Du kan lese hele meldingen på kortet, og ingenting sendes uten at du klikker.

Feilsøkingsverktøy ligger under [[settings-category:advanced]] ({{label:Settings.Advanced}}):
- **Logger**: åpne [[setting:open-logs]] ({{label:Menu.Help.OpenLogs}}) for å åpne mappen som inneholder programmets loggfiler.
- **Last inn på nytt**: åpne [[setting:reload]] ({{label:Menu.View.Reload}}) for å laste programvinduet på nytt.
- **Fjern lagrede data**: åpne [[setting:clear-saved-data]] ({{label:Menu.Help.ClearSavedData}}) for å slette innstillingene, listene over kontoer og sjakkmotorer, brettoppsett, forberedelser mot motstandere og åpne faner etter bekreftelse. Partier med ulagrede endringer går tapt; spørsmålet sier hvor mange det er. PGN-filer, databaser og treningsfremgang beholdes.

**Appversjon og oppdateringer**:
- Kontroller installert versjon, Tauri-versjon og operativsystem via {{label:Menu.Help}} -> {{label:Menu.Help.About}} i programmenyen. Den installerte versjonen vises også nederst på [[page:settings]].
- Studio ser automatisk etter oppdateringer etter oppstart. Når en oppdatering er tilgjengelig, spør en bekreftelsesdialog om du vil laste den ned. Deretter viser et varsel fremdriften og, når oppdateringen er klar, knappen {{label:Updater.RestartNow}}. Studio starter aldri på nytt av seg selv. Hvis en fane kan ha ulagrede endringer, starter ikke knappen Studio på nytt: lagre endringene dine, og trykk på den igjen. Uten knappen starter den nye versjonen neste gang du åpner Studio på Linux og macOS. På Windows er den ikke installert ennå, og Studio tilbyr den igjen da.
