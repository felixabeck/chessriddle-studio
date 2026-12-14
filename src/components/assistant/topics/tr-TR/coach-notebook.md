---
id: coach-notebook
title: Antrenör: defteriniz
summary: Kendi satranç ilkelerinizi, konum derslerinizi, çalışma notlarınızı ve hata dökümü içeren oyun notlarınızı günlük yedeklemeler ve Markdown dışa aktarımıyla Studio'da tutun.
source: b9e9cc8b65565b74
---

Kendi satranç ilkelerinizi, konum derslerinizi, çalışma notlarınızı ve oyun notlarınızı tek yerde toplamak için [[page:coach]] ({{label:SideBar.Coach}}) sayfasını açın ve [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) bölümüne geçin. Defter boş başlar, bu bilgisayarda kalır ve yapay zeka bağlantısı olmadan çalışır.

Defterde sayaçlı dört sekme vardır:
- {{label:Coach.Notebook.Tab.Principles}}: uygulamak istediğiniz kurallar ve alışkanlıklar. Hedef düğmesiyle en fazla beş ilkeyi odağa alın: odaktaki bir ilkenin kartında dolu bir hedef ve {{label:Coach.Notebook.Badge.InFocus}} görünür, kart da yerinde kalır. Liste yüklendiğinde odaktaki ilkeler önce gelir. Studio yaklaşık üç ilke önerir; bir ilkeyi arşivlemek onu odaktan çıkarır. Bir ilke, kendisini puanlayan en yeni on oyun notu üzerinden «değerlendirilen M oyunun N tanesinde uyuldu» bilgisini gösterir.
- {{label:Coach.Notebook.Tab.Lessons}}: isteğe bağlı bir hamle dizisi ve notlar içeren kilit konumlar. Bu konumu ve devam yolunu yeni bir analiz sekmesinde açmak için ders kartındaki {{label:Coach.Notebook.Action.OpenInAnalysis}} düğmesine tıklayın.
- {{label:Coach.Notebook.Tab.Notes}}: serbest çalışma notları, değerlendirmeler ve hatırlatmalar.
- {{label:Coach.Notebook.Tab.GameNotes}}: oyunlarınıza dair sonuçlar, hamle çıkarımları, ilke puanlamaları ve hata dökümü.

Yeni ilke, ders veya not eklemek için {{label:Coach.Notebook.Action.New}} düğmesine ya da düzenlemek için karttaki {{label:Coach.Notebook.Action.Edit}} düğmesine tıklayın:
- Kartları grup başlıkları altında toplamak için isteğe bağlı bir grup etiketi girin; grupsuz kayıtlar önce gelir. Mevcut grup adları öneri olarak sunulur.
- Bir derste {{label:Coach.Notebook.Dialog.LineLabel}} hamlelerini konumun yanındaki tahtada oynayın veya alana yazın. {{label:Coach.Notebook.Dialog.TakeBack}} son hamleyi kaldırır.
- Notları hafif biçimlendirmeli düz metin olarak yazın: paragraflar, `-` ve `1.` listeleri, `**kalın**`, `*italik*` ve ters tırnak içinde satır içi kod.
- Başlık, notlar, grup veya kaynağa göre süzmek için arama kutusunu kullanın.
- Eski kayıtları gizlemek için {{label:Coach.Notebook.Action.Archive}} kullanın, tekrar görmek için {{label:Coach.Notebook.ShowArchived}} seçeneğini açın ve geri almak için {{label:Coach.Notebook.Action.Restore}} düğmesine tıklayın. {{label:Coach.Notebook.Action.Delete}} bir kez onay ister ve kalıcı olarak siler.

Bir konumu doğrudan analiz tahtasından kaydetmek için üst çubukta {{label:Board.Action.More}} menüsünü açın ve {{label:Board.Action.SavePositionToNotebook}} seçeneğini seçin. Studio oyunu değiştirmeden seçili konumu, tahta yönünü, en fazla on sonraki hamleyi ve oyun başlıklarından bir kaynağı önceden doldurur.

