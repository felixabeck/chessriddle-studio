---
id: repertoires
title: 開局庫
summary: 建立開局庫、以檔案或單一樹狀結構管理、匯入與加入變化、為局面命名並專注處理其中一部分、依據參考資料庫建構覆蓋範圍、透過間隔重複練習、在同一局面下保留多個己方應著，並追蹤未完成的變例、轉置與檢視標記。
source: 9f6c355cc196d048
---

開局庫是類型為「開局庫」的 PGN 檔案，會在分析棋盤上新增 {{label:Board.Tabs.Practice}} 分頁。

若要建立開局庫，請開啟 [[page:new-tab]] 並點擊 {{label:Home.Card.NewRepertoire.Title}}（或在 [[page:library]] 中建立開局庫檔案）。輸入 {{label:Common.Name}}，選取 {{label:Common.WHITE}} 或 {{label:Common.BLACK}}，也可於 {{label:Home.Card.NewRepertoire.FromPgn}} 下選擇或貼上 PGN，然後點擊 {{label:Common.Create}}。您也能在 {{label:Home.Card.ImportGame.Title}} 中勾選 {{label:Import.SaveToCollection}} 並將檔案類型設為 {{label:Files.FileType.Repertoire}} 來匯入 PGN。

在 {{label:Board.Tabs.Practice}} -> {{label:Board.Practice.Build}} 中建立您的開局庫：
- 點擊 {{label:Board.Practice.Build.ImportPgn}}，將 PGN 檔案或貼上的對局合併至目前開啟的開局庫（不論是否設定參考資料庫皆可使用）。
- 在 [[page:library]] 中設定一個 {{label:Databases.Settings.ReferenceDatabase}}，讓建立器能顯示著法頻率與覆蓋率。
- 在空白開局庫中，您可以從內建的 {{label:Board.Practice.Build.Presets}} 之一開始，或直接在棋盤上輸入著法。
- 使用 {{label:Board.Practice.Build.SetAsStart}}（或在記譜中的著法上按右鍵並選取 {{label:Menu.MarkAsStart}}）標記您開局庫的起始局面。此後練習僅涵蓋該局面以下的變化。以單一樹狀結構保存的開局庫不會要求設定起始局面：它包含您的整個開局庫，改由 {{label:Board.Practice.Build.TrainPart}} 練習其中的一部分。
- 點擊 {{label:Board.Practice.Build.OpponentMoves}} 或 {{label:Board.Practice.Build.YourResponse}} 中的著法以新增或跟隨變化。使用 {{label:Board.Practice.Build.NextGap}} 與 {{label:Board.Practice.Build.BiggestGap}} 跳轉至超過 [[setting:repertoire-depth]] 所設最小對局數且尚未覆蓋的對手應著。

在 {{label:Board.Tabs.Practice}} -> {{label:Board.Practice.Train}} 中練習您的開局庫：
- 點擊 {{label:Board.Practice.StartPractice}} 透過間隔重複練習到期與新局面，或點擊 {{label:Board.Practice.PracticeFullRepertoire}} 練習開局庫中的所有局面。
- 在棋盤上走出您準備好的著法。若走錯後卡住，請點擊 {{label:Board.Practice.ShowMove}}。
- 使用 {{label:Board.Practice.ShowAll}} 檢視所有卡片、使用 {{label:Board.Practice.ShowLogs}} 檢視紀錄，或使用 {{label:Common.Reset}} 重設進度。
- 有到期卡片的開局庫也會顯示在 [[page:new-tab]] 上的 {{label:Home.Library.Due}} 篩選條件下。
- 在 [[settings-category:repertoire]]（[[setting:practice-grading]]、[[setting:practice-new-per-session]]）中設定間隔重複評分與每次練習的新卡片上限。

在分析棋盤的記譜中：
- 只有一步長的旁支會以虛線框標示為 {{label:Notation.OpenVariation}}，方便您找出尚未完成的分支。按下 {{label:Settings.Keybinds.Actions.NEXT_OPEN_VARIATION}} 快捷鍵可跳至下一個未完成分支。
- 當同一開局庫的另一個分支中也出現相同局面時，著法旁會顯示 {{label:Notation.Transposition}} 圖示；點擊即可跳轉至該分支。
- 當匯入的 PGN 為您這一方包含不同的應著時，匯入的著法會附加為變例並標記為 {{label:Notation.ReviewMove}}。您可以保留它（見下文），或在該著法上按右鍵並選取 {{label:Menu.MarkAsReviewed}} 清除標記。

多個己方應著：
- 開局庫在同一局面下往往會包含不只一個己方應著，例如準備兩套應對，讓對手無法只針對其中一種做準備。這很正常。練習會要求走出主變著法（第一步），同時也會接受您在旁邊保留的每一步著法。
- 樹狀統計列會顯示有多少個局面包含多個己方應著，以及其中有多少個應著練習尚未接受。點擊該數字即可跳至下一步這樣的著法。將游標停在該著法上時，{{label:TreeStats.KeepThisMove}} 會保留它；「全部保留」則會一步保留您目前檢視部分（透過 {{label:Notation.Focus.ShowLinesFromHere}} 顯示的部分，否則為整個開局庫）中的所有此類著法，且這一步可以復原。
- 您也可以在某個應著上按右鍵並選取 {{label:Notation.KeepBoth}}；{{label:Notation.StopKeepingBoth}} 可取消此設定。
- 您標記為錯著（?、?? 或 ?!）的應著屬於「為什麼不走這一步」的變化：它絕不會被計入此處，也絕不會為您保留。
- 練習會在局面於開局庫中首次出現的位置提問。僅出現在同一局面經其他著法再次到達之處的應著不會被計入，因為練習絕不會在那裡提問。

