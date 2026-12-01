---
id: ai-connections
title: Coach 與 AI 連線
summary: 連線 AI 供應商或本機模型，以啟用分析棋盤上的 Coach 與 Assistant。
source: 0fc7978f3ef381f3
---

AI 連線同時驅動 Coach（在分析棋盤上）與 Assistant。在 [[settings-category:coach]] ({{label:Settings.AI}}) 中管理您的連線。

連線也可以在 [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) 中從圖片讀出課程的局面：只傳送圖片，並且每個連線會先顯示一次提示。

若要新增連線，請在 [[settings-category:coach]] 中選擇以下選項之一：
- {{label:Settings.Coach.SignIn.ChatGpt}}：在瀏覽器中使用您的 ChatGPT 帳戶登入。
- {{label:Settings.Coach.SignIn.Grok}}：使用裝置代碼登入 Grok（非官方方式）。
- {{label:Settings.Coach.Connections.Add}}：輸入相容於 OpenAI 的基礎網址及選填的 API 金鑰。內建 OpenAI、Google Gemini、DeepSeek、Qwen、OpenRouter、Ollama 與 LM Studio 的預設組態。

金鑰與登入憑證儲存在您電腦的系統鑰匙圈中。一旦儲存了至少一項連線，Assistant 便會出現在 {{label:Menu.Help}} 選單 ({{label:Menu.Help.Assistant}}) 與導覽列 ({{label:Navigation.Assistant}}) 中。

在 [[setting:coach-model]] ({{label:Settings.Coach.Model}}) 中選擇連線、模型與推理強度。Coach 與 Assistant 皆使用這同一項選擇來回覆。任一面板中 {{label:Coach.Send}} 旁的模型按鈕會顯示目前回覆的模型並變更這同一項選擇；{{label:Coach.NewConversation}} 就在其旁邊。

在連線上使用 {{label:Settings.Coach.Connection.Check}} 可驗證連線並列出可用模型，或使用 {{label:Settings.Coach.Connection.Remove}} 將其移除。

在分析棋盤上使用 Coach：
- 開啟 {{label:Board.Tabs.Coach}} 分頁（或按下 {{label:Settings.Keybinds.Actions.COACH_TAB}} 快捷鍵）。
- Coach 需要本機西洋棋引擎來驗證其分析變化。請在 [[setting:coach-engine]] ({{label:Settings.Coach.Engine}}) 中選擇它使用的引擎，或在 [[page:engines]] ({{label:SideBar.Engines}}) 中安裝引擎。
- 針對目前局面提問。在向某個連線發送第一則訊息前，Studio 會顯示提示，列出即將傳送的內容（局面、目前對局 PGN、引擎分析、若有選取則包含參考資料庫著法統計，以及相符的開局庫變化）。
- 將滑鼠移至或點擊 Coach 回覆中的著法變化，即可在不更動對局的情況下於迷你棋盤預覽。點擊變化旁的 {{label:Coach.InsertLine}} 可將其插入為變例。

