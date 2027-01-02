---
id: coach-training
title: 教練：你的訓練
summary: 在 Studio 中依自己的規則管理訓練計畫、學習教材、以分鐘記錄的訓練筆記以及每週或每月回顧。
source: 3b334529d3ca2b68
---

開啟 [[page:coach]] ({{label:SideBar.Coach}}) 並切換至 [[page:coach-training]] ({{label:Coach.Section.Training}})，即可在同一個地方管理你的訓練計畫、教材、訓練筆記與回顧。這裡的所有功能都無需 AI 連線，也沒有任何強制項目。只要不使用 AI 連線，你的訓練內容就留在這台電腦上：使用時，每次向個人 Coach 提問，其中一部分會傳送給你的 AI 供應商。主題「Coach 與 AI 連線」列出了傳送的內容。

尚無計畫時，{{label:Coach.Section.Training}} 會詢問你想如何制定計畫：
- {{label:Coach.Training.Setup.PlanWithCoach}}：存在 AI 連線時顯示。在側邊面板中開啟教練，並請它幫你制定訓練計畫。如果目前的對話已有訊息，教練會先詢問：{{label:PersonalCoach.Start.Question.New}}、{{label:PersonalCoach.Start.Question.Continue}} 或 {{label:PersonalCoach.Start.Question.NotNow}}。在提出計畫之前，如果教練還不知道，它會先問你每週有多少時間、想達成什麼目標以及大致棋力如何。「{{label:Coach.WriteAccess.Training}}」的寫入權限開啟時（一開始即為開啟），教練會自行儲存計畫，你可以復原。權限關閉時，教練只提出計畫，由你在計畫編輯器中儲存。
- {{label:Coach.Training.Setup.StartFromTemplate}}：輸入每週想訓練的時數（1 到 40），然後選擇 {{label:Coach.Training.Setup.UseTemplate}}。範本把時間平均分到四個領域：計算（我想得有多好？）、學習（我知道與理解什麼？）、實戰（我能把它用得多好？）與復盤（我能從自己的對局中學到什麼？）。它對你一無所知；儲存前可任意修改。等級分較低時，戰術訓練通常收穫更大；等級分越高，開局準備越重要。計畫中的一則備註會解釋這四個領域，計畫還附三個每週問題與三個每月問題。
- {{label:Coach.Training.Setup.HavePlan}}：開啟空白計畫編輯器，讓你從零輸入自己的結構。
- {{label:Coach.Training.Setup.NotNow}}：暫時略過設定並記住你的選擇；之後隨時可透過 {{label:Coach.Training.Tab.Plan}} 下的 {{label:Coach.Training.Plan.StartPlan}} 回到同一問題。

沒有 AI 連線時，選項下方的一行會引導你前往 {{label:Coach.Training.Setup.OpenAiSettings}}，在那裡可以連接教練。

此區有四個檢視分頁，頂部並設有 {{label:Coach.Training.Action.LogSession}} 按鈕：
- {{label:Coach.Training.Tab.Calendar}}：把計畫和實際訓練分開顯示。上方的當天先列出計畫的任務，下面是{{label:Coach.Training.Day.Additional}}，也就是不屬於任何任務的訓練。在週檢視中，灰色柱是計畫。前面的彩條是你完成的，使用各訓練領域的顏色，帶條紋的部分是額外訓練。在月檢視中，每一天按你訓練的分鐘數填滿，所有日期使用同一比例，灰色高度是當天的計畫。手動勾選任務時，你可以更正分鐘數。一週從計畫中設定的星期幾開始（預設為週一），各天下方顯示各領域已記錄的分鐘數與選填每週目標、未指定領域的分鐘數、總計與訓練次數，以及由新到舊排列的本週訓練筆記。這裡不會顯示等級分、勝負結果或連續天數。
- {{label:Coach.Training.Tab.Plan}}：顯示你的目標、自由備註（用來寫休息日等個人規則）、每週起始日、附帶選填每週目標的訓練領域，以及每週與每月回顧問題。點擊 {{label:Coach.Notebook.Action.Edit}} 可修改任何內容；重新命名領域會保留已記錄的訓練，移除領域則會保留其訓練紀錄、任務和教材，並清除它們的領域歸屬。
- {{label:Coach.Training.Tab.Materials}}：列出書籍、課程、題庫或其他教材，可選填類型、領域、位置與備註。網址點擊後會在瀏覽器中開啟；書架位置等其他地點則以純文字顯示。為教材填寫{{label:Coach.Training.MaterialDialog.SourceLabel}}（例如課程平台）和{{label:Coach.Training.MaterialDialog.SeriesLabel}}後，清單會把同一系列的教材摺疊成一行。{{label:Coach.Training.MaterialDialog.StatusLabel}}表示它目前對您來說是什麼：{{label:Coach.Training.MaterialStatus.Active}}、{{label:Coach.Training.MaterialStatus.Library}}或{{label:Coach.Training.MaterialStatus.Completed}}；清單上方的按鈕每次顯示一種狀態。Studio 從不自行變更狀態。教材很多時，可以請教練整理：它先提出分組，經您同意後再整理，您可以一次全部復原。
- {{label:Coach.Training.Tab.Reviews}}：顯示目前提供的回顧以及由新到舊排列的已儲存每週與每月回顧。

