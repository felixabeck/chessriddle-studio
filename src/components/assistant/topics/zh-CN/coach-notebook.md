---
id: coach-notebook
title: 教练：你的笔记本
summary: 在 Studio 中记录你自己的国际象棋原则、局面课程和学习笔记，支持每日自动备份与 Markdown 导出。
source: 6a6c0ad25072eb30
---

打开 [[page:coach]] ({{label:SideBar.Coach}}) 并切换到 [[page:coach-notebook]] ({{label:Coach.Section.Notebook}})，即可集中记录你自己的国际象棋原则、局面课程和学习笔记。笔记本初始为空，所有内容都保留在这台电脑上，无需 AI 连接即可使用。

笔记本有三个带计数的标签页：
- {{label:Coach.Notebook.Tab.Principles}}：你在对局中希望遵循的规则与习惯。最多可将五条原则设为重点，使它们显示在 {{label:Coach.Notebook.Focus.Heading}} 最上方。Studio 建议保留约三条；归档原则会将其移出重点。
- {{label:Coach.Notebook.Tab.Lessons}}：带有可选着法序列和笔记的关键局面。点击课程卡片上的 {{label:Coach.Notebook.Action.OpenInAnalysis}}，即可在新的分析标签页中打开该局面及其着法线。
- {{label:Coach.Notebook.Tab.Notes}}：自由形式的学习笔记、复盘感想与提醒。

点击 {{label:Coach.Notebook.Action.New}} 创建条目，或点击卡片上的 {{label:Coach.Notebook.Action.Edit}} 修改条目：
- 添加可选的分组名称即可按分组标题整理卡片，未分组条目排在最前。已有分组会自动作为建议显示。
- 笔记使用带轻量格式的纯文本：段落、`-` 与 `1.` 列表、`**粗体**`、`*斜体*` 以及用反引号包裹的行内代码。
- 使用搜索框按标题、笔记、分组或来源筛选条目。
- 使用 {{label:Coach.Notebook.Action.Archive}} 隐藏不再活跃的条目，打开 {{label:Coach.Notebook.ShowArchived}} 可重新查看它们，点击 {{label:Coach.Notebook.Action.Restore}} 可恢复。{{label:Coach.Notebook.Action.Delete}} 会确认一次并永久删除。

要直接从分析棋盘保存局面，请打开顶部栏中的 {{label:Board.Action.More}} 并选择 {{label:Board.Action.SavePositionToNotebook}}。Studio 会自动填入所选局面、棋盘朝向、最多十步后续着法以及来自对局信息头的来源，不会修改原对局。

打开 {{label:Coach.Notebook.Menu.Label}} 菜单进行导出或查看备份：
- 选择 {{label:Coach.Notebook.Menu.Export}} 可将所有活跃条目及已归档条目附录保存为单个 Markdown 文档。
- Studio 会在每天首次修改前自动保存每日备份，并保留最新的七份。菜单中会显示最新备份的日期。
- 如果笔记本文件损坏，Studio 会保持原文件不动，并提供两项恢复操作：恢复最新的有效备份，或选择 {{label:Coach.Notebook.Recovery.StartEmpty}}。两项操作都会将损坏的文件保留为单独副本。
