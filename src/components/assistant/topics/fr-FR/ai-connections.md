---
id: ai-connections
title: Coach et connexions IA
summary: Connectez un fournisseur d’IA ou un modèle local pour activer le Coach.
source: 20317703c58b4ebd
---

Les connexions IA alimentent le Coach, sur chaque page et à l’échiquier. Interrogez-le sur vos échecs ou sur le fonctionnement de Studio. Gérez vos connexions dans [[settings-category:coach]] ({{label:Settings.AI}}).

Une connexion peut aussi lire la position d’une leçon à partir d’une image dans [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) : seule l’image est envoyée, après un avis qui demande une fois par connexion.

Pour ajouter une connexion, choisissez l’une de ces options dans [[settings-category:coach]] :
- {{label:Settings.Coach.SignIn.ChatGpt}} : connectez-vous avec votre compte ChatGPT dans le navigateur. Cela nécessite un abonnement ChatGPT Plus ou Pro : ChatGPT ne laisse pas les autres applications utiliser un compte gratuit.
- {{label:Settings.Coach.SignIn.Grok}} : connectez-vous à Grok à l’aide d’un code d’appareil (non officiel).
- {{label:Settings.Coach.Connections.Add}} : saisissez une adresse de base compatible OpenAI et une clé API facultative. Des préréglages sont disponibles pour OpenAI, Google Gemini, DeepSeek, Qwen, OpenRouter, Ollama et LM Studio. Le Coach envoie plus de 20 000 tokens avec chaque question, avant même vos propres mots. Un modèle local dans Ollama ou LM Studio a donc besoin d'une longueur de contexte d'au moins 64 000 tokens, à régler dans ce programme. En dessous, les questions échouent ou le modèle n'en voit jamais une partie.

Les clés et identifiants de session sont enregistrés dans le trousseau de clés du système de votre ordinateur. Dès qu’au moins une connexion est enregistrée, le Coach apparaît dans le menu {{label:Menu.Help}} ({{label:Navigation.AskCoach}}) et dans la barre de navigation ({{label:Navigation.AskCoach}}).

Choisissez la connexion, le modèle et le niveau de raisonnement dans [[setting:coach-model]] ({{label:Settings.Coach.Model}}). Le Coach répond avec ce choix. Le bouton de modèle à côté de {{label:Coach.Send}} indique quel modèle répond et modifie ce même choix ; {{label:Coach.NewConversation}} se trouve juste à côté.

Utilisez {{label:Settings.Coach.Connection.Check}} sur une connexion pour la vérifier et lister ses modèles disponibles, ou {{label:Settings.Coach.Connection.Remove}} pour la supprimer.

Pour utiliser le Coach sur l’échiquier d’analyse :
- Ouvrez l’onglet {{label:Board.Tabs.Coach}} (ou appuyez sur le raccourci {{label:Settings.Keybinds.Actions.COACH_TAB}}).
- Le Coach a besoin d’un moteur d’échecs local pour vérifier ses variantes d’analyse. Choisissez le moteur utilisé dans [[setting:coach-engine]] ({{label:Settings.Coach.Engine}}), ou installez un moteur depuis [[page:engines]] ({{label:SideBar.Engines}}).
- Posez des questions sur la position de l’échiquier, sur toute la partie ou sur votre entraînement. Le Coach vérifie la position avec le moteur uniquement quand votre question le demande.
- Les suites de coups dans les réponses du Coach peuvent être survolées ou cliquées pour les prévisualiser sur un mini-échiquier sans modifier la partie. Cliquez sur {{label:Coach.InsertLine}} à côté d’une ligne pour l’insérer comme variante.

