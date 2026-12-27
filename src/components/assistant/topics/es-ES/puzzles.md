---
id: puzzles
title: Puzzles y entrenamiento táctico
summary: Resuelve táctica con el entrenamiento en línea de ChessRiddle o con bases de datos de puzles sin conexión.
source: 2d4ef8ea80d2d71b
---

Para empezar a resolver puzles, abre [[page:new-tab]] y haz clic en {{label:Home.Card.Puzzle.Title}}.

Cuando el entrenamiento de ChessRiddle esté disponible, puedes cambiar entre {{label:Puzzle.Source.ChessRiddle}} y {{label:Puzzle.Source.Offline}} con el selector de fuente en la parte superior del panel de puzles (o hacer clic en {{label:Puzzle.Source.UseOffline}} para ir directamente a los puzles sin conexión). El selector también ofrece {{label:Puzzle.Source.Lessons}} y aparece aunque el entrenamiento de ChessRiddle no esté disponible.

**{{label:Puzzle.Source.ChessRiddle}}** requiere una cuenta conectada de ChessRiddle (puedes conectarla directamente desde el panel de puzles o en [[page:accounts]]):
- Elige {{label:Training.Tactics}}, {{label:Training.Positional}}, {{label:Training.Mixed}} o {{label:Training.Mistakes}} en el menú de modo. Un problema posicional se resuelve con exactamente una jugada.
- En {{label:Training.Mixed}}, decide primero si el problema es táctico o posicional. Una respuesta incorrecta hace que el intento sea incorrecto. {{label:Training.Settings.PositionalPercentage}} en los ajustes fija cuántos problemas mixtos son posicionales.
- Tres modos entrenan a ver el tablero mentalmente. Lo que necesitas está en el panel bajo la columna de entrenamiento, donde aparece el motor después de enviar.
  - {{label:Training.PreMoves}}: el panel muestra las últimas jugadas, pero el tablero sigue en la posición anterior a ellas. Resuelve la posición a la que llevan.
  - {{label:Training.Pieceless}}: el tablero está vacío y el panel enumera las piezas. {{label:Training.ShowPieces}} las muestra.
  - {{label:Training.OpeningBlunder}}: una jugada de la lista {{label:Training.OpeningMoves}} fue un error de tu rival. Selecciónala y luego introduce la refutación. Con {{label:Training.ShowOpeningMoves}}, el tablero sigue la lista. Con {{label:Training.Opening.All}}, encima de la lista, puedes entrenar una sola apertura o variante.
  - Con {{label:Training.Voice.TurnOn}}, en la cabecera del panel, una voz lee las jugadas o las piezas. La tecla `Espacio` la inicia y la pausa. Hasta que introduzcas una jugada, las flechas recorren la lista.
  - Mostrar las piezas o las jugadas, o pedir una pista, hace que el intento no puntúe.