作為單一樹狀結構的開局庫：
- 開局庫可透過兩種方式保存：帶章節的多個檔案（每章一局），或保存在單一檔案中的一棵樹，內含所有變化、註解與標記。兩者在棋盤上的運作完全相同：練習、覆蓋率、對手備戰與 Coach 都會以相同方式讀取。
- 若要將您的檔案合併成一棵樹，請開啟 [[page:library]]，選取存放它們的資料夾（若要合併資料庫根目錄中的檔案，則不選取任何資料夾），然後點擊 {{label:Repertoire.Combine.Action}}。勾選檔案，為新開局庫輸入名稱並選擇棋色，再點擊 {{label:Repertoire.Combine.Submit}}。
- 合併會建立一個新檔案。您的原始檔案不會被變更、移動或刪除，兩種形式會並存。
- 兩者之間不會自動同步：在合併後的開局庫中所做的編輯不會套用到各檔案，而在檔案中所做的編輯也不會套用到合併後的開局庫。合併後的開局庫無法再拆回多個檔案。
- 樹狀結構從標準起始局面開始。另一方棋色的章節會被略過；從其他局面開始的章節會接續到該局面出現之處，若找不到則回報為未能放置。
- 章節標題與檔案名稱會成為局面名稱（見下文）。章節標題會標在該章節與其他章節分岔的那一步上，相同標題的所有章節只標註一次。檔案名稱會標在其各章節共有的局面上，但絕不會標在另一個檔案的章節也會經過的局面（例如 1. e4）上；所有檔案名稱開頭共同的前置文字（「白方_」）會被略去。名稱只是初步建議：您可自行重新命名或移除任何名稱。
- 章節第一步之前的註解會放在以該章節命名的局面上，而不是放在整棵樹的開頭。
- 練習進度會沿用：每個局面會保留您最近一次複習的那份副本之排程。複習歷史紀錄不會被複製。只要舊檔案仍然存在，訓練與備戰就會將這些局面計算兩次，直到您自行刪除舊檔案為止。
- 若兩個檔案在同一局面走了不同的己方應著，兩者都會保留，且原檔案練習過的應著會設為保留，因此練習會像從前一樣接受其中的每一步。在原檔案中只是旁支變化的應著仍保持為旁支變化。合併不會標記任何內容為待複查。
- 結束時的報告會列出已合併的章節、變化、保留的應著、有多個應著的局面、建立的名稱、略過或未能放置的章節，以及沿用的進度。
- 以單一樹狀結構保存的開局庫不接受第二盤對局：其棋盤不提供 {{label:Board.Action.AddGame}}，且向其檔案執行 {{label:Databases.NewGame}} 或 {{label:Board.Database.Save}} 會被拒絕。在 [[page:library]] 中，其卡片會列出已命名的局面；點擊其中一項即可在該處開啟樹狀結構。

若要從任何分析棋盤將變化加入開局庫，請在棋盤的 {{label:Board.Action.More}} 選單中選擇 {{label:Repertoire.AddLines.Action}}。選取目標開局庫；若是帶章節的開局庫，再選取章節。棋盤上的著法、註解與標記會合併進去，而與開局庫不同的己方應著會因為您尚未確認它屬於此處而被標記待複查；可使用 {{label:TreeStats.KeepThisMove}} 或 {{label:Notation.KeepBoth}} 保留它。只要該開局庫對局的已開啟分頁有未儲存變更或衝突、棋盤起始局面未出現在開局庫中，或沒有任何新內容，就不會寫入任何資料；若在加入變化的同時開局庫發生變動，也不會寫入任何資料，您可以重試。沒有未儲存變更的已開啟開局庫分頁會自動顯示新加入的變化。

已命名的局面與樹的一部分：
- 在記譜中的著法上按右鍵並選取 {{label:Notation.Name.NamePosition}}，即可為其到達的局面命名，例如「Najdorf」。{{label:Notation.Name.Rename}} 與 {{label:Notation.Name.Remove}} 可變更或移除名稱。
- {{label:Board.Tabs.Practice}} -> {{label:Board.Practice.Build}} 會依樹的順序顯示 {{label:Board.Practice.Build.NamedPositions}} 及其變化數與到期卡片，著法清單也會顯示 {{label:Board.Practice.Build.Lines}} 欄。點擊已命名的局面即可前往該處並只顯示這一部分；其選單中的 {{label:Board.Practice.Build.TrainPart}} 僅練習這一部分。
- 在著法上按右鍵並選取 {{label:Notation.Focus.ShowLinesFromHere}}，可只顯示其下方的部分：通往該處的著法會連同註解顯示為一條單純的主線，後面接著其下方的全部內容。記譜標頭中的 {{label:Notation.Focus.ShowWhole}} 可重新顯示整棵樹。
- 當視野中有超過 400 步著法時，已命名的局面會摺疊開啟，僅顯示為包含名稱與變化數的一列；點擊該列即可展開。
- 當只顯示其中一部分時，{{label:Board.Practice.Train}} 僅計算並練習該部分的卡片。

大型樹狀結構的限制：
- 資料庫同步會像上傳其他檔案一樣上傳合併後的開局庫。網站每局最多接受 20,000 步著法、40 層巢狀變例與每個檔案 5 MB，且不會顯示局面名稱與摺疊檢視。
- Coach 最多讀取您所詢問局面下方約 8 KB 的開局庫內容。在大型樹靠近開局的位置這只是一部分，而 Coach 也會收到這項說明。
- 開啟的樹同時也會儲存在應用程式的工作階段儲存空間中。接近 100,000 步的樹可能會超出該儲存空間；此時應用程式會發出警告，而檔案本身仍保持儲存狀態。
