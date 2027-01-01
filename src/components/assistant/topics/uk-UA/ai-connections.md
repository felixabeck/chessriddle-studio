---
id: ai-connections
title: Coach та підключення ШІ
summary: Підключіть провайдера ШІ або локальну модель, щоб використовувати Coach.
source: 20317703c58b4ebd
---

Підключення ШІ забезпечують роботу Coach на кожній сторінці та за дошкою. Питайте його про свої шахи або про те, як працює Studio. Керуйте своїми підключеннями в розділі [[settings-category:coach]] ({{label:Settings.AI}}).

Підключення також може прочитати позицію уроку із зображення в [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}): надсилається лише зображення, після повідомлення, яке запитує один раз для кожного підключення.

Щоб додати підключення, виберіть один із варіантів у [[settings-category:coach]]:
- {{label:Settings.Coach.SignIn.ChatGpt}}: увійдіть за допомогою облікового запису ChatGPT у браузері. Потрібен план ChatGPT Plus або Pro: ChatGPT не дозволяє іншим програмам використовувати безкоштовний обліковий запис.
- {{label:Settings.Coach.SignIn.Grok}}: увійдіть у Grok за кодом пристрою (неофіційно).
- {{label:Settings.Coach.Connections.Add}}: введіть базову адресу, сумісну з OpenAI, та за потреби ключ API. Доступні пресети для OpenAI, Google Gemini, DeepSeek, Qwen, OpenRouter, Ollama та LM Studio. З кожним запитанням Тренер надсилає понад 20 000 токенів, ще до ваших власних слів. Тому локальній моделі в Ollama або LM Studio потрібна довжина контексту щонайменше 64 000 токенів; її задають у тій програмі. Якщо вона менша, запитання не проходять або модель не бачить їх частину.

Ключі та облікові дані для входу зберігаються в системному сховищі ключів вашого комп’ютера. Щойно збережено принаймні одне підключення, Coach з’являється в меню {{label:Menu.Help}} ({{label:Navigation.AskCoach}}) і в рядку навігації ({{label:Navigation.AskCoach}}).

Виберіть підключення, модель і рівень міркування у [[setting:coach-model]] ({{label:Settings.Coach.Model}}). Coach відповідає із цим вибором. Кнопка моделі поруч із {{label:Coach.Send}} показує, яка модель відповідає, та змінює цей самий вибір; поруч розташована {{label:Coach.NewConversation}}.

Скористайтеся {{label:Settings.Coach.Connection.Check}} на підключенні, щоб перевірити його й отримати список доступних моделей, або {{label:Settings.Coach.Connection.Remove}}, щоб видалити його.

Щоб користуватися Coach на дошці аналізу:
- Відкрийте вкладку {{label:Board.Tabs.Coach}} (або натисніть комбінацію клавіш {{label:Settings.Keybinds.Actions.COACH_TAB}}).
- Для перевірки варіантів аналізу Coach потребує локальний шаховий рушій. Виберіть, який рушій використовувати, у [[setting:coach-engine]] ({{label:Settings.Coach.Engine}}) або встановіть рушій на сторінці [[page:engines]] ({{label:SideBar.Engines}}).
- Запитуйте про позицію на дошці, про всю партію або про свої тренування. Coach перевіряє позицію рушієм, лише коли цього потребує ваше запитання.
- На лінії ходів у відповідях Coach можна навести курсор або клацнути, щоб переглянути їх на мінідошці без зміни партії. Натисніть {{label:Coach.InsertLine}} поруч із лінією, щоб вставити її як варіант.

