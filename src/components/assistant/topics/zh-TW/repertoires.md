---
id: repertoires
title: 開局庫
summary: 建立開局庫、以檔案或單一樹狀結構管理、匯入與加入變化、為局面命名並專注處理其中一部分、依據參考資料庫建構覆蓋範圍、透過間隔重複練習、在同一局面下保留多個己方應著，並追蹤未完成的變例與轉置。 清單顯示某一局面下的變化，以及你有多步己方著法的局面。
source: ca311f207b359a79
---

開局庫是類型為「開局庫」的 PGN 檔案，會在分析棋盤上加入 {{label:Board.Tabs.Repertoire}} 和 {{label:Board.Tabs.Practice}} 分頁。開局庫的棋盤在 {{label:Board.Tabs.Repertoire}} 中開啟。

若要建立開局庫，請開啟 [[page:new-tab]] 並點擊 {{label:Home.Card.NewRepertoire.Title}}（或在 [[page:library]] 中建立開局庫檔案）。輸入 {{label:Common.Name}}，選取 {{label:Common.WHITE}} 或 {{label:Common.BLACK}}，也可於 {{label:Home.Card.NewRepertoire.FromPgn}} 下選擇或貼上 PGN，然後點擊 {{label:Common.Create}}。您也能在 {{label:Home.Card.ImportGame.Title}} 中勾選 {{label:Import.SaveToCollection}} 並將檔案類型設為 {{label:Files.FileType.Repertoire}} 來匯入 PGN。

在 {{label:Board.Tabs.Repertoire}} 分頁中建立你的開局庫：
- 點擊 {{label:Board.Practice.Build.ImportPgn}}，將 PGN 檔案或貼上的對局合併至目前開啟的開局庫（不論是否設定參考資料庫皆可使用）。
- 在 [[page:library]] 中設定一個 {{label:Databases.Settings.ReferenceDatabase}}，讓建立器能顯示著法頻率與覆蓋率。
- 在空白開局庫中，您可以從內建的 {{label:Board.Practice.Build.Presets}} 之一開始，或直接在棋盤上輸入著法。
- 使用 {{label:Board.Practice.Build.SetAsStart}}（或在記譜中的著法上按右鍵並選取 {{label:Menu.MarkAsStart}}）標記您開局庫的起始局面。此後練習僅涵蓋該局面以下的變化。以單一樹狀結構保存的開局庫不會要求設定起始局面：它包含您的整個開局庫，改由 {{label:Board.Practice.Build.TrainPart}} 練習其中的一部分。
- 此表列出你的開局庫在目前局面中的每一步著法，包括你的和對手的，也包括起點之前和之外的著法：若著法通往已命名的局面，會顯示其名稱，以及參考資料庫中的占比、對局數和結果、其下的變例數和 {{label:Board.Practice.Build.YourCoverage}}。資料庫中的其他著法在表格下方，點擊一次即可展開。點擊開局庫中的著法即可沿著它前進，點擊其他著法則會加入它。使用 {{label:Board.Practice.Build.NextGap}} 和 {{label:Board.Practice.Build.BiggestGap}} 跳到未覆蓋的對手應著，這些應著的對局數至少達到表頭 {{label:Board.Repertoire.Threshold}}（也可在 [[setting:repertoire-depth]] 中設定）中的數值。

