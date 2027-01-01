---
id: analysis-board
title: 分析盤、変化、コメント、矢印
summary: 手の入力、局面の編集、変化の管理、コメントや注釈の記入、矢印の描画を盤で行います。
source: 12bd8fad2cc0c3ea
---

分析盤は、[[page:new-tab]] で「{{label:Home.Card.AnalysisBoard.Title}}」をクリックするか、[[page:library]] から保存した対局やレパートリーを開くと表示されます。

手は、駒をドラッグするかクリックして指します（[[setting:move-method]] で設定）。[[setting:text-input]]（{{label:Settings.Inputs.TextInput}}）をオンにすると、SAN 表記で手を入力することもできます。手を順に見るには、棋譜の下の操作ボタン、矢印キー、マウスホイール（[[setting:scroll-moves]] がオンのとき）を使います。

盤の上のバーには、次の操作があります。
- {{label:Board.Action.PlayFromHere}}: 現在の局面から対局を始めます。
- 盤の向きを変える（`F`）: 盤の手前の側を白と黒で入れ替えます。
- 保存: 保存していない変更があり、自動保存がオフか、使えない（下書きなど）か、失敗したときに表示されます。
- {{label:Board.Action.More}}: メニューを開きます。「{{label:Board.Action.NewAnalysis}}」（同じタブの盤を空の盤に置き換えます。保存していない変更があれば先に確認します）、「{{label:Board.Database.Save}}」（対局をライブラリのファイルやデータベースに保存します）、「{{label:Board.Action.TakeSnapshot}}」（現在の盤の画像を保存します）、「{{label:Board.Action.EditPosition}}」（駒を置くか FEN を編集して局面を作ります）があります。
- 元に戻す、やり直す、描いた矢印や強調の消去（[[setting:erase-drawables]] がオフのとき）には、[[settings-category:keybinds]] のキーボードショートカットを使います。

対局を PGN としてコピーするには、「{{label:Board.Action.More}}」で「{{label:Board.Action.CopyPgn}}」を選びます（`Ctrl/Cmd+K`）。データベース、ライブラリ、対戦相手の対局プレビューでも、右クリックメニューに「{{label:Board.Action.CopyPgn}}」があります。クリップボードの対局や局面を開くには、「{{label:Board.Action.PasteGame}}」を選びます（盤にフォーカスがあるときは `Ctrl/Cmd+V`。文字の入力欄では通常どおり貼り付けます）。FEN ならその局面が、PGN なら対局が、同じタブの現在の対局と入れ替わって開きます。「{{label:Board.Action.NewAnalysis}}」と同じく、保存していない変更があれば先に確認し、エンジンとレイアウトはそのまま残ります。クリップボードに複数の対局があるときは、最初の対局が開きます。「{{label:Home.Card.ImportGame.Button}}」ではすべてを追加します。

前の局面から別の手を指すと、変化ができます。棋譜の手を右クリックすると、「{{label:Menu.PromoteVariation}}」「{{label:Menu.PromoteToMainLine}}」「{{label:Menu.CopyVariationPGN}}」「{{label:Menu.DeleteMove}}」「{{label:Menu.DeleteVariation}}」「{{label:Menu.DeleteMovesAfter}}」「{{label:Board.Action.PlayFromHere}}」「{{label:Notation.AddDiagram}}」「{{label:Notation.MarkGameEndHere}}」を選べます。棋譜の見出しの目のボタンで「{{label:Notation.HideMoves}}」を使い、「{{label:Notation.ViewOptions}}」メニューで「{{label:Notation.TableView}}」「{{label:Notation.ShowComments}}」「{{label:Notation.ShowClockTimes}}」「{{label:Notation.ShowEvaluations}}」「{{label:Notation.ShowDiagrams}}」「{{label:Notation.ShowVariations}}」を切り替えます。「{{label:Notation.ShowClockTimes}}」がオンの間は、時計の時間が記録された手の後にその時間が表示されます。「{{label:Notation.ShowEvaluations}}」がオンの間は、表形式で、評価のあるすべての手の後にエンジンの評価が表示されます。

変化の多いファイルでは、枝の手順の前の矢印でその手順を折りたたみます。最初の数手と大きさは見えたままなので、棋譜を目次のように読めます。棋譜の見出しの「{{label:Notation.CollapseLines}}」と「{{label:Notation.ExpandLines}}」で、すべてを一度に操作します。折りたたんだ手順の中の手に移動すると、その手順が開きます。現在の手は金色で塗られ、金色の線がその周りの枝の手順を示します。手の上の行には、そこまでの道筋が表示されます。途中の部分をクリックすると、その手順またはメインラインに戻ります。

手に注釈を付けてコメントを書くには、「{{label:Board.Tabs.Annotate}}」タブを開きます。手の質の記号をクリックする（または 1～6 のキーを押す）と、`!!`、`!`、`!?`、`?!`、`?`、`??` を付け外しできます。「{{label:Annotate.ShowMore}}」をクリックすると、形勢や局面の記号も使えます。記号の下のエディターでは、書式付きのコメントを書き、文中の盤のダイアグラムを切り替えられます。

