---
id: online-accounts
title: オンラインアカウントと対戦相手への準備
summary: Lichess と Chess.com のアカウントを追加して対局をダウンロードし、データベースのプレイヤーにオンラインアカウントを関連付けて、相手のオープニングを研究します。
source: c1c1f3821a5679bc
---

Lichess と Chess.com のアカウントは [[page:accounts]]（{{label:SideBar.Accounts}}）で管理します。

アカウントを追加するには、次のようにします。
1. [[page:accounts]] で「{{label:Home.Accounts.Add}}」をクリックします。
2. 複数のアカウントを 1 つのプレイヤープロフィールにまとめたい場合は、「{{label:Home.Accounts.PlayerName}}」を入力または選択します。
3. 「{{label:Home.Accounts.Website}}」で Lichess または Chess.com を選び、「{{label:Home.Accounts.Username}}」を入力します。
4. Lichess の場合は、「{{label:Home.Accounts.LoginWithBrowser}}」にチェックを入れると OAuth でサインインできます。サインインすると、対局のダウンロードが速くなり、分析盤で Lichess のオンラインオープニングエクスプローラーを使えるようになります。
5. 「{{label:Common.Add}}」をクリックします。

[[page:accounts]] の各アカウントカードでは、次の操作ができます。
- 「{{label:Home.Accounts.UpdateStats}}」をクリックすると、レーティングと統計を更新します。
- ダウンロードボタンをクリックすると、対局をローカルのデータベースにダウンロードします（2 回目以降は、前回のダウンロードより後の新しい対局だけを取得します）。
- 最初のダウンロードの後は、Studio が新しい対局を自動で取得します。起動したとき、Studio のウィンドウに戻ったとき、そして開いている間は 30 分ごとに取得します。
- Linux と macOS では、ダウンロードした対局は PGN ファイルに保存されます。このファイルは、最初のダウンロードのときに [[page:library]] の「{{label:Library.Folders.OnlineGames}}」フォルダーに作成されます。
- 「{{label:Home.Accounts.RemoveAccount}}」をクリックすると、アカウントを削除します。
- 対局をダウンロードすると、[[page:accounts]] の右側に自分の統計（{{label:Home.Personal.Overview}}、{{label:Home.Personal.Ratings}}、{{label:Home.Personal.Openings}}）が表示されます。

データベースから対戦相手のオンラインでのオープニングを研究するには、次のようにします。
1. [[page:library]] でデータベースを開き、「{{label:Databases.Card.Players}}」タブに切り替えます。
2. プレイヤーを選んで、プレイヤーカードを開きます。
3. プレイヤー名の横の「{{label:Databases.Opponent.AddShort}}」をクリックし、Lichess や Chess.com のユーザー名を 1 つ以上そのプレイヤーに関連付けます。
4. 「{{label:Databases.Opponent.Manage}}」をクリックすると、「{{label:Databases.OpeningTree.Since}}」と「{{label:Databases.Opponent.TimeControls}}」で絞り込んだり、「{{label:Databases.Opponent.RemoveGames}}」や「{{label:Databases.Opponent.Unlink}}」を選んだりできます。
5. 「{{label:Databases.Opponent.Download}}」（または「{{label:Databases.Opponent.Update}}」）をクリックすると、その人のオンライン対局を取得します。
6. プレイヤーカードのタブ（「{{label:Home.Personal.Preparation}}」または「{{label:Home.Personal.Openings}}」）で「{{label:Databases.OpeningTree.Prepare}}」をクリックすると、相手の対局をエクスプローラーに固定した分析盤が開きます。先に「{{label:Home.Personal.Openings}}」を開くと、対面対局とオンライン対局のオープニングツリーを見て、色と「{{label:Databases.OpeningTree.Since}}」で絞り込み、特定の手順を選べます。
