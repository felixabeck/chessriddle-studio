---
id: ai-connections
title: Coach і падключэнні ШІ
summary: Падключыце правайдэра ШІ або лакальную мадэль, каб выкарыстоўваць Coach.
source: 20317703c58b4ebd
---

Падключэнні ШІ забяспечваюць працу Coach на кожнай старонцы і за дошкай. Пытайцеся ў яго пра свае шахматы або пра тое, як працуе Studio. Кіруйце сваімі падключэннямі ў [[settings-category:coach]] ({{label:Settings.AI}}).

Падключэнне таксама можа прачытаць пазіцыю ўрока з выявы ў [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}): адпраўляецца толькі выява, пасля паведамлення, якое пытаецца адзін раз для кожнага падключэння.

Каб дадаць падключэнне, выберыце адзін з варыянтаў у [[settings-category:coach]]:
- {{label:Settings.Coach.SignIn.ChatGpt}}: увайдзіце з дапамогай уліковага запісу ChatGPT у браўзеры. Патрэбны план ChatGPT Plus або Pro: ChatGPT не дазваляе іншым праграмам выкарыстоўваць бясплатны ўліковы запіс.
- {{label:Settings.Coach.SignIn.Grok}}: увайдзіце ў Grok з дапамогай кода прылады (неафіцыйна).
- {{label:Settings.Coach.Connections.Add}}: увядзіце базавы адрас, сумяшчальны з OpenAI, і па жаданні ключ API. Даступныя прадусталяваныя налады для OpenAI, Google Gemini, DeepSeek, Qwen, OpenRouter, Ollama і LM Studio. З кожным пытаннем Трэнер адпраўляе больш за 20 000 токенаў, яшчэ да вашых уласных слоў. Таму лакальнай мадэлі ў Ollama або LM Studio патрэбна даўжыня кантэксту не менш за 64 000 токенаў; яна задаецца ў той праграме. Калі яна меншая, пытанні не праходзяць або мадэль не бачыць іх частку.

Ключы і даныя ўваходу захоўваюцца ў сістэмным сховішчы ключоў вашага камп’ютара. Як толькі захавана хаця б адно падключэнне, Coach з’яўляецца ў меню {{label:Menu.Help}} ({{label:Navigation.AskCoach}}) і ў радку навігацыі ({{label:Navigation.AskCoach}}).

Выберыце падключэнне, мадэль і ўзровень разважанняў у [[setting:coach-model]] ({{label:Settings.Coach.Model}}). Coach адказвае з гэтым выбарам. Кнопка мадэлі побач з {{label:Coach.Send}} паказвае, якая мадэль адказвае, і змяняе гэты ж выбар; побач знаходзіцца {{label:Coach.NewConversation}}.

Націсніце {{label:Settings.Coach.Connection.Check}} на падключэнні, каб праверыць яго і паказаць спіс даступных мадэляў, або {{label:Settings.Coach.Connection.Remove}}, каб выдаліць яго.

Каб карыстацца Coach на дошцы аналізу:
- Адкрыйце ўкладку {{label:Board.Tabs.Coach}} (або націсніце спалучэнне клавіш {{label:Settings.Keybinds.Actions.COACH_TAB}}).
- Для праверкі варыянтаў аналізу Coach патрэбны лакальны шахматны рухавік. Выберыце, які рухавік ён выкарыстоўвае, у [[setting:coach-engine]] ({{label:Settings.Coach.Engine}}) або ўсталюйце рухавік на старонцы [[page:engines]] ({{label:SideBar.Engines}}).
- Пытайцеся пра пазіцыю на дошцы, пра ўсю партыю або пра свае трэніроўкі. Coach правярае пазіцыю рухавіком, толькі калі гэтага патрабуе ваша пытанне.
- На лініі хадоў у адказах Coach можна навесці курсор або націснуць, каб праглядзець іх на міні-дошцы без змены партыі. Націсніце {{label:Coach.InsertLine}} побач з лініяй, каб уставіць яе як варыяцыю.

