---
id: ai-connections
title: Coach y conexiones de IA
summary: Conecta un proveedor de IA o un modelo local para habilitar el Coach.
source: 20317703c58b4ebd
---

Las conexiones de IA dan soporte al Coach, en cada página y en el tablero. Pregúntale sobre tu ajedrez o sobre cómo funciona Studio. Gestiona tus conexiones en [[settings-category:coach]] ({{label:Settings.AI}}).

Una conexión también puede leer la posición de una lección a partir de una imagen en [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}): solo se envía la imagen, después de un aviso que pregunta una vez por conexión.

Para añadir una conexión, elige una de estas opciones en [[settings-category:coach]]:
- {{label:Settings.Coach.SignIn.ChatGpt}}: inicia sesión con tu cuenta de ChatGPT en el navegador. Requiere un plan ChatGPT Plus o Pro: ChatGPT no permite a otras aplicaciones usar una cuenta gratuita.
- {{label:Settings.Coach.SignIn.Grok}}: inicia sesión con Grok usando un código de dispositivo (no oficial).
- {{label:Settings.Coach.Connections.Add}}: introduce una dirección base compatible con OpenAI y una clave de API opcional. Hay ajustes predefinidos para OpenAI, Google Gemini, DeepSeek, Qwen, OpenRouter, Ollama y LM Studio. El Coach envía más de 20 000 tokens con cada pregunta, antes de tus propias palabras. Por eso, un modelo local en Ollama o LM Studio necesita una longitud de contexto de al menos 64 000 tokens, que se ajusta en ese programa. Con menos, las preguntas fallan o el modelo no llega a ver una parte.

Las claves y credenciales de inicio de sesión se guardan en el llavero del sistema de tu ordenador. Cuando haya al menos una conexión guardada, el Coach aparecerá en el menú {{label:Menu.Help}} ({{label:Navigation.AskCoach}}) y en la barra de navegación ({{label:Navigation.AskCoach}}).

Elige la conexión, el modelo y el nivel de razonamiento en [[setting:coach-model]] ({{label:Settings.Coach.Model}}). El Coach responde con esa elección. El botón del modelo junto a {{label:Coach.Send}} muestra qué modelo responde y cambia esa misma elección; {{label:Coach.NewConversation}} está justo al lado.

Usa {{label:Settings.Coach.Connection.Check}} en una conexión para comprobarla y listar sus modelos disponibles, o {{label:Settings.Coach.Connection.Remove}} para eliminarla.

Para usar el Coach en el tablero de análisis:
- Abre la pestaña {{label:Board.Tabs.Coach}} (o pulsa el atajo {{label:Settings.Keybinds.Actions.COACH_TAB}}).
- El Coach necesita un motor de ajedrez local para verificar sus líneas de análisis. Elige qué motor usa en [[setting:coach-engine]] ({{label:Settings.Coach.Engine}}) o instala uno en [[page:engines]] ({{label:SideBar.Engines}}).
- Pregunta por la posición del tablero, por toda la partida o por tu entrenamiento. El Coach comprueba la posición con el motor solo cuando tu pregunta lo necesita.
- Puedes pasar el cursor o hacer clic sobre las líneas de jugadas en las respuestas del Coach para previsualizarlas en un minitablero sin modificar la partida. Haz clic en {{label:Coach.InsertLine}} junto a una línea para insertarla como variante.

