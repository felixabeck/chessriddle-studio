---
id: databases
title: 数据库、开局探索器、局面搜索、棋手与赛事
summary: 添加或下载棋局数据库、选择参考数据库、在探索器中搜索局面，以及浏览对局、棋手和赛事。
source: 0b690de056f7a7ee
---

数据库与您的 PGN 文件一起位于 [[page:library]] ({{label:SideBar.Library}}) 中，并保存在 [[setting:databases-directory]]。

要添加数据库，请打开 [[page:library]] 并点击 {{label:Library.AddDatabase}}：
- {{label:Databases.Add.Web}}：从目录中下载精选棋局数据库。
- {{label:Common.Local}}：选择本地 PGN 文件（包括 `.pgn.zst` 或 `.pgn.bz2`）、ChessBase 数据库或压缩包（`.cbh`、`.2cbh`、`.cbv`、`.cbz`）或 SCID 数据库（`.si4`、`.si5`），输入 {{label:Common.Name}} 和可选的 {{label:Common.Description}}，然后点击 {{label:Databases.Add.Convert}}。您也可以把 ChessBase 数据库或压缩包，或者 SCID 数据库的 `.si4` 或 `.si5` 文件拖放到窗口上：此对话框会打开并已填入该文件。请将数据库的所有文件放在同一个文件夹中。拖放到某个数据库上的 PGN 文件会添加到该数据库；拖放到其他任何位置，则会在棋盘标签页中打开。

在 [[page:library]] 中选择一个数据库以进行管理：
- 勾选 {{label:Databases.Settings.ReferenceDatabase}}，将其设为开局探索器、开局库构建器、对局报告新着和 Coach 的默认参考数据库。
- 勾选 {{label:Databases.Settings.Indexed}} 以创建或移除搜索索引，从而加快查询速度。
- 点击 {{label:Databases.OpenDatabase}} 打开数据库表格视图。
- 使用 {{label:Databases.Settings.AddGames}} 追加 PGN 文件，或使用 {{label:Board.Action.More}} (⋯) -> {{label:Databases.Settings.ExportPGN}} 导出为 PGN。
- 在 {{label:Board.Action.More}} (⋯) 下，使用 {{label:Files.Move}} 把数据库移到其他文件夹，或使用 {{label:Common.Delete}} 删除它。每个数据库行末尾的图标提供同样的两个操作。
- 点击 {{label:Board.Action.More}} (⋯) 可显示 {{label:Databases.Settings.MergePlayers}}（合并重复的棋手条目）、{{label:Databases.Settings.RemoveDup}} 和 {{label:Databases.Settings.RemoveEmpty}}（清理对局），以及 {{label:Collections.Migrate}}（仅限 Linux 和 macOS，把对局保存在资料库中的 PGN 文件里，并让数据库成为该文件的搜索索引）。

