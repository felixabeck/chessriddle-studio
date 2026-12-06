---
id: repertoires
title: Repertorios de aperturas
summary: Crea un repertorio, mantenlo como archivos o como un solo árbol, importa y añade líneas, pon nombre a posiciones y trabaja una parte, amplía la cobertura frente a una base de datos de referencia, practica con repetición espaciada, mantén varias respuestas propias en una misma posición y sigue variantes abiertas y transposiciones.
source: 57e895e180ff53d4
---

Los repertorios son archivos PGN de tipo Repertorio que añaden las pestañas {{label:Board.Tabs.Repertoire}} y {{label:Board.Tabs.Practice}} al tablero de análisis. El tablero de un repertorio se abre en {{label:Board.Tabs.Repertoire}}.

Para crear un repertorio, abre [[page:new-tab]] y haz clic en {{label:Home.Card.NewRepertoire.Title}} (o crea un archivo de repertorio en [[page:library]]). Introduce un {{label:Common.Name}}, elige {{label:Common.WHITE}} o {{label:Common.BLACK}}, selecciona o pega opcionalmente un PGN en {{label:Home.Card.NewRepertoire.FromPgn}} y haz clic en {{label:Common.Create}}. También puedes importar un PGN desde {{label:Home.Card.ImportGame.Title}} con {{label:Import.SaveToCollection}} activado y tipo de archivo {{label:Files.FileType.Repertoire}}.

Construye tu repertorio en la pestaña {{label:Board.Tabs.Repertoire}}:
- Haz clic en {{label:Board.Practice.Build.ImportPgn}} para combinar un archivo PGN o partidas pegadas en el repertorio abierto (funciona con o sin base de datos de referencia).
- Configura una {{label:Databases.Settings.ReferenceDatabase}} en [[page:library]] para que el creador muestre frecuencias de jugada y cobertura.
- En un repertorio vacío, puedes empezar desde uno de los ajustes integrados de {{label:Board.Practice.Build.Presets}} o introducir jugadas en el tablero.
- Marca la posición inicial de tu repertorio con {{label:Board.Practice.Build.SetAsStart}} (o haz clic derecho sobre una jugada en la notación y elige {{label:Menu.MarkAsStart}}). El entrenamiento cubre entonces solo las líneas por debajo de esa posición. Un repertorio mantenido como un solo árbol no pide un inicio: guarda todo tu repertorio, y {{label:Board.Practice.Build.TrainPart}} entrena en su lugar una parte de él.
- La tabla muestra cada jugada que tu repertorio tiene en la posición actual, tuyas y de tu rival, también antes y fuera del inicio: su nombre si es una posición con nombre, la proporción, las partidas y los resultados de la base de referencia, las líneas que hay debajo y {{label:Board.Practice.Build.YourCoverage}}. Las demás jugadas de la base están a un clic debajo de la tabla. Haz clic en una jugada de tu repertorio para seguirla, o en otra jugada para añadirla. Usa {{label:Board.Practice.Build.NextGap}} y {{label:Board.Practice.Build.BiggestGap}} para saltar a respuestas del rival no cubiertas jugadas en al menos el número de partidas fijado en {{label:Board.Repertoire.Threshold}} en la cabecera de la tabla (también en [[setting:repertoire-depth]]).

Practica tu repertorio en la pestaña {{label:Board.Tabs.Practice}}:
- Haz clic en {{label:Board.Practice.StartPractice}} para entrenar posiciones pendientes y nuevas con repetición espaciada, o en {{label:Board.Practice.PracticeFullRepertoire}} para repasar cada posición del repertorio.
- Juega tu jugada preparada en el tablero. Si te quedas bloqueado tras una jugada incorrecta, haz clic en {{label:Board.Practice.ShowMove}}.
- Revisa todas las tarjetas con {{label:Board.Practice.ShowAll}}, consulta el historial con {{label:Board.Practice.ShowLogs}} o reinicia el progreso con {{label:Common.Reset}}.
- Los repertorios con tarjetas pendientes también aparecen en {{label:Home.Library.Due}} en [[page:new-tab]].
- Configura la calificación de repetición espaciada y los límites de tarjetas nuevas en [[settings-category:repertoire]] ([[setting:practice-grading]], [[setting:practice-new-per-session]]).

