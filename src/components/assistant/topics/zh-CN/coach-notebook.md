---
id: coach-notebook
title: 教练：你的笔记本
summary: 在 Studio 中记录你自己的国际象棋原则、局面课程、学习笔记和带有错误统计的对局笔记，支持每日自动备份与 Markdown 导出。
source: f44b097d5d4167ff
---

打开 [[page:coach]] ({{label:SideBar.Coach}}) 并切换到 [[page:coach-notebook]] ({{label:Coach.Section.Notebook}})，即可集中记录你自己的国际象棋原则、局面课程、学习笔记和对局笔记。笔记本初始为空，所有内容都保留在这台电脑上，无需 AI 连接即可使用。使用 AI 连接时，笔记本的部分内容会发送给你的 AI 提供商，例如随你向个人 Coach 提出的问题一起发送。主题“Coach 与 AI 连接”列出了发送的内容。

笔记本有四个带计数的标签页：
- {{label:Coach.Notebook.Tab.Principles}}：你在对局中希望遵循的规则与习惯。用靶心按钮最多可将五条原则设为重点：重点原则的卡片上会显示实心靶心和 {{label:Coach.Notebook.Badge.InFocus}}，卡片保持原位。加载列表时，重点原则排在前面。Studio 建议保留约三条；归档原则会将其移出重点。原则会按最新十条对其评分的对局笔记，显示“在 M 局已评分对局中做到 N 局”。
- {{label:Coach.Notebook.Tab.Lessons}}：带有可选着法序列和笔记的关键局面。点击课程卡片上的 {{label:Coach.Notebook.Action.OpenInAnalysis}}，即可在新的分析标签页中打开该局面及其着法线。 点击 {{label:LessonTraining.TrainLessons}}，即可在 {{label:Puzzle.Source.Lessons}} 中隐藏标题训练带有局面的课程。
- {{label:Coach.Notebook.Tab.Notes}}：自由形式的学习笔记、复盘感想与提醒。
- {{label:Coach.Notebook.Tab.GameNotes}}：对局总结、单步心得、原则评分以及对局的错误统计表。

点击 {{label:Coach.Notebook.Action.New}} 创建原则、课程或笔记，或点击卡片上的 {{label:Coach.Notebook.Action.Edit}} 修改条目：
- 添加可选的分组名称即可按分组标题整理卡片，未分组条目排在最前。已有分组会自动作为建议显示。
- 在课程中，可以在局面旁的棋盘上走出{{label:Coach.Notebook.Dialog.LineLabel}}的着法，或在输入框中输入。{{label:Coach.Notebook.Dialog.TakeBack}}会撤回最后一步。
- 笔记使用带轻量格式的纯文本：段落、`-` 与 `1.` 列表、`**粗体**`、`*斜体*` 以及用反引号包裹的行内代码。
- 使用搜索框按标题、笔记、分组或来源筛选条目。
- 使用 {{label:Coach.Notebook.Action.Archive}} 隐藏不再活跃的条目，打开 {{label:Coach.Notebook.ShowArchived}} 可重新查看它们，点击 {{label:Coach.Notebook.Action.Restore}} 可恢复。{{label:Coach.Notebook.Action.Delete}} 会确认一次并永久删除。

要直接从分析棋盘保存局面，请打开顶部栏中的 {{label:Board.Action.More}} 并选择 {{label:Board.Action.SavePositionToNotebook}}。Studio 会自动填入所选局面、棋盘朝向、最多十步后续着法以及来自对局信息头的来源，不会修改原对局。

课程可以保存其局面的图片，例如书籍或在线课程的截图：
- 在课程对话框中，点击 {{label:Coach.Notebook.Picture.Paste}}（或在文本框外按 Ctrl/Cmd+V）或 {{label:Coach.Notebook.Picture.Choose}} 来选择 JPEG、PNG 或 WebP 文件。Studio 会把图片随课程保存在这台电脑上，没有 AI 连接也可以；在课程有局面之前，课程卡片会显示这张图片。{{label:Coach.Notebook.Picture.Remove}} 会把图片从课程中移除。
- 要自己把局面摆到棋盘上，点击 {{label:Coach.Notebook.Dialog.SetUpPosition}}：从旁边把棋子拖到棋盘上，把棋子拖出棋盘即可移除，选择 {{label:Coach.Notebook.Dialog.SideToMove}}，然后点击 {{label:Coach.Notebook.SetUp.Apply}}。照着摆时，图片就在棋盘旁边。
- 有 AI 连接时，点击带有连接名称的按钮来读取局面。如果图片看不出轮到哪方走，先设置 {{label:Coach.Notebook.Dialog.SideToMove}}；读取会按你的选择进行。第一张图片发送给某个连接之前，Studio 会询问一次（{{label:Coach.Notebook.Picture.Notice.Title}}）。
- 局面会出现在 {{label:Coach.Notebook.Dialog.PositionLabel}} 中，{{label:Common.Undo}} 会恢复该字段之前的内容。读错的棋子可以在该字段中或用 {{label:Coach.Notebook.Dialog.SetUpPosition}} 更正。

