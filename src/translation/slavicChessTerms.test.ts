import { expect, test } from "vitest";
import beBYCatalogue from "@/translation/be-BY.json";
import plPLCatalogue from "@/translation/pl-PL.json";
import ruRUCatalogue from "@/translation/ru-RU.json";
import ukUACatalogue from "@/translation/uk-UA.json";

const ru = ruRUCatalogue.translation;
const be = beBYCatalogue.translation;
const uk = ukUACatalogue.translation;
const pl = plPLCatalogue.translation;

test("wrong-meaning and wrong-term keys in Slavic catalogues keep their corrected values", () => {
    // ru-RU
    expect(ru["Home.Card.AnalysisBoard.Title"]).toBe("Доска анализа");
    expect(ru["Board.Practice.Rating"]).toBe("Оценка");
    expect(ru["Errors.InvalidTurn"]).toBe("Неверно указана очередь хода");
    expect(ru["Errors.OppositeCheck"]).toBe("Сторона, не имеющая хода, находится под шахом");
    expect(ru["Settings.AutoPromition"]).toBe("Автопревращение");
    expect(ru["Settings.AutoPromition.Desc"]).toContain("превращать в ферзя");

    // be-BY
    expect(be["Home.Card.AnalysisBoard.Title"]).toBe("Дошка аналізу");
    expect(be["Board.Practice.Rating"]).toBe("Ацэнка");
    expect(be["Errors.InvalidTurn"]).toBe("Няправільна пазначана чарга ходу");
    expect(be["Errors.OppositeCheck"]).toBe("Бок, які не мае ходу, знаходзіцца пад шахам");
    expect(be["Settings.AutoPromition"]).toBe("Аўтаматычнае ператварэнне");
    expect(be["Settings.AutoPromition.Desc"]).toContain("ператвараць у ферзя");
    expect(be["Settings.AutoPromition.Desc"]).not.toMatch(/павышаць|каралев/i);

    // uk-UA
    expect(uk["Board.Practice.Rating"]).toBe("Оцінка");
    expect(uk["Errors.InvalidTurn"]).toBe("Неправильно вказано чергу ходу");
    expect(uk["Settings.AutoPromition"]).toBe("Автоматичне перетворення");

    // pl-PL
    expect(pl["Home.Card.AnalysisBoard.Title"]).toBe("Szachownica analizy");
    expect(pl["Menu.File.NewAnalysisBoard"]).toBe("Nowa szachownica analizy");
    expect(pl["Board.Practice.Rating"]).toBe("Ocena");
    expect(pl["Board.Database.AverageRating"]).toBe("Średni ranking");
    expect(pl["Board.Practice.Due"]).toBe("Do powtórki");
    expect(pl["Errors.InvalidTurn"]).toBe("Nieprawidłowo podano stronę na posunięciu");
    expect(pl["Common.Stalemate"]).toBe("Pat");
    expect(pl["Endgames.Secured.Stalemate"]).toBe("Pat.");
});

interface GameWordCheck {
    locale: string;
    catalogue: Record<string, string>;
    suspectTerm: RegExp;
    legitimateUses: Record<string, string>;
}

