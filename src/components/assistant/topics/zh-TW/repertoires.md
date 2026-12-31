---
id: repertoires
title: 開局庫
summary: 建立開局庫、將章節顯示為單一樹狀結構或清單、將變化歸入分組、匯入與加入變化、為局面命名並專注處理其中一部分、依據參考資料庫建構覆蓋範圍、透過間隔重複練習、在同一局面下保留多個己方應著，並追蹤未完成的變例與轉置。 清單顯示某一局面下的變化，以及你有多步己方著法的局面。
source: f243b9130878ff8a
---

開局庫是類型為「開局庫」的 PGN 檔案，會在分析棋盤上加入 {{label:Board.Tabs.Repertoire}} 和 {{label:Board.Tabs.Practice}} 分頁。開局庫檔案中的對局稱為章節，例如每個變例一章。開啟開局庫檔案時，其所有章節會合併成一棵樹顯示（見下文）。開局庫的棋盤在 {{label:Board.Tabs.Repertoire}} 中開啟。可透過[[setting:default-repertoire-panel-tab]]選擇其他面板。

若要建立開局庫，請開啟 [[page:new-tab]] 並點擊 {{label:Home.Card.NewRepertoire.Title}}（或在 [[page:library]] 中建立開局庫檔案）。輸入 {{label:Common.Name}}，選取 {{label:Common.WHITE}} 或 {{label:Common.BLACK}}，也可於 {{label:Home.Card.NewRepertoire.FromPgn}} 下選擇或貼上 PGN，然後點擊 {{label:Common.Create}}。該 PGN 中的每一局都會成為新開局庫中的一個章節；無法讀取或會遺失著法或註解的對局會被略過，並在報告中列出名稱。報告也會說明有多少章節因屬於另一方棋色或從其他局面開始而不在樹中。如果 PGN 將其對局標記為某一方棋色，開局庫會採用該棋色，而不是您選擇的棋色，報告也會說明這一點。您也能在 {{label:Home.Card.ImportGame.Title}} 中勾選 {{label:Import.SaveToCollection}} 並將檔案類型設為 {{label:Files.FileType.Repertoire}} 來匯入 PGN。

在 {{label:Board.Tabs.Repertoire}} 分頁中建立你的開局庫：
- 點擊 {{label:Board.Practice.Build.ImportPgn}}，可將 PGN 檔案中的對局或貼上的對局加入開啟的開局庫（有無參考資料庫皆可）。每局都會作為一個獨立的章節加到檔案末尾，一步完成。無法讀取、或會遺失著法或註解的對局會被略去並列出；如果開局庫會超出其限制，則不寫入任何內容。加入的章節若屬於另一方顏色，或從另一個局面開始，會留在檔案中，並列在 {{label:Repertoire.View.Games}} 下。
- 在 [[page:library]] 中設定一個 {{label:Databases.Settings.ReferenceDatabase}}，讓建立器能顯示著法頻率與覆蓋率。
- 在空白開局庫中，您可以從內建的 {{label:Board.Practice.Build.Presets}} 之一開始，或直接在棋盤上輸入著法。
- 使用 {{label:Board.Practice.Build.SetAsStart}}（或在記譜中的著法上按右鍵並選取 {{label:Menu.MarkAsStart}}）標記您開局庫的起始局面。此後練習僅涵蓋該局面以下的變化。整個開局庫的樹狀結構不會要求設定起始局面：它包含您的整個開局庫，改由 {{label:Board.Practice.Build.TrainPart}} 練習其中的一部分。
- 此表列出你的開局庫在目前局面中的每一步著法，包括你的和對手的，也包括起點之前和之外的著法：若著法通往已命名的局面，會顯示其名稱，以及參考資料庫中的占比、對局數和結果、其下的變例數和 {{label:Board.Practice.Build.YourCoverage}}。資料庫中的其他著法在表格下方，點擊一次即可展開。點擊開局庫中的著法即可沿著它前進，點擊其他著法則會加入它。使用 {{label:Board.Practice.Build.NextGap}} 和 {{label:Board.Practice.Build.BiggestGap}} 跳到未覆蓋的對手應著，這些應著的對局數至少達到表頭 {{label:Board.Repertoire.Threshold}}（也可在 [[setting:repertoire-depth]] 中設定）中的數值。

