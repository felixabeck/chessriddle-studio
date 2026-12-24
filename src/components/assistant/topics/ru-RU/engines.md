---
id: engines
title: Шахматные движки и панель анализа
summary: Установка и добавление локальных и облачных движков, настройка параметров UCI и живой анализ на доске.
source: 0063f4fe74c53406
---

Управляйте шахматными движками на странице [[page:engines]] ({{label:SideBar.Engines}}).

Чтобы добавить движок, нажмите {{label:Common.AddNew}} на странице [[page:engines]], чтобы открыть окно {{label:Engines.Add.Title}}:
- {{label:Common.Download}}: установить готовый движок (например, Stockfish) из каталога с помощью {{label:Common.Install}}. Maia играет как человек с выбранным вами рейтингом. Leela Chess Zero предлагается для Windows и требует видеокарту NVIDIA.
- {{label:Engines.Add.Cloud}}: добавить онлайн-движки анализа (ChessDB или Lichess Cloud) с помощью {{label:Common.Add}}.
- {{label:Engines.Add.FromFile}}: подключить исполняемый файл UCI-движка, уже находящийся на вашем компьютере.

Выберите любой движок на странице [[page:engines]], чтобы настроить его. Для локальных движков можно изменить общие сведения, задать параметры UCI по умолчанию (например, Threads, Hash и MultiPV), подключить файлы ресурсов, такие как таблицы эндшпилей Syzygy, нажать {{label:Engines.Settings.Reset}} для возврата значений по умолчанию, {{label:Common.Duplicate}} для копирования конфигурации или {{label:Common.Remove}} для удаления. Для облачных движков можно изменить название и {{label:Engines.Settings.NumOfLines}}. Для каждого движка в поле {{label:Settings.Drawing.Color}} можно выбрать цвет его карточки и стрелок на доске, а щёлкнув по его изображению, выбрать другое.

Чтобы использовать более новую версию движка или если его программный файл перемещён или заменён, нажмите {{label:Engines.Upgrade.Title}}: выберите версию из каталога или нажмите {{label:Engines.Program.ChooseFile}}. Движок сохраняет все настройки, которые поддерживает новая программа, а также цвет и изображение.

На доске анализа откройте вкладку {{label:Board.Tabs.Analysis}}:
- Нажмите {{label:Board.Analysis.SelectEngines}}, чтобы выбрать, какие установленные движки загрузить в панель, или {{label:Board.Analysis.ManageEngines}}, чтобы перейти на [[page:engines]].
- Нажмите {{label:Board.Analysis.EnableEngine}} или {{label:Board.Analysis.DisableEngine}} на карточке движка для запуска или паузы анализа, либо используйте {{label:Board.Analysis.EnableAllEngines}} в нижней строке.
- При первом открытии доска сама запускает движки согласно [[setting:engine-start]]: по умолчанию те, которые вы последними запустили вручную.
- Нажмите {{label:Board.Analysis.CheckThreat}} (или сочетание клавиш {{label:Settings.Keybinds.Actions.TOGGLE_THREAT_MODE}}), чтобы проанализировать угрозу соперника.
- Выберите от 1 до 5 линий на карточке или нажмите {{label:Board.Analysis.EngineSettings}}, чтобы задать настройки текущей вкладки, например лимит поиска и параметры UCI.
- Перетащите карточку движка за ручку из шести точек ({{label:Board.Analysis.ReorderEngine}}), чтобы изменить порядок или вынести её на доску отдельным окном, либо нажмите на ручку для перемещения с клавиатуры. Нажмите {{label:Board.Area.ReturnToEngines}} или перетащите окно обратно на список вкладок (или заголовок {{label:Board.Tabs.Analysis}}), чтобы вернуть его. Нажмите на название движка в его окне, чтобы поставить на то же место другой свой движок.
- Если движок дал сбой, нажмите {{label:Board.Analysis.Logs}} рядом с {{label:Board.Analysis.RetryEngine}}, чтобы посмотреть его обмен по UCI. У работающего движка та же кнопка находится в {{label:Board.Analysis.EngineSettings}} на его карточке.

Управляйте стрелками движка на доске в настройке [[setting:arrows]] ({{label:Settings.Arrows}}). Локальные движки хранятся в папке, указанной в [[setting:engines-directory]].
