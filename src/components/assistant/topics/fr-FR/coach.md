---
id: coach
title: Coach : vos parties et tendances
summary: Analysez automatiquement vos propres parties en arrière-plan avec votre moteur local, suivez vos tendances transversales et affichez les bilans enregistrés sans relancer d'analyse.
source: 895353619e48ecbb
---

Ouvrez [[page:coach]] ({{label:SideBar.Coach}}) depuis le lien épinglé dans l'en-tête ou depuis le menu de l'application pour passer en revue vos propres parties et repérer des tendances d'une partie à l'autre. Tout s'exécute localement avec votre propre moteur d'échecs et reste sur cet ordinateur : rien n'est envoyé à un fournisseur d'IA ni à un serveur en ligne.

Sous {{label:Coach.YourGames.Title}}, Studio associe vos comptes Lichess, Chess.com ou alias connectés dans [[page:accounts]] aux noms de joueur ajoutés via {{label:Coach.YourGames.AddName}}. Les collections et bases de données de compte sont incluses automatiquement ; toute autre collection ou base de données de votre bibliothèque peut être activée ou désactivée comme source. Une partie est reconnue comme la vôtre lorsqu'un seul des deux joueurs correspond à l'un de vos noms, et les parties non reconnues affichent une invite pour ajouter un nom.

Sous {{label:Coach.Status.Title}}, l'analyse en arrière-plan est activée par défaut et traite une partie à la fois tant que Studio est ouvert :
- Choisissez un moteur local dans [[page:engines]] ({{label:SideBar.Engines}}) s'il n'y en a pas encore d'installé.
- L'analyse en arrière-plan se met automatiquement en pause pendant que vous lancez un rapport manuel. Vous pouvez aussi utiliser {{label:Coach.Status.Pause}} et {{label:Coach.Status.Resume}} à tout moment.
- Désactivez l'analyse automatique avec [[setting:background-review-enabled]] ({{label:Settings.BackgroundReview.Enabled}}), ici ou dans [[settings-category:analysis]].
- Par défaut, Studio analyse les parties des 12 derniers mois, de la plus récente à la plus ancienne. Activez [[setting:background-review-include-older]] ({{label:Settings.BackgroundReview.IncludeOlder}}) pour inclure également les parties plus anciennes.

Sous {{label:Coach.Insights.Title}}, filtrez par fenêtre (30 dernières parties, 100 dernières parties ou 12 derniers mois), cadence et couleur pour consulter :
- La précision globale et la précision par phase de jeu (ouverture, milieu de jeu, finale).
- Les erreurs par partie selon leur type et la phase.
- La proportion de parties avec pendule, de parties en zeitnot et d'erreurs commises en zeitnot.
- La fréquence à laquelle vous avez quitté votre répertoire en premier et vos points de sortie les plus courants.

Il faut au moins 5 parties analysées correspondantes pour afficher les chiffres, et l'évolution par rapport à la fenêtre précédente apparaît dès que les deux fenêtres comptent assez de parties. Les classements Elo, taux de victoire et résultats des parties ne sont pas affichés dans les tendances.

Sous {{label:Coach.Games.Title}}, Studio affiche jusqu'à 50 de vos parties analysées les plus récentes. Cliquez sur une ligne pour ouvrir la partie sur l'échiquier d'analyse avec l'onglet {{label:Board.Analysis.Report}} au premier plan.

Lorsque vous ouvrez une partie dont les coups correspondent à un bilan enregistré, {{label:Board.Analysis.Report}} propose un bouton « Afficher l’analyse du … » à côté de {{label:Board.Analysis.GenerateReport}} afin d'afficher immédiatement le bilan sans relancer le moteur. L'application d'un bilan enregistré écrit les signes de coups selon votre choix dans [[setting:review-marks]], comme un nouveau rapport, et peut être annulée.
