---
id: play-against-engine
title: Jugar contra un motor
summary: Configura una partida contra un motor local o contra otra persona, elige controles de tiempo y libros de aperturas, y juega desde cualquier posición.
source: 99ededc7612811bf
---

Para empezar una partida, abre [[page:new-tab]] y haz clic en {{label:Home.Card.PlayChess.Button}}. También puedes jugar desde cualquier posición en un tablero de análisis haciendo clic en {{label:Board.Action.PlayFromHere}} en la barra superior del tablero o haciendo clic derecho sobre una jugada en la notación.

Antes de iniciar la partida:
- Para cada bando, elige {{label:Board.Opponent.Human}} (con un nombre) o {{label:Common.Engine}} (selecciona un motor instalado de [[page:engines]] y ajusta sus opciones UCI para la partida).
- Haz clic en {{label:Board.Action.ChangeColors}} para intercambiar Blancas y Negras.
- En {{label:Board.Opponent.TimeSettings}}, un lado humano elige {{label:GoMode.Time}} (con {{label:GoMode.Time}} e {{label:Board.Opponent.Increment}}) o {{label:Board.Opponent.Unlimited}}. Un lado motor elige {{label:Board.Opponent.PerMove}}, donde piensa un tiempo fijo en cada jugada (3 segundos si no lo cambias, o en su lugar una profundidad o un número de nodos), o {{label:Board.Opponent.Clock}}, donde juega con reloj como una persona. Cuando ambos lados juegan con reloj, {{label:Board.Opponent.SameTimeControl}} mantiene sus tiempos iguales: si cambias el tiempo de un lado, también cambia el del otro. La opción no aparece mientras un motor juega con {{label:Board.Opponent.PerMove}}, porque ese motor conserva su propio tiempo.
- Para un lado motor, {{label:Board.Opponent.Strength}} ofrece {{label:Board.Opponent.FullStrength}} o {{label:Board.Opponent.LimitedStrength}}. Con {{label:Board.Opponent.LimitedStrength}}, un control deslizante fija el nivel al que juega el motor, por ejemplo unos 1500 Elo. Solo aparece en motores que admiten limitar su fuerza, como Stockfish. Los hilos de CPU y el tamaño del hash del motor están en {{label:Board.Opponent.AdvancedSettings}}. Maia no tiene fuerza máxima: su control deslizante fija el nivel de Lichess de la persona a la que imita.
- Opcionalmente marca {{label:Board.Opponent.EnableOpeningBook}}, elige un {{label:Board.Opponent.OpeningBookFile}} y establece {{label:Board.Opponent.OpeningBookMaxPlies}}. Un libro PGN o EPD da a la partida un comienzo al azar; no se usa si empiezas desde tu propia posición o tus propias jugadas.
- Usa {{label:Board.Action.EditPosition}} en el menú {{label:Board.Action.More}} de la barra superior del tablero (o pulsa `E`) antes de empezar si quieres jugar desde una posición personalizada.
- Haz clic en {{label:Board.Opponent.StartGame}} para comenzar.

Durante una partida:
- Los movimientos anticipados (premoves) están activados cuando juegas como humano contra un motor.
- Usa {{label:Board.Action.TakeBack}} en la barra superior del tablero para deshacer tu última jugada.
- Haz clic en {{label:Board.Opponent.Resign}} (o {{label:Board.Opponent.Abort}} en un enfrentamiento entre motores) para terminar la partida.
- Haz clic en {{label:Board.Analysis.Analyze}} en cualquier momento para pasar la pestaña al modo de análisis, o en {{label:Board.Analysis.Logs}} para consultar los registros del motor.
- Cuando termine una partida, haz clic en {{label:Home.NewGame}} para configurar otra partida.

Para copiar la partida como PGN, elige {{label:Board.Action.CopyPgn}} en el menú {{label:Board.Action.More}} (`Ctrl/Cmd+K`). Antes o después de una partida, {{label:Board.Action.PasteGame}} (`Ctrl/Cmd+V` mientras el tablero tiene el foco) abre el PGN o FEN del portapapeles en una nueva pestaña de análisis. No está disponible mientras se juega una partida.
