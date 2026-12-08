---
id: puzzles
title: 戰術謎題與訓練
summary: 透過 ChessRiddle 線上訓練或離線謎題資料庫進行戰術練習。
source: 25b687a377ecd247
---

若要開始解題，請開啟 [[page:new-tab]] 並點擊 {{label:Home.Card.Puzzle.Title}}。

當 ChessRiddle 訓練可用時，您可以使用謎題面板頂端的來源選擇器在 {{label:Puzzle.Source.ChessRiddle}} 與 {{label:Puzzle.Source.Offline}} 之間切換（或點擊 {{label:Puzzle.Source.UseOffline}} 直接前往離線謎題）。

**{{label:Puzzle.Source.ChessRiddle}}** 需要已連線的 ChessRiddle 帳戶（您可以直接從謎題面板或在 [[page:accounts]] 上連線）：
- 在模式選單中選擇 {{label:Training.Tactics}}、{{label:Training.Positional}}、{{label:Training.Mixed}} 或 {{label:Training.Mistakes}}。局面題恰好走一步棋即可解答。
- 在 {{label:Training.Mixed}} 中，先判斷題目是戰術題還是局面題。猜錯會使這次嘗試判為錯誤。設定中的 {{label:Training.Settings.PositionalPercentage}} 決定混合題中局面題的比例。
- 在棋盤上輸入雙方的著法，然後送出您的解答。
- 點擊 {{label:Training.Settings.Title}} 選擇 {{label:Training.Settings.Difficulty}}、{{label:Training.Settings.Motif}}、{{label:Training.Settings.ShowSolutionLength}}、{{label:Training.Settings.ShowTimer}} 與 {{label:Training.Settings.TimerMode}}。
- 點擊 {{label:Training.Shortcuts.Title}}（或按 `?`）檢視訓練鍵盤快捷鍵。

**{{label:Puzzle.Source.Offline}}** 使用儲存在 [[setting:puzzles-directory]] 中的本機謎題資料庫：
- 開啟資料庫下拉選單並選擇 {{label:Common.AddNew}} 從目錄下載謎題資料庫，或點擊 {{label:Puzzle.ChooseLocalFolder}} 選取本機資料夾。
- 點擊 {{label:SideBar.Settings}}（齒輪圖示）設定 {{label:Puzzle.RatingRange}}、依 {{label:Puzzle.Theme}} 篩選，並切換 {{label:Puzzle.Progressive}}、{{label:Puzzle.HideRating}}、{{label:Puzzle.JumpToNextPuzzleImmediately}} 與 {{label:Puzzle.TrackPuzzleTime}}。
- {{label:Training.ReplyLabel}}（{{label:Training.Reply.Instant}}、{{label:Training.Reply.Normal}}或{{label:Training.Reply.Slow}}）決定你走棋後 Studio 等多久再走出對手的應著。它與殘局分頁中的設定相同。
- 使用 {{label:Puzzle.DeleteDatabase}} 移除所選的謎題資料庫。
