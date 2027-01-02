---
id: library-and-files
title: 文件与资料库
summary: 设置工作区文件夹、创建和整理 PGN 文件、打开和保存对局、管理回收站，以及恢复早期版本。
source: 3228cfddf1d734f0
---

[[page:library]] ({{label:SideBar.Library}}) 将您的工作区 PGN 文件（对局、开局库、赛事、谜题和其他文件）以及棋局数据库集中在一起。

创建文件前请先选择一个工作区文件夹。如果尚未设置文件夹，请在 [[page:library]] 中点击 {{label:Files.ChooseFolder}}，或在 [[settings-category:directories]] 下配置 [[setting:files-directory]] ({{label:Settings.Directories.Files}})。

在 [[page:library]] 中：
- 点击 {{label:Files.CreateFile}} 创建新的 PGN 文件，或点击 {{label:Library.NewFolder}} -> {{label:Library.NewFolder.InFiles}} 使用子文件夹整理文件。使用 {{label:Library.Folders.Rename}}（所在行的铅笔图标）重命名文件夹；其中的文件会保留训练进度。{{label:Library.Folders.OnlineGames}} 保持原名，并始终排在最后。
- 使用 {{label:Common.Search}} 输入框和 {{label:Files.FileType}} 下拉菜单按文件类型或 {{label:Library.GamesDatabase}} 进行筛选。
- 选择一个文件以预览其中的对局（预览可用眼睛按钮隐藏着法，[[setting:hide-preview-moves]]）、在分析棋盘上打开，或使用 {{label:Board.Action.More}} (⋯) -> {{label:Files.Rename}}、{{label:Files.Move}} 和 {{label:Common.Delete}} 操作。
- 文件预览中的 {{label:Board.Action.More}} (⋯) -> {{label:Databases.Settings.ExportPGN}} 会将文件的完全相同的副本（例如包含所有变着的开局库）保存到您选择的位置。
- 在 Linux 和 macOS 上，对于从您的账户下载的对局以及其他带有搜索索引的 PGN 文件，{{label:Collections.SearchGames}} 会在数据库视图中显示相同的对局，并提供筛选以及棋手和开局统计。在列表中双击此类文件会打开相同的视图。PGN 文件仍是原始文件：您在那里所做的更改会保存到该文件中。带有搜索索引的对局文件，其列表从最新的对局开始；列表上方的{{label:Files.GameOrder.File}}会按文件中的顺序显示对局。
- 将 PGN 文件或单个对局拖到数据库上即可复制。将文件管理器中的 PGN 文件拖放到数据库上可导入它们，拖放到其他任意位置则会在棋盘标签页中打开。
- {{label:Library.NewFolder}} -> {{label:Library.NewFolder.InDatabases}} 会为你的数据库创建一个文件夹。将数据库和文件夹拖入其中，或使用 {{label:Files.Move}}。这些文件夹是你的数据库文件夹中的真实文件夹。下载的对手对局会放入 {{label:Library.Folders.Opponents}}。你自己的在线对局会放入 {{label:Library.Folders.OnlineGames}}：在 Windows 上位于你的数据库文件夹中，在 Linux 和 macOS 上则作为 PGN 文件放在你的文件中。你可以把这些对局移到任意位置。

在分析棋盘上编辑文件时：
- 通过棋盘顶部栏中的保存按钮（在自动保存关闭、不可用或失败时显示）、应用程序菜单中的 {{label:Common.Save}}，或 {{label:Settings.Keybinds.Actions.SAVE_FILE}} 快捷键保存更改。
- 开启 [[setting:auto-save]] ({{label:Settings.AutoSave}}) 以自动保存已打开文件的修改。
- 使用应用程序菜单中的 {{label:Board.Database.Save}}（或棋盘顶部栏中的 {{label:Board.Action.More}} -> {{label:Board.Database.Save}}）将当前对局保存到另一个资料库文件或数据库中。

将文件移至 {{label:Files.Trash}} 不会立即永久删除。您可以立即点击提示中的 {{label:Common.Undo}}，或滚动到 [[page:library]] 中的 {{label:Files.Trash}} 区域以执行 {{label:Files.Restore}}、{{label:Files.DeletePermanently}} 或 {{label:Files.EmptyTrash}}。

Studio 会保留您 PGN 文件的早期版本。每小时首次更改前，它都会将文件按原样保存一份，并保留最新的 30 个版本。在 [[page:library]] 中选中文件，然后选择 {{label:Board.Action.More}} (⋯) -> {{label:VersionHistory.Open}}。{{label:VersionHistory.Restore}} 会恢复某个版本（对开局库而言会连同练习进度一起恢复），并先保存当前状态。{{label:VersionHistory.RestoreAsCopy}} 会创建一个不含练习进度的独立文件。对于独立数据库（而非关联到 PGN 文件的数据库，后者的历史记录随该 PGN 文件保留），在其 {{label:VersionHistory.Open}} 中开启 {{label:VersionHistory.DatabaseSwitch}} 后，Studio 会保留最新的 5 个版本。文件被永久删除后，其版本会出现在 [[setting:version-history]] 中；在此恢复已删除的开局库时，若练习进度仍被保留，也会一并恢复。

连接您的 ChessRiddle 账户后，请在 [[page:library]] 中点击 {{label:Library.Sync.Action}}，将选中的 PGN 文件和棋局数据库同步到您的 ChessRiddle 私人棋谱库（最多 100 个文件，每个文件最大 5 MB、最多 40,000 步着法和 5,000 盘对局）。编辑、重命名、取消选择和删除会自动更新您在 ChessRiddle 上的文件；已下载的对局历史仍保留在本地。关闭同步时，您可以选择在 ChessRiddle 上保留或移除已同步的文件。 要在另一台电脑上使用这些文件，请在那里登录同一账户并开启同步；其他设备上的文件会列在同步对话框中，{{label:Library.Sync.Remote.Get}}可将其下载。此后，一台设备上的编辑会同步到其他设备，Studio 每分钟检查一次 ChessRiddle。新名称会显示在 ChessRiddle 上，但不会显示在您的其他电脑上。如果您在一台电脑上取消选择某个文件、将其删除或从 ChessRiddle 移除，其他电脑会保留各自的文件并显示“{{label:Library.Sync.File.RemovedElsewhere}}”。在那里，{{label:Library.Sync.File.UploadAgain}}会将其放回 ChessRiddle，{{label:Files.MoveToTrash}}则会把 PGN 文件也从那台电脑上移除。如果同一文件在两台设备上都被更改，或者设备和 ChessRiddle 上有名称相同但内容不同的文件，Studio 会询问保留哪个版本：{{label:Library.Sync.Conflict.UseWebsite}}、{{label:Library.Sync.Conflict.KeepMine}}或{{label:Library.Sync.Conflict.KeepBoth}}。如果您选择了另一个数据库文件夹，而已同步的数据库不在其中，数据库同步会暂停，Studio 会询问如何处理它们在 ChessRiddle 上的副本：{{label:Library.Sync.DatabaseFolder.Keep}}或{{label:Library.Sync.DatabaseFolder.Remove}}。网站本身仍为只读。
