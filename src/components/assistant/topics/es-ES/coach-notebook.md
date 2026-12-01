---
id: coach-notebook
title: Entrenador: tu cuaderno
summary: Guarda tus principios de ajedrez, lecciones con posición, notas de estudio y notas de partida con recuento de errores en Studio, con copias de seguridad diarias y exportación a Markdown.
source: 5194e2f19faa667c
---

Abre [[page:coach]] ({{label:SideBar.Coach}}) y cambia a [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) para reunir en un solo lugar tus principios de ajedrez, lecciones con posición, notas de estudio y notas de partida. El cuaderno empieza vacío, permanece en este ordenador y funciona sin conexión de IA.

El cuaderno tiene cuatro pestañas con contadores:
- {{label:Coach.Notebook.Tab.Principles}}: reglas y hábitos con los que quieres jugar. Pon hasta cinco principios en foco con el botón de la diana: un principio en foco muestra en su tarjeta una diana rellena y {{label:Coach.Notebook.Badge.InFocus}}, y la tarjeta se queda donde está. Al cargar la lista, los principios en foco van primero. Studio recomienda unos tres; al archivar un principio sale de foco. Un principio muestra «cumplido en N de M partidas valoradas» sobre las diez notas de partida más recientes que lo valoran.
- {{label:Coach.Notebook.Tab.Lessons}}: posiciones clave con una variante opcional y notas. Pulsa {{label:Coach.Notebook.Action.OpenInAnalysis}} en la tarjeta de una lección para abrir esa posición con su línea en una nueva pestaña de análisis.
- {{label:Coach.Notebook.Tab.Notes}}: notas libres de estudio, reflexiones y recordatorios.
- {{label:Coach.Notebook.Tab.GameNotes}}: conclusiones, aprendizajes por jugada, valoraciones de principios y un recuento de errores de tus partidas.

Pulsa {{label:Coach.Notebook.Action.New}} para crear un principio, una lección o una nota, o {{label:Coach.Notebook.Action.Edit}} en una tarjeta para modificarla:
- Añade un grupo opcional para organizar las tarjetas bajo encabezados de grupo, con las entradas sin grupo primero. Los grupos existentes aparecen como sugerencias.
- Escribe las notas en texto plano con formato ligero: párrafos, listas con `-` y `1.`, `**negrita**`, `*cursiva*` y código en línea entre comillas invertidas.
- Usa el cuadro de búsqueda para filtrar por título, notas, grupo o fuente.
- Usa {{label:Coach.Notebook.Action.Archive}} para ocultar entradas inactivas, activa {{label:Coach.Notebook.ShowArchived}} para volver a verlas y pulsa {{label:Coach.Notebook.Action.Restore}} para recuperarlas. {{label:Coach.Notebook.Action.Delete}} pide confirmación una vez y borra de forma permanente.

Para guardar una posición directamente desde un tablero de análisis, abre {{label:Board.Action.More}} en la barra superior y elige {{label:Board.Action.SavePositionToNotebook}}. Studio rellena la posición seleccionada, la orientación del tablero, hasta diez jugadas siguientes y una fuente a partir de los datos de la partida sin modificarla.

Con una conexión de IA, una lección puede tomar su posición de una imagen, como una captura de pantalla de un libro o de un curso en línea:
- En el diálogo de la lección, haz clic en {{label:Coach.Notebook.Picture.Paste}} (o pulsa Ctrl/Cmd+V fuera de un campo de texto) o en {{label:Coach.Notebook.Picture.Choose}} para elegir un archivo JPEG, PNG o WebP. La imagen aparece en el diálogo y, en cuanto se lee una posición, el tablero pequeño aparece a su lado.
- Haz clic en el botón que nombra tu conexión para leer la posición. Antes de que la primera imagen vaya a una conexión, Studio pregunta una vez ({{label:Coach.Notebook.Picture.Notice.Title}}).
- La posición aparece en {{label:Coach.Notebook.Dialog.PositionLabel}}, y {{label:Common.Undo}} devuelve lo que había antes en el campo. Corrige en ese campo una pieza mal leída; {{label:Coach.Notebook.Dialog.SideToMove}}, que tiene cada lección, fija a quién le toca mover.
- Studio nunca guarda la imagen: desaparece cuando la quitas, eliges otro tipo o cierras el diálogo.