在 {{label:Board.Tabs.Practice}} 分頁中練習你的開局庫：
- 點擊 {{label:Board.Practice.StartPractice}} 透過間隔重複練習到期與新局面，或點擊 {{label:Board.Practice.PracticeFullRepertoire}} 練習開局庫中的所有局面。
- 章節的分頁只練習該章節：{{label:Board.Practice.PracticeWholeChapter}} 練習其中所有局面，{{label:Board.Practice.TrainWholeRepertoire}} 訓練所有章節中到期和新的局面。
- 在 [[page:library]] 中，開局庫的 {{label:Files.Folder.Train}} 和資料夾的 {{label:Files.Folder.TrainFolder}} 會立即開始限時訓練，時長為上次在 {{label:Home.Card.TrainOpenings.Title}} 中選擇的時間。訓練先問待複習的局面，再問從未訓練過的局面，直到時間結束。
- 若只想訓練一部分，請在 [[page:library]] 的清單中以右鍵點選某一章節並選擇 {{label:Files.Folder.Train}}；在已命名分節的第一個章節上，{{label:Files.LineSection.Train}} 會訓練整個分節。在 {{label:Home.Card.TrainOpenings.Title}} 中選定一個開局庫後，也可以這樣選擇。在棋譜中以右鍵點選某一著並選擇 {{label:Notation.TrainFromHere}}，即可訓練其後的所有著法。在樹中更早出現過的局面，會在那裡提問。訓練先出現到期的和新的局面，然後是該部分的其餘局面，直到時間用完或每個局面都出現過一次。
- 在棋盤上走出您準備好的著法。若走錯後卡住，請點擊 {{label:Board.Practice.ShowMove}}。
- 使用 {{label:Board.Practice.ShowAll}} 檢視所有卡片、使用 {{label:Board.Practice.ShowLogs}} 檢視紀錄，或使用 {{label:Common.Reset}} 重設進度。
- 練習進度屬於整個開局庫檔案：檔案中的所有章節共用一套卡片。樹狀結構會練習並統計整棵樹的卡片；某個章節的分頁會練習並統計該章節的卡片，使用章節自己的顏色；章節沒有顏色時，使用開局庫的顏色。{{label:Common.Reset}} 會讓檔案中的所有章節重新開始，{{label:Board.Practice.ShowLogs}} 顯示整個檔案的複習記錄。
- 有待訓練局面的開局庫也會顯示在 [[page:new-tab]] 上的 {{label:Home.Library.Due}} 篩選條件下。這個數字包括所有從未訓練過的局面和所有待複習的局面，不含已暫停的章節。回答過的局面會從數字中移除，直到下次複習：起初是幾分鐘，之後是幾天、幾週。點擊開局庫時，若有待複習卡片屬於這棵樹，就會開啟樹狀結構；否則開啟包含第一張待複習卡片的章節。沒有待複習卡片時，由從未訓練過的卡片決定。限時練習也會在同一處訓練每張卡片。
- 在 [[settings-category:repertoire]]（[[setting:practice-grading]]、[[setting:practice-new-per-session]]）中設定間隔重複評分與每次練習的新卡片上限。

