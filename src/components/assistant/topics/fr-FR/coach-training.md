---
id: coach-training
title: Coach : votre entraînement
summary: Tenez votre propre plan d'entraînement, vos supports, vos notes de séance en minutes et vos bilans hebdomadaires ou mensuels dans Studio, en local et selon vos règles.
source: 09e000469197f4d2
---

Ouvrez [[page:coach]] ({{label:SideBar.Coach}}) et passez à [[page:coach-training]] ({{label:Coach.Section.Training}}) pour rassembler au même endroit votre plan d'entraînement, vos supports, vos notes de séance et vos bilans. Tout fonctionne ici sans connexion IA, rien n'est obligatoire et rien ne quitte cet ordinateur, sauf si vous planifiez avec le Coach.

Tant qu'aucun plan n'existe, {{label:Coach.Section.Training}} vous demande comment établir votre plan :
- {{label:Coach.Training.Setup.PlanWithCoach}} : affiché tant que le Coach personnel est activé. Ouvre le Coach dans le panneau latéral et lui demande, dans votre conversation en cours, de vous aider à établir un plan d'entraînement. Un plan proposé par le Coach n'est enregistré que lorsque vous l'enregistrez dans l'éditeur de plan.
- {{label:Coach.Training.Setup.StartFromTemplate}} : indiquez combien d'heures par semaine (de 1 à 40) vous voulez vous entraîner et choisissez {{label:Coach.Training.Setup.UseTemplate}}. Le modèle simple répartit les heures selon 3:3:2:2 entre quatre domaines (jouer et analyser ses propres parties, tactique et calcul, ouvertures, finales et stratégie), avec trois questions hebdomadaires et trois questions mensuelles. Il ne sait rien de vous ; modifiez ce que vous voulez avant d'enregistrer.
- {{label:Coach.Training.Setup.HavePlan}} : ouvre l'éditeur de plan vide pour saisir votre propre structure de zéro.
- {{label:Coach.Training.Setup.NotNow}} : passe la configuration pour l'instant et mémorise votre choix ; vous pouvez revenir à la même question à tout moment avec {{label:Coach.Training.Plan.StartPlan}} sous {{label:Coach.Training.Tab.Plan}}.

Sans le Coach personnel, une ligne sous les choix mène à {{label:Coach.Training.Setup.OpenAiSettings}}, où vous pouvez connecter un Coach.

La section comporte quatre vues, plus {{label:Coach.Training.Action.LogSession}} dans l'en-tête :
- {{label:Coach.Training.Tab.Week}} : affiche la semaine en cours (à partir du premier jour défini dans votre plan, lundi par défaut), des flèches pour naviguer entre les semaines, des barres pour les minutes enregistrées face à l'objectif hebdomadaire facultatif de chaque domaine, les minutes sans domaine, le total et le nombre de séances, ainsi que les notes de la semaine des plus récentes aux plus anciennes. Aucun classement, résultat ni série n'apparaît ici.
- {{label:Coach.Training.Tab.Plan}} : affiche votre objectif, une note libre (où écrire vos règles personnelles comme les jours de repos — Studio n'a pas de planning par jour), le premier jour de la semaine, vos domaines avec objectifs hebdomadaires facultatifs et vos questions hebdomadaires et mensuelles. Cliquez sur {{label:Coach.Notebook.Action.Edit}} pour tout modifier ; renommer un domaine conserve ses séances, et le supprimer laisse ces séances sans domaine.
- {{label:Coach.Training.Tab.Materials}} : liste livres, cours, recueils de problèmes ou autres supports avec type, domaine, emplacement et note facultatifs. Les adresses web s'ouvrent dans votre navigateur au clic ; les emplacements physiques ou autres restent en texte brut. Utilisez {{label:Coach.Training.Materials.Finish}} pour marquer un support terminé, activez {{label:Coach.Training.Materials.ShowFinished}} pour voir les supports terminés et cliquez sur {{label:Coach.Training.Materials.Reopen}} pour en rouvrir un.
- {{label:Coach.Training.Tab.Reviews}} : affiche tout bilan proposé ainsi que vos bilans hebdomadaires et mensuels enregistrés, du plus récent au plus ancien.

Cliquez sur {{label:Coach.Training.Action.LogSession}} depuis n'importe quel onglet de {{label:Coach.Section.Training}} pour consigner à la main une séance en minutes, qu'elle ait eu lieu dans Studio, avec un livre ou sur échiquier. Choisissez une date (aujourd'hui par défaut), les minutes, un domaine facultatif, un support non terminé facultatif et une note, puis modifiez ou supprimez vos notes à tout moment.

Les bilans hebdomadaires et mensuels sont proposés, jamais imposés :
- À l'ouverture de [[page:coach]], Studio vérifie si la dernière semaine terminée ou le dernier mois civil terminé n'a pas encore été évalué ni ignoré et si un plan existe ou si une séance a été enregistrée sur cette période. Seule la dernière période écoulée est proposée, jamais un arriéré, et rien ne s'affiche hors de [[page:coach]].
- Choisissez {{label:Coach.Training.Review.Skip}} pour écarter une proposition sans rédiger de bilan, ou ouvrez le bilan pour voir trois blocs de faits à côté de vos questions : {{label:Coach.Training.Review.Facts.Training}} (minutes enregistrées face aux objectifs), {{label:Coach.Training.Review.Facts.OwnGames}} (nombre de parties analysées et erreurs par type issues du cache local) et {{label:Coach.Training.Review.Facts.GameNotes}} (nombre de notes, enseignements par catégorie et principes respectés ou enfreints).
- Les bilans mensuels incluent aussi {{label:Coach.Training.Review.RatingsTitle}}, où vous saisissez à la main vos lignes de classement (par exemple rapide ou Elo officiel), avec les libellés et jusqu'à six valeurs précédentes affichés à côté. Laissez une valeur vide pour omettre la ligne à l'enregistrement.
- Les bilans conservent les faits tels qu'affichés au moment de l'enregistrement ; modifier un bilan ensuite met à jour vos réponses et classements sans réécrire les faits stockés, et {{label:Common.Delete}} demande confirmation une fois avant de supprimer.

L'entraînement partage la même base locale que [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}). Ouvrez {{label:Coach.Notebook.Menu.Label}} dans le carnet pour lancer {{label:Coach.Notebook.Menu.Export}} — qui inclut votre plan, vos supports, vos notes de séance par mois et vos bilans — et profiter des mêmes sauvegardes quotidiennes et options de récupération.
