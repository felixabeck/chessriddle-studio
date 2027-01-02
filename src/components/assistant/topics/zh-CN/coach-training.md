---
id: coach-training
title: 教练：你的训练
summary: 在 Studio 中按你自己的规则管理训练计划、学习材料、以分钟记录的训练笔记以及每周和每月回顾。
source: 3b334529d3ca2b68
---

打开 [[page:coach]] ({{label:SideBar.Coach}}) 并切换到 [[page:coach-training]] ({{label:Coach.Section.Training}})，即可在同一处管理你的训练计划、材料、训练笔记和回顾。这里的一切无需 AI 连接即可工作，也没有任何强制要求。只要不使用 AI 连接，你的训练内容就留在这台电脑上：使用时，每次向个人 Coach 提问，其中一部分会发送给你的 AI 提供商。主题“Coach 与 AI 连接”列出了发送的内容。

还没有计划时，{{label:Coach.Section.Training}} 会询问你想如何制定计划：
- {{label:Coach.Training.Setup.PlanWithCoach}}：存在 AI 连接时显示。在侧边栏中打开教练，并请它帮你制定训练计划。如果当前对话已有消息，教练会先询问：{{label:PersonalCoach.Start.Question.New}}、{{label:PersonalCoach.Start.Question.Continue}} 或 {{label:PersonalCoach.Start.Question.NotNow}}。在提出计划之前，如果教练还不知道，它会先问你每周有多少时间、想达到什么目标以及大致棋力如何。“{{label:Coach.WriteAccess.Training}}”的写入权限开启时（初始即为开启），教练会自行保存计划，你可以撤销。权限关闭时，教练只提出计划，由你在计划编辑器中保存。
- {{label:Coach.Training.Setup.StartFromTemplate}}：输入每周想训练的小时数（1 到 40），然后选择 {{label:Coach.Training.Setup.UseTemplate}}。模板把时间平均分到四个领域：计算（我想得有多好？）、学习（我知道和理解什么？）、实战（我能把它用得多好？）和复盘（我能从自己的对局中学到什么？）。它对你一无所知；保存前可任意修改。等级分较低时，战术训练通常收获更大；等级分越高，开局准备越重要。计划中的一条备注会解释这四个领域，计划还附三个每周问题和三个每月问题。
- {{label:Coach.Training.Setup.HavePlan}}：打开空白计划编辑器，让你从零输入自己的结构。
- {{label:Coach.Training.Setup.NotNow}}：暂时跳过设置并记住你的选择；之后随时可通过 {{label:Coach.Training.Tab.Plan}} 下的 {{label:Coach.Training.Plan.StartPlan}} 回到同一问题。

没有 AI 连接时，选项下方的一行会引导你前往 {{label:Coach.Training.Setup.OpenAiSettings}}，在那里可以连接教练。

本版块共有四个视图，顶部还设有 {{label:Coach.Training.Action.LogSession}} 按钮：
- {{label:Coach.Training.Tab.Calendar}}：把计划和实际训练分开显示。上方的当天先列出计划的任务，下面是{{label:Coach.Training.Day.Additional}}，也就是不属于任何任务的训练。在周视图中，灰色柱是计划。前面的彩条是你完成的，使用各训练领域的颜色，带条纹的部分是额外训练。在月视图中，每一天按你训练的分钟数填充，所有日期使用同一比例，灰色高度是当天的计划。手动勾选任务时，你可以更正分钟数。一周从计划中设置的星期几开始（默认为星期一），各天下方显示各领域已记录的分钟数与可选每周目标、未分配领域的分钟数、总计与训练次数，以及本周由新到旧排列的训练笔记。此处不显示等级分、胜负结果或连续天数。
- {{label:Coach.Training.Tab.Plan}}：显示你的目标、自由备注（用来写休息日等个人规则）、每周起始日、带可选每周目标的训练领域，以及每周和每月回顾问题。点击 {{label:Coach.Notebook.Action.Edit}} 可修改任何内容；重命名领域会保留已记录的训练，删除领域则会保留其训练记录、任务和资料，并清除它们的领域归属。
- {{label:Coach.Training.Tab.Materials}}：列出书籍、课程、习题集或其他资料，可附带类型、领域、位置和备注。网页地址点击后会在浏览器中打开；书架位置等其他地点则以纯文本显示。为资料填写{{label:Coach.Training.MaterialDialog.SourceLabel}}（例如课程平台）和{{label:Coach.Training.MaterialDialog.SeriesLabel}}后，列表会把同一系列的资料折叠成一行。{{label:Coach.Training.MaterialDialog.StatusLabel}}表示它目前对您来说是什么：{{label:Coach.Training.MaterialStatus.Active}}、{{label:Coach.Training.MaterialStatus.Library}}或{{label:Coach.Training.MaterialStatus.Completed}}；列表上方的按钮每次显示一种状态。Studio 从不自行更改状态。资料很多时，可以请教练整理：它先提出分组，经您同意后再整理，您可以一次全部撤销。
- {{label:Coach.Training.Tab.Reviews}}：显示当前提供的回顾以及按由新到旧排列的已保存每周和每月回顾。

