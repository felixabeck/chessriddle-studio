---
id: browser-extension
title: Browserextensie en links naar partijen
summary: Open partijen van Lichess en Chess.com rechtstreeks in Studio met chessriddle-studio://-links.
source: 252539a8c43c64d1
---

ChessRiddle Studio verwerkt `chessriddle-studio://`-links naar partijen die de browserextensie of je besturingssysteem doorgeeft.

Als er een link `chessriddle-studio://import?url=<URL van de partij>` naar een partij op Lichess of Chess.com wordt geopend:
- Studio haalt de PGN van de partij op bij Lichess of Chess.com.
- De partij opent in een nieuw analysetabblad en het venster gaat naar het bord.
- Een afgelopen partij die je hebt gespeeld op een account waarvan je de partijen hebt gedownload, opent als de opgeslagen partij in je gedownloade partijen, zodat je analyse daar wordt opgeslagen. Ontbreekt de partij, dan voegt Studio haar eerst toe.
- Terwijl de partij wordt geladen, toont een melding de voortgang en eventuele fouten als de partij niet kan worden opgehaald.

Op macOS en Windows registreert het installatieprogramma het URL-schema `chessriddle-studio://` automatisch. Bij AppImage-versies voor Linux registreert Studio bij het starten een handler voor `chessriddle-studio://`, zodat de browser links aan de app kan doorgeven.

Je kunt de URL van een partij op Lichess of Chess.com ook zonder de extensie importeren: open [[page:new-tab]], klik op {{label:Home.Card.ImportGame.Button}}, kies {{label:Import.Online}} en plak de {{label:Import.GameURL}}.
