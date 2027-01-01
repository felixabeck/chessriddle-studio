---
id: ai-connections
title: Coach 與 AI 連線
summary: 連線 AI 供應商或本機模型，以啟用 Coach。
source: 20317703c58b4ebd
---

AI 連線驅動 Coach，在每個頁面和棋盤上都可使用。您可以向它詢問自己的棋藝，也可以詢問 Studio 的用法。在 [[settings-category:coach]] ({{label:Settings.AI}}) 中管理您的連線。

連線也可以在 [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) 中從圖片讀出課程的局面：只傳送圖片，並且每個連線會先顯示一次提示。

若要新增連線，請在 [[settings-category:coach]] 中選擇以下選項之一：
- {{label:Settings.Coach.SignIn.ChatGpt}}：在瀏覽器中使用您的 ChatGPT 帳戶登入。需要 ChatGPT Plus 或 Pro 方案：ChatGPT 不允許其他應用程式使用免費帳戶。
- {{label:Settings.Coach.SignIn.Grok}}：使用裝置代碼登入 Grok（非官方方式）。
- {{label:Settings.Coach.Connections.Add}}：輸入相容於 OpenAI 的基礎網址及選填的 API 金鑰。內建 OpenAI、Google Gemini、DeepSeek、Qwen、OpenRouter、Ollama 與 LM Studio 的預設組態。教練每次提問都會傳送超過 20,000 個 token，這還不包括你自己的文字。因此 Ollama 或 LM Studio 中的本機模型需要至少 64,000 個 token 的上下文長度，請在該程式中設定。如果更小，提問會失敗，或者模型看不到其中一部分。

金鑰與登入憑證儲存在您電腦的系統鑰匙圈中。一旦儲存了至少一項連線，Coach 便會出現在 {{label:Menu.Help}} 選單 ({{label:Navigation.AskCoach}}) 與導覽列 ({{label:Navigation.AskCoach}}) 中。

在 [[setting:coach-model]] ({{label:Settings.Coach.Model}}) 中選擇連線、模型與推理強度。Coach 使用這項選擇來回覆。{{label:Coach.Send}} 旁的模型按鈕會顯示目前回覆的模型並變更這同一項選擇；{{label:Coach.NewConversation}} 就在其旁邊。

在連線上使用 {{label:Settings.Coach.Connection.Check}} 可驗證連線並列出可用模型，或使用 {{label:Settings.Coach.Connection.Remove}} 將其移除。

在分析棋盤上使用 Coach：
- 開啟 {{label:Board.Tabs.Coach}} 分頁（或按下 {{label:Settings.Keybinds.Actions.COACH_TAB}} 快捷鍵）。
- Coach 需要本機西洋棋引擎來驗證其分析變化。請在 [[setting:coach-engine]] ({{label:Settings.Coach.Engine}}) 中選擇它使用的引擎，或在 [[page:engines]] ({{label:SideBar.Engines}}) 中安裝引擎。
- 您可以詢問棋盤上的局面、整盤棋或您的訓練。只有當您的問題需要時，教練才會用引擎核對局面。
- 將滑鼠移至或點擊 Coach 回覆中的著法變化，即可在不更動對局的情況下於迷你棋盤預覽。點擊變化旁的 {{label:Coach.InsertLine}} 可將其插入為變例。

