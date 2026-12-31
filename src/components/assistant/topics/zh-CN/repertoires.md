---
id: repertoires
title: 开局库
summary: 创建开局库、将章节显示为单棵树或列表、将变化归入分组、导入与添加变化、为局面命名并仅处理其中一部分、对照参考数据库构建覆盖范围、通过间隔重复进行练习、在同一局面下保留多个己方应着，以及跟踪未完成的变例和转置。 列表显示某一局面下的变化，以及你有多步己方着法的局面。
source: f243b9130878ff8a
---

开局库是类型为“开局库”的 PGN 文件，会在分析棋盘上添加 {{label:Board.Tabs.Repertoire}} 和 {{label:Board.Tabs.Practice}} 选项卡。开局库文件中的对局称为章节，例如每个变例一章。打开开局库文件时，所有章节会合并为一棵树显示（见下文）。开局库的棋盘在 {{label:Board.Tabs.Repertoire}} 中打开。可通过[[setting:default-repertoire-panel-tab]]选择其他面板。

要创建开局库，请打开 [[page:new-tab]] 并点击 {{label:Home.Card.NewRepertoire.Title}}（或在 [[page:library]] 中创建开局库文件）。输入 {{label:Common.Name}}，选择 {{label:Common.WHITE}} 或 {{label:Common.BLACK}}，也可以在 {{label:Home.Card.NewRepertoire.FromPgn}} 下选择或粘贴 PGN，然后点击 {{label:Common.Create}}。该 PGN 中的每一局都会成为新开局库中的一个章节；无法读取或会丢失着法或注释的对局会被略过，并在报告中列出其名称。报告还会说明有多少章节因属于另一方颜色或从其他局面开始而不在树中。如果 PGN 将其对局标记为某一方颜色，开局库会采用该颜色，而不是您选择的颜色，报告也会说明这一点。您还可以在 {{label:Home.Card.ImportGame.Title}} 中勾选 {{label:Import.SaveToCollection}} 并将文件类型设为 {{label:Files.FileType.Repertoire}} 来导入 PGN。

在 {{label:Board.Tabs.Repertoire}} 选项卡中构建您的开局库：
- 点击 {{label:Board.Practice.Build.ImportPgn}}，可将 PGN 文件中的对局或粘贴的对局添加到打开的开局库中（有无参考数据库均可）。每局都会作为一个独立的章节添加到文件末尾，一步完成。无法读取、或会丢失着法或注释的对局会被略去并列出；如果开局库会超出其限制，则不写入任何内容。添加的章节若属于另一方颜色，或从另一个局面开始，会留在文件中，并列在 {{label:Repertoire.View.Games}} 下。
- 在 [[page:library]] 中设置一个 {{label:Databases.Settings.ReferenceDatabase}}，以便构建器显示着法频率和覆盖情况。
- 在空的开局库中，您可以从内置的 {{label:Board.Practice.Build.Presets}} 之一开始，或在棋盘上直接输入着法。
- 使用 {{label:Board.Practice.Build.SetAsStart}}（或右键点击记谱中的着法并选择 {{label:Menu.MarkAsStart}}）标记您开局库的起始局面。此后练习仅涵盖该局面以下的变化。整个开局库的树不要求设置起始局面：它包含您的整个开局库，改为由 {{label:Board.Practice.Build.TrainPart}} 练习其中的一部分。
- 此表列出您的开局库在当前局面中的每一步着法，包括您的和对手的，也包括起点之前和之外的着法：若着法通往已命名的局面，会显示其名称，以及参考数据库中的占比、对局数和结果、其下的变例数和 {{label:Board.Practice.Build.YourCoverage}}。数据库中的其他着法在表格下方，点击一次即可展开。点击开局库中的着法即可沿着它前进，点击其他着法则会添加它。使用 {{label:Board.Practice.Build.NextGap}} 和 {{label:Board.Practice.Build.BiggestGap}} 跳转到未覆盖的对手应着，这些应着的对局数至少达到表头 {{label:Board.Repertoire.Threshold}}（也可在 [[setting:repertoire-depth]] 中设置）中的数值。

