---
id: puzzles
title: Bulmacalar ve taktik antrenmanı
summary: ChessRiddle çevrimiçi antrenmanı veya çevrimdışı bulmaca veritabanları ile taktik çözün.
source: 2d4ef8ea80d2d71b
---

Bulmaca çözmeye başlamak için [[page:new-tab]] sayfasını açın ve {{label:Home.Card.Puzzle.Title}} öğesine tıklayın.

ChessRiddle antrenmanı kullanılabilir olduğunda, bulmaca panelinin üst kısmındaki kaynak seçiciyi kullanarak {{label:Puzzle.Source.ChessRiddle}} ve {{label:Puzzle.Source.Offline}} arasında geçiş yapabilirsiniz (veya doğrudan çevrimdışı bulmacalara gitmek için {{label:Puzzle.Source.UseOffline}} düğmesine tıklayabilirsiniz). Seçici ayrıca {{label:Puzzle.Source.Lessons}} seçeneğini sunar ve ChessRiddle antrenmanı kullanılamadığında da görünür.

**{{label:Puzzle.Source.ChessRiddle}}** için bağlı bir ChessRiddle hesabı gerekir (doğrudan bulmaca panelinden veya [[page:accounts]] sayfasından bağlayabilirsiniz):
- Mod menüsünden {{label:Training.Tactics}}, {{label:Training.Positional}}, {{label:Training.Mixed}} veya {{label:Training.Mistakes}} seçin. Pozisyonel bir bulmaca tam olarak tek hamleyle çözülür.
- {{label:Training.Mixed}} modunda önce bulmacanın taktiksel mi yoksa pozisyonel mi olduğuna karar verin. Yanlış tahmin denemeyi yanlış yapar. Ayarlardaki {{label:Training.Settings.PositionalPercentage}}, karışık bulmacaların ne kadarının pozisyonel olacağını belirler.
- Üç mod, tahtayı zihinde görmeyi çalıştırır. Gerekenler antrenman sütununun altındaki paneldedir; çözümü gönderdikten sonra orada motor görünür.
  - {{label:Training.PreMoves}}: panel son oynanan hamleleri listeler, ama tahta hâlâ onlardan önceki pozisyonu gösterir. Vardıkları pozisyonu çözün.
  - {{label:Training.Pieceless}}: tahta boştur ve panel taşları listeler. {{label:Training.ShowPieces}} onları gösterir.
  - {{label:Training.OpeningBlunder}}: {{label:Training.OpeningMoves}} listesindeki bir hamle rakibinizin hatasıydı. Onu seçin, sonra çürütmeyi girin. {{label:Training.ShowOpeningMoves}} açıkken tahta listeyi izler. Listenin üstündeki {{label:Training.Opening.All}} ile tek bir açılışı veya varyantı çalışabilirsiniz.
  - Panelin başlığındaki {{label:Training.Voice.TurnOn}} ile bir ses hamleleri veya taşları okur. `Boşluk` tuşu sesi başlatır ve duraklatır. Bir hamle girene kadar ok tuşları listede gezinir.
  - Taşları veya hamleleri göstermek ya da ipucu istemek denemeyi puansız yapar.
