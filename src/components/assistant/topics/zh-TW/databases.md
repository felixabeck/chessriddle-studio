---
id: databases
title: 資料庫、開局探索器、局面搜尋、棋手與賽事
summary: 新增或下載棋局資料庫、選取參考資料庫、在探索器中搜尋局面，以及瀏覽對局、棋手與賽事。
source: 0b690de056f7a7ee
---

資料庫與您的 PGN 檔案一同位在 [[page:library]] ({{label:SideBar.Library}}) 中，並儲存於 [[setting:databases-directory]]。

若要新增資料庫，請開啟 [[page:library]] 並點擊 {{label:Library.AddDatabase}}：
- {{label:Databases.Add.Web}}：從目錄下載精選棋局資料庫。
- {{label:Common.Local}}：選取本機 PGN 檔案（包括 `.pgn.zst` 或 `.pgn.bz2`）、ChessBase 資料庫或壓縮檔（`.cbh`、`.2cbh`、`.cbv`、`.cbz`）或 SCID 資料庫（`.si4`、`.si5`），輸入 {{label:Common.Name}} 與選填的 {{label:Common.Description}}，然後點擊 {{label:Databases.Add.Convert}}。您也可以把 ChessBase 資料庫或壓縮檔，或者 SCID 資料庫的 `.si4` 或 `.si5` 檔案拖放到視窗上：此對話框會開啟並已填入該檔案。請將資料庫的所有檔案放在同一個資料夾中。拖放到某個資料庫上的 PGN 檔案會加入該資料庫；拖放到其他任何位置，則會在棋盤分頁中開啟。

在 [[page:library]] 中選取資料庫以進行管理：
- 勾選 {{label:Databases.Settings.ReferenceDatabase}}，將其設為探索器、開局庫建立器、對局報告新著與 Coach 的預設參考資料庫。
- 勾選 {{label:Databases.Settings.Indexed}} 以建立或移除搜尋索引，加快查詢速度。
- 點擊 {{label:Databases.OpenDatabase}} 開啟資料庫表格檢視。
- 使用 {{label:Databases.Settings.AddGames}} 附加 PGN 檔案，或使用 {{label:Board.Action.More}} (⋯) -> {{label:Databases.Settings.ExportPGN}} 匯出為 PGN。
- 在 {{label:Board.Action.More}} (⋯) 下，使用 {{label:Files.Move}} 將資料庫移到其他資料夾，或使用 {{label:Common.Delete}} 刪除它。每個資料庫列末端的圖示提供同樣的兩個操作。
- 點選 {{label:Board.Action.More}} (⋯) 可顯示 {{label:Databases.Settings.MergePlayers}}（合併重複的棋手項目）、{{label:Databases.Settings.RemoveDup}} 與 {{label:Databases.Settings.RemoveEmpty}}（清理對局），以及 {{label:Collections.Migrate}}（僅限 Linux 和 macOS，將對局存放在資料庫中的 PGN 檔案裡，並讓資料庫成為該檔案的搜尋索引）。

