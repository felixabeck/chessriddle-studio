---
id: coach
title: 教练：你的对局与洞察
summary: 使用本地引擎在后台自动复盘自己的对局，查看跨对局统计洞察，并在不重新分析的情况下直接打开已保存的复盘。
source: 3f71943342a1c917
---

通过页眉中固定的链接打开 [[page:coach]] ({{label:SideBar.Coach}})，复盘你自己的对局并跟踪其中的规律。复盘在本地用你自己的国际象棋引擎运行，你的对局和复盘结果都留在这台电脑上。只有在你使用 AI 连接时，才会有内容发给 AI 提供商。主题“Coach 与 AI 连接”列出了发送的内容。

窗口较小时，{{label:Coach.Section.MyGames}} 分为三个标签页：{{label:Coach.Insights.Title}}、{{label:Coach.Games.Title}} 和 {{label:Coach.Games.SetupTab}}。窗口较宽时，所有内容并排显示。

在 {{label:Coach.YourGames.Title}} 下，Studio 会把你在 [[page:accounts]] 中已连接的 Lichess、Chess.com 或别名账号，与你通过 {{label:Coach.YourGames.AddName}} 添加的棋手名称结合起来。账号合集和账号数据库会自动包含在内；资料库中的其他合集或数据库也可以作为对局来源手动开关。当对局双方中恰好只有一方匹配你的名称时，该对局即视为你的对局；如果存在未匹配的对局，页面会提示你补充名称。

在 {{label:Coach.Status.Title}} 下，后台复盘默认开启，会在 Studio 打开期间逐局分析对局：
- 如果尚未安装引擎，请前往 [[page:engines]] ({{label:SideBar.Engines}}) 选择本地国际象棋引擎。
- 当你手动运行对局报告时，后台复盘会自动暂停。你也可以随时使用 {{label:Coach.Status.Pause}} 和 {{label:Coach.Status.Resume}}。
- 可在这里或 [[settings-category:analysis]] 中通过 [[setting:background-review-enabled]] ({{label:Settings.BackgroundReview.Enabled}}) 关闭自动复盘。
- 默认情况下，Studio 会从最新对局开始复盘最近 12 个月内的对局。开启 [[setting:background-review-include-older]] ({{label:Settings.BackgroundReview.IncludeOlder}}) 可一并包含更早的对局。
- [[setting:background-review-strength]] 设定引擎计算每个局面的时长：“{{label:Settings.BackgroundReview.Strength.Quick}}”或“{{label:Settings.BackgroundReview.Strength.Own}}”，后者使用你上次为报告选择的限制。它适用于此后复盘的对局；更强的复盘需要更长时间。

教练可以用 ChessDB 检查你的开局库，这是一个公开的局面评估数据库。向它提出要求，并说明要检查哪个开局库，以及损失达到多少的着法对你才重要。随后 Studio 会在后台就轮到你走棋的每个局面查询 ChessDB，大约每秒一个。第一次会向你显示发送的内容，在你同意之前不会发送任何数据。教练面板和本页面上的一行会显示检查进度，并提供 {{label:Coach.Status.Pause}} 和 {{label:Common.Stop}}。之后问问教练发现了什么：它会列出着法并附上局面链接，还可以让你的引擎查看严重的情况。告诉它哪些着法是你有意走的：只有当评估明显变差时，它们才会再次出现。

在每个页面上，教练都可以让你的引擎查看任意局面。它还可以独自完成一项大任务，例如翻译整个开局库的注释、添加讲解，或为许多对局添加变化。在聊天中向它提出要求，并说明是哪些章节或对局。教练随后会启动一个任务：只要 Studio 开着，它就会在后台逐个处理章节或对局，你不必要求它继续。任务只更改这些章节和对局，只按你要求的方式更改，绝不更改实际走过的着法。教练面板和本页面上的一行会显示进度，并提供 {{label:Coach.Status.Pause}}、{{label:Coach.Status.Resume}} 和 {{label:Common.Stop}}。重新启动后任务会继续。有未保存更改的章节或对局会等到你保存为止，而你自己使用引擎时优先。达到你的 AI 套餐上限时，任务会暂停并保留进度。最后，这一行会列出被跳过的内容。任务暂停或结束后，{{label:Coach.Notebook.Changes.Action.UndoAll}} 会撤回它所做的更改，此后又被更改过的章节和对局除外。

在 {{label:Coach.Insights.Title}} 下，可按统计窗口（最近 30 局、最近 100 局或最近 12 个月）、时限类型和执棋颜色筛选，查看：
- 总体准确率以及各阶段准确率（开局、中局、残局）。
- 按失误类型和按阶段统计的局均失误数。
- 带有时钟数据的对局占比、进入时间紧张的对局占比以及时间紧张期间犯下的失误占比。
- 你率先脱离自己开局库的次数以及最常偏离的着法位置。点击一个偏离位置，可以在开局库中显示该局面，或打开在此偏离的某一局对局。棋盘显示偏离着法之前的局面。

至少需要 5 局匹配的已复盘对局才会显示具体数字；当当前窗口与上一窗口都有足够对局时，还会显示对比变化。洞察中不会显示等级分、胜率或对局胜负结果。

在 {{label:Coach.Games.Title}} 下，Studio 会列出最多 50 局最新复盘的对局。点击任意一行即可在分析棋盘上打开该对局，并直接切到 {{label:Board.Analysis.Report}} 标签页。

当你打开一局着法与已保存复盘匹配的对局时，复盘会自动打开，无需重新运行引擎：{{label:Board.Analysis.Report}} 会显示它，其评估和着法标记会按你在 [[setting:review-marks]] 中的选择出现在棋谱中。它只是显示，绝不会保存到对局中，你自己的标记也会保留。
