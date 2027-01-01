---
id: engines
title: 西洋棋引擎與分析面板
summary: 安裝或新增本機與雲端引擎、設定 UCI 選項，並在棋盤上使用即時分析。
source: 7edcdf42ce9e6e78
---

在 [[page:engines]] ({{label:SideBar.Engines}}) 管理您的西洋棋引擎。

若要新增引擎，請在 [[page:engines]] 上點擊 {{label:Common.AddNew}} 開啟 {{label:Engines.Add.Title}}：
- {{label:Common.Download}}：使用 {{label:Common.Install}} 從目錄安裝預先設定的引擎（例如 Stockfish）。Maia 會像你所選等級分的真人一樣下棋。Leela Chess Zero 僅提供 Windows 版，需要 NVIDIA 顯示卡。
- {{label:Engines.Add.Cloud}}：使用 {{label:Common.Add}} 新增線上分析引擎（ChessDB 或 Lichess Cloud）。
- {{label:Engines.Add.FromFile}}：登錄電腦上已有的 UCI 引擎執行檔。

在 [[page:engines]] 上選取任意引擎進行設定。對於本機引擎，您可以編輯一般詳細資料、設定預設 UCI 選項（例如 Threads、Hash 與 MultiPV）、附加如 Syzygy 殘局庫等資源檔案，點擊 {{label:Engines.Settings.Reset}} 還原預設值、{{label:Common.Duplicate}} 複製設定，或 {{label:Common.Remove}} 將其移除。對於雲端引擎，您可以編輯名稱與 {{label:Engines.Settings.NumOfLines}}。對於每個引擎，您都可以在{{label:Settings.Drawing.Color}}中選擇其卡片和棋盤箭頭的顏色，並點擊其圖片來更換圖片。

要使用引擎的較新版本，或引擎的程式檔案被移動或取代時，請點擊 {{label:Engines.Upgrade.Title}}：從目錄中選擇一個版本，或點擊 {{label:Engines.Program.ChooseFile}}。引擎會保留新程式支援的所有設定，以及顏色和圖片。

在分析棋盤上，開啟 {{label:Board.Tabs.Analysis}} 分頁：
- 點擊 {{label:Board.Analysis.SelectEngines}} 選取要載入面板的已安裝引擎，或點擊 {{label:Board.Analysis.ManageEngines}} 跳轉至 [[page:engines]]。
- 點擊引擎卡片上的 {{label:Board.Analysis.EnableEngine}} 或 {{label:Board.Analysis.DisableEngine}} 開始或暫停分析，或使用底部的 {{label:Board.Analysis.EnableAllEngines}}。
- 首次開啟棋盤時，它會依照 [[setting:engine-start]] 自動啟動引擎：預設是你上次手動啟動的引擎。
- 點擊 {{label:Board.Analysis.CheckThreat}}（或按 {{label:Settings.Keybinds.Actions.TOGGLE_THREAT_MODE}} 快捷鍵）分析對手的威脅。
- 使用卡片上的變例數選擇器挑選 1 到 5 條變例，或點擊 {{label:Board.Analysis.EngineSettings}} 調整各分頁專屬設定，如搜尋上限與 UCI 選項。
- 拖曳引擎卡片的六點手把（{{label:Board.Analysis.ReorderEngine}}）可調整順序或將其拖出到棋盤上作為獨立視窗，點擊手把則可用鍵盤移動。點擊 {{label:Board.Area.ReturnToEngines}} 或將視窗拖回分頁列（或 {{label:Board.Tabs.Analysis}} 標題列）即可放回。點擊視窗中的引擎名稱，即可在同一位置換上您的另一個引擎。 要在另一個螢幕上顯示引擎，請在其拖曳手把選單或視窗標題列中選擇 {{label:Board.SecondWindow.Move}}（較窄的視窗需拉寬才能看到該按鈕）；主題「分析棋盤、變例、註解與箭頭」說明了第二個視窗的用法。
- 引擎發生錯誤時，點擊 {{label:Board.Analysis.RetryEngine}} 旁的 {{label:Board.Analysis.Logs}} 檢視其 UCI 通訊紀錄。對於執行中的引擎，相同按鈕位於其卡片的 {{label:Board.Analysis.EngineSettings}} 中。

透過 [[setting:arrows]] ({{label:Settings.Arrows}}) 控制棋盤上的引擎箭頭。本機引擎儲存在 [[setting:engines-directory]] 所設定的資料夾中。
