---
id: ai-connections
title: Coach и подключения ИИ
summary: Подключение провайдера ИИ или локальной модели для работы Coach на доске анализа и Assistant.
source: ededaacdf27eaa41
---

Подключения ИИ обеспечивают работу как Coach (на доске анализа), так и Assistant. Управляйте подключениями в разделе [[settings-category:coach]] ({{label:Settings.AI}}).

Подключение также может прочитать позицию урока по изображению в [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}): отправляется только изображение, после уведомления, которое спрашивает один раз для каждого подключения.

Чтобы добавить подключение, выберите один из вариантов в [[settings-category:coach]]:
- {{label:Settings.Coach.SignIn.ChatGpt}}: вход через учётную запись ChatGPT в браузере. Нужен план ChatGPT Plus или Pro: ChatGPT не разрешает другим приложениям использовать бесплатный аккаунт.
- {{label:Settings.Coach.SignIn.Grok}}: вход через Grok с помощью кода устройства (неофициальный способ).
- {{label:Settings.Coach.Connections.Add}}: ввод базового адреса, совместимого с OpenAI, и при необходимости API-ключа. Доступны готовые пресеты для OpenAI, Google Gemini, DeepSeek, Qwen, OpenRouter, Ollama и LM Studio. С каждым вопросом Тренер отправляет больше 20 000 токенов, ещё до ваших собственных слов. Поэтому локальной модели в Ollama или LM Studio нужна длина контекста не меньше 64 000 токенов; она задаётся в той программе. Если она меньше, вопросы не проходят или модель не видит их часть.

Ключи и данные входа хранятся в системном хранилище ключей вашего компьютера. Как только сохранено хотя бы одно подключение, Assistant появляется в меню {{label:Menu.Help}} ({{label:Menu.Help.Assistant}}) и на верхней панели навигации ({{label:Navigation.Assistant}}).

Выберите подключение, модель и глубину рассуждений в [[setting:coach-model]] ({{label:Settings.Coach.Model}}). И Coach, и Assistant отвечают с помощью этого единого выбора. Кнопка модели рядом с {{label:Coach.Send}} в любой из панелей показывает, какая модель отвечает, и меняет этот же выбор; рядом находится {{label:Coach.NewConversation}}.

Нажмите {{label:Settings.Coach.Connection.Check}} на подключении, чтобы проверить его и получить список доступных моделей, или {{label:Settings.Coach.Connection.Remove}}, чтобы удалить его.

Чтобы использовать Coach на доске анализа:
- Откройте вкладку {{label:Board.Tabs.Coach}} (или нажмите сочетание клавиш {{label:Settings.Keybinds.Actions.COACH_TAB}}).
- Для проверки аналитических вариантов Coach требуется локальный шахматный движок. Выберите, какой движок использовать, в настройке [[setting:coach-engine]] ({{label:Settings.Coach.Engine}}) или установите движок на странице [[page:engines]] ({{label:SideBar.Engines}}).
- Спрашивайте о позиции на доске, обо всей партии или о своих тренировках. Coach проверяет позицию движком, только когда этого требует ваш вопрос. Перед первым вопросом через подключение Studio покажет уведомление тренера со списком отправляемых данных (см. ниже).
- На варианты ходов в ответах Coach можно навести курсор или нажать, чтобы просмотреть их на мини-доске без изменения партии. Нажмите {{label:Coach.InsertLine}} рядом с вариантом, чтобы вставить его в партию.

