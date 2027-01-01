---
id: ai-connections
title: Coach 与 AI 连接
summary: 连接 AI 提供商或本地模型，以启用 Coach。
source: 20317703c58b4ebd
---

AI 连接为 Coach 提供支持，在每个页面和棋盘上都可使用。您可以向它询问自己的棋艺，也可以询问 Studio 的用法。在 [[settings-category:coach]] ({{label:Settings.AI}}) 中管理您的连接。

连接也可以在 [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) 中从图片读出课程的局面：只发送图片，并且每个连接会先显示一次提示。

要添加连接，请在 [[settings-category:coach]] 中选择以下选项之一：
- {{label:Settings.Coach.SignIn.ChatGpt}}：在浏览器中使用您的 ChatGPT 账户登录。需要 ChatGPT Plus 或 Pro 套餐：ChatGPT 不允许其他应用使用免费账户。
- {{label:Settings.Coach.SignIn.Grok}}：使用设备码登录 Grok（非官方方式）。
- {{label:Settings.Coach.Connections.Add}}：输入兼容 OpenAI 的基础地址和可选 API 密钥。内置 OpenAI、Google Gemini、DeepSeek、Qwen、OpenRouter、Ollama 和 LM Studio 的预设。教练每次提问都会发送超过 20,000 个 token，这还不包括你自己的文字。因此 Ollama 或 LM Studio 中的本地模型需要至少 64,000 个 token 的上下文长度，请在该程序中设置。如果更小，提问会失败，或者模型看不到其中一部分。

密钥和登录凭据保存在您电脑的系统钥匙串中。保存至少一个连接后，Coach 就会出现在 {{label:Menu.Help}} 菜单 ({{label:Navigation.AskCoach}}) 和顶部导航栏 ({{label:Navigation.AskCoach}}) 中。

在 [[setting:coach-model]] ({{label:Settings.Coach.Model}}) 中选择连接、模型和推理强度。Coach 使用这项选择进行回答。{{label:Coach.Send}} 旁的模型按钮都会显示当前回答的模型并修改这同一选择；{{label:Coach.NewConversation}} 就在其旁边。

使用连接上的 {{label:Settings.Coach.Connection.Check}} 验证连接并列出可用模型，或使用 {{label:Settings.Coach.Connection.Remove}} 将其移除。

要在分析棋盘上使用 Coach：
- 打开 {{label:Board.Tabs.Coach}} 标签页（或按 {{label:Settings.Keybinds.Actions.COACH_TAB}} 快捷键）。
- Coach 需要一个本地国际象棋引擎来验证其分析变化。在 [[setting:coach-engine]] ({{label:Settings.Coach.Engine}}) 中选择它使用的引擎，或在 [[page:engines]] ({{label:SideBar.Engines}}) 中安装引擎。
- 您可以询问棋盘上的局面、整盘棋或您的训练。只有当您的问题需要时，教练才会用引擎核对局面。
- 悬停或点击 Coach 回答中的着法变化，即可在不改变对局的情况下于迷你棋盘上预览。点击变化旁的 {{label:Coach.InsertLine}} 可将其作为变例插入。

