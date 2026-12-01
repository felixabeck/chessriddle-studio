---
id: ai-connections
title: Coach 与 AI 连接
summary: 连接 AI 提供商或本地模型，以启用分析棋盘上的 Coach 和 Assistant。
source: 0fc7978f3ef381f3
---

AI 连接同时为 Coach（分析棋盘上）和 Assistant 提供支持。在 [[settings-category:coach]] ({{label:Settings.AI}}) 中管理您的连接。

连接也可以在 [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) 中从图片读出课程的局面：只发送图片，并且每个连接会先显示一次提示。

要添加连接，请在 [[settings-category:coach]] 中选择以下选项之一：
- {{label:Settings.Coach.SignIn.ChatGpt}}：在浏览器中使用您的 ChatGPT 账户登录。
- {{label:Settings.Coach.SignIn.Grok}}：使用设备码登录 Grok（非官方方式）。
- {{label:Settings.Coach.Connections.Add}}：输入兼容 OpenAI 的基础地址和可选 API 密钥。内置 OpenAI、Google Gemini、DeepSeek、Qwen、OpenRouter、Ollama 和 LM Studio 的预设。

密钥和登录凭据保存在您电脑的系统钥匙串中。保存至少一个连接后，Assistant 就会出现在 {{label:Menu.Help}} 菜单 ({{label:Menu.Help.Assistant}}) 和顶部导航栏 ({{label:Navigation.Assistant}}) 中。

在 [[setting:coach-model]] ({{label:Settings.Coach.Model}}) 中选择连接、模型和推理强度。Coach 和 Assistant 都使用这同一项选择进行回答。任一面板中 {{label:Coach.Send}} 旁的模型按钮都会显示当前回答的模型并修改这同一选择；{{label:Coach.NewConversation}} 就在其旁边。

使用连接上的 {{label:Settings.Coach.Connection.Check}} 验证连接并列出可用模型，或使用 {{label:Settings.Coach.Connection.Remove}} 将其移除。

要在分析棋盘上使用 Coach：
- 打开 {{label:Board.Tabs.Coach}} 标签页（或按 {{label:Settings.Keybinds.Actions.COACH_TAB}} 快捷键）。
- Coach 需要一个本地国际象棋引擎来验证其分析变化。在 [[setting:coach-engine]] ({{label:Settings.Coach.Engine}}) 中选择它使用的引擎，或在 [[page:engines]] ({{label:SideBar.Engines}}) 中安装引擎。
- 针对当前局面提问。在向某个连接发送第一条消息前，Studio 会显示一条提示，列出将发送的数据（局面、当前对局 PGN、引擎分析、如已选择则包含参考数据库着法统计，以及匹配的开局库变化）。
- 悬停或点击 Coach 回答中的着法变化，即可在不改变对局的情况下于迷你棋盘上预览。点击变化旁的 {{label:Coach.InsertLine}} 可将其作为变例插入。