在資料庫表格檢視中，可在 {{label:Common.Games}}、{{label:Databases.Card.Players}} 與 {{label:Databases.Settings.Events}} 之間切換：
- 搜尋與排序對局、預覽對局（預覽可用眼睛按鈕隱藏著法，[[setting:hide-preview-moves]]），或在分析棋盤上開啟。 點擊{{label:Common.MoreOptions}}可使用更多篩選條件，其中包括{{label:Databases.Game.Event}}（定期舉辦的賽事每一屆都標有年份）；這些條件收起時，按鈕上的圓點表示其中有條件已設定。{{label:Databases.Game.SearchByPosition}}會開啟一個棋盤，其{{label:Board.Tabs.Database}}面板顯示本資料庫中與你在棋盤上擺出或下到的局面相符的對局。
- {{label:Databases.Patterns.Menu}}（搜尋旁的形狀按鈕）依兵形結構、殘局、對局事件或王車易位尋找對局，例如孤后兵、異色象殘局或悶殺。選擇多個篩選時，必須全部符合，並同時符合其他搜尋條件。{{label:Databases.Patterns.Custom}}會開啟編輯器：你可以放置兵、規定某些格子上沒有兵、選擇雙方的棋子，並設定這些條件須保持多少步。在你已有的資料庫中首次使用內建篩選時，會在背景一次性準備其中的對局；之後新增的對局立即可用。在{{label:Common.MoreOptions}}中，{{label:Databases.Patterns.EcoFrom}}和{{label:Databases.Patterns.EcoTo}}可將清單限定在一個 ECO 代碼範圍內。{{label:Databases.Game.CommentContains}}尋找某則註解包含所輸入文字的對局，{{label:Databases.Game.Annotator}}尋找某位註解者的對局。以 1.11 或更早版本匯入的對局沒有儲存註解者；請重新匯入後再依註解者尋找。
- 選取多盤對局：Ctrl/Cmd 點按可加入或移除一盤對局，Shift 點按可選取其間的列，Ctrl/Cmd+A 選取搜尋的全部結果，Escape 清除選取。清單上方的工具列提供{{label:Databases.Selection.Export}}和{{label:Databases.Selection.Copy}}；也可以把所選對局拖到右側開啟的面板中的某個資料庫上。對局依清單顯示的順序寫入。
- ⋯ 選單（{{label:Databases.Menu.Label}}）中的{{label:Databases.Renumber.Action}}會依{{label:Common.Games}}目前的排序，為資料庫中的所有對局編號 1 到 N。搜尋篩選不適用。對於連結的集合，PGN 檔案會依此順序重寫；如果開啟了版本紀錄，會先將先前的狀態儲存為一個版本。
- 在 {{label:Databases.Card.Players}} 中選取一位棋手，可檢視 {{label:Home.Personal.Overview}}、{{label:Home.Personal.Ratings}} 與 {{label:Home.Personal.Openings}}（互動式開局樹），以及透過 {{label:Databases.FIDE.Info}} 查看國際棋總（FIDE）資訊。在 {{label:Home.Personal.Openings}} 分頁中使用 {{label:Databases.OpeningTree.Prepare}} 會帶入所選變化、棋色與 {{label:Databases.OpeningTree.Since}} 期間。
- 要查看棋手的官方 FIDE 等級分，請開啟 {{label:Databases.FIDE.Info}}，用 {{label:Databases.FIDE.ThisIsThePlayer}} 選擇對應的棋手。Studio 會記住這個選擇，在棋手姓名下方顯示目前的 FIDE 等級分，並在 {{label:Databases.FIDE.Info}} 中顯示等級分歷史。用 {{label:Databases.FIDE.Change}} 和 {{label:Databases.FIDE.Unlink}} 更正選擇。如果棋手的對局只標有一個 FIDE ID，Studio 會直接顯示該棋手的等級分，無需選擇。{{label:Home.Personal.Ratings}} 分別顯示 {{label:Databases.FIDE.Standard}}、{{label:Databases.FIDE.Rapid}} 與 {{label:Databases.FIDE.Blitz}}，線上對局只顯示結果。
- 對於已連結的棋手，{{label:Board.Tabs.Info}} 和 {{label:Databases.Game.EditData}} 中的對局資訊會在其等級分欄下方顯示對局當月的 FIDE 等級分；用 {{label:Databases.FIDE.UseRating}} 填入。用時決定使用標準棋、快棋還是超快棋等級分；沒有用時時由賽事名稱決定。在棋手卡片上，{{label:Databases.FIDE.FillMissing}} 會在顯示對局數量的確認後，把每盤對局當月的 FIDE 等級分填入該棋手所有沒有等級分的對局。
- 在 {{label:Databases.Settings.Events}} 中依名稱搜尋賽事，並依日期、棋手數、對局數或平均 Elo 排序。 選擇一個賽事即可查看其對局：雙擊對局或按 Enter 開啟，點擊鉛筆（{{label:Databases.Game.EditData}}）或按 F2 編輯對局資訊。 {{label:Databases.Tournament.CrossTable}}分頁顯示棋手之間的對陣和結果；點擊結果即可開啟對局。 在賽事上點擊{{label:Databases.Tournament.ShowInGameList}}會開啟依該賽事篩選的{{label:Common.Games}}。

在棋手卡片中開啟 {{label:Home.Personal.Preparation}} 分頁，將對手的對局與您的開局庫檔案進行比較：
- 選擇對手的執棋顏色、{{label:Databases.OpeningTree.Since}} 期間，以及（在連結線上帳戶時）{{label:Databases.OpeningTree.OverTheBoard}}、{{label:Databases.OpeningTree.Online}} 或 {{label:Databases.Preparation.Both}}。點擊 {{label:Databases.Preparation.Refresh}} 可重新執行比較，或點擊 {{label:Databases.OpeningTree.Prepare}} 使用該分頁的棋色與 {{label:Databases.OpeningTree.Since}} 期間在分析棋盤上開啟起始局面。
- 提高 {{label:Databases.Preparation.MinGames}} 可隱藏對手很少下過的變化和漏洞；你的檔案會摺疊這些變化，訓練也會略過它們。
- 檢視對手常下的變化以及 {{label:Databases.Preparation.GapsTitle}}。點擊任一列即可在該局面開啟您的開局庫檔案並隱藏其他旁枝；在記譜標頭可在 {{label:Notation.PreparationOpponentLines}} 與 {{label:Notation.PreparationAllLines}} 之間切換。
- 如果他的對局離開你的檔案並在幾步之內回來，該變化按他的著法順序顯示，並標註「{{label:Databases.Preparation.Transposes}}」，這些對局不再算作漏洞。
- 變化按對手的第一步分組，最可能出現的排在最前。{{label:Databases.Preparation.ColumnChance}} 表示你按自己的開局庫下棋時某個局面出現的可能性；較新的對局權重更高。時間範圍 {{label:Databases.Preparation.PeriodAuto}} 取最近 3 年。不足 20 局時取 5 年，仍不足則取全部對局。
- 取消勾選你不想訓練的第一步或變化。對手多年前已放棄的第一步預設不勾選。如果你的開局庫有多種應著，請在 {{label:Databases.Preparation.YourMove}} 中選擇你的走法。
- 設定分鐘數，在 {{label:Databases.Preparation.Scope}} 中選擇訓練內容，然後開始。訓練會在對手對局到達過的局面中詢問你的著法，最可能出現的排在最前。剩餘時間用於參考資料庫中最常見的應著。你的回答會更新正常的間隔重複計畫。
- 若要針對僅有 Lichess 或 Chess.com 帳戶的對手進行準備，請在 [[page:library]] 中點擊 {{label:Library.OnlineOpponent}}，尋找並確認其帳戶、選擇時間範圍和時限、下載對局，並直接在 {{label:Home.Personal.Preparation}} 分頁開啟棋手卡片（再次輸入同一帳戶時將直接開啟而不會重複下載）。