在 {{label:Board.Tabs.Practice}} 分頁中練習你的開局庫：
- 點擊 {{label:Board.Practice.StartPractice}} 透過間隔重複練習到期與新局面，或點擊 {{label:Board.Practice.PracticeFullRepertoire}} 練習開局庫中的所有局面。
- 在棋盤上走出您準備好的著法。若走錯後卡住，請點擊 {{label:Board.Practice.ShowMove}}。
- 使用 {{label:Board.Practice.ShowAll}} 檢視所有卡片、使用 {{label:Board.Practice.ShowLogs}} 檢視紀錄，或使用 {{label:Common.Reset}} 重設進度。
- 練習進度屬於整個開局庫檔案：檔案中的所有對局共用一套卡片。某個對局的分頁會練習並統計該對局的卡片，使用對局自己的顏色；對局沒有顏色時，使用開局庫的顏色。{{label:Common.Reset}} 會讓檔案中的所有對局重新開始，{{label:Board.Practice.ShowLogs}} 顯示整個檔案的複習記錄。
- 有到期卡片的開局庫也會顯示在 [[page:new-tab]] 上的 {{label:Home.Library.Due}} 篩選條件下。
- 在 [[settings-category:repertoire]]（[[setting:practice-grading]]、[[setting:practice-new-per-session]]）中設定間隔重複評分與每次練習的新卡片上限。

在分析棋盤的記譜中：
- 只有一步長的旁支會以虛線框標示為 {{label:Notation.OpenVariation}}，方便您找出尚未完成的分支。按下 {{label:Settings.Keybinds.Actions.NEXT_OPEN_VARIATION}} 快捷鍵可跳至下一個未完成分支。
- 當同一開局庫的另一個分支中也出現相同局面時，著法旁會顯示 {{label:Notation.Transposition}} 圖示；點擊即可跳轉至該分支。
- 在某個變例的末尾，如果該局面在另一個分支中繼續，按右方向鍵會在那裡繼續。只要你留在那個分支中，按左方向鍵就會回到你來時那個變例的末尾；在別處點擊後，它會沿另一個分支後退。

多個己方應著：
開局庫在同一局面下往往會包含不只一個己方應著，例如準備兩套應對，讓對手無法只針對一種做準備。這很正常：練習時，開局庫在該局面下包含的每一個己方應著都算正確，練習會從您走的那步繼續。第一次見到的局面會教您第一個應著。若想把某步棋作為您不走的變化保留在開局庫中，請把它標為錯著（?、?? 或 ?!）：練習會把它算作錯誤，並且從不考它。

樹上的清單：
- {{label:Board.Tabs.Repertoire}} 分頁表格下方的 {{label:Board.Repertoire.Lines.Open}} 會列出目前局面下的每個變化，每列一個：從此處編號的著法、其中最深的名稱以及著法數。換序標誌表示該變化以另一種著法順序儲存，或在樹的其他位置繼續。按兩下某個變化或按 Enter，可在新的分析棋盤中開啟它；在那裡的變更不會改變開局庫。
- 按一下變化以選取（Shift+按一下選取範圍，或使用 {{label:Board.Repertoire.Lines.SelectAll}}），然後一起刪除。確認框會說明將刪除多少變化和著法；{{label:Settings.Keybinds.Actions.UNDO}} (`Ctrl/Cmd+Z`) 可以將其復原。你也可以這樣刪除示範對局或其他不想留在樹中的變化。
- {{label:Board.Repertoire.Replies.Open}} 列出你的開局庫中有不只一步己方著法的局面；標記為 ?、?? 或 ?! 的著法不計入。按一下某個局面或其中一步著法即可前往；清單保持開啟，因此你可以在棋譜中修改或刪除著法後繼續。{{label:Board.Repertoire.Replies.Confirm}} 只會在此清單中隱藏項目：你的檔案和練習保持不變，當其著法改變時項目會再次出現。此清單只有在你開啟時才會出現，在其他地方不計任何數。

