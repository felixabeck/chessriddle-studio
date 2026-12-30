---
id: coach-notebook
title: 教練：你的筆記本
summary: 在 Studio 中整理你自己的西洋棋原則、局面課程、學習筆記與附帶失誤統計的對局筆記，提供每日自動備份與 Markdown 匯出。
source: f44b097d5d4167ff
---

開啟 [[page:coach]] ({{label:SideBar.Coach}}) 並切換至 [[page:coach-notebook]] ({{label:Coach.Section.Notebook}})，即可在同一個地方記錄你的西洋棋原則、局面課程、學習筆記與對局筆記。筆記本初始為空，所有資料都保留在這台電腦上，且無需 AI 連線即可使用。使用 AI 連線時，筆記本的部分內容會傳送給你的 AI 供應商，例如隨你向個人 Coach 提出的問題一起傳送。主題「Coach 與 AI 連線」列出了傳送的內容。

筆記本有四個帶計數的分頁：
- {{label:Coach.Notebook.Tab.Principles}}：你在對局中想遵循的規則與習慣。用靶心按鈕最多可將五條原則設為重點：重點原則的卡片上會顯示實心靶心與 {{label:Coach.Notebook.Badge.InFocus}}，卡片保持原位。載入清單時，重點原則排在前面。Studio 建議維持約三條；封存原則會將其移出重點。原則會依最近十份為其評分的對局筆記，顯示「在 M 局已評分對局中做到 N 局」。
- {{label:Coach.Notebook.Tab.Lessons}}：帶有可選著法序列與筆記的關鍵局面。點擊課程卡片上的 {{label:Coach.Notebook.Action.OpenInAnalysis}}，即可在新的分析分頁中開啟該局面與著法線。 點擊 {{label:LessonTraining.TrainLessons}}，即可在 {{label:Puzzle.Source.Lessons}} 中隱藏標題訓練帶有局面的課程。
- {{label:Coach.Notebook.Tab.Notes}}：自由格式的學習筆記、檢討心得與提醒。
- {{label:Coach.Notebook.Tab.GameNotes}}：對局結論、單步心得、原則評分，以及對局失誤統計表。

點擊 {{label:Coach.Notebook.Action.New}} 新增原則、課程或筆記，或點擊卡片上的 {{label:Coach.Notebook.Action.Edit}} 進行修改：
- 指定可選的分組標籤即可依分組標題整理卡片，未分組條目排在最前。現有分組會自動顯示為建議。
- 在課程中，可以在局面旁的棋盤上走出{{label:Coach.Notebook.Dialog.LineLabel}}的著法，或在輸入框中輸入。{{label:Coach.Notebook.Dialog.TakeBack}}會撤回最後一步。
- 筆記採用帶輕量格式的純文字：段落、`-` 與 `1.` 清單、`**粗體**`、`*斜體*`，以及用反引號包裹的行內程式碼。
- 使用搜尋框依標題、筆記、分組或來源篩選條目。
- 使用 {{label:Coach.Notebook.Action.Archive}} 隱藏不再使用的條目，開啟 {{label:Coach.Notebook.ShowArchived}} 可再次查看，並點擊 {{label:Coach.Notebook.Action.Restore}} 還原。{{label:Coach.Notebook.Action.Delete}} 會確認一次後永久刪除。

若要直接從分析棋盤儲存局面，請開啟頂部列中的 {{label:Board.Action.More}} 並選擇 {{label:Board.Action.SavePositionToNotebook}}。Studio 會自動填入目前選取的局面、棋盤方向、最多十步後續著法，以及來自對局標頭的來源，且不會更動原對局。

