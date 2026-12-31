---
id: import-game
title: 匯入對局
summary: 從 PGN 檔案、貼上的 PGN 文字、Lichess 或 Chess.com 網址、FEN 局面，或手寫紀錄紙的照片或 PDF 掃描檔匯入對局。
source: 243ff82655f11449
---

若要匯入對局或局面，請開啟 [[page:new-tab]] 並點擊 {{label:Home.Card.ImportGame.Button}} 以開啟 {{label:Home.Card.ImportGame.Title}} 對話方塊。您也可以透過 {{label:Menu.File}} -> {{label:Menu.File.OpenFile}}（或 {{label:Settings.Keybinds.Actions.OPEN_FILE}} 快捷鍵）直接開啟 PGN 檔案。如果 AI 功能可用，你也可以直接讀取記錄紙：在 [[page:library]] 的資料庫詳細資訊中點選 {{label:Databases.NewGame}} 旁邊的 {{label:Import.PhotoGame}}，或選擇 {{label:Menu.File}} -> {{label:Menu.File.GameFromPhoto}}（或使用 {{label:Settings.Keybinds.Actions.PHOTO_GAME}} 快捷鍵）。

在 {{label:Home.Card.ImportGame.Title}} 對話方塊中，選擇以下選項之一：
- **PGN**：從電腦選取一個 {{label:Common.PGNFile}}，或將文字貼入 {{label:Common.PGNGame}}。勾選 {{label:Import.SaveToCollection}} 可將複本儲存至 [[page:library]] 的工作區資料夾，接著輸入 {{label:Common.Name}} 並選擇 {{label:Files.FileType}}。貼上的文字若包含多盤對局，一律會以檔案形式儲存至 [[page:library]]。
- **{{label:Import.Online}}**：貼上 Lichess 或 Chess.com 的 {{label:Import.GameURL}} 以擷取對局並在分析棋盤上開啟。
- **FEN**：貼上 FEN 字串，以從該局面開啟分析棋盤。
- **{{label:Import.FromPhoto}}**（當 AI 功能可用時）：將 1 至 4 張手寫紀錄紙照片或 PDF 頁面辨識為新對局。這需要在 [[settings-category:coach]]（{{label:Settings.AI}}）中至少有一個 AI 連線。

對於 PGN、{{label:Import.Online}} 與 FEN，點擊 {{label:Home.Card.ImportGame.Button}} 將對局載入目前分頁。

要使用 **{{label:Import.FromPhoto}}** 匯入：
- 透過 {{label:Scoresheet.Intake.ChoosePhotos}}、{{label:Scoresheet.Intake.PasteFromClipboard}}（或在面板開啟時按 Ctrl+V / Cmd+V），或將照片或 PDF 檔案拖放到開啟的面板中，加入最多 4 張 JPEG、PNG 或 WebP 照片或 PDF 頁面。貼上僅適用於照片。每個 PDF 頁面算作一張照片；較長的 PDF 只使用前幾頁。
- 透過模型按鈕或在 [[setting:coach-model]]（{{label:Settings.Coach.Model}}）中選擇 AI 連線與支援影像的模型。
- 點擊 {{label:Scoresheet.Read.Button}} 開始辨識。在某個連線上首次讀取前，{{label:Scoresheet.Notice.Title}} 會說明所選照片（包含棋手姓名與紀錄紙上書寫的其他內容）會傳送給該供應商，相機位置等中繼資料會先被移除，且不會傳送其他任何資料。
- Studio 會依標準西洋棋規則從初始局面檢查每一步棋，並在新的未儲存分析分頁中開啟對局，棋盤旁附有 {{label:Board.Tabs.Photo}} 面板。
- 著法旁寫下的時鐘時間也會被辨識，並在棋譜中顯示在每步著法之後。如果記錄表上寫有用時規則，Studio 會自動填入。審核期間，{{label:Board.Tabs.Photo}} 面板顯示對局的 {{label:GameInfo.TimeControl}}；在那裡選擇的用時規則也會用於下一張未寫明用時規則的記錄表。
- 如果您只在時間變化時才記錄，請在面板中開啟 {{label:Scoresheet.CopyBlankTimes}}：沒有時間的著法會採用該棋手上一步的時間，並視同已寫下的時間，對之後的記錄表同樣有效。以下情況不會複製：棋手最後一次寫下時間之後、跨越時限加時之處，以及只為不到一半著法寫下時間的棋手。
- 要補全棋手姓名和等級分，請在 {{label:Board.Tabs.Photo}} 面板的 {{label:Scoresheet.Players}} 下點擊姓名旁的 {{label:Scoresheet.Players.FindInFide}}。如果記錄紙辨識有誤，先在搜尋框中更正姓名，然後在正確的棋手處點擊 {{label:Databases.FIDE.UseForGame}}：Studio 會按 FIDE 的拼寫寫入姓名，記住該棋手的 FIDE ID，並用對局當月的 FIDE 等級分填寫空的 Elo。對局中已有的 Elo 保持不變。
- 存疑或經過修正的著法會在棋譜中標記為不確定。在 {{label:Board.Tabs.Photo}} 面板中逐一查看，並在核對後點擊 {{label:Scoresheet.MarkAsChecked}}。若您在中途修正了著法或從中斷處繼續，可點擊 {{label:Scoresheet.ContinueWithSheet}} 自動重演紀錄紙上的後續合法著法。標記會一直保留，直到每一步棋被修正或標記為已核對為止；{{label:Board.Tabs.Photo}} 面板也可以像其他面板一樣從分頁中拖出並擺放。
- 使用一般儲存流程（{{label:Menu.File}} -> {{label:Common.Save}}、儲存按鈕或 {{label:Board.Database.Save}}）將對局儲存到檔案或資料庫。在資料庫中透過 {{label:Import.PhotoGame}} 開始的對局會直接儲存到該資料庫。
- 對局一經匯入，Studio 就會將照片儲存在這台電腦上。當您將對局儲存到 PGN 檔案或資料庫時，對局會保留對照片的參照，因此每次開啟該對局時，{{label:Board.Tabs.Photo}} 面板都會再次顯示這些照片。照片絕不會上傳，棋庫同步也不會傳送它們。
- 如果某張照片不在這台電腦上（例如從另一台電腦複製過來的 PGN 檔案），面板會顯示提示，您可以透過 {{label:Scoresheet.LoadPhotoAgain}} 重新附加照片，而不會傳送到任何地方。
- 不再被任何 Studio 已知對局參照的照片會在一天後移除，因此複製到 Studio 外部的對局只會保留對其照片的參照。
