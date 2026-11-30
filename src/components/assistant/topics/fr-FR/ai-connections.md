---
id: ai-connections
title: Coach et connexions IA
summary: Connectez un fournisseur d’IA ou un modèle local pour activer le Coach sur l’échiquier d’analyse ainsi que l’Assistant.
source: ec81695bd0bce5a2
---

Les connexions IA alimentent à la fois le Coach (sur l’échiquier d’analyse) et l’Assistant. Gérez vos connexions dans [[settings-category:coach]] ({{label:Settings.AI}}).

Une connexion peut aussi lire la position d’une leçon à partir d’une image dans [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) : seule l’image est envoyée, après un avis qui demande une fois par connexion.

Pour ajouter une connexion, choisissez l’une de ces options dans [[settings-category:coach]] :
- {{label:Settings.Coach.SignIn.ChatGpt}} : connectez-vous avec votre compte ChatGPT dans le navigateur.
- {{label:Settings.Coach.SignIn.Grok}} : connectez-vous à Grok à l’aide d’un code d’appareil (non officiel).
- {{label:Settings.Coach.Connections.Add}} : saisissez une adresse de base compatible OpenAI et une clé API facultative. Des préréglages sont disponibles pour OpenAI, Google Gemini, DeepSeek, Qwen, OpenRouter, Ollama et LM Studio.

Les clés et identifiants de session sont enregistrés dans le trousseau de clés du système de votre ordinateur. Dès qu’au moins une connexion est enregistrée, l’Assistant apparaît dans le menu {{label:Menu.Help}} ({{label:Menu.Help.Assistant}}) et dans la barre de navigation ({{label:Navigation.Assistant}}).

Choisissez la connexion, le modèle et le niveau de raisonnement dans [[setting:coach-model]] ({{label:Settings.Coach.Model}}). Le Coach et l’Assistant répondent tous deux avec ce même choix. Le bouton de modèle à côté de {{label:Coach.Send}} dans l’un ou l’autre panneau indique quel modèle répond et modifie ce même choix ; {{label:Coach.NewConversation}} se trouve juste à côté.

Utilisez {{label:Settings.Coach.Connection.Check}} sur une connexion pour la vérifier et lister ses modèles disponibles, ou {{label:Settings.Coach.Connection.Remove}} pour la supprimer.

Pour utiliser le Coach sur l’échiquier d’analyse :
- Ouvrez l’onglet {{label:Board.Tabs.Coach}} (ou appuyez sur le raccourci {{label:Settings.Keybinds.Actions.COACH_TAB}}).
- Le Coach a besoin d’un moteur d’échecs local pour vérifier ses variantes d’analyse. Choisissez le moteur utilisé dans [[setting:coach-engine]] ({{label:Settings.Coach.Engine}}), ou installez un moteur depuis [[page:engines]] ({{label:SideBar.Engines}}).
- Posez des questions sur la position actuelle. Avant le premier message envoyé à une connexion, Studio affiche un avis indiquant ce qui est transmis (la position, le PGN de la partie en cours, l’analyse du moteur, les statistiques de coups de la base de données de référence si elle est sélectionnée, ainsi que les lignes correspondantes du répertoire).
- Les suites de coups dans les réponses du Coach peuvent être survolées ou cliquées pour les prévisualiser sur un mini-échiquier sans modifier la partie. Cliquez sur {{label:Coach.InsertLine}} à côté d’une ligne pour l’insérer comme variante.

Pour utiliser votre Coach personnel :
- Votre Coach personnel connaît votre plan d’entraînement et vos supports, votre carnet, votre journal et vos bilans d’entraînement ainsi que vos parties analysées, et échange avec vous sur votre entraînement, vos parties et vos progrès. Pour votre classement, il prend la partie classée la plus récente de chaque site et de chaque cadence parmi les parties analysées qu’il lit, chacune avec la date de cette partie, si bien qu’un classement ancien apparaît comme ancien. De chaque support d’entraînement, il connaît le titre, le type, le domaine, la note, s’il est terminé et le temps que vous y avez consacré, jamais son emplacement, et il ne peut pas ouvrir le support lui-même.
- Activez-le par connexion IA avec {{label:PersonalCoach.TurnOn}} sur la carte de présentation de [[page:personal-coach]] ({{label:PersonalCoach.Intro.Title}}) ou dans le mode {{label:PersonalCoach.Title}} du panneau latéral. Désactivez-le par connexion sous [[settings-category:coach]] ({{label:Settings.AI}}) → [[setting:coach-personal]] ({{label:Settings.Coach.PersonalCoach}}).
- Avant l’activation, Studio affiche un avis détaillant ce que chaque question envoie au fournisseur de cette connexion : votre question et la conversation en cours ; les notes du Coach ; votre plan d’entraînement ; vos principes prioritaires ; votre journal et vos bilans d’entraînement, avec le support de chaque séance ; vos supports d’entraînement avec leurs notes, leur état (terminé ou non) et le temps consacré à chacun ; les entrées du carnet et notes de partie consultées par le Coach ; un résumé de vos parties analysées avec dates, résultats, noms des adversaires, le classement des deux joueurs et le lieu de la partie (Lichess, Chess.com ou ailleurs), avec votre classement le plus récent par site et par cadence ; ainsi que ce qu’affiche la page ouverte. Studio indique au Coach ce qu’affiche la page ouverte à chaque question.
- Une fois activé, cliquez sur {{label:Navigation.AskCoach}} dans l’en-tête pour ouvrir le panneau latéral en mode {{label:PersonalCoach.Title}} à côté de toute page hors analyse (un sélecteur en haut bascule entre {{label:PersonalCoach.Title}} et {{label:Assistant.Title}}), ou ouvrez [[page:coach]] ({{label:SideBar.Coach}}). Sur un échiquier d’analyse, {{label:Navigation.AskCoach}} ouvre le panneau {{label:Board.Tabs.Coach}} de l’échiquier, qui répond sur la position.
- Le Coach enregistre des notes dans [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) sous {{label:Coach.Notebook.Tab.CoachNotes}}, marquées « {{label:Coach.Notebook.Badge.WrittenByCoach}} ». Cliquez sur {{label:Coach.Notebook.Changes.Action.Undo}} sous une réponse ou dans {{label:Coach.Notebook.Tab.CoachNotes}} pour annuler une modification.
- Il propose seulement des plans d’entraînement à ouvrir avec {{label:PersonalCoach.Proposal.Review}} dans [[page:coach-training]] ({{label:Coach.Section.Training}}) et à enregistrer vous-même. Votre conversation n’est pas conservée après la fermeture de la fenêtre.