En la notación del tablero de análisis:
- Una línea secundaria de una sola jugada se enmarca con borde discontinuo como {{label:Notation.OpenVariation}} para que detectes ramas sin terminar. Pulsa el atajo {{label:Settings.Keybinds.Actions.NEXT_OPEN_VARIATION}} para saltar a la siguiente.
- Cuando una posición aparece en otra rama del mismo repertorio, se muestra un icono de {{label:Notation.Transposition}} junto a la jugada; haz clic en él para saltar a la otra rama.

Varias respuestas propias:
Un repertorio suele contener más de una respuesta propia en una posición, por ejemplo dos respuestas preparadas para que el rival no pueda prepararse contra una sola. Es normal: en la práctica, cada respuesta propia que el repertorio contiene en una posición cuenta como correcta, y la práctica sigue desde la jugada que hiciste. Una posición que ves por primera vez enseña la primera respuesta. Para guardar una jugada en el repertorio como una línea que no juegas, márcala como error (?, ?? o ?!): la práctica la cuenta entonces como incorrecta y nunca la pide.

Un repertorio como un solo árbol:
- Un repertorio puede llevarse de dos maneras: como archivos con capítulos (una partida por capítulo) o como un solo árbol en un único archivo que guarda cada línea, comentario y marca. Ambos funcionan igual en el tablero: la práctica, la cobertura, la preparación contra rivales y Coach los leen por igual.
- Para crear un árbol a partir de tus archivos, abre [[page:library]], selecciona la carpeta que los contiene (o no selecciones nada, para los archivos que están en la propia Biblioteca) y haz clic en {{label:Repertoire.Combine.Action}}. Marca los archivos, pon un nombre y un color al nuevo repertorio y haz clic en {{label:Repertoire.Combine.Submit}}.
- Al combinar se crea un archivo nuevo. Tus archivos originales no se modifican, mueven ni eliminan, y ambos tipos existen en paralelo.
- Nada los mantiene sincronizados: un cambio en el repertorio combinado no llega a los archivos, y un cambio en un archivo no llega al repertorio combinado. Un repertorio combinado no puede volver a dividirse en archivos.
- El árbol empieza en la posición inicial. Los capítulos del otro color se omiten; un capítulo que empieza en otra posición se acopla donde aparece esa posición, o se informa como sin colocar.
- Los títulos de los capítulos y los nombres de archivo pasan a ser nombres de posición (ver más abajo). El título de un capítulo va en la jugada en que ese capítulo se separa de los demás capítulos, una vez para todos los capítulos con el mismo título. Un nombre de archivo va en la posición que comparten sus capítulos, pero nunca en una posición por la que también pasan capítulos de otro archivo, como 1. e4; el texto con el que empiezan todos los nombres de archivo («Blancas_») se omite. Los nombres son una primera propuesta: cámbiales el nombre o quita cualquiera de ellos.
- El comentario de un capítulo antes de su primera jugada va en la posición nombrada según ese capítulo, no al inicio de todo el árbol.
- El progreso de práctica se transfiere: cada posición conserva la programación de la copia que repasaste más recientemente. El historial de repasos no se copia. Mientras sigan existiendo los archivos antiguos, el entrenamiento y la preparación cuentan esas posiciones dos veces, hasta que elimines los archivos antiguos tú mismo.
- Cuando dos archivos juegan respuestas propias distintas en la misma posición, se quedan ambas, y la práctica acepta cada una de ellas.
- Un informe al final da el número de capítulos, líneas y posiciones con nombre, el progreso de entrenamiento traspasado y los capítulos omitidos o no colocados, si los hay.
- Un repertorio guardado como un solo árbol no admite una segunda partida: su tablero no ofrece {{label:Board.Action.AddGame}}, y se rechaza {{label:Databases.NewGame}} o {{label:Board.Database.Save}} en su archivo. En [[page:library]], su tarjeta muestra sus posiciones con nombre; haz clic en una para abrir el árbol ahí.

