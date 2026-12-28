---
id: online-accounts
title: Онлайн-аккаунты и подготовка к сопернику
summary: Добавление аккаунтов Lichess и Chess.com, загрузка ваших партий и привязка онлайн-аккаунтов к игрокам базы для изучения дебютов соперника.
source: c1c1f3821a5679bc
---

Управляйте аккаунтами Lichess и Chess.com на странице [[page:accounts]] ({{label:SideBar.Accounts}}).

Чтобы добавить аккаунт:
1. Нажмите {{label:Home.Accounts.Add}} на странице [[page:accounts]].
2. При необходимости введите или выберите {{label:Home.Accounts.PlayerName}}, чтобы объединить несколько аккаунтов под одним профилем игрока.
3. Выберите Lichess или Chess.com в поле {{label:Home.Accounts.Website}} и введите {{label:Home.Accounts.Username}}.
4. Для Lichess при желании отметьте {{label:Home.Accounts.LoginWithBrowser}}, чтобы войти через OAuth. Авторизация открывает более быструю загрузку партий и доступ к онлайн-обозревателям дебютов Lichess на доске анализа.
5. Нажмите {{label:Common.Add}}.

На карточке каждого аккаунта на странице [[page:accounts]]:
- Нажмите {{label:Home.Accounts.UpdateStats}}, чтобы обновить рейтинги и статистику.
- Нажмите кнопку загрузки, чтобы скачать ваши партии в локальную базу данных (при повторной загрузке скачиваются только новые партии с момента последней загрузки).
- После первой загрузки Studio сама получает ваши новые партии: при запуске, когда вы возвращаетесь к её окну, и каждые полчаса, пока она открыта.
- В Linux и macOS скачанные партии хранятся в файле PGN, который первая загрузка создаёт в папке {{label:Library.Folders.OnlineGames}} на странице [[page:library]].
- Нажмите {{label:Home.Accounts.RemoveAccount}}, чтобы удалить аккаунт.
- После загрузки партий в правой части страницы [[page:accounts]] отображается ваша личная статистика ({{label:Home.Personal.Overview}}, {{label:Home.Personal.Ratings}} и {{label:Home.Personal.Openings}}).

Чтобы изучить онлайн-дебюты соперника на основе базы данных:
1. Откройте базу данных в [[page:library]] и перейдите на вкладку {{label:Databases.Card.Players}}.
2. Выберите игрока, чтобы открыть его карточку.
3. Нажмите {{label:Databases.Opponent.AddShort}} рядом с именем игрока, чтобы привязать к этому игроку один или несколько никнеймов Lichess или Chess.com.
4. Нажмите {{label:Databases.Opponent.Manage}}, чтобы задать фильтры {{label:Databases.OpeningTree.Since}} и {{label:Databases.Opponent.TimeControls}}, либо выбрать {{label:Databases.Opponent.RemoveGames}} или {{label:Databases.Opponent.Unlink}}.
5. Нажмите {{label:Databases.Opponent.Download}} (или {{label:Databases.Opponent.Update}}), чтобы загрузить его онлайн-партии.
6. Нажмите {{label:Databases.OpeningTree.Prepare}} на вкладках карточки игрока ({{label:Home.Personal.Preparation}} или {{label:Home.Personal.Openings}}), чтобы открыть доску анализа с закреплёнными партиями соперника в обозревателе; откройте сначала {{label:Home.Personal.Openings}}, чтобы просмотреть дерево очных и онлайн-дебютов, отфильтровать по цвету и периоду {{label:Databases.OpeningTree.Since}} и выбрать конкретный вариант.