矢印を描いたりマスを強調したりするには、盤で右クリックしてドラッグします（マスを右クリックすると印が付きます）。修飾キーを押すと色が変わります。Shift は{{label:Settings.Drawing.Red}}、Alt は{{label:Settings.Drawing.Blue}}、Shift+Alt は{{label:Settings.Drawing.Yellow}}、Ctrl（macOS では Cmd）は{{label:Settings.Drawing.Orange}}、Ctrl+Alt（macOS では Cmd+Alt）は{{label:Settings.Drawing.Cyan}}です。盤の上でこれらのキーを押している間は、マウスポインターの横の小さな点が、右クリックで描かれる色を示します。一覧は [[settings-category:keybinds]] にあります。

「{{label:Board.Tabs.Info}}」タブには、対局の情報、FEN、PGN テキスト、ツリーの統計が表示されます。複数の対局を含む PGN ファイルでは、対局を切り替えられます。

分析盤の配置を変えるには、パネルのタブ（「{{label:Board.Tabs.Analysis}}」「{{label:Board.Analysis.Report}}」「{{label:Board.Tabs.Database}}」「{{label:Board.Tabs.Annotate}}」「{{label:Board.Tabs.Coach}}」「{{label:Board.Tabs.Info}}」）またはエンジンのカードの 6 つの点のつまみをドラッグします。タブ列、棋譜の見出し、パネルエリアの見出しにあるつまみのボタンも使えます。プレビューを見ながら、またはキーボードで、エリアを別のエリアの横、上、下に置けます。パネルを 2 つのエリアにまたがらせるには（棋譜とタブの両方の上に「{{label:Board.Tabs.Database}}」を置く場合など）、まず片方の上にパネルを置き、次にもう片方をその横に動かします。戻すには、「{{label:Board.Area.ReturnToTabs}}」（エンジンのウィンドウでは「{{label:Board.Area.ReturnToEngines}}」）を使うか、エリアをタブの一覧の上にドラッグします。

レパートリー、対局、対戦相手への準備のタブは、それぞれ独自のレイアウトを保ちます。3 つのプリセット（「{{label:Board.Layout.Preset.Repertoire}}」「{{label:Board.Layout.Preset.GameReview}}」「{{label:Board.Layout.Preset.Preparation}}」）があり、自分のレイアウトを保存して切り替えたり、名前を変えたり削除したりできます。「{{label:Board.Action.More}}」（「{{label:Board.Layout.SaveAs}}」と「{{label:Board.Layout.Manage}}」）または「{{label:Menu.View}}」（「{{label:Board.Layout.SaveAs}}」と「{{label:Board.Layout.LayoutsMenu}}」）から操作します。[[setting:board-layout]]（{{label:Settings.BoardLayout.Reset}}）を使うと、3 種類のタブすべてがプリセットのレイアウトに戻ります。保存したレイアウトは残ります。

エリアの大きさを変えるには、間の線をドラッグします。変わるのは線の両側のエリアだけです。タイトルバーだけになったエリアは、その先のエリアを押します。

使うパネルをすべて独立したエリアとして表示しているときなどにタブを隠すには、タブ列の端のつまみの下にある「{{label:Board.Area.HideTabs}}」をクリックします。空いた場所は隣のエリアが使います。タブの場所と大きさは保たれます。もう一度表示するには、隠れている間に棋譜の見出しに現れる「{{label:Board.Arrange.ShowTabs}}」ボタンか、タブのショートカットを使うか、レポートを作成します。タブが隠れている間に戻したパネルは、隠れたタブの中に入ります。その間、「{{label:Board.Arrange.ShowTabs}}」は「{{label:Board.Action.More}}」と「{{label:Menu.View}}」にもあります。

2 台目の画面を使うには、分析盤の一部を 2 つ目のウィンドウに移動し、そのウィンドウを別の画面にドラッグします。タブバー末尾のグリップのメニューで、「{{label:Board.SecondWindow.Move}}」の下からパネルを選びます。独立した領域として表示しているパネル、棋譜欄、独立したウィンドウとして表示しているエンジンには、見出しに「{{label:Board.SecondWindow.Move}}」ボタンがあります（エンジンウィンドウは十分な幅があるときのみ表示されます）。「{{label:Board.Tabs.Analysis}}」タブ内のエンジンカードでは、グリップのメニューにその項目があります。盤、タブバー、「{{label:Board.Tabs.Practice}}」はメインウィンドウに残ります。移動した部分はすべて 1 つの 2 つ目のウィンドウを共有し、2 つの間の境界線をドラッグしてサイズを変えられます。これらは常にメインウィンドウに表示中の盤に連動します。「{{label:Board.SecondWindow.Return}}」で 1 つの部分を元の位置に戻せ、2 つ目のウィンドウを閉じるとすべて戻ります。Studio を終了するときに 2 つ目のウィンドウが開いたままだと、次回起動時に同じ構成で再び開きます。その画面が接続されていない場合は、その回の起動中メインウィンドウにとどまります。
