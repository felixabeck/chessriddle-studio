---
id: chessbase-import
title: ChessBase からデータベースをインポートする
summary: ChessBase のデータベースやアーカイブを、直接 Studio のデータベースにインポートします。
source: 82575b7dc213ad38
---

ChessRiddle Studio は、ChessBase のデータベース（`.cbh`、`.2cbh`）とアーカイブ（`.cbv`、`.cbz`）を直接インポートします。変化、すべての言語のコメント、記号、色付きの矢印とマス、エンジンの評価値、時間の記録も一緒に取り込まれます。

ChessBase からインポートする手順は次のとおりです。
1. [[page:library]] を開き、「{{label:Library.AddDatabase}}」をクリックして「{{label:Common.Local}}」タブに切り替えます。
2. データベースの `.cbh` または `.2cbh` ファイル、あるいは `.cbv` または `.cbz` アーカイブを選びます。ファイルをウィンドウにドロップすることもできます。
3. データベースの「{{label:Common.Name}}」を入力します。`.cbz` アーカイブの場合は「{{label:Databases.Add.ArchivePassword}}」も入力します。
4. 「{{label:Databases.Add.Convert}}」をクリックします。

Studio はデータベースの一時的なコピーを読み込み、ChessBase のファイルは決して変更しません。Mega Database のような大きなデータベースは時間がかかり、コピーのための空きディスク容量が必要です。

`.cbone` と `.cbf` のデータベースはインポートできません。ChessBase で `.cbh` データベースとして保存するか、PGN としてエクスポートして、そのファイルをインポートしてください。これらのファイルを選ぶと、Studio は「{{label:ChessBaseGuide.Title}}」ダイアログを開きます。

インポートしたデータベースは [[page:library]] に表示されます。そこで対局、プレイヤー、大会を調べたり、「{{label:Databases.Settings.ReferenceDatabase}}」に設定したりできます。対局をほかで使うには、データベースを PGN としてエクスポートします。

定跡ブック（`.ctg`）はインポートしません。Studio は元の場所のまま読み込み、決して変更しません。「{{label:Board.Database.AddBook}}」で盤のオープニングエクスプローラーに追加するか、エンジンと対局するときに「{{label:Board.Opponent.OpeningBookFile}}」として選びます。ブックの `.ctg`、`.cto`、`.ctb` ファイルは 1 つのフォルダーにまとめておいてください。
