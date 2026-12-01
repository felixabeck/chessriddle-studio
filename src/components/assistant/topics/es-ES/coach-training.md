---
id: coach-training
title: Coach: tu entrenamiento
summary: Lleva tu propio plan de entrenamiento, materiales de estudio, notas de sesión en minutos y revisiones semanales o mensuales en Studio, todo en local y bajo tus reglas.
source: 5ede6672bea14a80
---

Abre [[page:coach]] ({{label:SideBar.Coach}}) y cambia a [[page:coach-training]] ({{label:Coach.Section.Training}}) para mantener en un mismo sitio tu plan de entrenamiento, materiales, notas de sesión y revisiones. Todo aquí funciona sin conexión de IA, nada es obligatorio y nada sale de este ordenador salvo que planifiques con el Coach.

Mientras no exista ningún plan, {{label:Coach.Section.Training}} pregunta cómo quieres preparar tu plan:
- {{label:Coach.Training.Setup.PlanWithCoach}}: aparece mientras el Coach personal está activado. Abre el Coach en el panel lateral y le pide, en tu conversación actual, que te ayude a crear un plan de entrenamiento. Un plan que proponga el Coach solo se guarda cuando tú lo guardas en el editor del plan.
- {{label:Coach.Training.Setup.StartFromTemplate}}: introduce cuántas horas por semana (de 1 a 40) quieres entrenar y elige {{label:Coach.Training.Setup.UseTemplate}}. La plantilla sencilla reparte las horas en proporción 3:3:2:2 entre cuatro áreas (jugar y analizar partidas propias, táctica y cálculo, aperturas, y finales y estrategia), con tres preguntas semanales y tres mensuales. No sabe nada de ti; cambia lo que quieras antes de guardar.
- {{label:Coach.Training.Setup.HavePlan}}: abre el editor de plan vacío para que introduzcas tu propia estructura desde cero.
- {{label:Coach.Training.Setup.NotNow}}: omite la configuración por ahora y recuerda tu elección; puedes volver a la misma pregunta en cualquier momento con {{label:Coach.Training.Plan.StartPlan}} en {{label:Coach.Training.Tab.Plan}}.

Sin el Coach personal, una línea bajo las opciones lleva a {{label:Coach.Training.Setup.OpenAiSettings}}, donde puedes conectar un Coach.

La sección tiene cuatro vistas, además de {{label:Coach.Training.Action.LogSession}} en la cabecera:
- {{label:Coach.Training.Tab.Week}}: muestra la semana actual (empezando en el día configurado en tu plan, lunes por defecto), flechas para ir a semanas anteriores o posteriores, barras de minutos registrados junto al objetivo semanal opcional de cada área, minutos sin área, el total y el número de sesiones, y las notas de la semana de la más reciente a la más antigua. Aquí no se muestran valoraciones, resultados ni rachas.
- {{label:Coach.Training.Tab.Plan}}: muestra tu objetivo, una nota libre (donde anotar tus propias reglas, como los días de descanso; Studio no tiene horario por días), el día de inicio de la semana, tus áreas con objetivos semanales opcionales y tus preguntas de revisión semanal y mensual. Pulsa {{label:Coach.Notebook.Action.Edit}} para cambiar cualquier dato; renombrar un área conserva sus sesiones y quitarla deja esas sesiones sin área.
- {{label:Coach.Training.Tab.Materials}}: enumera libros, cursos, colecciones de problemas u otros recursos con tipo, área, ubicación y nota opcionales. Las direcciones web se abren en tu navegador al hacer clic; las indicaciones de estantería u otras ubicaciones quedan como texto normal. Usa {{label:Coach.Training.Materials.Finish}} para marcar un recurso como terminado, activa {{label:Coach.Training.Materials.ShowFinished}} para verlos y pulsa {{label:Coach.Training.Materials.Reopen}} para reabrir uno.
- {{label:Coach.Training.Tab.Reviews}}: muestra cualquier revisión ofrecida y tus revisiones semanales y mensuales guardadas, de la más reciente a la más antigua.

Un material puede tener un archivo. Con el Coach personal activado, {{label:Coach.Training.Materials.File.Attach}} en un material te permite elegir un documento de Word (.docx), un archivo de texto o Markdown (.txt, .md), un PDF o un archivo PGN. Studio lee el archivo una vez y guarda su texto en partes en este ordenador; el archivo sigue donde está, y Studio solo guarda su nombre, nunca su ubicación. Un PDF necesita texto real: las páginas escaneadas y las imágenes no se pueden leer, y los diagramas se omiten. No se envía nada al adjuntar un archivo. Cuando una pregunta lo necesita, el Coach personal mira las partes del archivo, las busca y lee las que necesita; solo esas partes van a tu proveedor de IA, con el nombre del archivo. {{label:Coach.Training.Materials.File.Replace}} lee otro archivo en su lugar, y {{label:Coach.Training.Materials.File.Remove}} borra el texto guardado. El texto guardado no forma parte de la exportación ni de las copias de seguridad del cuaderno; la exportación nombra el archivo.

Pulsa {{label:Coach.Training.Action.LogSession}} desde cualquier parte de {{label:Coach.Section.Training}} para anotar a mano una sesión en minutos, ya sea en Studio, con un libro o ante el tablero. Elige fecha (hoy por defecto), minutos, un área opcional, un material sin terminar opcional y una nota; luego puedes editar o eliminar las notas.

Las revisiones semanales y mensuales se ofrecen, nunca se imponen:
- Al abrir [[page:coach]], Studio comprueba si la última semana terminada o el último mes natural terminado aún no se ha revisado ni omitido y si existe un plan o registraste alguna sesión en ese periodo. Solo se ofrece el último periodo terminado, nunca atrasos acumulados, y fuera de [[page:coach]] no aparece nada.
- Elige {{label:Coach.Training.Review.Skip}} para descartar una oferta sin escribir revisión, o ábrela para ver tres bloques de datos junto a tus preguntas: {{label:Coach.Training.Review.Facts.Training}} (minutos registrados frente a objetivos), {{label:Coach.Training.Review.Facts.OwnGames}} (partidas revisadas y errores por tipo desde la caché local) y {{label:Coach.Training.Review.Facts.GameNotes}} (número de notas, conclusiones por categoría y principios cumplidos o incumplidos).
- Las revisiones mensuales añaden {{label:Coach.Training.Review.RatingsTitle}}, donde escribes a mano las líneas de valoración que quieras (como rápidas o Elo presencial), con las etiquetas y hasta seis valores anteriores de revisiones mensuales previas junto a ellas. Deja el valor vacío si no quieres incluir esa línea al guardar.
- Las revisiones conservan los datos guardados tal como se mostraron; editar una revisión después actualiza tus respuestas y valoraciones sin reescribir los datos guardados, y {{label:Common.Delete}} pide confirmación una vez antes de borrar.

Entrenamiento comparte la misma base de datos local que [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}). Abre {{label:Coach.Notebook.Menu.Label}} en el cuaderno para usar {{label:Coach.Notebook.Menu.Export}} —que incluye tu plan, materiales, notas de sesión por mes y revisiones— y contar con las mismas copias de seguridad diarias y opciones de recuperación.
