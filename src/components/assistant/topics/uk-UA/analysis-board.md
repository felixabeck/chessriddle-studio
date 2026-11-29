---
id: analysis-board
title: Дошка аналізу, варіанти, коментарі та стрілки
summary: Введення ходів, редагування позицій, керування варіантами, написання коментарів, додавання анотацій і малювання стрілок на дошці.
source: 730ee4da58c433a6
---

Відкрийте дошку аналізу зі сторінки [[page:new-tab]], натиснувши {{label:Home.Card.AnalysisBoard.Title}}, або відкривши збережену партію чи репертуар із [[page:library]].

Робіть ходи перетягуванням або натисканням на фігури (налаштовується у [[setting:move-method]]). Ви також можете увімкнути [[setting:text-input]] ({{label:Settings.Inputs.TextInput}}), щоб вводити ходи в нотації SAN. Використовуйте кнопки керування під нотацією, клавіші зі стрілками або коліщатко миші (якщо увімкнено [[setting:scroll-moves]]) для переходу між ходами.

Верхня панель над дошкою містить дії для дошки:
- {{label:Board.Action.PlayFromHere}}: почати партію з поточної позиції.
- Перевернути дошку (`F`): поміняти білих і чорних місцями внизу дошки.
- Зберегти: з’являється, коли в партії є незбережені зміни й автозбереження вимкнено, недоступне (наприклад, для чернетки) або завершилося помилкою.
- {{label:Board.Action.More}}: відкриває меню з пунктами {{label:Board.Action.NewAnalysis}} (замінити дошку порожньою в тій самій вкладці; якщо в партії є незбережені зміни, спершу з’явиться запитання), {{label:Board.Database.Save}} (зберегти партію у файл бібліотеки або базу даних), {{label:Board.Action.TakeSnapshot}} (зберегти зображення поточної дошки) і {{label:Board.Action.EditPosition}} (налаштувати довільну позицію, розставивши фігури або відредагувавши FEN).
- Скасування, повтор та очищення намальованих стрілок і підсвічування клітинок (якщо вимкнено [[setting:erase-drawables]]) виконуються за допомогою сполучень клавіш у [[settings-category:keybinds]].

Якщо зробити інший хід із попередньої позиції, створюється варіант. Клацніть правою кнопкою миші по будь-якому ходу в нотації, щоб вибрати {{label:Menu.PromoteVariation}}, {{label:Menu.PromoteToMainLine}}, {{label:Menu.CopyVariationPGN}}, {{label:Menu.DeleteMove}}, {{label:Menu.DeleteVariation}}, {{label:Menu.DeleteMovesAfter}}, {{label:Board.Action.PlayFromHere}}, {{label:Notation.AddDiagram}} або {{label:Notation.MarkGameEndHere}}. Використовуйте кнопку-око в заголовку нотації для {{label:Notation.HideMoves}}, а меню {{label:Notation.ViewOptions}} — для перемикання {{label:Notation.TableView}}, {{label:Notation.ShowComments}}, {{label:Notation.ShowClockTimes}}, {{label:Notation.ShowDiagrams}} і {{label:Notation.ShowVariations}}. Поки ввімкнено {{label:Notation.ShowClockTimes}}, кожен хід із записаним часом на годиннику показує цей час після ходу.

Щоб додавати анотації до ходів і писати коментарі, відкрийте вкладку {{label:Board.Tabs.Annotate}}. Натисніть символ якості ходу (або клавіші від 1 до 6), щоб перемкнути `!!`, `!`, `!?`, `?!`, `?` чи `??`, або натисніть {{label:Annotate.ShowMore}} для оцінкових і позиційних символів. Під символами в текстовому редакторі можна писати форматовані коментарі та перемикати вбудовані діаграми дошки.

Щоб малювати стрілки та виділяти клітинки, утримуйте праву кнопку миші й проведіть по дошці (або клацніть правою кнопкою по клітинці для кола). Утримуйте клавіші-модифікатори для різних кольорів: Shift для {{label:Settings.Drawing.Red}}, Alt для {{label:Settings.Drawing.Blue}}, Shift+Alt для {{label:Settings.Drawing.Yellow}}, Ctrl (Cmd на macOS) для {{label:Settings.Drawing.Orange}} і Ctrl+Alt (Cmd+Alt на macOS) для {{label:Settings.Drawing.Cyan}}. Повний список модифікаторів малювання дивіться у [[settings-category:keybinds]].

Вкладка {{label:Board.Tabs.Info}} показує заголовки партії, FEN, текст PGN і статистику дерева варіантів, а також дає змогу перемикатися між партіями в багатопартійному файлі PGN.

Щоб упорядкувати області на дошці аналізу, перетягніть вкладку панелі ({{label:Board.Tabs.Analysis}}, {{label:Board.Analysis.Report}}, {{label:Board.Tabs.Database}}, {{label:Board.Tabs.Annotate}}, {{label:Board.Tabs.Coach}} або {{label:Board.Tabs.Info}}) чи ручку із шести крапок на картці рушія чи скористайтеся ручками переміщення на панелі вкладок, у заголовку нотації або в заголовку області панелі, щоб розмістити області поруч, зверху чи знизу від іншої області з попереднім переглядом або з клавіатури. Щоб розташувати панель над двома областями (наприклад, {{label:Board.Tabs.Database}} над нотацією та вкладками), спершу помістіть панель над однією з них, а потім перемістіть іншу поруч. Натисніть {{label:Board.Area.ReturnToTabs}} (або {{label:Board.Area.ReturnToEngines}} для вікна рушія) чи перетягніть область назад на список вкладок, щоб повернути її.

Вкладки репертуару, партій і підготовки до суперника зберігають кожна свій власний активний макет. Включено три стандартні макети ({{label:Board.Layout.Preset.Repertoire}}, {{label:Board.Layout.Preset.GameReview}} та {{label:Board.Layout.Preset.Preparation}}), а також ви можете зберігати власні макети, перемикатися між ними або перейменовувати й видаляти збережені макети через {{label:Board.Action.More}} ({{label:Board.Layout.SaveAs}} і {{label:Board.Layout.Manage}}) або через {{label:Menu.View}} ({{label:Board.Layout.SaveAs}} і {{label:Board.Layout.LayoutsMenu}}). Скористайтеся [[setting:board-layout]] ({{label:Settings.BoardLayout.Reset}}), щоб відновити стандартні макети для всіх трьох типів вкладок, зберігши ваші власні макети.

Щоб сховати вкладки, наприклад коли кожна панель, якою ви користуєтеся, показана як окрема область, натисніть {{label:Board.Area.HideTabs}} під маркером у кінці панелі вкладок; сусідні області займуть їхнє місце. Вкладки зберігають положення й розмір: поверніть їх кнопкою {{label:Board.Arrange.ShowTabs}}, що з’являється в заголовку нотації, поки вкладки сховані, клавіатурним скороченням вкладки або створенням звіту. Панель, повернута при схованих вкладках, потрапляє до схованих вкладок. Поки вкладки сховані, команда {{label:Board.Arrange.ShowTabs}} є також у {{label:Board.Action.More}} і в меню {{label:Menu.View}}.