在 {{label:Board.Tabs.Practice}} 选项卡中练习您的开局库：
- 点击 {{label:Board.Practice.StartPractice}} 通过间隔重复练习待复习和新局面，或点击 {{label:Board.Practice.PracticeFullRepertoire}} 练习开局库中的所有局面。
- 章节的标签页只练习该章节：{{label:Board.Practice.PracticeWholeChapter}} 练习其中所有局面，{{label:Board.Practice.TrainWholeRepertoire}} 训练所有章节中待复习和新的局面。
- 在 [[page:library]] 中，开局库的 {{label:Files.Folder.Train}} 和文件夹的 {{label:Files.Folder.TrainFolder}} 会立即开始限时训练，时长为上次在 {{label:Home.Card.TrainOpenings.Title}} 中选择的时间。训练先问待复习的局面，再问从未训练过的局面，直到时间结束。
- 若只想训练一部分，请在 [[page:library]] 的列表中右键单击某一章节并选择 {{label:Files.Folder.Train}}；在已命名分节的第一个章节上，{{label:Files.LineSection.Train}} 会训练整个分节。在 {{label:Home.Card.TrainOpenings.Title}} 中选定一个开局库后，也可以这样选择。在棋谱中右键单击某一着并选择 {{label:Notation.TrainFromHere}}，即可训练其后的所有着法。在树中更早出现过的局面，会在那里提问。训练先出现到期的和新的局面，然后是该部分的其余局面，直到时间用完或每个局面都出现过一次。
- 在棋盘上走出您准备好的着法。走错后如果卡住，请点击 {{label:Board.Practice.ShowMove}}。
- 使用 {{label:Board.Practice.ShowAll}} 查看所有卡片，使用 {{label:Board.Practice.ShowLogs}} 回顾记录，或使用 {{label:Common.Reset}} 重置进度。
- 练习进度属于整个开局库文件：文件中的所有章节共用一套卡片。树练习并统计整棵树的卡片；某个章节的标签页练习并统计该章节的卡片，使用章节自己的颜色；章节没有颜色时，使用开局库的颜色。{{label:Common.Reset}} 会让文件中的所有章节重新开始，{{label:Board.Practice.ShowLogs}} 显示整个文件的复习记录。
- 有待训练局面的开局库也会显示在 [[page:new-tab]] 的 {{label:Home.Library.Due}} 筛选器下。这个数字包括所有从未训练过的局面和所有待复习的局面，不含已暂停的章节。回答过的局面会从数字中移除，直到下次复习：起初是几分钟，之后是几天、几周。点击开局库时，如果有待复习卡片属于这棵树，就会打开树；否则打开包含第一张待复习卡片的章节。没有待复习卡片时，由从未训练过的卡片决定。限时练习也会在同一位置训练每张卡片。
- 在 [[settings-category:repertoire]]（[[setting:practice-grading]]、[[setting:practice-new-per-session]]）中配置间隔重复评分和每次练习的新卡片上限。

暂停你现在不下的开局库：
在 [[page:library]] 中选择一个开局库文件，然后在它的 ⋯ 菜单中选择 {{label:Files.TrainingPause.Pause}}；若只想暂停一个章节，就在列表中右键单击该章节。之后 {{label:Home.Card.TrainOpenings.Title}}、待训练局面数和对手备战都会将其排除，资料库会将该文件标为 {{label:Files.TrainingPause.Paused}} 或 {{label:Files.TrainingPause.PartlyPaused}}。它的着法和你的练习进度都会保留，你仍可以在它自己的标签页中练习它。未暂停的章节也有的局面仍留在训练中。{{label:Files.TrainingPause.Resume}} 可将其恢复；期间到期的卡片会立即到期。暂停以 [Training "paused"] 写入每个章节的 PGN，因此会随文件同步到你的其他设备。

若只想暂停一个变化，在棋谱中右键单击它的第一步棋，然后选择 {{label:Notation.PauseFromHere}}。这步棋及其后的所有着法就会从训练、待训练局面数和对手备战中排除，在开局库自己的标签页中练习时也一样。该变化仍留在开局库中，以暗色和暂停标志显示，并继续计入覆盖范围。如果你在训练中走了已暂停的着法，Studio 会告诉你，并要求走另一步，不计为错误。其他变化也会到达的局面仍留在训练中。在该变化的任意一步棋上选择 {{label:Files.TrainingPause.Resume}}，即可连同进度一起恢复。这种暂停也写在 PGN 中，即该着法处的 [%crpause]。

