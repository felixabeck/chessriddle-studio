---
id: online-accounts
title: Comptes en ligne et préparation contre un adversaire
summary: Ajoutez des comptes Lichess et Chess.com, téléchargez vos parties et associez des comptes en ligne aux joueurs d’une base de données pour étudier les ouvertures d’un adversaire.
source: c1c1f3821a5679bc
---

Gérez vos comptes Lichess et Chess.com sur [[page:accounts]] ({{label:SideBar.Accounts}}).

Pour ajouter un compte :
1. Cliquez sur {{label:Home.Accounts.Add}} sur [[page:accounts]].
2. Saisissez ou sélectionnez éventuellement un {{label:Home.Accounts.PlayerName}} pour regrouper plusieurs comptes sous un même profil de joueur.
3. Choisissez Lichess ou Chess.com sous {{label:Home.Accounts.Website}} et saisissez le {{label:Home.Accounts.Username}}.
4. Pour Lichess, cochez éventuellement {{label:Home.Accounts.LoginWithBrowser}} afin de vous connecter par OAuth. La connexion débloque des téléchargements de parties plus rapides ainsi que les explorateurs d’ouvertures en ligne Lichess sur l’échiquier d’analyse.
5. Cliquez sur {{label:Common.Add}}.

Sur chaque carte de compte de [[page:accounts]] :
- Cliquez sur {{label:Home.Accounts.UpdateStats}} pour actualiser vos classements et statistiques.
- Cliquez sur le bouton de téléchargement pour télécharger vos parties dans une base de données locale (les téléchargements suivants ne récupèrent que les nouvelles parties depuis le dernier téléchargement).
- Après le premier téléchargement, Studio récupère lui-même vos nouvelles parties : au démarrage, lorsque vous revenez à sa fenêtre et toutes les demi-heures tant qu’il est ouvert.
- Sous Linux et macOS, vos parties téléchargées sont conservées dans un fichier PGN que le premier téléchargement crée dans le dossier {{label:Library.Folders.OnlineGames}} de [[page:library]].
- Cliquez sur {{label:Home.Accounts.RemoveAccount}} pour supprimer le compte.
- Une fois les parties téléchargées, la partie droite de [[page:accounts]] affiche vos statistiques personnelles ({{label:Home.Personal.Overview}}, {{label:Home.Personal.Ratings}} et {{label:Home.Personal.Openings}}).

Pour étudier les ouvertures en ligne d’un adversaire depuis une base de données :
1. Ouvrez une base de données dans [[page:library]] et passez à l’onglet {{label:Databases.Card.Players}}.
2. Sélectionnez un joueur pour ouvrir sa fiche.
3. Cliquez sur {{label:Databases.Opponent.AddShort}} à côté du nom du joueur pour associer un ou plusieurs noms d’utilisateur Lichess ou Chess.com à ce joueur.
4. Cliquez sur {{label:Databases.Opponent.Manage}} pour filtrer par {{label:Databases.OpeningTree.Since}} et {{label:Databases.Opponent.TimeControls}}, ou pour utiliser {{label:Databases.Opponent.RemoveGames}} ou {{label:Databases.Opponent.Unlink}}.
5. Cliquez sur {{label:Databases.Opponent.Download}} (ou {{label:Databases.Opponent.Update}}) pour récupérer ses parties en ligne.
6. Cliquez sur {{label:Databases.OpeningTree.Prepare}} depuis les onglets de la fiche du joueur ({{label:Home.Personal.Preparation}} ou {{label:Home.Personal.Openings}}) pour ouvrir un échiquier d’analyse avec les parties de l’adversaire épinglées dans l’explorateur ; ouvrez d’abord {{label:Home.Personal.Openings}} pour parcourir son arbre d’ouvertures de tournoi et en ligne, filtrer par couleur et {{label:Databases.OpeningTree.Since}}, et choisir une ligne précise.
