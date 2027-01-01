---
id: analysis-board
title: 分析棋盤、變例、註解與箭頭
summary: 輸入著法、編輯局面、管理變例、撰寫註解、新增評註符號，以及在棋盤上繪製箭頭。
source: 12bd8fad2cc0c3ea
---

從 [[page:new-tab]] 點擊 {{label:Home.Card.AnalysisBoard.Title}}，或從 [[page:library]] 開啟已儲存的對局或開局庫，即可開啟分析棋盤。

透過拖曳或點擊棋子走棋（在 [[setting:move-method]] 中設定）。您也可以啟用 [[setting:text-input]] ({{label:Settings.Inputs.TextInput}})，以 SAN 記譜法輸入著法。使用記譜下方的步進控制項、方向鍵或滑鼠滾輪（若啟用 [[setting:scroll-moves]]）來瀏覽著法。

棋盤上方的頂部列提供棋盤操作：
- {{label:Board.Action.PlayFromHere}}：從目前局面開始對弈。
- 翻轉棋盤（`F`）：互換棋盤下方的白方與黑方。
- 儲存：當對局有未儲存的變更，且自動儲存已關閉、無法使用（例如草稿）或上次寫入失敗時顯示。
- {{label:Board.Action.More}}：開啟選單以執行 {{label:Board.Action.NewAnalysis}}（在同一分頁中將棋盤替換為空棋盤；如有未儲存的變更，會先詢問你）、{{label:Board.Database.Save}}（將對局儲存至棋庫檔案或資料庫中）、{{label:Board.Action.TakeSnapshot}}（儲存目前棋盤的圖片）以及 {{label:Board.Action.EditPosition}}（透過擺放棋子或編輯 FEN 設定自訂局面）。
- 復原、重做以及清除繪製的箭頭或高亮（當 [[setting:erase-drawables]] 關閉時）使用 [[settings-category:keybinds]] 中的鍵盤快捷鍵。

要將對局複製為 PGN，請在 {{label:Board.Action.More}} 中選擇 {{label:Board.Action.CopyPgn}}（`Ctrl/Cmd+K`）。資料庫、棋庫中的對局預覽與對手預覽也在右鍵選單中提供 {{label:Board.Action.CopyPgn}}。要從剪貼簿開啟對局或局面，請選擇 {{label:Board.Action.PasteGame}}（棋盤取得焦點時按 `Ctrl/Cmd+V`；文字欄位仍照常貼上）。FEN 會開啟該局面，PGN 會在同一分頁中取代目前的對局，與 {{label:Board.Action.NewAnalysis}} 相同：如果對局有未儲存的變更，會先詢問你，引擎與版面配置保持不變。如果剪貼簿中有多盤對局，會開啟第一盤；{{label:Home.Card.ImportGame.Button}} 可新增全部對局。

在較早的局面走出不同的著法會建立變例。在記譜中的任何著法上按右鍵，即可選取 {{label:Menu.PromoteVariation}}、{{label:Menu.PromoteToMainLine}}、{{label:Menu.CopyVariationPGN}}、{{label:Menu.DeleteMove}}、{{label:Menu.DeleteVariation}}、{{label:Menu.DeleteMovesAfter}}、{{label:Board.Action.PlayFromHere}}、{{label:Notation.AddDiagram}} 或 {{label:Notation.MarkGameEndHere}}。使用記譜標題列中的眼睛按鈕可切換 {{label:Notation.HideMoves}}，使用 {{label:Notation.ViewOptions}} 選單可切換 {{label:Notation.TableView}}、{{label:Notation.ShowComments}}、{{label:Notation.ShowClockTimes}}、{{label:Notation.ShowEvaluations}}、{{label:Notation.ShowDiagrams}} 與 {{label:Notation.ShowVariations}}。開啟 {{label:Notation.ShowClockTimes}} 後，每步記錄了時鐘時間的著法都會在著法後顯示該時間。開啟 {{label:Notation.ShowEvaluations}} 後，表格檢視會在每步有引擎評估的著法後顯示該評估。

在變化很多的檔案中，點擊支線前的箭頭可以摺疊該支線：它的前幾步和規模仍然可見，記譜讀起來就像目錄。記譜標題列中的 {{label:Notation.CollapseLines}} 和 {{label:Notation.ExpandLines}} 可一次處理所有支線；轉到摺疊支線中的著法時，該支線會展開。目前著法以金色填滿，金色直線標出它所在的支線，著法上方的一行顯示通往此處的路徑：點擊其中一部分即可回到該支線或主變。

若要為著法加上評註與撰寫註解，請開啟 {{label:Board.Tabs.Annotate}} 分頁。點擊著法品質符號（或按數字鍵 1 到 6）可切換 `!!`、`!`、`!?`、`?!`、`?` 或 `??`，或點擊 {{label:Annotate.ShowMore}} 查看評估與局面符號。在符號下方，使用格式文字編輯器撰寫註解並切換行內棋盤局面圖。

