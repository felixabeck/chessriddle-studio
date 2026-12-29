---
id: coach
title: 教練：你的對局與洞察
summary: 使用本地引擎在背景自動覆盤自己的對局，掌握跨對局統計洞察，並在不重新分析的情況下直接開啟已儲存的覆盤。
source: 28b33f6cbfabfda6
---

透過頁首中固定的連結開啟 [[page:coach]] ({{label:SideBar.Coach}})，檢討你自己的對局並追蹤其中的規律。檢討在本機以你自己的西洋棋引擎執行，你的對局和檢討結果都留在這台電腦上。在 Coach 頁面上，只有你透過 AI 連線使用時才會有內容傳給 AI 服務商：向你的個人 Coach 提出的問題，以及你在筆記本中用來讀出課程局面的棋盤圖片。匯入筆記本的筆記也會在你開始讀取後分部分傳送。你讀入為對局筆記的對局也會傳送，每局附帶你的評註，一次一局。當你要求讀取匯入文件中某張圖片的局面時，該圖片會被傳送。當問題需要你附加到訓練資料的檔案時，個人 Coach 會讀取其中的部分內容，這些部分會連同檔名一起傳送給供應商。 當你要求用其中的棋圖建立課程時，Coach 讀取的圖片也會傳送到那裡。匯入筆記時，筆記本中已有的原則、課程和筆記的標題與開頭也會一併傳送，以便找出重複。

視窗較小時，{{label:Coach.Section.MyGames}} 分為三個分頁：{{label:Coach.Insights.Title}}、{{label:Coach.Games.Title}} 和 {{label:Coach.Games.SetupTab}}。視窗較寬時，所有內容並排顯示。

在 {{label:Coach.YourGames.Title}} 下，Studio 會把你在 [[page:accounts]] 中已連結的 Lichess、Chess.com 或別名帳號，與你透過 {{label:Coach.YourGames.AddName}} 新增的棋手名稱結合起來。帳號合集與帳號資料庫會自動納入；資料庫或合集中的其他項目也可以作為對局來源手動開關。當對局雙方恰好只有一方符合你的名稱時，該對局即視為你的對局；若有未匹配到的對局，畫面會提示你補上名稱。

在 {{label:Coach.Status.Title}} 下，背景覆盤預設開啟，會在 Studio 開啟期間逐局分析對局：
- 若尚未安裝引擎，請前往 [[page:engines]] ({{label:SideBar.Engines}}) 選擇本地西洋棋引擎。
- 當你手動執行對局報告時，背景覆盤會自動暫停。你也可以隨時使用 {{label:Coach.Status.Pause}} 與 {{label:Coach.Status.Resume}}。
- 可在這裡或 [[settings-category:analysis]] 中透過 [[setting:background-review-enabled]] ({{label:Settings.BackgroundReview.Enabled}}) 關閉自動覆盤。
- 預設情況下，Studio 會從最新對局開始覆盤最近 12 個月內的對局。開啟 [[setting:background-review-include-older]] ({{label:Settings.BackgroundReview.IncludeOlder}}) 即可一併包含更早的對局。
- [[setting:background-review-strength]] 設定引擎計算每個局面的時長：「{{label:Settings.BackgroundReview.Strength.Quick}}」或「{{label:Settings.BackgroundReview.Strength.Own}}」，後者使用你上次為報告選擇的限制。它適用於此後覆盤的對局；更強的覆盤需要更長時間。

教練可以用 ChessDB 檢查你的開局庫，這是一個公開的局面評估資料庫。向它提出要求，並說明要檢查哪個開局庫，以及損失達到多少的著法對你才重要。隨後 Studio 會在背景就輪到你走棋的每個局面查詢 ChessDB，大約每秒一個。第一次會向你顯示傳送的內容，在你同意之前不會傳送任何資料。教練面板和本頁面上的一行會顯示檢查進度，並提供 {{label:Coach.Status.Pause}} 和 {{label:Common.Stop}}。之後問問教練發現了什麼：它會列出著法並附上局面連結，還可以讓你的引擎查看嚴重的情況。告訴它哪些著法是你有意走的：只有當評估明顯變差時，它們才會再次出現。

在 {{label:Coach.Insights.Title}} 下，可依區間（最近 30 局、最近 100 局或最近 12 個月）、時限類型與執棋顏色篩選，檢視：
- 整體準確率與各階段準確率（開局、中局、殘局）。
- 依失誤類型與依階段統計的每局失誤數。
- 帶有時鐘資料的對局比例、進入時間緊迫的對局比例，以及在時間緊迫下犯錯的比例。
- 你率先離開自己開局庫的次數與最常偏離的著法位置。點擊一個偏離位置，可以在開局庫中顯示該局面，或開啟在此偏離的某一局對局。棋盤顯示偏離著法之前的局面。

至少需要 5 局符合條件的已覆盤對局才會顯示數字；當目前區間與前一個區間都有足夠對局時，還會顯示變化幅度。洞察中不會顯示等級分、勝率或對局勝負結果。

在 {{label:Coach.Games.Title}} 下，Studio 會列出最多 50 局最新覆盤的對局。點擊任一列即可在分析棋盤上開啟該對局，並將 {{label:Board.Analysis.Report}} 分頁帶到前景。

當你開啟一局著法與已儲存覆盤相符的對局時，覆盤會自動開啟，不必重新執行引擎：{{label:Board.Analysis.Report}} 會顯示它，其評估和著法標記會依你在 [[setting:review-marks]] 中的選擇出現在棋譜中。它只是顯示，絕不會儲存到對局中，你自己的標記也會保留。