Bir ders, konumunun bir resmini saklayabilir; örneğin bir kitaptan veya çevrim içi bir kurstan bir ekran görüntüsü:
- Ders penceresinde {{label:Coach.Notebook.Picture.Paste}} düğmesine tıklayın (veya bir metin alanının dışında Ctrl/Cmd+V'ye basın) ya da bir JPEG, PNG veya WebP dosyası seçmek için {{label:Coach.Notebook.Picture.Choose}} düğmesine tıklayın. Studio resmi dersle birlikte bu bilgisayarda kaydeder, AI bağlantısı olmadan da; dersin kartı, ders bir konuma sahip olana kadar resmi gösterir. {{label:Coach.Notebook.Picture.Remove}} resmi dersten kaldırır.
- Konumu tahtaya kendiniz koymak için {{label:Coach.Notebook.Dialog.SetUpPosition}} düğmesine tıklayın: taşları yandan tahtaya sürükleyin, kaldırmak için bir taşı tahtanın dışına sürükleyin, {{label:Coach.Notebook.Dialog.SideToMove}} seçin ve {{label:Coach.Notebook.SetUp.Apply}} düğmesine tıklayın. Siz kopyalarken resim tahtanın yanında durur.
- Bir AI bağlantısıyla, konumu okumak için bağlantınızın adını taşıyan düğmeye tıklayın. Resim hamle sırasının kimde olduğunu göstermiyorsa önce {{label:Coach.Notebook.Dialog.SideToMove}} ayarlayın; okuma sizin seçiminizi kullanır. İlk resim bir bağlantıya gitmeden önce Studio bir kez sorar ({{label:Coach.Notebook.Picture.Notice.Title}}).
- Konum {{label:Coach.Notebook.Dialog.PositionLabel}} alanında görünür ve {{label:Common.Undo}} alanda önceden olanı geri getirir. Yanlış okunan bir taşı o alanda veya {{label:Coach.Notebook.Dialog.SetUpPosition}} ile düzeltin.

Bir yapay zekâ bağlantısıyla, başka bir yerde tuttuğunuz notları, örneğin bir antrenman belgesini, deftere aktarabilirsiniz:
- {{label:Coach.Notebook.Menu.Label}} menüsünü açın ve {{label:Coach.Notebook.Menu.Import}} seçeneğini seçin. Bir Word belgesi (.docx), bir metin dosyası (.txt) ya da bir Markdown dosyası (.md) seçin veya metin yapıştırın. PDF dosyaları içe aktarılamaz. Bir Word belgesindeki resim metinde `[picture 1]`, `[picture 2]` vb. olur ve metinle birlikte gönderilmez; içe aktarma sırasında Studio bir belgenin en çok 200 resmini küçük kopyalar olarak tutar.
- İletişim kutusu metnin boyutunu ve kaç bölümde okunacağını gösterir. Bağlantınızın adını taşıyan düğmeye tıklamadan hiçbir şey gönderilmez; tıkladığınızda metin bölüm bölüm o sağlayıcıya gider. Kişisel Coach bu bağlantı için açık olmalıdır.
- Model notlarınızı kendi sözlerinizle ilkelere, derslere ve notlara ayırır, notlar nasıl antrenman yaptığınızı anlatıyorsa bir antrenman planı önerir. Kendi tavsiyesini eklemez. Resimdeki bir tahtadan söz eden öneri o resmi gösterir; büyük görmek için resme tıklayın.
- Ardından Studio, defterinizde zaten bulunan önerileri ve metinde iki kez geçen bir önerinin sonraki kopyalarını işaretler; bunlar kapalı başlar, ilk kopya, defterinizde zaten yoksa açık kalır. Model ayrıca aynı şeyi söyleyen ya da birbiriyle çelişen önerileri gerekçesiyle işaretler. İncelemeyi modelin işaretleri olmadan açmak için {{label:Coach.Import.SkipCompare}} düğmesine tıklayın.
- İncelemede her öneriyi açın ya da kapatın, başlığını, notlarını, grubunu veya türünü değiştirmek için {{label:Coach.Import.Review.Edit}} düğmesine tıklayın. Önerilen bir planı {{label:PersonalCoach.Proposal.Review}} ile inceleyin, dışarıda kalanları {{label:Coach.Import.Review.NotImported}} altında görün.
- Böyle bir öneriye konumunu vermek için önerideki, bağlantınızın adını taşıyan düğmeye tıklayın ya da önerilerin üstündeki düğmeyle tüm resimlerin konumlarını bir kerede okuyun. Ancak o zaman bir resim, birer birer, o sağlayıcıya gönderilir; {{label:Common.Stop}} okumayı bitirir. Okunan konum resmin yanında küçük bir tahtada görünür. Konumu {{label:Coach.Notebook.Dialog.PositionLabel}} alanında, {{label:Coach.Notebook.Dialog.SideToMove}} ya da {{label:Coach.Notebook.Dialog.FlipBoard}} ile düzeltin ve {{label:Coach.Import.Picture.Use}} düğmesine tıklayın: öneri o konumla açılan bir ders olur. {{label:Coach.Import.Picture.NoPosition}} öneriyi olduğu gibi bırakır, {{label:Coach.Import.Picture.UseAll}} ise okunan her konumu olduğu gibi alır. Studio hiçbir zaman resim kaydetmez: ders yalnızca konumu saklar.
- {{label:Coach.Import.Save.Button}}, açık olan tüm önerileri tek seferde kendi girdileriniz olarak, içe aktarmayı, dosyayı (ya da yapıştırılan metni) ve tarihi belirten bir kaynakla kaydeder. Öncesinde hiçbir şey kaydedilmez, incelemeyi kapatırken Studio bir kez sorar.

Oyunu değiştirmeden analiz tahtasından oyun notu yazın:
- Açık oyunun notunu yazmak veya düzenlemek için {{label:Board.Action.More}} menüsünü açın ve {{label:Board.Action.GameNote}} seçeneğini seçin.
- O hamle için önceden doldurulmuş bir çıkarım eklemek üzere {{label:Board.Analysis.Report}} panelindeki kilit bir anda {{label:Board.Analysis.Report.Note}} düğmesine tıklayın.
- Bir ana yol hamlesine sağ tıklayın ve o hamle için çıkarım eklemek üzere {{label:Coach.Notebook.GameNote.AddTakeaway}} seçeneğini seçin. Yan varyant hamlelerinde bu öğe bulunmaz.
- Bir {{label:Coach.Notebook.GameNote.ConclusionLabel}} yazın, ana yol hamleleri veya oyunun tamamı için bir hata türüyle {{label:Coach.Notebook.GameNote.TakeawaysLabel}} ekleyin ve odaktaki ilkelerinizi el ile {{label:Coach.Notebook.GameNote.Kept}}, {{label:Coach.Notebook.GameNote.Broken}} veya {{label:Coach.Notebook.GameNote.NotRated}} olarak işaretleyin.
- Studio arayüz dilinizde dört varsayılan hata türüyle başlar: {{label:Coach.Notebook.GameNote.DefaultCategory.OwnCandidateMissed}}, {{label:Coach.Notebook.GameNote.DefaultCategory.OpponentCandidateMissed}}, {{label:Coach.Notebook.GameNote.DefaultCategory.CalculationError}} ve {{label:Coach.Notebook.GameNote.DefaultCategory.EvaluationError}}. Kategori eklemek, yeniden adlandırmak, sıralamak veya kaldırmak için not penceresinde ya da dökümün yanında {{label:Coach.Notebook.GameNote.ManageCategories}} seçeneğini kullanın; yeniden adlandırma tüm sayıları korur, kaldırma ise çıkarım metnini koruyup yalnızca kategorisini temizler.
- Bir oyun notu dosyaya veya veritabanı kaydına değil, oyunun hamlelerine bağlıdır. Aynı hamlelere sahip iki oyun tek bir notu paylaşır. Bir oyunun hamlelerini sonradan değiştirirseniz değişen oyun notsuz başlar ve eski not {{label:Coach.Notebook.Tab.GameNotes}} sekmesinde kalır.

Bir yapay zekâ bağlantısıyla, kendi yorumladığınız oyunlar yeniden yazmanıza gerek kalmadan oyun notlarına dönüşebilir:
- {{label:Coach.Notebook.Tab.GameNotes}} sekmesinde {{label:Coach.GameImport.Entry}} öğesine tıklayın ve {{label:Coach.Section.MyGames}} içinden oyunlarınızın bir kaynağını seçin. Kişisel Coach bu bağlantı için açık olmalıdır.
- Studio bu bilgisayardaki o kaynağın en yeni 2.000 oyununa bakar. Bir oyunu yalnızca sizin oyununuzsa ve kendi yorumlarınızdan en az 40 karakter içeriyorsa okur. Zaten oyun notu olan bir oyun dışarıda bırakılır; aynı hamlelere sahip iki oyundan yalnızca daha yeni olanı okunur. Oyunun tamamı gönderilemeyecek kadar uzunsa, ana varyantı üzerindeki tüm yorumlarla ama yan varyantlar olmadan gider; ana varyantı yorumlarıyla birlikte çok uzun olan bir oyun, yorumsuz gönderilmek yerine dışarıda bırakılır. İletişim kutusu kaç oyuna bakıldığını ve oyunların neden dışarıda bırakıldığını gösterir.
- Bağlantınızın adını taşıyan düğmeye tıklamadan önce hiçbir şey gönderilmez. Sonra her oyun hamleleri, başlıkları ve yorumlarınızla birlikte o sağlayıcıya gider, her seferinde bir oyun, bir turda en fazla 200 oyun. Durdurmak için {{label:Coach.GameImport.Stop}} öğesine tıklayın; o ana kadar okunan oyunlar incelemede kalır.
- Model yalnızca yorumlarınızda yazdıklarınızı kullanır. Kendi sözlerinizle bir sonuç ve çıkarımlar yazar, kendinden değerlendirme veya tavsiye eklemez. Bir çıkarım, hata türlerinizden birini yalnızca yorumunuz bunu açıkça belirttiğinde alır. Eski oyunlar ilke değerlendirmesi almaz.
- {{label:Coach.GameImport.Review.Title}} içinde önerilen her notu açın veya kapatın, sonucunu ve çıkarımlarını düzenleyin. Alttaki listeler hangi oyunlarda not edilecek bir şey olmadığını ve hangilerinin okunamadığını gösterir.
- Kaydet düğmesi açık olan tüm notları tek seferde kaydeder. Öncesinde hiçbir şey kaydedilmez, mevcut bir oyun notunun üzerine asla yazılmaz ve incelemeyi kapatmak bir kez onay ister. Sonraki tur henüz oyun notu olmayan oyunlarla devam eder.

Bir yapay zekâ bağlantısıyla, oyunlarının ayrı bir kaydı, örneğin oyun başına bir satırlık bir takip tablosu da oyun notlarına dönüşebilir:
- {{label:Coach.Notebook.Tab.GameNotes}} sekmesinde {{label:Coach.SheetImport.Entry}} öğesine tıkla, oyunlarının kaynağını seç, sonra bir Word, metin ya da Markdown dosyası seç veya metni yapıştır.
- Bağlantının adını taşıyan düğmeye tıklamadan önce hiçbir şey gönderilmez. Ardından tablo bu sağlayıcıya parça parça gider. Model yalnızca her oyun hakkında yazdıklarını aktarır: belirtilen tarih, rakip, renk ve sonuç, oyun hakkındaki tüm metnin sonuç olarak ve metninin andığı her hamle için bir çıkarım.
- Studio her oyunu bu bilgisayarda oyunların arasında tarih, rakip, renk ve sonuca göre bulur; oyunların gönderilmez. Birkaç oyun uyuyorsa birini seçersin; sana ait bir oyunu olmayan kayıt kaydedilmez.
- {{label:Coach.SheetImport.Review.Title}} içinde her notu aç ya da kapat ve düzenle. Bir oyunun zaten notu varsa metin altına eklenir ve inceleme sonucu gösterir. Notta zaten olan metin yeniden eklenmez, notun geri kalanı olduğu gibi kalır.

Notları gözden geçirmek ve örüntüleri görmek için {{label:Coach.Notebook.Tab.GameNotes}} sekmesini kullanın:
- Oyuncu adları, sonuç ve çıkarım metnine göre arayın, notları düzenleyin veya silin ya da bir çıkarımın konumunu küçük bir tahtada gösterin.
- Kaydedilen hamlelerin bir kopyasını (kendi açıklamalı oyununuzu değil) yeni bir analiz sekmesinde açmak için {{label:Common.OpenGame}} düğmesine tıklayın. Bu kopyayı doğrudan ilgili hamlede açmak için çıkarımdaki {{label:Coach.Notebook.Action.OpenInAnalysis}} düğmesine tıklayın.
- {{label:Coach.Notebook.Tally.Title}}, {{label:Coach.Notebook.Tally.WindowLast10}}, {{label:Coach.Notebook.Tally.WindowLast30}} veya {{label:Coach.Notebook.Tally.WindowAll}} oyun notu genelinde kategoriye göre çıkarımları sayar ve sayıların yanında çubuklar çizer.

Dışa aktarmak veya yedekleri görmek için {{label:Coach.Notebook.Menu.Label}} menüsünü açın:
- Tüm etkin kayıtları, arşivlenen kayıtların bulunduğu bir eki ve oyun notlarınızı tek bir Markdown belgesine kaydetmek için {{label:Coach.Notebook.Menu.Export}} seçeneğini seçin.
- Studio her gün ilk değişiklikten önce otomatik olarak günlük yedek alır ve en yeni yedi yedeği saklar. Oyun notları için defter biçimini yükseltmeden önce yedekler klasöründe ayrı bir yedek (`notebook-before-v2.db3`) de tutar. Menüde son yedeğin tarihi görünür.
- Defter dosyası zarar görürse Studio dosyaya dokunmaz ve iki kurtarma seçeneği sunar: en yeni geçerli yedeği geri yüklemek veya {{label:Coach.Notebook.Recovery.StartEmpty}} seçmek. Her iki işlem de hasarlı dosyayı ayrı bir kopya olarak saklar.