作為單一樹狀結構的開局庫：
- 開局庫可透過兩種方式保存：帶章節的多個檔案（每章一局），或保存在單一檔案中的一棵樹，內含所有變化、註解與標記。兩者在棋盤上的運作完全相同：練習、覆蓋率、對手備戰與 Coach 都會以相同方式讀取。
- 若要將您的檔案合併成一棵樹，請開啟 [[page:library]]，選取存放它們的資料夾（若要合併資料庫根目錄中的檔案，則不選取任何資料夾），然後點擊 {{label:Repertoire.Combine.Action}}。勾選檔案，為新開局庫輸入名稱並選擇棋色，再點擊 {{label:Repertoire.Combine.Submit}}。
- 合併會建立一個新檔案。您的原始檔案不會被變更、移動或刪除，兩種形式會並存。
- 兩者之間不會自動同步：在合併後的開局庫中所做的編輯不會套用到各檔案，而在檔案中所做的編輯也不會套用到合併後的開局庫。合併後的開局庫無法再拆回多個檔案。
- 樹狀結構從標準起始局面開始。另一方棋色的章節會被略過；從其他局面開始的章節會接續到該局面出現之處，若找不到則回報為未能放置。
- 章節標題與檔案名稱會成為局面名稱（見下文）。章節標題會標在該章節與其他章節分岔的那一步上，相同標題的所有章節只標註一次。檔案名稱會標在其各章節共有的局面上，但絕不會標在另一個檔案的章節也會經過的局面（例如 1. e4）上；所有檔案名稱開頭共同的前置文字（「白方_」）會被略去。名稱只是初步建議：您可自行重新命名或移除任何名稱。
- 章節第一步之前的註解會放在以該章節命名的局面上，而不是放在整棵樹的開頭。
- 練習進度會沿用：每個局面會保留您最近一次複習的那份副本之排程。複習歷史紀錄不會被複製。只要舊檔案仍然存在，訓練與備戰就會將這些局面計算兩次，直到您自行刪除舊檔案為止。
- 當兩個檔案在同一局面下了不同的己方應著時，兩者都會保留，練習接受其中每一個。
- 合併結束後的報告會列出章節、變化與已命名局面的數量、沿用的訓練進度，以及被略過或未能放置的章節（如有）。
- 以單一樹狀結構保存的開局庫不接受第二盤對局：其棋盤不提供 {{label:Board.Action.AddGame}}，且向其檔案執行 {{label:Databases.NewGame}} 或 {{label:Board.Database.Save}} 會被拒絕。在 [[page:library]] 中，其卡片會列出已命名的局面；點擊其中一項即可在該處開啟樹狀結構。

以單一樹狀結構保存的開局庫中的閱讀與編輯：
- 樹狀結構會以閱讀模式開啟，方便您在不變更內容的情況下瀏覽。您在棋盤上走出的著法或在表格中點擊的著法會沿著開局庫自身的著法前進。開局庫中沒有的著法不會被走出：著法上方會顯示提示並列出該著法，同時提供 {{label:Repertoire.Mode.AddThisMove}}，點擊後會切換到編輯模式並將其加入。
- 在閱讀模式下，記譜只顯示從開局到目前著法的著法及其註解。當 {{label:Board.Tabs.Repertoire}} 分頁顯示參考資料庫的數據後，右方向鍵會跟隨參考資料庫中最常走的著法，否則跟隨第一個著法；練習時則跟隨卡片。
- 刪除著法或變化、匯入 PGN、從其他棋盤加入變化、為局面命名，以及復原或重做這些操作在閱讀模式下同樣可用。無論自動儲存設定為何，它們都會立即儲存；若該次儲存失敗，變更會被撤回並顯示原因。
- 在棋盤上繪圖、新增評註符號、提升變著以及其他所有編輯操作都需要進入編輯模式：點擊記譜標題列中的 {{label:Repertoire.Mode.Edit}}，或在某步著法上按右鍵並選取 {{label:Repertoire.Mode.EditLinesFromHere}} 以編輯其下方的部分。編輯模式會顯示整棵樹，並按原有方式運作（包含自動儲存）。{{label:Repertoire.Mode.Done}} 會儲存並返回閱讀模式。帶著未儲存變更重新開啟的分頁會在編輯模式下開啟。

