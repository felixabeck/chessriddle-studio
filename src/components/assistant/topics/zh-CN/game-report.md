---
id: game-report
title: 对局复盘与报告
summary: 使用本地引擎分析对局，查看准确率、评估与用时图表、开局与开局库提示，以及棋盘上的关键时刻。
source: d2ec57a4ccd58850
---

对局报告会使用本地国际象棋引擎分析主变中的每一步棋，并将结果整理为引导式对局复盘。

要生成报告，请在分析棋盘上打开一局棋，切换到 {{label:Board.Analysis.Report}} 标签页，然后点击 {{label:Board.Analysis.GenerateReport}}（或按下快捷键 {{label:Settings.Keybinds.Actions.GENERATE_REPORT}}）。

在 {{label:Board.Analysis.GenerateReport}} 对话框中：
- 选择一个本地 {{label:Common.Engine}}。如果尚未安装引擎，可在 [[page:engines]] 中添加。
- 设置每步棋的搜索限制（深度、时间或节点数）。
- 在 {{label:Board.Analysis.MarkMoves}} 中选择主线上的哪些着法获得着法质量符号（`!!`、`!`、`!?`、`?!`、`?`、`??`）：{{label:Settings.ReviewMarks.Unmarked}} 保留你自己添加的标记，{{label:Settings.ReviewMarks.Unannotated}} 仅标记你未加注释的对局（只要对局包含你的任何注释或符号，就算已注释对局），{{label:Settings.ReviewMarks.All}} 也会替换你的标记，{{label:Settings.ReviewMarks.None}} 不写入任何标记。如果你更改或删除了复盘写入的标记，以你的决定为准：之后的复盘只有在使用 {{label:Settings.ReviewMarks.All}} 时才会重新写入被删除的标记，而删除标记会让对局算作已注释。复盘的标记以及你对它们的更改只在保存并重新打开对局前能与你自己的标记区分；之后复盘会把对局中的所有标记当作你自己的标记，被删除的标记也会被遗忘；Studio 会把这些标记显示为对局的标记，而不是你的标记。评估在任何情况下都会保存，而且无论对局中写入了什么，{{label:Board.Analysis.Report}} 都会显示引擎的发现。同一选项也在 [[setting:review-marks]] 中，并且在显示已保存的复盘时同样适用。
- 开启 {{label:Board.Analysis.ShowVariations}}，在棋谱中插入更佳着法的变着。
- 开启 {{label:Board.Analysis.AnnotateNovelties}}，用 `N` 标出离开参考数据库的第一步棋。此选项需要在 [[page:library]] 中选择已准备好的参考数据库。
- 点击 {{label:Board.Analysis.Analyze}} 开始分析。

报告运行期间，你可以通过进度按钮取消。编辑主变同样会取消正在运行的报告。

