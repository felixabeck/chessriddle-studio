---
id: online-accounts
title: Cuentas en línea y preparación contra rivales
summary: Añade cuentas de Lichess y Chess.com, descarga tus partidas y vincula cuentas en línea a jugadores de una base de datos para estudiar las aperturas de un rival.
source: c1c1f3821a5679bc
---

Gestiona tus cuentas de Lichess y Chess.com en [[page:accounts]] ({{label:SideBar.Accounts}}).

Para añadir una cuenta:
1. Haz clic en {{label:Home.Accounts.Add}} en [[page:accounts]].
2. Opcionalmente introduce o selecciona un {{label:Home.Accounts.PlayerName}} para agrupar varias cuentas bajo un mismo perfil de jugador.
3. Elige Lichess o Chess.com en {{label:Home.Accounts.Website}} e introduce el {{label:Home.Accounts.Username}}.
4. En Lichess, marca de forma opcional {{label:Home.Accounts.LoginWithBrowser}} para iniciar sesión mediante OAuth. Iniciar sesión habilita descargas de partidas más rápidas y los exploradores de aperturas en línea de Lichess en el tablero de análisis.
5. Haz clic en {{label:Common.Add}}.

En cada tarjeta de cuenta de [[page:accounts]]:
- Haz clic en {{label:Home.Accounts.UpdateStats}} para actualizar tus puntuaciones y estadísticas.
- Haz clic en el botón de descarga para descargar tus partidas a una base de datos local (las descargas posteriores obtienen solo las partidas nuevas desde la última descarga).
- Después de la primera descarga, Studio obtiene por sí mismo tus partidas nuevas: al iniciarse, cuando vuelves a su ventana y cada media hora mientras está abierto.
- En Linux y macOS, tus partidas descargadas se guardan en un archivo PGN que la primera descarga crea en la carpeta {{label:Library.Folders.OnlineGames}} de [[page:library]].
- Haz clic en {{label:Home.Accounts.RemoveAccount}} para eliminar la cuenta.
- Una vez descargadas las partidas, el lado derecho de [[page:accounts]] muestra tus estadísticas personales ({{label:Home.Personal.Overview}}, {{label:Home.Personal.Ratings}} y {{label:Home.Personal.Openings}}).

Para estudiar las aperturas en línea de un rival desde una base de datos:
1. Abre una base de datos en [[page:library]] y cambia a la pestaña {{label:Databases.Card.Players}}.
2. Selecciona un jugador para abrir su tarjeta de jugador.
3. Haz clic en {{label:Databases.Opponent.AddShort}} junto al nombre del jugador para vincular uno o más nombres de usuario de Lichess o Chess.com a ese jugador.
4. Haz clic en {{label:Databases.Opponent.Manage}} para filtrar por {{label:Databases.OpeningTree.Since}} y {{label:Databases.Opponent.TimeControls}}, o para usar {{label:Databases.Opponent.RemoveGames}} o {{label:Databases.Opponent.Unlink}}.
5. Haz clic en {{label:Databases.Opponent.Download}} (o {{label:Databases.Opponent.Update}}) para obtener sus partidas en línea.
6. Haz clic en {{label:Databases.OpeningTree.Prepare}} desde las pestañas de la tarjeta del jugador ({{label:Home.Personal.Preparation}} o {{label:Home.Personal.Openings}}) para abrir un tablero de análisis con las partidas del rival fijadas en el explorador; abre primero {{label:Home.Personal.Openings}} para explorar su árbol de aperturas presencial y en línea, filtrar por color y {{label:Databases.OpeningTree.Since}}, y elegir una línea concreta.
