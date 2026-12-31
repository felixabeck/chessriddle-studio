---
id: feedback
title: 意見回饋、日誌、清除已儲存資料與更新
summary: 傳送回饋、開啟應用程式日誌、重新載入或清除已儲存資料、檢查應用程式版本資訊與安裝更新。
source: 18ee9cd7ae1c0b50
---

使用 [[feedback]] ({{label:Menu.Help.SendFeedback}}) 直接向開發者回報問題、提出功能建議、給予讚賞或分享其他回饋。

您可以隨時從導覽列上的 {{label:Navigation.Feedback}} 按鈕，或透過 {{label:Menu.Help}} -> {{label:Menu.Help.SendFeedback}} 開啟意見回饋表單。

在意見回饋表單中，您可以選擇類型（{{label:Feedback.Type.Bug}}、{{label:Feedback.Type.Suggestion}}、{{label:Feedback.Type.Praise}} 或 {{label:Feedback.Type.Other}}）、撰寫訊息（10 至 5,000 個字元）、選填供回覆使用的電子郵件地址，並可選擇附加螢幕擷取畫面 ({{label:Feedback.TakeScreenshot}}) 或圖片 ({{label:Feedback.ChooseImage}})。您的應用程式版本與作業系統資訊會隨訊息一併傳送。

當 Studio 出現問題或缺少功能時，Coach 可以為你準備一則給 Studio 開發者 Felix 的訊息。它顯示在回答下方的卡片上：用 {{label:PersonalCoach.Feedback.Send}} 傳送，用 {{label:PersonalCoach.Feedback.Edit}} 在回饋表單中修改，或用 {{label:PersonalCoach.Feedback.Decline}} 拒絕。你可以在卡片上閱讀完整訊息，未經你點擊不會傳送任何內容。

疑難排解工具位於 [[settings-category:advanced]] ({{label:Settings.Advanced}})：
- **日誌**：開啟 [[setting:open-logs]] ({{label:Menu.Help.OpenLogs}}) 以開啟存放應用程式日誌檔案的資料夾。
- **重新載入**：開啟 [[setting:reload]] ({{label:Menu.View.Reload}}) 以重新載入應用程式視窗。
- **清除已儲存資料**：開啟 [[setting:clear-saved-data]] ({{label:Menu.Help.ClearSavedData}})，確認後即可刪除設定、帳戶和引擎清單、棋盤版面配置、對手備戰以及開啟的分頁。包含未儲存變更的對局將會遺失，確認提示會顯示其數量。PGN 檔案、資料庫和練習進度會保留。

**應用程式版本與更新**：
- 透過 {{label:Menu.Help}} -> {{label:Menu.Help.About}}（在 macOS 上位於應用程式選單下），或在 [[page:settings]] 最底部查看已安裝版本、Tauri 版本與作業系統。
- Studio 會在啟動後自動檢查更新。有可用更新時，確認對話方塊會詢問是否下載。隨後會有通知顯示進度，更新準備就緒後顯示 {{label:Updater.RestartNow}} 按鈕。Studio 絕不會自行重新啟動。若某個分頁可能有未儲存的變更，該按鈕不會重新啟動 Studio：請先儲存變更，然後再次點按。若不使用該按鈕，在 Linux 和 macOS 上，下次開啟 Studio 時會啟動新版本。在 Windows 上，新版本此時尚未安裝，Studio 會再次提示。
