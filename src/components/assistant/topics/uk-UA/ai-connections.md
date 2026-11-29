---
id: ai-connections
title: Coach та підключення ШІ
summary: Підключіть провайдера ШІ або локальну модель, щоб використовувати Coach на дошці аналізу та Assistant.
source: e3cd2c920609bcfa
---

Підключення ШІ забезпечують роботу як Coach (на дошці аналізу), так і Assistant. Керуйте своїми підключеннями в розділі [[settings-category:coach]] ({{label:Settings.AI}}).

Щоб додати підключення, виберіть один із варіантів у [[settings-category:coach]]:
- {{label:Settings.Coach.SignIn.ChatGpt}}: увійдіть за допомогою облікового запису ChatGPT у браузері.
- {{label:Settings.Coach.SignIn.Grok}}: увійдіть у Grok за кодом пристрою (неофіційно).
- {{label:Settings.Coach.Connections.Add}}: введіть базову адресу, сумісну з OpenAI, та за потреби ключ API. Доступні пресети для OpenAI, Google Gemini, DeepSeek, Qwen, OpenRouter, Ollama та LM Studio.

Ключі та облікові дані для входу зберігаються в системному сховищі ключів вашого комп’ютера. Щойно збережено принаймні одне підключення, Assistant з’являється в меню {{label:Menu.Help}} ({{label:Menu.Help.Assistant}}) і в рядку навігації ({{label:Navigation.Assistant}}).

Виберіть підключення, модель і рівень міркування у [[setting:coach-model]] ({{label:Settings.Coach.Model}}). І Coach, і Assistant відповідають із цим єдиним вибором. Кнопка моделі поруч із {{label:Coach.Send}} на будь-якій із панелей показує, яка модель відповідає, та змінює цей самий вибір; поруч розташована {{label:Coach.NewConversation}}.

Скористайтеся {{label:Settings.Coach.Connection.Check}} на підключенні, щоб перевірити його й отримати список доступних моделей, або {{label:Settings.Coach.Connection.Remove}}, щоб видалити його.

Щоб користуватися Coach на дошці аналізу:
- Відкрийте вкладку {{label:Board.Tabs.Coach}} (або натисніть комбінацію клавіш {{label:Settings.Keybinds.Actions.COACH_TAB}}).
- Для перевірки варіантів аналізу Coach потребує локальний шаховий рушій. Виберіть, який рушій використовувати, у [[setting:coach-engine]] ({{label:Settings.Coach.Engine}}) або встановіть рушій на сторінці [[page:engines]] ({{label:SideBar.Engines}}).
- Ставте запитання про поточну позицію. Перед першим повідомленням до підключення Studio показує сповіщення з переліком даних, які надсилаються (позиція, PGN поточної партії, аналіз рушія, статистика ходів із довідкової бази даних, якщо її вибрано, та відповідні лінії репертуару).
- На лінії ходів у відповідях Coach можна навести курсор або клацнути, щоб переглянути їх на мінідошці без зміни партії. Натисніть {{label:Coach.InsertLine}} поруч із лінією, щоб вставити її як варіант.

Щоб користуватися особистим Coach:
- Особистий Coach знає ваш план тренувань, нотатник, журнал і огляди тренувань, а також проаналізовані партії та обговорює з вами тренування, партії й прогрес.
- Вмикайте його для кожного підключення ШІ кнопкою {{label:PersonalCoach.TurnOn}} на картці знайомства на [[page:personal-coach]] ({{label:PersonalCoach.Intro.Title}}) або в режимі {{label:PersonalCoach.Title}} бічної панелі. Вимикайте для кожного підключення в [[settings-category:coach]] ({{label:Settings.AI}}) → [[setting:coach-personal]] ({{label:Settings.Coach.PersonalCoach}}).
- Перед увімкненням Studio показує сповіщення зі списком того, що кожне запитання надсилає провайдеру цього підключення: ваше запитання і поточну розмову; нотатки Coach; ваш план тренувань; ваші принципи у фокусі; журнал і огляди тренувань; записи нотатника й нотатки до партій, які переглядає Coach; зведення проаналізованих партій із датами, результатами й іменами суперників; а також те, що показує відкрита сторінка. Studio повідомляє Coach вміст відкритої сторінки з кожним запитанням.
- Після ввімкнення натисніть {{label:Navigation.AskCoach}} у заголовку, щоб відкрити бічну панель у режимі {{label:PersonalCoach.Title}} поруч із будь-якою сторінкою без дошки аналізу (перемикач угорі перемикає між {{label:PersonalCoach.Title}} та {{label:Assistant.Title}}), або відкрийте [[page:coach]] ({{label:SideBar.Coach}}). На дошці аналізу {{label:Navigation.AskCoach}} відкриває панель {{label:Board.Tabs.Coach}} дошки, яка відповідає щодо позиції.
- Coach веде нотатки в [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) на вкладці {{label:Coach.Notebook.Tab.CoachNotes}} із позначкою «{{label:Coach.Notebook.Badge.WrittenByCoach}}». Натисніть {{label:Coach.Notebook.Changes.Action.Undo}} під відповіддю або в {{label:Coach.Notebook.Tab.CoachNotes}}, щоб скасувати зміну.
- Він лише пропонує плани тренувань, які ви відкриваєте через {{label:PersonalCoach.Proposal.Review}} у [[page:coach-training]] ({{label:Coach.Section.Training}}) і зберігаєте самі. Розмова не зберігається після закриття вікна.