教練了解什麼、能做什麼：
- 教練了解您的訓練計畫和教材、筆記本、訓練紀錄與回顧以及已覆盤對局，並與您討論訓練、對局與進展。關於您的等級分，它採用所讀取的已覆盤對局中每個網站和每種時限下最新的帶等級分對局，並附上該對局的日期，因此舊的等級分會顯示為舊的。對於每份訓練教材，它知道標題、類型、領域、筆記、來源、系列、狀態以及您記錄的時間，但從不知道其存放位置，也無法開啟教材本身。為資料附加檔案後，教練可以在其中搜尋，並讀取問題所需的部分。
- 每個 AI 連線需接受一次教練說明：你用該連線發送的第一個問題會開啟說明，點擊{{label:PersonalCoach.Notice.Accept}}即發送該問題（在此之前不會傳送任何內容）。說明中列出會傳送給該連線提供者的內容；同樣的清單在本頁末尾。你也可以預先透過 [[page:personal-coach]] ({{label:PersonalCoach.Intro.Title}}) 的介紹卡片上的 {{label:PersonalCoach.ShowNotice}} 開啟說明，或在匯入對話框或已開始的操作針對尚未接受該說明的連線提供它時開啟。要為某個連線停用教練，請在 [[settings-category:coach]] ({{label:Settings.AI}}) 下移除該連線。當新的說明文字改變傳送內容時，教練會在你的下一個問題之前再次詢問；介紹卡片和教練面板會說明這一點。
- 點擊頂端列中的 {{label:Navigation.AskCoach}} 可在任何非分析頁面旁開啟帶有 Coach 的側邊欄，或開啟 [[page:coach]] ({{label:SideBar.Coach}})。在分析棋盤上，{{label:Navigation.AskCoach}} 會開啟棋盤的 {{label:Board.Tabs.Coach}} 面板。在那裡是同一位教練、同一段對話：它也能看到這盤棋，用引擎核對變化，你也可以把它給出的變化插入對局。要核對變化，它需要一個引擎。教練提到這盤棋中的某一步時，點擊它即可讓棋盤跳到這一步。 點擊側邊欄頂端的 {{label:Board.SecondWindow.Move}}，Coach 就會移到第二個視窗，並在您切換棋盤與頁面時一直留在那裡。問題和回答都可以選取並複製。對話屬於視窗而不屬於對局。Studio 會把它儲存在這台電腦上，所以重新啟動後它仍會開啟。{{label:Coach.NewConversation}} 旁邊的 {{label:Coach.Conversations}} 依日期列出先前的對話，可以開啟、重新命名或刪除，清單較長時還可以搜尋；開啟的先前對話會讀取目前開啟的對局。
- 當你第一次開啟側邊欄、而 Coach 還沒有關於你的筆記時，一張卡片會提議讓 Coach 了解你：{{label:PersonalCoach.Setup.Start}} 會開始幾個簡短的問題，關於你的目標、你的時間以及你的訓練方式，每個問題都可以跳過，之後 Coach 可以為你建議一份訓練計畫。{{label:PersonalCoach.Setup.NotNow}} 會收起這張卡片，{{label:PersonalCoach.Setup.Button}} 可以稍後開始這些問題。
- 在 [[page:coach]] → {{label:Coach.Section.MyGames}} 中，{{label:Coach.Insights.AskCoach}} 會詢問教練該區塊所顯示的對局（依其時間範圍與篩選條件）中有什麼重複出現；教練接著會讀取每盤一行，最多 100 盤。在 [[page:coach-training]] 中最新的每週回顧和最新的月度回顧上，{{label:Coach.Training.Review.Discuss}} 可以和教練討論這份回顧。兩者都會在存在 AI 連線時出現。
- 您可以向教練詢問自己下過的對局，例如最近的對局、與某人的對局、某個開局或某段時間的對局：它會在您的已覆盤對局中查找，並讀取問題需要的對局，包括您的註解、覆盤和對局筆記。工作時，它會顯示何時在瀏覽您的對局以及正在讀取哪盤對局。只有已覆盤對局才能被找到：足夠長、不過長並且在覆盤時間範圍內的對局。教練在回答中提到您的某盤對局時，旁邊的按鈕會打開這盤對局及其覆盤。
- 如果您的某盤對局還沒有覆盤，教練可以告訴您原因，您也可以請教練安排覆盤：一次最多 20 盤，也包括 12 個月以前的對局，關閉自動覆盤時同樣可以。您的引擎會在這台電腦的背景覆盤它們，並排在所有其他對局之前。稍後再問教練，就可以一起看結果。只有您自己下過的對局才能這樣覆盤。
- 教練把它對你的記憶保存在 [[page:coach]] → {{label:Coach.Section.Profile}}（{{label:Coach.Profile.Title}}）中：你的個人資料和{{label:Coach.Profile.CoachNotesTitle}}，它會主動保持更新，並在每次提問時讀取。你的西洋棋經歷也在那裡；教練會在問題需要時讀取它。當你要求時，或在你們討論之後，教練也會修改你自己的筆記本條目，並標記為「{{label:Coach.Notebook.Badge.ChangedByCoach}}」，它還會用你傳給它的文字建立訓練資料。在回答下方或{{label:Coach.Profile.CoachNotesTitle}}下方點擊{{label:Coach.Notebook.Changes.Action.Undo}}即可復原變更。在 [[page:coach]] → {{label:Coach.Section.MyGames}} 的 {{label:Coach.WriteAccess.Title}} 中開啟 {{label:Coach.WriteAccess.GameNotes}} 時，它也會自行寫對局筆記：你寫的筆記它只做補充，你自己的文字只有在你同意後才會被取代。一則回答做了多處修改時，{{label:Coach.Notebook.Changes.Action.UndoAll}} 會一併復原。
- 你能手動做的事，教練在你要求時都會做，你的要求就足夠了：關注中的原則、已封存的條目、錯誤類型、刪除筆記本條目、開啟對局、頁面或訓練器、開始練習，以及更改本頁末尾清單中列出的 Studio 設定。{{label:Coach.WriteAccess.Title}} 中的三個開關限定它還能寫入什麼；起初全部開啟。只要 {{label:Coach.WriteAccess.GameComments}} 處於開啟狀態，教練就會按你的要求在你儲存的對局和開局庫中撰寫評註、變化和著法符號，更改你的對局資訊，並新增對局、變化、章節和開局庫檔案。只有 {{label:Coach.WriteAccess.GameNotes}} 開啟時，它才會刪除對局筆記；只有 {{label:Coach.WriteAccess.Training}} 開啟時，它才會更改或刪除訓練教材。它的變更可以復原，但新的開局庫檔案、設定以及哪些對局算作你的對局除外，這些由你自己改回。它從不刪除檔案或資料庫，不改變你下過的著法，不花錢，也不更改它自己的連線和開關。除了傳送給你的 AI 連線提供者的內容，它只在一種情況下向 Studio 之外傳送資料：當你要求它檢查你的開局庫時，Studio 會把其中的局面傳送給 ChessDB，在你接受說明之前不會傳送任何內容。它會讀取你在開局庫練習、ChessRiddle Training、離線題目、殘局訓練器和座標訓練器中的練習紀錄。當你告訴它其他名稱下或其他資料庫中的對局是你的，它會在 [[page:coach]] 的 {{label:Coach.YourGames.Title}} 中加入這個名稱或開啟該來源；要改回來，你可以在那裡自己更改。你可以問它你的 ChessBase 開局庫在某個局面給出什麼：它只讀取你加入開局瀏覽器的開局庫（{{label:Board.Database.OpeningBooks}}），不讀取其他開局庫。
- 只要 {{label:Coach.WriteAccess.Title}} 中的 {{label:Coach.WriteAccess.Training}} 處於開啟狀態（起初即為開啟），教練就會自行儲存訓練計畫。關閉時，它只會提出建議；點擊回覆下方的 {{label:PersonalCoach.Proposal.Review}} 即可在 [[page:coach-training]] ({{label:Coach.Section.Training}}) 中開啟，並由你自己儲存。
- 點擊回覆下方的揚聲器（{{label:CoachVoice.Read}}）即可收聽回覆。第一次使用時，Studio 會提供語音程式和回覆所用語言的語音供下載；目前並非每種語言都有語音。[[setting:coach-read-aloud]] ({{label:Settings.Coach.ReadAloud}}) 決定何時自動朗讀回覆，[[setting:coach-voice-speed]] ({{label:Settings.Coach.VoiceSpeed}}) 決定朗讀速度。語音在這台電腦上執行。
- 點擊問題輸入框旁的麥克風（{{label:CoachVoice.Input.Start}}）即可說出問題，再次點擊或按 Enter 停止。一次錄音最長 2 分鐘。Studio 在這台電腦上把你說的話寫成文字並放入輸入框，你可以在那裡修改；只有在你送出時才會傳送。錄音不會保留。

