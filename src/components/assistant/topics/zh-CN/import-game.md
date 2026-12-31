---
id: import-game
title: 导入对局
summary: 从 PGN 文件、粘贴的 PGN 文本、Lichess 或 Chess.com 链接、FEN 局面，或手写记录纸的照片或 PDF 扫描件导入对局。
source: 243ff82655f11449
---

要导入对局或局面，请打开 [[page:new-tab]] 并点击 {{label:Home.Card.ImportGame.Button}} 以打开 {{label:Home.Card.ImportGame.Title}} 对话框。您也可以直接通过 {{label:Menu.File}} -> {{label:Menu.File.OpenFile}}（或 {{label:Settings.Keybinds.Actions.OPEN_FILE}} 快捷键）打开 PGN 文件。如果 AI 功能可用，你也可以直接读取记录纸：在 [[page:library]] 的数据库详情中点击 {{label:Databases.NewGame}} 旁边的 {{label:Import.PhotoGame}}，或选择 {{label:Menu.File}} -> {{label:Menu.File.GameFromPhoto}}（或使用 {{label:Settings.Keybinds.Actions.PHOTO_GAME}} 快捷键）。

在 {{label:Home.Card.ImportGame.Title}} 对话框中，选择以下选项之一：
- **PGN**：从电脑中选择一个 {{label:Common.PGNFile}} 或将文本粘贴到 {{label:Common.PGNGame}} 中。勾选 {{label:Import.SaveToCollection}} 可将副本保存到 [[page:library]] 的工作区文件夹中，然后输入 {{label:Common.Name}} 并选择 {{label:Files.FileType}}。粘贴的文本若包含多盘对局，始终会作为文件保存到 [[page:library]] 中。
- **{{label:Import.Online}}**：粘贴 Lichess 或 Chess.com 的 {{label:Import.GameURL}} 以获取对局并在分析棋盘中打开。
- **FEN**：粘贴 FEN 字符串以从该局面打开分析棋盘。
- **{{label:Import.FromPhoto}}**（当 AI 功能可用时）：将 1 至 4 张手写记录纸照片或 PDF 页面识别为新对局。这需要在 [[settings-category:coach]]（{{label:Settings.AI}}）中至少有一个 AI 连接。

对于 PGN、{{label:Import.Online}} 和 FEN，点击 {{label:Home.Card.ImportGame.Button}} 将对局加载到当前标签页。

要使用 **{{label:Import.FromPhoto}}** 导入：
- 通过 {{label:Scoresheet.Intake.ChoosePhotos}}、{{label:Scoresheet.Intake.PasteFromClipboard}}（或在面板打开时按 Ctrl+V / Cmd+V），或将照片或 PDF 文件拖放到打开的面板中，添加最多 4 张 JPEG、PNG 或 WebP 照片或 PDF 页面。粘贴仅适用于照片。每个 PDF 页面计为一张照片；较长的 PDF 只使用前几页。
- 通过模型按钮或在 [[setting:coach-model]]（{{label:Settings.Coach.Model}}）中选择 AI 连接和支持图像的模型。
- 点击 {{label:Scoresheet.Read.Button}} 开始识别。在某个连接上首次读取前，{{label:Scoresheet.Notice.Title}} 会说明所选照片（包括棋手姓名和记录纸上书写的其他内容）将发送给该服务商，相机位置等元数据会先被移除，且不会发送其他任何数据。
- Studio 会按标准国际象棋规则从初始局面校验每一步棋，并在一个新的未保存分析标签页中打开对局，棋盘旁配有 {{label:Board.Tabs.Photo}} 面板。
- 着法旁写下的时钟时间也会被识别，并在棋谱中显示在每步着法之后。如果记录表上写有用时规则，Studio 会自动填入。审核期间，{{label:Board.Tabs.Photo}} 面板显示对局的 {{label:GameInfo.TimeControl}}；在那里选择的用时规则也会用于下一张未写明用时规则的记录表。
- 如果您只在时间变化时才记录，请在面板中打开 {{label:Scoresheet.CopyBlankTimes}}：没有时间的着法会采用该棋手上一步的时间，并视同已写下的时间，对之后的记录表同样有效。以下情况不会复制：棋手最后一次写下时间之后、跨越时限加时之处，以及只为不到一半着法写下时间的棋手。
- 要补全棋手姓名和等级分，请在 {{label:Board.Tabs.Photo}} 面板的 {{label:Scoresheet.Players}} 下点击姓名旁的 {{label:Scoresheet.Players.FindInFide}}。如果记录纸识别有误，先在搜索框中更正姓名，然后在正确的棋手处点击 {{label:Databases.FIDE.UseForGame}}：Studio 会按 FIDE 的拼写写入姓名，记住该棋手的 FIDE ID，并用对局当月的 FIDE 等级分填写空的 Elo。对局中已有的 Elo 保持不变。
- 存疑或经过修正的着法会在棋谱中标为不确定。在 {{label:Board.Tabs.Photo}} 面板中逐一查看，并在核对后点击 {{label:Scoresheet.MarkAsChecked}}。如果您在中途修改了着法或从中断处继续，可点击 {{label:Scoresheet.ContinueWithSheet}} 自动续演记录纸上的后续合法着法。标记会一直保留，直到每一步棋被修正或标记为已核对为止；{{label:Board.Tabs.Photo}} 面板也可以像其他面板一样从标签页中拖出并摆放。
- 使用常规保存流程（{{label:Menu.File}} -> {{label:Common.Save}}、保存按钮或 {{label:Board.Database.Save}}）将对局保存到文件或数据库。在数据库中通过 {{label:Import.PhotoGame}} 开始的对局会直接保存到该数据库。
- 对局一经导入，Studio 就会将照片保存在这台电脑上。当您将对局保存到 PGN 文件或数据库时，对局会保留对照片的引用，因此每次打开该对局时，{{label:Board.Tabs.Photo}} 面板都会再次显示这些照片。照片绝不会上传，棋库同步也不会发送它们。
- 如果某张照片不在这台电脑上（例如从另一台电脑复制过来的 PGN 文件），面板会给出提示，您可以通过 {{label:Scoresheet.LoadPhotoAgain}} 重新附加照片，而不会发送到任何地方。
- 不再被任何 Studio 已知对局引用的照片会在一天后移除，因此复制到 Studio 外部的对局只会保留对其照片的引用。