有了 AI 连接，你可以把在别处记下的笔记（例如训练文档）导入笔记本：
- 打开 {{label:Coach.Notebook.Menu.Label}} 菜单并选择 {{label:Coach.Notebook.Menu.Import}}。选择 Word 文档（.docx）、文本文件（.txt）或 Markdown 文件（.md），或粘贴文本。PDF 文件无法导入。Word 文档中的图片在文本中会变成 `[picture 1]`、`[picture 2]` 等，不会随文本发送；导入期间，Studio 会把一个文档中最多 200 张图片保存为小副本。
- 对话框会显示文本大小以及分几部分读取。在你点击写有连接名称的按钮之前，什么都不会发送；点击后，文本会分部分发送给该服务商。如果该连接尚未同意教练说明，对话框会先提供 {{label:PersonalCoach.ShowNotice}}。
- 模型用你自己的原话把笔记整理为原则、课程和笔记；如果笔记描述了你的训练方式，它还会提出训练计划。它不会加入自己的建议。讲到图片中棋盘的提议会显示那张图片；点击即可放大查看。
- 随后，Studio 会标记笔记本中已有的建议，以及在文本中出现两次的建议的后续副本；这些建议开始时处于关闭状态，第一份若尚未在笔记本中则保持开启。模型还会标记内容相同或相互矛盾的建议，并给出理由。点击 {{label:Coach.Import.SkipCompare}} 可在没有模型标记的情况下打开查看。
- 在查看中，逐条开启或关闭建议，点击 {{label:Coach.Import.Review.Edit}} 可修改标题、笔记、分组或类型。用 {{label:PersonalCoach.Proposal.Review}} 查看建议的计划，并在 {{label:Coach.Import.Review.NotImported}} 中查看被略去的内容。
- 要给这样的提议加上局面，请点击提议上写有你的连接名称的按钮，或用提议上方的按钮一次读取所有图片的局面。只有这时图片才会逐张发送给该服务商；{{label:Common.Stop}} 可停止读取。读出的局面会显示在图片旁的小棋盘上。可在 {{label:Coach.Notebook.Dialog.PositionLabel}} 中修改，或使用 {{label:Coach.Notebook.Dialog.SideToMove}} 或 {{label:Coach.Notebook.Dialog.FlipBoard}}，然后点击 {{label:Coach.Import.Picture.Use}}：该提议会变成以此局面打开的课程。{{label:Coach.Import.Picture.NoPosition}} 让提议保持原样，{{label:Coach.Import.Picture.UseAll}} 会按原样使用每个读出的局面。Studio 从不保存图片：课程只保留局面。
- {{label:Coach.Import.Save.Button}} 会一次性把所有开启的建议保存为你自己的条目，来源中注明导入、文件（或粘贴的文本）和日期。在此之前不会保存任何内容，关闭查看时会询问一次。

无需修改对局，即可从分析棋盘撰写对局笔记：
- 打开 {{label:Board.Action.More}} 并选择 {{label:Board.Action.GameNote}}，撰写或编辑当前打开对局的笔记。
- 在 {{label:Board.Analysis.Report}} 面板中的关键时刻点击 {{label:Board.Analysis.Report.Note}}，为该步添加预填好的心得。
- 右键点击主变着法并选择 {{label:Coach.Notebook.GameNote.AddTakeaway}}，为该步添加心得。分支变着没有这一项。
- 写下 {{label:Coach.Notebook.GameNote.ConclusionLabel}}，为主变着法或整局添加带有错误类型的 {{label:Coach.Notebook.GameNote.TakeawaysLabel}}，并手动将重点原则标记为 {{label:Coach.Notebook.GameNote.Kept}}、{{label:Coach.Notebook.GameNote.Broken}} 或 {{label:Coach.Notebook.GameNote.NotRated}}。
- Studio 初始按界面语言提供四种默认错误类型：{{label:Coach.Notebook.GameNote.DefaultCategory.OwnCandidateMissed}}、{{label:Coach.Notebook.GameNote.DefaultCategory.OpponentCandidateMissed}}、{{label:Coach.Notebook.GameNote.DefaultCategory.CalculationError}} 与 {{label:Coach.Notebook.GameNote.DefaultCategory.EvaluationError}}。在笔记窗口或统计表旁选择 {{label:Coach.Notebook.GameNote.ManageCategories}}，可添加、重命名、调整顺序或删除类别；重命名会保留全部计数，删除会保留心得文字并清除其类别。
- 对局笔记归属于对局的着法，而不绑定某个文件或数据库位置。着法完全相同的两盘对局共享一条笔记。如果你之后改动了对局着法，改动后的对局会以无笔记状态开始，原笔记仍留在 {{label:Coach.Notebook.Tab.GameNotes}} 中。