課程可以保存其局面的圖片，例如書籍或線上課程的截圖：
- 在課程對話框中，點選 {{label:Coach.Notebook.Picture.Paste}}（或在文字欄位外按 Ctrl/Cmd+V）或 {{label:Coach.Notebook.Picture.Choose}} 來選擇 JPEG、PNG 或 WebP 檔案。Studio 會把圖片隨課程儲存在這台電腦上，沒有 AI 連線也可以；在課程有局面之前，課程卡片會顯示這張圖片。{{label:Coach.Notebook.Picture.Remove}} 會把圖片從課程中移除。
- 要自己把局面擺到棋盤上，點選 {{label:Coach.Notebook.Dialog.SetUpPosition}}：從旁邊把棋子拖到棋盤上，把棋子拖出棋盤即可移除，選擇 {{label:Coach.Notebook.Dialog.SideToMove}}，然後點選 {{label:Coach.Notebook.SetUp.Apply}}。照著擺時，圖片就在棋盤旁邊。
- 有 AI 連線時，點選帶有連線名稱的按鈕來讀取局面。如果圖片看不出輪到哪方走，先設定 {{label:Coach.Notebook.Dialog.SideToMove}}；讀取會依你的選擇進行。第一張圖片傳送給某個連線之前，Studio 會詢問一次（{{label:Coach.Notebook.Picture.Notice.Title}}）。
- 局面會出現在 {{label:Coach.Notebook.Dialog.PositionLabel}} 中，{{label:Common.Undo}} 會恢復該欄位之前的內容。讀錯的棋子可以在該欄位中或用 {{label:Coach.Notebook.Dialog.SetUpPosition}} 更正。

有了 AI 連線，你可以把在別處記下的筆記（例如訓練文件）匯入筆記本：
- 開啟 {{label:Coach.Notebook.Menu.Label}} 選單並選擇 {{label:Coach.Notebook.Menu.Import}}。選擇 Word 文件（.docx）、文字檔（.txt）或 Markdown 檔（.md），或貼上文字。PDF 檔無法匯入。Word 文件中的圖片在文字中會變成 `[picture 1]`、`[picture 2]` 等，不會隨文字傳送；匯入期間，Studio 會把一份文件中最多 200 張圖片保存為小型副本。
- 對話框會顯示文字大小以及分成幾部分讀取。在你點擊寫有連線名稱的按鈕之前，什麼都不會傳送；點擊後，文字會分部分傳送給該服務商。如果該連線尚未同意教練說明，對話框會先提供 {{label:PersonalCoach.ShowNotice}}。
- 模型會用你自己的原話把筆記整理成原則、課程和筆記；如果筆記描述了你的訓練方式，它還會提出訓練計畫。它不會加入自己的建議。講到圖片中棋盤的提議會顯示那張圖片；點擊即可放大檢視。
- 接著，Studio 會標記筆記本中已有的建議，以及在文字中出現兩次的建議的後續副本；這些建議一開始是關閉的，第一份若尚未在筆記本中則保持開啟。模型也會標記內容相同或互相矛盾的建議，並附上理由。點擊 {{label:Coach.Import.SkipCompare}} 可在沒有模型標記的情況下開啟檢視。
- 在檢視中，逐一開啟或關閉建議，點擊 {{label:Coach.Import.Review.Edit}} 可修改標題、筆記、分組或類型。用 {{label:PersonalCoach.Proposal.Review}} 檢視建議的計畫，並在 {{label:Coach.Import.Review.NotImported}} 中查看被略去的內容。
- 要為這樣的提議加上局面，請點擊提議上寫有你的連線名稱的按鈕，或用提議上方的按鈕一次讀取所有圖片的局面。只有這時圖片才會逐張傳送給該服務商；{{label:Common.Stop}} 可停止讀取。讀出的局面會顯示在圖片旁的小棋盤上。可在 {{label:Coach.Notebook.Dialog.PositionLabel}} 中修改，或使用 {{label:Coach.Notebook.Dialog.SideToMove}} 或 {{label:Coach.Notebook.Dialog.FlipBoard}}，然後點擊 {{label:Coach.Import.Picture.Use}}：該提議會變成以此局面開啟的課程。{{label:Coach.Import.Picture.NoPosition}} 讓提議保持原樣，{{label:Coach.Import.Picture.UseAll}} 會按原樣使用每個讀出的局面。Studio 從不儲存圖片：課程只保留局面。
- {{label:Coach.Import.Save.Button}} 會一次把所有開啟的建議儲存為你自己的條目，來源中註明匯入、檔案（或貼上的文字）和日期。在此之前不會儲存任何內容，關閉檢視時會詢問一次。