教练了解什么、能做什么：
- 教练了解您的训练计划和资料、笔记本、训练日志与回顾以及已复盘对局，并与您交流训练、对局和进展。关于您的等级分，它采用所读取的已复盘对局中每个网站和每种时限下最新的带等级分对局，并附上该对局的日期，因此旧的等级分会显示为旧的。对于每份训练资料，它知道标题、类型、领域、笔记、来源、系列、状态以及您记录的时间，但从不知道其存放位置，也无法打开资料本身。为资料附加文件后，教练可以在其中搜索，并读取问题所需的部分。
- 每个 AI 连接需接受一次教练说明：你用该连接发送的第一个问题会打开说明，点击{{label:PersonalCoach.Notice.Accept}}即发送该问题（在此之前不会发送任何内容）。说明中列出会发送给该连接提供方的内容；同样的列表在本页末尾。你也可以预先通过 [[page:personal-coach]] ({{label:PersonalCoach.Intro.Title}}) 的介绍卡片上的 {{label:PersonalCoach.ShowNotice}} 打开说明，或在导入对话框或已开始的操作针对尚未接受该说明的连接提供它时打开。要为某个连接停用教练，请在 [[settings-category:coach]] ({{label:Settings.AI}}) 下移除该连接。当新的说明文本改变了发送内容时，教练会在你的下一个问题之前再次询问；介绍卡片和教练面板会说明这一点。
- 点击顶部栏中的 {{label:Navigation.AskCoach}} 可在任何非分析页面旁打开带有 Coach 的侧栏，或打开 [[page:coach]] ({{label:SideBar.Coach}})。在分析棋盘上，{{label:Navigation.AskCoach}} 会打开棋盘的 {{label:Board.Tabs.Coach}} 面板。在那里是同一位教练、同一段对话：它还能看到这盘棋，用引擎核对变化，你也可以把它给出的变化插入对局。要核对变化，它需要一个引擎。教练提到这盘棋中的某一步时，点击它即可让棋盘跳到这一步。 点击侧栏顶部的 {{label:Board.SecondWindow.Move}}，Coach 就会移到第二个窗口，并在您切换棋盘和页面时一直留在那里。问题和回答都可以选中并复制。对话属于窗口而不属于对局。Studio 会把它保存在这台电脑上，所以重启后它仍会打开。{{label:Coach.NewConversation}} 旁边的 {{label:Coach.Conversations}} 按日期列出以前的对话，可以打开、重命名或删除，列表较长时还可以搜索；打开的以前对话会读取当前打开的对局。
- 当你第一次打开侧边栏、而 Coach 还没有关于你的笔记时，一张卡片会提议让 Coach 了解你：{{label:PersonalCoach.Setup.Start}} 会开始几个简短的问题，关于你的目标、你的时间以及你的训练方式，每个问题都可以跳过，之后 Coach 可以为你建议一份训练计划。{{label:PersonalCoach.Setup.NotNow}} 会收起这张卡片，{{label:PersonalCoach.Setup.Button}} 可以稍后开始这些问题。
- 在 [[page:coach]] → {{label:Coach.Section.MyGames}} 中，{{label:Coach.Insights.AskCoach}} 会询问教练该区块所显示的对局（按其时间范围和筛选条件）中有什么反复出现；教练随后会读取每盘一行，最多 100 盘。在 [[page:coach-training]] 中最新的每周回顾和最新的月度回顾上，{{label:Coach.Training.Review.Discuss}} 可以和教练讨论这份回顾。两者都会在存在 AI 连接时出现。
- 您可以向教练询问自己下过的对局，例如最近的对局、与某人的对局、某个开局或某段时间的对局：它会在您的已复盘对局中查找，并读取问题需要的对局，包括您的注释、复盘和对局笔记。工作时，它会显示何时在浏览您的对局以及正在读取哪盘对局。只有已复盘对局才能被找到：足够长、不过长并且在复盘时间范围内的对局。教练在回答中提到您的某盘对局时，旁边的按钮会打开这盘对局及其复盘。
- 如果您的某盘对局还没有复盘，教练可以告诉您原因，您也可以请教练安排复盘：一次最多 20 盘，也包括 12 个月以前的对局，关闭自动复盘时同样可以。您的引擎会在这台电脑的后台复盘它们，并排在所有其他对局之前。稍后再问教练，就可以一起看结果。只有您自己下过的对局才能这样复盘。
- 教练把它对你的记忆保存在 [[page:coach]] → {{label:Coach.Section.Profile}}（{{label:Coach.Profile.Title}}）中：你的个人资料和{{label:Coach.Profile.CoachNotesTitle}}，它会主动保持更新，并在每次提问时读取。你的国际象棋经历也在那里；教练会在问题需要时读取它。当你要求时，或在你们讨论之后，教练也会修改你自己的笔记本条目，并标记为“{{label:Coach.Notebook.Badge.ChangedByCoach}}”，它还会用你发给它的文字创建训练资料。在回答下方或{{label:Coach.Profile.CoachNotesTitle}}下方点击{{label:Coach.Notebook.Changes.Action.Undo}}即可撤销更改。在 [[page:coach]] → {{label:Coach.Section.MyGames}} 的 {{label:Coach.WriteAccess.Title}} 中开启 {{label:Coach.WriteAccess.GameNotes}} 时，它也会自行写对局笔记：你写的笔记它只做补充，你自己的文字只有在你同意后才会被替换。一条回答做了多处修改时，{{label:Coach.Notebook.Changes.Action.UndoAll}} 会一并撤销。
- 你能手动做的事，教练在你要求时都会做，你的要求就足够了：关注中的原则、已归档的条目、错误类型、删除笔记本条目、打开对局、页面或训练器、开始练习，以及更改本页末尾列表中列出的 Studio 设置。{{label:Coach.WriteAccess.Title}} 中的三个开关限定它还能写入什么；起初全部开启。只要 {{label:Coach.WriteAccess.GameComments}} 处于开启状态，教练就会按你的要求在你保存的对局和开局库中撰写评注、变化和着法符号，更改你的对局信息，并添加对局、变化、章节和开局库文件。只有 {{label:Coach.WriteAccess.GameNotes}} 开启时，它才会删除对局笔记；只有 {{label:Coach.WriteAccess.Training}} 开启时，它才会更改或删除训练资料。它的更改可以撤销，但新的开局库文件、设置以及哪些对局算作你的对局除外，这些由你自己改回。它从不删除文件或数据库，不改变你下过的着法，不花钱，也不更改它自己的连接和开关。除了发送给你的 AI 连接提供方的内容，它只在一种情况下向 Studio 之外发送数据：当你要求它检查你的开局库时，Studio 会把其中的局面发送给 ChessDB，在你接受说明之前不会发送任何内容。它会读取你在开局库练习、ChessRiddle Training、离线题目、残局训练器和坐标训练器中的练习记录。当你告诉它其他名字下或其他数据库中的对局是你的，它会在 [[page:coach]] 的 {{label:Coach.YourGames.Title}} 中添加这个名字或打开该来源；要改回来，你可以在那里自己更改。你可以问它你的 ChessBase 开局库在某个局面给出什么：它只读取你添加到开局浏览器的开局库（{{label:Board.Database.OpeningBooks}}），不读取其他开局库。
- 只要 {{label:Coach.WriteAccess.Title}} 中的 {{label:Coach.WriteAccess.Training}} 处于开启状态（起初即为开启），教练就会自行保存训练计划。关闭时，它只会提出建议；点击回答下方的 {{label:PersonalCoach.Proposal.Review}} 即可在 [[page:coach-training]] ({{label:Coach.Section.Training}}) 中打开，并由你自己保存。
- 点击回答下方的扬声器（{{label:CoachVoice.Read}}）即可收听回答。第一次使用时，Studio 会提供语音程序和回答所用语言的语音供下载；目前并非每种语言都有语音。[[setting:coach-read-aloud]] ({{label:Settings.Coach.ReadAloud}}) 决定何时自动朗读回答，[[setting:coach-voice-speed]] ({{label:Settings.Coach.VoiceSpeed}}) 决定朗读速度。语音在这台电脑上运行。
- 点击问题输入框旁的麦克风（{{label:CoachVoice.Input.Start}}）即可说出问题，再次点击或按 Enter 停止。一次录音最长 2 分钟。Studio 在这台电脑上把你说的话写成文字并放入输入框，你可以在那里修改；只有在你发送时才会发出。录音不会保留。