暫停你現在不下的開局庫：
在 [[page:library]] 中選擇一個開局庫檔案，然後在它的 ⋯ 選單中選擇 {{label:Files.TrainingPause.Pause}}；若只想暫停一個章節，就在清單中右鍵點擊該章節。之後 {{label:Home.Card.TrainOpenings.Title}}、待訓練局面數和對手備戰都會將其排除，資料庫會將該檔案標為 {{label:Files.TrainingPause.Paused}} 或 {{label:Files.TrainingPause.PartlyPaused}}。它的著法和你的練習進度都會保留，你仍可以在它自己的分頁中練習它。未暫停的章節也有的局面仍留在訓練中。{{label:Files.TrainingPause.Resume}} 可將其恢復；期間到期的卡片會立即到期。暫停以 [Training "paused"] 寫入每個章節的 PGN，因此會隨檔案同步到你的其他裝置。

若只想暫停一個變化，在棋譜中右鍵點擊它的第一步棋，然後選擇 {{label:Notation.PauseFromHere}}。這步棋及其後的所有著法就會從訓練、待訓練局面數和對手備戰中排除，在開局庫自己的分頁中練習時也一樣。該變化仍留在開局庫中，以暗色和暫停標誌顯示，並繼續計入覆蓋率。如果你在訓練中走了已暫停的著法，Studio 會告訴你，並要求走另一步，不計為錯誤。其他變化也會到達的局面仍留在訓練中。在該變化的任意一步棋上選擇 {{label:Files.TrainingPause.Resume}}，即可連同進度一起恢復。這種暫停也寫在 PGN 中，即該著法處的 [%crpause]。

在分析棋盤的記譜中：
- 只有一步長的旁支會以虛線框標示為 {{label:Notation.OpenVariation}}，方便您找出尚未完成的分支。按下 {{label:Settings.Keybinds.Actions.NEXT_OPEN_VARIATION}} 快捷鍵可跳至下一個未完成分支。只有開局庫會顯示此標記；在對局和其他檔案中，只有一步的旁支不會被標示。
- 當同一開局庫的另一個分支中也出現相同局面時，著法旁會顯示 {{label:Notation.Transposition}} 圖示；點擊即可跳轉至該分支。如果圖示標明的是另一個章節，該章節會在同一分頁中開啟，著法上方的按鈕可帶你回到原來的著法。在對局檔案中，另一盤對局會在新分頁中開啟。如果多處出現該局面，圖示會顯示清單：先是以另一種著法順序到達的對局或章節，然後是著法相同的。點擊其中一項即可開啟。
- 在某個變例的末尾，如果該局面在另一個分支中繼續，按右方向鍵會在那裡繼續。只要你留在那個分支中，按左方向鍵就會回到你來時那個變例的末尾；在別處點擊後，它會沿另一個分支後退。

多個己方應著：
開局庫在同一局面下往往會包含不只一個己方應著，例如準備兩套應對，讓對手無法只針對一種做準備。這很正常：練習時，開局庫在該局面下包含的每一個己方應著都算正確，練習會從您走的那步繼續。在章節自己的分頁中，只有其他章節包含的應著也不算錯誤：練習會提示這步棋在您的開局庫中，並要求走主線著法。第一次見到的局面會教您第一個應著。若想把某步棋作為您不走的變化保留在開局庫中，請把它標為錯著（?、?? 或 ?!）：練習會把它算作錯誤，並且從不考它。

