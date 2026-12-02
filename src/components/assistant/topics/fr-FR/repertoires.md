---
id: repertoires
title: Répertoires d’ouvertures
summary: Créez un répertoire, gérez-le en fichiers ou en un seul arbre, importez et ajoutez des lignes, nommez des positions pour travailler une partie, bâtissez votre couverture face à une base de référence, entraînez-vous par répétition espacée, gardez plusieurs de vos propres réponses dans une même position et suivez variantes ouvertes, transpositions et coups à vérifier.
source: 9f6c355cc196d048
---

Les répertoires sont des fichiers PGN de type Répertoire qui ajoutent l’onglet {{label:Board.Tabs.Practice}} sur l’échiquier d’analyse.

Pour créer un répertoire, ouvrez [[page:new-tab]] et cliquez sur {{label:Home.Card.NewRepertoire.Title}} (ou créez un fichier de répertoire dans [[page:library]]). Saisissez un {{label:Common.Name}}, choisissez {{label:Common.WHITE}} ou {{label:Common.BLACK}}, sélectionnez ou collez éventuellement un PGN sous {{label:Home.Card.NewRepertoire.FromPgn}}, puis cliquez sur {{label:Common.Create}}. Vous pouvez aussi importer un PGN depuis {{label:Home.Card.ImportGame.Title}} en cochant {{label:Import.SaveToCollection}} avec le type {{label:Files.FileType.Repertoire}}.

Construisez votre répertoire dans {{label:Board.Tabs.Practice}} -> {{label:Board.Practice.Build}} :
- Cliquez sur {{label:Board.Practice.Build.ImportPgn}} pour fusionner un fichier PGN ou des parties collées dans le répertoire ouvert (fonctionne avec ou sans base de référence).
- Définissez une {{label:Databases.Settings.ReferenceDatabase}} dans [[page:library]] afin que l’outil affiche les fréquences de coups et la couverture.
- Sur un répertoire vide, vous pouvez partir de l’un des modèles intégrés de {{label:Board.Practice.Build.Presets}} ou jouer des coups sur l’échiquier.
- Définissez la position de départ de votre répertoire avec {{label:Board.Practice.Build.SetAsStart}} (ou faites un clic droit sur un coup dans la notation et choisissez {{label:Menu.MarkAsStart}}). L’entraînement ne couvre alors que les lignes situées sous cette position. Un répertoire tenu en un seul arbre ne demande pas de départ : il contient tout votre répertoire, et {{label:Board.Practice.Build.TrainPart}} en entraîne plutôt une partie.
- Cliquez sur des coups dans {{label:Board.Practice.Build.OpponentMoves}} ou {{label:Board.Practice.Build.YourResponse}} pour ajouter ou suivre des lignes. Utilisez {{label:Board.Practice.Build.NextGap}} et {{label:Board.Practice.Build.BiggestGap}} pour sauter aux réponses adverses non couvertes dépassant le nombre minimal de parties défini dans [[setting:repertoire-depth]].

Entraînez votre répertoire dans {{label:Board.Tabs.Practice}} -> {{label:Board.Practice.Train}} :
- Cliquez sur {{label:Board.Practice.StartPractice}} pour réviser les positions à revoir et nouvelles par répétition espacée, ou sur {{label:Board.Practice.PracticeFullRepertoire}} pour réviser chaque position du répertoire.
- Jouez votre coup préparé sur l’échiquier. Si vous bloquez après un mauvais coup, cliquez sur {{label:Board.Practice.ShowMove}}.
- Consultez toutes les cartes avec {{label:Board.Practice.ShowAll}}, l’historique avec {{label:Board.Practice.ShowLogs}} ou réinitialisez la progression avec {{label:Common.Reset}}.
- Les répertoires contenant des cartes à réviser apparaissent aussi sous {{label:Home.Library.Due}} sur [[page:new-tab]].
- Configurez la notation de répétition espacée et le plafond de nouvelles cartes dans [[settings-category:repertoire]] ([[setting:practice-grading]], [[setting:practice-new-per-session]]).