若要在棋盤上繪製箭頭與標記棋格，請按住滑鼠右鍵拖曳（或在棋格上按右鍵標記該格）。按住輔助鍵可切換不同顏色：Shift 為 {{label:Settings.Drawing.Red}}、Alt 為 {{label:Settings.Drawing.Blue}}、Shift+Alt 為 {{label:Settings.Drawing.Yellow}}、Ctrl（macOS 為 Cmd）為 {{label:Settings.Drawing.Orange}}、Ctrl+Alt（macOS 為 Cmd+Alt）為 {{label:Settings.Drawing.Cyan}}。在棋盤上按住其中一個按鍵時，滑鼠指標旁的小圓點會顯示右鍵將繪製的顏色。完整繪圖清單請參閱 [[settings-category:keybinds]]。

{{label:Board.Tabs.Info}} 分頁會顯示對局標頭、FEN、PGN 文字與變化樹統計資料，並可讓您在多對局 PGN 檔案中切換對局。

要調整分析棋盤的版面配置，可以拖曳面板分頁（{{label:Board.Tabs.Analysis}}、{{label:Board.Analysis.Report}}、{{label:Board.Tabs.Database}}、{{label:Board.Tabs.Annotate}}、{{label:Board.Tabs.Coach}}或{{label:Board.Tabs.Info}}）或引擎卡片的六點手把，或使用分頁列、記譜標題列或面板區域標題列上的拖曳手把按鈕，透過預覽或鍵盤將區域放置到其他區域的左側、右側、上方或下方。若要讓一個面板橫跨兩個區域（例如將{{label:Board.Tabs.Database}}放在記譜和分頁上方），請先將該面板放到其中一個區域上方，再把另一個區域移到它旁邊。點擊{{label:Board.Area.ReturnToTabs}}（引擎視窗則為{{label:Board.Area.ReturnToEngines}}）或將區域拖回分頁列即可放回。

開局庫、對局與對手準備分頁各自保留自己的即時版面配置。內建三個預設版面配置（{{label:Board.Layout.Preset.Repertoire}}、{{label:Board.Layout.Preset.GameReview}} 與 {{label:Board.Layout.Preset.Preparation}}），你可以在 {{label:Board.Action.More}}（{{label:Board.Layout.SaveAs}} 與 {{label:Board.Layout.Manage}}）或 {{label:Menu.View}}（{{label:Board.Layout.SaveAs}} 與 {{label:Board.Layout.LayoutsMenu}}）中儲存自己的版面配置、切換版面配置，或重新命名與刪除已儲存的版面配置。使用 [[setting:board-layout]]（{{label:Settings.BoardLayout.Reset}}）可將三種分頁恢復為預設版面配置，同時保留已儲存的版面配置。

要調整區域大小，請拖曳區域之間的分隔線。只有分隔線兩側的區域會改變；縮到只剩標題列的區域會把推動傳給下一個區域。

若要隱藏分頁（例如所用的每個面板都已顯示為獨立區域時），請點擊分頁列末端拖曳把手下方的{{label:Board.Area.HideTabs}}，相鄰區域會佔用其空間。分頁會保留位置與大小：分頁隱藏時，棋譜標題列會出現{{label:Board.Arrange.ShowTabs}}按鈕，點擊它、使用分頁快捷鍵或產生報告即可重新顯示。分頁隱藏時放回的面板會進入隱藏的分頁。分頁隱藏時，{{label:Board.Action.More}}和{{label:Menu.View}}選單中也有{{label:Board.Arrange.ShowTabs}}。

要使用第二個螢幕，可將分析棋盤的各個部分移到第二個視窗，再把該視窗拖到另一個螢幕上。在分頁列末端拖曳手把的選單中，於 {{label:Board.SecondWindow.Move}} 下選擇一個面板。以獨立區域顯示的面板、棋譜記錄以及以獨立視窗顯示的引擎，其標題列皆有 {{label:Board.SecondWindow.Move}} 按鈕（引擎視窗僅在寬度足夠時才顯示該按鈕）；對於 {{label:Board.Tabs.Analysis}} 分頁中的引擎卡片，該選項位於其拖曳手把的選單內。棋盤、分頁列與 {{label:Board.Tabs.Practice}} 會留在主視窗中。移出的所有部分共用同一個第二個視窗，拖曳兩者之間的分隔線即可調整大小。它們始終對應主視窗中目前顯示的棋盤。{{label:Board.SecondWindow.Return}} 可將某個部分放回原位，關閉第二個視窗則會將所有部分全部放回。結束 Studio 時若第二個視窗仍開啟，下次啟動時會帶著相同的部分重新開啟；若屆時該螢幕未連接，它們本次執行會留在主視窗中。