使用您的个人 Coach：
- 您的个人 Coach 了解您的训练计划和资料、笔记本、训练日志与回顾以及已复盘对局，并与您交流训练、对局和进展。关于您的等级分，它采用所读取的已复盘对局中每个网站和每种时限下最新的带等级分对局，并附上该对局的日期，因此旧的等级分会显示为旧的。对于每份训练资料，它知道标题、类型、领域、笔记、您是否已完成以及您记录的时间，但从不知道其存放位置，也无法打开资料本身。为资料附加文件后，Coach 可以在其中搜索，并读取问题所需的部分。
- 在 [[page:personal-coach]] ({{label:PersonalCoach.Intro.Title}}) 的介绍卡片或侧栏的 {{label:PersonalCoach.Title}} 模式中点击 {{label:PersonalCoach.TurnOn}}，即可按 AI 连接分别开启。可在 [[settings-category:coach]] ({{label:Settings.AI}}) → [[setting:coach-personal]] ({{label:Settings.Coach.PersonalCoach}}) 中按连接关闭。
- 开启前，Studio 会显示提示，列出每次提问发送给该连接提供商的内容：您的问题与当前对话、Coach 的笔记、您的训练计划、重点原则、训练日志与回顾以及每次训练所用的资料、您的训练资料及其笔记、是否已完成和每份资料记录的时间、Coach 查阅的笔记本条目与对局笔记、含日期、结果、对手姓名、双方等级分以及对局在 Lichess、Chess.com 还是其他地方进行的已复盘对局摘要（附上您在每个网站和每种时限下的最新等级分），以及当前打开页面显示的内容。每次提问时 Studio 都会告知 Coach 当前打开页面显示的内容。 当你在分析棋盘上提问时，问题还会发送局面、带有你注释的对局、你的开局库文件从该局面走的着法、这盘棋的复盘和你的对局笔记，以及引擎和这台电脑上你的参考数据库对该局面的结果。当你询问自己下过的对局时，Coach 会在你的已复盘对局中查找它们，问题还会发送这些对局：它们的着法、你在其中的注释、复盘以及你为它们写的对局笔记。当你把笔记导入笔记本时，开始读取后，其文本会分部分发送给该服务商。当您把自己评注过的对局读入为对局笔记时，您选择的每一局会在您开始读取后，连同您的评注一次一局地发送给该提供方。当你要求读取导入文档中某张图片的局面时，该图片会发送给该服务商。当问题需要你附加到训练资料的文件时，Coach 会读取其中的部分内容，这些部分会连同文件名一起发送给该提供商。
- 开启后，点击顶部栏中的 {{label:Navigation.AskCoach}} 可在任何非分析页面旁以 {{label:PersonalCoach.Title}} 模式打开侧栏（顶部的开关可在 {{label:PersonalCoach.Title}} 与 {{label:Assistant.Title}} 之间切换），或打开 [[page:coach]] ({{label:SideBar.Coach}})。在分析棋盘上，{{label:Navigation.AskCoach}} 会打开棋盘的 {{label:Board.Tabs.Coach}} 面板来解答当前局面。 在那里是同一位教练、同一段对话：它还能看到这盘棋，用引擎核对变化，你也可以把它给出的变化插入对局。在棋盘上它需要一个引擎。对话属于窗口而不属于对局，重启后就会消失；{{label:Board.Tabs.Coach}} 面板之前随标签页保存的对话，会在你关闭个人教练后重新出现。
- 在 [[page:coach]] → {{label:Coach.Section.MyGames}} 中，{{label:Coach.Insights.AskCoach}} 会询问教练该区块所显示的对局（按其时间范围和筛选条件）中有什么反复出现；教练随后会读取每盘一行，最多 100 盘。在 [[page:coach-training]] 中最新的每周回顾和最新的月度回顾上，{{label:Coach.Training.Review.Discuss}} 可以和教练讨论这份回顾。两者都只在开启个人教练时出现。
- 您可以向教练询问自己下过的对局，例如最近的对局、与某人的对局、某个开局或某段时间的对局：它会在您的已复盘对局中查找，并读取问题需要的对局，包括您的注释、复盘和对局笔记。工作时，它会显示何时在浏览您的对局以及正在读取哪盘对局。只有已复盘对局才能被找到：足够长、不过长并且在复盘时间范围内的对局。
- Coach 会在 [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) 的 {{label:Coach.Notebook.Tab.CoachNotes}} 标签页中记录笔记，并带有“{{label:Coach.Notebook.Badge.WrittenByCoach}}”标记。点击回答下方或 {{label:Coach.Notebook.Tab.CoachNotes}} 中的 {{label:Coach.Notebook.Changes.Action.Undo}} 可撤销修改。
- 它只会提出训练计划建议；点击回答下方的 {{label:PersonalCoach.Proposal.Review}} 即可在 [[page:coach-training]] ({{label:Coach.Section.Training}}) 中打开，并由您自己保存。关闭窗口后对话不会保留。
