---
id: puzzles
title: Puzzles et entraînement tactique
summary: Résolvez des exercices tactiques avec l’entraînement en ligne ChessRiddle ou avec des bases de problèmes hors ligne.
source: 2d4ef8ea80d2d71b
---

Pour commencer à résoudre des problèmes, ouvrez [[page:new-tab]] et cliquez sur {{label:Home.Card.Puzzle.Title}}.

Lorsque l’entraînement ChessRiddle est disponible, vous pouvez basculer entre {{label:Puzzle.Source.ChessRiddle}} et {{label:Puzzle.Source.Offline}} à l’aide du sélecteur de source en haut du panneau de problèmes (ou cliquer sur {{label:Puzzle.Source.UseOffline}} pour accéder directement aux problèmes hors ligne). Le sélecteur propose aussi {{label:Puzzle.Source.Lessons}} et s'affiche même quand l'entraînement ChessRiddle n'est pas disponible.

**{{label:Puzzle.Source.ChessRiddle}}** nécessite un compte ChessRiddle connecté (vous pouvez vous connecter directement depuis le panneau de problèmes ou sur [[page:accounts]]) :
- Choisissez {{label:Training.Tactics}}, {{label:Training.Positional}}, {{label:Training.Mixed}} ou {{label:Training.Mistakes}} dans le menu des modes. Un puzzle positionnel se résout en exactement un coup.
- En {{label:Training.Mixed}}, décidez d'abord si le puzzle est tactique ou positionnel. Une mauvaise réponse rend la tentative incorrecte. {{label:Training.Settings.PositionalPercentage}} dans les réglages fixe la part de puzzles positionnels.
- Trois modes entraînent à voir l’échiquier de tête. Ce qu’il vous faut se trouve dans le panneau sous la colonne d’entraînement, où le moteur apparaît après la validation.
  - {{label:Training.PreMoves}} : le panneau énumère les derniers coups joués, mais l’échiquier montre encore la position d’avant. Résolvez la position à laquelle ils mènent.
  - {{label:Training.Pieceless}} : l’échiquier est vide et le panneau énumère les pièces. {{label:Training.ShowPieces}} les fait apparaître.
  - {{label:Training.OpeningBlunder}} : un coup de la liste {{label:Training.OpeningMoves}} était une erreur de votre adversaire. Sélectionnez-le, puis entrez la réfutation. Avec {{label:Training.ShowOpeningMoves}}, l’échiquier suit la liste. Avec {{label:Training.Opening.All}}, au-dessus de la liste, vous pouvez travailler une seule ouverture ou variante.
  - Avec {{label:Training.Voice.TurnOn}}, dans l’en-tête du panneau, une voix lit les coups ou les pièces. La touche `Espace` la lance et la met en pause. Tant que vous n’avez pas entré de coup, les flèches parcourent la liste.
  - Afficher les pièces ou les coups, ou demander un indice, rend la tentative non classée.
