---
id: repertoires
title: 开局库
summary: 创建开局库、以文件或单棵树形式管理、导入与添加变化、为局面命名并仅处理其中一部分、对照参考数据库构建覆盖范围、通过间隔重复进行练习、在同一局面下保留多个己方应着，以及跟踪未完成的变例和转置。 列表显示某一局面下的变化，以及你有多步己方着法的局面。
source: ca311f207b359a79
---

开局库是类型为“开局库”的 PGN 文件，会在分析棋盘上添加 {{label:Board.Tabs.Repertoire}} 和 {{label:Board.Tabs.Practice}} 选项卡。开局库的棋盘在 {{label:Board.Tabs.Repertoire}} 中打开。

要创建开局库，请打开 [[page:new-tab]] 并点击 {{label:Home.Card.NewRepertoire.Title}}（或在 [[page:library]] 中创建开局库文件）。输入 {{label:Common.Name}}，选择 {{label:Common.WHITE}} 或 {{label:Common.BLACK}}，也可以在 {{label:Home.Card.NewRepertoire.FromPgn}} 下选择或粘贴 PGN，然后点击 {{label:Common.Create}}。您还可以在 {{label:Home.Card.ImportGame.Title}} 中勾选 {{label:Import.SaveToCollection}} 并将文件类型设为 {{label:Files.FileType.Repertoire}} 来导入 PGN。

在 {{label:Board.Tabs.Repertoire}} 选项卡中构建您的开局库：
- 点击 {{label:Board.Practice.Build.ImportPgn}}，将 PGN 文件或粘贴的对局合并到当前打开的开局库中（无论是否配置参考数据库均可用）。
- 在 [[page:library]] 中设置一个 {{label:Databases.Settings.ReferenceDatabase}}，以便构建器显示着法频率和覆盖情况。
- 在空的开局库中，您可以从内置的 {{label:Board.Practice.Build.Presets}} 之一开始，或在棋盘上直接输入着法。
- 使用 {{label:Board.Practice.Build.SetAsStart}}（或右键点击记谱中的着法并选择 {{label:Menu.MarkAsStart}}）标记您开局库的起始局面。此后练习仅涵盖该局面以下的变化。以单棵树保存的开局库不要求设置起始局面：它包含您的整个开局库，改为由 {{label:Board.Practice.Build.TrainPart}} 练习其中的一部分。
- 此表列出您的开局库在当前局面中的每一步着法，包括您的和对手的，也包括起点之前和之外的着法：若着法通往已命名的局面，会显示其名称，以及参考数据库中的占比、对局数和结果、其下的变例数和 {{label:Board.Practice.Build.YourCoverage}}。数据库中的其他着法在表格下方，点击一次即可展开。点击开局库中的着法即可沿着它前进，点击其他着法则会添加它。使用 {{label:Board.Practice.Build.NextGap}} 和 {{label:Board.Practice.Build.BiggestGap}} 跳转到未覆盖的对手应着，这些应着的对局数至少达到表头 {{label:Board.Repertoire.Threshold}}（也可在 [[setting:repertoire-depth]] 中设置）中的数值。

在 {{label:Board.Tabs.Practice}} 选项卡中练习您的开局库：
- 点击 {{label:Board.Practice.StartPractice}} 通过间隔重复练习待复习和新局面，或点击 {{label:Board.Practice.PracticeFullRepertoire}} 练习开局库中的所有局面。
- 在棋盘上走出您准备好的着法。走错后如果卡住，请点击 {{label:Board.Practice.ShowMove}}。
- 使用 {{label:Board.Practice.ShowAll}} 查看所有卡片，使用 {{label:Board.Practice.ShowLogs}} 回顾记录，或使用 {{label:Common.Reset}} 重置进度。
- 练习进度属于整个开局库文件：文件中的所有对局共用一套卡片。某个对局的标签页练习并统计该对局的卡片，使用对局自己的颜色；对局没有颜色时，使用开局库的颜色。{{label:Common.Reset}} 会让文件中的所有对局重新开始，{{label:Board.Practice.ShowLogs}} 显示整个文件的复习记录。
- 有待复习卡片的开局库也会显示在 [[page:new-tab]] 的 {{label:Home.Library.Due}} 筛选器下。
- 在 [[settings-category:repertoire]]（[[setting:practice-grading]]、[[setting:practice-new-per-session]]）中配置间隔重复评分和每次练习的新卡片上限。

在分析棋盘的记谱中：
- 只有一步长的分支会以虚线框标示为 {{label:Notation.OpenVariation}}，方便您发现未完成的分支。按 {{label:Settings.Keybinds.Actions.NEXT_OPEN_VARIATION}} 快捷键可跳转到下一个此类分支。
- 当同一开局库的另一分支中也出现相同局面时，着法旁会出现 {{label:Notation.Transposition}} 图标；点击它即可跳转到另一个分支。
- 在某个变例的末尾，如果该局面在另一分支中继续，按右方向键会在那里继续。只要你留在那个分支中，按左方向键就会回到你来时那个变例的末尾；在别处点击后，它会沿另一分支后退。

