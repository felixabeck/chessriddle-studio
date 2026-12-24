---
id: play-against-engine
title: 与引擎对弈
summary: 配置与本地引擎或另一位棋手的对局、设置时限和开局库，并从任意局面开始对弈。
source: 99ededc7612811bf
---

要开始对弈，请打开 [[page:new-tab]] 并点击 {{label:Home.Card.PlayChess.Button}}。您也可以点击分析棋盘顶部栏中的 {{label:Board.Action.PlayFromHere}}，或右键点击记谱中的某个着法，从任意局面开始对弈。

开始对弈前：
- 为每一方选择 {{label:Board.Opponent.Human}}（填写姓名）或 {{label:Common.Engine}}（从 [[page:engines]] 中选择已安装的引擎并调整本局的 UCI 选项）。
- 点击 {{label:Board.Action.ChangeColors}} 交换白方和黑方。
- 在{{label:Board.Opponent.TimeSettings}}中，人类一方选择{{label:GoMode.Time}}（含{{label:GoMode.Time}}和{{label:Board.Opponent.Increment}}）或{{label:Board.Opponent.Unlimited}}。引擎一方选择{{label:Board.Opponent.PerMove}}时，每步思考固定时间（若不更改则为 3 秒，也可改为深度或节点数）；选择{{label:Board.Opponent.Clock}}时，它像人类一样用棋钟下棋。双方都用时钟下棋时，{{label:Board.Opponent.SameTimeControl}} 让双方时间保持一致：更改一方的时间时，另一方的时间也会随之更改。引擎使用 {{label:Board.Opponent.PerMove}} 时不显示此选项，因为该引擎保留自己的时间。
- 对于引擎一方，{{label:Board.Opponent.Strength}} 提供 {{label:Board.Opponent.FullStrength}} 或 {{label:Board.Opponent.LimitedStrength}}。选择 {{label:Board.Opponent.LimitedStrength}} 时，可用滑块设置引擎下棋的等级分，例如约 1500 Elo。只有支持限制棋力的引擎（如 Stockfish）才会显示。引擎的 CPU 线程数和哈希大小位于 {{label:Board.Opponent.AdvancedSettings}} 中。Maia 没有全力模式：它的滑块设置所模仿真人的 Lichess 等级分。
- 可选勾选 {{label:Board.Opponent.EnableOpeningBook}}，选择一个 {{label:Board.Opponent.OpeningBookFile}}，并设置 {{label:Board.Opponent.OpeningBookMaxPlies}}。PGN 或 EPD 开局库会随机决定对局的开头；如果您从自己设置的局面或着法开始，则不使用它。
- 如果想从自定义局面开始对弈，请在开始前打开棋盘顶部栏的 {{label:Board.Action.More}} 菜单并选择 {{label:Board.Action.EditPosition}}（或按 `E`）。
- 点击 {{label:Board.Opponent.StartGame}} 开始对局。

对弈过程中：
- 棋手对阵引擎时支持预走棋（Premove）。
- 使用棋盘顶部栏中的 {{label:Board.Action.TakeBack}} 撤销您的上一步棋。
- 点击 {{label:Board.Opponent.Resign}}（在引擎对引擎对局中为 {{label:Board.Opponent.Abort}}）结束对局。
- 随时点击 {{label:Board.Analysis.Analyze}} 将标签页切换为分析模式，或点击 {{label:Board.Analysis.Logs}} 查看引擎日志。
- 对局结束后，点击 {{label:Home.NewGame}} 设置新对局。

要将对局复制为 PGN，请在 {{label:Board.Action.More}} 菜单中选择 {{label:Board.Action.CopyPgn}}（`Ctrl/Cmd+K`）。在对局开始前或结束后，{{label:Board.Action.PasteGame}}（棋盘获得焦点时按 `Ctrl/Cmd+V`）会在新的分析标签页中打开剪贴板中的 PGN 或 FEN。对局进行中无法使用。
