---
id: endgames
title: 残局训练
summary: 与 Studio 对弈理论残局，Studio 用残局库检查每一步着法。
source: 5dccc0c9b8c936f4
---

要训练残局，请打开 [[page:new-tab]] 并点击 {{label:Home.Card.Endgames.Title}}。Studio 自带除一种之外所有残局的残局表，因此该标签页可离线使用；{{label:Endgames.Family.RookPawnRook}} 的残局表只需下载一次。

在右侧面板中选择要练习的内容：
- {{label:Endgames.FamilyLabel}}：{{label:Endgames.Family.KingPawnKing}}、{{label:Endgames.Family.QueenPawn}}、{{label:Endgames.Family.RookPawn}}、{{label:Endgames.Family.BishopKnightMate}}、{{label:Endgames.Family.QueenRook}} 或 {{label:Endgames.Family.RookPawnRook}}。
- {{label:Endgames.RoleLabel}}：作为 {{label:Endgames.Attacker}}，您会得到一个胜势局面，必须赢下它；作为 {{label:Endgames.Defender}}，您会得到一个少一兵或少一子的和棋局面，必须守住和棋。{{label:Endgames.Family.BishopKnightMate}} 和 {{label:Endgames.Family.QueenRook}} 没有防守方角色。
- {{label:Endgames.LevelLabel}}：{{label:Endgames.Level.Easy}}、{{label:Endgames.Level.Medium}}、{{label:Endgames.Level.Hard}} 或 {{label:Endgames.Level.Any}}。越难的局面，只有一步棋能保住结果的时刻越多，丢掉结果的着法也越多。兵直接冲向升变的局面只出现在最简单的难度。
- {{label:Endgames.ColourLabel}}：{{label:Endgames.White}}、{{label:Endgames.Black}} 或 {{label:Endgames.Random}}。这只决定您执哪一方。
- {{label:Training.ReplyLabel}}：{{label:Training.Reply.Instant}}、{{label:Training.Reply.Normal}}或{{label:Training.Reply.Slow}}。决定你走棋后 Studio 等多久再应着。

如果你在第一步之前或局面结束之后更改选项，会立即开始一个相符的局面。如果你已经在这个局面里走过棋，Studio 会先询问：{{label:Endgames.NewPosition}}开始一个相符的局面，{{label:Endgames.KeepPlaying}}保留棋盘上的局面。新的选项随后用于下一个局面。

第一次选择 {{label:Endgames.Family.RookPawnRook}} 时，{{label:Endgames.NewPosition}} 的位置会显示其残局表（33 MB）的卡片。点击 {{label:Common.Install}}：下载完成后第一个局面开始，之后的练习可离线进行。在 {{label:Endgames.TechniqueLabel}} 中，进攻方选择 {{label:Endgames.Technique.Lucena}}，防守方选择 {{label:Endgames.Technique.Philidor}}、{{label:Endgames.Technique.Vancura}} 或 {{label:Endgames.Technique.ShortSide}}。

点击 {{label:Endgames.NewPosition}}，然后在棋盘上走出您的着法。Studio 会以最顽强的防守或最具考验的进攻来应对。作为进攻方，Studio 会一直争取胜利：只要可以，它就避免兑子和重复局面。

如果某步棋丢掉了结果，对局会立即停止，Studio 会说明原因。然后您可以选择：
- {{label:Endgames.TakeBack}}：撤回这步棋，尝试另一步。
- {{label:Endgames.ShowMove}}：撤回这步棋，并以箭头查看一步正确着法。此局面随后计为未解出。
- {{label:Endgames.NewPosition}}：离开此局面。

当结果已稳时，局面即为解出：进攻方在将杀时，或子力变化后胜局仍在时；防守方在按规则和棋时、子力变化后和棋仍在时，Studio 已没有办法再考验您时，或您已守住 40 步时。点击 {{label:Endgames.NextPosition}} 进入下一个局面，或点击 {{label:Endgames.Analyse}} 在分析棋盘上打开这些着法。

顶部的数字显示本次练习的结果：{{label:Endgames.Results.FirstTry}}、{{label:Endgames.Results.WithTakeBacks}} 和 {{label:Endgames.Results.NotSolved}}。

有了 AI 连接，你的个人教练可以读取每个局面的情况：你走的着法、悔棋和显示的着法。
