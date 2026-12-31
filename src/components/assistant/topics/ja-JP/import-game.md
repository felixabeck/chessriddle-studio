---
id: import-game
title: 対局をインポートする
summary: PGN ファイル、貼り付けた PGN テキスト、Lichess または Chess.com の URL、FEN の局面、手書きの棋譜用紙の写真や PDF から対局をインポートします。
source: 243ff82655f11449
---

対局や局面をインポートするには、[[page:new-tab]] を開き、「{{label:Home.Card.ImportGame.Button}}」をクリックして「{{label:Home.Card.ImportGame.Title}}」ダイアログを開きます。{{label:Menu.File}} -> {{label:Menu.File.OpenFile}}（または「{{label:Settings.Keybinds.Actions.OPEN_FILE}}」のショートカット）で、PGN ファイルを直接開くこともできます。AI 機能が使えるときは、棋譜用紙の読み取りに直接進むこともできます。[[page:library]] のデータベースの詳細で「{{label:Databases.NewGame}}」の横の「{{label:Import.PhotoGame}}」をクリックするか、{{label:Menu.File}} -> {{label:Menu.File.GameFromPhoto}}（または「{{label:Settings.Keybinds.Actions.PHOTO_GAME}}」のショートカット）を選びます。

「{{label:Home.Card.ImportGame.Title}}」ダイアログで、次のいずれかを選びます。
- **PGN**: コンピューターから「{{label:Common.PGNFile}}」を選ぶか、「{{label:Common.PGNGame}}」にテキストを貼り付けます。「{{label:Import.SaveToCollection}}」にチェックを入れると、[[page:library]] の作業フォルダーにコピーを保存します。その場合は「{{label:Common.Name}}」を入力し、「{{label:Files.FileType}}」を選びます。複数の対局を含むテキストを貼り付けた場合は、常に [[page:library]] にファイルとして保存されます。
- **{{label:Import.Online}}**: Lichess または Chess.com の「{{label:Import.GameURL}}」を貼り付けると、対局を取得して分析盤で開きます。
- **FEN**: FEN 文字列を貼り付けると、その局面から始まる分析盤を開きます。
- **{{label:Import.FromPhoto}}**（AI 機能が使えるとき）: 手書きの棋譜用紙の写真または PDF ページを 1～4 枚読み取り、新しい対局にします。[[settings-category:coach]]（{{label:Settings.AI}}）に AI 接続が 1 つ以上必要です。

PGN、{{label:Import.Online}}、FEN では、「{{label:Home.Card.ImportGame.Button}}」をクリックすると、対局が現在のタブに読み込まれます。

**{{label:Import.FromPhoto}}** でインポートするには、次のようにします。
- 「{{label:Scoresheet.Intake.ChoosePhotos}}」か「{{label:Scoresheet.Intake.PasteFromClipboard}}」（または画面を開いた状態で Ctrl+V / Cmd+V）を使うか、写真や PDF ファイルを開いた画面にドラッグ＆ドロップして、JPEG、PNG、WebP の写真または PDF ページを最大 4 枚追加します。貼り付けは写真だけで使えます。PDF の 1 ページは写真 1 枚と数えます。長い PDF では最初のページから使います。
- モデルのボタン、または [[setting:coach-model]]（{{label:Settings.Coach.Model}}）で、AI 接続と画像を読み取れるモデルを選びます。
- 「{{label:Scoresheet.Read.Button}}」をクリックして開始します。ある接続で初めて読み取る前に、「{{label:Scoresheet.Notice.Title}}」が表示されます。選んだ写真（プレイヤー名や用紙に書かれたすべての内容を含む）がその提供元に送信されること、撮影場所などのメタデータは先に取り除かれること、ほかのデータは送信されないことが説明されます。
- Studio は開始局面からすべての手を標準のチェスのルールで確認し、新しい未保存の分析タブで対局を開きます。盤の横には「{{label:Board.Tabs.Photo}}」パネルが表示されます。
- 手の横に書かれた時計の時間も読み取り、棋譜の各手の後に表示します。用紙に持ち時間が書かれていれば、Studio が入力します。確認の間、「{{label:Board.Tabs.Photo}}」パネルには対局の「{{label:GameInfo.TimeControl}}」が表示されます。そこで選んだ持ち時間は、持ち時間が書かれていない次の用紙にも使われます。
- 時間が変わったときだけ書いている場合は、パネルの「{{label:Scoresheet.CopyBlankTimes}}」をオンにします。時間のない手には、そのプレイヤーの前の手の時間が入り、書かれた時間と同じように扱われます。次の用紙にも適用されます。プレイヤーが最後に書いた時間より後や、規定手数で時間が加算される境目をまたぐ場合、また半分未満の手にしか時間を書いていないプレイヤーについては、何もコピーされません。
- プレイヤーの名前とレーティングを補うには、「{{label:Board.Tabs.Photo}}」パネルの「{{label:Scoresheet.Players}}」で、名前の横の「{{label:Scoresheet.Players.FindInFide}}」をクリックします。用紙が誤って読み取られていれば検索欄で名前を直し、正しいプレイヤーの「{{label:Databases.FIDE.UseForGame}}」をクリックします。Studio は名前を FIDE の表記で書き込み、プレイヤーの FIDE ID を記憶し、空の Elo に対局の月の FIDE レーティングを入れます。すでに対局にある Elo はそのまま残ります。
- 疑わしい手や修正された手は、棋譜で不確かな手として印が付きます。「{{label:Board.Tabs.Photo}}」パネルで順に見て、確認するたびに「{{label:Scoresheet.MarkAsChecked}}」をクリックします。途中の手を直したとき、または読み取りが止まった所より先へ進めたときは、「{{label:Scoresheet.ContinueWithSheet}}」をクリックすると、用紙の続きの合法手を再生します。印は、それぞれの手を修正するか確認済みにするまで残ります。「{{label:Board.Tabs.Photo}}」パネルは、ほかのパネルと同じようにタブからドラッグして好きな場所に置けます。
- 対局は、通常の保存方法（{{label:Menu.File}} -> {{label:Common.Save}}、保存ボタン、または「{{label:Board.Database.Save}}」）でファイルやデータベースに保存します。データベースの「{{label:Import.PhotoGame}}」から始めた対局は、そのデータベースに直接保存されます。
- Studio は、対局をインポートするとすぐに写真をこのコンピューターに保存します。対局を PGN ファイルやデータベースに保存すると、写真への参照も残るので、対局を開くたびに「{{label:Board.Tabs.Photo}}」パネルに写真が表示されます。写真がアップロードされることはなく、ライブラリの同期でも送信されません。
- 写真がこのコンピューターにない場合（ほかのコンピューターからコピーした PGN など）は、パネルがそのことを知らせます。「{{label:Scoresheet.LoadPhotoAgain}}」を使うと、どこにも送信せずに写真をもう一度添付できます。
- Studio が把握しているどの対局からも参照されなくなった写真は、1 日後に削除されます。そのため、Studio の外でコピーした対局には、写真への参照だけが残ります。
