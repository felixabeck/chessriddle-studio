---
id: puzzles
title: 戰術謎題與訓練
summary: 透過 ChessRiddle 線上訓練或離線謎題資料庫進行戰術練習。
source: 2d4ef8ea80d2d71b
---

若要開始解題，請開啟 [[page:new-tab]] 並點擊 {{label:Home.Card.Puzzle.Title}}。

當 ChessRiddle 訓練可用時，您可以使用謎題面板頂端的來源選擇器在 {{label:Puzzle.Source.ChessRiddle}} 與 {{label:Puzzle.Source.Offline}} 之間切換（或點擊 {{label:Puzzle.Source.UseOffline}} 直接前往離線謎題）。 選擇器還提供 {{label:Puzzle.Source.Lessons}}，即使 ChessRiddle 訓練無法使用也會顯示。

**{{label:Puzzle.Source.ChessRiddle}}** 需要已連線的 ChessRiddle 帳戶（您可以直接從謎題面板或在 [[page:accounts]] 上連線）：
- 在模式選單中選擇 {{label:Training.Tactics}}、{{label:Training.Positional}}、{{label:Training.Mixed}} 或 {{label:Training.Mistakes}}。局面題恰好走一步棋即可解答。
- 在 {{label:Training.Mixed}} 中，先判斷題目是戰術題還是局面題。猜錯會使這次嘗試判為錯誤。設定中的 {{label:Training.Settings.PositionalPercentage}} 決定混合題中局面題的比例。
- 三種模式訓練在腦中看棋盤。所需資訊在訓練欄下方的面板中；送出後，引擎會出現在那裡。
  - {{label:Training.PreMoves}}：面板列出剛走的著法，但棋盤仍顯示這些著法之前的局面。請解答它們所到達的局面。
  - {{label:Training.Pieceless}}：棋盤是空的，面板列出棋子。{{label:Training.ShowPieces}} 會顯示它們。
  - {{label:Training.OpeningBlunder}}：{{label:Training.OpeningMoves}} 清單中有一步是對手的錯誤。先選取它，再輸入反駁著法。開啟 {{label:Training.ShowOpeningMoves}} 後，棋盤會跟隨清單。透過清單上方的 {{label:Training.Opening.All}}，可以只訓練某一個開局或變例。
  - 點選面板標題列中的 {{label:Training.Voice.TurnOn}}，語音會讀出著法或棋子。按`空白鍵`播放或暫停。在你輸入著法之前，方向鍵在清單中移動。語音使用英語。
  - 顯示棋子或著法，或請求提示，都會使本次嘗試不計分。
- 在{{label:Training.Evaluation.Mode}}中不走子。用棋盤旁的評估條或面板中的數字，從 -5 到 +5 估計引擎的評估。正值對白方有利。你的估計可以與實際值相差 40%，且至少允許相差 0.7 兵。{{label:Training.Settings.ShowMoves}} 在這裡不影響等級分。
- 在{{label:Training.Conversion.Mode}}中你的局面明顯更好，在{{label:Training.Resistance.Mode}}中你的局面較差。找出最強的一步。兩種模式都只走一步，這一步最多可以比最佳著法差 1 兵，並且都計入你的局面等級分。
- 完成局面題以及{{label:Training.Evaluation.Mode}}、{{label:Training.Conversion.Mode}}或{{label:Training.Resistance.Mode}}題後，如果 chessriddle.com 有相應文字，{{label:Training.Explanation.Title}}會用文字說明答案為什麼正確。點擊旁邊的著法即可在棋盤上查看。戰術題的講解只有在你的第一步走錯，或未輸入著法就選擇「{{label:Training.ShowSolution}}」時才會顯示。
- 在棋盤上輸入雙方的著法，然後送出您的解答。
- 有 AI 連線時，{{label:Training.CoachFeedback}} 讓教練查看你目前這一輪的題目。教練能看到你提交的每個變例以及題目做錯的原因。每道題之後都可以給教練寫一則簡短備註：做錯後點擊 {{label:Training.Note.Title}}，做對後點擊 {{label:Training.Note.Add}}，或按 `N`。在設定中開啟 {{label:Training.Settings.AskNote}} 後，做錯題再繼續時備註會自動開啟；點擊 {{label:TrainingRun.Skip}} 則不寫備註直接繼續。儲存備註不會啟動教練。你提出要求時，教練也可以撰寫、修改或刪除這樣的備註。你可以隨時請教練回顧你一週或任何其他期間的訓練：它會得到你的成績與前一期間的對照、你的所有備註以及沒做對的題目。連接 ChessRiddle 帳戶後，還包括你在 chessriddle.com、應用程式或其他電腦上的 Studio 中做過的題目。計分對決也算在內，已結束的競技場單獨列出，Riddle Streak 和不計分對決不包括在內。當教練提到你的某道題目時，點擊題號即可在分析棋盤上開啟它。
- 點擊 {{label:Training.Settings.Title}} 選擇 {{label:Training.Settings.Difficulty}}、{{label:Training.Settings.Motif}}、{{label:Training.Settings.ShowSolutionLength}}、{{label:Training.Settings.ShowTimer}} 與 {{label:Training.Settings.TimerMode}}。
- 點擊 {{label:Training.Shortcuts.Title}}（或按 `?`）檢視訓練鍵盤快捷鍵。

**{{label:Puzzle.Source.Offline}}** 使用儲存在 [[setting:puzzles-directory]] 中的本機謎題資料庫：
- 開啟資料庫下拉選單並選擇 {{label:Common.AddNew}} 從目錄下載謎題資料庫，或點擊 {{label:Puzzle.ChooseLocalFolder}} 選取本機資料夾。
- 點擊 {{label:SideBar.Settings}}（齒輪圖示）設定 {{label:Puzzle.RatingRange}}、依 {{label:Puzzle.Theme}} 篩選，並切換 {{label:Puzzle.Progressive}}、{{label:Puzzle.HideRating}}、{{label:Puzzle.JumpToNextPuzzleImmediately}} 與 {{label:Puzzle.TrackPuzzleTime}}。
- {{label:Training.ReplyLabel}}（{{label:Training.Reply.Instant}}、{{label:Training.Reply.Normal}}或{{label:Training.Reply.Slow}}）決定你走棋後 Studio 等多久再走出對手的應著。它與殘局分頁中的設定相同。
- 使用 {{label:Puzzle.DeleteDatabase}} 移除所選的謎題資料庫。
- 有了 AI 連線，你的個人教練可以讀取每道題的第一次結果：你走的著法、提示或顯示的解答，以及用時。

**{{label:Puzzle.Source.Lessons}}** 會像卡片一樣訓練你筆記本中帶有局面的課程：
- 棋盤只顯示局面和輪到哪方走；課程標題在你揭曉之前保持隱藏。
- 先想清楚局面，再走一步。之後棋盤會鎖定，直到你點擊 {{label:LessonTraining.Reveal}}。沒有著法序列的課程會直接進入 {{label:LessonTraining.Reveal}}。
- 揭曉後，你會看到標題、你的筆記和儲存的著法序列（你自己的著法作為變著），以及你的著法是否就是課程中的著法。棋盤恢復自由，引擎開始分析。
- 用 {{label:Board.Practice.Again}}、{{label:Board.Practice.Hard}}、{{label:Board.Practice.Good}} 或 {{label:Board.Practice.Easy}} 給自己評分，或按 1 到 4。掌握的課程出現得更少；評為 {{label:Board.Practice.Again}} 的課程會在同一輪稍後再次出現。
- 在頂部選擇 {{label:LessonTraining.AllGroups}} 或你的某個課程分組。
