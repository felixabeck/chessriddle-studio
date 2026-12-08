---
id: chess-books
title: Libros de ajedrez (PDF)
summary: Abre un libro de ajedrez en PDF junto al tablero, haz clic en un diagrama para llevar su posición al tablero y analízala.
source: 622f521b79d6a351
---

Para abrir un libro de ajedrez, elige {{label:Menu.File}} -> {{label:Menu.File.OpenBook}} o haz clic en {{label:Home.Card.OpenBook.Button}} en [[page:new-tab]] y elige un archivo PDF. El libro se abre en una pestaña de análisis: el tablero a la izquierda y las páginas en el panel {{label:Board.Tabs.Book}} a la derecha. Studio recuerda la página en la que estabas, también tras reiniciar.

- Studio encuentra por sí mismo los diagramas de cada página. Pasa el puntero sobre un diagrama para ver su contorno y haz clic en él.
- Si un diagrama no tiene contorno, haz clic en {{label:Book.SelectDiagram}} y dibuja un recuadro a su alrededor.
- Un diálogo muestra la posición reconocida. Compárala con el libro, corrige casillas si hace falta, elige quién juega y haz clic en {{label:Book.Dialog.Analyse}}. Si el libro muestra el tablero desde el lado de las negras, haz clic antes en {{label:Book.Dialog.TurnBoard}}.
- La posición sustituye a la partida del tablero de esta pestaña. Si esa partida tiene cambios sin guardar, Studio pregunta antes.
- El reconocimiento se hace en este ordenador y no necesita conexión de IA. Con una conexión de IA en [[settings-category:coach]], el diálogo también puede leer el diagrama con IA. Antes de la primera lectura, Studio indica qué envía.
- Con una conexión de IA, {{label:Book.Dialog.AnalyseWithMoves}} también lee las jugadas que el libro da tras el diagrama, de su página y, si el texto sigue allí, de la página siguiente. Studio comprueba cada jugada: una jugada que no se puede jugar termina su línea y queda como comentario «Poco claro en el libro». Antes de la primera lectura, Studio indica qué envía.
- Si el archivo del libro se movió o se renombró, el panel ofrece {{label:Book.OpenAgain}}.
