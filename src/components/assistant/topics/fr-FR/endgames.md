---
id: endgames
title: Entraînement aux finales
summary: Jouez des finales théoriques contre Studio, qui vérifie chaque coup avec les tables de finales.
source: 5dccc0c9b8c936f4
---

Pour vous entraîner aux finales, ouvrez [[page:new-tab]] et cliquez sur {{label:Home.Card.Endgames.Title}}. Studio embarque les tables de finales de toutes les finales sauf une, donc l’onglet fonctionne hors ligne ; les tables de {{label:Endgames.Family.RookPawnRook}} se téléchargent une seule fois.

Choisissez ce que vous voulez travailler dans le panneau de droite :
- {{label:Endgames.FamilyLabel}} : {{label:Endgames.Family.KingPawnKing}}, {{label:Endgames.Family.QueenPawn}}, {{label:Endgames.Family.RookPawn}}, {{label:Endgames.Family.BishopKnightMate}}, {{label:Endgames.Family.QueenRook}} ou {{label:Endgames.Family.RookPawnRook}}.
- {{label:Endgames.RoleLabel}} : en tant qu’{{label:Endgames.Attacker}}, vous recevez une position gagnante et devez la gagner ; en tant que {{label:Endgames.Defender}}, vous recevez une position nulle avec un pion ou une pièce de moins et devez tenir la nulle. {{label:Endgames.Family.BishopKnightMate}} et {{label:Endgames.Family.QueenRook}} n’ont pas de rôle de défenseur.
- {{label:Endgames.LevelLabel}} : {{label:Endgames.Level.Easy}}, {{label:Endgames.Level.Medium}}, {{label:Endgames.Level.Hard}} ou {{label:Endgames.Level.Any}}. Les positions plus difficiles ont plus de moments où un seul coup garde le résultat, et plus de coups qui le gâchent. Un pion qui court simplement à la promotion n’apparaît qu’au niveau le plus facile.
- {{label:Endgames.ColourLabel}} : {{label:Endgames.White}}, {{label:Endgames.Black}} ou {{label:Endgames.Random}}. Cela décide seulement du camp que vous jouez.
- {{label:Training.ReplyLabel}} : {{label:Training.Reply.Instant}}, {{label:Training.Reply.Normal}} ou {{label:Training.Reply.Slow}}. Ce choix fixe combien de temps Studio attend après votre coup avant de répondre.

Si vous changez un choix avant votre premier coup, ou quand une position est terminée, une position correspondante démarre aussitôt. Si vous avez déjà joué dans la position, Studio demande d’abord : {{label:Endgames.NewPosition}} en démarre une correspondante, et {{label:Endgames.KeepPlaying}} garde la position sur l’échiquier. Vos nouveaux choix valent alors pour la position suivante.

La première fois que vous choisissez {{label:Endgames.Family.RookPawnRook}}, une carte pour ses tables de finales (33 Mo) prend la place de {{label:Endgames.NewPosition}}. Cliquez sur {{label:Common.Install}} : une fois le téléchargement terminé, la première position démarre, et les sessions suivantes fonctionnent hors ligne. Dans {{label:Endgames.TechniqueLabel}}, choisissez {{label:Endgames.Technique.Lucena}} en attaque, et {{label:Endgames.Technique.Philidor}}, {{label:Endgames.Technique.Vancura}} ou {{label:Endgames.Technique.ShortSide}} en défense.

Cliquez sur {{label:Endgames.NewPosition}} et jouez votre coup sur l’échiquier. Studio répond avec la défense la plus tenace ou l’attaque la plus exigeante. En attaquant, Studio continue de chercher le gain : il évite les échanges et les répétitions tant qu’il le peut.

Si un coup gâche le résultat, la partie s’arrête aussitôt et Studio vous dit pourquoi. Vous choisissez alors :
- {{label:Endgames.TakeBack}} : le coup disparaît et vous en essayez un autre.
- {{label:Endgames.ShowMove}} : le coup disparaît et une flèche montre un bon coup. La position compte alors comme non résolue.
- {{label:Endgames.NewPosition}} : vous quittez cette position.

Une position est résolue quand le résultat est assuré : pour l’attaquant au mat ou quand le matériel change et que le gain reste ; pour le défenseur à une nulle réglementaire, quand le matériel change et que la nulle reste, quand Studio n’a plus aucun moyen de vous mettre à l’épreuve, ou après que vous l’avez tenue pendant 40 coups. Cliquez sur {{label:Endgames.NextPosition}} pour la suivante, ou sur {{label:Endgames.Analyse}} pour ouvrir les coups sur un échiquier d’analyse.

Les compteurs en haut montrent les résultats de cette session : {{label:Endgames.Results.FirstTry}}, {{label:Endgames.Results.WithTakeBacks}} et {{label:Endgames.Results.NotSolved}}.

Avec une connexion IA, votre Coach personnel peut lire comment s'est passée chaque position : les coups joués, les coups repris et un coup montré.
