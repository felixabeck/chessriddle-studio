---
id: chess-books
title: Livres d'échecs (PDF)
summary: Ouvrez un livre d'échecs en PDF à côté de l'échiquier, cliquez sur un diagramme pour placer sa position sur l'échiquier et analysez-la.
source: dcd55e9c0a89c5ae
---

Pour ouvrir un livre d'échecs, choisissez {{label:Menu.File.OpenBook}} dans le menu de l’application ou cliquez sur {{label:Home.Card.OpenBook.Button}} dans [[page:new-tab]], puis choisissez un fichier PDF. Le livre s'ouvre dans un onglet d'analyse : l'échiquier à gauche, les pages dans le panneau {{label:Board.Tabs.Book}} à droite. Studio retient la page où vous étiez, même après un redémarrage.

- {{label:Book.FitPage}} affiche une page entière et la molette tourne les pages. {{label:Book.FitWidth}} affiche toutes les pages en une longue liste. Maintenez Ctrl (Cmd sur Mac) et tournez la molette pour zoomer, ou utilisez les boutons avec la loupe.
- Vos derniers livres figurent dans la liste de [[page:new-tab]] avec la page où vous étiez, aussi sous {{label:Home.Library.Books}}. Cliquez sur l'un d'eux pour reprendre la lecture.
- {{label:Book.Contents.Title}} ouvre le sommaire du livre et {{label:Book.Search.Open}} y trouve un texte, si le PDF les contient. Un livre numérisé ne contient pas de texte à rechercher.
- Studio trouve lui-même les diagrammes de chaque page. Survolez un diagramme pour voir son contour et cliquez dessus.
- Si un diagramme n'a pas de contour, cliquez sur {{label:Book.SelectDiagram}} et tracez un cadre autour.
- Une boîte de dialogue montre la position reconnue. Comparez-la avec le livre, corrigez des cases si besoin, choisissez le camp au trait et cliquez sur {{label:Book.Dialog.Analyse}}. Si le livre montre l'échiquier du côté des Noirs, cliquez d'abord sur {{label:Book.Dialog.TurnBoard}}.
- La position remplace la partie sur l'échiquier de cet onglet. Si cette partie a des modifications non enregistrées, Studio demande d'abord.
- La reconnaissance se fait sur cet ordinateur et ne demande aucune connexion IA. Avec une connexion IA dans [[settings-category:coach]], la boîte de dialogue peut aussi lire le diagramme avec l'IA. Avant la première lecture, Studio indique ce qu'il envoie.
- Avec une connexion IA, {{label:Book.Dialog.AnalyseWithMoves}} lit aussi les coups que le livre donne après le diagramme, sur sa page et, si le texte continue, sur la page suivante. Studio vérifie chaque coup : un coup impossible à jouer termine sa ligne et reste en commentaire « Peu clair dans le livre ». Avant la première lecture, Studio indique ce qu'il envoie.
- Si le fichier du livre a été déplacé ou renommé, le panneau propose {{label:Book.OpenAgain}}.
