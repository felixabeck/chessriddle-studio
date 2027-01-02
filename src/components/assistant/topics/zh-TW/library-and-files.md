---
id: library-and-files
title: 檔案與棋庫
summary: 設定工作區資料夾、建立與整理 PGN 檔案、開啟與儲存對局、管理垃圾桶，以及還原較早版本。
source: 3228cfddf1d734f0
---

[[page:library]] ({{label:SideBar.Library}}) 整合了您的工作區 PGN 檔案（對局、開局庫、賽事、謎題與其他檔案）以及棋局資料庫。

建立檔案前，請先選擇工作區資料夾。若尚未設定資料夾，請在 [[page:library]] 上點擊 {{label:Files.ChooseFolder}}，或在 [[settings-category:directories]] 下設定 [[setting:files-directory]] ({{label:Settings.Directories.Files}})。

在 [[page:library]] 中：
- 點擊 {{label:Files.CreateFile}} 建立新的 PGN 檔案，或點擊 {{label:Library.NewFolder}} -> {{label:Library.NewFolder.InFiles}} 以子資料夾整理檔案。使用 {{label:Library.Folders.Rename}}（所在列的鉛筆圖示）重新命名資料夾；其中的檔案會保留訓練進度。{{label:Library.Folders.OnlineGames}} 保持原名，並始終排在最後。
- 使用 {{label:Common.Search}} 輸入框與 {{label:Files.FileType}} 下拉選單，依檔案類型或 {{label:Library.GamesDatabase}} 篩選。
- 選取檔案即可預覽其中的對局（預覽可用眼睛按鈕隱藏著法，[[setting:hide-preview-moves]]）、在分析棋盤上開啟，或使用 {{label:Board.Action.More}} (⋯) -> {{label:Files.Rename}}、{{label:Files.Move}} 與 {{label:Common.Delete}}。
- 檔案預覽中的 {{label:Board.Action.More}} (⋯) -> {{label:Databases.Settings.ExportPGN}} 會將檔案的完全相同的副本（例如包含所有變著的開局庫）儲存到您選擇的位置。
- 在 Linux 和 macOS 上，對於從您的帳號下載的對局以及其他帶有搜尋索引的 PGN 檔案，{{label:Collections.SearchGames}} 會在資料庫檢視中顯示相同的對局，並提供篩選以及棋手和開局統計。在清單中雙擊此類檔案會開啟相同的檢視。PGN 檔案仍是原始檔案：您在那裡所做的變更會儲存到該檔案中。帶有搜尋索引的對局檔案，其清單從最新的對局開始；清單上方的{{label:Files.GameOrder.File}}會按檔案中的順序顯示對局。
- 將 PGN 檔案或單一對局拖曳到資料庫上即可複製。將檔案管理員中的 PGN 檔案拖放到資料庫上可匯入它們，拖放到其他任意位置則會在棋盤分頁中開啟。
- {{label:Library.NewFolder}} -> {{label:Library.NewFolder.InDatabases}} 會為您的資料庫建立一個資料夾。將資料庫和資料夾拖入其中，或使用 {{label:Files.Move}}。這些資料夾是您的資料庫資料夾中的真實資料夾。下載的對手對局會放入 {{label:Library.Folders.Opponents}}。您自己的線上對局會放入 {{label:Library.Folders.OnlineGames}}：在 Windows 上位於您的資料庫資料夾中，在 Linux 和 macOS 上則作為 PGN 檔案放在您的檔案中。您可以將這些對局移到任何位置。

在分析棋盤上編輯檔案時：
- 使用棋盤頂部列中的儲存按鈕（在自動儲存關閉、無法使用或失敗時顯示）、應用程式選單中的 {{label:Common.Save}}，或 {{label:Settings.Keybinds.Actions.SAVE_FILE}} 快捷鍵儲存變更。
- 開啟 [[setting:auto-save]] ({{label:Settings.AutoSave}}) 以自動儲存已開啟檔案的編輯內容。
- 使用應用程式選單中的 {{label:Board.Database.Save}}（或棋盤頂部列中的 {{label:Board.Action.More}} -> {{label:Board.Database.Save}}）將目前對局儲存至另一個棋庫檔案或資料庫中。

將檔案移至 {{label:Files.Trash}} 不會立即永久刪除。您可以立即點擊通知中的 {{label:Common.Undo}}，或捲動至 [[page:library]] 中的 {{label:Files.Trash}} 區段來 {{label:Files.Restore}} 檔案、{{label:Files.DeletePermanently}} 或 {{label:Files.EmptyTrash}}。

Studio 會保留您 PGN 檔案的較早版本。每小時首次變更前，系統會先將檔案按原樣存檔，並保留最新的 30 個版本。在 [[page:library]] 中選取檔案，然後選擇 {{label:Board.Action.More}} (⋯) -> {{label:VersionHistory.Open}}。{{label:VersionHistory.Restore}} 會將某個版本還原（開局庫會連同練習進度一併還原），並先儲存目前狀態。{{label:VersionHistory.RestoreAsCopy}} 會建立一個不含練習進度的獨立檔案。對於獨立資料庫（不含與 PGN 檔案連結的資料庫，後者的歷史紀錄隨該 PGN 檔案保留），在其 {{label:VersionHistory.Open}} 中開啟 {{label:VersionHistory.DatabaseSwitch}} 後，Studio 會保留最新的 5 個版本。檔案永久刪除後，其版本會顯示於 [[setting:version-history]]，在此還原已刪除的開局庫時，若練習進度仍在，也會一併帶回。

連線您的 ChessRiddle 帳戶後，請在 [[page:library]] 中點擊 {{label:Library.Sync.Action}}，將選取的 PGN 檔案和棋局資料庫同步至您的 ChessRiddle 私人棋譜庫（最多 100 個檔案，每個檔案最大 5 MB、最多 40,000 步著法與 5,000 盤對局）。編輯、重新命名、取消選取與刪除會自動更新您在 ChessRiddle 上的檔案；已下載的對局紀錄仍保留於本機。關閉同步時，您可以選擇在 ChessRiddle 上保留或移除已同步的檔案。 若要在另一台電腦上使用這些檔案，請在那裡登入同一帳戶並開啟同步；其他裝置上的檔案會列在同步對話框中，{{label:Library.Sync.Remote.Get}}可將其下載。之後，一台裝置上的編輯會同步到其他裝置，Studio 每分鐘檢查一次 ChessRiddle。新名稱會顯示在 ChessRiddle 上，但不會顯示在您的其他電腦上。如果您在一台電腦上取消選取某個檔案、將其刪除或從 ChessRiddle 移除，其他電腦會保留各自的檔案並顯示「{{label:Library.Sync.File.RemovedElsewhere}}」。在那裡，{{label:Library.Sync.File.UploadAgain}}會將其放回 ChessRiddle，{{label:Files.MoveToTrash}}則會把 PGN 檔案也從那台電腦上移除。如果同一檔案在兩台裝置上都被變更，或者裝置和 ChessRiddle 上有名稱相同但內容不同的檔案，Studio 會詢問保留哪個版本：{{label:Library.Sync.Conflict.UseWebsite}}、{{label:Library.Sync.Conflict.KeepMine}}或{{label:Library.Sync.Conflict.KeepBoth}}。如果您選擇了另一個資料庫資料夾，而已同步的資料庫不在其中，資料庫同步會暫停，Studio 會詢問如何處理它們在 ChessRiddle 上的副本：{{label:Library.Sync.DatabaseFolder.Keep}}或{{label:Library.Sync.DatabaseFolder.Remove}}。網站本身仍為唯讀。
