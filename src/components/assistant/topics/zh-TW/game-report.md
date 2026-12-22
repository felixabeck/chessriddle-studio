---
id: game-report
title: 對局覆盤與報告
summary: 使用本機引擎分析對局，檢視準確度、評估與用時圖表、開局與開局庫提示，以及棋盤上的關鍵時刻。
source: d2ec57a4ccd58850
---

對局報告會以本機西洋棋引擎分析主變中的每一步棋，並將結果整理成引導式的對局覆盤。

若要產生報告，請在分析棋盤中開啟一局棋，切換至 {{label:Board.Analysis.Report}} 分頁，然後點擊 {{label:Board.Analysis.GenerateReport}}（或按下快捷鍵 {{label:Settings.Keybinds.Actions.GENERATE_REPORT}}）。

在 {{label:Board.Analysis.GenerateReport}} 對話方塊中：
- 選擇一個本機 {{label:Common.Engine}}。若尚未安裝，請前往 [[page:engines]] 新增。
- 設定每步棋的搜尋限制（深度、時間或節點數）。
- 在 {{label:Board.Analysis.MarkMoves}} 中選擇主線上的哪些着法獲得着法品質符號（`!!`、`!`、`!?`、`?!`、`?`、`??`）：{{label:Settings.ReviewMarks.Unmarked}} 保留你自己加上的標記，{{label:Settings.ReviewMarks.Unannotated}} 只標記你未加註釋的對局（只要對局包含你的任何註釋或符號，就算已註釋對局），{{label:Settings.ReviewMarks.All}} 也會替換你的標記，{{label:Settings.ReviewMarks.None}} 不寫入任何標記。如果你更改或刪除了覆盤寫入的標記，以你的決定為準：之後的覆盤只有在使用 {{label:Settings.ReviewMarks.All}} 時才會重新寫入被刪除的標記，而刪除標記會讓對局算作已註釋。覆盤的標記以及你對它們的更改只在儲存並重新開啟對局前能與你自己的標記區分；之後覆盤會把對局中的所有標記當作你自己的標記，被刪除的標記也會被遺忘；Studio 會把這些標記顯示為對局的標記，而不是你的標記。評估在任何情況下都會儲存，而且無論對局中寫入了什麼，{{label:Board.Analysis.Report}} 都會顯示引擎的發現。同一選項也在 [[setting:review-marks]] 中，並且在顯示已儲存的覆盤時同樣適用。
- 開啟 {{label:Board.Analysis.ShowVariations}}，將較佳着法的變着加入棋譜記號中。
- 開啟 {{label:Board.Analysis.AnnotateNovelties}}，將離開參考資料庫的第一步棋標記為 `N`。此選項需在 [[page:library]] 中選取已就緒的參考資料庫。
- 點擊 {{label:Board.Analysis.Analyze}} 開始分析。

報告執行期間，可透過進度按鈕取消。編輯主變也會取消正在執行的報告。