在分析棋盘的记谱中：
- 只有一步长的分支会以虚线框标示为 {{label:Notation.OpenVariation}}，方便您发现未完成的分支。按 {{label:Settings.Keybinds.Actions.NEXT_OPEN_VARIATION}} 快捷键可跳转到下一个此类分支。只有开局库会显示此标记；在对局和其他文件中，只有一步的分支不会被标示。
- 当同一开局库的另一分支中也出现相同局面时，着法旁会出现 {{label:Notation.Transposition}} 图标；点击它即可跳转到另一个分支。如果图标标明的是另一章节，该章节会在同一标签页中打开，着法上方的按钮可带你回到原来的着法。在对局文件中，另一盘对局会在新标签页中打开。如果多处出现该局面，图标会显示列表：先是以另一种着法顺序到达的对局或章节，然后是着法相同的。点击其中一项即可打开。
- 在某个变例的末尾，如果该局面在另一分支中继续，按右方向键会在那里继续。只要你留在那个分支中，按左方向键就会回到你来时那个变例的末尾；在别处点击后，它会沿另一分支后退。

多个己方应着：
开局库在同一局面下往往会包含不止一个己方应着，例如准备两套应对，让对手无法只针对一种做准备。这很正常：练习时，开局库在该局面下包含的每一个己方应着都算正确，练习会从您走的那步继续。在章节自己的标签页中，只有其他章节包含的应着也不算错误：练习会提示这步棋在您的开局库中，并要求走主线着法。第一次见到的局面会教您第一个应着。若想把某步棋作为您不走的变化保留在开局库中，请把它标为错着（?、?? 或 ?!）：练习会把它算作错误，并且从不考它。

树上的列表：
- 单个章节的 {{label:Board.Tabs.Repertoire}} 标签页中，表格下方的 {{label:Board.Repertoire.Lines.Open}} 会列出当前局面下的每个变化，每行一个：从此处编号的着法、其中最深的名称以及着法数。换序标志表示该变化以另一种着法顺序保存，或在树的其他位置继续。双击某个变化或按 Enter，可在新的分析棋盘中打开它；在那里的更改不会改变开局库。
- 单击变化以选中（Shift+单击选择范围，或使用 {{label:Board.Repertoire.Lines.SelectAll}}），然后一起删除。确认框会说明将删除多少变化和着法；{{label:Settings.Keybinds.Actions.UNDO}} (`Ctrl/Cmd+Z`) 可以将其恢复。你也可以这样删除示范对局或其他不想留在树中的变化。
- {{label:Board.Repertoire.Replies.Open}} 列出你的开局库中有不止一步己方着法的局面；标记为 ?、?? 或 ?! 的着法不计入。单击某个局面或其中一步着法即可前往；列表保持打开，因此你可以在棋谱中修改或删除着法后继续。{{label:Board.Repertoire.Replies.TrainOnly}} 会将你选择的着法保留在训练中，并暂停其他着法及其后的所有内容；它们也会从对手准备中移除。{{label:Board.Repertoire.Replies.TrainMainMoves}} 会一次性处理列表中的所有局面：预览会显示每个局面保留哪一步，点击另一步即可改为保留它，取消勾选的局面保持不变。你在对局中的第一步起初未勾选，因为它往往代表整个开局库。若会暂停某一章节的主线，该局面起初也未勾选，预览会显示该章节的名称。撤销一次即可还原整个操作。在开局库的树中，这涵盖所有章节；在某一章节的标签页中，仅涵盖该章节。{{label:Board.Repertoire.Replies.Confirm}} 只会在此列表中隐藏条目：你的文件和练习保持不变，当其着法改变时条目会再次出现。{{label:Board.Repertoire.Check.Title}} 下的对应行会显示仍有多个未确认着法在训练中的局面数。

