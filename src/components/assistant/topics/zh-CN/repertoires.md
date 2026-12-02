---
id: repertoires
title: 开局库
summary: 创建开局库、以文件或单棵树形式管理、导入与添加变化、为局面命名并仅处理其中一部分、对照参考数据库构建覆盖范围、通过间隔重复进行练习、在同一局面下保留多个己方应着，以及跟踪未完成的变例、转置和核查标记。
source: 9f6c355cc196d048
---

开局库是类型为“开局库”的 PGN 文件，它会在分析棋盘上添加 {{label:Board.Tabs.Practice}} 标签页。

要创建开局库，请打开 [[page:new-tab]] 并点击 {{label:Home.Card.NewRepertoire.Title}}（或在 [[page:library]] 中创建开局库文件）。输入 {{label:Common.Name}}，选择 {{label:Common.WHITE}} 或 {{label:Common.BLACK}}，也可以在 {{label:Home.Card.NewRepertoire.FromPgn}} 下选择或粘贴 PGN，然后点击 {{label:Common.Create}}。您还可以在 {{label:Home.Card.ImportGame.Title}} 中勾选 {{label:Import.SaveToCollection}} 并将文件类型设为 {{label:Files.FileType.Repertoire}} 来导入 PGN。

在 {{label:Board.Tabs.Practice}} -> {{label:Board.Practice.Build}} 中构建您的开局库：
- 点击 {{label:Board.Practice.Build.ImportPgn}}，将 PGN 文件或粘贴的对局合并到当前打开的开局库中（无论是否配置参考数据库均可用）。
- 在 [[page:library]] 中设置一个 {{label:Databases.Settings.ReferenceDatabase}}，以便构建器显示着法频率和覆盖情况。
- 在空的开局库中，您可以从内置的 {{label:Board.Practice.Build.Presets}} 之一开始，或在棋盘上直接输入着法。
- 使用 {{label:Board.Practice.Build.SetAsStart}}（或右键点击记谱中的着法并选择 {{label:Menu.MarkAsStart}}）标记您开局库的起始局面。此后练习仅涵盖该局面以下的变化。以单棵树保存的开局库不要求设置起始局面：它包含您的整个开局库，改为由 {{label:Board.Practice.Build.TrainPart}} 练习其中的一部分。
- 点击 {{label:Board.Practice.Build.OpponentMoves}} 或 {{label:Board.Practice.Build.YourResponse}} 中的着法来添加或跟随变化。使用 {{label:Board.Practice.Build.NextGap}} 和 {{label:Board.Practice.Build.BiggestGap}} 跳转到超过 [[setting:repertoire-depth]] 所设最小对局数的未覆盖对手应对。

在 {{label:Board.Tabs.Practice}} -> {{label:Board.Practice.Train}} 中练习您的开局库：
- 点击 {{label:Board.Practice.StartPractice}} 通过间隔重复练习待复习和新局面，或点击 {{label:Board.Practice.PracticeFullRepertoire}} 练习开局库中的所有局面。
- 在棋盘上走出您准备好的着法。走错后如果卡住，请点击 {{label:Board.Practice.ShowMove}}。
- 使用 {{label:Board.Practice.ShowAll}} 查看所有卡片，使用 {{label:Board.Practice.ShowLogs}} 回顾记录，或使用 {{label:Common.Reset}} 重置进度。
- 有待复习卡片的开局库也会显示在 [[page:new-tab]] 的 {{label:Home.Library.Due}} 筛选器下。
- 在 [[settings-category:repertoire]]（[[setting:practice-grading]]、[[setting:practice-new-per-session]]）中配置间隔重复评分和每次练习的新卡片上限。

在分析棋盘的记谱中：
- 只有一步长的分支会以虚线框标示为 {{label:Notation.OpenVariation}}，方便您发现未完成的分支。按 {{label:Settings.Keybinds.Actions.NEXT_OPEN_VARIATION}} 快捷键可跳转到下一个此类分支。
- 当同一开局库的另一分支中也出现相同局面时，着法旁会出现 {{label:Notation.Transposition}} 图标；点击它即可跳转到另一个分支。
- 当导入的 PGN 为您这一方提供了不同的应手时，导入的着法会作为变化追加并标记为 {{label:Notation.ReviewMove}}。您可以保留它（见下文），或右键点击该着法并选择 {{label:Menu.MarkAsReviewed}} 清除标记。

多个己方应着：
- 开局库在同一局面下往往会包含不止一个己方应着，例如准备两套应对，让对手无法只针对其中一种做准备。这很正常。练习会要求走出主变着法（第一步），同时也会接受您在旁边保留的每一步着法。
- 树形统计行会显示有多少个局面包含多个己方应着，以及其中有多少个应着练习尚未接受。点击该数字即可跳到下一步这样的着法。将光标停在该着法上时，{{label:TreeStats.KeepThisMove}} 会保留它；“全部保留”则会一步保留您当前查看部分（通过 {{label:Notation.Focus.ShowLinesFromHere}} 显示的部分，否则为整个开局库）中的所有此类着法，且这一步可以撤销。
- 您也可以右键点击某个应着并选择 {{label:Notation.KeepBoth}}；{{label:Notation.StopKeepingBoth}} 可撤销该操作。
- 您标记为错着（?、?? 或 ?!）的应着属于“为什么不走这一步”的变化：它绝不会被计入此处，也绝不会为您保留。
- 练习会在局面于开局库中首次出现的位置提问。仅出现在同一局面经其他着法再次到达之处的应着不会被计入，因为练习绝不会在那里提问。

