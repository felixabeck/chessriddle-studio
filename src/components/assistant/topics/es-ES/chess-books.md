---
id: chess-books
title: Libros de ajedrez (PDF)
summary: Abre un libro de ajedrez en PDF junto al tablero, haz clic en un diagrama para llevar su posición al tablero y analízala.
source: dcd55e9c0a89c5ae
---

Para abrir un libro de ajedrez, elige {{label:Menu.File.OpenBook}} en el menú de la aplicación o haz clic en {{label:Home.Card.OpenBook.Button}} en [[page:new-tab]] y elige un archivo PDF. El libro se abre en una pestaña de análisis: el tablero a la izquierda y las páginas en el panel {{label:Board.Tabs.Book}} a la derecha. Studio recuerda la página en la que estabas, también tras reiniciar.

- {{label:Book.FitPage}} muestra una página entera y la rueda pasa las páginas. {{label:Book.FitWidth}} muestra todas las páginas en una lista larga. Mantén pulsada Ctrl (Cmd en un Mac) y gira la rueda para ampliar o reducir, o usa los botones con la lupa.
- Tus últimos libros están en la lista de [[page:new-tab]] con la página en la que estabas, también en {{label:Home.Library.Books}}. Haz clic en uno para seguir leyendo allí.
- {{label:Book.Contents.Title}} abre el índice del libro y {{label:Book.Search.Open}} encuentra un texto en él, si el PDF los contiene. Un libro escaneado no tiene texto que buscar.
- Studio encuentra por sí mismo los diagramas de cada página. Pasa el puntero sobre un diagrama para ver su contorno y haz clic en él.
- Si un diagrama no tiene contorno, haz clic en {{label:Book.SelectDiagram}} y dibuja un recuadro a su alrededor.
- Un diálogo muestra la posición reconocida. Compárala con el libro, corrige casillas si hace falta, elige quién juega y haz clic en {{label:Book.Dialog.Analyse}}. Si el libro muestra el tablero desde el lado de las negras, haz clic antes en {{label:Book.Dialog.TurnBoard}}.
- La posición sustituye a la partida del tablero de esta pestaña. Si esa partida tiene cambios sin guardar, Studio pregunta antes.
- El reconocimiento se hace en este ordenador y no necesita conexión de IA. Con una conexión de IA en [[settings-category:coach]], el diálogo también puede leer el diagrama con IA. Antes de la primera lectura, Studio indica qué envía.
- Con una conexión de IA, {{label:Book.Dialog.AnalyseWithMoves}} también lee las jugadas que el libro da tras el diagrama, de su página y, si el texto sigue allí, de la página siguiente. Studio comprueba cada jugada: una jugada que no se puede jugar termina su línea y queda como comentario «Poco claro en el libro». Antes de la primera lectura, Studio indica qué envía.
- Si el archivo del libro se movió o se renombró, el panel ofrece {{label:Book.OpenAgain}}.