Dans la notation sur l’échiquier d’analyse :
- Une ligne secondaire d’un seul coup est encadrée en pointillés en tant que {{label:Notation.OpenVariation}} afin de repérer les branches inachevées. Appuyez sur le raccourci {{label:Settings.Keybinds.Actions.NEXT_OPEN_VARIATION}} pour passer à la suivante.
- Lorsqu’une position apparaît dans une autre branche du même répertoire, une icône {{label:Notation.Transposition}} s’affiche à côté du coup ; cliquez dessus pour sauter à l’autre branche.
- Lorsqu’un PGN importé contient une réponse différente pour votre camp, le coup importé est ajouté en variante et signalé comme {{label:Notation.ReviewMove}}. Gardez-le (voir ci-dessous) ou faites un clic droit sur le coup et choisissez {{label:Menu.MarkAsReviewed}} pour effacer le marqueur.

Plusieurs réponses de votre part :
- Un répertoire contient souvent plus d’une réponse de votre camp dans une position, par exemple deux réponses préparées afin que vos adversaires ne puissent pas se préparer contre une seule. C’est normal. L’entraînement demande le coup principal (le premier) et accepte aussi chaque coup que vous gardez à côté.
- La ligne de statistiques de l’arbre indique combien de positions contiennent plusieurs de vos réponses, et combien de ces réponses l’entraînement n’accepte pas encore. Cliquez sur ce nombre pour passer au coup suivant de ce type. Lorsque le curseur est dessus, {{label:TreeStats.KeepThisMove}} le garde ; « Tout garder » garde chacun de ces coups dans la partie affichée (celle affichée avec {{label:Notation.Focus.ShowLinesFromHere}}, sinon tout le répertoire), en une seule étape annulable.
- Vous pouvez aussi faire un clic droit sur une réponse et choisir {{label:Notation.KeepBoth}} ; {{label:Notation.StopKeepingBoth}} annule ce choix.
- Une réponse que vous avez marquée comme erreur (?, ?? ou ?!) est une ligne « pourquoi pas ce coup » : elle n’est jamais comptée ici et jamais gardée pour vous.
- L’entraînement interroge une position là où elle apparaît en premier dans le répertoire. Une réponse qui ne figure qu’à un endroit où la même position revient après d’autres coups n’est pas comptée, car l’entraînement n’interroge jamais à cet endroit.

Un répertoire en un seul arbre :
- Un répertoire peut être tenu de deux façons : sous forme de fichiers à chapitres (une partie par chapitre) ou sous forme d’un seul arbre dans un unique fichier qui regroupe chaque ligne, commentaire et marque. Les deux fonctionnent à l’identique sur l’échiquier : l’entraînement, la couverture, la préparation d’adversaires et Coach les lisent de la même manière.
- Pour faire un seul arbre à partir de vos fichiers, ouvrez [[page:library]], sélectionnez le dossier qui les contient (ou ne sélectionnez rien, pour les fichiers situés dans la Bibliothèque elle-même) et cliquez sur {{label:Repertoire.Combine.Action}}. Cochez les fichiers, donnez un nom et une couleur au nouveau répertoire, puis cliquez sur {{label:Repertoire.Combine.Submit}}.
- La combinaison crée un nouveau fichier. Vos fichiers d’origine ne sont ni modifiés, ni déplacés, ni supprimés, et les deux formes coexistent.
- Rien ne les maintient synchronisés : une modification dans le répertoire combiné n’atteint pas les fichiers, et une modification dans un fichier n’atteint pas le répertoire combiné. Un répertoire combiné ne peut pas être redécoupé en fichiers.
- L’arbre part de la position initiale. Les chapitres de l’autre couleur sont ignorés ; un chapitre commençant depuis une autre position est rattaché là où cette position apparaît, ou signalé comme non placé.
- Les titres des chapitres et noms de fichiers deviennent des noms de position (voir ci-dessous). Un titre de chapitre se place sur le coup où ce chapitre quitte les autres chapitres, une fois pour tous les chapitres portant le même titre. Un nom de fichier se place sur la position que ses chapitres ont en commun, mais jamais sur une position que traversent aussi les chapitres d’un autre fichier, comme 1. e4 ; le texte par lequel commencent tous les noms de fichiers (« Blancs_ ») est omis. Les noms sont une première proposition : renommez-les ou supprimez ceux dont vous ne voulez pas.
- Le commentaire d’un chapitre avant son premier coup va sur la position nommée d’après ce chapitre, et non au début de tout l’arbre.
- La progression d’entraînement est reprise : chaque position garde l’échéancier de la copie que vous avez révisée le plus récemment. L’historique des révisions n’est pas copié. Tant que les anciens fichiers existent encore, l’entraînement et la préparation comptent ces positions deux fois, jusqu’à ce que vous supprimiez les anciens fichiers vous-même.
- Lorsque deux fichiers jouent des réponses différentes de votre camp dans une même position, les deux restent, et la réponse qu’un fichier entraînait est gardée, si bien que l’entraînement accepte chacune d’elles comme avant. Une réponse qui n’était qu’une ligne secondaire dans son fichier reste une ligne secondaire, telle quelle. La combinaison ne marque rien à revoir.
- Un rapport final indique les chapitres combinés, les lignes, les réponses gardées, les positions avec plusieurs réponses, les noms créés, les chapitres ignorés ou non placés et la progression reprise.
- Un répertoire tenu en un seul arbre n’accepte pas de seconde partie : son échiquier ne propose pas {{label:Board.Action.AddGame}}, et {{label:Databases.NewGame}} ou {{label:Board.Database.Save}} dans son fichier est refusé. Dans [[page:library]], sa carte liste ses positions nommées ; cliquez sur l’une d’elles pour ouvrir l’arbre à cet endroit.

