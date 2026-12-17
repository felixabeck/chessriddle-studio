---
id: puzzles
title: Puzzles y entrenamiento táctico
summary: Resuelve táctica con el entrenamiento en línea de ChessRiddle o con bases de datos de puzles sin conexión.
source: 0e6e3d2fa47c998e
---

Para empezar a resolver puzles, abre [[page:new-tab]] y haz clic en {{label:Home.Card.Puzzle.Title}}.

Cuando el entrenamiento de ChessRiddle esté disponible, puedes cambiar entre {{label:Puzzle.Source.ChessRiddle}} y {{label:Puzzle.Source.Offline}} con el selector de fuente en la parte superior del panel de puzles (o hacer clic en {{label:Puzzle.Source.UseOffline}} para ir directamente a los puzles sin conexión). El selector también ofrece {{label:Puzzle.Source.Lessons}} y aparece aunque el entrenamiento de ChessRiddle no esté disponible.

**{{label:Puzzle.Source.ChessRiddle}}** requiere una cuenta conectada de ChessRiddle (puedes conectarla directamente desde el panel de puzles o en [[page:accounts]]):
- Elige {{label:Training.Tactics}}, {{label:Training.Positional}}, {{label:Training.Mixed}} o {{label:Training.Mistakes}} en el menú de modo. Un problema posicional se resuelve con exactamente una jugada.
- En {{label:Training.Mixed}}, decide primero si el problema es táctico o posicional. Una respuesta incorrecta hace que el intento sea incorrecto. {{label:Training.Settings.PositionalPercentage}} en los ajustes fija cuántos problemas mixtos son posicionales.
- Introduce las jugadas para ambos bandos en el tablero y envía tu línea.
- Con una conexión de IA, {{label:Training.CoachFeedback}} permite que el Coach examine los problemas de tu serie actual. Ve cada variante que enviaste y por qué falló un problema. Después de un problema fallado, {{label:Training.Note.Title}} justo al lado admite una nota breve para él, si quieres. Cuando el Coach nombra uno de tus problemas, haz clic en su número para abrirlo en un tablero de análisis.
- Haz clic en {{label:Training.Settings.Title}} para elegir {{label:Training.Settings.Difficulty}}, {{label:Training.Settings.Motif}}, {{label:Training.Settings.ShowSolutionLength}}, {{label:Training.Settings.ShowTimer}} y {{label:Training.Settings.TimerMode}}.
- Haz clic en {{label:Training.Shortcuts.Title}} (o pulsa `?`) para ver los atajos de teclado de entrenamiento.

**{{label:Puzzle.Source.Offline}}** utiliza bases de datos locales guardadas en [[setting:puzzles-directory]]:
- Abre el desplegable de bases de datos y elige {{label:Common.AddNew}} para descargar una base de datos de puzles del catálogo o haz clic en {{label:Puzzle.ChooseLocalFolder}} para seleccionar una carpeta local.
- Haz clic en {{label:SideBar.Settings}} (el icono del engranaje) para definir {{label:Puzzle.RatingRange}}, filtrar por {{label:Puzzle.Theme}} y activar o desactivar {{label:Puzzle.Progressive}}, {{label:Puzzle.HideRating}}, {{label:Puzzle.JumpToNextPuzzleImmediately}} y {{label:Puzzle.TrackPuzzleTime}}.
- {{label:Training.ReplyLabel}} ({{label:Training.Reply.Instant}}, {{label:Training.Reply.Normal}} o {{label:Training.Reply.Slow}}) define cuánto espera Studio después de tu jugada antes de jugar la respuesta del rival. Es el mismo ajuste que en la pestaña de finales.
- Elimina la base de datos de puzles seleccionada con {{label:Puzzle.DeleteDatabase}}.

**{{label:Puzzle.Source.Lessons}}** entrena como tarjetas las lecciones de tu cuaderno que tienen posición:
- El tablero muestra solo la posición y el bando que mueve; el título de la lección queda oculto hasta que la revelas.
- Piensa la posición y luego juega una jugada. Después el tablero queda bloqueado hasta que haces clic en {{label:LessonTraining.Reveal}}. Una lección sin línea de jugadas pasa directamente a {{label:LessonTraining.Reveal}}.
- Al revelarla ves el título, tu nota y la línea guardada, con tu propia jugada como variante, y si tu jugada era la de la lección. El tablero vuelve a estar libre y el motor empieza.
- Valórate con {{label:Board.Practice.Again}}, {{label:Board.Practice.Hard}}, {{label:Board.Practice.Good}} o {{label:Board.Practice.Easy}}, o pulsa de 1 a 4. Las lecciones que sabes vuelven con menos frecuencia; una lección valorada con {{label:Board.Practice.Again}} vuelve más tarde en la misma sesión.
- Elige arriba {{label:LessonTraining.AllGroups}} o un grupo de tus lecciones.