// Whole-word inflected forms of the generic word for a game (игр-, гульн-, гр-/ігр-/ігор, gr-/gier)
// bounded by Unicode letters so verbs, adjectives, and compounds are excluded.
// Legitimate allowlist entries are strictly texts about playing itself (playing style/strength/phase,
// time control, the Play training area, or Polish verb "gra").
const gameWordChecks: GameWordCheck[] = [
    {
        locale: "ru-RU",
        catalogue: ru,
        suspectTerm: /(?<!\p{L})игр(?:а|ы|е|у|ой|ою|ам|ами|ах)?(?!\p{L})/iu,
        legitimateUses: {
            "Board.Opponent.Strength": "Сила игры",
            "Coach.Notebook.KindDescription.Principle":
                "Правило, которого вы придерживаетесь в игре; держите несколько в фокусе и оценивайте их в каждой заметке к партии.",
            "Coach.Profile.Field.Style": "Стиль игры",
            "Coach.Training.Setup.TemplateHint":
                "Шаблон делит ваши часы поровну между расчётом, изучением, игрой и работой над ошибками. Он ничего о вас не знает; измените что угодно перед сохранением. При более низком рейтинге обычно больше даёт тактика, а с ростом рейтинга важнее становится дебютная подготовка.",
            "Coach.Training.Suggestion.Area.Play": "Игра",
            "Coach.Training.Suggestion.Note":
                "Расчёт: Насколько хорошо я думаю? Упражнения на тактику, расчёт, визуализацию и оценку.\nИзучение: Что я знаю и понимаю? Дебюты, миттельшпиль, эндшпиль, партии мастеров, книги и курсы.\nИгра: Насколько хорошо я это применяю? Тренировочные партии с целью и турниры.\nРабота над ошибками: Чему меня учат мои партии? Анализ моих партий, повторяющиеся ошибки, оценка тренировок.\nРавные доли — это лишь нейтральная отправная точка. Они действуют на протяжении нескольких недель, а не каждую неделю, и пропущенное занятие не нужно навёрстывать.",
            "Engines.Options.Ponder.Description":
                "Движок продолжает думать, ожидая твоего хода. Влияет только на игру.",
            "Engines.Options.SkillLevel.Description":
                "Намеренно ослабляет движок (0 = самый слабый, 20 = полная сила). Влияет только на игру против тебя.",
            "Engines.Options.SkillLevel.Label": "Уровень игры",
            "Engines.Options.UCI_Elo.Description":
                "Сила игры, к которой стремится движок при включённом ограничении.",
            "Engines.Options.UCI_LimitStrength.Description":
                "Движок играет на заданном тобой целевом уровне Elo. Влияет только на игру против тебя.",
            "GoMode.Help.Opponent.Depth":
                "Сколько полуходов вперёд движок просматривает перед каждым ходом. Меньшая глубина делает его игру слабее.",
            "GoMode.Help.Opponent.Nodes":
                "Сколько позиций движок изучает перед каждым ходом. Меньше узлов делает его игру слабее.",
            "PersonalCoach.Notice.EveryQuestion.Profile":
                "Ваш профиль вашими словами: стиль игры, сильные стороны, слабые стороны, распределение времени, психология и всё остальное, что вы написали, а также сохранён ли ваш шахматный путь, его длина и когда он менялся последний раз",
            "Settings.AutoPromition.Desc":
                "На досках анализа и игры сразу превращать в ферзя. Удерживайте Ctrl во время хода, чтобы выбрать фигуру. Другие доски всегда спрашивают.",
            "Training.Settings.Categories.Phases": "Фаза игры",
        },
    },
    {
        locale: "be-BY",
        catalogue: be,
        suspectTerm: /(?<!\p{L})гульн(?:я|і|ю|ёй|ёю|яў|ям|ямі|ях|ей)(?!\p{L})/iu,
        legitimateUses: {
            "Board.Opponent.Strength": "Сіла гульні",
            "Coach.Notebook.KindDescription.Principle":
                "Правіла, якога вы трымаецеся ў гульні; трымайце некалькі ў фокусе і ацэньвайце іх у кожнай нататцы да партыі.",
            "Coach.Profile.Field.Style": "Стыль гульні",
            "Coach.Training.Setup.TemplateHint":
                "Шаблон дзеліць вашы гадзіны пароўну паміж разлікам, вывучэннем, гульнёй і працай над памылкамі. Ён нічога пра вас не ведае; змяніце што заўгодна перад захаваннем. Пры ніжэйшым рэйтынгу звычайна больш дае тактыка, а з ростам рэйтынгу важнейшай становіцца дэбютная падрыхтоўка.",
            "Coach.Training.Suggestion.Area.Play": "Гульня",
            "Coach.Training.Suggestion.Note":
                "Разлік: Наколькі добра я думаю? Практыкаванні на тактыку, разлік, візуалізацыю і ацэнку.\nВывучэнне: Што я ведаю і разумею? Дэбюты, мітэльшпіль, эндшпіль, партыі майстроў, кнігі і курсы.\nГульня: Наколькі добра я гэта ўжываю? Трэніровачныя партыі з мэтай і турніры.\nПраца над памылкамі: Чаму мяне вучаць мае партыі? Аналіз маіх партый, паўторныя памылкі, ацэнка трэніровак.\nРоўныя долі — гэта толькі нейтральная адпраўная кропка. Яны дзейнічаюць на працягу некалькіх тыдняў, а не кожны тыдзень, і прапушчаны занятак не трэба наганяць.",
            "Engines.Options.Ponder.Description":
                "Рухавік працягвае думаць, чакаючы твайго ходу. Уплывае толькі на гульню.",
            "Engines.Options.SkillLevel.Description":
                "Наўмысна аслабляе рухавік (0 = найслабейшы, 20 = поўная сіла). Уплывае толькі на гульню супраць цябе.",
            "Engines.Options.SkillLevel.Label": "Узровень гульні",
            "Engines.Options.UCI_Elo.Description":
                "Сіла гульні, да якой імкнецца рухавік пры ўключаным абмежаванні.",
            "Engines.Options.UCI_LimitStrength.Description":
                "Рухавік гуляе на зададзеным табой мэтавым узроўні Elo. Уплывае толькі на гульню супраць цябе.",
            "GoMode.Help.Opponent.Depth":
                "Колькі паўхадоў наперад рухавік праглядае перад кожным ходам. Меншая глыбіня робіць яго гульню слабейшай.",
            "GoMode.Help.Opponent.Nodes":
                "Колькі пазіцый рухавік даследуе перад кожным ходам. Менш вузлоў робіць яго гульню слабейшай.",
            "PersonalCoach.Notice.EveryQuestion.Profile":
                "Ваш профіль вашымі словамі: стыль гульні, моцныя бакі, слабыя бакі, размеркаванне часу, псіхалогія і ўсё іншае, што вы напісалі, а таксама ці захаваны ваш шахматны шлях, яго даўжыня і калі ён апошні раз мяняўся",
            "Settings.AutoPromition.Desc":
                "На дошках аналізу і гульні адразу ператвараць у ферзя. Трымайце Ctrl падчас хода, каб выбраць фігуру. Іншыя дошкі заўсёды пытаюцца.",
            "Training.Settings.Categories.Phases": "Стадыя гульні",
        },
    },
    {
        locale: "uk-UA",
        catalogue: uk,
        suspectTerm: /(?<!\p{L})(?:гр(?:а|и|і|у|ою|ам|ами|ах)|ігр(?:и|ам|ами|ах)?|ігор)(?!\p{L})/iu,
        legitimateUses: {
            "Board.Opponent.Strength": "Сила гри",
            "Coach.Notebook.KindDescription.Principle":
                "Правило, якого ви дотримуєтеся в грі; тримайте кілька у фокусі й оцінюйте їх у кожній нотатці до партії.",
            "Coach.Profile.Field.Style": "Стиль гри",
            "Coach.Training.Setup.TemplateHint":
                "Шаблон ділить ваші години порівну між розрахунком, вивченням, грою та роботою над помилками. Він нічого про вас не знає; змініть що завгодно перед збереженням. За нижчого рейтингу зазвичай більше дає тактика, а зі зростанням рейтингу важливішою стає дебютна підготовка.",
            "Coach.Training.Suggestion.Area.Play": "Гра",
            "Coach.Training.Suggestion.Note":
                "Розрахунок: Наскільки добре я думаю? Вправи на тактику, розрахунок, візуалізацію та оцінку.\nВивчення: Що я знаю й розумію? Дебюти, мітельшпіль, ендшпіль, партії майстрів, книжки та курси.\nГра: Наскільки добре я це застосовую? Тренувальні партії з метою і турніри.\nРобота над помилками: Чого мене вчать мої партії? Аналіз моїх партій, повторювані помилки, оцінка тренувань.\nРівні частки — це лише нейтральна відправна точка. Вони діють протягом кількох тижнів, а не щотижня, і пропущене заняття не треба надолужувати.",
            "Engines.Options.Ponder.Description":
                "Рушій продовжує думати, очікуючи твого ходу. Впливає лише на гру.",
            "Engines.Options.SkillLevel.Description":
                "Навмисно послаблює рушій (0 = найслабший, 20 = повна сила). Впливає лише на гру проти тебе.",
            "Engines.Options.SkillLevel.Label": "Рівень гри",
            "Engines.Options.UCI_Elo.Description":
                "Сила гри, до якої прагне рушій за ввімкненого обмеження.",
            "Engines.Options.UCI_LimitStrength.Description":
                "Рушій грає на встановленому тобою цільовому рівні Elo. Впливає лише на гру проти тебе.",
            "GoMode.Help.Opponent.Depth":
                "Скільки півходів уперед рушій переглядає перед кожним ходом. Менша глибина робить його гру слабшою.",
            "GoMode.Help.Opponent.Nodes":
                "Скільки позицій рушій досліджує перед кожним ходом. Менше вузлів робить його гру слабшою.",
            "PersonalCoach.Notice.EveryQuestion.Profile":
                "Ваш профіль вашими словами: стиль гри, сильні сторони, слабкі сторони, розподіл часу, психологія і все інше, що ви написали, а також чи збережено ваш шаховий шлях, яка його довжина і коли він востаннє змінювався",
            "Settings.AutoPromition.Desc":
                "На дошках аналізу та гри одразу перетворювати на ферзя. Утримуйте Ctrl під час ходу, щоб вибрати фігуру. Інші дошки завжди запитують.",
            "Training.Settings.Categories.Phases": "Стадія гри",
        },
    },
    {
        locale: "pl-PL",
        catalogue: pl,
        suspectTerm: /(?<!\p{L})(?:gr(?:a|y|ę|ą|ze|ach|ami|om)?|gier)(?!\p{L})/iu,
        legitimateUses: {
            "Board.Analysis.Middlegame": "Gra środkowa",
            "Board.Database.Local.PlaysAs": "Gra kolorem",
            "Board.Database.TimeClasses": "Tempo gry",
            "Board.Opponent.Strength": "Siła gry",
            "Coach.Insights.PhaseMiddlegame": "Gra środkowa",
            "Coach.Notebook.KindDescription.Principle":
                "Zasada, której trzymasz się w grze; kilka ustaw w priorytecie i oceniaj je w każdej notatce z partii.",
            "Coach.Notebook.Tally.NoneForTimeClass":
                "Nie ma jeszcze notatek z partii w tym tempie gry.",
            "Coach.Profile.Field.Style": "Styl gry",
            "Coach.Training.Setup.TemplateHint":
                "Szablon dzieli Twoje godziny po równo na Liczenie, Naukę, Grę i Poprawę. Nic o Tobie nie wie; zmień, co chcesz, przed zapisem. Przy niższym rankingu zwykle więcej daje taktyka, a wraz ze wzrostem rankingu rośnie znaczenie przygotowania debiutowego.",
            "Coach.Training.Suggestion.Area.Play": "Gra",
            "Coach.Training.Suggestion.Note":
                "Liczenie: Jak dobrze potrafię myśleć? Ćwiczenia z taktyki, liczenia wariantów, wizualizacji i oceny.\nNauka: Co wiem i rozumiem? Debiuty, gra środkowa, końcówki, partie mistrzów, książki i kursy.\nGra: Jak dobrze potrafię to zastosować? Partie treningowe z celem i turnieje.\nPoprawa: Czego mogę się nauczyć z moich partii? Analiza moich partii, powtarzające się błędy, ocena treningu.\nRówne udziały to tylko neutralny punkt wyjścia. Obowiązują w ciągu kilku tygodni, nie w każdym tygodniu, a opuszczonej sesji nie nadrabiam.",
            "Coach.YourGames.UnmatchedSuggestion": "W większości z nich gra {{name}}.",
            "Databases.OpeningTree.AccountBlackHint": "Partie, w których {{name}} gra czarnymi.",
            "Databases.OpeningTree.AccountWhiteHint": "Partie, w których {{name}} gra białymi.",
            "Databases.OpeningTree.BlackHint":
                "Partie, w których {{name}} gra czarnymi. Przygotowujesz się do gry białymi.",
            "Databases.OpeningTree.PlayerPlays": "{{name}} gra:",
            "Databases.OpeningTree.WhiteHint":
                "Partie, w których {{name}} gra białymi. Przygotowujesz się do gry czarnymi.",
            "Endgames.Intro":
                "Wybierz końcówkę, swoją rolę i kolor, a potem zacznij pozycję. Studio gra drugą stroną i sprawdza każdy ruch w tablicach końcówek.",
            "Engines.Catalog.Note.HumanLike":
                "Gra jak człowiek o wybranym przez ciebie rankingu, od 600 do 2600 w skali Lichess.",
            "Engines.Options.Ponder.Description":
                "Silnik nadal analizuje, czekając na twój ruch. Ma znaczenie tylko podczas gry.",
            "Engines.Options.SkillLevel.Description":
                "Celowo osłabia silnik (0 = najsłabszy, 20 = pełna siła). Ma znaczenie tylko podczas gry przeciwko tobie.",
            "Engines.Options.SkillLevel.Label": "Poziom gry",
            "Engines.Options.SyzygyPath.Description":
                "Foldery z tablicami Syzygy. Dzięki nim silnik gra bezbłędnie końcówki z małą liczbą bierek.",
            "Engines.Options.Temperature.Description":
                "Jak bardzo ruchy silnika różnią się między partiami. Przy 0 zawsze gra swój pierwszy wybór.",
            "Engines.Options.UCI_Elo.AlwaysDescription": "Ranking, na którym gra silnik.",
            "Engines.Options.UCI_Elo.Description":
                "Siła gry, do której dąży silnik przy włączonym ograniczeniu.",
            "Engines.Options.UCI_LimitStrength.Description":
                "Silnik gra na ustawionym przez ciebie docelowym poziomie Elo. Ma znaczenie tylko podczas gry przeciwko tobie.",
            "GoMode.Help.Opponent.Depth":
                "Ile półruchów naprzód silnik patrzy przed każdym ruchem. Mniejsza głębokość sprawia, że gra słabiej.",
            "GoMode.Help.Opponent.Nodes":
                "Ile pozycji silnik bada przed każdym ruchem. Mniej węzłów sprawia, że gra słabiej.",
            "Home.Prepare.PlaysBlack": "Gra czarnymi",
            "Home.Prepare.PlaysWhite": "Gra białymi",
            "LessonTraining.DifferentMove": "Twoja lekcja gra inny ruch niż {{move}}.",
            "PersonalCoach.Notice.EveryQuestion.Profile":
                "Twój profil Twoimi słowami: styl gry, mocne strony, słabe strony, gospodarowanie czasem, strona mentalna i wszystko inne, co napisałeś, oraz czy zapisałeś historię szachową, jaka jest długa i kiedy ostatnio się zmieniła",
            "Settings.AutoPromition.Desc":
                "Na szachownicach analizy i gry od razu promuj na hetmana. Przytrzymaj Ctrl podczas ruchu, aby wybrać figurę. Inne szachownice zawsze pytają.",
            "Training.Motif.middlegame": "Gra środkowa",
            "Training.MotifDescription.middlegame": "Zagadka z gry środkowej",
            "Training.Settings.Categories.Phases": "Faza gry",
        },
    },
];

test.each(gameWordChecks)(
    "$locale catalogue uses the chess term for a game instead of the generic word",
    ({ catalogue, suspectTerm, legitimateUses }) => {
        for (const [key, expected] of Object.entries(legitimateUses)) {
            expect(catalogue[key]).toBe(expected);
            // Reject stale allowlist entries that no longer match the generic-word scan.
            expect(suspectTerm.test(expected)).toBe(true);
        }

        const offenders = Object.entries(catalogue).filter(
            ([key, value]) => suspectTerm.test(value) && legitimateUses[key] !== value,
        );
        expect(offenders).toEqual([]);
    },
);