樹上的清單：
- 單一章節的 {{label:Board.Tabs.Repertoire}} 分頁中，表格下方的 {{label:Board.Repertoire.Lines.Open}} 會列出目前局面下的每個變化，每列一個：從此處編號的著法、其中最深的名稱以及著法數。換序標誌表示該變化以另一種著法順序儲存，或在樹的其他位置繼續。按兩下某個變化或按 Enter，可在新的分析棋盤中開啟它；在那裡的變更不會改變開局庫。
- 按一下變化以選取（Shift+按一下選取範圍，或使用 {{label:Board.Repertoire.Lines.SelectAll}}），然後一起刪除。確認框會說明將刪除多少變化和著法；{{label:Settings.Keybinds.Actions.UNDO}} (`Ctrl/Cmd+Z`) 可以將其復原。你也可以這樣刪除示範對局或其他不想留在樹中的變化。
- {{label:Board.Repertoire.Replies.Open}} 列出你的開局庫中有不只一步己方著法的局面；標記為 ?、?? 或 ?! 的著法不計入。按一下某個局面或其中一步著法即可前往；清單保持開啟，因此你可以在棋譜中修改或刪除著法後繼續。{{label:Board.Repertoire.Replies.TrainOnly}} 會將你選擇的著法保留在訓練中，並暫停其他著法及其後的所有內容；它們也會從對手準備中移除。{{label:Board.Repertoire.Replies.TrainMainMoves}} 會一次處理清單中的所有局面：預覽會顯示每個局面保留哪一步，點擊另一步即可改為保留它，取消勾選的局面保持不變。你在對局中的第一步起初未勾選，因為它往往代表整個開局庫。若會暫停某一章節的主線，該局面起初也未勾選，預覽會顯示該章節的名稱。復原一次即可還原整個操作。在開局庫的樹中，這涵蓋所有章節；在某一章節的分頁中，僅涵蓋該章節。{{label:Board.Repertoire.Replies.Confirm}} 只會在此清單中隱藏項目：你的檔案和練習保持不變，當其著法改變時項目會再次出現。{{label:Board.Repertoire.Check.Title}} 下的對應列會顯示仍有多個未確認著法在訓練中的局面數。

開局庫的樹與章節：
- 從 [[page:library]] 或 [[page:new-tab]] 開啟開局庫時會開啟它的樹：每個檔案對應一個分頁，其中所有屬於開局庫棋色的章節都會合併成一棵樹。再次開啟該檔案會回到該分頁。
- 開局庫的棋色取決於其中多數章節所執的棋色；自身未設定棋色的章節視為開局庫的棋色。另一方棋色的章節、從其他局面開始的章節以及無法讀取的章節仍留在檔案中，但不屬於這棵樹。
- 在 {{label:Board.Tabs.Repertoire}} 分頁中，可在 {{label:Repertoire.View.Tree}}、{{label:Repertoire.View.Games}} 與 {{label:Repertoire.View.Folders}} 之間切換（見下文）。章節檢視會列出檔案中的章節：可在獨立分頁中開啟其中一章、調整順序或開始一個分節。不屬於這棵樹的章節會在其所在列中說明原因。若要一次移除多章，請勾選它們（或按住 Ctrl 點按，按住 Shift 點按選取範圍），然後點按 {{label:Files.RemoveSelected}}；確認視窗會說明將移除多少章。
- 開啟清單上方的 {{label:Repertoire.Games.PositionOnly}}，即可查看哪些章節包含棋盤上的局面，變著中的局面或以其他著法順序形成的局面也包括在內。清單會隨棋盤變化，從中開啟的章節會停在該局面。從 {{label:Repertoire.View.Games}} 開啟的章節會在自己的 {{label:Board.Tabs.Repertoire}} 分頁中顯示同一清單：在那裡點按另一章，即可在同一分頁中查看。{{label:Repertoire.View.ThisChapter}} 僅顯示目前開啟章節的表格；切換按鈕左側帶有開局庫名稱的按鈕可返回整個開局庫的分頁。
- 在樹中所做的編輯會儲存到各個章節中：新著法會寫入包含其前一步局面的最後一個章節；移除的著法會從包含它的每一個章節中刪除；修改的註解或標記會寫入包含該著法的每一個章節。未受編輯影響的章節以及樹之外的章節會維持原樣。
- 如果另一個分頁對此次變更涉及的某個章節有未儲存的變更（提示訊息會列出該分頁名稱）、需要改變來自不同章節的著法順序，或會導致某個章節遺失內容，儲存就會被拒絕，而樹會保留您的變更。請先儲存或關閉另一個分頁，再重新儲存。
- 樹的棋盤僅在檢視時翻轉方向：章節本身的棋色維持不變。樹中不提供 {{label:Board.Action.AddGame_chapter}}；若要新增章節，請使用 [[page:library]] 中的 {{label:Databases.NewGame_chapter}} 或開啟一個章節。每個開局庫都可以加入新章節，即使只有一章也是如此。
- 從 [[page:library]] 中開局庫卡片上的已命名局面、從 Coach 或從對手備戰中顯示某個局面時，若這棵樹包含該局面且為開局庫的棋色，就會在樹中該位置開啟，否則開啟包含該局面的章節。
- 在 [[page:library]] 中，開局庫卡片會在其章節上方列出樹中的已命名局面；點擊其中一項即可在樹中該位置開啟。
- 在較早版本中以單一樹狀結構保存的檔案就是只包含一個章節的開局庫：它會作為樹開啟，且像其他開局庫一樣可以加入新章節。