無需更動對局，即可從分析棋盤撰寫對局筆記：
- 開啟 {{label:Board.Action.More}} 並選擇 {{label:Board.Action.GameNote}}，為目前開啟的對局撰寫或編輯筆記。
- 在 {{label:Board.Analysis.Report}} 面板的關鍵時刻點擊 {{label:Board.Analysis.Report.Note}}，為該步加入預先填妥的心得。
- 在主線著法上按右鍵並選擇 {{label:Coach.Notebook.GameNote.AddTakeaway}}，為該步加入心得。分支著法沒有此項目。
- 寫下 {{label:Coach.Notebook.GameNote.ConclusionLabel}}，為主線著法或整局加入帶有失誤類型的 {{label:Coach.Notebook.GameNote.TakeawaysLabel}}，並手動將重點原則標記為 {{label:Coach.Notebook.GameNote.Kept}}、{{label:Coach.Notebook.GameNote.Broken}} 或 {{label:Coach.Notebook.GameNote.NotRated}}。
- Studio 初始依介面語言提供四種預設失誤類型：{{label:Coach.Notebook.GameNote.DefaultCategory.OwnCandidateMissed}}、{{label:Coach.Notebook.GameNote.DefaultCategory.OpponentCandidateMissed}}、{{label:Coach.Notebook.GameNote.DefaultCategory.CalculationError}} 與 {{label:Coach.Notebook.GameNote.DefaultCategory.EvaluationError}}。在筆記對話框或統計表旁選擇 {{label:Coach.Notebook.GameNote.ManageCategories}}，即可新增、重新命名、調整順序或移除類別；重新命名會保留所有計數，移除則保留心得文字並清除其類別。
- 對局筆記屬於對局的著法，而不屬於特定檔案或資料庫位置。著法完全相同的兩盤對局會共用同一份筆記。若之後修改對局著法，修改後的對局會以無筆記狀態開始，原本的筆記仍保留在 {{label:Coach.Notebook.Tab.GameNotes}} 中。

有了 AI 連線，你自己評註過的對局無需重寫即可成為對局筆記：
- 在 {{label:Coach.Notebook.Tab.GameNotes}} 分頁中，點選 {{label:Coach.GameImport.Entry}}，然後從 {{label:Coach.Section.MyGames}} 中選擇一個對局來源。如果該連線尚未同意教練說明，對話框會先提供 {{label:PersonalCoach.ShowNotice}}。
- Studio 會查看這台電腦上該來源最新的 2000 局對局。只有屬於你、且包含至少 40 個字元你自己評註的對局才會被讀取。已有對局筆記的對局會被略過；著法相同的兩局只讀取較新的一局。整局過長時，只傳送主線及其上的全部評註，不帶變著；主線連同評註仍然過長的對局會被略過，而不會去掉評註傳送。對話框會顯示查看了多少局以及略過對局的原因。
- 在你點選寫有連線名稱的按鈕之前，不會傳送任何內容。之後，每一局會連同著法、棋譜標頭和你的評註一次一局地傳送給該提供者，每次最多 200 局。點選 {{label:Coach.GameImport.Stop}} 可停止；已讀取的對局會留在審閱中。
- 模型只使用你在評註中寫下的內容。它用你自己的話寫出結論和要點，不加入自己的評估或建議。只有當你的評註明確指出時，要點才會歸入你的某個失誤類型。舊對局不會得到原則評價。
- 在 {{label:Coach.GameImport.Review.Title}} 中，開啟或關閉每則建議的筆記，並編輯其結論和要點。下方清單顯示哪些對局沒有可記錄的內容，哪些無法讀取。
- 儲存按鈕會一次儲存所有已開啟的筆記。在此之前不會儲存任何內容，既有的對局筆記絕不會被覆寫，只要還有已開啟或正在編輯的筆記，關閉審閱時會詢問一次。下一次會繼續處理尚未讀取的對局。以前讀取過但沒有對局筆記的對局（沒有可記錄的內容，或你關閉了其筆記）會被略過並計數；勾選 {{label:Coach.GameImport.IncludeRead}} 可再次讀取。

