---
id: library-and-files
title: Fichiers et Bibliothèque
summary: Configurez un dossier de travail, créez et organisez des fichiers PGN, ouvrez et enregistrez des parties et gérez la corbeille.
source: 562e4aeca7da4565
---

[[page:library]] ({{label:SideBar.Library}}) rassemble les fichiers PGN de votre espace de travail (parties, répertoires, tournois, problèmes et autres fichiers) ainsi que vos bases de parties.

Avant de créer des fichiers, choisissez un dossier de travail. Si aucun dossier n’est encore défini, cliquez sur {{label:Files.ChooseFolder}} sur [[page:library]], ou configurez [[setting:files-directory]] ({{label:Settings.Directories.Files}}) dans [[settings-category:directories]].

Sur [[page:library]] :
- Cliquez sur {{label:Files.CreateFile}} pour créer un nouveau fichier PGN ou sur {{label:Library.NewFolder}} -> {{label:Library.NewFolder.InFiles}} pour organiser vos fichiers en sous-dossiers.
- Utilisez le champ {{label:Common.Search}} et le menu {{label:Files.FileType}} pour filtrer par type de fichier ou par {{label:Library.GamesDatabase}}.
- Sélectionnez un fichier pour prévisualiser ses parties (l’aperçu peut masquer les coups avec le bouton œil, [[setting:hide-preview-moves]]), l’ouvrir sur l’échiquier d’analyse ou utiliser {{label:Board.Action.More}} (⋯) -> {{label:Files.Rename}}, {{label:Files.Move}} et {{label:Common.Delete}}.
- {{label:Board.Action.More}} (⋯) -> {{label:Databases.Settings.ExportPGN}} dans l’aperçu d’un fichier enregistre une copie identique du fichier, par exemple un répertoire avec toutes ses variantes, à l’emplacement de votre choix.
- Pour les parties téléchargées depuis vos comptes et les autres fichiers PGN avec un index de recherche, {{label:Collections.SearchGames}} affiche les mêmes parties dans la vue de base de données, avec des filtres et des statistiques sur les joueurs et les ouvertures. Un double-clic sur un tel fichier dans la liste ouvre la même vue. Le fichier PGN reste l’original : les modifications que vous y faites y sont enregistrées.
- Faites glisser un fichier PGN ou une seule partie sur une base de données pour les y copier. Déposez des fichiers PGN depuis le gestionnaire de fichiers sur une base de données pour les importer, ou ailleurs pour les ouvrir dans des onglets d’échiquier.
- {{label:Library.NewFolder}} -> {{label:Library.NewFolder.InDatabases}} crée un dossier pour vos bases de données. Faites-y glisser des bases de données et des dossiers, ou utilisez {{label:Files.Move}}. Ces dossiers sont de vrais dossiers dans votre dossier de bases de données. Les nouveaux téléchargements de vos propres parties en ligne vont dans {{label:Library.Folders.OnlineGames}}, les parties d’un adversaire dans {{label:Library.Folders.Opponents}} ; vous pouvez les déplacer où vous voulez.

Lorsque vous modifiez un fichier sur l’échiquier d’analyse :
- Enregistrez vos modifications via le bouton d’enregistrement de la barre supérieure de l’échiquier (affiché lorsque l’enregistrement automatique est désactivé, indisponible ou a échoué), {{label:Menu.File}} -> {{label:Common.Save}}, ou le raccourci {{label:Settings.Keybinds.Actions.SAVE_FILE}}.
- Activez [[setting:auto-save]] ({{label:Settings.AutoSave}}) pour enregistrer automatiquement les modifications des fichiers ouverts.
- Utilisez {{label:Menu.File}} -> {{label:Board.Database.Save}} (ou {{label:Board.Action.More}} -> {{label:Board.Database.Save}} dans la barre supérieure de l’échiquier) pour enregistrer la partie en cours dans un autre fichier de la bibliothèque ou une base de données.

Déplacer un fichier vers {{label:Files.Trash}} ne le supprime pas définitivement tout de suite. Vous pouvez cliquer immédiatement sur {{label:Common.Undo}} dans la notification, ou faire défiler jusqu’à la section {{label:Files.Trash}} dans [[page:library]] pour {{label:Files.Restore}} un fichier, utiliser {{label:Files.DeletePermanently}} ou {{label:Files.EmptyTrash}}.

Lorsque votre compte ChessRiddle est connecté, cliquez sur {{label:Library.Sync.Action}} sur [[page:library]] pour synchroniser les fichiers PGN et bases de données de parties sélectionnés avec votre bibliothèque privée sur ChessRiddle (jusqu’à 100 fichiers, 5 Mo, 40 000 coups et 5 000 parties par fichier). Les modifications, renommages, désélections et suppressions sont mis à jour automatiquement ; les historiques de parties téléchargés restent en local. La désactivation de la synchronisation vous permet de conserver ou de supprimer les fichiers synchronisés sur ChessRiddle. Pour utiliser tes fichiers sur un autre ordinateur, connecte-toi avec le même compte et active la synchronisation ; les fichiers de tes autres appareils apparaissent dans la fenêtre de synchronisation, et {{label:Library.Sync.Remote.Get}} les télécharge. Ensuite, les modifications faites sur un appareil arrivent sur les autres, et Studio vérifie ChessRiddle chaque minute. Si un fichier a été modifié sur deux appareils, ou si votre appareil et ChessRiddle ont des fichiers du même nom mais au contenu différent, Studio demande quelle version garder : {{label:Library.Sync.Conflict.UseWebsite}}, {{label:Library.Sync.Conflict.KeepMine}} ou {{label:Library.Sync.Conflict.KeepBoth}}. Si tu choisis un autre dossier de bases de données et que des bases synchronisées n’y sont pas, leur synchronisation est mise en pause et Studio demande que faire de leurs copies sur ChessRiddle : {{label:Library.Sync.DatabaseFolder.Keep}} ou {{label:Library.Sync.DatabaseFolder.Remove}}. Le site web reste en lecture seule.
