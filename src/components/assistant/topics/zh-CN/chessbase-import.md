---
id: chessbase-import
title: 从 ChessBase 导入数据库
summary: 将 ChessBase 数据库或压缩包直接导入为 Studio 数据库。
source: 24626f0204c1664a
---

ChessRiddle Studio 可直接导入 ChessBase 数据库（`.cbh`、`.2cbh`）和 ChessBase 压缩包（`.cbv`、`.cbz`）。变着、各语言的注释、符号、彩色箭头和格子、引擎评估以及时间注记都会导入。

按以下步骤从 ChessBase 导入：
1. 打开 [[page:library]]，点击 {{label:Library.AddDatabase}}，切换到 {{label:Common.Local}} 选项卡。
2. 选择数据库的 `.cbh` 或 `.2cbh` 文件，或 `.cbv`、`.cbz` 压缩包。也可以把文件拖到窗口上。
3. 为数据库填写 {{label:Common.Name}}。对于 `.cbz` 压缩包，还需输入 {{label:Databases.Add.ArchivePassword}}。
4. 点击 {{label:Databases.Add.Convert}}。

Studio 读取数据库的临时副本，绝不会修改你的 ChessBase 文件。Mega Database 这样的大型数据库需要一段时间，并需要可用磁盘空间存放该副本。

Studio 无法导入 `.cbone` 或 `.cbf` 数据库。请在 ChessBase 中将其另存为 `.cbh` 数据库，或导出为 PGN，然后导入该文件。如果选择了这类文件，Studio 会打开 {{label:ChessBaseGuide.Title}} 对话框。

导入的数据库会出现在 [[page:library]] 中，你可以在那里浏览其中的对局、棋手和赛事，或将其设为你的 {{label:Databases.Settings.ReferenceDatabase}}。要在别处使用你的对局，请将数据库导出为 PGN。