**{{label:PersonalCoach.Notice.Title}}**

{{label:PersonalCoach.Notice.EveryQuestion.Title}}:
- {{label:PersonalCoach.Notice.EveryQuestion.Conversation}}
- {{label:PersonalCoach.Notice.EveryQuestion.Pictures}}
- {{label:PersonalCoach.Notice.EveryQuestion.Profile}}
- {{label:PersonalCoach.Notice.EveryQuestion.Notes}}
- {{label:PersonalCoach.Notice.EveryQuestion.Log}}
- {{label:PersonalCoach.Notice.EveryQuestion.Calendar}}
- {{label:PersonalCoach.Notice.EveryQuestion.Materials}}
- {{label:PersonalCoach.Notice.EveryQuestion.Games}}
- {{label:PersonalCoach.Notice.EveryQuestion.Overview}}
- {{label:PersonalCoach.Notice.EveryQuestion.Page}}

{{label:PersonalCoach.Notice.LookUp.Title}}:
- {{label:PersonalCoach.Notice.LookUp.Notebook}}
- {{label:PersonalCoach.Notice.LookUp.Background}}
- {{label:PersonalCoach.Notice.LookUp.Games}}
- {{label:PersonalCoach.Notice.LookUp.Repertoire}}
- {{label:PersonalCoach.Notice.LookUp.RepertoireCheck}}
- {{label:PersonalCoach.Notice.LookUp.PracticeSessions}}
- {{label:PersonalCoach.Notice.LookUp.AccountPuzzles}}
- {{label:PersonalCoach.Notice.LookUp.TrainingOptions}}
- {{label:PersonalCoach.Notice.LookUp.Settings}}
- {{label:PersonalCoach.Notice.LookUp.StudioHelp}}
- {{label:PersonalCoach.Notice.LookUp.OwnGames}}
- {{label:PersonalCoach.Notice.LookUp.Databases}}
- {{label:PersonalCoach.Notice.LookUp.OpeningBooks}}
- {{label:PersonalCoach.Notice.LookUp.File}}
- {{label:PersonalCoach.Notice.LookUp.Engine}}

{{label:PersonalCoach.Notice.Board.Title}}:
- {{label:PersonalCoach.Notice.Board.Position}}
- {{label:PersonalCoach.Notice.Board.Repertoire}}
- {{label:PersonalCoach.Notice.Board.Review}}
- {{label:PersonalCoach.Notice.Board.Engine}}

{{label:PersonalCoach.Notice.OnStart.Title}}:
- {{label:PersonalCoach.Notice.OnStart.Job}}
- {{label:PersonalCoach.Notice.OnStart.ImportNotes}}
- {{label:PersonalCoach.Notice.OnStart.GameNotes}}
- {{label:PersonalCoach.Notice.OnStart.TrackingSheet}}
- {{label:PersonalCoach.Notice.OnStart.Picture}}
- {{label:PersonalCoach.Notice.OnStart.PracticeFeedback}}
