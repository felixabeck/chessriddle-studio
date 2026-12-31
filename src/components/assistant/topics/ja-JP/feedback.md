---
id: feedback
title: フィードバック、ログ、保存データの消去、アップデート
summary: フィードバックの送信、アプリのログの表示、再読み込み、保存データの消去、バージョンの確認、アップデートのインストールを行います。
source: d54fc43e08ba6e57
---

[[feedback]]（{{label:Menu.Help.SendFeedback}}）を使うと、不具合の報告、機能の提案、良かった点、その他の意見を開発者に直接送れます。

フィードバックのフォームは、ナビゲーション行の「{{label:Navigation.Feedback}}」ボタン、または {{label:Menu.Help}} -> {{label:Menu.Help.SendFeedback}} からいつでも開けます。

フォームでは、種類（{{label:Feedback.Type.Bug}}、{{label:Feedback.Type.Suggestion}}、{{label:Feedback.Type.Praise}}、{{label:Feedback.Type.Other}}）を選び、メッセージ（10～5,000 文字）を書きます。必要に応じて、返信用のメールアドレスを入力し、スクリーンショット（{{label:Feedback.TakeScreenshot}}）や画像（{{label:Feedback.ChooseImage}}）を添付できます。アプリのバージョンとオペレーティングシステムもメッセージと一緒に送られます。

Studio に不具合や足りない機能があるとき、Coach は Studio の開発者 Felix へのメッセージを用意できます。メッセージは回答の下のカードに表示されます。{{label:PersonalCoach.Feedback.Send}} で送信し、{{label:PersonalCoach.Feedback.Edit}} でフィードバックフォームで変更し、{{label:PersonalCoach.Feedback.Decline}} で断ることができます。カードでメッセージ全体を読むことができ、クリックしない限り何も送信されません。

トラブルシューティングの機能は [[settings-category:advanced]]（{{label:Settings.Advanced}}）にあります。
- **ログ**: [[setting:open-logs]]（{{label:Menu.Help.OpenLogs}}）で、アプリのログファイルがあるフォルダーを開きます。
- **再読み込み**: [[setting:reload]]（{{label:Menu.View.Reload}}）で、アプリのウィンドウを再読み込みします。
- **保存データを消去**: [[setting:clear-saved-data]]（{{label:Menu.Help.ClearSavedData}}）で、確認の後に、設定、アカウントとエンジンの一覧、盤面のレイアウト、相手対策の準備、開いているタブを削除します。未保存の変更がある対局は失われます。その数は確認の画面に表示されます。PGN ファイル、データベース、練習の進み具合は残ります。

**アプリのバージョンとアップデート**:
- インストール済みのバージョン、Tauri のバージョン、オペレーティングシステムは、アプリケーションメニューの {{label:Menu.Help}} -> {{label:Menu.Help.About}} で確認できます。インストール済みのバージョンは [[page:settings]] の一番下にも表示されます。
- Studio は起動後に自動でアップデートを確認します。アップデートがあると、ダウンロードするかを確認するダイアログが表示されます。その後は通知に進行状況が表示され、準備ができると {{label:Updater.RestartNow}} ボタンが表示されます。Studio が勝手に再起動することはありません。保存していない変更があるかもしれないタブが残っている場合、ボタンを押しても Studio は再起動しません。変更を保存してから、もう一度押してください。ボタンを使わない場合、Linux と macOS では次に Studio を開いたときに新しいバージョンが起動します。Windows ではまだインストールされていないため、そのときに Studio がもう一度案内します。
