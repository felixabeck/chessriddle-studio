---
id: coach-notebook
title: Coach : votre carnet
summary: Conservez vos principes d'échecs, vos leçons liées à une position, vos notes d'étude et vos notes de partie avec un décompte des erreurs dans Studio, avec sauvegardes quotidiennes et export Markdown.
source: 5194e2f19faa667c
---

Ouvrez [[page:coach]] ({{label:SideBar.Coach}}) et passez à [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) pour rassembler au même endroit vos principes d'échecs, leçons sur position, notes d'étude et notes de partie. Le carnet démarre vide, reste sur cet ordinateur et fonctionne sans connexion IA.

Le carnet comporte quatre onglets avec compteurs :
- {{label:Coach.Notebook.Tab.Principles}} : les règles et habitudes que vous souhaitez appliquer. Mettez jusqu'à cinq principes en priorité avec le bouton cible : un principe en priorité affiche sur sa carte une cible pleine et {{label:Coach.Notebook.Badge.InFocus}}, et la carte reste à sa place. Au chargement de la liste, les principes en priorité viennent en premier. Studio en recommande environ trois ; archiver un principe le retire de la priorité. Un principe indique « respecté dans N sur M parties évaluées » sur les dix dernières notes de partie qui l'évaluent.
- {{label:Coach.Notebook.Tab.Lessons}} : des positions clés avec une suite de coups facultative et des notes. Cliquez sur {{label:Coach.Notebook.Action.OpenInAnalysis}} sur une carte de leçon pour ouvrir cette position et sa variante dans un nouvel onglet d'analyse.
- {{label:Coach.Notebook.Tab.Notes}} : notes d'étude libres, réflexions et rappels.
- {{label:Coach.Notebook.Tab.GameNotes}} : conclusions, enseignements par coup, évaluations de principes et décompte des erreurs sur vos parties.

Cliquez sur {{label:Coach.Notebook.Action.New}} pour créer un principe, une leçon ou une note, ou sur {{label:Coach.Notebook.Action.Edit}} sur une carte pour la modifier :
- Ajoutez un libellé de groupe facultatif pour classer les cartes sous des titres de groupe, les entrées sans groupe apparaissant en premier. Les groupes existants sont proposés en suggestion.
- Rédigez vos notes en texte brut avec une mise en forme légère : paragraphes, listes `-` et `1.`, `**gras**`, `*italique*` et code en ligne entre accents graves.
- Utilisez le champ de recherche pour filtrer par titre, notes, groupe ou source.
- Utilisez {{label:Coach.Notebook.Action.Archive}} pour masquer les entrées inactives, activez {{label:Coach.Notebook.ShowArchived}} pour les afficher et cliquez sur {{label:Coach.Notebook.Action.Restore}} pour les rétablir. {{label:Coach.Notebook.Action.Delete}} demande confirmation une fois et supprime définitivement.

Pour enregistrer une position directement depuis un échiquier d'analyse, ouvrez {{label:Board.Action.More}} dans la barre supérieure et choisissez {{label:Board.Action.SavePositionToNotebook}}. Studio préremplit la position sélectionnée, l'orientation de l'échiquier, jusqu'à dix coups suivants et une source issue des en-têtes de la partie sans modifier celle-ci.

Avec une connexion d’IA, une leçon peut prendre sa position dans une image, par exemple une capture d’écran d’un livre ou d’un cours en ligne :
- Dans la boîte de dialogue de la leçon, cliquez sur {{label:Coach.Notebook.Picture.Paste}} (ou appuyez sur Ctrl/Cmd+V hors d’un champ de texte) ou sur {{label:Coach.Notebook.Picture.Choose}} pour choisir un fichier JPEG, PNG ou WebP. L’image apparaît dans la boîte de dialogue et, dès qu’une position est lue, le petit échiquier apparaît à côté.
- Cliquez sur le bouton qui nomme votre connexion pour lire la position. Avant que la première image parte vers une connexion, Studio demande une fois ({{label:Coach.Notebook.Picture.Notice.Title}}).
- La position apparaît dans {{label:Coach.Notebook.Dialog.PositionLabel}}, et {{label:Common.Undo}} rétablit ce que contenait le champ auparavant. Corrigez dans ce champ une pièce mal lue ; {{label:Coach.Notebook.Dialog.SideToMove}}, que possède chaque leçon, indique qui a le trait.
- Studio n’enregistre jamais l’image : elle disparaît quand vous la retirez, choisissez un autre type ou fermez la boîte de dialogue.

