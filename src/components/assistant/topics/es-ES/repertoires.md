---
id: repertoires
title: Repertorios de aperturas
summary: Crea un repertorio, mantenlo como archivos o como un solo árbol, importa y añade líneas, pon nombre a posiciones y trabaja una parte, amplía la cobertura frente a una base de datos de referencia, practica con repetición espaciada y sigue variantes abiertas, respuestas dobles, transposiciones y marcas de revisión.
source: d38ecd7d3adbeeaa
---

Los repertorios son archivos PGN de tipo Repertorio que añaden la pestaña {{label:Board.Tabs.Practice}} al tablero de análisis.

Para crear un repertorio, abre [[page:new-tab]] y haz clic en {{label:Home.Card.NewRepertoire.Title}} (o crea un archivo de repertorio en [[page:library]]). Introduce un {{label:Common.Name}}, elige {{label:Common.WHITE}} o {{label:Common.BLACK}}, selecciona o pega opcionalmente un PGN en {{label:Home.Card.NewRepertoire.FromPgn}} y haz clic en {{label:Common.Create}}. También puedes importar un PGN desde {{label:Home.Card.ImportGame.Title}} con {{label:Import.SaveToCollection}} activado y tipo de archivo {{label:Files.FileType.Repertoire}}.

Construye tu repertorio en {{label:Board.Tabs.Practice}} -> {{label:Board.Practice.Build}}:
- Haz clic en {{label:Board.Practice.Build.ImportPgn}} para combinar un archivo PGN o partidas pegadas en el repertorio abierto (funciona con o sin base de datos de referencia).
- Configura una {{label:Databases.Settings.ReferenceDatabase}} en [[page:library]] para que el creador muestre frecuencias de jugada y cobertura.
- En un repertorio vacío, puedes empezar desde uno de los ajustes integrados de {{label:Board.Practice.Build.Presets}} o introducir jugadas en el tablero.
- Marca la posición inicial de tu repertorio con {{label:Board.Practice.Build.SetAsStart}} (o haz clic derecho sobre una jugada en la notación y elige {{label:Menu.MarkAsStart}}).
- Haz clic en jugadas de {{label:Board.Practice.Build.OpponentMoves}} o {{label:Board.Practice.Build.YourResponse}} para añadir o seguir líneas. Usa {{label:Board.Practice.Build.NextGap}} y {{label:Board.Practice.Build.BiggestGap}} para saltar a respuestas del rival sin cubrir por encima del número mínimo de partidas fijado en [[setting:repertoire-depth]].

Practica tu repertorio en {{label:Board.Tabs.Practice}} -> {{label:Board.Practice.Train}}:
- Haz clic en {{label:Board.Practice.StartPractice}} para entrenar posiciones pendientes y nuevas con repetición espaciada, o en {{label:Board.Practice.PracticeFullRepertoire}} para repasar cada posición del repertorio.
- Juega tu jugada preparada en el tablero. Si te quedas bloqueado tras una jugada incorrecta, haz clic en {{label:Board.Practice.ShowMove}}.
- Revisa todas las tarjetas con {{label:Board.Practice.ShowAll}}, consulta el historial con {{label:Board.Practice.ShowLogs}} o reinicia el progreso con {{label:Common.Reset}}.
- Los repertorios con tarjetas pendientes también aparecen en {{label:Home.Library.Due}} en [[page:new-tab]].
- Configura la calificación de repetición espaciada y los límites de tarjetas nuevas en [[settings-category:repertoire]] ([[setting:practice-grading]], [[setting:practice-new-per-session]]).

En la notación del tablero de análisis:
- Una línea secundaria de una sola jugada se enmarca con borde discontinuo como {{label:Notation.OpenVariation}} para que detectes ramas sin terminar. Pulsa el atajo {{label:Settings.Keybinds.Actions.NEXT_OPEN_VARIATION}} para saltar a la siguiente.
- Cuando una posición aparece en otra rama del mismo repertorio, se muestra un icono de {{label:Notation.Transposition}} junto a la jugada; haz clic en él para saltar a la otra rama.
- Cuando un PGN importado contiene una respuesta distinta para tu bando, la jugada importada se añade como variante y se marca como {{label:Notation.ReviewMove}}. Haz clic derecho sobre la jugada y elige {{label:Menu.MarkAsReviewed}} para quitar la marca.
- Cuando la misma posición tiene dos respuestas distintas tuyas y la segunda no está marcada para mantenerse, la línea de estadísticas del árbol la cuenta en {{label:TreeStats.DoubleReplies}}; haz clic en el número para saltar a la siguiente. Haz clic derecho sobre la segunda respuesta y elige {{label:Notation.KeepBoth}} para mantener ambas jugadas: la posición sale del recuento, y donde ambas respuestas siguen a la misma jugada, el entrenamiento acepta cualquiera de las dos como correcta. {{label:Notation.StopKeepingBoth}} lo deshace.

