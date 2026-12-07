---
id: endgames
title: 殘局訓練
summary: 與 Studio 對弈理論殘局，Studio 用殘局庫檢查每一步著法。
source: 0ba0a5726350ee76
---

若要訓練殘局，請開啟 [[page:new-tab]] 並點擊 {{label:Home.Card.Endgames.Title}}。此分頁可離線使用：Studio 內建所需的殘局庫。

在右側面板中選擇要練習的內容：
- {{label:Endgames.FamilyLabel}}：{{label:Endgames.Family.KingPawnKing}}、{{label:Endgames.Family.QueenPawn}}、{{label:Endgames.Family.RookPawn}}、{{label:Endgames.Family.BishopKnightMate}} 或 {{label:Endgames.Family.QueenRook}}。
- {{label:Endgames.RoleLabel}}：作為 {{label:Endgames.Attacker}}，您會得到一個勝勢局面，必須贏下它；作為 {{label:Endgames.Defender}}，您會得到一個少一兵或少一子的和棋局面，必須守住和棋。兩種殺王殘局沒有防守方角色。
- {{label:Endgames.LevelLabel}}：{{label:Endgames.Level.Easy}}、{{label:Endgames.Level.Medium}}、{{label:Endgames.Level.Hard}} 或 {{label:Endgames.Level.Any}}。越難的局面需要越多步數，也有越多只有一步棋能保住結果的時刻。
- {{label:Endgames.ColourLabel}}：{{label:Endgames.White}}、{{label:Endgames.Black}} 或 {{label:Endgames.Random}}。這只決定您執哪一方。

點擊 {{label:Endgames.NewPosition}}，然後在棋盤上走出您的著法。Studio 會以最頑強的防守或最具考驗的進攻來應對。

如果某步棋丟掉了結果，對局會立即停止，Studio 會說明原因。然後您可以選擇：
- {{label:Endgames.TakeBack}}：撤回這步棋，嘗試另一步。
- {{label:Endgames.ShowMove}}：撤回這步棋，並以箭頭檢視一步正確著法。此局面隨後計為未解出。
- {{label:Endgames.NewPosition}}：離開此局面。

當結果已穩時，局面即為解出：進攻方在將死時，或子力變化後勝局仍在時；防守方在依規則和棋時、子力變化後和棋仍在時，或 Studio 已沒有辦法再考驗您時。點擊 {{label:Endgames.NextPosition}} 進入下一個局面，或點擊 {{label:Training.Analyse}} 在分析棋盤上開啟這些著法。

頂端的數字顯示本次練習的結果：{{label:Endgames.Results.FirstTry}}、{{label:Endgames.Results.WithTakeBacks}} 與 {{label:Endgames.Results.NotSolved}}。