完成後，{{label:Board.Analysis.Report}} 會顯示：
- 簡潔的標頭列，顯示引擎、搜尋限制與日期，旁側附有小型的 {{label:Board.Analysis.Report.Regenerate}} 按鈕。只有在目前沒有最新報告時，才會顯示 {{label:Board.Analysis.GenerateReport}} 按鈕。
- 若對局從均勢局面開始，記分板上方會顯示一句摘要；若從不均衡局面開局，則不顯示摘要句。
- 單一記分板，列出棋手姓名與等級分、作為核心數值的 {{label:Board.Analysis.Accuracy}}、{{label:Board.Analysis.Report.AverageLoss}}、各階段準確度，以及六列着法品質統計（數值為零時會淡化顯示）。點擊非零數字可跳轉至對應着法；將指標懸停或以鍵盤聚焦任一指標標籤，即可查看其說明。
- 附零線的 {{label:Board.Analysis.Report.Evaluation}} 圖表，懸停或鍵盤聚焦時會顯示說明。將指標停在圖表中的某步棋上，即可查看該步的評估與雙方的勝率；引擎提供時也會顯示和棋機率。當至少半數着法帶有時鐘時間時，圖表下方會出現 {{label:Board.Analysis.Report.TimeUsage}} 長條圖；點擊任一長條即可跳至該步棋。
- 開局與開局庫區塊，顯示開局名稱、新着（`N`，若有）以及僅針對您這一側的開局庫提示——依棋手姓名比對 [[page:accounts]] 中已連結的 Lichess、Chess.com 或別名帳號來判斷您的一側；若無名稱相符，則以棋盤下方的一側為準（翻轉棋盤會改變該側）。它會指出您在何處離開開局庫（點擊可附帶箭頭聚焦該局面），或您一路跟隨到哪一步。若無法完整讀取開局庫檔案，僅會顯示一行淡色文字：{{label:Board.Analysis.Report.RepertoireIncomplete}}
- {{label:Board.Analysis.Report.KeyMoments}}：列出引擎的發現以及你自己標記的着法（你自己的唯一着法標記 `□` 也算；只有註釋的着法不算關鍵時刻）。有趣着法標記 `!?` 不構成關鍵時刻，無論是引擎的還是你的。在你更改或刪除了覆盤標記的着法上，只算你的標記：刪除的標記會把該着法移出，更改後的標記只有在你的新標記構成關鍵時刻時才保留它。關閉 {{label:Board.Analysis.Report.ShowInaccuracies}} 可以略去僅因不精確着法（`?!`）而成為關鍵時刻的着法；棋譜、計數和圖表仍保留它們，並且會記住你的選擇。在你標記過的對局中，當你的標記與引擎不同時，該列會以 {{label:Board.Analysis.Report.JudgementYou}} 和 {{label:Board.Analysis.Report.JudgementEngine}} 同時顯示兩者。如果 Studio 不知道標記是你加的，例如在匯入的對局中或對局儲存並重新開啟之後，該列會改用 {{label:Board.Analysis.Report.JudgementGame}}。你的一側僅依棋手姓名識別（不同於開局庫提示，後者在姓名不符時會改用棋盤下方的一側）。對手的着法只會在引擎給出失誤或大錯（`?` 或 `??`）或帶有你自己的 `?`、`??`、`!`、`!!` 或 `□` 時出現，並標示 {{label:Board.Analysis.Report.Tag.Opponent}} 以及你是否抓住了機會。只要覆盤仍為最新結果，六列着法品質統計、點擊數字跳轉與圖表都會依循覆盤自身的標記（圖表會標記每個關鍵時刻）。點擊任一列即可前往該步棋之前的局面，讓棋盤上的兩個箭頭（實際着法與較佳着法）都從該格出發。使用 {{label:Board.Analysis.Report.PreviousMoment}} 與 {{label:Board.Analysis.Report.NextMoment}} 依序瀏覽，或依 {{label:Board.Analysis.Report.FilterBoth}}、{{label:Board.Analysis.Report.FilterWhite}} 或 {{label:Board.Analysis.Report.FilterBlack}} 篩選。關鍵時刻亦會顯示 {{label:Board.Analysis.Report.Tag.TurningPoint}} 或 {{label:Board.Analysis.Report.Tag.TimeTrouble}} 等標籤，以及當引擎變着能證實時的失誤類型。
- {{label:Board.Analysis.Report.Regenerate}} 旁邊的 {{label:MistakePractice.Title}} 會逐一帶你回顧自己的失誤和嚴重失誤（`?` 和 `??`）。棋盤顯示失誤前的局面和實際走的著法；記譜和引擎保持隱藏。走出更好的著法：只要報告不會將其標為不精確或更差，就算正確，而不只是引擎的首選。走錯後可以重試，或點擊 {{label:Training.ShowSolution}}。如果 Studio 不知道你是哪位棋手，請先選擇一方；結束時也可以練習另一方。不會儲存任何內容，對局保持不變。{{label:MistakePractice.BackToGame}} 結束練習。你更改或移除過標記的著法不會出現。
- 在你自己的 `?!`、`?` 與 `??` 時刻上，以及僅在對手的 `?` 或 `??` 時刻上，點擊 {{label:Board.Analysis.Report.Explain}} 可聚焦該局面並開啟 {{label:Board.Tabs.Coach}}，附上關於該時刻的問題。未設定任何 AI 連線時，此按鈕會隱藏。
- 存在 AI 連線且覆盤仍然有效時，{{label:Board.Analysis.Report.Regenerate}} 旁邊會出現 {{label:Board.Analysis.Report.Debrief}}。覆盤會和你一起看過這盤棋：教練把你的註解當作你在用引擎之前的想法來讀，用引擎核對它的說法，選出最關鍵的兩到四個時刻，並在教練頁面的 {{label:Coach.WriteAccess.Title}} 中開啟 {{label:Coach.WriteAccess.GameNotes}} 時把它們寫進這盤棋的筆記。你自己寫的筆記，它只做補充；你自己的文字只有在你同意後才會被取代。修改會顯示在回答下方，可用 {{label:Coach.Notebook.Changes.Action.Undo}} 復原；對局本身不會被寫入任何內容。如果對話中已有訊息，Studio 會先問你要開始新對話、在目前對話中繼續，還是暫不。

Studio 會在這台電腦上保留每局棋的最新報告。再次開啟該對局時，這份報告會自動開啟，或者開啟 Studio 在背景為你自己的對局產生的報告。它只是顯示：不會向對局寫入任何內容，你自己的標記也會保留。其中的更好變化帶有小的引擎圖示；可用 [[setting:review-lines]] 關閉。為這樣的變化加入著法或評註後，它就成為你自己的變化，並隨對局儲存。要將整個報告儲存到對局，請點選「{{label:Board.Analysis.Report.SaveToGame}}」。在記譜的檢視選項中，「{{label:Notation.ShowEngineLines}}」和「{{label:Notation.ShowEngineMarks}}」會隱藏報告加入的內容，你自己的變化和標記保持不變。開局庫檔案不會自動開啟報告。

若之後編輯了對局，請以 {{label:Board.Analysis.GenerateReport}} 或 {{label:Board.Analysis.Report.Regenerate}} 重新產生報告，以更新覆盤內容。
