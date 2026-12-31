---
id: feedback
title: Comentarios, registros, borrar datos guardados y actualizaciones
summary: Envía comentarios, abre los registros de la aplicación, recarga o borra los datos guardados, consulta la versión e instala actualizaciones.
source: d54fc43e08ba6e57
---

Usa [[feedback]] ({{label:Menu.Help.SendFeedback}}) para informar de un error, sugerir una función, enviar un elogio o compartir otros comentarios directamente con el desarrollador.

Puedes abrir el formulario de comentarios en cualquier momento desde el botón {{label:Navigation.Feedback}} en la barra de navegación o desde {{label:Menu.Help}} -> {{label:Menu.Help.SendFeedback}}.

En el formulario de comentarios puedes elegir un tipo ({{label:Feedback.Type.Bug}}, {{label:Feedback.Type.Suggestion}}, {{label:Feedback.Type.Praise}} o {{label:Feedback.Type.Other}}), escribir un mensaje (de 10 a 5.000 caracteres), indicar opcionalmente una dirección de correo electrónico para recibir respuesta y adjuntar de forma opcional una captura de pantalla ({{label:Feedback.TakeScreenshot}}) o una imagen ({{label:Feedback.ChooseImage}}). La versión de la aplicación y el sistema operativo se envían junto con el mensaje.

Cuando algo en Studio falla o falta, el Coach puede preparar un mensaje para Felix, que desarrolla Studio. Aparece en una tarjeta debajo de la respuesta: envíalo con {{label:PersonalCoach.Feedback.Send}}, cámbialo en el formulario de comentarios con {{label:PersonalCoach.Feedback.Edit}} o recházalo con {{label:PersonalCoach.Feedback.Decline}}. Puedes leer el mensaje completo en la tarjeta y no se envía nada sin tu clic.

Las herramientas de diagnóstico están en [[settings-category:advanced]] ({{label:Settings.Advanced}}):
- **Registros**: abre [[setting:open-logs]] ({{label:Menu.Help.OpenLogs}}) para abrir la carpeta que contiene los archivos de registro de la aplicación.
- **Recargar**: abre [[setting:reload]] ({{label:Menu.View.Reload}}) para recargar la ventana de la aplicación.
- **Borrar datos guardados**: abre [[setting:clear-saved-data]] ({{label:Menu.Help.ClearSavedData}}) para eliminar, tras confirmarlo, tu configuración, las listas de cuentas y motores, los diseños del tablero, las preparaciones contra rivales y las pestañas abiertas. Las partidas con cambios sin guardar se pierden; la pregunta indica cuántas son. Los archivos PGN, las bases de datos y el progreso de práctica se conservan.

**Versión de la aplicación y actualizaciones**:
- Consulta la versión instalada, la versión de Tauri y el sistema operativo mediante {{label:Menu.Help}} -> {{label:Menu.Help.About}} en el menú de la aplicación. La versión instalada también aparece al final de [[page:settings]].
- Studio busca actualizaciones automáticamente tras iniciarse. Cuando hay una actualización disponible, un cuadro de confirmación te pregunta si quieres descargarla. Después, un aviso muestra el progreso y, cuando la actualización está lista, el botón {{label:Updater.RestartNow}}. Studio nunca se reinicia por sí solo. Si una pestaña puede tener cambios sin guardar, el botón no reinicia Studio: guarda los cambios y púlsalo de nuevo. Sin el botón, en Linux y macOS la nueva versión se inicia la próxima vez que abras Studio. En Windows todavía no está instalada, y Studio vuelve a ofrecerla entonces.