开局库的树与章节：
- 从 [[page:library]] 或 [[page:new-tab]] 打开开局库时会打开它的树：每个文件对应一个标签页，其中所有属于开局库颜色的章节都会合并成一棵树。再次打开该文件会回到该标签页。
- 开局库的颜色取决于其中大多数章节所执的颜色；自身没有设置颜色的章节算作开局库的颜色。另一方颜色的章节、从其他局面开始的章节以及无法读取的章节仍保留在文件中，但不属于这棵树。
- 在 {{label:Board.Tabs.Repertoire}} 选项卡中，可在 {{label:Repertoire.View.Tree}}、{{label:Repertoire.View.Games}} 与 {{label:Repertoire.View.Folders}} 之间切换（见下文）。章节视图列出文件中的章节：可以在独立标签页中打开其中一章、调整顺序或开始一个分节。不属于这棵树的章节会在所在行中说明原因。要一次移除多章，请勾选它们（或按住 Ctrl 单击，按住 Shift 单击选择一段范围），然后点击 {{label:Files.RemoveSelected}}；确认框会说明将移除多少章。
- 打开列表上方的 {{label:Repertoire.Games.PositionOnly}}，即可查看哪些章节包含棋盘上的局面，变着中的局面或以其他着法顺序形成的局面也包括在内。列表会随棋盘变化，从中打开的章节会停在该局面。从 {{label:Repertoire.View.Games}} 打开的章节会在自己的 {{label:Board.Tabs.Repertoire}} 选项卡中显示同一列表：在那里点击另一章，即可在同一标签页中查看。{{label:Repertoire.View.ThisChapter}} 仅显示当前打开章节的表格；切换按钮左侧带有开局库名称的按钮可返回整个开局库的标签页。
- 在树中所做的编辑会保存到各个章节中：新着法会写入包含其前一步局面的最后一个章节；删除的着法会从包含它的每一个章节中移除；修改的注释或标记会写入包含该着法的每一个章节。未受编辑影响的章节以及树之外的章节会保持原样。
- 如果另一个标签页对此次修改涉及的某个章节存在未保存的更改（提示消息会列出该标签页名称）、需要改变来自不同章节的着法顺序，或者会导致某个章节丢失内容，保存将被拒绝，而树会保留您的更改。请保存或关闭另一个标签页，然后再次保存。
- 树的棋盘仅在查看时翻转方向：章节本身的颜色保持不变。树中不提供 {{label:Board.Action.AddGame_chapter}}；要添加章节，请使用 [[page:library]] 中的 {{label:Databases.NewGame_chapter}} 或打开一个章节。每个开局库都可以接受新章节，即使里面只有一章也是如此。
- 从 [[page:library]] 中开局库卡片上的已命名局面、从 Coach 或从对手备战中显示某个局面时，如果这棵树包含该局面且为开局库的颜色，就会在树中该位置打开，否则打开包含该局面的章节。
- 在 [[page:library]] 中，开局库卡片会在其章节上方列出树中的已命名局面；点击其中一项即可在树中该位置打开。
- 在早期版本中以单棵树保存的文件就是只包含一个章节的开局库：它会作为树打开，并且像其他开局库一样可以加入新章节。

合并开局库：
- 要将多个开局库文件合并到一起，请打开 [[page:library]]，选择存放它们的文件夹（若要合并资料库根目录中的文件，则不选择任何文件夹），然后点击 {{label:Repertoire.Combine.Action}}。勾选文件，为新开局库填写名称并选择颜色，再点击 {{label:Repertoire.Combine.Submit}}。
- 新开局库会按文件顺序包含所勾选文件中以选定颜色执棋的章节。从每个文件中取出的第一个章节会开始一个以该文件命名的分节。不会为局面命名，也不会移动任何注释。
- 合并会创建一个新文件。您的原文件不会被修改、移动或删除。两者之间不会自动同步：在新开局库中所做的编辑不会传到原文件，在原文件中所做的编辑也不会传到新开局库。
- 练习进度会沿用：每个局面会保留您最近一次复习的那份副本的日程。复习历史记录不会被复制。只要旧文件仍然存在，训练和备战就会将这些局面计算两次，直到您自己删除旧文件为止。
- 合并结束后的报告会给出章节数、沿用的练习进度，以及因属于另一方颜色或无法使用而被跳过的章节。报告还会说明有多少章节从其他局面开始，因而不在树中。