在数据库表格视图中，可在 {{label:Common.Games}}、{{label:Databases.Card.Players}} 和 {{label:Databases.Settings.Events}} 之间切换：
- 搜索和排序对局、预览对局（预览可用眼睛按钮隐藏着法，[[setting:hide-preview-moves]]）或在分析棋盘上打开。 点击{{label:Common.MoreOptions}}可使用更多筛选条件，其中包括{{label:Databases.Game.Event}}（定期举办的赛事每一届都标有年份）；这些条件收起时，按钮上的圆点表示其中有条件已设置。{{label:Databases.Game.SearchByPosition}}会打开一个棋盘，其{{label:Board.Tabs.Database}}面板显示本数据库中与你在棋盘上摆出或下到的局面相符的对局。
- {{label:Databases.Patterns.Menu}}（搜索旁的形状按钮）按兵形结构、残局、对局事件或王车易位查找对局，例如孤后兵、异色象残局或闷杀。选择多个筛选时，必须全部满足，并同时满足其他搜索条件。{{label:Databases.Patterns.Custom}}会打开编辑器：你可以放置兵、规定某些格子上没有兵、选择双方的棋子，并设定这些条件须保持多少步。在你已有的数据库中首次使用预设筛选时，会在后台一次性准备其中的对局；之后添加的对局立即可用。在{{label:Common.MoreOptions}}中，{{label:Databases.Patterns.EcoFrom}}和{{label:Databases.Patterns.EcoTo}}可将列表限定在一个 ECO 代码范围内。{{label:Databases.Game.CommentContains}}查找某条注释包含所输入文字的对局，{{label:Databases.Game.Annotator}}查找某位注释者的对局。用 1.11 或更早版本导入的对局没有保存注释者；请重新导入后再按注释者查找。
- 选择多盘对局：Ctrl/Cmd 单击可添加或移除一盘对局，Shift 单击可选中其间的行，Ctrl/Cmd+A 选中搜索的全部结果，Escape 清除选择。列表上方的工具栏提供{{label:Databases.Selection.Export}}和{{label:Databases.Selection.Copy}}；也可以把所选对局拖到右侧打开的面板中的某个数据库上。对局按列表显示的顺序写入。
- ⋯ 菜单（{{label:Databases.Menu.Label}}）中的{{label:Databases.Renumber.Action}}会按{{label:Common.Games}}当前的排序，为数据库中的所有对局编号 1 到 N。搜索筛选不适用。对于关联的集合，PGN 文件会按此顺序重写；如果开启了版本历史，会先将之前的状态保存为一个版本。
- 在 {{label:Databases.Card.Players}} 中选择一位棋手，可查看 {{label:Home.Personal.Overview}}、{{label:Home.Personal.Ratings}} 和 {{label:Home.Personal.Openings}}（交互式开局树），以及通过 {{label:Databases.FIDE.Info}} 查看国际棋联（FIDE）信息。在 {{label:Home.Personal.Openings}} 标签页中使用 {{label:Databases.OpeningTree.Prepare}} 会保留所选变化、执色和 {{label:Databases.OpeningTree.Since}} 时间范围。
- 要查看棋手的官方 FIDE 等级分，请打开 {{label:Databases.FIDE.Info}}，用 {{label:Databases.FIDE.ThisIsThePlayer}} 选择对应的棋手。Studio 会记住这个选择，在棋手姓名下方显示当前 FIDE 等级分，并在 {{label:Databases.FIDE.Info}} 中显示等级分历史。用 {{label:Databases.FIDE.Change}} 和 {{label:Databases.FIDE.Unlink}} 更正选择。如果棋手的对局只标有一个 FIDE ID，Studio 会直接显示该棋手的等级分，无需选择。{{label:Home.Personal.Ratings}} 分别显示 {{label:Databases.FIDE.Standard}}、{{label:Databases.FIDE.Rapid}} 和 {{label:Databases.FIDE.Blitz}}，在线对局只显示结果。
- 对于已关联的棋手，{{label:Board.Tabs.Info}} 和 {{label:Databases.Game.EditData}} 中的对局信息会在其等级分栏下方显示对局当月的 FIDE 等级分；用 {{label:Databases.FIDE.UseRating}} 填入。用时决定使用标准棋、快棋还是超快棋等级分；没有用时时由赛事名称决定。在棋手卡片上，{{label:Databases.FIDE.FillMissing}} 会在显示对局数量的确认后，把每盘对局当月的 FIDE 等级分填入该棋手所有没有等级分的对局。
- 在 {{label:Databases.Settings.Events}} 中按名称搜索赛事，并按日期、棋手数、对局数或平均等级分排序。 选择一个赛事即可查看其对局：双击对局或按 Enter 打开，点击铅笔（{{label:Databases.Game.EditData}}）或按 F2 编辑对局信息。 {{label:Databases.Tournament.CrossTable}}标签页显示棋手之间的对阵和结果；点击结果即可打开对局。 在赛事上点击{{label:Databases.Tournament.ShowInGameList}}会打开按该赛事筛选的{{label:Common.Games}}。

在棋手卡片中打开 {{label:Home.Personal.Preparation}} 标签页，将其对局与您的开局库文件进行比较：
- 选择对手的执棋颜色、{{label:Databases.OpeningTree.Since}} 时间范围，以及（在关联了在线账户时）{{label:Databases.OpeningTree.OverTheBoard}}、{{label:Databases.OpeningTree.Online}} 或 {{label:Databases.Preparation.Both}}。点击 {{label:Databases.Preparation.Refresh}} 可重新运行比较，或点击 {{label:Databases.OpeningTree.Prepare}} 使用该标签页的执色和 {{label:Databases.OpeningTree.Since}} 时间范围在分析棋盘上打开初始局面。
- 提高 {{label:Databases.Preparation.MinGames}} 可隐藏对手很少下过的变化和漏洞；你的文件会折叠这些变化，训练也会跳过它们。
- 查看对手常下的变化以及 {{label:Databases.Preparation.GapsTitle}}。点击任意一行即可在该局面打开您的开局库文件，并隐藏其他分支；在记谱栏顶部可在 {{label:Notation.PreparationOpponentLines}} 与 {{label:Notation.PreparationAllLines}} 之间切换。
- 如果他的对局离开你的文件并在几步之内回来，该变化按他的着法顺序显示，并标注“{{label:Databases.Preparation.Transposes}}”，这些对局不再算作漏洞。
- 变化按对手的第一步分组，最可能出现的排在最前。{{label:Databases.Preparation.ColumnChance}} 表示你按自己的开局库下棋时某个局面出现的可能性；较新的对局权重更高。时间范围 {{label:Databases.Preparation.PeriodAuto}} 取最近 3 年。不足 20 局时取 5 年，仍不足则取全部对局。
- 取消勾选你不想训练的第一步或变化。对手多年前已放弃的第一步默认不勾选。如果你的开局库有多种应着，请在 {{label:Databases.Preparation.YourMove}} 中选择你的走法。
- 设置分钟数，在 {{label:Databases.Preparation.Scope}} 中选择训练内容，然后开始。训练会在对手对局到达过的局面中询问你的着法，最可能出现的排在最前。剩余时间用于参考数据库中最常见的应着。你的回答会更新正常的间隔重复计划。
- 如需针对仅有 Lichess 或 Chess.com 账户的对手进行准备，请在 [[page:library]] 中点击 {{label:Library.OnlineOpponent}}，查找并确认其账户、选择时间范围和时限、下载对局，并直接在 {{label:Home.Personal.Preparation}} 标签页打开棋手卡片（再次输入同一账户时将直接打开而不会重复下载）。