Con una conexión de IA puedes traer al cuaderno las notas que guardas en otro sitio, como un documento de entrenamiento:
- Abre el menú {{label:Coach.Notebook.Menu.Label}} y elige {{label:Coach.Notebook.Menu.Import}}. Elige un documento de Word (.docx), un archivo de texto (.txt) o un archivo Markdown (.md), o pega texto. Los archivos PDF no se pueden importar; una imagen de un documento se convierte en la palabra `[picture]` y la imagen en sí no se envía.
- El diálogo muestra el tamaño del texto y en cuántas partes se lee. No se envía nada antes de que hagas clic en el botón que nombra tu conexión; entonces el texto va a ese proveedor parte por parte. El Coach personal debe estar activado para esa conexión.
- El modelo ordena tus notas en principios, lecciones y notas con tus propias palabras, y propone un plan de entrenamiento cuando las notas describen cómo entrenas. No añade consejos propios. Una lección importada empieza sin posición.
- Después, Studio marca las propuestas que ya están en tu cuaderno y las copias posteriores de una propuesta que aparece dos veces en el texto; estas empiezan desactivadas y la primera copia sigue activada, salvo que ya esté en tu cuaderno. El modelo también marca las propuestas que dicen lo mismo o se contradicen, con su motivo. Haz clic en {{label:Coach.Import.SkipCompare}} para abrir la revisión sin las marcas del modelo.
- En la revisión, activa o desactiva cada propuesta y haz clic en {{label:Coach.Import.Review.Edit}} para cambiar su título, notas, grupo o tipo. Revisa un plan propuesto con {{label:PersonalCoach.Proposal.Review}} y consulta en {{label:Coach.Import.Review.NotImported}} lo que se dejó fuera.
- {{label:Coach.Import.Save.Button}} guarda de una vez todas las propuestas activadas como entradas tuyas, con una fuente que nombra la importación, el archivo (o el texto pegado) y la fecha. Antes no se guarda nada, y al cerrar la revisión Studio pregunta una vez.

Escribe una nota de partida desde un tablero de análisis sin modificar la partida:
- Abre {{label:Board.Action.More}} y elige {{label:Board.Action.GameNote}} para escribir o editar la nota de la partida abierta.
- Pulsa {{label:Board.Analysis.Report.Note}} en un momento clave del panel {{label:Board.Analysis.Report}} para añadir un aprendizaje prellenado para esa jugada.
- Haz clic derecho en una jugada de la línea principal y elige {{label:Coach.Notebook.GameNote.AddTakeaway}} para añadir un aprendizaje a esa jugada. Las jugadas de variantes secundarias no tienen esta opción.
- Escribe una {{label:Coach.Notebook.GameNote.ConclusionLabel}}, añade {{label:Coach.Notebook.GameNote.TakeawaysLabel}} para jugadas de la línea principal o toda la partida con un tipo de error, y marca tus principios en foco a mano como {{label:Coach.Notebook.GameNote.Kept}}, {{label:Coach.Notebook.GameNote.Broken}} o {{label:Coach.Notebook.GameNote.NotRated}}.
- Studio empieza con cuatro tipos de error predeterminados en el idioma de tu interfaz: {{label:Coach.Notebook.GameNote.DefaultCategory.OwnCandidateMissed}}, {{label:Coach.Notebook.GameNote.DefaultCategory.OpponentCandidateMissed}}, {{label:Coach.Notebook.GameNote.DefaultCategory.CalculationError}} y {{label:Coach.Notebook.GameNote.DefaultCategory.EvaluationError}}. Elige {{label:Coach.Notebook.GameNote.ManageCategories}} en el diálogo de nota o junto al recuento para añadir, renombrar, reordenar o eliminar categorías; al renombrar se conservan todos los conteos, mientras que al eliminar se conserva el texto del aprendizaje y se limpia su categoría.
- Una nota de partida pertenece a las jugadas de la partida, no a un archivo ni a una entrada de base de datos. Dos partidas con las mismas jugadas comparten una sola nota. Si cambias las jugadas de una partida más adelante, la partida modificada empieza sin nota y la nota anterior permanece en {{label:Coach.Notebook.Tab.GameNotes}}.