Un repertorio como un solo árbol:
- Un repertorio puede llevarse de dos maneras: como archivos con capítulos (una partida por capítulo) o como un solo árbol en un único archivo que guarda cada línea, comentario y marca. Ambos funcionan igual en el tablero: la práctica, la cobertura, la preparación contra rivales y Coach los leen por igual.
- Para crear un árbol a partir de tus archivos, abre [[page:library]], selecciona la carpeta que los contiene y haz clic en {{label:Repertoire.Combine.Action}}. Marca los archivos, pon un nombre y un color al nuevo repertorio y haz clic en {{label:Repertoire.Combine.Submit}}.
- Al combinar se crea un archivo nuevo. Tus archivos originales no se modifican, mueven ni eliminan, y ambos tipos existen en paralelo.
- Nada los mantiene sincronizados: un cambio en el repertorio combinado no llega a los archivos, y un cambio en un archivo no llega al repertorio combinado. Un repertorio combinado no puede volver a dividirse en archivos.
- El árbol empieza en la posición inicial. Los capítulos del otro color se omiten; un capítulo que empieza en otra posición se acopla donde aparece esa posición, o se informa como sin colocar.
- Los títulos de los capítulos y los nombres de archivo pasan a ser nombres de posición (ver más abajo). Son una primera propuesta: cámbiales el nombre o quita cualquiera de ellos.
- El progreso de práctica se transfiere: cada posición conserva la programación de la copia que repasaste más recientemente. El historial de repasos no se copia. Mientras sigan existiendo los archivos antiguos, el entrenamiento y la preparación cuentan esas posiciones dos veces, hasta que elimines los archivos antiguos tú mismo.
- Cuando dos archivos juegan distintas respuestas tuyas en la misma posición, la respuesta que llegó en segundo lugar se marca para revisar. Resuélvelo con {{label:Notation.KeepBoth}} o eliminando una de las líneas; {{label:Menu.MarkAsReviewed}} solo quita la marca.
- Un informe final enumera los capítulos combinados, las líneas, las respuestas marcadas para revisar, los nombres creados, los capítulos omitidos o sin colocar y el progreso transferido.
- Un repertorio guardado como un solo árbol no admite una segunda partida: su tablero no ofrece {{label:Board.Action.AddGame}}, y se rechaza {{label:Databases.NewGame}} o {{label:Board.Database.Save}} en su archivo. En [[page:library]], su tarjeta muestra sus posiciones con nombre; haz clic en una para abrir el árbol ahí.

Para llevar líneas a un repertorio desde cualquier tablero de análisis, elige {{label:Repertoire.AddLines.Action}} en el menú {{label:Board.Action.More}} del tablero. Elige el repertorio y, si tiene capítulos, el capítulo. Las jugadas, los comentarios y las marcas del tablero se fusionan dentro, y una respuesta tuya que difiera de la del repertorio se marca para revisar. No se escribe nada mientras una pestaña abierta de esa partida del repertorio tenga cambios sin guardar o un conflicto, cuando la posición inicial del tablero no aparece en el repertorio o cuando no hay nada nuevo; si el repertorio cambia mientras se añaden las líneas, no se escribe nada y puedes intentarlo de nuevo. Una pestaña abierta del repertorio sin cambios sin guardar muestra las nuevas líneas por sí sola.

Posiciones con nombre y una parte del árbol:
- Haz clic derecho sobre una jugada en la notación y elige {{label:Notation.Name.NamePosition}} para poner nombre a la posición a la que llega, por ejemplo «Najdorf». {{label:Notation.Name.Rename}} y {{label:Notation.Name.Remove}} cambian o quitan un nombre.
- {{label:Board.Tabs.Practice}} -> {{label:Board.Practice.Build}} muestra las {{label:Board.Practice.Build.NamedPositions}} en el orden del árbol con sus líneas y tarjetas pendientes, y la lista de jugadas muestra una columna {{label:Board.Practice.Build.Lines}}. Haz clic en una posición con nombre para ir ahí y mostrar solo esa parte; {{label:Board.Practice.Build.TrainPart}} en su menú entrena solo esa parte.
- Haz clic derecho sobre una jugada y elige {{label:Notation.Focus.ShowLinesFromHere}} para mostrar solo la parte que queda debajo: las jugadas que llevan hasta ahí aparecen como una línea simple con sus comentarios, seguida de todo lo que hay debajo. {{label:Notation.Focus.ShowWhole}} en la cabecera de la notación vuelve a mostrar todo el árbol.
- Cuando hay más de 400 jugadas a la vista, una posición con nombre se abre plegada, en una sola fila con su nombre y el número de líneas; haz clic en la fila para desplegarla.
- Mientras se muestra una parte, {{label:Board.Practice.Train}} cuenta y entrena solo las tarjetas de esa parte.

Límites de un árbol grande:
- La sincronización de la Biblioteca sube un repertorio combinado como cualquier otro archivo. El sitio web acepta como máximo 20 000 jugadas por partida, 40 variantes anidadas y 5 MB por archivo, y no muestra nombres de posición ni plegado.
- Coach lee como máximo unos 8 KB del repertorio por debajo de la posición sobre la que preguntas. Cerca del inicio de un árbol grande eso es solo una parte, y a Coach se le informa de ello.
- Un árbol abierto se guarda también en el almacenamiento de sesión de la aplicación. Un árbol cercano a las 100 000 jugadas puede superar ese almacenamiento; la aplicación avisará entonces, y el archivo en sí permanece guardado.