Чтобы пользоваться личным Coach:
- Личный Coach знает ваш план тренировок и материалы, блокнот, журнал и обзоры тренировок, а также проанализированные партии и обсуждает с вами тренировки, партии и прогресс. Ваш рейтинг он берёт из последней партии с рейтингом для каждого сайта и контроля времени среди проанализированных партий, которые он читает, каждую с датой этой партии, поэтому старый рейтинг виден как старый. О каждом тренировочном материале он знает название, тип, область, заметку, источник, серию, статус и сколько времени вы с ним провели, но никогда не его расположение, и он не может открыть сам материал. Если прикрепить к материалу файл, Coach может искать в нём и читать части, нужные для вопроса.
- Принимайте уведомление тренера один раз для каждого подключения ИИ: первый вопрос, который вы отправляете через подключение, открывает уведомление, а нажатие {{label:PersonalCoach.Notice.Accept}} отправляет вопрос (до этого ничего не отправляется). Вы также можете открыть уведомление заранее кнопкой {{label:PersonalCoach.ShowNotice}} на вводной карточке в [[page:personal-coach]] ({{label:PersonalCoach.Intro.Title}}) или когда диалог импорта либо запущенное действие предлагает его для подключения, которое ещё не приняло уведомление. Чтобы остановить тренера для подключения, удалите подключение в [[settings-category:coach]] ({{label:Settings.AI}}). Когда новый текст уведомления меняет то, что отправляется, тренер спрашивает ещё раз перед следующим вопросом; об этом сообщают вводная карточка и панель тренера.
- Перед первым вопросом с подключением Studio показывает уведомление о том, что отправляется поставщику этого подключения. Тот же список есть в конце этой страницы.
- Нажмите {{label:Navigation.AskCoach}} в верхней панели, чтобы открыть боковую панель в режиме {{label:PersonalCoach.Title}} рядом с любой страницей без доски анализа (переключатель вверху меняет {{label:PersonalCoach.Title}} и {{label:Assistant.Title}}), или откройте [[page:coach]] ({{label:SideBar.Coach}}). На доске анализа {{label:Navigation.AskCoach}} открывает панель {{label:Board.Tabs.Coach}} доски. Там это тот же тренер с тем же разговором: он видит и партию, проверяет варианты движком, и его варианты можно вставить в партию. За доской ему нужен движок. Когда тренер называет ход партии, щелчок по нему ставит доску на этот ход. Вопросы и ответы можно выделять и копировать. Разговор принадлежит окну, а не партии. Studio сохраняет его на этом компьютере, поэтому после перезапуска он снова открыт. {{label:Coach.Conversations}} рядом с {{label:Coach.NewConversation}} показывает прежние разговоры, по дням, их можно открыть, переименовать или удалить, а в длинном списке есть поиск; открытый прежний разговор читает партию, открытую сейчас.
- Когда вы впервые открываете боковую панель в режиме {{label:PersonalCoach.Title}}, а у Coach ещё нет заметок о вас, карточка предлагает Coach познакомиться с вами: {{label:PersonalCoach.Setup.Start}} начинает несколько коротких вопросов о вашей цели, вашем времени и о том, как вы тренируетесь, любой из которых можно пропустить, а затем Coach может предложить план тренировок. {{label:PersonalCoach.Setup.NotNow}} убирает карточку, а {{label:PersonalCoach.Setup.Button}} начинает вопросы позже.
- В [[page:coach]] → {{label:Coach.Section.MyGames}} кнопка {{label:Coach.Insights.AskCoach}} спрашивает тренера, что повторяется в партиях, которые показывает раздел, с его периодом и фильтрами; тренер читает по одной строке на партию, до 100. У самого нового недельного и самого нового месячного обзора в [[page:coach-training]] кнопка {{label:Coach.Training.Review.Discuss}} обсуждает этот обзор. Обе появляются, пока есть подключение ИИ.
- Спроси тренера о сыгранных тобой партиях, например о последних партиях, о партии против кого-то, о партии в каком-то дебюте или за определённое время: он находит их среди проанализированных партий и читает те, которые нужны для вопроса, с твоими комментариями, разбором и твоей заметкой. Во время работы он показывает, когда просматривает твои партии и какую партию читает. Найти можно только проанализированные партии: достаточно длинные, не слишком длинные и попадающие в период разбора. Когда тренер называет в ответе одну из твоих партий, кнопка рядом открывает эту партию с её разбором.
- Если одна из твоих партий ещё не разобрана, тренер может сказать почему, и ты можешь попросить его разобрать партию: до 20 партий за раз, в том числе партии старше 12 месяцев и при выключенном автоматическом анализе. Твой движок анализирует их в фоне на этом компьютере, раньше всех остальных партий. Спроси тренера позже ещё раз, чтобы пройтись по результату. Так можно разобрать только партии, которые ты сыграл сам.
- Тренер ведёт свою память о вас в [[page:coach]] → {{label:Coach.Section.Profile}} ({{label:Coach.Profile.Title}}): ваш профиль и {{label:Coach.Profile.CoachNotesTitle}}, которые он сам поддерживает в актуальном виде и читает при каждом вопросе. Там же ваш шахматный путь; тренер читает его, когда вопросу это нужно. Когда вы просите об этом или после обсуждения тренер также меняет ваши собственные записи в блокноте, отмеченные «{{label:Coach.Notebook.Badge.ChangedByCoach}}», и создаёт учебные материалы из текста, который вы ему отправляете. Нажмите {{label:Coach.Notebook.Changes.Action.Undo}} под ответом или под {{label:Coach.Profile.CoachNotesTitle}}, чтобы отменить изменение. Он также сам пишет заметки к партиям, пока {{label:Coach.WriteAccess.GameNotes}} включено в разделе {{label:Coach.WriteAccess.Title}} в [[page:coach]] → {{label:Coach.Section.MyGames}}: заметку, которую вы написали, он дополняет, а ваш собственный текст заменяет только с вашего согласия. Если один ответ внёс несколько изменений, {{label:Coach.Notebook.Changes.Action.UndoAll}} отменяет их вместе.
- То, что вы можете сделать вручную, Тренер делает по вашей просьбе, и просьбы достаточно: принципы в фокусе, архивные записи, виды ошибок, удаление записей блокнота, заметок к партиям и материалов, данные ваших партий и новые партии, новые варианты и главы в репертуаре и новые файлы репертуара, открытие партии, страницы или тренажёра, запуск тренировки и настройки Studio для отображения, доски, звука, нотации, практики и задач. Его изменения можно отменить, кроме нового файла репертуара, настроек и того, какие партии считаются вашими: это вы возвращаете сами. Он никогда не удаляет файлы или базы, не меняет сыгранные ходы, ничего не отправляет из Studio, не тратит деньги и не меняет собственные подключения и переключатели. Он читает ваши тренировки в «Практике» репертуара, в ChessRiddle Training, в офлайн-задачах, в тренажёре эндшпилей и в тренажёре координат. Если вы скажете, что партии под другим именем или в другой базе данных ваши, он добавит имя или включит источник в «{{label:Coach.YourGames.Title}}» на [[page:coach]]; вернуть это вы можете там сами. Спросите его, что дают ваши дебютные книги ChessBase в позиции: он читает книги, которые вы добавили в обозреватель дебютов ({{label:Board.Database.OpeningBooks}}), и никакие другие.
- Пока доступ на запись для «{{label:Coach.WriteAccess.Training}}» включён в «{{label:Coach.WriteAccess.Title}}», как это и есть вначале, Тренер сам сохраняет планы тренировок. Если он выключен, Тренер только предлагает их, а вы открываете их через {{label:PersonalCoach.Proposal.Review}} в [[page:coach-training]] ({{label:Coach.Section.Training}}) и сохраняете сами.
- Нажмите на динамик ({{label:CoachVoice.Read}}) под ответом, чтобы услышать его. В первый раз Studio предложит скачать программу речи и голос для языка ответа; голос есть пока не для каждого языка. [[setting:coach-read-aloud]] ({{label:Settings.Coach.ReadAloud}}) определяет, когда ответы читаются сами, а [[setting:coach-voice-speed]] ({{label:Settings.Coach.VoiceSpeed}}) — с какой скоростью. Голос работает на этом компьютере.
- Нажмите на микрофон ({{label:CoachVoice.Input.Start}}) рядом с полем вопроса, чтобы произнести вопрос, и нажмите ещё раз или клавишу Enter, чтобы закончить. Запись длится не более 2 минут. Studio записывает сказанное текстом на этом компьютере и вставляет его в поле, где его можно изменить; текст отправляется, только когда вы его отправите. Запись не сохраняется.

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
- {{label:PersonalCoach.Notice.LookUp.OwnGames}}
- {{label:PersonalCoach.Notice.LookUp.Databases}}
- {{label:PersonalCoach.Notice.LookUp.OpeningBooks}}
- {{label:PersonalCoach.Notice.LookUp.File}}

{{label:PersonalCoach.Notice.Board.Title}}:
- {{label:PersonalCoach.Notice.Board.Position}}
- {{label:PersonalCoach.Notice.Board.Repertoire}}
- {{label:PersonalCoach.Notice.Board.Review}}
- {{label:PersonalCoach.Notice.Board.Engine}}

{{label:PersonalCoach.Notice.OnStart.Title}}:
- {{label:PersonalCoach.Notice.OnStart.ImportNotes}}
- {{label:PersonalCoach.Notice.OnStart.GameNotes}}
- {{label:PersonalCoach.Notice.OnStart.TrackingSheet}}
- {{label:PersonalCoach.Notice.OnStart.Picture}}
- {{label:PersonalCoach.Notice.OnStart.PracticeFeedback}}
