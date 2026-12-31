---
id: databases
title: データベース、エクスプローラー、局面検索、プレイヤー、大会
summary: 対局データベースを追加・ダウンロードし、参照データベースを選び、エクスプローラーで局面を検索し、対局、プレイヤー、大会を見ます。
source: 0b690de056f7a7ee
---

データベースは、PGN ファイルと一緒に [[page:library]]（{{label:SideBar.Library}}）にあり、[[setting:databases-directory]] に保存されます。

データベースを追加するには、[[page:library]] を開いて「{{label:Library.AddDatabase}}」をクリックします。
- {{label:Databases.Add.Web}}: 厳選された対局データベースをカタログからダウンロードします。
- {{label:Common.Local}}: ローカルの PGN ファイル（`.pgn.zst` と `.pgn.bz2` を含む）、ChessBase のデータベースまたはアーカイブ（`.cbh`、`.2cbh`、`.cbv`、`.cbz`）、SCID データベース（`.si4`、`.si5`）を選び、「{{label:Common.Name}}」と、必要なら「{{label:Common.Description}}」を入力して、「{{label:Databases.Add.Convert}}」をクリックします。ChessBase のデータベースやアーカイブ、または SCID データベースの `.si4` か `.si5` ファイルは、ウィンドウにドロップすることもできます。そのファイルが入力された状態でこのダイアログが開きます。データベースのファイルはすべて同じフォルダーに置いてください。PGN ファイルは、データベースの上にドロップするとそのデータベースに追加され、それ以外の場所にドロップすると盤のタブで開きます。

[[page:library]] でデータベースを選ぶと管理できます。
- 「{{label:Databases.Settings.ReferenceDatabase}}」にチェックを入れると、エクスプローラー、レパートリーの作成、対局レポートの新手、コーチが使う既定の参照データベースになります。
- 「{{label:Databases.Settings.Indexed}}」のチェックで、検索を速くする索引を作成または削除します。
- 「{{label:Databases.OpenDatabase}}」をクリックすると、データベースの表が開きます。
- 「{{label:Databases.Settings.AddGames}}」で PGN ファイルを追加し、{{label:Board.Action.More}}（⋯）-> {{label:Databases.Settings.ExportPGN}} で PGN にエクスポートします。
- {{label:Board.Action.More}}（⋯）の「{{label:Files.Move}}」でデータベースを別のフォルダーに移動し、「{{label:Common.Delete}}」で削除します。この 2 つの操作は、各データベースの行の端にもアイコンとしてあります。
- {{label:Board.Action.More}}（⋯）には、重複したプレイヤーをまとめる「{{label:Databases.Settings.MergePlayers}}」、対局を整理する「{{label:Databases.Settings.RemoveDup}}」と「{{label:Databases.Settings.RemoveEmpty}}」、そして Linux と macOS では「{{label:Collections.Migrate}}」もあります。最後の操作は、対局をライブラリの PGN ファイルに保存し、データベースをそのファイルの検索用索引にします。

