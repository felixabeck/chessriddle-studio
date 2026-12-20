---
id: browser-extension
title: ブラウザー拡張機能と対局リンク
summary: chessriddle-studio:// の対局リンクで、Lichess と Chess.com の対局を直接 Studio で開きます。
source: 252539a8c43c64d1
---

ChessRiddle Studio は、ブラウザー拡張機能やオペレーティングシステムから送られた `chessriddle-studio://` の対局リンクを処理します。

Lichess または Chess.com の対局の `chessriddle-studio://import?url=<game URL>` リンクを開くと、次のように動作します。
- Studio が対局の PGN を Lichess または Chess.com から取得します。
- 対局が新しい分析タブで開き、ウィンドウが盤に切り替わります。
- 対局をダウンロード済みのアカウントで指した終局済みの対局は、ダウンロードした対局の中の保存済みの対局として開きます。そのため、分析を保存するとそこが更新されます。対局がまだない場合は、Studio が先に追加します。
- 対局の読み込み中は通知に進行状況が表示され、対局を取得できなければエラーが表示されます。

macOS と Windows では、インストーラーが `chessriddle-studio://` の URL スキームを自動で登録します。Linux の AppImage 版では、Studio が起動時に `chessriddle-studio://` のデスクトップハンドラーを登録し、ブラウザーからアプリへリンクを渡せるようにします。

拡張機能がなくても、Lichess や Chess.com の対局の URL を手動でインポートできます。[[page:new-tab]] を開き、「{{label:Home.Card.ImportGame.Button}}」をクリックして「{{label:Import.Online}}」を選び、「{{label:Import.GameURL}}」に貼り付けます。
