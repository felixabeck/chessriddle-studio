---
id: ai-connections
title: Coach и подключения ИИ
summary: Подключение провайдера ИИ или локальной модели для работы Coach на доске анализа и Assistant.
source: e3cd2c920609bcfa
---

Подключения ИИ обеспечивают работу как Coach (на доске анализа), так и Assistant. Управляйте подключениями в разделе [[settings-category:coach]] ({{label:Settings.AI}}).

Чтобы добавить подключение, выберите один из вариантов в [[settings-category:coach]]:
- {{label:Settings.Coach.SignIn.ChatGpt}}: вход через учётную запись ChatGPT в браузере.
- {{label:Settings.Coach.SignIn.Grok}}: вход через Grok с помощью кода устройства (неофициальный способ).
- {{label:Settings.Coach.Connections.Add}}: ввод базового адреса, совместимого с OpenAI, и при необходимости API-ключа. Доступны готовые пресеты для OpenAI, Google Gemini, DeepSeek, Qwen, OpenRouter, Ollama и LM Studio.

Ключи и данные входа хранятся в системном хранилище ключей вашего компьютера. Как только сохранено хотя бы одно подключение, Assistant появляется в меню {{label:Menu.Help}} ({{label:Menu.Help.Assistant}}) и на верхней панели навигации ({{label:Navigation.Assistant}}).

Выберите подключение, модель и глубину рассуждений в [[setting:coach-model]] ({{label:Settings.Coach.Model}}). И Coach, и Assistant отвечают с помощью этого единого выбора. Кнопка модели рядом с {{label:Coach.Send}} в любой из панелей показывает, какая модель отвечает, и меняет этот же выбор; рядом находится {{label:Coach.NewConversation}}.

Нажмите {{label:Settings.Coach.Connection.Check}} на подключении, чтобы проверить его и получить список доступных моделей, или {{label:Settings.Coach.Connection.Remove}}, чтобы удалить его.

Чтобы использовать Coach на доске анализа:
- Откройте вкладку {{label:Board.Tabs.Coach}} (или нажмите сочетание клавиш {{label:Settings.Keybinds.Actions.COACH_TAB}}).
- Для проверки аналитических вариантов Coach требуется локальный шахматный движок. Выберите, какой движок использовать, в настройке [[setting:coach-engine]] ({{label:Settings.Coach.Engine}}) или установите движок на странице [[page:engines]] ({{label:SideBar.Engines}}).
- Задавайте вопросы о текущей позиции. Перед первым сообщением через подключение Studio покажет уведомление со списком отправляемых данных (позиция, PGN текущей партии, анализ движка, статистика ходов из справочной базы данных, если она выбрана, и подходящие варианты репертуара).
- На варианты ходов в ответах Coach можно навести курсор или нажать, чтобы просмотреть их на мини-доске без изменения партии. Нажмите {{label:Coach.InsertLine}} рядом с вариантом, чтобы вставить его в партию.

Чтобы пользоваться личным Coach:
- Личный Coach знает ваш план тренировок, блокнот, журнал и обзоры тренировок, а также проанализированные партии и обсуждает с вами тренировки, партии и прогресс.
- Включайте его для каждого подключения ИИ кнопкой {{label:PersonalCoach.TurnOn}} на карточке знакомства на [[page:personal-coach]] ({{label:PersonalCoach.Intro.Title}}) или в режиме {{label:PersonalCoach.Title}} боковой панели. Отключайте для каждого подключения в [[settings-category:coach]] ({{label:Settings.AI}}) → [[setting:coach-personal]] ({{label:Settings.Coach.PersonalCoach}}).
- Перед включением Studio показывает уведомление со списком данных, которые каждый вопрос отправляет провайдеру этого подключения: ваш вопрос и текущий разговор; заметки Coach; ваш план тренировок; ваши принципы в фокусе; журнал и обзоры тренировок; записи блокнота и заметки к партиям, к которым обращается Coach; сводку проанализированных партий с датами, результатами и именами соперников; и то, что открыто на странице. Studio передаёт Coach содержимое открытой страницы при каждом вопросе.
- После включения нажмите {{label:Navigation.AskCoach}} в верхней панели, чтобы открыть боковую панель в режиме {{label:PersonalCoach.Title}} рядом с любой страницей без доски анализа (переключатель вверху меняет {{label:PersonalCoach.Title}} и {{label:Assistant.Title}}), или откройте [[page:coach]] ({{label:SideBar.Coach}}). На доске анализа {{label:Navigation.AskCoach}} открывает панель {{label:Board.Tabs.Coach}} доски, которая отвечает по позиции.
- Coach ведёт заметки в [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) во вкладке {{label:Coach.Notebook.Tab.CoachNotes}} с пометкой «{{label:Coach.Notebook.Badge.WrittenByCoach}}». Нажмите {{label:Coach.Notebook.Changes.Action.Undo}} под ответом или в {{label:Coach.Notebook.Tab.CoachNotes}}, чтобы отменить изменение.
- Он лишь предлагает планы тренировок, которые вы открываете через {{label:PersonalCoach.Proposal.Review}} в [[page:coach-training]] ({{label:Coach.Section.Training}}) и сохраняете сами. Разговор не сохраняется после закрытия окна.