Qué sabe y qué hace el Coach:
- El Coach conoce tu plan de entrenamiento y tus materiales, tu cuaderno, tu registro y tus revisiones de entrenamiento, así como tus partidas revisadas, y habla contigo sobre tu entrenamiento, tus partidas y tu progreso. Para tu Elo usa la partida con Elo más reciente de cada sitio y ritmo entre las partidas revisadas que lee, cada una con la fecha de esa partida, de modo que un Elo antiguo se ve como antiguo. De cada material de entrenamiento conoce el título, el tipo, el área, la nota, la fuente, la serie, el estado y el tiempo que registraste con él, nunca su ubicación, y no puede abrir el material en sí. Cuando adjuntas un archivo a un material, el Coach puede revisarlo y leer las partes que una pregunta necesita.
- Acepta el aviso del Coach una vez por conexión de IA: la primera pregunta que envías con una conexión abre el aviso y hacer clic en {{label:PersonalCoach.Notice.Accept}} envía la pregunta (antes no se envía nada). El aviso indica lo que se envía al proveedor de esa conexión; la misma lista está al final de esta página. También puedes abrir el aviso antes con {{label:PersonalCoach.ShowNotice}} en la tarjeta de introducción de [[page:personal-coach]] ({{label:PersonalCoach.Intro.Title}}), o cuando un diálogo de importación o una acción iniciada lo ofrece para una conexión que aún no lo ha aceptado. Para detener el Coach de una conexión, elimina la conexión en [[settings-category:coach]] ({{label:Settings.AI}}). Cuando un nuevo texto del aviso cambia lo que se envía, el Coach vuelve a preguntar una vez antes de tu siguiente pregunta; la tarjeta de introducción y el panel del Coach lo indican.
- Haz clic en {{label:Navigation.AskCoach}} en la cabecera para abrir el panel lateral con el Coach junto a cualquier página que no sea de análisis, o abre [[page:coach]] ({{label:SideBar.Coach}}). En un tablero de análisis, {{label:Navigation.AskCoach}} abre el panel {{label:Board.Tabs.Coach}} del tablero. Allí es el mismo Coach con la misma conversación: también ve la partida, comprueba líneas con el motor y puedes insertar sus líneas como variantes. Para comprobar líneas necesita un motor. Cuando el Coach nombra una jugada de la partida, un clic en ella lleva el tablero a esa jugada. Con {{label:Board.SecondWindow.Move}} en la parte superior del panel lateral, el Coach pasa a una segunda ventana y permanece allí mientras cambias de tableros y páginas. Puedes seleccionar y copiar las preguntas y las respuestas. La conversación pertenece a la ventana, no a la partida. Studio la guarda en este ordenador, así que tras reiniciar vuelve a estar abierta. {{label:Coach.Conversations}}, junto a {{label:Coach.NewConversation}}, muestra tus conversaciones anteriores por días para abrirlas, cambiarles el nombre o eliminarlas, con una búsqueda si la lista es larga; una conversación anterior que abras lee la partida abierta en ese momento.
- La primera vez que abres el panel lateral, mientras el Coach aún no tiene notas sobre ti, una tarjeta ofrece que el Coach te conozca: {{label:PersonalCoach.Setup.Start}} empieza unas pocas preguntas breves sobre tu objetivo, tu tiempo y cómo entrenas, cualquiera de las cuales puedes saltarte, y después el Coach puede sugerirte un plan de entrenamiento. {{label:PersonalCoach.Setup.NotNow}} aparta la tarjeta y {{label:PersonalCoach.Setup.Button}} inicia las preguntas más tarde.
- En [[page:coach]] → {{label:Coach.Section.MyGames}}, {{label:Coach.Insights.AskCoach}} pregunta al Coach qué se repite en las partidas que muestra la sección, con su periodo y sus filtros; el Coach lee entonces una línea por partida, hasta 100. En la revisión semanal más reciente y en la mensual más reciente de [[page:coach-training]], {{label:Coach.Training.Review.Discuss}} comenta esa revisión. Ambos aparecen mientras existe una conexión de IA.
- Pregunta al Coach por partidas que jugaste, como tus últimas partidas, una partida contra alguien o una partida en una apertura o de una época concreta: las busca entre tus partidas revisadas y lee las que la pregunta necesita, con tus comentarios, la revisión y tu nota de partida. Mientras trabaja, muestra cuándo repasa tus partidas y qué partida lee. Solo se pueden encontrar partidas revisadas: las que son lo bastante largas, no demasiado largas y dentro del periodo de revisión. Cuando el Coach nombra una de tus partidas en una respuesta, un botón junto a ella abre la partida con su revisión.
- Cuando una de tus partidas aún no tiene revisión, el Coach puede decirte por qué, y puedes pedirle que la haga revisar: hasta 20 partidas a la vez, también partidas de hace más de 12 meses y con la revisión automática desactivada. Tu motor las revisa en segundo plano en este ordenador, antes que cualquier otra partida. Pregunta de nuevo al Coach más tarde para repasar el resultado. Solo se pueden revisar así las partidas que has jugado tú.
- El Coach guarda su memoria sobre ti en [[page:coach]] → {{label:Coach.Section.Profile}} ({{label:Coach.Profile.Title}}): tu perfil y {{label:Coach.Profile.CoachNotesTitle}}, que mantiene al día por su cuenta y lee con cada pregunta. Ahí está también tu trayectoria en el ajedrez; el Coach la lee cuando una pregunta la necesita. Cuando se lo pides, o después de hablarlo, el Coach también cambia tus propias entradas del cuaderno, marcadas con «{{label:Coach.Notebook.Badge.ChangedByCoach}}», y crea materiales de entrenamiento a partir del texto que le envías. Haz clic en {{label:Coach.Notebook.Changes.Action.Undo}} bajo una respuesta o bajo {{label:Coach.Profile.CoachNotesTitle}} para deshacer un cambio. También escribe notas de partidas por sí mismo mientras {{label:Coach.WriteAccess.GameNotes}} esté activado en {{label:Coach.WriteAccess.Title}}, en [[page:coach]] → {{label:Coach.Section.MyGames}}: completa una nota que escribiste tú y solo sustituye tu propio texto si estás de acuerdo. Cuando una respuesta hizo varios cambios, {{label:Coach.Notebook.Changes.Action.UndoAll}} los deshace juntos.
- Lo que puedes hacer a mano, el Coach lo hace cuando se lo pides, y tu petición basta: principios en foco, entradas archivadas, tipos de error, borrar entradas del cuaderno, abrir una partida, una página o un entrenador, empezar una sesión de práctica y cambiar los ajustes de Studio que nombra la lista al final de esta página. Tres interruptores en {{label:Coach.WriteAccess.Title}} limitan lo demás que escribe; al principio todos están activados. Mientras {{label:Coach.WriteAccess.GameComments}} esté activado, el Coach escribe, cuando se lo pides, comentarios, variantes y símbolos de jugada en tus partidas y repertorios guardados, cambia los datos de tus partidas y añade partidas, variantes, capítulos y archivos de repertorio. Solo borra notas de partidas mientras {{label:Coach.WriteAccess.GameNotes}} esté activado, y solo cambia o borra materiales de entrenamiento mientras {{label:Coach.WriteAccess.Training}} esté activado. Puedes deshacer sus cambios, salvo un archivo de repertorio nuevo, los ajustes y qué partidas cuentan como tuyas, que restableces tú. Nunca borra archivos ni bases de datos, no cambia las jugadas que jugaste, no gasta dinero ni cambia sus propias conexiones e interruptores. Aparte de lo que va al proveedor de tu conexión de IA, solo envía datos fuera de Studio en un caso: cuando le pides que revise tu repertorio, Studio envía posiciones de él a ChessDB, y no se envía nada antes de que aceptes un aviso. Lee tus sesiones de práctica de la Práctica del repertorio, ChessRiddle Training, los problemas sin conexión, el entrenador de finales y el entrenador de coordenadas. Si le dices que las partidas con otro nombre o en otra base de datos son tuyas, añade el nombre o activa la fuente en {{label:Coach.YourGames.Title}} en [[page:coach]]; tú lo deshaces allí. Pregúntale qué dan tus libros de aperturas de ChessBase en una posición: lee los libros que añadiste al explorador de aperturas ({{label:Board.Database.OpeningBooks}}) y ningún otro.
- Mientras el acceso de escritura para {{label:Coach.WriteAccess.Training}} esté activado en {{label:Coach.WriteAccess.Title}}, como lo está al principio, el Coach guarda los planes de entrenamiento por sí mismo. Si está desactivado, solo los propone para que los abras con {{label:PersonalCoach.Proposal.Review}} en [[page:coach-training]] ({{label:Coach.Section.Training}}) y los guardes tú mismo.
- Haz clic en el altavoz ({{label:CoachVoice.Read}}) debajo de una respuesta para escucharla. La primera vez, Studio ofrece descargar el programa de voz y una voz para el idioma de la respuesta; todavía no todos los idiomas tienen voz. [[setting:coach-read-aloud]] ({{label:Settings.Coach.ReadAloud}}) fija cuándo se leen las respuestas por sí solas y [[setting:coach-voice-speed]] ({{label:Settings.Coach.VoiceSpeed}}), a qué velocidad. La voz funciona en este ordenador.
- Haz clic en el micrófono ({{label:CoachVoice.Input.Start}}) junto al campo de la pregunta para decir tu pregunta, y vuelve a hacer clic o pulsa Intro para terminar. Una grabación dura como máximo 2 minutos. Studio escribe en este ordenador lo que has dicho y lo pone en el campo, donde puedes cambiarlo; solo se envía cuando tú lo envías. La grabación no se guarda.

