---
id: online-accounts
title: Онлайн-облікові записи та підготовка до суперника
summary: Додавання облікових записів Lichess і Chess.com, завантаження ваших партій і прив’язка онлайн-акаунтів до гравців бази для вивчення дебютів суперника.
source: c1c1f3821a5679bc
---

Керуйте своїми обліковими записами Lichess і Chess.com на сторінці [[page:accounts]] ({{label:SideBar.Accounts}}).

Щоб додати обліковий запис:
1. Натисніть {{label:Home.Accounts.Add}} на сторінці [[page:accounts]].
2. За бажанням введіть або виберіть {{label:Home.Accounts.PlayerName}}, щоб згрупувати кілька облікових записів в один профіль гравця.
3. Виберіть Lichess або Chess.com у полі {{label:Home.Accounts.Website}} та введіть {{label:Home.Accounts.Username}}.
4. Для Lichess за бажанням позначте {{label:Home.Accounts.LoginWithBrowser}}, щоб увійти через OAuth. Вхід відкриває швидше завантаження партій і доступ до онлайн-оглядачів дебютів Lichess на дошці аналізу.
5. Натисніть {{label:Common.Add}}.

На картці кожного облікового запису на сторінці [[page:accounts]]:
- Натисніть {{label:Home.Accounts.UpdateStats}}, щоб оновити свої рейтинги та статистику.
- Натисніть кнопку завантаження, щоб завантажити свої партії в локальну базу даних (повторні завантаження отримують лише нові партії з часу останнього завантаження).
- Після першого завантаження Studio сама отримує ваші нові партії: під час запуску, коли ви повертаєтеся до її вікна, і кожні пів години, поки вона відкрита.
- У Linux і macOS завантажені партії зберігаються у файлі PGN, який перше завантаження створює в теці {{label:Library.Folders.OnlineGames}} на сторінці [[page:library]].
- Натисніть {{label:Home.Accounts.RemoveAccount}}, щоб видалити обліковий запис.
- Після завантаження партій праворуч на сторінці [[page:accounts]] відображається ваша особиста статистика ({{label:Home.Personal.Overview}}, {{label:Home.Personal.Ratings}} та {{label:Home.Personal.Openings}}).

Щоб вивчити онлайн-дебюти суперника з бази даних:
1. Відкрийте базу даних у [[page:library]] та перейдіть на вкладку {{label:Databases.Card.Players}}.
2. Виберіть гравця, щоб відкрити його картку.
3. Натисніть {{label:Databases.Opponent.AddShort}} поруч з іменем гравця, щоб прив’язати одне або кілька імен користувачів Lichess чи Chess.com до цього гравця.
4. Натисніть {{label:Databases.Opponent.Manage}}, щоб відфільтрувати за {{label:Databases.OpeningTree.Since}} і {{label:Databases.Opponent.TimeControls}}, або виконати {{label:Databases.Opponent.RemoveGames}} чи {{label:Databases.Opponent.Unlink}}.
5. Натисніть {{label:Databases.Opponent.Download}} (або {{label:Databases.Opponent.Update}}), щоб завантажити його онлайн-партії.
6. Натисніть {{label:Databases.OpeningTree.Prepare}} на вкладках картки гравця ({{label:Home.Personal.Preparation}} або {{label:Home.Personal.Openings}}), щоб відкрити дошку аналізу із закріпленими партіями суперника в оглядачі; відкрийте спершу {{label:Home.Personal.Openings}}, щоб переглянути його дерево очних та онлайн-дебютів, відфільтрувати за кольором і періодом {{label:Databases.OpeningTree.Since}} та вибрати певний варіант.