有了 AI 连接，你自己评注过的对局无需重写即可成为对局笔记：
- 在 {{label:Coach.Notebook.Tab.GameNotes}} 标签页中，点击 {{label:Coach.GameImport.Entry}}，然后从 {{label:Coach.Section.MyGames}} 中选择一个对局来源。如果该连接尚未同意教练说明，对话框会先提供 {{label:PersonalCoach.ShowNotice}}。
- Studio 会查看这台电脑上该来源最新的 2000 局对局。只有属于你、且包含至少 40 个字符你自己评注的对局才会被读取。已有对局笔记的对局会被跳过；着法相同的两局只读取较新的一局。整局过长时，只发送主线及其上的全部评注，不带变着；主线连同评注仍然过长的对局会被跳过，而不会去掉评注发送。对话框会显示查看了多少局以及跳过对局的原因。
- 在你点击写有连接名称的按钮之前，不会发送任何内容。之后，每一局会连同着法、棋谱头信息和你的评注一次一局地发送给该提供方，每次最多 200 局。点击 {{label:Coach.GameImport.Stop}} 可停止；已读取的对局会留在审阅中。
- 模型只使用你在评注中写下的内容。它用你自己的话写出结论和要点，不添加自己的评估或建议。只有当你的评注明确指出时，要点才会归入你的某个失误类型。旧对局不会得到原则评价。
- 在 {{label:Coach.GameImport.Review.Title}} 中，开启或关闭每条建议的笔记，并编辑其结论和要点。下方列表显示哪些对局没有可记录的内容，哪些无法读取。
- 保存按钮会一次保存所有已开启的笔记。在此之前不会保存任何内容，已有的对局笔记绝不会被覆盖，只要还有已开启或正在编辑的笔记，关闭审阅时会询问一次。下一次会继续处理尚未读取的对局。以前读取过但没有对局笔记的对局（没有可记录的内容，或你关闭了其笔记）会被略过并计数；勾选 {{label:Coach.GameImport.IncludeRead}} 可再次读取。

有 AI 连接时，你单独记录的对局（例如每局一行的记录表）也能变成对局笔记：
- 在 {{label:Coach.Notebook.Tab.GameNotes}} 标签中点击 {{label:Coach.SheetImport.Entry}}，选择你的对局来源，再选择一个 Word、文本或 Markdown 文件，或粘贴文字。
- 在你点击写有连接名称的按钮之前，不会发送任何内容。之后记录表会分段发送给该提供商。模型只会照搬你为每局写的内容：所写的日期、对手、执色和结果，把你关于这局的全部文字作为总结，并为你的文字提到的每一步写一条要点。
- Studio 在这台电脑上按日期、对手、执色和结果在你的对局中找到每一局；你的对局不会被发送。若有多局符合，由你选择一局，保存之前都可以更改。没有日期的条目，必须在你最新的对局中恰好有一局符合。没有对应对局的条目不会被保存。
- 在 {{label:Coach.SheetImport.Review.Title}} 中开启或关闭每条笔记并编辑。若某局已有对局笔记，文字会补充在其下方，检查界面会显示结果。笔记中已有的文字不会再次添加，笔记的其余内容保持不变。

使用 {{label:Coach.Notebook.Tab.GameNotes}} 标签页复盘笔记并发现规律：
- 按棋手姓名、总结和心得文本搜索，编辑或删除笔记，或在迷你棋盘上显示某条心得的局面。
- 点击 {{label:Common.OpenGame}} 可打开你保存的对局，并带有你的评注。只有在无法确定找到该对局时，Studio 才会打开已保存着法的副本。点击心得上的 {{label:Coach.Notebook.Action.OpenInAnalysis}}，可在对应着法处打开该对局。
- {{label:Coach.Notebook.Tally.Title}} 会在 {{label:Coach.Notebook.Tally.WindowLast10}}、{{label:Coach.Notebook.Tally.WindowLast30}} 或 {{label:Coach.Notebook.Tally.WindowAll}} 局对局笔记范围内按类别统计心得数量，并在数字旁绘制柱条。当笔记包含不同用时的对局时，旁边的按钮可只统计所选用时。该选择也适用于原则评分和训练回顾。

打开 {{label:Coach.Notebook.Menu.Label}} 菜单进行导出或查看备份：
- 选择 {{label:Coach.Notebook.Menu.Export}} 可将所有活跃条目、已归档条目附录以及你的对局笔记保存为单个 Markdown 文档。文档还包含你的个人资料（含国际象棋经历）、训练计划和训练记录，以及你的题目备注。
- Studio 会在每天首次修改前自动保存每日备份，并保留最新的七份。在升级笔记本格式前，Studio 还会在备份文件夹中单独保存一份备份。菜单中会显示最新备份的日期。
- 如果笔记本文件损坏，Studio 会保持原文件不动，并提供两项恢复操作：恢复最新的有效备份，或选择 {{label:Coach.Notebook.Recovery.StartEmpty}}。两项操作都会将损坏的文件保留为单独副本。