作为单棵树的开局库：
- 开局库有两种保存方式：带章节的多个文件（每章一局），或保存在单一文件中的一棵树（包含所有变化、评论和标记）。两者在棋盘上的作用完全相同：练习、覆盖率、对手备战和 Coach 都会以同样方式读取它们。
- 要将您的文件合并成一棵树，请打开 [[page:library]]，选择存放它们的文件夹（若要合并资料库根目录中的文件，则不选择任何文件夹），然后点击 {{label:Repertoire.Combine.Action}}。勾选文件，为新开局库填写名称并选择颜色，再点击 {{label:Repertoire.Combine.Submit}}。
- 合并会创建一个新文件。您的原文件不会被修改、移动或删除，两种形式并行存在。
- 两者之间不会自动同步：在合并后的开局库中所做的编辑不会传到原文件，在原文件中所做的编辑也不会传到合并后的开局库。合并后的开局库无法再拆回多个文件。
- 这棵树从标准起始局面开始。另一方颜色的章节会被跳过；从其他局面开始的章节会挂载到该局面出现的位置，若找不到则会报告为未能放置。
- 章节标题和文件名会成为局面名称（见下文）。章节标题会标在该章节与其他章节分叉的那一步上，相同标题的所有章节只标注一次。文件名会标在其各章节共有的局面上，但绝不会标在另一个文件的章节也会经过的局面（例如 1. e4）上；所有文件名开头共同的前缀文字（“白方_”）会被省去。名称只是初步建议，您可以任意重命名或移除。
- 章节第一步之前的注释会放在以该章节命名的局面上，而不是放在整棵树的开头。
- 练习进度会沿用：每个局面会保留您最近一次复习的那份副本的日程。复习历史记录不会被复制。只要旧文件仍然存在，训练和备战就会将这些局面计算两次，直到您自己删除旧文件为止。
- 当两个文件在同一局面下了不同的己方应着时，两者都会保留，且原文件练习过的应着会设为保留，因此练习会像从前一样接受其中的每一步。在原文件中只是旁支变化的应着仍保持为旁支变化。合并不会标记任何内容为待复查。
- 合并结束后的报告会列出已合并的章节、变化、保留的应着、有多个应着的局面、创建的名称、跳过或未能放置的章节以及沿用的进度。
- 以单棵树保存的开局库不接受第二盘对局：其棋盘不提供 {{label:Board.Action.AddGame}}，向其文件执行 {{label:Databases.NewGame}} 或 {{label:Board.Database.Save}} 也会被拒绝。在 [[page:library]] 中，其卡片会列出已命名的局面；点击其中一项即可在该位置打开这棵树。

要从任意分析棋盘向开局库中加入变化，请从棋盘的 {{label:Board.Action.More}} 菜单中选择 {{label:Repertoire.AddLines.Action}}。选择开局库；如果是带章节的开局库，再选择章节。棋盘上的着法、评论和标记会合并进去，与开局库不同的己方应着会因为您尚未确认它属于此处而被标记待复查；可使用 {{label:TreeStats.KeepThisMove}} 或 {{label:Notation.KeepBoth}} 保留它。如果该开局库对局的已打开标签页存在未保存的更改或冲突、棋盘起始局面未出现在开局库中，或没有任何新内容，则不会写入任何内容；如果在添加变化期间开局库发生了变化，也不会写入任何内容，您可以重试。没有未保存更改的已打开开局库标签页会自动显示新加入的变化。

已命名的局面与树的一部分：
- 右键点击记谱中的着法并选择 {{label:Notation.Name.NamePosition}}，可为其到达的局面命名，例如“Najdorf”。{{label:Notation.Name.Rename}} 和 {{label:Notation.Name.Remove}} 可修改或移除名称。
- {{label:Board.Tabs.Practice}} -> {{label:Board.Practice.Build}} 会按树顺序列出 {{label:Board.Practice.Build.NamedPositions}} 及其变化数和待复习卡片，着法列表也会显示 {{label:Board.Practice.Build.Lines}} 列。点击某个已命名的局面即可跳转到该处并只显示这一部分；其菜单中的 {{label:Board.Practice.Build.TrainPart}} 可单独练习这一部分。
- 右键点击着法并选择 {{label:Notation.Focus.ShowLinesFromHere}} 可只显示其下方的部分：通往该处的着法会连同其评论显示为一条平铺主线，后面紧接其下方的全部内容。记谱标题栏中的 {{label:Notation.Focus.ShowWhole}} 可重新显示整棵树。
- 当视野中超过 400 步着法时，已命名的局面会折叠打开，只显示为一行名称和变化数；点击该行即可展开。
- 当只显示其中一部分时，{{label:Board.Practice.Train}} 仅统计并练习该部分的卡片。

大型开局库树的限制：
- 资料库同步会像上传其他文件一样上传合并后的开局库。网站端每局最多支持 20,000 步着法、40 层嵌套变例和每个文件 5 MB，且不显示局面名称与折叠视图。
- Coach 最多读取您所询问局面下方约 8 KB 的开局库内容。在大型树靠近开局的位置这只是一部分，Coach 也会得知这一情况。
- 打开的树同时也会保存在应用的会话存储中。接近 100,000 步的树可能会超出该存储空间；此时应用会发出提醒，而文件本身仍保持保存状态。