在分析棋盘上，打开 {{label:Board.Tabs.Database}} 标签页以使用开局探索器：
- 在来源下拉菜单和 {{label:Board.Database.CompareWith}} 中选择 {{label:Board.Database.LichessAll}} 或 {{label:Board.Database.LichessMaster}}（Lichess 在线探索器需要在 [[page:accounts]] 中登录 Lichess 账户）。
- 要使用 ChessBase 开局库，请在来源菜单或 {{label:Board.Database.CompareWith}} 中选择 {{label:Board.Database.AddBook}}，然后选取其 `.ctg` 文件；请将 `.cto` 和 `.ctb` 文件保留在旁边。浏览器会显示开局库的着法及其对局数、得分率、平均等级分和作者所做的标记。开局库包含统计数据而非对局，因此没有对局列表。{{label:Board.Database.RemoveBook}} 会将其从列表中移除。
- 上方显示 {{label:Board.Database.Stats}}（着法统计），下方显示 {{label:Board.Database.Games}}（匹配对局）；当两个区域同时显示时，可拖动中间的分隔条分配高度。使用 {{label:Board.Database.HideGames}} 或 {{label:Board.Database.ShowGames}} 隐藏或显示对局列表，使用设置齿轮展开或折叠来源控件——当面板作为独立图块显示时，这两个图标位于面板标题栏中；当其位于标签页中时，位于来源行的末尾。{{label:Board.Area.Notation}} 列会显示从当前棋盘局面开始的后续着法，并将下一步着法加粗。
- 在本地数据库的着法统计中，着法前的小折线显示近几年此局面对局中该着法所占比例的变化；± 列针对轮到走棋的一方，把该着法的得分与双方等级分的预期进行比较（将指针悬停在数值上可查看按平均等级分划分的数字）。比较多个来源时，打开设置齿轮并点击 {{label:Board.Database.StatsTable.ShowPar}}，即可为每个来源显示一列 ±。
- 点击 {{label:Board.Database.CompareWith}} 可并排查看两个来源，或打开 {{label:Board.Database.Local.Position}} 在 {{label:Board.Database.Local.Exact}} 与 {{label:Board.Database.Local.Partial}} 局面搜索之间切换（包括用于兵型结构搜索的 {{label:Board.Database.Local.SimilarStructure}} 和用于自定义模板的 {{label:Fen.Empty}}）。
- 要同时关注多名棋手，在 {{label:Board.Database.CompareWith}} 中选择 {{label:Board.Database.Players.FindMenu}}，选好数据库，输入姓名，然后点击 {{label:Board.Database.Players.WhiteShort}} 或 {{label:Board.Database.Players.BlackShort}}。每名棋手在第二列中有一个标签页；{{label:Board.Database.Players.Add}} 可再添加一名，最多八名。标签页下方的按钮一键切换所选棋手的颜色和结果，{{label:Board.Database.Games}} 显示该棋手的对局。
- 你也可以在分析棋盘上将 {{label:Board.Tabs.Database}} 显示为独立区域，并使用 {{label:Board.Area.ReturnToTabs}} 将其放回标签页中。
- 当通过 {{label:Databases.OpeningTree.Prepare}} 为数据库棋手打开棋盘时，探索器会先把参考数据库作为额外一列显示在对手对局旁；点击 {{label:Board.Database.RemoveReference}} 可隐藏一列，点击 {{label:Board.Database.AddColumn}} 可再添加一列。
