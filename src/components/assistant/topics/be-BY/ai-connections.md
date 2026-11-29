---
id: ai-connections
title: Coach і падключэнні ШІ
summary: Падключыце правайдэра ШІ або лакальную мадэль, каб выкарыстоўваць Coach на дошцы аналізу і Assistant.
source: e3cd2c920609bcfa
---

Падключэнні ШІ забяспечваюць працу як Coach (на дошцы аналізу), так і Assistant. Кіруйце сваімі падключэннямі ў [[settings-category:coach]] ({{label:Settings.AI}}).

Каб дадаць падключэнне, выберыце адзін з варыянтаў у [[settings-category:coach]]:
- {{label:Settings.Coach.SignIn.ChatGpt}}: увайдзіце з дапамогай уліковага запісу ChatGPT у браўзеры.
- {{label:Settings.Coach.SignIn.Grok}}: увайдзіце ў Grok з дапамогай кода прылады (неафіцыйна).
- {{label:Settings.Coach.Connections.Add}}: увядзіце базавы адрас, сумяшчальны з OpenAI, і па жаданні ключ API. Даступныя прадусталяваныя налады для OpenAI, Google Gemini, DeepSeek, Qwen, OpenRouter, Ollama і LM Studio.

Ключы і даныя ўваходу захоўваюцца ў сістэмным сховішчы ключоў вашага камп’ютара. Як толькі захавана хаця б адно падключэнне, Assistant з’яўляецца ў меню {{label:Menu.Help}} ({{label:Menu.Help.Assistant}}) і ў радку навігацыі ({{label:Navigation.Assistant}}).

Выберыце падключэнне, мадэль і ўзровень разважанняў у [[setting:coach-model]] ({{label:Settings.Coach.Model}}). І Coach, і Assistant адказваюць з гэтым адзіным выбарам. Кнопка мадэлі побач з {{label:Coach.Send}} на любой з панэляў паказвае, якая мадэль адказвае, і змяняе гэты ж выбар; побач знаходзіцца {{label:Coach.NewConversation}}.

Націсніце {{label:Settings.Coach.Connection.Check}} на падключэнні, каб праверыць яго і паказаць спіс даступных мадэляў, або {{label:Settings.Coach.Connection.Remove}}, каб выдаліць яго.

Каб карыстацца Coach на дошцы аналізу:
- Адкрыйце ўкладку {{label:Board.Tabs.Coach}} (або націсніце спалучэнне клавіш {{label:Settings.Keybinds.Actions.COACH_TAB}}).
- Для праверкі варыянтаў аналізу Coach патрэбны лакальны шахматны рухавік. Выберыце, які рухавік ён выкарыстоўвае, у [[setting:coach-engine]] ({{label:Settings.Coach.Engine}}) або ўсталюйце рухавік на старонцы [[page:engines]] ({{label:SideBar.Engines}}).
- Задавайце пытанні пра бягучую пазіцыю. Перад першым паведамленнем праз падключэнне Studio пакажа паведамленне са спісам дадзеных, якія адпраўляюцца (пазіцыя, PGN бягучай партыі, аналіз рухавіка, статыстыка хадоў з даведачнай базы дадзеных, калі яна выбрана, і адпаведныя лініі рэпертуару).
- На лініі хадоў у адказах Coach можна навесці курсор або націснуць, каб праглядзець іх на міні-дошцы без змены партыі. Націсніце {{label:Coach.InsertLine}} побач з лініяй, каб уставіць яе як варыяцыю.

Каб карыстацца асабістым Coach:
- Ваш асабісты Coach ведае ваш план трэніровак, нататнік, журнал і агляды трэніровак, а таксама прааналізаваныя партыі і размаўляе з вамі пра трэніроўкі, партыі і прагрэс.
- Уключайце яго для кожнага падключэння ШІ кнопкай {{label:PersonalCoach.TurnOn}} на картцы знаёмства на [[page:personal-coach]] ({{label:PersonalCoach.Intro.Title}}) або ў рэжыме {{label:PersonalCoach.Title}} бакавой панэлі. Выключайце для кожнага падключэння ў [[settings-category:coach]] ({{label:Settings.AI}}) → [[setting:coach-personal]] ({{label:Settings.Coach.PersonalCoach}}).
- Перад уключэннем Studio паказвае паведамленне са спісам таго, што кожнае пытанне адпраўляе правайдэру гэтага падключэння: ваша пытанне і бягучую размову; нататкі Coach; ваш план трэніровак; вашы прынцыпы ў фокусе; журнал і агляды трэніровак; запісы нататніка і нататкі да партый, да якіх звяртаецца Coach; зводку прааналізаваных партый з датамі, вынікамі і імёнамі супернікаў; і тое, што паказвае адкрытая старонка. Studio паведамляе Coach пра змест адкрытай старонкі пры кожным пытанні.
- Пасля ўключэння націсніце {{label:Navigation.AskCoach}} у загалоўку, каб адкрыць бакавую панэль у рэжыме {{label:PersonalCoach.Title}} побач з любой старонкай без дошкі аналізу (пераключальнік зверху мяняе {{label:PersonalCoach.Title}} і {{label:Assistant.Title}}), або адкрыйце [[page:coach]] ({{label:SideBar.Coach}}). На дошцы аналізу {{label:Navigation.AskCoach}} адкрывае панэль {{label:Board.Tabs.Coach}} дошкі, якая адказвае пра пазіцыю.
- Coach захоўвае нататкі ў [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) на ўкладцы {{label:Coach.Notebook.Tab.CoachNotes}} з пазнакай «{{label:Coach.Notebook.Badge.WrittenByCoach}}». Націсніце {{label:Coach.Notebook.Changes.Action.Undo}} пад адказам або ў {{label:Coach.Notebook.Tab.CoachNotes}}, каб адмяніць змену.
- Планы трэніровак ён толькі прапануе, каб вы адкрылі іх праз {{label:PersonalCoach.Proposal.Review}} у [[page:coach-training]] ({{label:Coach.Section.Training}}) і захавалі самі. Размова не захоўваецца пасля закрыцця акна.
