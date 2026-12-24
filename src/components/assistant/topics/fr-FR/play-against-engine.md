---
id: play-against-engine
title: Jouer contre un moteur
summary: Configurez une partie contre un moteur local ou un autre joueur humain, réglez les cadences et livres d’ouvertures et jouez depuis n’importe quelle position.
source: 99ededc7612811bf
---

Pour démarrer une partie, ouvrez [[page:new-tab]] et cliquez sur {{label:Home.Card.PlayChess.Button}}. Vous pouvez aussi jouer à partir de n’importe quelle position sur un échiquier d’analyse en cliquant sur {{label:Board.Action.PlayFromHere}} dans la barre supérieure de l’échiquier ou en faisant un clic droit sur un coup dans la notation.

Avant de lancer la partie :
- Pour chaque camp, choisissez {{label:Board.Opponent.Human}} (avec un nom) ou {{label:Common.Engine}} (sélectionnez un moteur installé depuis [[page:engines]] et ajustez ses options UCI pour cette partie).
- Cliquez sur {{label:Board.Action.ChangeColors}} pour inverser les Blancs et les Noirs.
- Sous {{label:Board.Opponent.TimeSettings}}, un camp humain choisit {{label:GoMode.Time}} (avec {{label:GoMode.Time}} et {{label:Board.Opponent.Increment}}) ou {{label:Board.Opponent.Unlimited}}. Un camp moteur choisit {{label:Board.Opponent.PerMove}} : il réfléchit un temps fixe à chaque coup (3 secondes si vous ne le changez pas, ou à la place une profondeur ou un nombre de nœuds), ou {{label:Board.Opponent.Clock}} : il joue alors à la pendule comme un humain. Quand les deux camps jouent à la pendule, {{label:Board.Opponent.SameTimeControl}} garde leurs temps identiques : modifier le temps d'un camp modifie aussi celui de l'autre. L'option n'apparaît pas quand un moteur joue en {{label:Board.Opponent.PerMove}}, car ce moteur garde son propre temps.
- Pour un camp moteur, {{label:Board.Opponent.Strength}} propose {{label:Board.Opponent.FullStrength}} ou {{label:Board.Opponent.LimitedStrength}}. Avec {{label:Board.Opponent.LimitedStrength}}, un curseur règle le classement auquel joue le moteur, par exemple environ 1500 Elo. Cela n'apparaît que pour les moteurs qui permettent de limiter leur force, comme Stockfish. Les threads CPU et la taille du hash du moteur se trouvent sous {{label:Board.Opponent.AdvancedSettings}}. Maia n'a pas de pleine force : son curseur règle le classement Lichess de l'humain qu'il imite.
- Cochez éventuellement {{label:Board.Opponent.EnableOpeningBook}}, choisissez un {{label:Board.Opponent.OpeningBookFile}} et définissez {{label:Board.Opponent.OpeningBookMaxPlies}}. Un livre PGN ou EPD donne à la partie un début aléatoire ; il n’est pas utilisé si vous partez de votre propre position ou de vos propres coups.
- Utilisez {{label:Board.Action.EditPosition}} dans le menu {{label:Board.Action.More}} de la barre supérieure de l’échiquier (ou appuyez sur `E`) avant de commencer si vous souhaitez jouer à partir d’une position personnalisée.
- Cliquez sur {{label:Board.Opponent.StartGame}} pour commencer.

Pendant une partie :
- Les coups anticipés (premoves) sont activés lorsque vous jouez en tant qu’humain contre un moteur.
- Utilisez {{label:Board.Action.TakeBack}} dans la barre supérieure de l’échiquier pour annuler votre dernier coup.
- Cliquez sur {{label:Board.Opponent.Resign}} (ou {{label:Board.Opponent.Abort}} dans un match moteur contre moteur) pour mettre fin à la partie.
- Cliquez sur {{label:Board.Analysis.Analyze}} à tout moment pour passer l’onglet en mode analyse, ou sur {{label:Board.Analysis.Logs}} pour consulter les journaux du moteur.
- Une fois la partie terminée, cliquez sur {{label:Home.NewGame}} pour configurer une nouvelle partie.

Pour copier la partie au format PGN, choisissez {{label:Board.Action.CopyPgn}} dans le menu {{label:Board.Action.More}} (`Ctrl/Cmd+K`). Avant ou après une partie, {{label:Board.Action.PasteGame}} (`Ctrl/Cmd+V` lorsque l’échiquier a le focus) ouvre le PGN ou le FEN du presse-papiers dans un nouvel onglet d’analyse. Cette action n’est pas disponible pendant une partie en cours.