**{{label:PersonalCoach.Notice.Title}}**

{{label:PersonalCoach.Notice.EveryQuestion.Title}}:
- {{label:PersonalCoach.Notice.EveryQuestion.Conversation}}
- {{label:PersonalCoach.Notice.EveryQuestion.Pictures}}
- {{label:PersonalCoach.Notice.EveryQuestion.Profile}}
- {{label:PersonalCoach.Notice.EveryQuestion.Notes}}
- {{label:PersonalCoach.Notice.EveryQuestion.Log}}
- {{label:PersonalCoach.Notice.EveryQuestion.Calendar}}
- {{label:PersonalCoach.Notice.EveryQuestion.Materials}}
- {{label:PersonalCoach.Notice.EveryQuestion.Games}}
- {{label:PersonalCoach.Notice.EveryQuestion.Overview}}
- {{label:PersonalCoach.Notice.EveryQuestion.Page}}

{{label:PersonalCoach.Notice.LookUp.Title}}:
- {{label:PersonalCoach.Notice.LookUp.Notebook}}
- {{label:PersonalCoach.Notice.LookUp.Background}}
- {{label:PersonalCoach.Notice.LookUp.Games}}
- {{label:PersonalCoach.Notice.LookUp.Repertoire}}
- {{label:PersonalCoach.Notice.LookUp.RepertoireCheck}}
- {{label:PersonalCoach.Notice.LookUp.PracticeSessions}}
- {{label:PersonalCoach.Notice.LookUp.AccountPuzzles}}
- {{label:PersonalCoach.Notice.LookUp.TrainingOptions}}
- {{label:PersonalCoach.Notice.LookUp.Settings}}
- {{label:PersonalCoach.Notice.LookUp.StudioHelp}}
- {{label:PersonalCoach.Notice.LookUp.OwnGames}}
- {{label:PersonalCoach.Notice.LookUp.Databases}}
- {{label:PersonalCoach.Notice.LookUp.OpeningBooks}}
- {{label:PersonalCoach.Notice.LookUp.File}}
- {{label:PersonalCoach.Notice.LookUp.Engine}}

{{label:PersonalCoach.Notice.Board.Title}}:
- {{label:PersonalCoach.Notice.Board.Position}}
- {{label:PersonalCoach.Notice.Board.Repertoire}}
- {{label:PersonalCoach.Notice.Board.Review}}
- {{label:PersonalCoach.Notice.Board.Engine}}

{{label:PersonalCoach.Notice.OnStart.Title}}:
- {{label:PersonalCoach.Notice.OnStart.Job}}
- {{label:PersonalCoach.Notice.OnStart.ImportNotes}}
- {{label:PersonalCoach.Notice.OnStart.GameNotes}}
- {{label:PersonalCoach.Notice.OnStart.TrackingSheet}}
- {{label:PersonalCoach.Notice.OnStart.Picture}}
- {{label:PersonalCoach.Notice.OnStart.PracticeFeedback}}