Што Трэнер ведае і робіць:
- Трэнер ведае ваш план трэніровак і матэрыялы, нататнік, журнал і агляды трэніровак, а таксама прааналізаваныя партыі і размаўляе з вамі пра трэніроўкі, партыі і прагрэс. Для вашага рэйтынгу ён бярэ апошнюю партыю з рэйтынгам для кожнага сайта і кантролю часу сярод прааналізаваных партый, якія ён чытае, кожную з датай гэтай партыі, таму стары рэйтынг відаць як стары. Пра кожны трэніровачны матэрыял ён ведае назву, тып, вобласць, нататку, крыніцу, серыю, статус і колькі часу вы з ім правялі, але ніколі не яго месцазнаходжанне, і ён не можа адкрыць сам матэрыял. Калі прымацаваць да матэрыялу файл, Трэнер можа шукаць у ім і чытаць часткі, патрэбныя для пытання.
- Прымайце паведамленне трэнера адзін раз для кожнага падключэння ШІ: першае пытанне, якое вы адпраўляеце праз падключэнне, адкрывае паведамленне, а націск на {{label:PersonalCoach.Notice.Accept}} адпраўляе пытанне (раней нічога не адпраўляецца). У паведамленні пералічана, што адпраўляецца пастаўшчыку гэтага падключэння; той самы спіс ёсць у канцы гэтай старонкі. Вы таксама можаце адкрыць паведамленне загадзя кнопкай {{label:PersonalCoach.ShowNotice}} на ўводнай картцы ў [[page:personal-coach]] ({{label:PersonalCoach.Intro.Title}}), або калі дыялог імпарту ці запушчанае дзеянне прапануе яго для падключэння, якое яшчэ яго не прыняло. Каб спыніць трэнера для падключэння, выдаліце падключэнне ў [[settings-category:coach]] ({{label:Settings.AI}}). Калі новы тэкст паведамлення мяняе тое, што адпраўляецца, трэнер просіць яшчэ раз перад вашым наступным пытаннем; пра гэта паведамляюць уводная картка і панэль трэнера.
- Націсніце {{label:Navigation.AskCoach}} у загалоўку, каб адкрыць бакавую панэль з Coach побач з любой старонкай без дошкі аналізу, або адкрыйце [[page:coach]] ({{label:SideBar.Coach}}). На дошцы аналізу {{label:Navigation.AskCoach}} адкрывае панэль {{label:Board.Tabs.Coach}} дошкі. Там гэта той самы трэнер з той самай размовай: ён бачыць і партыю, правярае варыянты рухавіком, і яго варыянты можна ўставіць у партыю. Каб правяраць варыянты, яму патрэбны рухавік. Калі трэнер называе ход партыі, пстрычка па ім ставіць дошку на гэты ход. З дапамогай {{label:Board.SecondWindow.Move}} уверсе бакавой панэлі Coach перамяшчаецца ў другое акно і застаецца там, пакуль вы змяняеце дошкі і старонкі. Пытанні і адказы можна вылучаць і капіяваць. Размова належыць акну, а не партыі. Studio захоўвае яе на гэтым камп’ютары, таму пасля перазапуску яна зноў адкрыта. {{label:Coach.Conversations}} побач з {{label:Coach.NewConversation}} паказвае ранейшыя размовы, па днях, каб адкрыць, перайменаваць або выдаліць іх, а ў доўгім спісе ёсць пошук; адкрытая ранейшая размова чытае партыю, якая адкрыта зараз.
- Калі вы ўпершыню адкрываеце бакавую панэль, а ў Coach яшчэ няма нататак пра вас, картка прапануе Coach пазнаёміцца з вамі: {{label:PersonalCoach.Setup.Start}} пачынае некалькі кароткіх пытанняў пра вашу мэту, ваш час і тое, як вы трэніруецеся, і любое з іх можна прапусціць, а потым Coach можа прапанаваць план трэніровак. {{label:PersonalCoach.Setup.NotNow}} прыбірае картку, а {{label:PersonalCoach.Setup.Button}} пачынае пытанні пазней.
- У [[page:coach]] → {{label:Coach.Section.MyGames}} кнопка {{label:Coach.Insights.AskCoach}} пытаецца ў трэнера, што паўтараецца ў партыях, якія паказвае раздзел, з яго перыядам і фільтрамі; трэнер чытае па адным радку на партыю, да 100. Каля найноўшага тыднёвага і найноўшага месячнага агляду ў [[page:coach-training]] кнопка {{label:Coach.Training.Review.Discuss}} абмяркоўвае гэты агляд. Абедзве з'яўляюцца, пакуль ёсць падключэнне ШІ.
- Спытай у трэнера пра згуляныя табой партыі, напрыклад пра апошнія партыі, партыю супраць кагосьці, партыю ў пэўным дэбюце або за пэўны час: ён знаходзіць іх сярод прааналізаваных партый і чытае тыя, якія патрэбныя для пытання, з тваімі каментарамі, разборам і тваёй нататкай. Падчас працы ён паказвае, калі праглядае твае партыі і якую партыю чытае. Знайсці можна толькі прааналізаваныя партыі: дастаткова доўгія, не занадта доўгія і ў межах перыяду разбору. Калі трэнер называе ў адказе адну з тваіх партый, кнопка побач адкрывае гэтую партыю з яе разборам.
- Калі адна з тваіх партый яшчэ не прааналізаваная, трэнер можа сказаць чаму, і ты можаш папрасіць яго прааналізаваць партыю: да 20 партый за раз, у тым ліку партыі, старэйшыя за 12 месяцаў, і з выключаным аўтаматычным аналізам. Твой рухавік аналізуе іх у фоне на гэтым камп'ютары, раней за ўсе іншыя партыі. Спытай у трэнера пазней яшчэ раз, каб прайсціся па выніку. Так можна прааналізаваць толькі партыі, якія ты згуляў сам.
- Трэнер вядзе сваю памяць пра вас у [[page:coach]] → {{label:Coach.Section.Profile}} ({{label:Coach.Profile.Title}}): ваш профіль і {{label:Coach.Profile.CoachNotesTitle}}, якія ён сам падтрымлівае актуальнымі і чытае пры кожным пытанні. Там таксама ваш шахматны шлях; трэнер чытае яго, калі пытанню гэта патрэбна. Калі вы просіце пра гэта або пасля абмеркавання трэнер таксама мяняе вашы ўласныя запісы ў нататніку, пазначаныя «{{label:Coach.Notebook.Badge.ChangedByCoach}}», і стварае навучальныя матэрыялы з тэксту, які вы яму дасылаеце. Націсніце {{label:Coach.Notebook.Changes.Action.Undo}} пад адказам або пад {{label:Coach.Profile.CoachNotesTitle}}, каб адмяніць змену. Ён таксама сам піша нататкі да партый, пакуль {{label:Coach.WriteAccess.GameNotes}} уключана ў раздзеле {{label:Coach.WriteAccess.Title}} у [[page:coach]] → {{label:Coach.Section.MyGames}}: нататку, якую вы напісалі, ён дапаўняе, а ваш уласны тэкст замяняе толькі з вашай згоды. Калі адзін адказ унёс некалькі змен, {{label:Coach.Notebook.Changes.Action.UndoAll}} адмяняе іх разам.
- Тое, што вы можаце зрабіць уручную, Трэнер робіць па вашай просьбе, і просьбы дастаткова: прынцыпы ў фокусе, архіўныя запісы, віды памылак, выдаленне запісаў нататніка, адкрыццё партыі, старонкі або трэнажора, запуск трэніроўкі і змяненне налад Studio, названых у спісе ў канцы гэтай старонкі. Тры пераключальнікі ў «{{label:Coach.WriteAccess.Title}}» абмяжоўваюць, што яшчэ ён запісвае; спачатку ўсе яны ўключаны. Пакуль уключаны пераключальнік «{{label:Coach.WriteAccess.GameComments}}», Трэнер па вашай просьбе запісвае каментарыі, варыянты і знакі ходаў у вашы захаваныя партыі і рэпертуары, мяняе звесткі пра вашы партыі і дадае партыі, варыянты, раздзелы і файлы рэпертуару. Нататкі да партый ён выдаляе, толькі пакуль уключаны пераключальнік «{{label:Coach.WriteAccess.GameNotes}}», а трэніровачныя матэрыялы мяняе або выдаляе, толькі пакуль уключаны пераключальнік «{{label:Coach.WriteAccess.Training}}». Яго змены можна адмяніць, акрамя новага файла рэпертуару, налад і таго, якія партыі лічацца вашымі: гэта вы вяртаеце самі. Ён ніколі не выдаляе файлы або базы, не мяняе згуляныя хады, не траціць грошы і не мяняе ўласныя падключэнні і пераключальнікі. Акрамя таго, што атрымлівае пастаўшчык вашага падключэння ШІ, ён адпраўляе даныя з Studio толькі ў адным выпадку: калі вы просіце яго праверыць рэпертуар, Studio адпраўляе пазіцыі з яго ў ChessDB, і пакуль вы не прымеце паведамленне, нічога не адпраўляецца. Ён чытае вашы трэніроўкі ў «Практыцы» рэпертуару, у ChessRiddle Training, у афлайн-задачах, у трэнажоры эндшпіляў і ў трэнажоры каардынат. Калі вы скажаце, што партыі пад іншым імем або ў іншай базе даных вашы, ён дадасць імя або ўключыць крыніцу ў «{{label:Coach.YourGames.Title}}» на [[page:coach]]; вярнуць гэта вы можаце там самі. Спытайце яго, што даюць вашы дэбютныя кнігі ChessBase у пазіцыі: ён чытае кнігі, якія вы дадалі ў аглядальнік дэбютаў ({{label:Board.Database.OpeningBooks}}), і ніякія іншыя.
- Пакуль доступ на запіс для «{{label:Coach.WriteAccess.Training}}» уключаны ў «{{label:Coach.WriteAccess.Title}}», як гэта ёсць спачатку, Трэнер сам захоўвае планы трэніровак. Калі ён выключаны, Трэнер толькі прапануе іх, каб вы адкрылі іх праз {{label:PersonalCoach.Proposal.Review}} у [[page:coach-training]] ({{label:Coach.Section.Training}}) і захавалі самі.
- Націсніце на дынамік ({{label:CoachVoice.Read}}) пад адказам, каб пачуць яго. Першы раз Studio прапануе спампаваць праграму маўлення і голас для мовы адказу; голас ёсць пакуль не для кожнай мовы. [[setting:coach-read-aloud]] ({{label:Settings.Coach.ReadAloud}}) вызначае, калі адказы чытаюцца самі, а [[setting:coach-voice-speed]] ({{label:Settings.Coach.VoiceSpeed}}) — з якой хуткасцю. Голас працуе на гэтым камп’ютары.
- Націсніце на мікрафон ({{label:CoachVoice.Input.Start}}) побач з полем пытання, каб прамовіць пытанне, і націсніце яшчэ раз або клавішу Enter, каб скончыць. Запіс доўжыцца не больш за 2 хвіліны. Studio запісвае сказанае тэкстам на гэтым камп’ютары і ўстаўляе яго ў поле, дзе яго можна змяніць; тэкст адпраўляецца, толькі калі вы яго адправіце. Запіс не захоўваецца.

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
