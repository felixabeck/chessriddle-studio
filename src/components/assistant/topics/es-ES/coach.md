---
id: coach
title: Entrenador: tus partidas y conclusiones
summary: Analiza automáticamente tus partidas en segundo plano con tu motor local, consulta métricas entre partidas y abre análisis guardados sin volver a analizar.
source: 28b33f6cbfabfda6
---

Abre [[page:coach]] ({{label:SideBar.Coach}}) desde el enlace fijado en la cabecera para revisar tus propias partidas y seguir patrones entre ellas. La revisión se hace localmente con tu propio motor de ajedrez, y tus partidas y revisiones se quedan en este ordenador. Desde la página del Coach, algo va a un proveedor de IA solo cuando lo usas con una conexión de IA: las preguntas a tu Coach personal y una imagen de tablero de la que lees la posición de una lección en el cuaderno. Las notas que importas al cuaderno también se envían, parte por parte, cuando empiezas la lectura. También se envían las partidas que lees como notas de partida, cada una con tus comentarios, una partida cada vez. Una imagen de un documento importado se envía cuando pides leer su posición. Cuando una pregunta necesita un archivo que adjuntaste a un material de entrenamiento, el Coach personal lee partes de él, y esas partes van al proveedor con el nombre del archivo. Cuando pides lecciones de sus diagramas, también van allí las imágenes que lee el Coach. Al importar notas, se envían con ellas los títulos y comienzos de los principios, lecciones y notas que ya están en tu cuaderno, para encontrar duplicados.

En una ventana más pequeña, {{label:Coach.Section.MyGames}} tiene tres pestañas: {{label:Coach.Insights.Title}}, {{label:Coach.Games.Title}} y {{label:Coach.Games.SetupTab}}. Una ventana ancha lo muestra todo en paralelo.

En {{label:Coach.YourGames.Title}}, Studio combina tus cuentas conectadas de Lichess, Chess.com o alias de [[page:accounts]] con los nombres de jugador que añadas mediante {{label:Coach.YourGames.AddName}}. Las colecciones y bases de datos de cuentas conectadas se incluyen automáticamente; cualquier otra colección o base de datos de tu biblioteca puede activarse o desactivarse como fuente. Una partida cuenta como tuya cuando exactamente uno de los jugadores coincide con alguno de tus nombres; si hay partidas sin coincidencia, verás un aviso para añadir otro nombre.

En {{label:Coach.Status.Title}}, el análisis en segundo plano está activado de forma predeterminada y revisa una partida cada vez mientras Studio está abierto:
- Elige un motor local en [[page:engines]] ({{label:SideBar.Engines}}) si aún no hay ninguno instalado.
- El análisis en segundo plano se pausa automáticamente mientras ejecutas un informe manual. También puedes usar {{label:Coach.Status.Pause}} y {{label:Coach.Status.Resume}} en cualquier momento.
- Desactiva la revisión automática con [[setting:background-review-enabled]] ({{label:Settings.BackgroundReview.Enabled}}), aquí o en [[settings-category:analysis]].
- De forma predeterminada, Studio revisa partidas de los últimos 12 meses, empezando por las más recientes. Activa [[setting:background-review-include-older]] ({{label:Settings.BackgroundReview.IncludeOlder}}) para incluir también partidas anteriores.
- [[setting:background-review-strength]] define cuánto tiempo calcula el motor cada posición: {{label:Settings.BackgroundReview.Strength.Quick}} o {{label:Settings.BackgroundReview.Strength.Own}}, que usa el límite que elegiste por última vez para un informe. Se aplica a las partidas revisadas a partir de entonces; una revisión más fuerte tarda más.

El Coach puede revisar tu repertorio con ChessDB, una base de datos pública de posiciones evaluadas. Pídeselo y dile qué repertorio debe revisar y a partir de qué pérdida te importa una jugada. Studio pregunta entonces a ChessDB en segundo plano por cada posición en la que te toca jugar, más o menos una por segundo. La primera vez te muestra qué se envía, y no se envía nada antes de que aceptes. Una línea en el panel del Coach y en esta página muestra cómo va la revisión, con {{label:Coach.Status.Pause}} y {{label:Common.Stop}}. Después pregunta al Coach qué ha encontrado: nombra las jugadas con enlaces a las posiciones y puede hacer que tu motor mire los casos serios. Dile qué jugadas haces a propósito: solo vuelven cuando su evaluación empeora claramente.

En {{label:Coach.Insights.Title}}, filtra por ventana (últimas 30 partidas, últimas 100 partidas o últimos 12 meses), control de tiempo y color para ver:
- Precisión general y precisión por fase de la partida (apertura, medio juego y final).
- Errores por partida según el tipo y la fase.
- Con qué frecuencia las partidas tienen datos de reloj, llegan a apuros de tiempo y concentran errores en apuros de tiempo.
- Con qué frecuencia saliste primero de tu repertorio y los puntos de desvío más habituales. Haz clic en un punto de desvío para mostrar esa posición en tu repertorio o abrir una de las partidas que se desviaron allí. El tablero muestra la posición anterior a la jugada que se desvía.

Hacen falta al menos 5 partidas analizadas que coincidan para mostrar cifras, y las variaciones respecto a la ventana anterior aparecen cuando ambas ventanas reúnen suficientes partidas. En Conclusiones no se muestran puntuaciones Elo, porcentajes de victoria ni resultados de partidas.

En {{label:Coach.Games.Title}}, Studio muestra hasta 50 de tus partidas analizadas más recientes. Haz clic en cualquier fila para abrir esa partida en el tablero de análisis con la pestaña {{label:Board.Analysis.Report}} al frente.

Cuando abres una partida cuyas jugadas coinciden con un análisis guardado, el análisis se abre solo, sin volver a ejecutar el motor: {{label:Board.Analysis.Report}} lo muestra, y sus evaluaciones y marcas de jugadas aparecen en la notación según tu elección en [[setting:review-marks]]. Solo se muestra, nunca se guarda en la partida, y tus propias marcas se conservan.