データベースの表では、「{{label:Common.Games}}」「{{label:Databases.Card.Players}}」「{{label:Databases.Settings.Events}}」を切り替えます。
- 対局を検索して並べ替え、プレビューし（目のボタン、[[setting:hide-preview-moves]] で手を隠せます）、分析盤で開きます。「{{label:Common.MoreOptions}}」をクリックすると、「{{label:Databases.Game.Event}}」（定期開催の大会は、回ごとに年を付けて表示）などのフィルターが増えます。これらが隠れている間は、設定中のものがあるとボタンに点が付きます。「{{label:Databases.Game.SearchByPosition}}」は盤を開きます。その「{{label:Board.Tabs.Database}}」パネルには、盤に作った局面や指した局面に合うこのデータベースの対局が表示されます。
- 「{{label:Databases.Patterns.Menu}}」（検索の横にある図形のボタン）は、ポーン構造、エンドゲーム、対局中の出来事、キャスリングで対局を探します。たとえば、孤立クイーンポーン、異色ビショップのエンドゲーム、窒息メイトです。複数のフィルターは、ほかの検索項目も含めてすべて一致する必要があります。「{{label:Databases.Patterns.Custom}}」で開くエディターでは、ポーンを置き、ポーンがあってはならないマスを決め、両者の駒を選び、その形が続く手数を決めます。以前からあるデータベースで用意済みのフィルターを初めて使うと、バックグラウンドで一度だけ対局の準備をします。後から追加した対局はすぐに使えます。「{{label:Common.MoreOptions}}」の「{{label:Databases.Patterns.EcoFrom}}」と「{{label:Databases.Patterns.EcoTo}}」で、ECO コードの範囲に絞り込みます。「{{label:Databases.Game.CommentContains}}」は、入力した文字が 1 つのコメントに含まれる対局を探し、「{{label:Databases.Game.Annotator}}」は注釈者の対局を探します。バージョン 1.11 以前でインポートした対局には注釈者が保存されていません。注釈者で探すには、もう一度インポートしてください。
- 複数の対局を選ぶには、Ctrl/Cmd を押しながらクリックして 1 局ずつ追加・解除し、Shift を押しながらクリックして間の行を選び、Ctrl/Cmd+A で検索結果をすべて選びます。Escape で選択を解除します。一覧の上のバーには「{{label:Databases.Selection.Export}}」と「{{label:Databases.Selection.Copy}}」があります。選んだ対局を、右に開くパネルのデータベースにドラッグすることもできます。対局は一覧に表示された順に書き込まれます。
- ⋯ メニュー（{{label:Databases.Menu.Label}}）の「{{label:Databases.Renumber.Action}}」は、「{{label:Common.Games}}」の現在の並び順で、データベースのすべての対局に 1 から N の番号を振ります。検索のフィルターは適用されません。関連付けたコレクションでは、PGN ファイルがその順に書き直されます。バージョン履歴がオンなら、先に前の状態がバージョンとして保存されます。
- 「{{label:Databases.Card.Players}}」でプレイヤーを選ぶと、「{{label:Home.Personal.Overview}}」「{{label:Home.Personal.Ratings}}」「{{label:Home.Personal.Openings}}」（操作できるオープニングツリー）と、「{{label:Databases.FIDE.Info}}」で FIDE の情報を見られます。「{{label:Home.Personal.Openings}}」の「{{label:Databases.OpeningTree.Prepare}}」を使うと、選んだ手順、色、「{{label:Databases.OpeningTree.Since}}」の期間が引き継がれます。
- プレイヤーの公式 FIDE レーティングを見るには、「{{label:Databases.FIDE.Info}}」を開き、該当するプレイヤーで「{{label:Databases.FIDE.ThisIsThePlayer}}」を選びます。Studio はこの選択を記憶し、プレイヤー名の下に現在の FIDE レーティングを、「{{label:Databases.FIDE.Info}}」にレーティングの履歴を表示します。選択は「{{label:Databases.FIDE.Change}}」と「{{label:Databases.FIDE.Unlink}}」で直せます。プレイヤーの対局に書かれた FIDE ID が 1 つだけのときは、選ばなくてもそのプレイヤーのレーティングが表示されます。「{{label:Home.Personal.Ratings}}」では、{{label:Databases.FIDE.Standard}}、{{label:Databases.FIDE.Rapid}}、{{label:Databases.FIDE.Blitz}}が分かれ、オンライン対局は結果だけが表示されます。
- 関連付けたプレイヤーについては、「{{label:Board.Tabs.Info}}」と「{{label:Databases.Game.EditData}}」の対局データで、そのプレイヤーの Elo 欄の下に対局の月の FIDE レーティングが表示されます。「{{label:Databases.FIDE.UseRating}}」で入力します。スタンダード、ラピッド、ブリッツのどれになるかは持ち時間で決まり、持ち時間がなければ大会名で決まります。プレイヤーカードの「{{label:Databases.FIDE.FillMissing}}」は、対局数を示す確認の後、レーティングのないそのプレイヤーの全対局に、それぞれの対局の月の FIDE レーティングを入れます。
- 「{{label:Databases.Settings.Events}}」では、大会を名前で検索し、日付、プレイヤー、対局数、平均 Elo で並べ替えます。大会を選ぶと対局が表示されます。対局をダブルクリックするか Enter を押すと開き、鉛筆（{{label:Databases.Game.EditData}}）をクリックするか F2 を押すと対局データを編集できます。「{{label:Databases.Tournament.CrossTable}}」タブには、誰が誰と対戦し、結果がどうだったかが表示されます。結果をクリックすると対局が開きます。大会の「{{label:Databases.Tournament.ShowInGameList}}」は、その大会に絞り込んだ「{{label:Common.Games}}」を開きます。

プレイヤーの「{{label:Home.Personal.Preparation}}」タブでは、その人の対局と自分のレパートリーのファイルを比べます。
- 相手の色、「{{label:Databases.OpeningTree.Since}}」の期間、（オンラインアカウントを関連付けている場合は）「{{label:Databases.OpeningTree.OverTheBoard}}」「{{label:Databases.OpeningTree.Online}}」「{{label:Databases.Preparation.Both}}」を選びます。「{{label:Databases.Preparation.Refresh}}」をクリックすると、もう一度比較します。「{{label:Databases.OpeningTree.Prepare}}」をクリックすると、このタブの色と「{{label:Databases.OpeningTree.Since}}」の期間で、開始局面を分析盤に開きます。
- 「{{label:Databases.Preparation.MinGames}}」を上げると、相手がまれにしか指さなかった手順と抜けが隠れます。ファイルではその手順が折りたたまれ、練習にも含まれません。
- 相手が指す手順と「{{label:Databases.Preparation.GapsTitle}}」を確認します。行をクリックすると、ほかの枝の手順を隠した状態で、レパートリーのファイルがその局面で開きます。棋譜の見出しで「{{label:Notation.PreparationOpponentLines}}」と「{{label:Notation.PreparationAllLines}}」を切り替えます。
- 相手の対局があなたのファイルから外れても数手以内に戻る場合、手順は相手の手順で「{{label:Databases.Preparation.Transposes}}」と表示され、その対局は抜けとして数えられなくなります。
- 手順は相手の初手ごとにまとめられ、可能性の高いものから並びます。「{{label:Databases.Preparation.ColumnChance}}」は、自分のレパートリーどおりに指したときにその局面になる可能性を示し、新しい対局ほど重く数えます。期間の「{{label:Databases.Preparation.PeriodAuto}}」は直近 3 年を使います。20 局に満たない場合は 5 年、それでも足りなければすべての対局を使います。
- 練習しない初手や手順はチェックを外します。相手が何年も前にやめた初手は、最初からチェックが外れています。レパートリーに応手が複数あるときは、「{{label:Databases.Preparation.YourMove}}」で自分の手を選びます。
- 時間と「{{label:Databases.Preparation.Scope}}」を決めて開始します。相手の対局で現れた局面で自分の手を問い、可能性の高いものから出題します。残った時間は、参照データベースで最もよく指される応手に使います。回答は、通常の間隔反復の予定に反映されます。
- Lichess または Chess.com のアカウントしかない相手に備えるには、[[page:library]] で「{{label:Library.OnlineOpponent}}」をクリックします。アカウントを探し、期間と持ち時間を選んで対局をダウンロードし、カードを「{{label:Home.Personal.Preparation}}」タブで直接開きます（同じアカウントをもう一度入力すると、ダウンロードし直さずに開きます）。