- Dans {{label:Training.Evaluation.Mode}}, vous ne jouez aucun coup. Estimez l’évaluation du moteur de -5 à +5 avec la barre à côté de l’échiquier ou le nombre du panneau. Plus est meilleur pour les blancs. Votre estimation peut s’écarter de 40 % de la valeur réelle, et toujours de 0,7 pion. {{label:Training.Settings.ShowMoves}} n’a ici aucun effet sur le classement.
- Dans {{label:Training.Conversion.Mode}}, vous êtes clairement mieux, dans {{label:Training.Resistance.Mode}}, vous êtes moins bien. Trouvez le coup le plus fort. Les deux demandent exactement un coup, qui peut être jusqu’à 1 pion moins bon que le meilleur, et comptent pour votre classement positionnel.
- Après un exercice positionnel, ou {{label:Training.Evaluation.Mode}}, {{label:Training.Conversion.Mode}} ou {{label:Training.Resistance.Mode}}, {{label:Training.Explanation.Title}} vous dit avec des mots pourquoi la solution fonctionne, si chessriddle.com a un texte. Cliquez sur le coup à côté pour le voir sur l’échiquier. Après un puzzle tactique, l’explication n’apparaît que si votre premier coup était faux ou si vous avez choisi {{label:Training.ShowSolution}} sans jouer de coup.
- Jouez les coups pour les deux camps sur l’échiquier, puis validez votre suite.
- Avec une connexion IA, {{label:Training.CoachFeedback}} permet au Coach d'examiner les puzzles de votre série en cours. Il voit chaque variante que vous avez soumise et pourquoi un puzzle a échoué. Après chaque puzzle, vous pouvez lui écrire une courte note : {{label:Training.Note.Title}} après un puzzle raté, {{label:Training.Note.Add}} après un puzzle résolu, ou appuyez sur `N`. Avec {{label:Training.Settings.AskNote}} dans les paramètres, la note s'ouvre d'elle-même quand vous continuez après un puzzle raté ; {{label:TrainingRun.Skip}} continue sans note. Enregistrer une note ne lance pas le Coach. Le Coach peut aussi écrire, modifier ou supprimer une telle note quand vous le lui demandez. Quand vous le voulez, demandez-lui de revoir votre entraînement d'une semaine ou de toute autre période : il reçoit vos résultats à côté de ceux de la période précédente, toutes vos notes et les puzzles ratés. Avec votre compte ChessRiddle connecté, les puzzles résolus sur chessriddle.com, dans l'application ou dans Studio sur un autre ordinateur en font aussi partie. Les duels classés comptent aussi, les arènes terminées sont présentées à part, et Riddle Streak et les duels non classés n'en font pas partie. Quand le Coach cite un de vos puzzles, cliquez sur son numéro pour l'ouvrir sur un échiquier d'analyse.
- Cliquez sur {{label:Training.Settings.Title}} pour choisir {{label:Training.Settings.Difficulty}}, {{label:Training.Settings.Motif}}, {{label:Training.Settings.ShowSolutionLength}}, {{label:Training.Settings.ShowTimer}} et {{label:Training.Settings.TimerMode}}.
- Cliquez sur {{label:Training.Shortcuts.Title}} (ou appuyez sur `?`) pour afficher les raccourcis clavier d’entraînement.

**{{label:Puzzle.Source.Offline}}** utilise des bases de problèmes locales stockées dans [[setting:puzzles-directory]] :
- Ouvrez le menu déroulant des bases et choisissez {{label:Common.AddNew}} pour télécharger une base de problèmes depuis le catalogue, ou cliquez sur {{label:Puzzle.ChooseLocalFolder}} pour choisir un dossier local.
- Cliquez sur {{label:SideBar.Settings}} (l’icône d’engrenage) pour définir {{label:Puzzle.RatingRange}}, filtrer par {{label:Puzzle.Theme}} et activer ou désactiver {{label:Puzzle.Progressive}}, {{label:Puzzle.HideRating}}, {{label:Puzzle.JumpToNextPuzzleImmediately}} et {{label:Puzzle.TrackPuzzleTime}}.
- {{label:Training.ReplyLabel}} ({{label:Training.Reply.Instant}}, {{label:Training.Reply.Normal}} ou {{label:Training.Reply.Slow}}) définit combien de temps Studio attend après votre coup avant de jouer la réponse de l’adversaire. C’est le même réglage que dans l’onglet des finales.
- Supprimez la base de problèmes sélectionnée avec {{label:Puzzle.DeleteDatabase}}.
- Avec une connexion IA, votre Coach personnel peut lire le premier résultat de chaque puzzle : les coups joués, un indice ou la solution affichée, et le temps.

**{{label:Puzzle.Source.Lessons}}** entraîne comme des fiches les leçons de votre carnet qui ont une position :
- L'échiquier montre seulement la position et le camp au trait ; le titre de la leçon reste caché jusqu'à ce que vous la révéliez.
- Réfléchissez à la position, puis jouez un coup. L'échiquier est ensuite verrouillé jusqu'à ce que vous cliquiez sur {{label:LessonTraining.Reveal}}. Une leçon sans suite de coups passe directement à {{label:LessonTraining.Reveal}}.
- Après la révélation, vous voyez le titre, votre note et la suite enregistrée, avec votre propre coup en variante, et si votre coup était celui de la leçon. L'échiquier est de nouveau libre et le moteur démarre.
- Notez-vous avec {{label:Board.Practice.Again}}, {{label:Board.Practice.Hard}}, {{label:Board.Practice.Good}} ou {{label:Board.Practice.Easy}}, ou appuyez sur 1 à 4. Les leçons que vous connaissez reviennent moins souvent ; une leçon notée {{label:Board.Practice.Again}} revient plus tard dans la même séance.
- Choisissez en haut {{label:LessonTraining.AllGroups}} ou un groupe de vos leçons.