合併開局庫：
- 若要將多個開局庫檔案合併在一起，請開啟 [[page:library]]，選取存放它們的資料夾（若要合併資料庫根目錄中的檔案，則不選取任何資料夾），然後點擊 {{label:Repertoire.Combine.Action}}。勾選檔案，為新開局庫輸入名稱並選擇棋色，再點擊 {{label:Repertoire.Combine.Submit}}。
- 新開局庫會依檔案順序包含所勾選檔案中以選定棋色執棋的章節。從每個檔案中取出的第一個章節會開始一個以該檔案命名的分節。不會為局面命名，也不會移動任何註解。
- 合併會建立一個新檔案。您的原始檔案不會被變更、移動或刪除。兩者之間不會自動同步：在新開局庫中所做的編輯不會套用到各檔案，而在檔案中所做的編輯也不會套用到新開局庫。
- 練習進度會沿用：每個局面會保留您最近一次複習的那份副本之排程。複習歷史紀錄不會被複製。只要舊檔案仍然存在，訓練與備戰就會將這些局面計算兩次，直到您自行刪除舊檔案為止。
- 合併結束後的報告會列出章節數量、沿用的練習進度，以及因屬於另一方棋色或無法使用而被略過的章節。報告也會說明有多少章節從其他局面開始，因而不在樹中。

變化與分組：
- {{label:Board.Tabs.Repertoire}} 分頁中的 {{label:Repertoire.View.Folders}} 會依分組分節列出目前局面下的變化，例如為每位您備戰的對手建立一個分組。每條變化最初都在 {{label:Board.Repertoire.Folders.Main}} 中。在棋盤上走棋後，清單中只會保留新局面下方仍有變化的分組。
- 每個分組會顯示其中包含多少條變化、已學會多少條（您訓練的變化中之每個局面都已練習過）以及有多少條到期。點擊分組旁的箭頭可將其收合或展開。
- 選取變化（按一下、Shift+按一下選取範圍，或勾選分組旁的核取方塊以選取其中所有變化），然後點擊 {{label:Board.Repertoire.Folders.Move}}，即可將它們移到現有分組，或在其中命名一個新的分組；名稱長度為 1 到 80 個字元，且不能為 {{label:Board.Repertoire.Folders.Main}}。移動會立即儲存（在閱讀模式下也是如此），{{label:Settings.Keybinds.Actions.UNDO}} 可將其復原。分組只要包含變化就會存在：移走其中的最後一條變化後，該分組即消失。
- 分組旁的 {{label:Board.Repertoire.Folders.Train}} 會開啟 {{label:Board.Tabs.Practice}}，並依一般練習規則練習該分組變化中的到期局面與新局面。
- 一條變化是通往某條分支末端的一條路徑，因此每條變化只屬於一個分組。之後在編輯模式下或透過匯入加入的變化，會落入它所分出那條變化的分組中。若一條較短的變化被另一條變化延續，它就是那條較長變化的一部分，並位於其分組中。當兩份備戰共享整條變化時，它會放在兩個分組中的其中一個裡。分組共享的開局著法會隨每個分組一起練習，而透過兩種著法順序都能到達的局面，即使分組中只包含另一種著法順序，也會在樹中先出現的位置提問。
- 分組作為著法上的標記儲存在檔案中，因此會隨開局庫一起保存，包括透過資料庫同步傳輸。