完成后，{{label:Board.Analysis.Report}} 会显示：
- 简洁的标题栏，列出所用引擎、搜索限制和日期，旁边带有小号 {{label:Board.Analysis.Report.Regenerate}} 按钮。只有当前没有最新报告时，才会显示 {{label:Board.Analysis.GenerateReport}} 按钮。
- 如果对局从均势局面开始，记分牌上方会显示一句总结；从不均衡局面开始时则不显示总结句。
- 一张汇总记分牌，包含棋手姓名与等级分、作为核心数字的 {{label:Board.Analysis.Accuracy}}、{{label:Board.Analysis.Report.AverageLoss}}、各阶段准确率以及六行着法质量统计（零值会变暗）。点击非零数字可跳转到对应着法，鼠标悬停或键盘聚焦任意指标标签都会显示其含义说明。
- 带零线的 {{label:Board.Analysis.Report.Evaluation}} 图表，悬停或键盘聚焦时会显示说明。将指针悬停在图表中的某步棋上，可查看该步的评估和双方的胜率；引擎提供时还会显示和棋概率。当至少半数着法带有时钟时间时，图表下方会出现 {{label:Board.Analysis.Report.TimeUsage}} 条；点击任意柱条即可跳转到该步棋。
- 开局与开局库区块，显示开局名称、新着（`N`，如有）以及仅针对你这一方的开局库提示——通过将棋手姓名与 [[page:accounts]] 中已连接的 Lichess、Chess.com 或别名账号匹配来确定你的一方；若都不匹配，则以棋盘下方的一方为准（翻转棋盘会改变该方）。它会指出你在哪一步离开了开局库（点击可带着箭头聚焦该局面），或你一直遵循到哪一步。如果未能完整读取开局库文件，则只显示一行柔和提示：{{label:Board.Analysis.Report.RepertoireIncomplete}}
- {{label:Board.Analysis.Report.KeyMoments}}：列出引擎的发现以及你自己标记的着法（你自己的唯一着法标记 `□` 也算；只有注释的着法不算关键时刻）。有趣着法标记 `!?` 不构成关键时刻，无论是引擎的还是你的。在你更改或删除了复盘标记的着法上，只算你的标记：删除的标记会把该着法移出，更改后的标记只有在你的新标记构成关键时刻时才保留它。关闭 {{label:Board.Analysis.Report.ShowInaccuracies}} 可以略去仅因不精确着法（`?!`）而成为关键时刻的着法；棋谱、计数和图表仍保留它们，并且会记住你的选择。在你标记过的对局中，当你的标记与引擎不同时，该行会用 {{label:Board.Analysis.Report.JudgementYou}} 和 {{label:Board.Analysis.Report.JudgementEngine}} 同时显示两者。如果 Studio 不知道标记是你加的，例如在导入的对局中或对局保存并重新打开之后，该行会改用 {{label:Board.Analysis.Report.JudgementGame}}。你的一方仅通过棋手姓名识别（不同于开局库提示，后者在姓名不匹配时会回退到棋盘下方的一方）。对手的着法仅在引擎给出失误或漏着（`?` 或 `??`）或带有你自己的 `?`、`??`、`!`、`!!` 或 `□` 时出现，并标有 {{label:Board.Analysis.Report.Tag.Opponent}} 以及你是否抓住了机会。只要复盘仍为当前结果，六行着法质量统计、点击数量跳转和图表都会遵循复盘自身的标记（图表会标记每个关键时刻）。点击任意一行即可跳转到该步之前的局面，使棋盘上的两条箭头（实际着法与更佳着法）都从该格出发。使用 {{label:Board.Analysis.Report.PreviousMoment}} 和 {{label:Board.Analysis.Report.NextMoment}} 逐步浏览，或按 {{label:Board.Analysis.Report.FilterBoth}}、{{label:Board.Analysis.Report.FilterWhite}} 或 {{label:Board.Analysis.Report.FilterBlack}} 筛选。关键时刻还会显示 {{label:Board.Analysis.Report.Tag.TurningPoint}} 或 {{label:Board.Analysis.Report.Tag.TimeTrouble}} 等标签，并在引擎变着能够证明时标出失误类型。
- {{label:Board.Analysis.Report.Regenerate}} 旁边的 {{label:MistakePractice.Title}} 会逐一带你回顾自己的失误和严重失误（`?` 和 `??`）。棋盘显示失误前的局面和实际走的着法；记谱和引擎保持隐藏。走出更好的着法：只要报告不会将其标为不精确或更差，就算正确，而不只是引擎的首选。走错后可以重试，或点击 {{label:Training.ShowSolution}}。如果 Studio 不知道你是哪位棋手，请先选择一方；结束时也可以练习另一方。不会保存任何内容，对局保持不变。{{label:MistakePractice.BackToGame}} 结束练习。你更改或移除过标记的着法不会出现。
- 在你自己的 `?!`、`?` 和 `??` 时刻上，以及仅在对手的 `?` 或 `??` 时刻上，点击 {{label:Board.Analysis.Report.Explain}} 可聚焦该局面并打开 {{label:Board.Tabs.Coach}}，附带关于该时刻的问题。未配置 AI 连接时，此按钮会隐藏。
- 存在 AI 连接且复盘仍然有效时，{{label:Board.Analysis.Report.Regenerate}} 旁边会出现 {{label:Board.Analysis.Report.Debrief}}。复盘会和你一起过一遍这盘棋：教练把你的注释当作你在用引擎之前的想法来读，用引擎核对它的说法，选出最关键的两到四个时刻，并在教练页面的 {{label:Coach.WriteAccess.Title}} 中开启 {{label:Coach.WriteAccess.GameNotes}} 时把它们写进这盘棋的笔记。你自己写的笔记，它只做补充；你自己的文字只有在你同意后才会被替换。修改会显示在回答下方，可用 {{label:Coach.Notebook.Changes.Action.Undo}} 撤销；对局本身不会被写入任何内容。如果对话中已有消息，Studio 会先问你要开始新对话、在当前对话中继续，还是暂不。

Studio 会在这台电脑上保留每局棋的最新报告。再次打开该对局时，这份报告会自动打开，或者打开 Studio 在后台为你自己的对局生成的报告。它只是显示：不会向对局写入任何内容，你自己的标记也会保留。其中的更好变化带有小的引擎图标；可用 [[setting:review-lines]] 关闭。给这样的变化添加着法或评注后，它就成为你自己的变化，并随对局保存。要将整个报告保存到对局，请点击“{{label:Board.Analysis.Report.SaveToGame}}”。在记谱的视图选项中，“{{label:Notation.ShowEngineLines}}”和“{{label:Notation.ShowEngineMarks}}”会隐藏报告添加的内容，你自己的变化和标记保持不变。开局库文件不会自动打开报告。

如果你之后修改了棋局，请使用 {{label:Board.Analysis.GenerateReport}} 或 {{label:Board.Analysis.Report.Regenerate}} 重新生成报告以更新复盘内容。
