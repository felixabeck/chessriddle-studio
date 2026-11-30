---
id: ai-connections
title: Coach y conexiones de IA
summary: Conecta un proveedor de IA o un modelo local para habilitar el Coach en el tablero de análisis y el Assistant.
source: b1f02bf70009b757
---

Las conexiones de IA dan soporte tanto al Coach (en el tablero de análisis) como al Assistant. Gestiona tus conexiones en [[settings-category:coach]] ({{label:Settings.AI}}).

Una conexión también puede leer la posición de una lección a partir de una imagen en [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}): solo se envía la imagen, después de un aviso que pregunta una vez por conexión.

Para añadir una conexión, elige una de estas opciones en [[settings-category:coach]]:
- {{label:Settings.Coach.SignIn.ChatGpt}}: inicia sesión con tu cuenta de ChatGPT en el navegador.
- {{label:Settings.Coach.SignIn.Grok}}: inicia sesión con Grok usando un código de dispositivo (no oficial).
- {{label:Settings.Coach.Connections.Add}}: introduce una dirección base compatible con OpenAI y una clave de API opcional. Hay ajustes predefinidos para OpenAI, Google Gemini, DeepSeek, Qwen, OpenRouter, Ollama y LM Studio.

Las claves y credenciales de inicio de sesión se guardan en el llavero del sistema de tu ordenador. Cuando haya al menos una conexión guardada, el Assistant aparecerá en el menú {{label:Menu.Help}} ({{label:Menu.Help.Assistant}}) y en la barra de navegación ({{label:Navigation.Assistant}}).

Elige la conexión, el modelo y el nivel de razonamiento en [[setting:coach-model]] ({{label:Settings.Coach.Model}}). Tanto el Coach como el Assistant responden con esa misma elección. El botón del modelo junto a {{label:Coach.Send}} en cualquiera de los dos paneles muestra qué modelo responde y cambia esa misma elección; {{label:Coach.NewConversation}} está justo al lado.

Usa {{label:Settings.Coach.Connection.Check}} en una conexión para comprobarla y listar sus modelos disponibles, o {{label:Settings.Coach.Connection.Remove}} para eliminarla.

Para usar el Coach en el tablero de análisis:
- Abre la pestaña {{label:Board.Tabs.Coach}} (o pulsa el atajo {{label:Settings.Keybinds.Actions.COACH_TAB}}).
- El Coach necesita un motor de ajedrez local para verificar sus líneas de análisis. Elige qué motor usa en [[setting:coach-engine]] ({{label:Settings.Coach.Engine}}) o instala uno en [[page:engines]] ({{label:SideBar.Engines}}).
- Haz preguntas sobre la posición actual. Antes del primer mensaje a una conexión, Studio muestra un aviso con lo que se envía (la posición, el PGN de la partida actual, el análisis del motor, las estadísticas de jugadas de la base de datos de referencia si hay una seleccionada y las líneas coincidentes del repertorio).
- Puedes pasar el cursor o hacer clic sobre las líneas de jugadas en las respuestas del Coach para previsualizarlas en un minitablero sin modificar la partida. Haz clic en {{label:Coach.InsertLine}} junto a una línea para insertarla como variante.

Para usar tu Coach personal:
- Tu Coach personal conoce tu plan de entrenamiento y tus materiales, tu cuaderno, tu registro y tus revisiones de entrenamiento, así como tus partidas revisadas, y habla contigo sobre tu entrenamiento, tus partidas y tu progreso. Para tu Elo usa la partida con Elo más reciente de cada sitio y ritmo entre las partidas revisadas que lee, cada una con la fecha de esa partida, de modo que un Elo antiguo se ve como antiguo. De cada material de entrenamiento conoce el título, el tipo, el área, la nota, si lo terminaste y el tiempo que registraste con él, nunca su ubicación, y no puede abrir el material en sí.
- Actívalo por cada conexión de IA con {{label:PersonalCoach.TurnOn}} en la tarjeta de presentación de [[page:personal-coach]] ({{label:PersonalCoach.Intro.Title}}) o en el modo {{label:PersonalCoach.Title}} del panel lateral. Desactívalo por conexión en [[settings-category:coach]] ({{label:Settings.AI}}) → [[setting:coach-personal]] ({{label:Settings.Coach.PersonalCoach}}).
- Antes de activarlo, Studio muestra un aviso con lo que cada pregunta envía al proveedor de esa conexión: tu pregunta y la conversación actual; las notas del Coach; tu plan de entrenamiento; tus principios en foco; tu registro y tus revisiones de entrenamiento, con el material de cada sesión; tus materiales de entrenamiento con sus notas, si están terminados y el tiempo registrado con cada uno; entradas del cuaderno y notas de partidas que el Coach consulta; un resumen de tus partidas revisadas con fechas, resultados, nombres de los rivales, el Elo de ambos jugadores y si la partida se jugó en Lichess, en Chess.com o en otro lugar, con tu Elo más reciente por sitio y ritmo; y lo que muestra la página abierta. Studio indica al Coach qué muestra la página abierta en cada pregunta. Cuando preguntas desde un tablero de análisis, la pregunta también envía la posición, la partida con tus comentarios, lo que tus archivos de repertorio juegan desde esa posición, la revisión de la partida y tu nota de partida, y lo que dicen sobre la posición el motor y tu base de datos de referencia en este ordenador.
- Una vez activado, haz clic en {{label:Navigation.AskCoach}} en la cabecera para abrir el panel lateral en el modo {{label:PersonalCoach.Title}} junto a cualquier página que no sea de análisis (un selector arriba alterna entre {{label:PersonalCoach.Title}} y {{label:Assistant.Title}}), o abre [[page:coach]] ({{label:SideBar.Coach}}). En un tablero de análisis, {{label:Navigation.AskCoach}} abre el panel {{label:Board.Tabs.Coach}} del tablero, que responde sobre la posición. Allí es el mismo Coach con la misma conversación: también ve la partida, comprueba líneas con el motor y puedes insertar sus líneas como variantes. En el tablero necesita un motor. La conversación pertenece a la ventana, no a la partida, y desaparece tras reiniciar; una conversación que el panel {{label:Board.Tabs.Coach}} guardó antes con una pestaña vuelve cuando desactivas el Coach personal.
- En [[page:coach]] → {{label:Coach.Section.MyGames}}, {{label:Coach.Insights.AskCoach}} pregunta al Coach qué se repite en las partidas que muestra la sección, con su periodo y sus filtros; el Coach lee entonces una línea por partida, hasta 100. En la revisión semanal más reciente y en la mensual más reciente de [[page:coach-training]], {{label:Coach.Training.Review.Discuss}} comenta esa revisión. Ambos aparecen solo con el Coach personal activado.
- El Coach guarda notas en [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) bajo {{label:Coach.Notebook.Tab.CoachNotes}}, marcadas como «{{label:Coach.Notebook.Badge.WrittenByCoach}}». Haz clic en {{label:Coach.Notebook.Changes.Action.Undo}} bajo una respuesta o en {{label:Coach.Notebook.Tab.CoachNotes}} para deshacer un cambio.
- Solo propone planes de entrenamiento para que los abras con {{label:PersonalCoach.Proposal.Review}} en [[page:coach-training]] ({{label:Coach.Section.Training}}) y los guardes tú mismo. Tu conversación no se conserva al cerrar la ventana.