分析盤で「{{label:Board.Tabs.Database}}」を開くと、オープニングエクスプローラーを使えます。
- ソースのドロップダウンと「{{label:Board.Database.CompareWith}}」で、「{{label:Board.Database.LichessAll}}」または「{{label:Board.Database.LichessMaster}}」を選びます（Lichess のオンラインエクスプローラーには、[[page:accounts]] でサインイン済みの Lichess アカウントが必要です）。
- ChessBase の定跡ブックを使うには、ソースのドロップダウンまたは「{{label:Board.Database.CompareWith}}」で「{{label:Board.Database.AddBook}}」を選び、`.ctg` ファイルを選びます。`.cto` と `.ctb` ファイルは同じ場所に置いてください。エクスプローラーには、ブックの手、対局数、スコア、平均レーティング、作者が付けた印が表示されます。ブックに入っているのは統計で、対局ではないため、対局の一覧はありません。「{{label:Board.Database.RemoveBook}}」でリストから外します。
- 上に「{{label:Board.Database.Stats}}」（手の統計）、下に「{{label:Board.Database.Games}}」（該当する対局）が表示されます。両方を表示している間は、境界線をドラッグして高さの配分を変えられます。「{{label:Board.Database.HideGames}}」と「{{label:Board.Database.ShowGames}}」で対局の一覧を隠したり表示したりし、設定の歯車でソースの操作欄を開いたり折りたたんだりします。どちらも、パネルが独立しているときはその見出しに、タブの中にあるときはソースの行の端にあります。「{{label:Board.Area.Notation}}」の列には、盤の局面からの各対局の手が表示され、次の手が太字になります。
- ローカルデータベースの手の統計では、手の前の小さな線が、この局面の対局に占める割合が近年どう変わったかを示します。± の列は、手番の側の視点で、その手のスコアをプレイヤーのレーティングから予想される値と比べます（値にポインターを重ねると、平均レーティング別の数値が出ます）。ソースを比べるときは、設定の歯車を開いて「{{label:Board.Database.StatsTable.ShowPar}}」をクリックすると、ソースごとに ± の列が表示されます。
- 「{{label:Board.Database.CompareWith}}」をクリックすると、2 つのソースを並べて見られます。「{{label:Board.Database.Local.Position}}」を開くと、局面検索の「{{label:Board.Database.Local.Exact}}」と「{{label:Board.Database.Local.Partial}}」を切り替えられます（ポーン構造で検索する「{{label:Board.Database.Local.SimilarStructure}}」と、自分でパターンを作るための「{{label:Fen.Empty}}」もあります）。
- 複数のプレイヤーを同時に追うには、「{{label:Board.Database.CompareWith}}」で「{{label:Board.Database.Players.FindMenu}}」を選び、データベースを選んで名前を入力し、「{{label:Board.Database.Players.WhiteShort}}」または「{{label:Board.Database.Players.BlackShort}}」をクリックします。プレイヤーごとに 2 列目のタブができます。「{{label:Board.Database.Players.Add}}」で最大 8 人まで追加できます。タブの下のボタンで、選んだプレイヤーの色と結果をワンクリックで切り替え、「{{label:Board.Database.Games}}」にそのプレイヤーの対局が表示されます。
- 「{{label:Board.Tabs.Database}}」を分析盤の独立したエリアとして表示することもできます。「{{label:Board.Area.ReturnToTabs}}」でタブに戻します。
- 「{{label:Databases.OpeningTree.Prepare}}」でデータベースのプレイヤーの盤を開くと、エクスプローラーには相手の対局の横に参照データベースの列も表示されます。「{{label:Board.Database.RemoveReference}}」で列を隠し、「{{label:Board.Database.AddColumn}}」で別の列を追加します。