有 AI 連線時，你另外記錄的對局（例如每局一行的記錄表）也能變成對局筆記：
- 在 {{label:Coach.Notebook.Tab.GameNotes}} 分頁中點擊 {{label:Coach.SheetImport.Entry}}，選擇你的對局來源，再選擇一個 Word、文字或 Markdown 檔案，或貼上文字。
- 在你點擊寫有連線名稱的按鈕之前，不會傳送任何內容。之後記錄表會分段傳送給該提供者。模型只會照抄你為每局寫的內容：所寫的日期、對手、執色和結果，把你關於這局的全部文字作為總結，並為你的文字提到的每一步寫一條要點。
- Studio 在這台電腦上依日期、對手、執色和結果在你的對局中找到每一局；你的對局不會被傳送。若有多局符合，由你選擇一局，儲存之前都可以變更。沒有日期的條目，必須在你最新的對局中恰好有一局符合。沒有對應對局的條目不會被儲存。
- 在 {{label:Coach.SheetImport.Review.Title}} 中開啟或關閉每條筆記並編輯。若某局已有對局筆記，文字會補充在其下方，檢查畫面會顯示結果。筆記中已有的文字不會再次加入，筆記的其餘內容保持不變。

使用 {{label:Coach.Notebook.Tab.GameNotes}} 分頁檢視筆記並找出規律：
- 依棋手姓名、結論與心得文字搜尋，編輯或刪除筆記，或在小棋盤上顯示心得的局面。
- 點擊 {{label:Common.OpenGame}} 可開啟你儲存的對局，並附有你的評註。只有在無法確定找到該對局時，Studio 才會開啟已儲存著法的複本。點擊心得上的 {{label:Coach.Notebook.Action.OpenInAnalysis}}，即可在該著法處開啟這盤對局。
- {{label:Coach.Notebook.Tally.Title}} 會在 {{label:Coach.Notebook.Tally.WindowLast10}}、{{label:Coach.Notebook.Tally.WindowLast30}} 或 {{label:Coach.Notebook.Tally.WindowAll}} 份對局筆記內依類別統計心得數量，並在數字旁繪製長條。當筆記包含不同用時的對局時，旁邊的按鈕可只統計所選用時。此選擇也適用於原則評分和訓練回顧。

開啟 {{label:Coach.Notebook.Menu.Label}} 選單以匯出或查看備份：
- 選擇 {{label:Coach.Notebook.Menu.Export}} 可將所有使用中條目、已封存條目附錄與你的對局筆記儲存為單一 Markdown 文件。文件也包含你的個人資料（含西洋棋經歷）、訓練計畫和訓練紀錄，以及你的題目備註。
- Studio 會在每天首次變更前自動建立每日備份，並保留最新的七份。在升級筆記本格式前，Studio 也會在備份資料夾另存一份備份。選單中會顯示最新備份的日期。
- 若筆記本檔案受損，Studio 會保持原檔不動，並提供兩項復原動作：還原最新的有效備份，或選擇 {{label:Coach.Notebook.Recovery.StartEmpty}}。兩項動作都會將受損檔案保留為獨立複本。
