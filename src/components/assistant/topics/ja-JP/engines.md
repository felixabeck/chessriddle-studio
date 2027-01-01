---
id: engines
title: チェスエンジンと分析パネル
summary: ローカルエンジンとクラウドエンジンを追加し、UCI オプションを設定し、盤でリアルタイムの分析を使います。
source: 7edcdf42ce9e6e78
---

チェスエンジンは [[page:engines]]（{{label:SideBar.Engines}}）で管理します。

エンジンを追加するには、[[page:engines]] で「{{label:Common.AddNew}}」をクリックして「{{label:Engines.Add.Title}}」を開きます。
- {{label:Common.Download}}: 設定済みのエンジン（Stockfish など）を、カタログから「{{label:Common.Install}}」でインストールします。Maia は、選んだレーティングの人間のように指します。Windows で提供される Leela Chess Zero には NVIDIA のグラフィックカードが必要です。
- {{label:Engines.Add.Cloud}}: オンラインの分析エンジン（ChessDB または Lichess Cloud）を「{{label:Common.Add}}」で追加します。
- {{label:Engines.Add.FromFile}}: すでにコンピューターにある UCI エンジンの実行ファイルを登録します。

[[page:engines]] でエンジンを選ぶと設定できます。ローカルエンジンでは、基本情報の編集、既定の UCI オプション（Threads、Hash、MultiPV など）の設定、Syzygy テーブルベースなどのリソースファイルの添付ができます。「{{label:Engines.Settings.Reset}}」で既定値に戻し、「{{label:Common.Duplicate}}」で設定をコピーし、「{{label:Common.Remove}}」でエンジンを削除します。クラウドエンジンでは、名前と「{{label:Engines.Settings.NumOfLines}}」を編集できます。どのエンジンでも、カードと盤の矢印の「{{label:Settings.Drawing.Color}}」を選び、画像をクリックして別の画像に変えられます。

エンジンの新しいバージョンを使うとき、またはプログラムファイルが移動や置き換えで使えなくなったときは、「{{label:Engines.Upgrade.Title}}」をクリックし、カタログのバージョンを選ぶか「{{label:Engines.Program.ChooseFile}}」をクリックします。新しいプログラムが対応する設定、色、画像はすべて引き継がれます。

分析盤では、「{{label:Board.Tabs.Analysis}}」タブを開きます。
- 「{{label:Board.Analysis.SelectEngines}}」をクリックすると、パネルに読み込むインストール済みエンジンを選べます。「{{label:Board.Analysis.ManageEngines}}」をクリックすると [[page:engines]] に移動します。
- エンジンのカードの「{{label:Board.Analysis.EnableEngine}}」または「{{label:Board.Analysis.DisableEngine}}」で分析を開始・一時停止します。下の行の「{{label:Board.Analysis.EnableAllEngines}}」も使えます。
- 盤を初めて開くと、「[[setting:engine-start]]」の設定に従ってエンジンが自動で開始します。既定では、最後に手動で開始したエンジンです。
- 「{{label:Board.Analysis.CheckThreat}}」をクリックする（または「{{label:Settings.Keybinds.Actions.TOGGLE_THREAT_MODE}}」のショートカットを押す）と、相手の脅威を分析します。
- カードの手順数の選択で 1～5 の手順を選びます。「{{label:Board.Analysis.EngineSettings}}」では、探索の上限や UCI オプションなど、タブごとの設定を調整できます。
- エンジンのカードを 6 つの点のつまみ（{{label:Board.Analysis.ReorderEngine}}）でドラッグすると、順番を変えたり、独立したウィンドウとして盤の上に引き出したりできます。つまみをクリックするとキーボードで動かせます。戻すには、「{{label:Board.Area.ReturnToEngines}}」をクリックするか、ウィンドウをタブの一覧（または「{{label:Board.Tabs.Analysis}}」の見出し）の上にドラッグします。ウィンドウのエンジン名をクリックすると、同じ場所に別のエンジンを表示できます。 エンジンを別の画面に表示するには、グリップのメニューまたはウィンドウの見出しで「{{label:Board.SecondWindow.Move}}」を選びます（狭いウィンドウでは幅を広げると表示されます）。2 つ目のウィンドウについては「分析盤、変化、コメント、矢印」で説明しています。
- エンジンが失敗したときは、「{{label:Board.Analysis.RetryEngine}}」の横の「{{label:Board.Analysis.Logs}}」をクリックして UCI の通信を確認します。動作中のエンジンでは、同じボタンがカードの「{{label:Board.Analysis.EngineSettings}}」の中にあります。

盤に表示するエンジンの矢印は [[setting:arrows]]（{{label:Settings.Arrows}}）で設定します。ローカルエンジンは [[setting:engines-directory]] で設定したフォルダーに保存されます。
