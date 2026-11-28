---
id: coach-notebook
title: Entrenador: tu cuaderno
summary: Guarda tus principios de ajedrez, lecciones con posición y notas de estudio en Studio, con copias de seguridad diarias y exportación a Markdown.
source: 6a6c0ad25072eb30
---

Abre [[page:coach]] ({{label:SideBar.Coach}}) y cambia a [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) para reunir en un solo lugar tus principios de ajedrez, lecciones con posición y notas de estudio. El cuaderno empieza vacío, permanece en este ordenador y funciona sin conexión de IA.

El cuaderno tiene tres pestañas con contadores:
- {{label:Coach.Notebook.Tab.Principles}}: reglas y hábitos con los que quieres jugar. Pon hasta cinco principios en foco para que aparezcan primero bajo {{label:Coach.Notebook.Focus.Heading}}. Studio recomienda unos tres; al archivar un principio sale de foco.
- {{label:Coach.Notebook.Tab.Lessons}}: posiciones clave con una variante opcional y notas. Pulsa {{label:Coach.Notebook.Action.OpenInAnalysis}} en la tarjeta de una lección para abrir esa posición con su línea en una nueva pestaña de análisis.
- {{label:Coach.Notebook.Tab.Notes}}: notas libres de estudio, reflexiones y recordatorios.

Pulsa {{label:Coach.Notebook.Action.New}} para crear una entrada, o {{label:Coach.Notebook.Action.Edit}} en una tarjeta para modificarla:
- Añade un grupo opcional para organizar las tarjetas bajo encabezados de grupo, con las entradas sin grupo primero. Los grupos existentes aparecen como sugerencias.
- Escribe las notas en texto plano con formato ligero: párrafos, listas con `-` y `1.`, `**negrita**`, `*cursiva*` y código en línea entre comillas invertidas.
- Usa el cuadro de búsqueda para filtrar por título, notas, grupo o fuente.
- Usa {{label:Coach.Notebook.Action.Archive}} para ocultar entradas inactivas, activa {{label:Coach.Notebook.ShowArchived}} para volver a verlas y pulsa {{label:Coach.Notebook.Action.Restore}} para recuperarlas. {{label:Coach.Notebook.Action.Delete}} pide confirmación una vez y borra de forma permanente.

Para guardar una posición directamente desde un tablero de análisis, abre {{label:Board.Action.More}} en la barra superior y elige {{label:Board.Action.SavePositionToNotebook}}. Studio rellena la posición seleccionada, la orientación del tablero, hasta diez jugadas siguientes y una fuente a partir de los datos de la partida sin modificarla.

Abre el menú {{label:Coach.Notebook.Menu.Label}} para exportar o consultar las copias de seguridad:
- Elige {{label:Coach.Notebook.Menu.Export}} para guardar un documento Markdown con todas las entradas activas y un apéndice con las archivadas.
- Studio guarda automáticamente una copia de seguridad diaria antes del primer cambio de cada día y conserva las siete más recientes. El menú muestra la fecha de la última copia.
- Si el archivo del cuaderno está dañado, Studio lo deja intacto y ofrece dos acciones de recuperación: restaurar la copia de seguridad válida más reciente o elegir {{label:Coach.Notebook.Recovery.StartEmpty}}. Ambas conservan el archivo dañado como una copia aparte.
