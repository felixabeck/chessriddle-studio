---
id: library-and-files
title: ファイルとライブラリ
summary: 作業フォルダーを設定し、PGN ファイルを作成・整理し、対局を開いて保存し、ごみ箱を管理し、以前のバージョンを復元します。
source: 3228cfddf1d734f0
---

[[page:library]]（{{label:SideBar.Library}}）には、作業フォルダーの PGN ファイル（対局、レパートリー、大会、パズル、その他のファイル）と対局データベースがまとまっています。

ファイルを作る前に、作業フォルダーを選びます。まだフォルダーが設定されていなければ、[[page:library]] で「{{label:Files.ChooseFolder}}」をクリックするか、[[settings-category:directories]] の [[setting:files-directory]]（{{label:Settings.Directories.Files}}）で設定します。

[[page:library]] では、次の操作ができます。
- 「{{label:Files.CreateFile}}」で新しい PGN ファイルを作成します。{{label:Library.NewFolder}} -> {{label:Library.NewFolder.InFiles}} で、ファイルを整理するサブフォルダーを作成します。フォルダーの名前は「{{label:Library.Folders.Rename}}」（その行の鉛筆）で変更します。中のファイルのトレーニングの進み具合はそのまま残ります。「{{label:Library.Folders.OnlineGames}}」の名前は変わらず、常に最後に表示されます。
- 「{{label:Common.Search}}」の入力欄と「{{label:Files.FileType}}」のドロップダウンで、ファイルの種類や「{{label:Library.GamesDatabase}}」に絞り込みます。
- ファイルを選ぶと対局をプレビューでき（目のボタン、[[setting:hide-preview-moves]] で手を隠せます）、分析盤で開けます。{{label:Board.Action.More}}（⋯）-> {{label:Files.Rename}}、{{label:Files.Move}}、{{label:Common.Delete}} も使えます。
- ファイルのプレビューの {{label:Board.Action.More}}（⋯）-> {{label:Databases.Settings.ExportPGN}} は、すべての変化を含むレパートリーなど、ファイルとまったく同じコピーを選んだ場所に保存します。
- Linux と macOS では、アカウントからダウンロードした対局や、検索用索引のあるほかの PGN ファイルでは、「{{label:Collections.SearchGames}}」で同じ対局をデータベース画面に表示し、フィルターやプレイヤーとオープニングの統計を使えます。一覧でこのようなファイルをダブルクリックしても、同じ画面が開きます。元のデータは PGN ファイルのままで、そこでの変更はファイルに保存されます。検索用索引のある対局ファイルの一覧は、最も新しい対局から始まります。一覧の上の「{{label:Files.GameOrder.File}}」を選ぶと、ファイル内の順序で表示されます。
- PGN ファイルまたは 1 つの対局をデータベースにドラッグするとコピーします。ファイルマネージャーから PGN ファイルをデータベースにドロップするとインポートし、ほかの場所にドロップすると盤のタブとして開きます。
- {{label:Library.NewFolder}} -> {{label:Library.NewFolder.InDatabases}} は、データベース用のフォルダーを作成します。データベースやフォルダーをその中にドラッグするか、「{{label:Files.Move}}」を使います。これらは、データベースフォルダーの中の実際のフォルダーです。ダウンロードした対戦相手の対局は「{{label:Library.Folders.Opponents}}」に入ります。自分のオンライン対局は「{{label:Library.Folders.OnlineGames}}」に入ります。Windows ではデータベースフォルダーの中に、Linux と macOS では自分のファイルの中に PGN ファイルとして保存されます。対局はどこにでも移動できます。

分析盤でファイルを編集しているときは、次のことができます。
- 変更は、盤の上部バーの保存ボタン（自動保存がオフ、使用不可、または失敗したときに表示）、アプリケーションメニューの「{{label:Common.Save}}」、または「{{label:Settings.Keybinds.Actions.SAVE_FILE}}」のショートカットで保存します。
- [[setting:auto-save]]（{{label:Settings.AutoSave}}）をオンにすると、開いたファイルの編集が自動で保存されます。
- アプリケーションメニューの「{{label:Board.Database.Save}}」（または盤の上部バーの {{label:Board.Action.More}} -> {{label:Board.Database.Save}}）で、現在の対局をライブラリの別のファイルやデータベースに保存します。