Pour ajouter des lignes à un répertoire depuis n’importe quel échiquier d’analyse, choisissez {{label:Repertoire.AddLines.Action}} dans le menu {{label:Board.Action.More}} de l’échiquier. Choisissez le répertoire et, pour un répertoire à chapitres, le chapitre. Les coups, commentaires et marques de l’échiquier sont fusionnés dedans, et une réponse de votre camp qui diffère de celle du répertoire est marquée à revoir, car vous n’avez pas encore indiqué qu’elle y a sa place ; gardez-la avec {{label:TreeStats.KeepThisMove}} ou {{label:Notation.KeepBoth}}. Rien n’est écrit tant qu’un onglet ouvert de cette partie du répertoire comporte des modifications non enregistrées ou un conflit, lorsque la position de départ de l’échiquier n’apparaît pas dans le répertoire ou lorsqu’il n’y a rien de nouveau ; si le répertoire change pendant l’ajout des lignes, rien n’est écrit et vous pouvez réessayer. Un onglet ouvert du répertoire sans modifications non enregistrées affiche les nouvelles lignes de lui-même.

Positions nommées et une partie de l’arbre :
- Faites un clic droit sur un coup dans la notation et choisissez {{label:Notation.Name.NamePosition}} pour nommer la position qu’il atteint, par exemple « Najdorf ». {{label:Notation.Name.Rename}} et {{label:Notation.Name.Remove}} modifient ou suppriment un nom.
- {{label:Board.Tabs.Practice}} -> {{label:Board.Practice.Build}} liste les {{label:Board.Practice.Build.NamedPositions}} dans l’ordre de l’arbre avec leurs lignes et leurs cartes à réviser, et la liste des coups affiche une colonne {{label:Board.Practice.Build.Lines}}. Cliquez sur une position nommée pour y aller et n’afficher que cette partie ; {{label:Board.Practice.Build.TrainPart}} dans son menu entraîne uniquement cette partie.
- Faites un clic droit sur un coup et choisissez {{label:Notation.Focus.ShowLinesFromHere}} pour n’afficher que la partie située dessous : les coups qui y mènent apparaissent sur une ligne simple avec leurs commentaires, suivis de tout ce qui se trouve en dessous. {{label:Notation.Focus.ShowWhole}} dans l’en-tête de la notation réaffiche tout l’arbre.
- Quand plus de 400 coups sont affichés, une position nommée s’ouvre repliée, sur une seule ligne avec son nom et le nombre de lignes ; cliquez sur la ligne pour la déplier.
- Tant qu’une seule partie est affichée, {{label:Board.Practice.Train}} compte et entraîne uniquement les cartes de cette partie.

Limites d’un grand arbre :
- La synchronisation de la Bibliothèque envoie un répertoire combiné comme n’importe quel autre fichier. Le site accepte au maximum 20 000 coups par partie, 40 variantes imbriquées et 5 Mo par fichier, et n’affiche ni noms de position ni pliage.
- Coach lit au maximum environ 8 Ko du répertoire sous la position sur laquelle vous l’interrogez. Près du début d’un grand arbre, cela ne représente qu’une partie, et Coach en est informé.
- Un arbre ouvert est aussi conservé dans le stockage de session de l’application. Un arbre approchant les 100 000 coups peut dépasser ce stockage ; l’application avertit alors, et le fichier lui-même reste enregistré.