開局庫樹中的閱讀與編輯：
- 樹狀結構會以閱讀模式開啟，方便您在不變更內容的情況下瀏覽。您在棋盤上走出的著法或在表格中點擊的著法會沿著開局庫自身的著法前進。開局庫中沒有的著法也會被走出，但放在開局庫之外：棋譜在該變化之後以斜體顯示它，著法上方的提示會列出該著法。繼續走棋即可查看後續著法；左方向鍵可後退。當您的著法到達開局庫中的某個局面時，棋盤會跳到該處，提示提供 {{label:Repertoire.Mode.AddTransposition}}，將您的著法順序加入開局庫。{{label:Repertoire.Mode.AddThisLine}} 會加入您走到目前所示著法為止的著法。兩者都會立即儲存，新著法會加入包含其起始局面的最後一個章節。除此之外不會加入它們：切換到編輯模式、重新開啟或關閉分頁都會捨棄它們。
- 在閱讀模式下，記譜只顯示從開局到目前著法的著法，註解取自目前著法所來自的章節：檔案中第一個包含該著法的章節。該章節不包含的著法顯示樹的註解，樹彙集了所有章節的註解。當 {{label:Board.Tabs.Repertoire}} 分頁顯示參考資料庫的數據後，右方向鍵會跟隨參考資料庫中最常走的著法，否則跟隨第一個著法；練習時則跟隨卡片。
- 閱讀模式只顯示目前著法的註解。線路中較早的有註解著法會改為顯示一個小註解標記：將指標移到標記上可閱讀註解，點擊則跳到該著法。要查看線路的全部註解，請在棋譜的 {{label:Notation.ViewOptions}} 選單中關閉 {{label:Notation.CurrentCommentOnly}}。
- 刪除著法或變化、匯入 PGN、從其他棋盤加入變化、為局面命名、將變化移到分組，以及復原或重做這些操作在閱讀模式下同樣可用。無論自動儲存設定為何，它們都會立即儲存；若該次儲存失敗，變更會被撤回並顯示原因。
- 在棋盤上繪圖、新增評註符號、提升變著以及其他所有編輯操作都需要進入編輯模式：點擊記譜標題列中的 {{label:Repertoire.Mode.Edit}}，或在某步著法上按右鍵並選取 {{label:Repertoire.Mode.EditLinesFromHere}} 以編輯其下方的部分。編輯模式會顯示整棵樹，並按原有方式運作（包含自動儲存）。{{label:Repertoire.Mode.Done}} 會儲存並返回閱讀模式。帶著未儲存變更重新開啟的分頁會在編輯模式下開啟。

要從任意分析棋盤把變化帶入開局庫，請在棋盤的 {{label:Board.Action.More}} 選單中選擇 {{label:Repertoire.AddLines.Action}}，然後選擇開局庫。棋盤的著法、註解和標記會作為一個新章節加到檔案末尾，使用開局庫的顏色；棋盤保持不變。這些著法像其他章節的著法一樣併入樹中：與開局庫不同的己方應著會放在其旁邊，練習兩者都接受。當開局庫的樹或其最後一個章節在開啟的分頁中有未儲存的變更時，或開局庫會超出其限制時，不寫入任何內容；如果加入期間開局庫發生變化，則不寫入任何內容，你可以再試一次。沒有未儲存變更的已開啟開局庫樹會自動顯示新的變化。