Avec une connexion d’IA, vous pouvez faire entrer dans le carnet les notes que vous tenez ailleurs, comme un document d’entraînement :
- Ouvrez le menu {{label:Coach.Notebook.Menu.Label}} et choisissez {{label:Coach.Notebook.Menu.Import}}. Choisissez un document Word (.docx), un fichier texte (.txt) ou un fichier Markdown (.md), ou collez du texte. Les fichiers PDF ne peuvent pas être importés ; une image d’un document devient le mot `[picture]`, et l’image elle-même n’est pas envoyée.
- La boîte de dialogue indique la taille du texte et en combien de parties il est lu. Rien n’est envoyé avant que vous cliquiez sur le bouton qui nomme votre connexion ; le texte part alors vers ce fournisseur, partie par partie. Le Coach personnel doit être activé pour cette connexion.
- Le modèle range vos notes en principes, leçons et notes avec vos propres mots, et propose un plan d’entraînement quand les notes décrivent votre façon de vous entraîner. Il n’ajoute aucun conseil de son cru. Une leçon importée commence sans position.
- Studio marque ensuite les propositions déjà présentes dans votre carnet et les copies suivantes d’une proposition qui apparaît deux fois dans le texte ; celles-ci sont désactivées au départ, et la première copie reste activée, sauf si elle est déjà dans votre carnet. Le modèle marque aussi les propositions qui disent la même chose ou se contredisent, avec sa raison. Cliquez sur {{label:Coach.Import.SkipCompare}} pour ouvrir l’examen sans les marques du modèle.
- Dans l’examen, activez ou désactivez chaque proposition, et cliquez sur {{label:Coach.Import.Review.Edit}} pour changer son titre, ses notes, son groupe ou son type. Examinez un plan proposé avec {{label:PersonalCoach.Proposal.Review}}, et voyez sous {{label:Coach.Import.Review.NotImported}} ce qui a été laissé de côté.
- {{label:Coach.Import.Save.Button}} enregistre d’un coup toutes les propositions activées comme vos propres entrées, avec une source qui nomme l’importation, le fichier (ou le texte collé) et la date. Rien n’est enregistré avant, et fermer l’examen demande une confirmation.

Rédigez une note de partie depuis un échiquier d'analyse sans modifier la partie :
- Ouvrez {{label:Board.Action.More}} et choisissez {{label:Board.Action.GameNote}} pour écrire ou modifier la note de la partie ouverte.
- Cliquez sur {{label:Board.Analysis.Report.Note}} sur un moment clé du panneau {{label:Board.Analysis.Report}} pour ajouter un enseignement prérempli pour ce coup.
- Faites un clic droit sur un coup de la ligne principale et choisissez {{label:Coach.Notebook.GameNote.AddTakeaway}} pour ajouter un enseignement sur ce coup. Les coups de variante n'ont pas cette option.
- Rédigez un {{label:Coach.Notebook.GameNote.ConclusionLabel}}, ajoutez des {{label:Coach.Notebook.GameNote.TakeawaysLabel}} pour des coups de la ligne principale ou l'ensemble de la partie avec un type d'erreur, et notez vos principes en priorité à la main comme {{label:Coach.Notebook.GameNote.Kept}}, {{label:Coach.Notebook.GameNote.Broken}} ou {{label:Coach.Notebook.GameNote.NotRated}}.
- Studio démarre avec quatre types d'erreurs par défaut dans votre langue d'interface : {{label:Coach.Notebook.GameNote.DefaultCategory.OwnCandidateMissed}}, {{label:Coach.Notebook.GameNote.DefaultCategory.OpponentCandidateMissed}}, {{label:Coach.Notebook.GameNote.DefaultCategory.CalculationError}} et {{label:Coach.Notebook.GameNote.DefaultCategory.EvaluationError}}. Choisissez {{label:Coach.Notebook.GameNote.ManageCategories}} dans la fenêtre de note ou à côté du décompte pour ajouter, renommer, réordonner ou supprimer des catégories ; le renommage conserve tous les compteurs, tandis que la suppression conserve le texte de l'enseignement et efface sa catégorie.
- Une note de partie est liée aux coups de la partie, et non à un fichier ou à un emplacement de base de données. Deux parties ayant les mêmes coups partagent une seule note. Si vous modifiez les coups d'une partie par la suite, la partie modifiée repart sans note et l'ancienne note reste dans {{label:Coach.Notebook.Tab.GameNotes}}.