Ce que le Coach sait et fait :
- Le Coach connaît votre plan d’entraînement et vos supports, votre carnet, votre journal et vos bilans d’entraînement ainsi que vos parties analysées, et échange avec vous sur votre entraînement, vos parties et vos progrès. Pour votre classement, il prend la partie classée la plus récente de chaque site et de chaque cadence parmi les parties analysées qu’il lit, chacune avec la date de cette partie, si bien qu’un classement ancien apparaît comme ancien. De chaque support d’entraînement, il connaît le titre, le type, le domaine, la note, la source, la série, le statut et le temps que vous y avez consacré, jamais son emplacement, et il ne peut pas ouvrir le support lui-même. Lorsque vous joignez un fichier à un support, le Coach peut le parcourir et lire les parties dont une question a besoin.
- Acceptez l'avis du Coach une fois par connexion IA : la première question envoyée avec une connexion ouvre l'avis, et cliquer sur {{label:PersonalCoach.Notice.Accept}} envoie la question (rien n'est envoyé avant). L'avis indique ce qui est envoyé au fournisseur de cette connexion ; la même liste figure à la fin de cette page. Vous pouvez aussi ouvrir l'avis à l'avance avec {{label:PersonalCoach.ShowNotice}} sur la carte de présentation de [[page:personal-coach]] ({{label:PersonalCoach.Intro.Title}}), ou lorsqu'une boîte d'importation ou une action lancée le propose pour une connexion qui ne l'a pas encore accepté. Pour arrêter le Coach pour une connexion, supprimez la connexion sous [[settings-category:coach]] ({{label:Settings.AI}}). Quand un nouveau texte de l'avis change ce qui est envoyé, le Coach redemande une fois avant votre prochaine question ; la carte d'introduction et le panneau du Coach l'indiquent.
- Cliquez sur {{label:Navigation.AskCoach}} dans l’en-tête pour ouvrir le panneau latéral avec le Coach à côté de toute page hors analyse, ou ouvrez [[page:coach]] ({{label:SideBar.Coach}}). Sur un échiquier d’analyse, {{label:Navigation.AskCoach}} ouvre le panneau {{label:Board.Tabs.Coach}} de l’échiquier. Là, c'est le même Coach avec la même conversation : il voit aussi la partie, vérifie les lignes avec le moteur, et vous pouvez insérer ses lignes comme variantes. Pour vérifier des lignes, il lui faut un moteur. Quand le Coach nomme un coup de la partie, un clic dessus place l'échiquier sur ce coup. Avec {{label:Board.SecondWindow.Move}} en haut du panneau latéral, le Coach passe dans une deuxième fenêtre et y reste pendant que vous changez d’échiquier et de page. Vous pouvez sélectionner et copier les questions et les réponses. La conversation appartient à la fenêtre, pas à la partie. Studio l’enregistre sur cet ordinateur : elle est de nouveau ouverte après un redémarrage. {{label:Coach.Conversations}}, à côté de {{label:Coach.NewConversation}}, liste vos conversations précédentes par jour pour les ouvrir, les renommer ou les supprimer, avec une recherche quand la liste est longue ; une conversation précédente que vous ouvrez lit la partie ouverte à ce moment-là.
- La première fois que vous ouvrez le panneau latéral, tant que le Coach n’a encore aucune note sur vous, une carte propose que le Coach fasse votre connaissance : {{label:PersonalCoach.Setup.Start}} lance quelques questions courtes sur votre objectif, votre temps et votre façon de vous entraîner, que vous pouvez chacune passer, puis le Coach peut vous proposer un plan d’entraînement. {{label:PersonalCoach.Setup.NotNow}} range la carte, et {{label:PersonalCoach.Setup.Button}} lance les questions plus tard.
- Dans [[page:coach]] → {{label:Coach.Section.MyGames}}, {{label:Coach.Insights.AskCoach}} demande au Coach ce qui se répète dans les parties affichées par la section, avec sa période et ses filtres ; le Coach lit alors une ligne par partie, jusqu'à 100. Sur le bilan hebdomadaire le plus récent et sur le bilan mensuel le plus récent dans [[page:coach-training]], {{label:Coach.Training.Review.Discuss}} permet de parler de ce bilan. Les deux n'apparaissent que tant qu'une connexion IA existe.
- Interrogez le Coach sur des parties que vous avez jouées, par exemple vos dernières parties, une partie contre quelqu’un ou une partie dans une ouverture ou d’une certaine période : il les recherche parmi vos parties analysées et lit celles dont la question a besoin, avec vos commentaires, l’analyse et votre note de partie. Pendant qu’il travaille, il indique quand il parcourt vos parties et quelle partie il lit. Seules les parties analysées peuvent être trouvées : celles qui sont assez longues, pas trop longues et dans la période d’analyse. Quand le Coach nomme l’une de vos parties dans une réponse, un bouton à côté ouvre la partie avec son analyse.
- Quand une de vos parties n'a pas encore d'analyse, le Coach peut vous dire pourquoi, et vous pouvez lui demander de la faire analyser : jusqu'à 20 parties à la fois, y compris des parties de plus de 12 mois et quand l'analyse automatique est désactivée. Votre moteur les analyse en arrière-plan sur cet ordinateur, avant toute autre partie. Interrogez de nouveau le Coach plus tard pour parcourir le résultat. Seules les parties que vous avez jouées vous-même peuvent être analysées ainsi.
- Le Coach garde sa mémoire de vous dans [[page:coach]] → {{label:Coach.Section.Profile}} ({{label:Coach.Profile.Title}}) : votre profil et {{label:Coach.Profile.CoachNotesTitle}}, qu’il tient à jour de lui-même et lit à chaque question. Votre parcours aux échecs s’y trouve aussi ; le Coach le lit quand une question en a besoin. Quand vous le lui demandez, ou après en avoir parlé ensemble, le Coach modifie aussi vos propres entrées du carnet, marquées « {{label:Coach.Notebook.Badge.ChangedByCoach}} », et il crée des supports d’entraînement à partir du texte que vous lui envoyez. Cliquez sur {{label:Coach.Notebook.Changes.Action.Undo}} sous une réponse ou sous {{label:Coach.Profile.CoachNotesTitle}} pour annuler une modification. Il écrit aussi seul des notes de parties tant que {{label:Coach.WriteAccess.GameNotes}} est activé sous {{label:Coach.WriteAccess.Title}} dans [[page:coach]] → {{label:Coach.Section.MyGames}} : il complète une note que vous avez écrite et ne remplace votre propre texte qu’avec votre accord. Quand une réponse a fait plusieurs modifications, {{label:Coach.Notebook.Changes.Action.UndoAll}} les annule ensemble.
- Ce que vous pouvez faire à la main, le Coach le fait quand vous le demandez, et votre demande suffit : les principes en focus, les entrées archivées, les types d'erreur, la suppression d'entrées du carnet, l'ouverture d'une partie, d'une page ou d'un entraîneur, le lancement d'une séance d'entraînement et la modification des réglages de Studio que nomme la liste à la fin de cette page. Trois interrupteurs sous {{label:Coach.WriteAccess.Title}} limitent ce qu'il écrit d'autre ; au départ, ils sont tous activés. Tant que {{label:Coach.WriteAccess.GameComments}} est activé, le Coach écrit à votre demande des commentaires, des variantes et des symboles de coup dans vos parties et répertoires enregistrés, modifie les données de vos parties et ajoute des parties, des variantes, des chapitres et des fichiers de répertoire. Il ne supprime des notes de partie que tant que {{label:Coach.WriteAccess.GameNotes}} est activé, et ne modifie ou ne supprime des supports d'entraînement que tant que {{label:Coach.WriteAccess.Training}} est activé. Vous pouvez annuler ses modifications, sauf un nouveau fichier de répertoire, les réglages et les parties qui comptent comme les vôtres, que vous rétablissez vous-même. Il ne supprime jamais de fichiers ni de bases, ne modifie jamais les coups joués, ne dépense pas d'argent et ne modifie pas ses propres connexions et interrupteurs. En dehors de ce qui va au fournisseur de votre connexion IA, il n'envoie des données hors de Studio que dans un cas : quand vous lui demandez de vérifier votre répertoire, Studio en envoie des positions à ChessDB, et rien n'est envoyé avant que vous acceptiez un avis. Il lit vos séances d'entraînement sur le répertoire, dans ChessRiddle Training, sur les puzzles hors ligne, dans l'entraîneur de finales et dans l'entraîneur de coordonnées. Si vous lui dites que des parties sous un autre nom ou dans une autre base de données sont les vôtres, il ajoute le nom ou active la source sous {{label:Coach.YourGames.Title}} dans [[page:coach]] ; vous l'annulez vous-même à cet endroit. Demandez-lui ce que vos livres d'ouvertures ChessBase donnent dans une position : il lit les livres que vous avez ajoutés à l'explorateur d'ouvertures ({{label:Board.Database.OpeningBooks}}) et aucun autre.
- Tant que l’accès en écriture pour {{label:Coach.WriteAccess.Training}} est activé sous {{label:Coach.WriteAccess.Title}}, comme au départ, le Coach enregistre lui-même les plans d’entraînement. S’il est désactivé, il les propose seulement, à ouvrir avec {{label:PersonalCoach.Proposal.Review}} dans [[page:coach-training]] ({{label:Coach.Section.Training}}) et à enregistrer vous-même.
- Cliquez sur le haut-parleur ({{label:CoachVoice.Read}}) sous une réponse pour l’écouter. La première fois, Studio propose de télécharger le programme vocal et une voix pour la langue de la réponse ; toutes les langues n’ont pas encore de voix. [[setting:coach-read-aloud]] ({{label:Settings.Coach.ReadAloud}}) définit quand les réponses sont lues d’elles-mêmes, et [[setting:coach-voice-speed]] ({{label:Settings.Coach.VoiceSpeed}}) à quelle vitesse. La voix fonctionne sur cet ordinateur.
- Cliquez sur le microphone ({{label:CoachVoice.Input.Start}}) à côté du champ de question pour dire votre question, puis cliquez de nouveau ou appuyez sur Entrée pour arrêter. Un enregistrement dure au plus 2 minutes. Studio écrit sur cet ordinateur ce que vous avez dit et le place dans le champ, où vous pouvez le modifier ; rien n’est envoyé avant que vous ne l’envoyiez. L’enregistrement n’est pas conservé.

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
