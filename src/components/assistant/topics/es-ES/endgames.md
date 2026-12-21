---
id: endgames
title: Entrenamiento de finales
summary: Juega finales teóricos contra Studio, que comprueba cada jugada con las tablebases.
source: 5dccc0c9b8c936f4
---

Para entrenar finales, abre [[page:new-tab]] y haz clic en {{label:Home.Card.Endgames.Title}}. Studio incluye las tablas de finales de todos los finales menos uno, así que la pestaña funciona sin conexión; las tablas de {{label:Endgames.Family.RookPawnRook}} se descargan una sola vez.

Elige qué practicar en el panel de la derecha:
- {{label:Endgames.FamilyLabel}}: {{label:Endgames.Family.KingPawnKing}}, {{label:Endgames.Family.QueenPawn}}, {{label:Endgames.Family.RookPawn}}, {{label:Endgames.Family.BishopKnightMate}}, {{label:Endgames.Family.QueenRook}} o {{label:Endgames.Family.RookPawnRook}}.
- {{label:Endgames.RoleLabel}}: como {{label:Endgames.Attacker}} recibes una posición ganada y debes ganarla; como {{label:Endgames.Defender}} recibes una posición de tablas con un peón o una pieza de menos y debes mantener las tablas. {{label:Endgames.Family.BishopKnightMate}} y {{label:Endgames.Family.QueenRook}} no tienen papel de defensor.
- {{label:Endgames.LevelLabel}}: {{label:Endgames.Level.Easy}}, {{label:Endgames.Level.Medium}}, {{label:Endgames.Level.Hard}} o {{label:Endgames.Level.Any}}. Las posiciones más difíciles tienen más momentos en los que solo una jugada mantiene el resultado y más jugadas que lo echan a perder. Un peón que simplemente corre a coronar solo aparece en el nivel más fácil.
- {{label:Endgames.ColourLabel}}: {{label:Endgames.White}}, {{label:Endgames.Black}} o {{label:Endgames.Random}}. Esto solo decide con qué bando juegas.
- {{label:Training.ReplyLabel}}: {{label:Training.Reply.Instant}}, {{label:Training.Reply.Normal}} o {{label:Training.Reply.Slow}}. Indica cuánto espera Studio después de tu jugada antes de responder.

Si cambias una opción antes de tu primera jugada, o cuando una posición ha terminado, empieza enseguida una posición que encaja. Si ya has jugado en la posición, Studio pregunta primero: {{label:Endgames.NewPosition}} empieza una que encaja y {{label:Endgames.KeepPlaying}} mantiene la posición del tablero. Tus nuevas opciones valen entonces para la posición siguiente.

La primera vez que eliges {{label:Endgames.Family.RookPawnRook}}, una tarjeta con sus tablas de finales (33 MB) ocupa el lugar de {{label:Endgames.NewPosition}}. Haz clic en {{label:Common.Install}}: al terminar la descarga empieza la primera posición, y las sesiones siguientes funcionan sin conexión. En {{label:Endgames.TechniqueLabel}} eliges {{label:Endgames.Technique.Lucena}} como atacante y {{label:Endgames.Technique.Philidor}}, {{label:Endgames.Technique.Vancura}} o {{label:Endgames.Technique.ShortSide}} como defensor.

Haz clic en {{label:Endgames.NewPosition}} y juega tu jugada en el tablero. Studio responde con la defensa más tenaz o el ataque más exigente. Como atacante, Studio sigue intentando ganar: evita cambios y repeticiones mientras puede.

Si una jugada echa a perder el resultado, el juego se detiene al instante y Studio te dice por qué. Después eliges:
- {{label:Endgames.TakeBack}}: la jugada desaparece y pruebas otra.
- {{label:Endgames.ShowMove}}: la jugada desaparece y una flecha muestra una jugada correcta. La posición cuenta entonces como no resuelta.
- {{label:Endgames.NewPosition}}: dejas esta posición.

Una posición está resuelta cuando el resultado es seguro: para el atacante con el jaque mate o cuando el material cambia y la victoria se mantiene; para el defensor con unas tablas por reglamento, cuando el material cambia y las tablas se mantienen, cuando Studio ya no tiene forma de ponerte a prueba, o cuando las has mantenido durante 40 jugadas. Haz clic en {{label:Endgames.NextPosition}} para la siguiente, o en {{label:Endgames.Analyse}} para abrir las jugadas en un tablero de análisis.

Los contadores de arriba muestran los resultados de esta sesión: {{label:Endgames.Results.FirstTry}}, {{label:Endgames.Results.WithTakeBacks}} y {{label:Endgames.Results.NotSolved}}.

Con una conexión de IA, tu Coach personal puede leer cómo fue cada posición: las jugadas que hiciste, las jugadas retiradas y una jugada mostrada.
