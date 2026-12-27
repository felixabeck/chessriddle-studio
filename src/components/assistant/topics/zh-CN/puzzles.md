---
id: puzzles
title: 谜题与战术训练
summary: 使用 ChessRiddle 在线训练或离线谜题数据库解答战术题。
source: 2d4ef8ea80d2d71b
---

要开始解题，请打开 [[page:new-tab]] 并点击 {{label:Home.Card.Puzzle.Title}}。

当 ChessRiddle 训练可用时，您可以使用谜题面板顶部的来源选择器在 {{label:Puzzle.Source.ChessRiddle}} 和 {{label:Puzzle.Source.Offline}} 之间切换（或点击 {{label:Puzzle.Source.UseOffline}} 直接进入离线谜题）。 选择器还提供 {{label:Puzzle.Source.Lessons}}，即使 ChessRiddle 训练不可用也会显示。

**{{label:Puzzle.Source.ChessRiddle}}** 需要已连接的 ChessRiddle 账户（您可以直接在谜题面板中或在 [[page:accounts]] 中连接）：
- 在模式菜单中选择 {{label:Training.Tactics}}、{{label:Training.Positional}}、{{label:Training.Mixed}} 或 {{label:Training.Mistakes}}。局面题恰好走一步棋即可解答。
- 在 {{label:Training.Mixed}} 中，先判断题目是战术题还是局面题。猜错会使这次尝试判为错误。设置中的 {{label:Training.Settings.PositionalPercentage}} 决定混合题中局面题的比例。
- 三种模式训练在脑中看棋盘。所需信息在训练栏下方的面板中；提交后，引擎会出现在那里。
  - {{label:Training.PreMoves}}：面板列出刚走的着法，但棋盘仍显示这些着法之前的局面。请解答它们所到达的局面。
  - {{label:Training.Pieceless}}：棋盘是空的，面板列出棋子。{{label:Training.ShowPieces}} 会显示它们。
  - {{label:Training.OpeningBlunder}}：{{label:Training.OpeningMoves}} 列表中有一步是对手的错误。先选中它，再输入反驳着法。开启 {{label:Training.ShowOpeningMoves}} 后，棋盘会跟随列表。通过列表上方的 {{label:Training.Opening.All}}，可以只训练某一个开局或变例。
  - 点击面板标题栏中的 {{label:Training.Voice.TurnOn}}，语音会读出着法或棋子。按`空格键`播放或暂停。在你输入着法之前，方向键在列表中移动。语音使用英语。
  - 显示棋子或着法，或请求提示，都会使本次尝试不计分。
- 在{{label:Training.Evaluation.Mode}}中不走子。用棋盘旁的评估条或面板中的数字，从 -5 到 +5 估计引擎的评估。正值对白方有利。你的估计可以与实际值相差 40%，且至少允许相差 0.7 兵。{{label:Training.Settings.ShowMoves}} 在这里不影响等级分。
- 在{{label:Training.Conversion.Mode}}中你的局面明显更好，在{{label:Training.Resistance.Mode}}中你的局面较差。找出最强的一步。两种模式都只走一步，这一步最多可以比最佳着法差 1 兵，并且都计入你的局面等级分。
- 完成局面题以及{{label:Training.Evaluation.Mode}}、{{label:Training.Conversion.Mode}}或{{label:Training.Resistance.Mode}}题后，如果 chessriddle.com 有相应文字，{{label:Training.Explanation.Title}}会用文字说明答案为什么正确。点击旁边的着法即可在棋盘上查看。战术题的讲解只有在你的第一步走错，或未输入着法就选择“{{label:Training.ShowSolution}}”时才会显示。
- 在棋盘上输入双方的着法，然后提交您的解答。
- 有 AI 连接时，{{label:Training.CoachFeedback}} 让教练查看你当前这一轮的题目。教练能看到你提交的每个变例以及题目做错的原因。每道题之后都可以给教练写一条简短备注：做错后点击 {{label:Training.Note.Title}}，做对后点击 {{label:Training.Note.Add}}，或按 `N`。在设置中开启 {{label:Training.Settings.AskNote}} 后，做错题再继续时备注会自动打开；点击 {{label:TrainingRun.Skip}} 则不写备注直接继续。保存备注不会启动教练。你提出要求时，教练也可以撰写、修改或删除这样的备注。你可以随时让教练回顾你一周或任何其他时段的训练：它会得到你的成绩与前一时段的对照、你的所有备注以及没做对的题目。连接 ChessRiddle 账户后，还包括你在 chessriddle.com、应用或其他电脑上的 Studio 中做过的题目。计分对决也算在内，已结束的竞技场单独列出，Riddle Streak 和不计分对决不包括在内。当教练提到你的某道题目时，点击题号即可在分析棋盘上打开它。
- 点击 {{label:Training.Settings.Title}} 选择 {{label:Training.Settings.Difficulty}}、{{label:Training.Settings.Motif}}、{{label:Training.Settings.ShowSolutionLength}}、{{label:Training.Settings.ShowTimer}} 和 {{label:Training.Settings.TimerMode}}。
- 点击 {{label:Training.Shortcuts.Title}}（或按 `?`）查看训练键盘快捷键。

**{{label:Puzzle.Source.Offline}}** 使用保存在 [[setting:puzzles-directory]] 中的本地谜题数据库：
- 打开数据库下拉菜单并选择 {{label:Common.AddNew}} 从目录下载谜题数据库，或点击 {{label:Puzzle.ChooseLocalFolder}} 选择本地文件夹。
- 点击 {{label:SideBar.Settings}}（齿轮图标）设置 {{label:Puzzle.RatingRange}}、按 {{label:Puzzle.Theme}} 筛选，以及切换 {{label:Puzzle.Progressive}}、{{label:Puzzle.HideRating}}、{{label:Puzzle.JumpToNextPuzzleImmediately}} 和 {{label:Puzzle.TrackPuzzleTime}}。
- {{label:Training.ReplyLabel}}（{{label:Training.Reply.Instant}}、{{label:Training.Reply.Normal}}或{{label:Training.Reply.Slow}}）决定你走棋后 Studio 等多久再走出对手的应着。它与残局标签页中的设置相同。
- 使用 {{label:Puzzle.DeleteDatabase}} 移除所选的谜题数据库。
- 有了 AI 连接，你的个人教练可以读取每道题的第一次结果：你走的着法、提示或显示的解答，以及用时。

**{{label:Puzzle.Source.Lessons}}** 会像卡片一样训练你笔记本中带有局面的课程：
- 棋盘只显示局面和轮到哪方走；课程标题在你揭晓之前保持隐藏。
- 先想清楚局面，再走一步。之后棋盘会锁定，直到你点击 {{label:LessonTraining.Reveal}}。没有着法序列的课程会直接进入 {{label:LessonTraining.Reveal}}。
- 揭晓后，你会看到标题、你的笔记和保存的着法序列（你自己的着法作为变着），以及你的着法是否就是课程中的着法。棋盘恢复自由，引擎开始分析。
- 用 {{label:Board.Practice.Again}}、{{label:Board.Practice.Hard}}、{{label:Board.Practice.Good}} 或 {{label:Board.Practice.Easy}} 给自己评分，或按 1 到 4。掌握的课程出现得更少；评为 {{label:Board.Practice.Again}} 的课程会在同一轮稍后再次出现。
- 在顶部选择 {{label:LessonTraining.AllGroups}} 或你的某个课程分组。