Avec une connexion IA, les parties que vous avez commentées vous-même peuvent devenir des notes de partie sans les réécrire :
- Dans l'onglet {{label:Coach.Notebook.Tab.GameNotes}}, cliquez sur {{label:Coach.GameImport.Entry}} et choisissez une source de vos parties dans {{label:Coach.Section.MyGames}}. Le Coach personnel doit être activé pour la connexion.
- Studio parcourt les 2 000 parties les plus récentes de cette source sur cet ordinateur. Il ne lit une partie que si elle est la vôtre et contient au moins 40 caractères de vos propres commentaires. Une partie qui a déjà une note de partie est laissée de côté ; de deux parties aux mêmes coups, seule la plus récente est lue. Si la partie entière est trop longue pour être envoyée, sa ligne principale part avec tous ses commentaires mais sans les variantes ; une partie dont la ligne principale est trop longue avec ses commentaires est laissée de côté plutôt qu'envoyée sans eux. La boîte de dialogue indique combien de parties ont été parcourues et pourquoi des parties ont été laissées de côté.
- Rien n'est envoyé avant que vous cliquiez sur le bouton qui nomme votre connexion. Ensuite, chaque partie part vers ce fournisseur avec ses coups, ses en-têtes et vos commentaires, une partie à la fois, au plus 200 parties par passage. Cliquez sur {{label:Coach.GameImport.Stop}} pour arrêter ; les parties lues jusque-là restent dans la relecture.
- Le modèle n'utilise que ce que vous avez écrit dans vos commentaires. Il rédige une conclusion et des enseignements avec vos propres mots et n'ajoute ni évaluation ni conseil de son cru. Un enseignement ne reçoit l'un de vos types d'erreur que lorsque votre commentaire l'indique clairement. Les anciennes parties ne reçoivent pas d'évaluation de principes.
- Dans {{label:Coach.GameImport.Review.Title}}, activez ou désactivez chaque note proposée et modifiez sa conclusion et ses enseignements. Les listes en dessous montrent quelles parties ne contenaient rien à noter et lesquelles n'ont pas pu être lues.
- Le bouton d'enregistrement enregistre d'un coup toutes les notes activées. Rien n'est enregistré avant, une note de partie existante n'est jamais écrasée, et fermer la relecture demande une confirmation. Le passage suivant reprend avec les parties qui n'ont pas encore de note de partie.

Utilisez l'onglet {{label:Coach.Notebook.Tab.GameNotes}} pour relire vos notes et repérer des tendances :
- Recherchez par noms de joueurs, conclusion et texte des enseignements, modifiez ou supprimez des notes, ou affichez la position d'un enseignement sur un petit échiquier.
- Cliquez sur {{label:Common.OpenGame}} pour ouvrir une copie des coups enregistrés dans un nouvel onglet d'analyse (et non votre propre partie annotée). Cliquez sur {{label:Coach.Notebook.Action.OpenInAnalysis}} sur un enseignement pour ouvrir cette copie directement à son coup.
- {{label:Coach.Notebook.Tally.Title}} compte les enseignements par catégorie sur {{label:Coach.Notebook.Tally.WindowLast10}}, {{label:Coach.Notebook.Tally.WindowLast30}} ou {{label:Coach.Notebook.Tally.WindowAll}} notes de partie et trace des barres à côté des nombres.

Ouvrez le menu {{label:Coach.Notebook.Menu.Label}} pour exporter ou vérifier les sauvegardes :
- Choisissez {{label:Coach.Notebook.Menu.Export}} pour enregistrer un document Markdown contenant toutes les entrées actives, une annexe des entrées archivées et vos notes de partie.
- Studio crée automatiquement une sauvegarde quotidienne avant votre première modification du jour et conserve les sept plus récentes. Avant la mise à niveau du format du carnet pour les notes de partie, Studio conserve également une sauvegarde séparée (`notebook-before-v2.db3`) dans le dossier des sauvegardes. Le menu indique la date de la dernière sauvegarde.
- Si le fichier du carnet est endommagé, Studio le laisse intact et propose deux actions de récupération : restaurer la sauvegarde valide la plus récente ou choisir {{label:Coach.Notebook.Recovery.StartEmpty}}. Les deux actions conservent le fichier endommagé dans une copie séparée.