在分析棋盤上，開啟 {{label:Board.Tabs.Database}} 分頁以使用開局探索器：
- 在來源下拉選單和 {{label:Board.Database.CompareWith}} 中選擇 {{label:Board.Database.LichessAll}} 或 {{label:Board.Database.LichessMaster}}（Lichess 線上探索器需要在 [[page:accounts]] 登入 Lichess 帳戶）。
- 要使用 ChessBase 開局庫，請在來源選單或 {{label:Board.Database.CompareWith}} 中選擇 {{label:Board.Database.AddBook}}，然後選取其 `.ctg` 檔案；請將 `.cto` 和 `.ctb` 檔案保留在旁邊。瀏覽器會顯示開局庫的著法及其對局數、得分率、平均等級分和作者所做的標記。開局庫包含統計資料而非對局，因此沒有對局清單。{{label:Board.Database.RemoveBook}} 會將其從清單中移除。
- 上方顯示 {{label:Board.Database.Stats}}（著法統計），下方顯示 {{label:Board.Database.Games}}（相符對局）；當兩個區域同時顯示時，可拖曳中間的分隔線分配高度。使用 {{label:Board.Database.HideGames}} 或 {{label:Board.Database.ShowGames}} 隱藏或顯示對局清單，使用設定齒輪展開或摺疊來源控制項——當面板為獨立區塊時，這兩個圖示位於面板標頭中；當其位於分頁中時，位於來源列的末尾。{{label:Board.Area.Notation}} 欄會顯示從目前棋盤局面開始的後續著法，並將下一步著法加粗。
- 在本機資料庫的著法統計中，著法前的小折線顯示近幾年此局面對局中該著法所占比例的變化；± 欄針對輪到走棋的一方，把該著法的得分與雙方等級分的預期作比較（將指標停在數值上可查看依平均等級分劃分的數字）。比較多個來源時，開啟設定齒輪並點按 {{label:Board.Database.StatsTable.ShowPar}}，即可為每個來源顯示一欄 ±。
- 點擊 {{label:Board.Database.CompareWith}} 可並排檢視兩個來源，或開啟 {{label:Board.Database.Local.Position}} 在 {{label:Board.Database.Local.Exact}} 與 {{label:Board.Database.Local.Partial}} 局面搜尋之間切換（包括用於兵型結構搜尋的 {{label:Board.Database.Local.SimilarStructure}} 與用於自訂樣式的 {{label:Fen.Empty}}）。
- 要同時關注多名棋手，在 {{label:Board.Database.CompareWith}} 中選擇 {{label:Board.Database.Players.FindMenu}}，選好資料庫，輸入姓名，然後點擊 {{label:Board.Database.Players.WhiteShort}} 或 {{label:Board.Database.Players.BlackShort}}。每名棋手在第二欄中有一個分頁；{{label:Board.Database.Players.Add}} 可再新增一名，最多八名。分頁下方的按鈕一鍵切換所選棋手的顏色和結果，{{label:Board.Database.Games}} 顯示該棋手的對局。
- 你也可以在分析棋盤上將 {{label:Board.Tabs.Database}} 顯示為獨立區域，並使用 {{label:Board.Area.ReturnToTabs}} 將其放回分頁中。
- 當透過 {{label:Databases.OpeningTree.Prepare}} 為資料庫棋手開啟棋盤時，探索器會先把參考資料庫作為額外一欄顯示在對手對局旁；點擊 {{label:Board.Database.RemoveReference}} 可隱藏一欄，點擊 {{label:Board.Database.AddColumn}} 可再新增一欄。
