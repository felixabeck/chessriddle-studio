---
id: chessbase-import
title: Importer des bases de données ChessBase
summary: Importez une base ou une archive ChessBase directement dans une base de données Studio.
source: 82575b7dc213ad38
---

ChessRiddle Studio importe directement les bases de données ChessBase (`.cbh`, `.2cbh`) et les archives ChessBase (`.cbv`, `.cbz`). Les variantes, les commentaires dans toutes les langues, les symboles, les flèches et cases colorées, les évaluations du moteur et les annotations de temps sont importés.

Pour importer depuis ChessBase :
1. Ouvrez [[page:library]], cliquez sur {{label:Library.AddDatabase}} et passez à l’onglet {{label:Common.Local}}.
2. Choisissez le fichier `.cbh` ou `.2cbh` de la base, ou une archive `.cbv` ou `.cbz`. Vous pouvez aussi déposer le fichier sur la fenêtre.
3. Donnez un {{label:Common.Name}} à la base. Pour une archive `.cbz`, saisissez aussi le {{label:Databases.Add.ArchivePassword}}.
4. Cliquez sur {{label:Databases.Add.Convert}}.

Studio lit une copie temporaire de la base et ne modifie jamais vos fichiers ChessBase. Une grande base comme la Mega Database prend du temps et demande de l’espace disque libre pour cette copie.

Studio ne peut pas importer les bases `.cbone` ou `.cbf`. Enregistrez-les comme base `.cbh` dans ChessBase, ou exportez-les en PGN, et importez ce fichier. Si vous en choisissez une, Studio ouvre la boîte de dialogue {{label:ChessBaseGuide.Title}}.

La base importée apparaît dans [[page:library]], où vous pouvez explorer ses parties, joueurs et tournois ou la définir comme votre {{label:Databases.Settings.ReferenceDatabase}}. Pour utiliser vos parties ailleurs, exportez la base en PGN.

Les livres d’ouvertures (`.ctg`) ne sont pas importés ; Studio les lit là où ils se trouvent et ne les modifie jamais. Ajoutez-en un à l’explorateur d’ouvertures de l’échiquier avec {{label:Board.Database.AddBook}}, ou choisissez-le comme {{label:Board.Opponent.OpeningBookFile}} pour jouer contre un moteur. Gardez les fichiers `.ctg`, `.cto` et `.ctb` du livre dans un même dossier.