多个己方应着：
开局库在同一局面下往往会包含不止一个己方应着，例如准备两套应对，让对手无法只针对一种做准备。这很正常：练习时，开局库在该局面下包含的每一个己方应着都算正确，练习会从您走的那步继续。第一次见到的局面会教您第一个应着。若想把某步棋作为您不走的变化保留在开局库中，请把它标为错着（?、?? 或 ?!）：练习会把它算作错误，并且从不考它。

树上的列表：
- {{label:Board.Tabs.Repertoire}} 标签页表格下方的 {{label:Board.Repertoire.Lines.Open}} 会列出当前局面下的每个变化，每行一个：从此处编号的着法、其中最深的名称以及着法数。换序标志表示该变化以另一种着法顺序保存，或在树的其他位置继续。双击某个变化或按 Enter，可在新的分析棋盘中打开它；在那里的更改不会改变开局库。
- 单击变化以选中（Shift+单击选择范围，或使用 {{label:Board.Repertoire.Lines.SelectAll}}），然后一起删除。确认框会说明将删除多少变化和着法；{{label:Settings.Keybinds.Actions.UNDO}} (`Ctrl/Cmd+Z`) 可以将其恢复。你也可以这样删除示范对局或其他不想留在树中的变化。
- {{label:Board.Repertoire.Replies.Open}} 列出你的开局库中有不止一步己方着法的局面；标记为 ?、?? 或 ?! 的着法不计入。单击某个局面或其中一步着法即可前往；列表保持打开，因此你可以在棋谱中修改或删除着法后继续。{{label:Board.Repertoire.Replies.Confirm}} 只会在此列表中隐藏条目：你的文件和练习保持不变，当其着法改变时条目会再次出现。此列表只有在你打开时才会出现，在其他地方不计任何数。

作为单棵树的开局库：
- 开局库有两种保存方式：带章节的多个文件（每章一局），或保存在单一文件中的一棵树（包含所有变化、评论和标记）。两者在棋盘上的作用完全相同：练习、覆盖率、对手备战和 Coach 都会以同样方式读取它们。
- 要将您的文件合并成一棵树，请打开 [[page:library]]，选择存放它们的文件夹（若要合并资料库根目录中的文件，则不选择任何文件夹），然后点击 {{label:Repertoire.Combine.Action}}。勾选文件，为新开局库填写名称并选择颜色，再点击 {{label:Repertoire.Combine.Submit}}。
- 合并会创建一个新文件。您的原文件不会被修改、移动或删除，两种形式并行存在。
- 两者之间不会自动同步：在合并后的开局库中所做的编辑不会传到原文件，在原文件中所做的编辑也不会传到合并后的开局库。合并后的开局库无法再拆回多个文件。
- 这棵树从标准起始局面开始。另一方颜色的章节会被跳过；从其他局面开始的章节会挂载到该局面出现的位置，若找不到则会报告为未能放置。
- 章节标题和文件名会成为局面名称（见下文）。章节标题会标在该章节与其他章节分叉的那一步上，相同标题的所有章节只标注一次。文件名会标在其各章节共有的局面上，但绝不会标在另一个文件的章节也会经过的局面（例如 1. e4）上；所有文件名开头共同的前缀文字（“白方_”）会被省去。名称只是初步建议，您可以任意重命名或移除。
- 章节第一步之前的注释会放在以该章节命名的局面上，而不是放在整棵树的开头。
- 练习进度会沿用：每个局面会保留您最近一次复习的那份副本的日程。复习历史记录不会被复制。只要旧文件仍然存在，训练和备战就会将这些局面计算两次，直到您自己删除旧文件为止。
- 当两个文件在同一局面下了不同的己方应着时，两者都会保留，练习接受其中每一个。
- 合并结束后的报告会给出章节、变化和已命名局面的数量、沿用的训练进度，以及被跳过或未能放置的章节（如有）。
- 以单棵树保存的开局库不接受第二盘对局：其棋盘不提供 {{label:Board.Action.AddGame}}，向其文件执行 {{label:Databases.NewGame}} 或 {{label:Board.Database.Save}} 也会被拒绝。在 [[page:library]] 中，其卡片会列出已命名的局面；点击其中一项即可在该位置打开这棵树。

