---
id: play-against-engine
title: エンジンと対局する
summary: ローカルエンジンやほかの人との対局を設定し、持ち時間と定跡ブックを決め、好きな局面から対局します。
source: 99ededc7612811bf
---

対局を始めるには、[[page:new-tab]] を開いて「{{label:Home.Card.PlayChess.Button}}」をクリックします。分析盤の好きな局面から対局することもできます。盤の上部バーの「{{label:Board.Action.PlayFromHere}}」をクリックするか、棋譜の手を右クリックします。

対局を始める前に:
- それぞれの側で「{{label:Board.Opponent.Human}}」（名前を入力）または「{{label:Common.Engine}}」（[[page:engines]] のインストール済みエンジンを選び、この対局用の UCI オプションを調整）を選びます。
- 「{{label:Board.Action.ChangeColors}}」をクリックすると、白と黒が入れ替わります。
- 「{{label:Board.Opponent.TimeSettings}}」で、人間の側は「{{label:GoMode.Time}}」（{{label:GoMode.Time}}と{{label:Board.Opponent.Increment}}を設定）または「{{label:Board.Opponent.Unlimited}}」を選びます。エンジンの側は、1 手ごとに決まった時間だけ考える「{{label:Board.Opponent.PerMove}}」（変更しなければ 3 秒。代わりに深さやノード数も指定可）か、人間と同じように時計で指す「{{label:Board.Opponent.Clock}}」を選びます。両者が時計で指すときは、「{{label:Board.Opponent.SameTimeControl}}」で時間が常に同じになり、片方の時間を変えるともう片方も変わります。エンジンが「{{label:Board.Opponent.PerMove}}」で指す間は、そのエンジンが独自の時間を使うため、この項目は表示されません。
- エンジンの側では、「{{label:Board.Opponent.Strength}}」で「{{label:Board.Opponent.FullStrength}}」または「{{label:Board.Opponent.LimitedStrength}}」を選べます。「{{label:Board.Opponent.LimitedStrength}}」では、スライダーでエンジンのレーティングを決めます。たとえば約 1500 Elo です。この項目は、Stockfish のように強さの制限に対応したエンジンでだけ表示されます。エンジンの CPU スレッド数とハッシュサイズは「{{label:Board.Opponent.AdvancedSettings}}」にあります。Maia には「最大の強さ」の設定がありません。スライダーは、Maia がまねる人間の Lichess レーティングを決めます。
- 必要なら「{{label:Board.Opponent.EnableOpeningBook}}」にチェックを入れ、「{{label:Board.Opponent.OpeningBookFile}}」を選び、「{{label:Board.Opponent.OpeningBookMaxPlies}}」を設定します。PGN または EPD のブックは対局の開始局面をランダムに決めます。自分で設定した局面や手順から始める場合は使われません。
- 自分で作った局面から対局したいときは、始める前に盤の上部バーの「{{label:Board.Action.More}}」メニューで「{{label:Board.Action.EditPosition}}」を使います（または `E` を押します）。
- 「{{label:Board.Opponent.StartGame}}」をクリックして始めます。

対局中は:
- 人間としてエンジンと対局するときは、先行入力（プレムーブ）を使えます。
- 盤の上部バーの「{{label:Board.Action.TakeBack}}」で、自分の最後の手を戻します。
- 「{{label:Board.Opponent.Resign}}」（エンジン同士の対局では「{{label:Board.Opponent.Abort}}」）をクリックすると、対局が終わります。
- いつでも「{{label:Board.Analysis.Analyze}}」をクリックしてタブを分析モードに切り替えられます。「{{label:Board.Analysis.Logs}}」ではエンジンのログを確認できます。
- 対局が終わったら、「{{label:Home.NewGame}}」をクリックして次の対局を設定します。

対局を PGN としてコピーするには、「{{label:Board.Action.More}}」メニューで「{{label:Board.Action.CopyPgn}}」を選びます（`Ctrl/Cmd+K`）。対局の前後には、「{{label:Board.Action.PasteGame}}」（盤にフォーカスがあるときは `Ctrl/Cmd+V`）で、クリップボードの PGN または FEN を新しい分析タブで開けます。対局中は使えません。
