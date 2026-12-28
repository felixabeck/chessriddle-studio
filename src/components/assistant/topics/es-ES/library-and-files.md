---
id: library-and-files
title: Archivos y la Biblioteca
summary: Configura una carpeta de trabajo, crea y organiza archivos PGN, abre y guarda partidas y gestiona la papelera.
source: 562e4aeca7da4565
---

[[page:library]] ({{label:SideBar.Library}}) reúne tus archivos PGN del espacio de trabajo (partidas, repertorios, torneos, puzles y otros archivos) junto con tus bases de datos de partidas.

Antes de crear archivos, elige una carpeta de trabajo. Si aún no hay ninguna configurada, haz clic en {{label:Files.ChooseFolder}} en [[page:library]], o configura [[setting:files-directory]] ({{label:Settings.Directories.Files}}) en [[settings-category:directories]].

En [[page:library]]:
- Haz clic en {{label:Files.CreateFile}} para crear un nuevo archivo PGN o en {{label:Library.NewFolder}} -> {{label:Library.NewFolder.InFiles}} para organizar los archivos en subcarpetas.
- Usa el campo {{label:Common.Search}} y el desplegable {{label:Files.FileType}} para filtrar por tipo de archivo o por {{label:Library.GamesDatabase}}.
- Selecciona un archivo para previsualizar sus partidas (la vista previa puede ocultar las jugadas con el botón del ojo, [[setting:hide-preview-moves]]), abrirlo en el tablero de análisis o usar {{label:Board.Action.More}} (⋯) -> {{label:Files.Rename}}, {{label:Files.Move}} y {{label:Common.Delete}}.
- {{label:Board.Action.More}} (⋯) -> {{label:Databases.Settings.ExportPGN}} en la vista previa de un archivo guarda una copia idéntica del archivo, por ejemplo un repertorio con todas sus variantes, en el lugar que elijas.
- En las partidas descargadas de tus cuentas y en otros archivos PGN con índice de búsqueda, {{label:Collections.SearchGames}} muestra las mismas partidas en la vista de base de datos, con filtros y estadísticas de jugadores y aperturas. Un doble clic en uno de estos archivos de la lista abre la misma vista. El archivo PGN sigue siendo el original: los cambios que hagas allí se guardan en él.
- Arrastra un archivo PGN o una sola partida a una base de datos para copiarlos en ella. Suelta archivos PGN desde el gestor de archivos sobre una base de datos para importarlos, o en cualquier otro sitio para abrirlos como pestañas de tablero.
- {{label:Library.NewFolder}} -> {{label:Library.NewFolder.InDatabases}} crea una carpeta para tus bases de datos. Arrastra bases de datos y carpetas a ella o usa {{label:Files.Move}}. Las carpetas son carpetas reales dentro de tu carpeta de bases de datos. Las nuevas descargas de tus propias partidas en línea van a {{label:Library.Folders.OnlineGames}} y las partidas de un rival a {{label:Library.Folders.Opponents}}; puedes moverlas a donde quieras.

Mientras editas un archivo en el tablero de análisis:
- Guarda los cambios con el botón de guardar en la barra superior del tablero (visible cuando el guardado automático está desactivado, no disponible o falló), {{label:Menu.File}} -> {{label:Common.Save}}, o el atajo {{label:Settings.Keybinds.Actions.SAVE_FILE}}.
- Activa [[setting:auto-save]] ({{label:Settings.AutoSave}}) para guardar automáticamente los cambios en los archivos abiertos.
- Usa {{label:Menu.File}} -> {{label:Board.Database.Save}} (o {{label:Board.Action.More}} -> {{label:Board.Database.Save}} en la barra superior del tablero) para guardar la partida actual en otro archivo de la biblioteca o base de datos.

Mover un archivo a {{label:Files.Trash}} no lo elimina de forma permanente al instante. Puedes hacer clic de inmediato en {{label:Common.Undo}} en el aviso, o desplazarte a la sección {{label:Files.Trash}} en [[page:library]] para {{label:Files.Restore}} un archivo, usar {{label:Files.DeletePermanently}} o ejecutar {{label:Files.EmptyTrash}}.

Cuando tu cuenta de ChessRiddle esté conectada, haz clic en {{label:Library.Sync.Action}} en [[page:library]] para sincronizar los archivos PGN y bases de datos de partidas seleccionados con tu biblioteca privada en ChessRiddle (hasta 100 archivos, 5 MB, 40 000 jugadas y 5 000 partidas por archivo). Las ediciones, los cambios de nombre, las deselecciones y las eliminaciones se actualizan automáticamente; los historiales de partidas descargados permanecen en local. Al desactivar la sincronización puedes mantener o eliminar los archivos sincronizados en ChessRiddle. Para usar tus archivos en otro ordenador, inicia sesión allí con la misma cuenta y activa la sincronización; los archivos de tus otros dispositivos aparecen en el diálogo de sincronización y {{label:Library.Sync.Remote.Get}} los descarga. A partir de entonces, los cambios en un dispositivo llegan a los demás, y Studio comprueba ChessRiddle cada minuto. Si un archivo se modificó en dos dispositivos, o tu dispositivo y ChessRiddle tienen archivos con el mismo nombre pero contenido distinto, Studio pregunta qué versión conservar: {{label:Library.Sync.Conflict.UseWebsite}}, {{label:Library.Sync.Conflict.KeepMine}} o {{label:Library.Sync.Conflict.KeepBoth}}. Si eliges otra carpeta de bases de datos y las bases sincronizadas no están en ella, su sincronización se detiene y Studio pregunta qué hacer con sus copias en ChessRiddle: {{label:Library.Sync.DatabaseFolder.Keep}} o {{label:Library.Sync.DatabaseFolder.Remove}}. El sitio web sigue siendo de solo lectura.