要新增任務，請在對應日期的「{{label:Coach.Training.Day.AddPlaceholder}}」中輸入。「{{label:Coach.Training.Day.More}}」還可以填寫分鐘數、領域、教材和活動。在其中開啟「{{label:Coach.Training.Task.Repeat}}」後，任務會出現在你選擇的每個星期幾，直到你設定的最後一天，例如每個星期二。「{{label:Coach.Training.Action.AddEvent}}」可新增比賽、俱樂部之夜或其他行程，單日行程可用「{{label:Coach.Training.Event.RepeatsWeekly}}」重複。要略過某一週，請在那一天用「{{label:Coach.Notebook.Action.Edit}}」開啟行程，點擊「{{label:Common.Delete}}」並選擇「{{label:Coach.Training.Event.DeleteOnlyThisWeek}}」。

行程旁的「{{label:Coach.Training.Event.AddToGoogle}}」會開啟已填好該行程的 Google 頁面，由你在那裡儲存。對於重複行程，Google 會收到所有週次，包括你略過的那些。在「{{label:Coach.Training.Period.Month}}」檢視中，「{{label:Coach.Training.Month.Export}}」會把你的行程（不含任務）儲存為檔案，供其他日曆應用程式使用。之後在 Studio 中的變更不會同步到那些日曆。

開啟「{{label:Coach.Training.AutoLog.Label}}」後，Studio 會自動記錄並勾選它能看到的內容：各訓練器、已連結帳號的快棋和慢棋對局、你研究自己已結束對局的時間，以及在連結 ChessRiddle 帳號後你在網站或應用程式中解答的謎題。「{{label:Coach.Training.AutoLog.FastGames}}」會加入超快棋和子彈棋對局。不足兩分鐘的訓練按天和活動合併計算。影片、書籍和俱樂部對局由你自己記錄。已記錄的分鐘數達到任務的分鐘數時，任務會被勾選。對於線上對局，你也可以改填「{{label:Coach.Training.Task.GamesLabel}}」：達到該數量後任務即被勾選，即使對局很短。

每份資料可以附加一個檔案。存在 AI 連線時，可在新增資料時用「{{label:Coach.Training.MaterialDialog.FileChoose}}」選擇，或之後在資料上用「{{label:Coach.Training.Materials.File.Attach}}」選擇：Word 文件（.docx）、文字或 Markdown 檔案（.txt、.md）、PDF 或 PGN 檔案。Studio 只讀取一次檔案，並把其中的文字分成若干部分保存在這台電腦上；檔案本身留在原處，Studio 只保存檔名，從不保存它的位置。PDF 需要包含真正的文字：掃描頁面和圖片無法讀取，棋圖會被略過。附加檔案時不會傳送任何內容。當某個問題需要時，個人 Coach 會查看檔案的各部分、在其中搜尋並讀取所需部分；只有這些部分會連同檔名一起傳送給你的 AI 供應商。{{label:Coach.Training.Materials.File.Replace}} 會讀取另一個檔案來取代它，{{label:Coach.Training.Materials.File.Remove}} 會刪除保存的文字。保存的文字不包含在匯出和筆記本備份中；匯出中會寫明檔名。

Word 文件中的圖片會與文字一起保存。要把其中的棋圖變成課程，請告訴你的 Coach，例如：「用中局部分建立課程」。Coach 會讀取局面，與文中的著法核對，然後直接儲存包含局面、著法、文字和原圖的課程，不會逐一詢問。你已有的課程不會重複儲存。Coach 會指出未能清楚讀取的圖片：這些課程保留圖片和文字，局面由你自己擺放。較長的文件需要多次回答：輸入「繼續」即可。一次回答儲存的內容可以全部復原。附加到問題的圖片也可以這樣處理，一張圖片上有多個棋盤也沒問題。如果文件是在 Studio 開始保存圖片之前附加的，它所在的列會有提示：請用{{label:Coach.Training.Materials.File.Replace}}重新附加。

在 {{label:Coach.Section.Training}} 的任何地方點擊 {{label:Coach.Training.Action.LogSession}}，即可手動以分鐘記錄一次訓練——無論是在 Studio 內、讀書還是在實體棋盤上完成。選擇日期（預設為今天）、分鐘數、選填領域、選填未完成教材與筆記，之後也能隨時編輯或刪除。

每週與每月回顧只會主動提供，從不強迫：
- 當你開啟 [[page:coach]] 時，Studio 會檢查剛結束的上一週或上一個曆月是否尚未填寫或略過回顧，且已有計畫或在該期間內記錄過訓練。每次只會提供最近結束的一個期間，絕不累積待辦，且在 [[page:coach]] 之外不會顯示任何提示。
- 選擇 {{label:Coach.Training.Review.Skip}} 可不撰寫回顧直接關閉提示；開啟回顧後，你的問題旁會顯示三個事實區塊：{{label:Coach.Training.Review.Facts.Training}}（已記錄分鐘數對比目標）、{{label:Coach.Training.Review.Facts.OwnGames}}（來自本機分析快取的已分析對局數與依類型統計的失誤）以及 {{label:Coach.Training.Review.Facts.GameNotes}}（對局筆記數量、依類別統計的心得，以及遵守或違背的原則次數）。
- 每月回顧還包含 {{label:Coach.Training.Review.RatingsTitle}}，讓你手動輸入各項等級分（例如快棋或慢棋），旁邊會顯示名稱以及最多六筆先前月度回顧的數值。將數值留空即可在儲存時略過該行。
- 回顧會保留儲存當下顯示的事實資料；之後編輯回顧只會更新你的回答與等級分，不會重寫已存事實，{{label:Common.Delete}} 在刪除前會確認一次。

訓練功能與 [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) 共用同一個本機資料庫。在筆記本區開啟 {{label:Coach.Notebook.Menu.Label}} 選單即可執行 {{label:Coach.Notebook.Menu.Export}}——其中同樣包含你的訓練計畫、教材、依月份整理的訓練筆記與回顧——並共享相同的每日自動備份與復原選項。