若要從任何分析棋盤將變化加入開局庫，請在棋盤的 {{label:Board.Action.More}} 選單中選擇 {{label:Repertoire.AddLines.Action}}。選取目標開局庫；若是帶章節的開局庫，再選取章節。棋盤上的著法、註解與標記會被合併；與開局庫不同的己方應著會加在原應著旁邊，而不會取代它，練習接受兩者。只要該開局庫對局的已開啟分頁有未儲存變更或衝突、棋盤起始局面未出現在開局庫中，或沒有任何新內容，就不會寫入任何資料；若在加入變化的同時開局庫發生變動，也不會寫入任何資料，您可以重試。沒有未儲存變更的已開啟開局庫分頁會自動顯示新加入的變化。

已命名的局面與樹的一部分：
- 在記譜中的著法上按右鍵並選取 {{label:Notation.Name.NamePosition}}，即可為其到達的局面命名，例如「Najdorf」。{{label:Notation.Name.Rename}} 與 {{label:Notation.Name.Remove}} 可變更或移除名稱。
- {{label:Board.Tabs.Repertoire}} 分頁按樹的順序列出 {{label:Board.Practice.Build.NamedPositions}}，並顯示其變例數和到期卡片，表格中有一欄 {{label:Board.Practice.Build.Lines}}。點擊已命名的局面即可前往並只顯示該部分；其選單中的 {{label:Board.Practice.Build.TrainPart}} 會開啟 {{label:Board.Tabs.Practice}} 並只練習該部分。
- 拖曳命名局面的把手，即可在同一層級的名稱中按你自己的順序排列；在把手上按空白鍵拿起，用方向鍵移動，再按空白鍵放下。它下面的名稱會隨之移動。順序會立即儲存到檔案中，閱讀模式下也是如此，[[page:library]] 中的卡片也會顯示該順序。未排列的名稱按樹的順序排在已排列的名稱之後。
- 如果一個已命名的局面在自己的著法上方沒有已命名的局面，它會列在其變例轉入該局面的那個已命名部分下面，因此你在跟隨換序之後新增的名稱會留在你來時的開局下。
- 在編輯模式下，在著法上按右鍵並選取 {{label:Notation.Focus.ShowLinesFromHere}}，可只顯示其下方的部分：通往該處的著法會連同註解顯示為一條單純的主線，後面接著其下方的全部內容。記譜標頭中的 {{label:Notation.Focus.ShowWhole}} 可重新顯示整棵樹。
- 當視野中有超過 400 步著法時，已命名的局面會摺疊開啟，僅顯示為包含名稱與變化數的一列；點擊該列即可展開。
- 記譜標題列中的 {{label:Notation.CollapseAll}} 會重新摺疊所有已命名的局面，並回到列表頂端，讓你看到開局的簡短列表。在你轉到其他著法之前，棋盤保持不變；支線保持原樣。
- 著法上方的一行列出通往目前著法途中你命名的局面名稱，從最外層開始，例如「卡羅-康 › 推進變例」，後面是開局的書名。點擊某個名稱即可回到該局面，其標題會展開。途中沒有已命名的局面時，這一行只顯示書名。
- 目前局面的開局樹就是 {{label:Board.Tabs.Repertoire}} 分頁中的表格。帶有移位標記的著法保存在以另一著法順序到達該局面的地方，點擊即可前往。若要讓表格留在記譜旁邊，可把該分頁從分頁列中拖出，作為獨立的區域。
- 當只顯示其中一部分時，{{label:Board.Tabs.Practice}} 只統計並練習該部分的卡片。

大型樹狀結構的限制：
- 資料庫同步會像上傳其他檔案一樣上傳合併後的開局庫。網站每局最多接受 20,000 步著法、40 層巢狀變例與每個檔案 5 MB，且不會顯示局面名稱與摺疊檢視。
- Coach 最多讀取您所詢問局面下方約 8 KB 的開局庫內容。在大型樹靠近開局的位置這只是一部分，而 Coach 也會收到這項說明。
- 開啟的樹同時也會儲存在應用程式的工作階段儲存空間中。接近 100,000 步的樹可能會超出該儲存空間；此時應用程式會發出警告，而檔案本身仍保持儲存狀態。