要添加任务，请在对应日期的“{{label:Coach.Training.Day.AddPlaceholder}}”中输入。“{{label:Coach.Training.Day.More}}”还可以填写分钟数、领域、资料和活动。在其中开启“{{label:Coach.Training.Task.Repeat}}”后，任务会出现在你选择的每个星期几，直到你设定的最后一天，例如每个星期二。“{{label:Coach.Training.Action.AddEvent}}”可添加比赛、俱乐部之夜或其他日程，单日日程可用“{{label:Coach.Training.Event.RepeatsWeekly}}”重复。要跳过某一周，请在那一天用“{{label:Coach.Notebook.Action.Edit}}”打开日程，点击“{{label:Common.Delete}}”并选择“{{label:Coach.Training.Event.DeleteOnlyThisWeek}}”。

日程旁的“{{label:Coach.Training.Event.AddToGoogle}}”会打开已填好该日程的 Google 页面，由你在那里保存。对于重复日程，Google 会收到所有周，包括你跳过的那些。在“{{label:Coach.Training.Period.Month}}”视图中，“{{label:Coach.Training.Month.Export}}”会把你的日程（不含任务）保存为文件，供其他日历应用使用。之后在 Studio 中的更改不会同步到那些日历。

开启“{{label:Coach.Training.AutoLog.Label}}”后，Studio 会自动记录并勾选它能看到的内容：各训练器、已连接账号的快棋和慢棋对局、你研究自己已结束对局的时间，以及在连接 ChessRiddle 账号后你在网站或应用中解答的谜题。“{{label:Coach.Training.AutoLog.FastGames}}”会加入超快棋和子弹棋对局。不足两分钟的训练按天和活动合并计算。视频、书籍和俱乐部对局由你自己记录。已记录的分钟数达到任务的分钟数时，任务会被勾选。对于在线对局，你也可以改填“{{label:Coach.Training.Task.GamesLabel}}”：达到该数量后任务即被勾选，即使对局很短。

每份资料可以附加一个文件。存在 AI 连接时，可在添加资料时用“{{label:Coach.Training.MaterialDialog.FileChoose}}”选择，或之后在资料上用“{{label:Coach.Training.Materials.File.Attach}}”选择：Word 文档（.docx）、文本或 Markdown 文件（.txt、.md）、PDF 或 PGN 文件。Studio 只读取一次文件，并把其中的文字分成若干部分保存在这台电脑上；文件本身留在原处，Studio 只保存文件名，从不保存它的位置。PDF 需要包含真正的文字：扫描页面和图片无法读取，棋图会被略过。附加文件时不会发送任何内容。当某个问题需要时，个人 Coach 会查看文件的各部分、在其中搜索并读取所需部分；只有这些部分会连同文件名一起发送给你的 AI 提供商。{{label:Coach.Training.Materials.File.Replace}} 会读取另一个文件来替换它，{{label:Coach.Training.Materials.File.Remove}} 会删除保存的文字。保存的文字不包含在导出和笔记本备份中；导出中会写明文件名。

Word 文档中的图片会与文字一起保存。要把其中的棋图变成课程，请告诉你的 Coach，例如：“用中局部分创建课程”。Coach 会读取局面，与文中的着法核对，然后直接保存包含局面、着法、文字和原图的课程，不会逐个询问。你已有的课程不会重复保存。Coach 会指出未能清楚读取的图片：这些课程保留图片和文字，局面由你自己摆放。较长的文档需要多次回答：输入“继续”即可。一次回答保存的内容可以全部撤销。附加到问题的图片也可以这样处理，一张图片上有多个棋盘也没问题。如果文档是在 Studio 开始保存图片之前附加的，它所在的行会有提示：请用{{label:Coach.Training.Materials.File.Replace}}重新附加。

无论在 {{label:Coach.Section.Training}} 的哪个页面，点击 {{label:Coach.Training.Action.LogSession}} 都能以分钟手动记录一次训练——不管它是在 Studio 里、书本上还是实体棋盘前完成的。选择日期（默认为今天）、分钟数、可选领域、可选未完成资料和笔记，之后也可以随时编辑或删除。

每周和每月回顾只做提示，从不强制：
- 当你打开 [[page:coach]] 时，Studio 会检查刚结束的上一周或上一个自然月是否尚未填写或跳过回顾，且已有训练计划或在该时段内记录过训练。每次只提示最近结束的一个时段，绝不堆积待办，且在 [[page:coach]] 之外不会显示任何提示。
- 选择 {{label:Coach.Training.Review.Skip}} 可不写回顾直接关闭提示；打开回顾后，你的问题旁会显示三块事实数据：{{label:Coach.Training.Review.Facts.Training}}（已记录分钟数与目标对比）、{{label:Coach.Training.Review.Facts.OwnGames}}（来自本地分析缓存的已分析对局数和按类型统计的失误）以及 {{label:Coach.Training.Review.Facts.GameNotes}}（对局笔记数量、按类别统计的心得，以及遵守或违背的原则次数）。
- 每月回顾还包含 {{label:Coach.Training.Review.RatingsTitle}}，让你手动输入各项等级分（例如快棋或慢棋），旁边会列出名称以及最多六个此前月度回顾的数值。留空数值即可在保存时忽略该行。
- 回顾会保留保存时所看到的事实数据；之后编辑回顾只会更新你的回答与等级分，不会重写已存事实，{{label:Common.Delete}} 在删除前会确认一次。

训练功能与 [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) 共用同一个本地数据库。在笔记本版块打开 {{label:Coach.Notebook.Menu.Label}} 菜单即可执行 {{label:Coach.Notebook.Menu.Export}}——其中同样包含你的训练计划、资料、按月份归类的训练笔记和回顾——并共享相同的每日自动备份与恢复选项。
