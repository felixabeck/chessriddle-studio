---
id: coach-notebook
title: 教練：你的筆記本
summary: 在 Studio 中整理你自己的西洋棋原則、局面課程與學習筆記，提供每日自動備份與 Markdown 匯出。
source: 6a6c0ad25072eb30
---

開啟 [[page:coach]] ({{label:SideBar.Coach}}) 並切換至 [[page:coach-notebook]] ({{label:Coach.Section.Notebook}})，即可在同一個地方記錄你的西洋棋原則、局面課程與學習筆記。筆記本初始為空，所有資料都保留在這台電腦上，且無需 AI 連線即可使用。

筆記本有三個帶計數的分頁：
- {{label:Coach.Notebook.Tab.Principles}}：你在對局中想遵循的規則與習慣。最多可將五條原則設為重點，使其顯示在 {{label:Coach.Notebook.Focus.Heading}} 最上方。Studio 建議維持約三條；封存原則會將其移出重點。
- {{label:Coach.Notebook.Tab.Lessons}}：帶有可選著法序列與筆記的關鍵局面。點擊課程卡片上的 {{label:Coach.Notebook.Action.OpenInAnalysis}}，即可在新的分析分頁中開啟該局面與著法線。
- {{label:Coach.Notebook.Tab.Notes}}：自由格式的學習筆記、檢討心得與提醒。

點擊 {{label:Coach.Notebook.Action.New}} 新增條目，或點擊卡片上的 {{label:Coach.Notebook.Action.Edit}} 進行修改：
- 指定可選的分組標籤即可依分組標題整理卡片，未分組條目排在最前。現有分組會自動顯示為建議。
- 筆記採用帶輕量格式的純文字：段落、`-` 與 `1.` 清單、`**粗體**`、`*斜體*`，以及用反引號包裹的行內程式碼。
- 使用搜尋框依標題、筆記、分組或來源篩選條目。
- 使用 {{label:Coach.Notebook.Action.Archive}} 隱藏不再使用的條目，開啟 {{label:Coach.Notebook.ShowArchived}} 可再次查看，並點擊 {{label:Coach.Notebook.Action.Restore}} 還原。{{label:Coach.Notebook.Action.Delete}} 會確認一次後永久刪除。

若要直接從分析棋盤儲存局面，請開啟頂部列中的 {{label:Board.Action.More}} 並選擇 {{label:Board.Action.SavePositionToNotebook}}。Studio 會自動填入目前選取的局面、棋盤方向、最多十步後續著法，以及來自對局標頭的來源，且不會更動原對局。

開啟 {{label:Coach.Notebook.Menu.Label}} 選單以匯出或查看備份：
- 選擇 {{label:Coach.Notebook.Menu.Export}} 可將所有使用中條目及已封存條目附錄儲存為單一 Markdown 文件。
- Studio 會在每天首次變更前自動建立每日備份，並保留最新的七份。選單中會顯示最新備份的日期。
- 若筆記本檔案受損，Studio 會保持原檔不動，並提供兩項復原動作：還原最新的有效備份，或選擇 {{label:Coach.Notebook.Recovery.StartEmpty}}。兩項動作都會將受損檔案保留為獨立複本。
