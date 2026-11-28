---
id: coach-notebook
title: Coach : votre carnet
summary: Conservez vos principes d'échecs, vos leçons liées à une position et vos notes d'étude dans Studio, avec sauvegardes quotidiennes et export Markdown.
source: 6a6c0ad25072eb30
---

Ouvrez [[page:coach]] ({{label:SideBar.Coach}}) et passez à [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) pour rassembler au même endroit vos principes d'échecs, leçons sur position et notes d'étude. Le carnet démarre vide, reste sur cet ordinateur et fonctionne sans connexion IA.

Le carnet comporte trois onglets avec compteurs :
- {{label:Coach.Notebook.Tab.Principles}} : les règles et habitudes que vous souhaitez appliquer. Mettez jusqu'à cinq principes en priorité pour qu'ils s'affichent en premier sous {{label:Coach.Notebook.Focus.Heading}}. Studio en recommande environ trois ; archiver un principe le retire de la priorité.
- {{label:Coach.Notebook.Tab.Lessons}} : des positions clés avec une suite de coups facultative et des notes. Cliquez sur {{label:Coach.Notebook.Action.OpenInAnalysis}} sur une carte de leçon pour ouvrir cette position et sa variante dans un nouvel onglet d'analyse.
- {{label:Coach.Notebook.Tab.Notes}} : notes d'étude libres, réflexions et rappels.

Cliquez sur {{label:Coach.Notebook.Action.New}} pour créer une entrée, ou sur {{label:Coach.Notebook.Action.Edit}} sur une carte pour la modifier :
- Ajoutez un libellé de groupe facultatif pour classer les cartes sous des titres de groupe, les entrées sans groupe apparaissant en premier. Les groupes existants sont proposés en suggestion.
- Rédigez vos notes en texte brut avec une mise en forme légère : paragraphes, listes `-` et `1.`, `**gras**`, `*italique*` et code en ligne entre accents graves.
- Utilisez le champ de recherche pour filtrer par titre, notes, groupe ou source.
- Utilisez {{label:Coach.Notebook.Action.Archive}} pour masquer les entrées inactives, activez {{label:Coach.Notebook.ShowArchived}} pour les afficher et cliquez sur {{label:Coach.Notebook.Action.Restore}} pour les rétablir. {{label:Coach.Notebook.Action.Delete}} demande confirmation une fois et supprime définitivement.

Pour enregistrer une position directement depuis un échiquier d'analyse, ouvrez {{label:Board.Action.More}} dans la barre supérieure et choisissez {{label:Board.Action.SavePositionToNotebook}}. Studio préremplit la position sélectionnée, l'orientation de l'échiquier, jusqu'à dix coups suivants et une source issue des en-têtes de la partie sans modifier celle-ci.

Ouvrez le menu {{label:Coach.Notebook.Menu.Label}} pour exporter ou vérifier les sauvegardes :
- Choisissez {{label:Coach.Notebook.Menu.Export}} pour enregistrer un document Markdown contenant toutes les entrées actives et une annexe des entrées archivées.
- Studio crée automatiquement une sauvegarde quotidienne avant votre première modification du jour et conserve les sept plus récentes. Le menu indique la date de la dernière sauvegarde.
- Si le fichier du carnet est endommagé, Studio le laisse intact et propose deux actions de récupération : restaurer la sauvegarde valide la plus récente ou choisir {{label:Coach.Notebook.Recovery.StartEmpty}}. Les deux actions conservent le fichier endommagé dans une copie séparée.
