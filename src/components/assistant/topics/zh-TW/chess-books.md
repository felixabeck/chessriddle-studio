---
id: chess-books
title: 西洋棋書籍 (PDF)
summary: 在棋盤旁開啟 PDF 格式的西洋棋書籍，點擊棋圖把局面放到棋盤上並進行分析。
source: d92cada682162fe9
---

要開啟西洋棋書籍，請選擇 {{label:Menu.File}} -> {{label:Menu.File.OpenBook}}，或在 [[page:new-tab]] 中點擊 {{label:Home.Card.OpenBook.Button}}，然後選擇一個 PDF 檔案。書籍會在分析分頁中開啟：左側是棋盤，右側的 {{label:Board.Tabs.Book}} 面板顯示書頁。Studio 會記住你看到的頁碼，重新啟動後也一樣。

- {{label:Book.FitPage}}會顯示一整頁，捲動滾輪即可翻頁。{{label:Book.FitWidth}}會把所有頁面顯示為一個長列表。按住 Ctrl（Mac 上為 Cmd）並捲動滾輪可縮放，也可以使用帶放大鏡的按鈕。
- 最近讀過的書會連同你讀到的頁碼顯示在 [[page:new-tab]] 的清單中，也在{{label:Home.Library.Books}}下。點擊一本書即可從那裡繼續閱讀。
- {{label:Book.Contents.Title}}會開啟書的目錄，{{label:Book.Search.Open}}可在書中尋找文字，前提是 PDF 中含有這些內容。掃描的書沒有可搜尋的文字。
- Studio 會自動找到每頁上的棋圖。把指標移到棋圖上可以看到它的邊框，點擊即可開啟。
- 如果某個棋圖沒有邊框，請點擊 {{label:Book.SelectDiagram}} 並在它周圍畫一個框。
- 對話框會顯示辨識出的局面。請與書本對照，必要時修正格子，選擇輪到哪一方走棋，然後點擊 {{label:Book.Dialog.Analyse}}。如果書中的棋盤是從黑方視角印刷的，請先點擊 {{label:Book.Dialog.TurnBoard}}。
- 該局面會取代此分頁棋盤上的對局。如果該對局有未儲存的變更，Studio 會先詢問。
- 辨識在本機上進行，不需要 AI 連線。在 [[settings-category:coach]] 中設定 AI 連線後，對話框也可以用 AI 辨識棋圖。首次辨識前，Studio 會說明會傳送什麼。
- 有 AI 連線時，{{label:Book.Dialog.AnalyseWithMoves}} 也會讀取書中在該圖之後給出的著法，讀取所在頁面，正文延續時也讀取下一頁。Studio 會檢查每一步：無法走出的著法會結束它所在的變化，並保留為註解「書中不清楚」。第一次讀取前，Studio 會說明傳送的內容。
- 如果書籍檔案被移動或重新命名，面板會提供 {{label:Book.OpenAgain}}。