以单棵树保存的开局库中的阅读与编辑：
- 树以阅读模式打开，方便您在不改动内容的情况下浏览。您在棋盘上走出的着法或在表格中点击的着法会沿着开局库自身的着法前进。开局库中没有的着法不会被走出：着法上方会显示提示并列出该着法，同时提供 {{label:Repertoire.Mode.AddThisMove}}，点击后切换到编辑模式并将其添加。
- 在阅读模式下，记谱只显示从开局到当前着法的着法及其注释。当 {{label:Board.Tabs.Repertoire}} 选项卡显示参考数据库的数据后，右方向键会跟随参考数据库中走得最多的着法，否则跟随第一个着法；练习时则跟随卡片。
- 删除着法或变化、导入 PGN、从其他棋盘添加变化、为局面命名，以及撤销或重做这些操作在阅读模式下同样可用。无论自动保存设置如何，它们都会立即保存；如果保存失败，更改会被撤回并显示原因。
- 在棋盘上绘图、添加注释符号、提升变着以及其他所有编辑操作都需要进入编辑模式：点击记谱标题栏中的 {{label:Repertoire.Mode.Edit}}，或右键点击某步着法并选择 {{label:Repertoire.Mode.EditLinesFromHere}} 以编辑其下方的部分。编辑模式会显示整棵树，并按原有方式工作（包括自动保存）。{{label:Repertoire.Mode.Done}} 会保存并返回阅读模式。带着未保存更改重新打开的选项卡会在编辑模式下打开。

要从任意分析棋盘向开局库中加入变化，请从棋盘的 {{label:Board.Action.More}} 菜单中选择 {{label:Repertoire.AddLines.Action}}。选择开局库；如果是带章节的开局库，再选择章节。棋盘上的着法、注释和标记会被合并；与开局库不同的己方应着会加在原应着旁边，而不会取代它，练习接受两者。如果该开局库对局的已打开标签页存在未保存的更改或冲突、棋盘起始局面未出现在开局库中，或没有任何新内容，则不会写入任何内容；如果在添加变化期间开局库发生了变化，也不会写入任何内容，您可以重试。没有未保存更改的已打开开局库标签页会自动显示新加入的变化。

已命名的局面与树的一部分：
- 右键点击记谱中的着法并选择 {{label:Notation.Name.NamePosition}}，可为其到达的局面命名，例如“Najdorf”。{{label:Notation.Name.Rename}} 和 {{label:Notation.Name.Remove}} 可修改或移除名称。
- {{label:Board.Tabs.Repertoire}} 选项卡按树的顺序列出 {{label:Board.Practice.Build.NamedPositions}}，并显示其变例数和到期卡片，表格中有一列 {{label:Board.Practice.Build.Lines}}。点击已命名的局面即可前往并只显示该部分；其菜单中的 {{label:Board.Practice.Build.TrainPart}} 会打开 {{label:Board.Tabs.Practice}} 并只练习该部分。
- 拖动命名局面的手柄，即可在同一层级的名称中按你自己的顺序排列；在手柄上按空格键拿起，用方向键移动，再按空格键放下。它下面的名称会随之移动。顺序会立即保存到文件中，阅读模式下也是如此，[[page:library]] 中的卡片也会显示该顺序。未排列的名称按树的顺序排在已排列的名称之后。
- 如果一个已命名的局面在自己的着法上方没有已命名的局面，它会列在其变例转入该局面的那个已命名部分下面，因此你在跟随换序之后添加的名称会留在你来时的开局下。
- 在编辑模式下，右键点击着法并选择 {{label:Notation.Focus.ShowLinesFromHere}} 可只显示其下方的部分：通往该处的着法会连同其评论显示为一条平铺主线，后面紧接其下方的全部内容。记谱标题栏中的 {{label:Notation.Focus.ShowWhole}} 可重新显示整棵树。
- 当视野中超过 400 步着法时，已命名的局面会折叠打开，只显示为一行名称和变化数；点击该行即可展开。
- 记谱标题栏中的 {{label:Notation.CollapseAll}} 会重新折叠所有已命名的局面，并回到列表顶部，让你看到开局的简短列表。在你转到其他着法之前，棋盘保持不变；支线保持原样。
- 着法上方的一行列出通往当前着法途中你命名的局面名称，从最外层开始，例如“卡罗-康 › 推进变例”，后面是开局的书名。点击某个名称即可回到该局面，其标题会展开。途中没有已命名的局面时，这一行只显示书名。
- 当前局面的开局树就是 {{label:Board.Tabs.Repertoire}} 选项卡中的表格。带有移位标记的着法保存在以另一着法顺序到达该局面的地方，点击即可前往。若要让表格留在记谱旁边，可把该选项卡从选项卡栏中拖出，作为单独的区域。
- 当只显示其中一部分时，{{label:Board.Tabs.Practice}} 仅统计并练习该部分的卡片。

大型开局库树的限制：
- 资料库同步会像上传其他文件一样上传合并后的开局库。网站端每局最多支持 20,000 步着法、40 层嵌套变例和每个文件 5 MB，且不显示局面名称与折叠视图。
- Coach 最多读取您所询问局面下方约 8 KB 的开局库内容。在大型树靠近开局的位置这只是一部分，Coach 也会得知这一情况。
- 打开的树同时也会保存在应用的会话存储中。接近 100,000 步的树可能会超出该存储空间；此时应用会发出提醒，而文件本身仍保持保存状态。