变化与分组：
- {{label:Board.Tabs.Repertoire}} 选项卡中的 {{label:Repertoire.View.Folders}} 会按分组分节列出当前局面下的变化，例如为每一位您准备应对的对手建一个分组。每条变化最初都在 {{label:Board.Repertoire.Folders.Main}} 中。在棋盘上走棋后，列表中只会保留新局面下方仍有变化的分组。
- 每个分组会显示其中包含多少条变化、已学会多少条（您训练的变化中的每个局面都已练习过）以及有多少条到期。点击分组旁的箭头可将其折叠或展开。
- 选中变化（单击、Shift+单击选择范围，或勾选分组旁的复选框以选中其中所有变化），然后点击 {{label:Board.Repertoire.Folders.Move}}，即可将它们移到已有分组，或在其中命名一个新的分组；名称长度为 1 到 80 个字符，且不能为 {{label:Board.Repertoire.Folders.Main}}。移动会立即保存（在阅读模式下也是如此），{{label:Settings.Keybinds.Actions.UNDO}} 可将其撤回。分组只要包含变化就会存在：移走其中的最后一条变化后，该分组即消失。
- 分组旁的 {{label:Board.Repertoire.Folders.Train}} 会打开 {{label:Board.Tabs.Practice}}，并按常规练习规则练习该分组变化中的到期局面与新局面。
- 一条变化是通往某条分支末端的一条路径，因此每条变化只属于一个分组。之后在编辑模式下或通过导入添加的变化，会落入它所分出那条变化的分组中。如果一条较短的变化被另一条变化延续，它就是那条较长变化的一部分，并位于其分组中。当两份备战共享整条变化时，它会放在两个分组中的某一个里。分组共享的开局着法会随每个分组一起练习，而通过两种着法顺序都能到达的局面，即使分组中只包含另一种着法顺序，也会在树中先出现的位置提问。
- 分组作为着法上的标记保存在文件中，因此会随开局库一起保留，包括通过资料库同步传输。

开局库树中的阅读与编辑：
- 树以阅读模式打开，方便您在不改动内容的情况下浏览。您在棋盘上走出的着法或在表格中点击的着法会沿着开局库自身的着法前进。开局库中没有的着法也会被走出，但放在开局库之外：棋谱在该变化之后以斜体显示它，着法上方的提示会列出该着法。继续走棋即可查看后续着法；左方向键可后退。当您的着法到达开局库中的某个局面时，棋盘会跳到该处，提示提供 {{label:Repertoire.Mode.AddTransposition}}，将您的着法顺序加入开局库。{{label:Repertoire.Mode.AddThisLine}} 会加入您走到当前所示着法为止的着法。两者都会立即保存，新着法会加入包含其起始局面的最后一个章节。除此之外不会加入它们：切换到编辑模式、重新打开或关闭标签页都会丢弃它们。
- 在阅读模式下，记谱只显示从开局到当前着法的着法，注释取自当前着法所来自的章节：文件中第一个包含该着法的章节。该章节不包含的着法显示树的注释，树汇集了所有章节的注释。当 {{label:Board.Tabs.Repertoire}} 选项卡显示参考数据库的数据后，右方向键会跟随参考数据库中走得最多的着法，否则跟随第一个着法；练习时则跟随卡片。
- 阅读模式只显示当前着法的注释。线路中较早的带注释着法会改为显示一个小注释标记：将指针移到标记上可阅读注释，点击则跳到该着法。要查看线路的全部注释，请在棋谱的 {{label:Notation.ViewOptions}} 菜单中关闭 {{label:Notation.CurrentCommentOnly}}。
- 删除着法或变化、导入 PGN、从其他棋盘添加变化、为局面命名、将变化移到分组，以及撤销或重做这些操作在阅读模式下同样可用。无论自动保存设置如何，它们都会立即保存；如果保存失败，更改会被撤回并显示原因。
- 在棋盘上绘图、添加注释符号、提升变着以及其他所有编辑操作都需要进入编辑模式：点击记谱标题栏中的 {{label:Repertoire.Mode.Edit}}，或右键点击某步着法并选择 {{label:Repertoire.Mode.EditLinesFromHere}} 以编辑其下方的部分。编辑模式会显示整棵树，并按原有方式工作（包括自动保存）。{{label:Repertoire.Mode.Done}} 会保存并返回阅读模式。带着未保存更改重新打开的选项卡会在编辑模式下打开。