使用您的個人 Coach：
- 您的個人 Coach 了解您的訓練計畫和教材、筆記本、訓練紀錄與回顧以及已覆盤對局，並與您討論訓練、對局與進展。關於您的等級分，它採用所讀取的已覆盤對局中每個網站和每種時限下最新的帶等級分對局，並附上該對局的日期，因此舊的等級分會顯示為舊的。對於每份訓練教材，它知道標題、類型、領域、筆記、您是否已完成以及您記錄的時間，但從不知道其存放位置，也無法開啟教材本身。為資料附加檔案後，Coach 可以在其中搜尋，並讀取問題所需的部分。
- 在 [[page:personal-coach]] ({{label:PersonalCoach.Intro.Title}}) 的介紹卡片或側邊欄的 {{label:PersonalCoach.Title}} 模式中點擊 {{label:PersonalCoach.TurnOn}}，即可依 AI 連線分別開啟。可在 [[settings-category:coach]] ({{label:Settings.AI}}) → [[setting:coach-personal]] ({{label:Settings.Coach.PersonalCoach}}) 中依連線關閉。
- 開啟前，Studio 會顯示提示，列出每次提問傳送給該連線供應商的內容：您的問題與目前對話、Coach 的筆記、您的訓練計畫、焦點原則、訓練紀錄與回顧以及每次訓練所用的教材、您的訓練教材及其筆記、是否已完成和每份教材記錄的時間、Coach 查閱的筆記本條目與對局筆記、含日期、結果、對手姓名、雙方等級分以及對局在 Lichess、Chess.com 還是其他地方進行的已覆盤對局摘要（附上您在每個網站和每種時限下的最新等級分），以及目前開啟頁面顯示的內容。每次提問時 Studio 都會告知 Coach 目前開啟頁面顯示的內容。 當你在分析棋盤上提問時，問題還會傳送局面、帶有你註解的對局、你的開局庫檔案從該局面走的著法、這盤棋的復盤和你的對局筆記，以及引擎和這台電腦上你的參考資料庫對該局面的結果。當你詢問自己下過的對局時，Coach 會在你的已覆盤對局中查找它們，問題還會傳送這些對局：它們的著法、你在其中的註解、覆盤以及你為它們寫的對局筆記。當你把筆記匯入筆記本時，開始讀取後，其文字會分部分傳送給該服務商。當您把自己評註過的對局讀入為對局筆記時，您選擇的每一局會在您開始讀取後，連同您的評註一次一局地傳送給該提供者。當你要求讀取匯入文件中某張圖片的局面時，該圖片會傳送給該服務商。當問題需要你附加到訓練資料的檔案時，Coach 會讀取其中的部分內容，這些部分會連同檔名一起傳送給該供應商。
- 開啟後，點擊頂端列中的 {{label:Navigation.AskCoach}} 可在任何非分析頁面旁以 {{label:PersonalCoach.Title}} 模式開啟側邊欄（頂端的開關可在 {{label:PersonalCoach.Title}} 與 {{label:Assistant.Title}} 之間切換），或開啟 [[page:coach]] ({{label:SideBar.Coach}})。在分析棋盤上，{{label:Navigation.AskCoach}} 會開啟棋盤的 {{label:Board.Tabs.Coach}} 面板來回答局面問題。 在那裡是同一位教練、同一段對話：它也能看到這盤棋，用引擎核對變化，你也可以把它給出的變化插入對局。在棋盤上它需要一個引擎。對話屬於視窗而不屬於對局，重新啟動後就會消失；{{label:Board.Tabs.Coach}} 面板之前隨分頁儲存的對話，會在你關閉個人教練後重新出現。
- 在 [[page:coach]] → {{label:Coach.Section.MyGames}} 中，{{label:Coach.Insights.AskCoach}} 會詢問教練該區塊所顯示的對局（依其時間範圍與篩選條件）中有什麼重複出現；教練接著會讀取每盤一行，最多 100 盤。在 [[page:coach-training]] 中最新的每週回顧和最新的月度回顧上，{{label:Coach.Training.Review.Discuss}} 可以和教練討論這份回顧。兩者都只在開啟個人教練時出現。
- 您可以向教練詢問自己下過的對局，例如最近的對局、與某人的對局、某個開局或某段時間的對局：它會在您的已覆盤對局中查找，並讀取問題需要的對局，包括您的註解、覆盤和對局筆記。工作時，它會顯示何時在瀏覽您的對局以及正在讀取哪盤對局。只有已覆盤對局才能被找到：足夠長、不過長並且在覆盤時間範圍內的對局。
- Coach 會在 [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) 的 {{label:Coach.Notebook.Tab.CoachNotes}} 分頁中記錄筆記，並標示「{{label:Coach.Notebook.Badge.WrittenByCoach}}」。點擊回覆下方或 {{label:Coach.Notebook.Tab.CoachNotes}} 中的 {{label:Coach.Notebook.Changes.Action.Undo}} 可復原變更。
- 它只會提出訓練計畫建議；點擊回覆下方的 {{label:PersonalCoach.Proposal.Review}} 即可在 [[page:coach-training]] ({{label:Coach.Section.Training}}) 中開啟，並由您自己儲存。關閉視窗後對話不會保留。
