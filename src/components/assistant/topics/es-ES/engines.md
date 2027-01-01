---
id: engines
title: Motores de ajedrez y el panel de análisis
summary: Instala o añade motores locales y en la nube, configura opciones UCI y usa el análisis en vivo en el tablero.
source: 7edcdf42ce9e6e78
---

Gestiona tus motores de ajedrez en [[page:engines]] ({{label:SideBar.Engines}}).

Para añadir un motor, haz clic en {{label:Common.AddNew}} en [[page:engines]] para abrir {{label:Engines.Add.Title}}:
- {{label:Common.Download}}: instala un motor preconfigurado (como Stockfish) desde el catálogo con {{label:Common.Install}}. Maia juega como una persona con el nivel que elijas. Leela Chess Zero, disponible para Windows, necesita una tarjeta gráfica NVIDIA.
- {{label:Engines.Add.Cloud}}: añade motores de análisis en línea (ChessDB o Lichess Cloud) con {{label:Common.Add}}.
- {{label:Engines.Add.FromFile}}: registra un binario de motor UCI que ya tengas en tu ordenador.

Selecciona cualquier motor en [[page:engines]] para configurarlo. En los motores locales puedes editar los detalles generales, definir opciones UCI predeterminadas (como Threads, Hash y MultiPV), adjuntar archivos de recursos como tablas de finales Syzygy, hacer clic en {{label:Engines.Settings.Reset}} para restaurar los valores predeterminados, {{label:Common.Duplicate}} para copiar la configuración o {{label:Common.Remove}} para quitarlo. En los motores en la nube puedes editar el nombre y {{label:Engines.Settings.NumOfLines}}. Para cada motor puedes elegir en {{label:Settings.Drawing.Color}} el color de su tarjeta y de sus flechas en el tablero, y hacer clic en su imagen para elegir otra.

Para usar una versión más nueva de un motor, o si su archivo de programa se movió o reemplazó, haz clic en {{label:Engines.Upgrade.Title}}: elige una versión del catálogo o {{label:Engines.Program.ChooseFile}}. El motor conserva todos los ajustes que admite el programa nuevo, su color y su imagen.

En el tablero de análisis, abre la pestaña {{label:Board.Tabs.Analysis}}:
- Haz clic en {{label:Board.Analysis.SelectEngines}} para elegir qué motores instalados se cargan en el panel, o en {{label:Board.Analysis.ManageEngines}} para ir a [[page:engines]].
- Haz clic en {{label:Board.Analysis.EnableEngine}} o {{label:Board.Analysis.DisableEngine}} en la tarjeta de un motor para iniciar o pausar el análisis, o usa {{label:Board.Analysis.EnableAllEngines}} en la fila inferior.
- La primera vez que abres un tablero, inicia motores por sí solo según [[setting:engine-start]]: por defecto, los motores que iniciaste a mano por última vez.
- Haz clic en {{label:Board.Analysis.CheckThreat}} (o pulsa el atajo {{label:Settings.Keybinds.Actions.TOGGLE_THREAT_MODE}}) para analizar la amenaza del rival.
- Usa el selector de líneas de la tarjeta para elegir de 1 a 5 líneas, o haz clic en {{label:Board.Analysis.EngineSettings}} para ajustar opciones por pestaña como el límite de búsqueda y las opciones UCI.
- Arrastra una tarjeta de motor por su asa de seis puntos ({{label:Board.Analysis.ReorderEngine}}) para reordenarla o sacarla al tablero como ventana propia, o haz clic en el asa para moverla con el teclado. Haz clic en {{label:Board.Area.ReturnToEngines}} o arrastra la ventana sobre la lista de pestañas (o la cabecera de {{label:Board.Tabs.Analysis}}) para devolverla. Haz clic en el nombre del motor en su ventana para poner otro de tus motores en el mismo lugar. Para mostrar un motor en otra pantalla, elige {{label:Board.SecondWindow.Move}} en el menú de su tirador o en la cabecera de su ventana (ensancha una ventana estrecha para verlo); el tema «Tablero de análisis, variantes, comentarios y flechas» explica la segunda ventana.
- Si un motor falla, haz clic en {{label:Board.Analysis.Logs}} junto a {{label:Board.Analysis.RetryEngine}} para revisar su comunicación UCI. Con un motor en marcha, el mismo botón está en {{label:Board.Analysis.EngineSettings}} de su tarjeta.

Controla las flechas del motor en el tablero con [[setting:arrows]] ({{label:Settings.Arrows}}). Los motores locales se guardan en la carpeta configurada en [[setting:engines-directory]].
