---
id: settings
title: Aperçu des paramètres
summary: Trouver et rechercher les paramètres dans Échiquier, Analyse et notation, Entraînement du répertoire, IA, Général, Son, Raccourcis, Fichiers et dossiers, et Avancé.
source: 302a9abd213fd561
---

Ouvrez [[page:settings]] ({{label:SideBar.Settings}}) depuis le menu de l’application (ou appuyez sur Cmd+, sous macOS). Utilisez la barre {{label:Common.Search}} en haut de [[page:settings]] pour filtrer tous les paramètres par titre, description, groupe ou mot-clé, et appuyez sur Échap pour vider la recherche.

Les paramètres sont organisés en deux groupes de barre latérale, Échecs et App :

Échecs :
- [[settings-category:board]] ({{label:Settings.Board}}) : apparence de l’échiquier et façon de déplacer les pièces, dont [[setting:board-image]], [[setting:board-wood-texture]], [[setting:piece-set]], [[setting:piece-size]], [[setting:coordinates]], [[setting:board-border]], [[setting:board-border-color]], [[setting:animation-speed]], [[setting:piece-dest]], [[setting:move-highlight]], [[setting:move-highlight-color]], [[setting:move-highlight-opacity]], [[setting:move-method]], [[setting:text-input]], [[setting:auto-promote]], [[setting:flip-board-after-move]], [[setting:arrows]], [[setting:variation-arrows]], [[setting:snap-arrows]], [[setting:consecutive-arrows]] et [[setting:erase-drawables]].
- [[settings-category:analysis]] ({{label:Settings.Analysis}}) : notation, navigation, disposition des panneaux et enregistrement automatique via [[setting:move-notation]], [[setting:material-display]], [[setting:scroll-moves]], [[setting:choose-variation]], [[setting:preview-board]], [[setting:hide-preview-moves]], [[setting:default-panel-tab]], [[setting:default-repertoire-panel-tab]], [[setting:engine-start]], [[setting:board-layout]] et [[setting:auto-save]]. Elle contient aussi les réglages de l’analyse des parties : [[setting:review-marks]], [[setting:review-lines]], [[setting:background-review-enabled]], [[setting:background-review-include-older]] et [[setting:background-review-strength]].
- [[settings-category:repertoire]] ({{label:Settings.Repertoire}}) : seuil de couverture du répertoire et planification de l’entraînement via [[setting:repertoire-depth]], [[setting:practice-grading]] et [[setting:practice-new-per-session]].
- [[settings-category:coach]] ({{label:Settings.AI}}) : gérer les connexions IA du Coach, choisir le modèle de ses réponses dans [[setting:coach-model]], et choisir le moteur local du Coach dans [[setting:coach-engine]]. Ses réglages vocaux sont [[setting:coach-read-aloud]], [[setting:coach-voice]], [[setting:coach-voice-speed]] et [[setting:coach-voice-downloads]].

App :
- [[settings-category:general]] ({{label:Settings.General}}) : langue, thème, taille de police et préférences de saisie via [[setting:language]], [[setting:theme]], [[setting:font-size]], {{label:Settings.Appearance.TitleBar}} (sous Windows et Linux) et [[setting:spell-check]].
- [[settings-category:sound]] ({{label:Settings.Sound}}) : volume audio des coups et pack sonore via [[setting:volume]] et [[setting:sound-collection]].
- [[settings-category:keybinds]] ({{label:Settings.Keybinds}}) : personnaliser les raccourcis clavier, les réinitialiser avec {{label:Common.Reset}}, et consulter les modificateurs de souris de {{label:Settings.Drawing}}.
- [[settings-category:directories]] ({{label:Settings.Directories}}) : configurer les dossiers de stockage via [[setting:files-directory]], [[setting:databases-directory]], [[setting:engines-directory]] et [[setting:puzzles-directory]]. Sous [[setting:version-history]], vous pouvez voir l’espace occupé par les versions enregistrées, restaurer ou supprimer les versions de fichiers qui n’existent plus, ou supprimer toutes les versions.
- [[settings-category:advanced]] ({{label:Settings.Advanced}}) : outils de maintenance dont [[setting:restore-open-tabs]], [[setting:reload]], [[setting:clear-saved-data]] et [[setting:open-logs]].
