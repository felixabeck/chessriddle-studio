---
id: chessbase-import
title: 從 ChessBase 匯入資料庫
summary: 將 ChessBase 資料庫或壓縮檔直接匯入為 Studio 資料庫。
source: 82575b7dc213ad38
---

ChessRiddle Studio 可直接匯入 ChessBase 資料庫（`.cbh`、`.2cbh`）和 ChessBase 壓縮檔（`.cbv`、`.cbz`）。變著、各語言的註解、符號、彩色箭頭和格子、引擎評估以及時間註記都會匯入。

依下列步驟從 ChessBase 匯入：
1. 開啟 [[page:library]]，點擊 {{label:Library.AddDatabase}}，切換到 {{label:Common.Local}} 分頁。
2. 選擇資料庫的 `.cbh` 或 `.2cbh` 檔案，或 `.cbv`、`.cbz` 壓縮檔。也可以把檔案拖到視窗上。
3. 為資料庫填寫 {{label:Common.Name}}。若是 `.cbz` 壓縮檔，還需輸入 {{label:Databases.Add.ArchivePassword}}。
4. 點擊 {{label:Databases.Add.Convert}}。

Studio 讀取資料庫的暫存副本，絕不會修改你的 ChessBase 檔案。Mega Database 這類大型資料庫需要一段時間，並需要可用磁碟空間存放該副本。

Studio 無法匯入 `.cbone` 或 `.cbf` 資料庫。請在 ChessBase 中將其另存為 `.cbh` 資料庫，或匯出為 PGN，然後匯入該檔案。如果選擇了這類檔案，Studio 會開啟 {{label:ChessBaseGuide.Title}} 對話框。

匯入的資料庫會出現在 [[page:library]] 中，你可以在那裡瀏覽其中的對局、棋手和賽事，或將其設為你的 {{label:Databases.Settings.ReferenceDatabase}}。要在別處使用你的對局，請將資料庫匯出為 PGN。

開局庫（`.ctg`）不會被匯入；Studio 在其原位置讀取，絕不修改。可用 {{label:Board.Database.AddBook}} 將其加入棋盤的開局瀏覽器，或在與引擎對弈時將其選為 {{label:Board.Opponent.OpeningBookFile}}。請將開局庫的 `.ctg`、`.cto` 和 `.ctb` 檔案放在同一資料夾中。