- {{label:Training.Evaluation.Mode}} modunda hamle yapmazsınız. Motorun değerlendirmesini tahtanın yanındaki çubukla veya paneldeki sayıyla -5 ile +5 arasında tahmin edin. Artı, Beyaz için daha iyidir. Tahmininiz gerçek değerden %40, her durumda 0,7 piyon sapabilir. {{label:Training.Settings.ShowMoves}} burada puanı etkilemez.
- {{label:Training.Conversion.Mode}} modunda açıkça daha iyi, {{label:Training.Resistance.Mode}} modunda daha kötü durumdasınız. En güçlü hamleyi bulun. İkisi de tam olarak bir hamle ister; bu hamle en iyisinden en fazla 1 piyon kötü olabilir. İkisi de konumsal puanınıza sayılır.
- Konumsal bir bulmacadan ve {{label:Training.Evaluation.Mode}}, {{label:Training.Conversion.Mode}} veya {{label:Training.Resistance.Mode}} bulmacasından sonra, chessriddle.com'da bir metin varsa {{label:Training.Explanation.Title}} çözümün neden doğru olduğunu sözle anlatır. Yanındaki hamleye tıklayarak onu tahtada görün. Taktiksel bir bulmacadan sonra açıklama yalnızca ilk hamleniz yanlışsa veya hamle girmeden {{label:Training.ShowSolution}} seçeneğini kullandıysanız görünür.
- Tahtada her iki taraf için hamleleri girin ve ardından çözümünüzü gönderin.
- Bir yapay zekâ bağlantısı varken {{label:Training.CoachFeedback}}, antrenörün geçerli serinizdeki bulmacalara bakmasını sağlar. Antrenör gönderdiğiniz her varyantı ve bir bulmacanın neden yanlış olduğunu görür. Her bulmacadan sonra ona kısa bir not yazabilirsiniz: yanlış bir bulmacadan sonra {{label:Training.Note.Title}}, çözülen bir bulmacadan sonra {{label:Training.Note.Add}}, ya da `N` tuşuna basın. Ayarlarda {{label:Training.Settings.AskNote}} açıksa, yanlış bir bulmacadan sonra devam ettiğinizde not kendiliğinden açılır; {{label:TrainingRun.Skip}} not yazmadan devam eder. Notu kaydetmek antrenörü başlatmaz. İstediğinizde antrenör de böyle bir notu yazabilir, değiştirebilir veya kaldırabilir. İstediğiniz zaman ondan bir haftalık ya da başka bir dönemdeki antrenmanınızı gözden geçirmesini isteyin: önceki dönemin yanında sonuçlarınızı, tüm notlarınızı ve çözemediğiniz bulmacaları alır. ChessRiddle hesabınız bağlıysa chessriddle.com'da, uygulamada veya başka bir bilgisayardaki Studio'da çözdüğünüz bulmacalar da buna dahildir. Puanlı düellolar da sayılır, biten arenalar ayrı gösterilir; Riddle Streak ve puansız düellolar dahil değildir. Antrenör bulmacalarınızdan birini andığında, onu bir analiz tahtasında açmak için numarasına tıklayın.
- {{label:Training.Settings.Difficulty}}, {{label:Training.Settings.Motif}}, {{label:Training.Settings.ShowSolutionLength}}, {{label:Training.Settings.ShowTimer}} ve {{label:Training.Settings.TimerMode}} seçeneklerini belirlemek için {{label:Training.Settings.Title}} düğmesine tıklayın.
- Antrenman klavye kısayollarını görüntülemek için {{label:Training.Shortcuts.Title}} düğmesine tıklayın (veya `?` tuşuna basın).

**{{label:Puzzle.Source.Offline}}**, [[setting:puzzles-directory]] konumunda saklanan yerel bulmaca veritabanlarını kullanır:
- Katalogdan bir bulmaca veritabanı indirmek için veritabanı açılır menüsünü açıp {{label:Common.AddNew}} seçeneğini seçin veya yerel bir klasör seçmek için {{label:Puzzle.ChooseLocalFolder}} düğmesine tıklayın.
- {{label:Puzzle.RatingRange}} ayarlamak, {{label:Puzzle.Theme}} ile filtrelemek ve {{label:Puzzle.Progressive}}, {{label:Puzzle.HideRating}}, {{label:Puzzle.JumpToNextPuzzleImmediately}} ile {{label:Puzzle.TrackPuzzleTime}} ayarlarını açıp kapatmak için {{label:SideBar.Settings}} (dişli simgesi) düğmesine tıklayın.
- {{label:Training.ReplyLabel}} ({{label:Training.Reply.Instant}}, {{label:Training.Reply.Normal}} veya {{label:Training.Reply.Slow}}), Studio'nun hamlenizden sonra rakibin yanıtını oynamadan önce ne kadar bekleyeceğini belirler. Oyun sonları sekmesindeki ayarla aynıdır.
- Seçili bulmaca veritabanını {{label:Puzzle.DeleteDatabase}} ile kaldırın.
- Bir yapay zekâ bağlantısıyla kişisel antrenörünüz her bulmacanın ilk sonucunu okuyabilir: oynadığınız hamleler, bir ipucu veya gösterilen çözüm ve süre.

**{{label:Puzzle.Source.Lessons}}**, defterinizdeki konumu olan dersleri kartlar gibi çalıştırır:
- Tahta yalnızca konumu ve sıranın kimde olduğunu gösterir; dersin başlığı siz gösterene kadar gizli kalır.
- Konumu iyice düşünün, sonra bir hamle oynayın. Ardından tahta, {{label:LessonTraining.Reveal}} düğmesine tıklayana kadar kilitlenir. Hamle dizisi olmayan bir ders doğrudan {{label:LessonTraining.Reveal}} adımına geçer.
- Gösterdikten sonra başlığı, notunuzu ve kayıtlı diziyi kendi hamleniz varyant olarak görürsünüz; hamlenizin dersin hamlesi olup olmadığını da görürsünüz. Tahta yeniden serbest kalır ve motor başlar.
- Kendinizi {{label:Board.Practice.Again}}, {{label:Board.Practice.Hard}}, {{label:Board.Practice.Good}} veya {{label:Board.Practice.Easy}} ile puanlayın ya da 1 ile 4 arasına basın. Bildiğiniz dersler daha seyrek gelir; {{label:Board.Practice.Again}} ile puanlanan bir ders aynı oturumda daha sonra yeniden gelir.
- Üstten {{label:LessonTraining.AllGroups}} ya da derslerinizin bir grubunu seçin.