已命名的局面與樹的一部分：
- 在記譜中的著法上按右鍵並選取 {{label:Notation.Name.NamePosition}}，即可為其到達的局面命名，例如「Najdorf」。{{label:Notation.Name.Rename}} 與 {{label:Notation.Name.Remove}} 可變更或移除名稱。你也可以走到某個局面，再按一下 {{label:Board.Tabs.Repertoire}} 分頁中的 {{label:Notation.Name.Title}}。
- {{label:Board.Tabs.Repertoire}} 分頁按樹的順序列出 {{label:Board.Practice.Build.NamedPositions}}，並顯示其變例數和到期卡片，表格中有一欄 {{label:Board.Practice.Build.Lines}}。點擊已命名的局面即可前往並只顯示該部分；其選單中的 {{label:Board.Practice.Build.TrainPart}} 會開啟 {{label:Board.Tabs.Practice}} 並只練習該部分。
- 拖曳命名局面的把手，即可在同一層級的名稱中按你自己的順序排列；在把手上按空白鍵拿起，用方向鍵移動，再按空白鍵放下。它下面的名稱會隨之移動。順序會立即儲存到檔案中，閱讀模式下也是如此，[[page:library]] 中的卡片也會顯示該順序。未排列的名稱按樹的順序排在已排列的名稱之後。
- 如果一個已命名的局面在自己的著法上方沒有已命名的局面，它會列在其變例轉入該局面的那個已命名部分下面，因此你在跟隨換序之後新增的名稱會留在你來時的開局下。
- 在編輯模式下，在著法上按右鍵並選取 {{label:Notation.Focus.ShowLinesFromHere}}，可只顯示其下方的部分：通往該處的著法會連同註解顯示為一條單純的主線，後面接著其下方的全部內容。在到達該部分之前，右方向鍵和 {{label:Common.MoveControls.GoToEnd}} 會沿著這條主線前進。記譜標頭中的 {{label:Notation.Focus.ShowWhole}} 可重新顯示整棵樹。
- 當視野中有超過 400 步著法時，已命名的局面會摺疊開啟，僅顯示為包含名稱與變化數的一列；點擊該列即可展開。
- 記譜標題列中的 {{label:Notation.CollapseAll}} 會重新摺疊所有已命名的局面，並回到列表頂端，讓你看到開局的簡短列表。在你轉到其他著法之前，棋盤保持不變；支線保持原樣。
- 著法上方的一行列出通往目前著法途中你命名的局面名稱，從最外層開始，例如「卡羅-康 › 推進變例」，後面是開局的書名。點擊某個名稱即可回到該局面，其標題會展開。途中沒有已命名的局面時，這一行只顯示書名。
- 目前局面的開局樹就是 {{label:Board.Tabs.Repertoire}} 分頁中的表格。帶有移位標記的著法保存在以另一著法順序到達該局面的地方，點擊即可前往。若要讓表格留在記譜旁邊，可把該分頁從分頁列中拖出，作為獨立的區域。
- 當只顯示其中一部分時，{{label:Board.Tabs.Practice}} 只統計並練習該部分的卡片。

大型樹狀結構的限制：
- 資料庫同步會像上傳其他檔案一樣上傳開局庫。網站每局最多接受 20,000 步著法、40 層巢狀變例與每個檔案 5 MB，且不會顯示局面名稱與摺疊檢視。
- Coach 最多讀取您所詢問局面下方約 8 KB 的開局庫內容。在大型樹靠近開局的位置這只是一部分，而 Coach 也會收到這項說明。
- 如果開局庫過大而無法合併（例如超過 2,000 個章節、32 MB 或 100,000 個局面），則會顯示原因及其章節，而不是樹。如果其中的章節從不同局面開始，且沒有一個從正常的初始局面開始，也是如此。
- 開啟的樹同時也會儲存在應用程式的工作階段儲存空間中。接近 100,000 步的樹可能會超出該儲存空間；此時應用程式會發出警告，而檔案本身仍保持儲存狀態。