Para llevar líneas a un repertorio desde cualquier tablero de análisis, elige {{label:Repertoire.AddLines.Action}} en el menú {{label:Board.Action.More}} del tablero. Elige el repertorio y, si tiene capítulos, el capítulo. Las jugadas, comentarios y marcas del tablero se fusionan; una respuesta propia que difiere de la del repertorio se añade a su lado, nunca en su lugar, y la práctica acepta ambas. No se escribe nada mientras una pestaña abierta de esa partida del repertorio tenga cambios sin guardar o un conflicto, cuando la posición inicial del tablero no aparece en el repertorio o cuando no hay nada nuevo; si el repertorio cambia mientras se añaden las líneas, no se escribe nada y puedes intentarlo de nuevo. Una pestaña abierta del repertorio sin cambios sin guardar muestra las nuevas líneas por sí sola.

Posiciones con nombre y una parte del árbol:
- Haz clic derecho sobre una jugada en la notación y elige {{label:Notation.Name.NamePosition}} para poner nombre a la posición a la que llega, por ejemplo «Najdorf». {{label:Notation.Name.Rename}} y {{label:Notation.Name.Remove}} cambian o quitan un nombre.
- La pestaña {{label:Board.Tabs.Repertoire}} lista las {{label:Board.Practice.Build.NamedPositions}} en el orden del árbol con sus líneas y tarjetas pendientes, y la tabla muestra una columna {{label:Board.Practice.Build.Lines}}. Haz clic en una posición con nombre para ir allí y mostrar solo esa parte; {{label:Board.Practice.Build.TrainPart}} en su menú abre {{label:Board.Tabs.Practice}} y practica solo esa parte.
- Haz clic derecho sobre una jugada y elige {{label:Notation.Focus.ShowLinesFromHere}} para mostrar solo la parte que queda debajo: las jugadas que llevan hasta ahí aparecen como una línea simple con sus comentarios, seguida de todo lo que hay debajo. {{label:Notation.Focus.ShowWhole}} en la cabecera de la notación vuelve a mostrar todo el árbol.
- Cuando hay más de 400 jugadas a la vista, una posición con nombre se abre plegada, en una sola fila con su nombre y el número de líneas; haz clic en la fila para desplegarla.
- {{label:Notation.CollapseAll}} en la cabecera de la notación vuelve a plegar todas las posiciones con nombre y lleva la lista a su inicio, para que veas la lista corta de tus aperturas. El tablero se queda donde está hasta que vayas a otra jugada; las variantes secundarias se quedan como están.
- Encima de las jugadas, en una línea, están los nombres de tus posiciones con nombre en el camino hasta la jugada actual, la más externa primero, por ejemplo «Caro-Kann › Avance», seguidos del nombre de libro de la apertura. Haz clic en un nombre para volver a esa posición; su encabezado se despliega. Si no hay ninguna posición con nombre en el camino, la línea muestra solo el nombre de libro.
- El árbol de aperturas de la posición actual es la tabla de la pestaña {{label:Board.Tabs.Repertoire}}. Una jugada con el signo de transposición está guardada donde la posición se alcanza por otro orden de jugadas; un clic lleva allí. Para tener la tabla junto a la notación, saca la pestaña de la barra como área propia.
- Mientras se muestra una parte, {{label:Board.Tabs.Practice}} cuenta y practica solo las tarjetas de esa parte.

Límites de un árbol grande:
- La sincronización de la Biblioteca sube un repertorio combinado como cualquier otro archivo. El sitio web acepta como máximo 20 000 jugadas por partida, 40 variantes anidadas y 5 MB por archivo, y no muestra nombres de posición ni plegado.
- Coach lee como máximo unos 8 KB del repertorio por debajo de la posición sobre la que preguntas. Cerca del inicio de un árbol grande eso es solo una parte, y a Coach se le informa de ello.
- Un árbol abierto se guarda también en el almacenamiento de sesión de la aplicación. Un árbol cercano a las 100 000 jugadas puede superar ese almacenamiento; la aplicación avisará entonces, y el archivo en sí permanece guardado.