要从任意分析棋盘把变化带入开局库，请在棋盘的 {{label:Board.Action.More}} 菜单中选择 {{label:Repertoire.AddLines.Action}}，然后选择开局库。棋盘的着法、注释和标记会作为一个新章节添加到文件末尾，使用开局库的颜色；棋盘保持不变。这些着法像其他章节的着法一样并入树中：与开局库不同的己方应着会放在其旁边，练习两者都接受。当开局库的树或其最后一个章节在打开的标签页中有未保存的更改时，或开局库会超出其限制时，不写入任何内容；如果添加期间开局库发生变化，则不写入任何内容，你可以再试一次。没有未保存更改的已打开开局库树会自动显示新的变化。

已命名的局面与树的一部分：
- 右键点击记谱中的着法并选择 {{label:Notation.Name.NamePosition}}，可为其到达的局面命名，例如“Najdorf”。{{label:Notation.Name.Rename}} 和 {{label:Notation.Name.Remove}} 可修改或移除名称。你也可以走到某个局面，再单击 {{label:Board.Tabs.Repertoire}} 标签页中的 {{label:Notation.Name.Title}}。
- {{label:Board.Tabs.Repertoire}} 选项卡按树的顺序列出 {{label:Board.Practice.Build.NamedPositions}}，并显示其变例数和到期卡片，表格中有一列 {{label:Board.Practice.Build.Lines}}。点击已命名的局面即可前往并只显示该部分；其菜单中的 {{label:Board.Practice.Build.TrainPart}} 会打开 {{label:Board.Tabs.Practice}} 并只练习该部分。
- 拖动命名局面的手柄，即可在同一层级的名称中按你自己的顺序排列；在手柄上按空格键拿起，用方向键移动，再按空格键放下。它下面的名称会随之移动。顺序会立即保存到文件中，阅读模式下也是如此，[[page:library]] 中的卡片也会显示该顺序。未排列的名称按树的顺序排在已排列的名称之后。
- 如果一个已命名的局面在自己的着法上方没有已命名的局面，它会列在其变例转入该局面的那个已命名部分下面，因此你在跟随换序之后添加的名称会留在你来时的开局下。
- 在编辑模式下，右键点击着法并选择 {{label:Notation.Focus.ShowLinesFromHere}} 可只显示其下方的部分：通往该处的着法会连同其评论显示为一条平铺主线，后面紧接其下方的全部内容。在到达该部分之前，右箭头键和 {{label:Common.MoveControls.GoToEnd}} 会沿这条主线前进。记谱标题栏中的 {{label:Notation.Focus.ShowWhole}} 可重新显示整棵树。
- 当视野中超过 400 步着法时，已命名的局面会折叠打开，只显示为一行名称和变化数；点击该行即可展开。
- 记谱标题栏中的 {{label:Notation.CollapseAll}} 会重新折叠所有已命名的局面，并回到列表顶部，让你看到开局的简短列表。在你转到其他着法之前，棋盘保持不变；支线保持原样。
- 着法上方的一行列出通往当前着法途中你命名的局面名称，从最外层开始，例如“卡罗-康 › 推进变例”，后面是开局的书名。点击某个名称即可回到该局面，其标题会展开。途中没有已命名的局面时，这一行只显示书名。
- 当前局面的开局树就是 {{label:Board.Tabs.Repertoire}} 选项卡中的表格。带有移位标记的着法保存在以另一着法顺序到达该局面的地方，点击即可前往。若要让表格留在记谱旁边，可把该选项卡从选项卡栏中拖出，作为单独的区域。
- 当只显示其中一部分时，{{label:Board.Tabs.Practice}} 仅统计并练习该部分的卡片。

大型开局库树的限制：
- 资料库同步会像上传其他文件一样上传开局库。网站端每局最多支持 20,000 步着法、40 层嵌套变例和每个文件 5 MB，且不显示局面名称与折叠视图。
- Coach 最多读取您所询问局面下方约 8 KB 的开局库内容。在大型树靠近开局的位置这只是一部分，Coach 也会得知这一情况。
- 如果开局库过大而无法合并（例如超过 2,000 个章节、32 MB 或 100,000 个局面），则会显示原因及其章节，而不是树。如果其中的章节从不同局面开始，且没有一个从正常的初始局面开始，也是如此。
- 打开的树同时也会保存在应用的会话存储中。接近 100,000 步的树可能会超出该存储空间；此时应用会发出提醒，而文件本身仍保持保存状态。