Con una conexión de IA, las partidas que has comentado tú mismo pueden convertirse en notas de partida sin volver a escribirlas:
- En la pestaña {{label:Coach.Notebook.Tab.GameNotes}}, haz clic en {{label:Coach.GameImport.Entry}} y elige una fuente de tus partidas de {{label:Coach.Section.MyGames}}. El Coach personal debe estar activado para la conexión.
- Studio revisa las 2000 partidas más recientes de esa fuente en este ordenador. Solo lee una partida cuando es tuya y contiene al menos 40 caracteres de tus propios comentarios. Una partida que ya tiene nota de partida se deja fuera; de dos partidas con las mismas jugadas, solo se lee la más reciente. Si la partida entera es demasiado larga para enviarla, va su línea principal con todos sus comentarios pero sin las variantes; una partida cuya línea principal es demasiado larga con sus comentarios se deja fuera en lugar de enviarse sin ellos. El diálogo muestra cuántas partidas se revisaron y por qué se dejaron partidas fuera.
- No se envía nada antes de que hagas clic en el botón que nombra tu conexión. Después, cada partida va a ese proveedor con sus jugadas, sus encabezados y tus comentarios, una partida cada vez, como máximo 200 partidas por ronda. Haz clic en {{label:Coach.GameImport.Stop}} para detenerla; las partidas leídas hasta entonces quedan en la revisión.
- El modelo usa solo lo que escribiste en tus comentarios. Escribe una conclusión y aprendizajes con tus propias palabras y no añade ninguna valoración ni consejo propio. Un aprendizaje recibe uno de tus tipos de error solo cuando tu comentario lo deja claro. Las partidas antiguas no reciben valoraciones de principios.
- En {{label:Coach.GameImport.Review.Title}}, activa o desactiva cada nota propuesta y edita su conclusión y sus aprendizajes. Las listas de debajo muestran qué partidas no contenían nada que anotar y cuáles no pudieron leerse.
- El botón de guardar guarda a la vez todas las notas activadas. Antes no se guarda nada, una nota de partida existente nunca se sobrescribe y cerrar la revisión pregunta una vez. La siguiente ronda continúa con las partidas que aún no tienen nota de partida.

Usa la pestaña {{label:Coach.Notebook.Tab.GameNotes}} para revisar tus notas y detectar patrones:
- Busca por nombres de jugadores, conclusión y texto de los aprendizajes, edita o borra notas, o muestra la posición de un aprendizaje en un tablero pequeño.
- Pulsa {{label:Common.OpenGame}} para abrir una copia de las jugadas guardadas en una nueva pestaña de análisis (no tu propia partida anotada). Pulsa {{label:Coach.Notebook.Action.OpenInAnalysis}} en un aprendizaje para abrir esa copia en su jugada.
- {{label:Coach.Notebook.Tally.Title}} cuenta los aprendizajes por categoría en {{label:Coach.Notebook.Tally.WindowLast10}}, {{label:Coach.Notebook.Tally.WindowLast30}} o {{label:Coach.Notebook.Tally.WindowAll}} notas de partida y dibuja barras junto a los números.

Abre el menú {{label:Coach.Notebook.Menu.Label}} para exportar o consultar las copias de seguridad:
- Elige {{label:Coach.Notebook.Menu.Export}} para guardar un documento Markdown con todas las entradas activas, un apéndice con las archivadas y tus notas de partida.
- Studio guarda automáticamente una copia de seguridad diaria antes del primer cambio de cada día y conserva las siete más recientes. Antes de actualizar el formato del cuaderno para las notas de partida, Studio también guarda una copia aparte (`notebook-before-v2.db3`) en la carpeta de copias de seguridad. El menú muestra la fecha de la última copia.
- Si el archivo del cuaderno está dañado, Studio lo deja intacto y ofrece dos acciones de recuperación: restaurar la copia de seguridad válida más reciente o elegir {{label:Coach.Notebook.Recovery.StartEmpty}}. Ambas conservan el archivo dañado como una copia aparte.
