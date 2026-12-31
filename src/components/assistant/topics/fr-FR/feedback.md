---
id: feedback
title: Retours, journaux, effacement des données et mises à jour
summary: Envoyez un retour, ouvrez les journaux de l’application, rechargez ou effacez les données enregistrées, consultez la version et installez les mises à jour.
source: d54fc43e08ba6e57
---

Utilisez [[feedback]] ({{label:Menu.Help.SendFeedback}}) pour signaler un bug, proposer une fonctionnalité, envoyer un compliment ou transmettre tout autre retour directement au développeur.

Vous pouvez ouvrir le formulaire de retour à tout moment depuis le bouton {{label:Navigation.Feedback}} dans la barre de navigation ou via {{label:Menu.Help}} -> {{label:Menu.Help.SendFeedback}}.

Dans le formulaire, vous pouvez choisir une catégorie ({{label:Feedback.Type.Bug}}, {{label:Feedback.Type.Suggestion}}, {{label:Feedback.Type.Praise}} ou {{label:Feedback.Type.Other}}), rédiger un message (de 10 à 5 000 caractères), saisir éventuellement une adresse e-mail pour recevoir une réponse et joindre en option une capture d’écran ({{label:Feedback.TakeScreenshot}}) ou une image ({{label:Feedback.ChooseImage}}). La version de l’application et votre système d’exploitation sont transmis avec le message.

Quand quelque chose ne va pas ou manque dans Studio, le Coach peut préparer un message pour Felix, qui développe Studio. Il figure sur une carte sous la réponse : envoyez-le avec {{label:PersonalCoach.Feedback.Send}}, modifiez-le dans le formulaire avec {{label:PersonalCoach.Feedback.Edit}} ou refusez-le avec {{label:PersonalCoach.Feedback.Decline}}. Vous pouvez lire le message entier sur la carte, et rien n’est envoyé sans votre clic.

Les outils de dépannage se trouvent dans [[settings-category:advanced]] ({{label:Settings.Advanced}}) :
- **Journaux** : ouvrez [[setting:open-logs]] ({{label:Menu.Help.OpenLogs}}) pour ouvrir le dossier contenant les fichiers journaux de l’application.
- **Recharger** : ouvrez [[setting:reload]] ({{label:Menu.View.Reload}}) pour recharger la fenêtre de l’application.
- **Effacer les données enregistrées** : ouvrez [[setting:clear-saved-data]] ({{label:Menu.Help.ClearSavedData}}) pour supprimer, après confirmation, vos paramètres, les listes de comptes et de moteurs, les dispositions de l’échiquier, les préparations contre des adversaires et les onglets ouverts. Les parties avec des modifications non enregistrées sont perdues ; la question en indique le nombre. Les fichiers PGN, les bases de données et la progression d’entraînement sont conservés.

**Version de l’application et mises à jour** :
- Consultez la version installée, la version de Tauri et le système d’exploitation via {{label:Menu.Help}} -> {{label:Menu.Help.About}} dans le menu de l’application. La version installée figure aussi tout en bas de [[page:settings]].
- Studio recherche automatiquement les mises à jour après le démarrage. Lorsqu’une mise à jour est disponible, une boîte de confirmation vous demande si vous souhaitez la télécharger. Un avis affiche ensuite la progression puis, dès que la mise à jour est prête, le bouton {{label:Updater.RestartNow}}. Studio ne redémarre jamais de lui-même. Si un onglet contient peut-être des modifications non enregistrées, le bouton ne redémarre pas Studio : enregistrez vos modifications, puis cliquez de nouveau dessus. Sans ce bouton, la nouvelle version démarre à la prochaine ouverture de Studio sous Linux et macOS. Sous Windows, elle n’est pas encore installée et Studio la propose alors de nouveau.