**{{label:PersonalCoach.Notice.Title}}**

{{label:PersonalCoach.Notice.EveryQuestion.Title}}:
- {{label:PersonalCoach.Notice.EveryQuestion.Conversation}}
- {{label:PersonalCoach.Notice.EveryQuestion.Pictures}}
- {{label:PersonalCoach.Notice.EveryQuestion.Profile}}
- {{label:PersonalCoach.Notice.EveryQuestion.Notes}}
- {{label:PersonalCoach.Notice.EveryQuestion.Log}}
- {{label:PersonalCoach.Notice.EveryQuestion.Calendar}}
- {{label:PersonalCoach.Notice.EveryQuestion.Materials}}
- {{label:PersonalCoach.Notice.EveryQuestion.Games}}
- {{label:PersonalCoach.Notice.EveryQuestion.Overview}}
- {{label:PersonalCoach.Notice.EveryQuestion.Page}}

{{label:PersonalCoach.Notice.LookUp.Title}}:
- {{label:PersonalCoach.Notice.LookUp.Notebook}}
- {{label:PersonalCoach.Notice.LookUp.Background}}
- {{label:PersonalCoach.Notice.LookUp.Games}}
- {{label:PersonalCoach.Notice.LookUp.Repertoire}}
- {{label:PersonalCoach.Notice.LookUp.RepertoireCheck}}
- {{label:PersonalCoach.Notice.LookUp.PracticeSessions}}
- {{label:PersonalCoach.Notice.LookUp.AccountPuzzles}}
- {{label:PersonalCoach.Notice.LookUp.TrainingOptions}}
- {{label:PersonalCoach.Notice.LookUp.Settings}}
- {{label:PersonalCoach.Notice.LookUp.StudioHelp}}
- {{label:PersonalCoach.Notice.LookUp.OwnGames}}
- {{label:PersonalCoach.Notice.LookUp.Databases}}
- {{label:PersonalCoach.Notice.LookUp.OpeningBooks}}
- {{label:PersonalCoach.Notice.LookUp.File}}
- {{label:PersonalCoach.Notice.LookUp.Engine}}

{{label:PersonalCoach.Notice.Board.Title}}:
- {{label:PersonalCoach.Notice.Board.Position}}
- {{label:PersonalCoach.Notice.Board.Repertoire}}
- {{label:PersonalCoach.Notice.Board.Review}}
- {{label:PersonalCoach.Notice.Board.Engine}}

{{label:PersonalCoach.Notice.OnStart.Title}}:
- {{label:PersonalCoach.Notice.OnStart.Job}}
- {{label:PersonalCoach.Notice.OnStart.ImportNotes}}
- {{label:PersonalCoach.Notice.OnStart.GameNotes}}
- {{label:PersonalCoach.Notice.OnStart.TrackingSheet}}
- {{label:PersonalCoach.Notice.OnStart.Picture}}
- {{label:PersonalCoach.Notice.OnStart.PracticeFeedback}}
