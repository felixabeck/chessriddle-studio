---
id: coach
title: Coach : vos parties et tendances
summary: Analysez automatiquement vos propres parties en arrière-plan avec votre moteur local, suivez vos tendances transversales et affichez les bilans enregistrés sans relancer d'analyse.
source: 28b33f6cbfabfda6
---

Ouvrez [[page:coach]] ({{label:SideBar.Coach}}) depuis le lien épinglé dans l’en-tête pour analyser vos propres parties et suivre des tendances sur l’ensemble. L’analyse s’exécute localement avec votre propre moteur d’échecs, et vos parties et analyses restent sur cet ordinateur. Depuis la page Coach, quelque chose part vers un fournisseur d’IA uniquement quand vous l’utilisez avec une connexion d’IA : les questions à votre Coach personnel, et une image d’échiquier dont vous lisez la position d’une leçon dans le carnet. Les notes que vous importez dans le carnet sont aussi envoyées, partie par partie, dès que vous lancez la lecture. Les parties que vous lisez en notes de partie sont envoyées aussi, chacune avec vos commentaires, une partie à la fois. Une image d’un document importé est envoyée lorsque vous demandez la lecture de sa position. Lorsqu’une question a besoin d’un fichier que vous avez joint à un support d’entraînement, le Coach personnel en lit des parties, et ces parties vont au fournisseur avec le nom du fichier. Lorsque vous demandez des leçons à partir de ses diagrammes, les images que lit le Coach y vont aussi. Lors d'un import de notes, les titres et les débuts des principes, leçons et notes déjà présents dans votre carnet sont envoyés avec elles, pour repérer les doublons.

Dans une fenêtre plus petite, {{label:Coach.Section.MyGames}} comporte trois onglets : {{label:Coach.Insights.Title}}, {{label:Coach.Games.Title}} et {{label:Coach.Games.SetupTab}}. Une fenêtre large affiche tout côte à côte.

Sous {{label:Coach.YourGames.Title}}, Studio associe vos comptes Lichess, Chess.com ou alias connectés dans [[page:accounts]] aux noms de joueur ajoutés via {{label:Coach.YourGames.AddName}}. Les collections et bases de données de compte sont incluses automatiquement ; toute autre collection ou base de données de votre bibliothèque peut être activée ou désactivée comme source. Une partie est reconnue comme la vôtre lorsqu'un seul des deux joueurs correspond à l'un de vos noms, et les parties non reconnues affichent une invite pour ajouter un nom.

Sous {{label:Coach.Status.Title}}, l'analyse en arrière-plan est activée par défaut et traite une partie à la fois tant que Studio est ouvert :
- Choisissez un moteur local dans [[page:engines]] ({{label:SideBar.Engines}}) s'il n'y en a pas encore d'installé.
- L'analyse en arrière-plan se met automatiquement en pause pendant que vous lancez un rapport manuel. Vous pouvez aussi utiliser {{label:Coach.Status.Pause}} et {{label:Coach.Status.Resume}} à tout moment.
- Désactivez l'analyse automatique avec [[setting:background-review-enabled]] ({{label:Settings.BackgroundReview.Enabled}}), ici ou dans [[settings-category:analysis]].
- Par défaut, Studio analyse les parties des 12 derniers mois, de la plus récente à la plus ancienne. Activez [[setting:background-review-include-older]] ({{label:Settings.BackgroundReview.IncludeOlder}}) pour inclure également les parties plus anciennes.
- [[setting:background-review-strength]] fixe la durée de calcul du moteur pour chaque position : {{label:Settings.BackgroundReview.Strength.Quick}} ou {{label:Settings.BackgroundReview.Strength.Own}}, avec la limite choisie en dernier pour un rapport. Le réglage vaut pour les parties analysées ensuite ; une analyse plus forte prend plus de temps.

Le Coach peut vérifier votre répertoire avec ChessDB, une base publique de positions évaluées. Demandez-le-lui en précisant quel répertoire vérifier et à partir de quelle perte un coup compte pour vous. Studio interroge alors ChessDB en arrière-plan sur chaque position où c'est à vous de jouer, environ une par seconde. La première fois, il vous montre ce qui est envoyé, et rien n'est envoyé avant votre accord. Une ligne dans le panneau du Coach et sur cette page montre où en est la vérification, avec {{label:Coach.Status.Pause}} et {{label:Common.Stop}}. Demandez ensuite au Coach ce qu'il a trouvé : il nomme les coups avec des liens vers les positions et peut faire examiner les cas sérieux par votre moteur. Dites-lui quels coups vous jouez volontairement : ils ne reviennent que si leur évaluation se dégrade nettement.

Sous {{label:Coach.Insights.Title}}, filtrez par fenêtre (30 dernières parties, 100 dernières parties ou 12 derniers mois), cadence et couleur pour consulter :
- La précision globale et la précision par phase de jeu (ouverture, milieu de jeu, finale).
- Les erreurs par partie selon leur type et la phase.
- La proportion de parties avec pendule, de parties en zeitnot et d'erreurs commises en zeitnot.
- La fréquence à laquelle vous avez quitté votre répertoire en premier et vos points de sortie les plus courants. Cliquez sur un point de sortie pour afficher cette position dans votre répertoire ou ouvrir l'une des parties qui en sont sorties à cet endroit. L'échiquier montre la position avant le coup qui en sort.

Il faut au moins 5 parties analysées correspondantes pour afficher les chiffres, et l'évolution par rapport à la fenêtre précédente apparaît dès que les deux fenêtres comptent assez de parties. Les classements Elo, taux de victoire et résultats des parties ne sont pas affichés dans les tendances.

Sous {{label:Coach.Games.Title}}, Studio affiche jusqu'à 50 de vos parties analysées les plus récentes. Cliquez sur une ligne pour ouvrir la partie sur l'échiquier d'analyse avec l'onglet {{label:Board.Analysis.Report}} au premier plan.

Lorsque vous ouvrez une partie dont les coups correspondent à un bilan enregistré, le bilan s'ouvre de lui-même, sans relancer le moteur : {{label:Board.Analysis.Report}} l'affiche, et ses évaluations et signes de coups figurent dans la notation selon votre choix dans [[setting:review-marks]]. Il est seulement affiché, jamais enregistré dans la partie, et vos propres signes restent.