Що Тренер знає і робить:
- Тренер знає ваш план тренувань і матеріали, нотатник, журнал і огляди тренувань, а також проаналізовані партії та обговорює з вами тренування, партії й прогрес. Ваш рейтинг він бере з останньої партії з рейтингом для кожного сайту й контролю часу серед проаналізованих партій, які він читає, кожну з датою цієї партії, тож старий рейтинг видно як старий. Про кожен тренувальний матеріал він знає назву, тип, область, нотатку, джерело, серію, статус і скільки часу ви з ним провели, але ніколи не його розташування, і він не може відкрити сам матеріал. Якщо прикріпити до матеріалу файл, Тренер може шукати в ньому й читати частини, потрібні для запитання.
- Приймайте повідомлення тренера один раз для кожного підключення ШІ: перше запитання, яке ви надсилаєте з підключенням, відкриває повідомлення, а натискання {{label:PersonalCoach.Notice.Accept}} надсилає запитання (до цього нічого не надсилається). У повідомленні перелічено, що надсилається постачальнику цього підключення; той самий список є в кінці цієї сторінки. Ви також можете відкрити повідомлення заздалегідь кнопкою {{label:PersonalCoach.ShowNotice}} на вступній картці в [[page:personal-coach]] ({{label:PersonalCoach.Intro.Title}}), або коли діалог імпорту чи запущена дія пропонує його для підключення, яке ще не прийняло повідомлення. Щоб зупинити тренера для підключення, видаліть підключення в [[settings-category:coach]] ({{label:Settings.AI}}). Коли новий текст повідомлення змінює те, що надсилається, тренер запитує ще раз перед вашим наступним запитанням; про це повідомляють вступна картка й панель тренера.
- Натисніть {{label:Navigation.AskCoach}} у заголовку, щоб відкрити бічну панель з Coach поруч із будь-якою сторінкою без дошки аналізу, або відкрийте [[page:coach]] ({{label:SideBar.Coach}}). На дошці аналізу {{label:Navigation.AskCoach}} відкриває панель {{label:Board.Tabs.Coach}} дошки. Там це той самий тренер із тією самою розмовою: він бачить і партію, перевіряє варіанти рушієм, і його варіанти можна вставити в партію. Щоб перевіряти варіанти, йому потрібен рушій. Коли тренер називає хід партії, клік по ньому ставить дошку на цей хід. За допомогою {{label:Board.SecondWindow.Move}} угорі бічної панелі Coach переміщується до другого вікна і залишається там, поки ви змінюєте дошки та сторінки. Запитання й відповіді можна виділяти й копіювати. Розмова належить вікну, а не партії. Studio зберігає її на цьому комп’ютері, тож після перезапуску вона знову відкрита. {{label:Coach.Conversations}} поруч із {{label:Coach.NewConversation}} показує попередні розмови, за днями, їх можна відкрити, перейменувати або видалити, а в довгому списку є пошук; відкрита попередня розмова читає партію, відкриту зараз.
- Коли ви вперше відкриваєте бічну панель, а Coach ще не має нотаток про вас, картка пропонує Coach познайомитися з вами: {{label:PersonalCoach.Setup.Start}} починає кілька коротких запитань про вашу мету, ваш час і те, як ви тренуєтеся, будь-яке з яких можна пропустити, а потім Coach може запропонувати план тренувань. {{label:PersonalCoach.Setup.NotNow}} прибирає картку, а {{label:PersonalCoach.Setup.Button}} починає запитання пізніше.
- У [[page:coach]] → {{label:Coach.Section.MyGames}} кнопка {{label:Coach.Insights.AskCoach}} питає тренера, що повторюється в партіях, які показує розділ, з його періодом і фільтрами; тренер читає по одному рядку на партію, до 100. Біля найновішого тижневого й найновішого місячного огляду в [[page:coach-training]] кнопка {{label:Coach.Training.Review.Discuss}} обговорює цей огляд. Обидві з'являються, поки є підключення ШІ.
- Запитай тренера про зіграні тобою партії, наприклад про останні партії, партію проти когось, партію в певному дебюті або за певний час: він знаходить їх серед проаналізованих партій і читає ті, які потрібні для запитання, з твоїми коментарями, розбором і твоєю нотаткою. Під час роботи він показує, коли переглядає твої партії і яку партію читає. Знайти можна лише проаналізовані партії: достатньо довгі, не надто довгі й у межах періоду розбору. Коли тренер називає у відповіді одну з твоїх партій, кнопка поруч відкриває цю партію з її розбором.
- Якщо одну з твоїх партій ще не проаналізовано, тренер може сказати чому, і ти можеш попросити його проаналізувати партію: до 20 партій за раз, зокрема партії, старші за 12 місяців, і з вимкненим автоматичним аналізом. Твій рушій аналізує їх у фоні на цьому комп'ютері, раніше за всі інші партії. Запитай тренера пізніше ще раз, щоб пройтися результатом. Так можна проаналізувати лише партії, які ти зіграв сам.
- Тренер веде свою пам'ять про вас у [[page:coach]] → {{label:Coach.Section.Profile}} ({{label:Coach.Profile.Title}}): ваш профіль і {{label:Coach.Profile.CoachNotesTitle}}, які він сам підтримує актуальними й читає під час кожного запитання. Там також ваш шаховий шлях; тренер читає його, коли запитанню це потрібно. Коли ви просите про це або після обговорення тренер також змінює ваші власні записи в нотатнику, позначені «{{label:Coach.Notebook.Badge.ChangedByCoach}}», і створює навчальні матеріали з тексту, який ви йому надсилаєте. Натисніть {{label:Coach.Notebook.Changes.Action.Undo}} під відповіддю або під {{label:Coach.Profile.CoachNotesTitle}}, щоб скасувати зміну. Він також сам пише нотатки до партій, поки {{label:Coach.WriteAccess.GameNotes}} увімкнено в розділі {{label:Coach.WriteAccess.Title}} у [[page:coach]] → {{label:Coach.Section.MyGames}}: нотатку, яку ви написали, він доповнює, а ваш власний текст замінює лише з вашої згоди. Якщо одна відповідь внесла кілька змін, {{label:Coach.Notebook.Changes.Action.UndoAll}} скасовує їх разом.
- Те, що ви можете зробити вручну, Тренер робить на ваше прохання, і прохання достатньо: принципи у фокусі, архівні записи, види помилок, видалення записів нотатника, відкриття партії, сторінки чи тренажера, запуск тренування та зміна налаштувань Studio, названих у списку в кінці цієї сторінки. Три перемикачі в «{{label:Coach.WriteAccess.Title}}» обмежують, що ще він записує; спочатку всі вони ввімкнені. Поки ввімкнено перемикач «{{label:Coach.WriteAccess.GameComments}}», Тренер на ваше прохання записує коментарі, варіанти й знаки ходів у ваші збережені партії та репертуари, змінює дані ваших партій і додає партії, варіанти, розділи та файли репертуару. Нотатки до партій він видаляє, лише поки ввімкнено перемикач «{{label:Coach.WriteAccess.GameNotes}}», а тренувальні матеріали змінює чи видаляє, лише поки ввімкнено перемикач «{{label:Coach.WriteAccess.Training}}». Його зміни можна скасувати, крім нового файла репертуару, налаштувань і того, які партії вважаються вашими: це ви повертаєте самі. Він ніколи не видаляє файли чи бази, не змінює зіграні ходи, не витрачає гроші й не змінює власні підключення та перемикачі. Крім того, що отримує постачальник вашого підключення ШІ, він надсилає дані за межі Studio лише в одному випадку: коли ви просите його перевірити репертуар, Studio надсилає позиції з нього до ChessDB, і доки ви не приймете повідомлення, нічого не надсилається. Він читає ваші сесії «Тренування» репертуару, ChessRiddle Training, офлайн-задач, тренажера ендшпілів і тренажера координат. Якщо ви скажете, що партії під іншим іменем або в іншій базі даних ваші, він додасть ім'я або ввімкне джерело в «{{label:Coach.YourGames.Title}}» на [[page:coach]]; повернути це ви можете там самі. Запитайте його, що дають ваші книги дебютів ChessBase у позиції: він читає книги, які ви додали до оглядача дебютів ({{label:Board.Database.OpeningBooks}}), і жодних інших.
- Поки доступ на запис для «{{label:Coach.WriteAccess.Training}}» увімкнено в «{{label:Coach.WriteAccess.Title}}», як це є спочатку, Тренер сам зберігає плани тренувань. Якщо його вимкнено, Тренер лише пропонує їх, а ви відкриваєте їх через {{label:PersonalCoach.Proposal.Review}} у [[page:coach-training]] ({{label:Coach.Section.Training}}) і зберігаєте самі.
- Натисніть на динамік ({{label:CoachVoice.Read}}) під відповіддю, щоб почути її. Першого разу Studio запропонує завантажити програму мовлення й голос для мови відповіді; голос є поки не для кожної мови. [[setting:coach-read-aloud]] ({{label:Settings.Coach.ReadAloud}}) визначає, коли відповіді читаються самі, а [[setting:coach-voice-speed]] ({{label:Settings.Coach.VoiceSpeed}}) — з якою швидкістю. Голос працює на цьому комп’ютері.
- Натисніть на мікрофон ({{label:CoachVoice.Input.Start}}) біля поля запитання, щоб вимовити запитання, і натисніть ще раз або клавішу Enter, щоб закінчити. Запис триває щонайбільше 2 хвилини. Studio записує сказане текстом на цьому комп’ютері й вставляє його в поле, де його можна змінити; текст надсилається, лише коли ви його надішлете. Запис не зберігається.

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
