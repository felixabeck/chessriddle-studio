---
id: chessbase-import
title: Importar bases de datos de ChessBase
summary: Importa una base de datos o un archivo comprimido de ChessBase directamente en una base de datos de Studio.
source: 82575b7dc213ad38
---

ChessRiddle Studio importa directamente bases de datos de ChessBase (`.cbh`, `.2cbh`) y archivos comprimidos de ChessBase (`.cbv`, `.cbz`). Se importan las variantes, los comentarios en todos los idiomas, los símbolos, las flechas y casillas de colores, las evaluaciones del motor y las anotaciones de tiempo.

Sigue estos pasos para importar desde ChessBase:
1. Abre [[page:library]], haz clic en {{label:Library.AddDatabase}} y cambia a la pestaña {{label:Common.Local}}.
2. Elige el archivo `.cbh` o `.2cbh` de la base de datos, o un archivo comprimido `.cbv` o `.cbz`. También puedes soltar el archivo en la ventana.
3. Ponle un {{label:Common.Name}} a la base de datos. Para un archivo `.cbz`, introduce también la {{label:Databases.Add.ArchivePassword}}.
4. Haz clic en {{label:Databases.Add.Convert}}.

Studio lee una copia temporal de la base de datos y nunca modifica tus archivos de ChessBase. Una base de datos grande como la Mega Database tarda un rato y necesita espacio libre en disco para esa copia.

Studio no puede importar bases de datos `.cbone` ni `.cbf`. Guárdalas en ChessBase como base de datos `.cbh`, o expórtalas como PGN, e importa ese archivo. Si eliges una de ellas, Studio abre el diálogo {{label:ChessBaseGuide.Title}}.

La base de datos importada aparece en [[page:library]], donde puedes explorar sus partidas, jugadores y torneos o establecerla como tu {{label:Databases.Settings.ReferenceDatabase}}. Para llevar tus partidas a otro sitio, exporta la base de datos como PGN.

Los libros de aperturas (`.ctg`) no se importan; Studio los lee donde están y nunca los modifica. Añade uno al explorador de aperturas del tablero con {{label:Board.Database.AddBook}}, o elígelo como {{label:Board.Opponent.OpeningBookFile}} cuando juegues contra un motor. Guarda los archivos `.ctg`, `.cto` y `.ctb` del libro en una misma carpeta.
