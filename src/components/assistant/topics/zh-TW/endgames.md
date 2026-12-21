---
id: endgames
title: 殘局訓練
summary: 與 Studio 對弈理論殘局，Studio 用殘局庫檢查每一步著法。
source: 5dccc0c9b8c936f4
---

若要訓練殘局，請開啟 [[page:new-tab]] 並點擊 {{label:Home.Card.Endgames.Title}}。Studio 內建除一種之外所有殘局的殘局表，因此此分頁可離線使用；{{label:Endgames.Family.RookPawnRook}} 的殘局表只需下載一次。

在右側面板中選擇要練習的內容：
- {{label:Endgames.FamilyLabel}}：{{label:Endgames.Family.KingPawnKing}}、{{label:Endgames.Family.QueenPawn}}、{{label:Endgames.Family.RookPawn}}、{{label:Endgames.Family.BishopKnightMate}}、{{label:Endgames.Family.QueenRook}} 或 {{label:Endgames.Family.RookPawnRook}}。
- {{label:Endgames.RoleLabel}}：作為 {{label:Endgames.Attacker}}，您會得到一個勝勢局面，必須贏下它；作為 {{label:Endgames.Defender}}，您會得到一個少一兵或少一子的和棋局面，必須守住和棋。{{label:Endgames.Family.BishopKnightMate}} 和 {{label:Endgames.Family.QueenRook}} 沒有防守方角色。
- {{label:Endgames.LevelLabel}}：{{label:Endgames.Level.Easy}}、{{label:Endgames.Level.Medium}}、{{label:Endgames.Level.Hard}} 或 {{label:Endgames.Level.Any}}。越難的局面，只有一步棋能保住結果的時刻越多，丟掉結果的著法也越多。兵直接衝向升變的局面只出現在最簡單的難度。
- {{label:Endgames.ColourLabel}}：{{label:Endgames.White}}、{{label:Endgames.Black}} 或 {{label:Endgames.Random}}。這只決定您執哪一方。
- {{label:Training.ReplyLabel}}：{{label:Training.Reply.Instant}}、{{label:Training.Reply.Normal}}或{{label:Training.Reply.Slow}}。決定你走棋後 Studio 等多久再應著。

如果你在第一步之前或局面結束之後變更選項，會立即開始一個相符的局面。如果你已經在這個局面裡走過棋，Studio 會先詢問：{{label:Endgames.NewPosition}}開始一個相符的局面，{{label:Endgames.KeepPlaying}}保留棋盤上的局面。新的選項隨後用於下一個局面。

第一次選擇 {{label:Endgames.Family.RookPawnRook}} 時，{{label:Endgames.NewPosition}} 的位置會顯示其殘局表（33 MB）的卡片。點擊 {{label:Common.Install}}：下載完成後第一個局面開始，之後的練習可離線進行。在 {{label:Endgames.TechniqueLabel}} 中，進攻方選擇 {{label:Endgames.Technique.Lucena}}，防守方選擇 {{label:Endgames.Technique.Philidor}}、{{label:Endgames.Technique.Vancura}} 或 {{label:Endgames.Technique.ShortSide}}。

點擊 {{label:Endgames.NewPosition}}，然後在棋盤上走出您的著法。Studio 會以最頑強的防守或最具考驗的進攻來應對。作為進攻方，Studio 會一直爭取勝利：只要可以，它就避免兌子和重複局面。

如果某步棋丟掉了結果，對局會立即停止，Studio 會說明原因。然後您可以選擇：
- {{label:Endgames.TakeBack}}：撤回這步棋，嘗試另一步。
- {{label:Endgames.ShowMove}}：撤回這步棋，並以箭頭檢視一步正確著法。此局面隨後計為未解出。
- {{label:Endgames.NewPosition}}：離開此局面。

當結果已穩時，局面即為解出：進攻方在將死時，或子力變化後勝局仍在時；防守方在依規則和棋時、子力變化後和棋仍在時，Studio 已沒有辦法再考驗您時，或您已守住 40 步時。點擊 {{label:Endgames.NextPosition}} 進入下一個局面，或點擊 {{label:Endgames.Analyse}} 在分析棋盤上開啟這些著法。

頂端的數字顯示本次練習的結果：{{label:Endgames.Results.FirstTry}}、{{label:Endgames.Results.WithTakeBacks}} 與 {{label:Endgames.Results.NotSolved}}。

有了 AI 連線，你的個人教練可以讀取每個局面的情況：你走的著法、悔棋和顯示的著法。