- En {{label:Training.Evaluation.Mode}} no juegas ningún movimiento. Estima la evaluación del motor de -5 a +5 con la barra junto al tablero o con el número del panel. Más es mejor para las blancas. Tu estimación puede desviarse un 40 % del valor real, y siempre 0,7 peones. {{label:Training.Settings.ShowMoves}} no afecta aquí a la puntuación.
- En {{label:Training.Conversion.Mode}} estás claramente mejor y en {{label:Training.Resistance.Mode}} estás peor. Encuentra la jugada más fuerte. Ambos piden exactamente una jugada, que puede ser hasta 1 peón peor que la mejor, y ambos cuentan para tu puntuación posicional.
- Después de un problema posicional o de {{label:Training.Evaluation.Mode}}, {{label:Training.Conversion.Mode}} o {{label:Training.Resistance.Mode}}, {{label:Training.Explanation.Title}} te cuenta con palabras por qué funciona la solución, si chessriddle.com tiene un texto. Haz clic en la jugada de al lado para verla en el tablero. Después de un problema táctico, la explicación solo aparece si tu primera jugada fue incorrecta o si elegiste {{label:Training.ShowSolution}} sin introducir ninguna jugada.
- Introduce las jugadas para ambos bandos en el tablero y envía tu línea.
- Con una conexión de IA, {{label:Training.CoachFeedback}} permite que el Coach examine los problemas de tu serie actual. Ve cada variante que enviaste y por qué falló un problema. Después de cada problema puedes escribirle una nota breve: {{label:Training.Note.Title}} tras uno fallado, {{label:Training.Note.Add}} tras uno resuelto, o pulsa `N`. Con {{label:Training.Settings.AskNote}} en los ajustes, la nota se abre sola cuando sigues tras un problema fallado; {{label:TrainingRun.Skip}} continúa sin nota. Guardar una nota no inicia el Coach. El Coach también puede escribir, cambiar o quitar una nota así cuando se lo pidas. Cuando quieras, pídele que repase tu entrenamiento de una semana o de cualquier otro periodo: recibe tus resultados junto a los del periodo anterior, todas tus notas y los problemas que fallaste. Con tu cuenta de ChessRiddle conectada, también incluye los problemas que resolviste en chessriddle.com, en la aplicación o en Studio en otro ordenador. Los duelos puntuados también cuentan, las arenas terminadas aparecen por separado, y Riddle Streak y los duelos sin puntuar quedan fuera. Cuando el Coach nombra uno de tus problemas, haz clic en su número para abrirlo en un tablero de análisis.
- Haz clic en {{label:Training.Settings.Title}} para elegir {{label:Training.Settings.Difficulty}}, {{label:Training.Settings.Motif}}, {{label:Training.Settings.ShowSolutionLength}}, {{label:Training.Settings.ShowTimer}} y {{label:Training.Settings.TimerMode}}.
- Haz clic en {{label:Training.Shortcuts.Title}} (o pulsa `?`) para ver los atajos de teclado de entrenamiento.

**{{label:Puzzle.Source.Offline}}** utiliza bases de datos locales guardadas en [[setting:puzzles-directory]]:
- Abre el desplegable de bases de datos y elige {{label:Common.AddNew}} para descargar una base de datos de puzles del catálogo o haz clic en {{label:Puzzle.ChooseLocalFolder}} para seleccionar una carpeta local.
- Haz clic en {{label:SideBar.Settings}} (el icono del engranaje) para definir {{label:Puzzle.RatingRange}}, filtrar por {{label:Puzzle.Theme}} y activar o desactivar {{label:Puzzle.Progressive}}, {{label:Puzzle.HideRating}}, {{label:Puzzle.JumpToNextPuzzleImmediately}} y {{label:Puzzle.TrackPuzzleTime}}.
- {{label:Training.ReplyLabel}} ({{label:Training.Reply.Instant}}, {{label:Training.Reply.Normal}} o {{label:Training.Reply.Slow}}) define cuánto espera Studio después de tu jugada antes de jugar la respuesta del rival. Es el mismo ajuste que en la pestaña de finales.
- Elimina la base de datos de puzles seleccionada con {{label:Puzzle.DeleteDatabase}}.
- Con una conexión de IA, tu Coach personal puede leer el primer resultado de cada problema: las jugadas que hiciste, una pista o la solución mostrada, y el tiempo.

**{{label:Puzzle.Source.Lessons}}** entrena como tarjetas las lecciones de tu cuaderno que tienen posición:
- El tablero muestra solo la posición y el bando que mueve; el título de la lección queda oculto hasta que la revelas.
- Piensa la posición y luego juega una jugada. Después el tablero queda bloqueado hasta que haces clic en {{label:LessonTraining.Reveal}}. Una lección sin línea de jugadas pasa directamente a {{label:LessonTraining.Reveal}}.
- Al revelarla ves el título, tu nota y la línea guardada, con tu propia jugada como variante, y si tu jugada era la de la lección. El tablero vuelve a estar libre y el motor empieza.
- Valórate con {{label:Board.Practice.Again}}, {{label:Board.Practice.Hard}}, {{label:Board.Practice.Good}} o {{label:Board.Practice.Easy}}, o pulsa de 1 a 4. Las lecciones que sabes vuelven con menos frecuencia; una lección valorada con {{label:Board.Practice.Again}} vuelve más tarde en la misma sesión.
- Elige arriba {{label:LessonTraining.AllGroups}} o un grupo de tus lecciones.
