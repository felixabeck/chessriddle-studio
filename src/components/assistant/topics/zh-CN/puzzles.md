---
id: puzzles
title: 谜题与战术训练
summary: 使用 ChessRiddle 在线训练或离线谜题数据库解答战术题。
source: 25b687a377ecd247
---

要开始解题，请打开 [[page:new-tab]] 并点击 {{label:Home.Card.Puzzle.Title}}。

当 ChessRiddle 训练可用时，您可以使用谜题面板顶部的来源选择器在 {{label:Puzzle.Source.ChessRiddle}} 和 {{label:Puzzle.Source.Offline}} 之间切换（或点击 {{label:Puzzle.Source.UseOffline}} 直接进入离线谜题）。

**{{label:Puzzle.Source.ChessRiddle}}** 需要已连接的 ChessRiddle 账户（您可以直接在谜题面板中或在 [[page:accounts]] 中连接）：
- 在模式菜单中选择 {{label:Training.Tactics}}、{{label:Training.Positional}}、{{label:Training.Mixed}} 或 {{label:Training.Mistakes}}。局面题恰好走一步棋即可解答。
- 在 {{label:Training.Mixed}} 中，先判断题目是战术题还是局面题。猜错会使这次尝试判为错误。设置中的 {{label:Training.Settings.PositionalPercentage}} 决定混合题中局面题的比例。
- 在棋盘上输入双方的着法，然后提交您的解答。
- 点击 {{label:Training.Settings.Title}} 选择 {{label:Training.Settings.Difficulty}}、{{label:Training.Settings.Motif}}、{{label:Training.Settings.ShowSolutionLength}}、{{label:Training.Settings.ShowTimer}} 和 {{label:Training.Settings.TimerMode}}。
- 点击 {{label:Training.Shortcuts.Title}}（或按 `?`）查看训练键盘快捷键。

**{{label:Puzzle.Source.Offline}}** 使用保存在 [[setting:puzzles-directory]] 中的本地谜题数据库：
- 打开数据库下拉菜单并选择 {{label:Common.AddNew}} 从目录下载谜题数据库，或点击 {{label:Puzzle.ChooseLocalFolder}} 选择本地文件夹。
- 点击 {{label:SideBar.Settings}}（齿轮图标）设置 {{label:Puzzle.RatingRange}}、按 {{label:Puzzle.Theme}} 筛选，以及切换 {{label:Puzzle.Progressive}}、{{label:Puzzle.HideRating}}、{{label:Puzzle.JumpToNextPuzzleImmediately}} 和 {{label:Puzzle.TrackPuzzleTime}}。
- {{label:Training.ReplyLabel}}（{{label:Training.Reply.Instant}}、{{label:Training.Reply.Normal}}或{{label:Training.Reply.Slow}}）决定你走棋后 Studio 等多久再走出对手的应着。它与残局标签页中的设置相同。
- 使用 {{label:Puzzle.DeleteDatabase}} 移除所选的谜题数据库。