ファイルを「{{label:Files.Trash}}」に移動しても、すぐに完全には削除されません。通知の「{{label:Common.Undo}}」をすぐにクリックするか、[[page:library]] の「{{label:Files.Trash}}」までスクロールして、ファイルの「{{label:Files.Restore}}」「{{label:Files.DeletePermanently}}」「{{label:Files.EmptyTrash}}」を選べます。

Studio は PGN ファイルの以前のバージョンを保存します。各時間帯の最初の変更前に変更前のファイルを保存し、最新の 30 バージョンを保持します。[[page:library]] でファイルを選択し、「{{label:Board.Action.More}}」(⋯) ->「{{label:VersionHistory.Open}}」を選びます。「{{label:VersionHistory.Restore}}」は選択したバージョンを元に戻し（レパートリーでは練習の進捗も含みます）、その前に現在の状態を保存します。「{{label:VersionHistory.RestoreAsCopy}}」は練習の進捗を含まない別のファイルを作成します。単独のデータベース（PGN ファイルに連動しているものは履歴が PGN ファイル側に残るため対象外）については、その「{{label:VersionHistory.Open}}」で「{{label:VersionHistory.DatabaseSwitch}}」をオンにすると、最新の 5 バージョンが保持されます。ファイルを完全に削除すると、そのバージョンは [[setting:version-history]] に表示され、削除したレパートリーを復元する際は練習の進捗が残っていればそれも一緒に戻ります。

ChessRiddle アカウントを接続しているときは、[[page:library]] の「{{label:Library.Sync.Action}}」をクリックすると、選んだ PGN ファイルと対局データベースを ChessRiddle の自分専用のライブラリに同期します（最大 100 ファイル、1 ファイルにつき 5 MB、40,000 手、5,000 局まで）。編集、名前の変更、選択の解除、削除は ChessRiddle 上のファイルに自動で反映されます。ダウンロードした対局履歴はローカルに残ります。同期をオフにするときは、ChessRiddle にある同期済みのファイルを残すか削除するかを選べます。別のコンピューターでファイルを使うには、そこで同じアカウントにサインインして同期をオンにします。ほかのデバイスのファイルは同期のダイアログに表示され、「{{label:Library.Sync.Remote.Get}}」でダウンロードします。その後は、あるデバイスでの編集がほかのデバイスにも届き、Studio は 1 分ごとに ChessRiddle を確認します。新しい名前は ChessRiddle に表示されますが、ほかのコンピューターの名前は変わりません。1 台のコンピューターでファイルの選択を解除したり、削除したり、ChessRiddle から削除したりしても、ほかのコンピューターのファイルは残り、「{{label:Library.Sync.File.RemovedElsewhere}}」と表示されます。そこで「{{label:Library.Sync.File.UploadAgain}}」を選ぶと ChessRiddle に戻り、「{{label:Files.MoveToTrash}}」を選ぶと PGN ファイルがそのコンピューターからも削除されます。2 つのデバイスで同じファイルが変更されたときや、デバイスと ChessRiddle に同じ名前で内容の異なるファイルがあるときは、どの版を残すかを Studio が確認します: {{label:Library.Sync.Conflict.UseWebsite}}、{{label:Library.Sync.Conflict.KeepMine}}、{{label:Library.Sync.Conflict.KeepBoth}}。別のデータベースフォルダーを選び、同期済みのデータベースがそこにないときは、データベースの同期が一時停止し、ChessRiddle 上のコピーをどうするかを Studio が確認します: {{label:Library.Sync.DatabaseFolder.Keep}}、{{label:Library.Sync.DatabaseFolder.Remove}}。ウェブサイトでは閲覧のみできます。
