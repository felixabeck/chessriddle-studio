---
id: repertoires
title: Açılış repertuvarları
summary: Repertuvar oluşturma, dosya olarak veya tek bir ağaç halinde tutma, varyant içe aktarma ve ekleme, konumları adlandırma ve bir bölüm üzerinde çalışma, referans veritabanına göre kapsam kurma, aralıklı tekrarla çalışma, aynı konumda kendi birkaç yanıtınızı tutma ve açık varyasyonları, transpozisyonları ve inceleme işaretlerini takip etme.
source: 9f6c355cc196d048
---

Repertuvarlar, analiz tahtasına {{label:Board.Tabs.Practice}} sekmesini ekleyen Repertuvar türündeki PGN dosyalarıdır.

Repertuvar oluşturmak için [[page:new-tab]] sayfasını açın ve {{label:Home.Card.NewRepertoire.Title}} öğesine tıklayın (veya [[page:library]] içinde bir repertuvar dosyası oluşturun). Bir {{label:Common.Name}} girin, {{label:Common.WHITE}} veya {{label:Common.BLACK}} seçin, isteğe bağlı olarak {{label:Home.Card.NewRepertoire.FromPgn}} altında bir PGN seçin ya da yapıştırın ve {{label:Common.Create}} düğmesine tıklayın. Ayrıca {{label:Import.SaveToCollection}} açık ve dosya türü {{label:Files.FileType.Repertoire}} olacak şekilde {{label:Home.Card.ImportGame.Title}} üzerinden de PGN içe aktarabilirsiniz.

Repertuvarınızı {{label:Board.Tabs.Practice}} -> {{label:Board.Practice.Build}} altında oluşturun:
- Açık repertuvara bir PGN dosyasını veya yapıştırılan oyunları birleştirmek için {{label:Board.Practice.Build.ImportPgn}} düğmesine tıklayın (referans veritabanı olsa da olmasa da çalışır).
- Oluşturucunun hamle sıklıklarını ve kapsamı gösterebilmesi için [[page:library]] içinde bir {{label:Databases.Settings.ReferenceDatabase}} ayarlayın.
- Boş bir repertuvarda yerleşik {{label:Board.Practice.Build.Presets}} şablonlarından biriyle başlayabilir veya hamleleri tahtaya girebilirsiniz.
- {{label:Board.Practice.Build.SetAsStart}} düğmesini kullanarak (veya notasyondaki bir hamleye sağ tıklayıp {{label:Menu.MarkAsStart}} seçerek) repertuvarınızın başlangıç konumunu işaretleyin. Çalışma o zaman yalnızca bu konumun altındaki varyantları kapsar. Tek bir ağaç olarak tutulan bir repertuvar başlangıç istemez: tüm repertuvarınızı içerir ve bunun yerine {{label:Board.Practice.Build.TrainPart}} onun bir bölümünü çalıştırır.
- Varyant eklemek veya izlemek için {{label:Board.Practice.Build.OpponentMoves}} ya da {{label:Board.Practice.Build.YourResponse}} içindeki hamlelere tıklayın. [[setting:repertoire-depth]] içinde belirlenen minimum oyun sayısının üzerindeki kapsanmamış rakip yanıtlarına atlamak için {{label:Board.Practice.Build.NextGap}} ve {{label:Board.Practice.Build.BiggestGap}} düğmelerini kullanın.

Repertuvarınızı {{label:Board.Tabs.Practice}} -> {{label:Board.Practice.Train}} altında çalışın:
- Tekrar zamanı gelen ve yeni konumları aralıklı tekrarla çalışmak için {{label:Board.Practice.StartPractice}} düğmesine veya repertuvardaki her konumu çalışmak için {{label:Board.Practice.PracticeFullRepertoire}} düğmesine tıklayın.
- Hazırladığınız hamleyi tahtada oynayın. Yanlış bir hamleden sonra takılırsanız {{label:Board.Practice.ShowMove}} düğmesine tıklayın.
- {{label:Board.Practice.ShowAll}} ile tüm kartları inceleyin, {{label:Board.Practice.ShowLogs}} ile geçmişi görün veya {{label:Common.Reset}} ile ilerlemeyi sıfırlayın.
- Tekrar zamanı gelmiş kartları olan repertuvarlar [[page:new-tab]] sayfasındaki {{label:Home.Library.Due}} filtresi altında da görünür.
- Aralıklı tekrar derecelendirmesini ve yeni kart sınırlarını [[settings-category:repertoire]] ([[setting:practice-grading]], [[setting:practice-new-per-session]]) içinde yapılandırın.

Analiz tahtasındaki notasyonda:
- Yalnızca bir hamle uzunluğundaki bir yan varyant, tamamlanmamış dalları fark edebilmeniz için {{label:Notation.OpenVariation}} olarak kesikli çerçeveyle gösterilir. Bir sonrakine atlamak için {{label:Settings.Keybinds.Actions.NEXT_OPEN_VARIATION}} kısayoluna basın.
- Bir konum aynı repertuvarın başka bir dalında da ortaya çıktığında hamlenin yanında bir {{label:Notation.Transposition}} simgesi görünür; diğer dala atlamak için bu simgeye tıklayın.
- İçe aktarılan bir PGN kendi tarafınız için farklı bir yanıt içerdiğinde, içe aktarılan hamle bir varyant olarak eklenir ve {{label:Notation.ReviewMove}} şeklinde işaretlenir. Onu tutun (aşağıya bakın) veya işareti kaldırmak için hamleye sağ tıklayıp {{label:Menu.MarkAsReviewed}} seçeneğini seçin.

Kendi birkaç yanıtınız:
- Bir repertuvar çoğu zaman bir konumda birden fazla kendi yanıtınızı içerir; örneğin rakiplerin tek bir hamleye hazırlanmasını önlemek için iki hazırlanmış yanıt bulunabilir. Bu normaldir. Çalışma ana hamleyi (ilkini) sorar ve yanında tuttuğunuz her hamleyi de kabul eder.
- Ağaç istatistikleri satırı, kaç konumda birden fazla kendi yanıtınızın bulunduğunu ve bu yanıtlardan kaç tanesini çalışmanın henüz kabul etmediğini gösterir. Bu tür bir sonraki hamleye gitmek için o sayıya tıklayın. İmleç üzerindeyken {{label:TreeStats.KeepThisMove}} onu tutar; "Tümünü tut" baktığınız bölümdeki ({{label:Notation.Focus.ShowLinesFromHere}} ile gösterilen bölüm, aksi halde tüm repertuvar) bu tür her hamleyi geri alabileceğiniz tek bir adımda tutar.
- Ayrıca bir yanıta sağ tıklayıp {{label:Notation.KeepBoth}} seçeneğini de seçebilirsiniz; {{label:Notation.StopKeepingBoth}} bunu geri alır.
- Hata (?, ?? veya ?!) olarak işaretlediğiniz bir yanıt "neden bu hamle değil" varyantıdır: burada hiçbir zaman sayılmaz ve sizin için hiçbir zaman tutulmaz.
- Çalışma bir konumu repertuvarda ilk geçtiği yerde sorar. Yalnızca aynı konumun başka hamlelerden sonra geri döndüğü yerde duran bir yanıt sayılmaz, çünkü çalışma orada hiçbir zaman sormaz.

Tek bir ağaç olarak repertuvar:
- Bir repertuvar iki şekilde tutulabilir: bölümleri olan dosyalar (bölüm başına bir oyun) olarak veya her varyantı, yorumu ve işareti tutan tek bir dosyadaki tek bir ağaç olarak. Tahtada ikisi de aynı çalışır: çalışma, kapsam, rakip hazırlığı ve Coach ikisini de aynı şekilde okur.
- Dosyalarınızdan tek bir ağaç oluşturmak için [[page:library]] sayfasını açın, onları içeren klasörü seçin (veya Kütüphanenin kendi içindeki dosyalar için hiçbir şey seçmeyin) ve {{label:Repertoire.Combine.Action}} düğmesine tıklayın. Dosyaları işaretleyin, yeni repertuvara bir ad ve renk verin ve {{label:Repertoire.Combine.Submit}} düğmesine tıklayın.
- Birleştirme yeni bir dosya oluşturur. Asıl dosyalarınız değiştirilmez, taşınmaz veya silinmez; her iki tür de yan yana varlığını sürdürür.
- Hiçbir şey onları eşzamanlı tutmaz: birleştirilmiş repertuvardaki bir düzenleme dosyalara ulaşmaz ve bir dosyadaki düzenleme birleştirilmiş repertuvara ulaşmaz. Birleştirilmiş bir repertuvar yeniden dosyalara bölünemez.
- Ağaç başlangıç konumundan başlar. Diğer renkteki bölümler atlanır; başka bir konumdan başlayan bir bölüm o konumun geçtiği yere bağlanır veya yerleştirilemedi olarak bildirilir.
- Bölüm başlıkları ve dosya adları konum adlarına dönüşür (aşağıya bakın). Bir bölüm başlığı, o bölümün diğer bölümlerden ayrıldığı hamleye, aynı başlığa sahip tüm bölümler için bir kez konur. Bir dosya adı, kendi bölümlerinin ortak olduğu konuma konur; ancak 1. e4 gibi başka bir dosyanın bölümlerinin de içinden geçtiği bir konuma asla konmaz; tüm dosya adlarının başında ortak olan metin ("Beyaz_") dışarıda bırakılır. Adlar ilk öneridir: dilediğinizi yeniden adlandırın veya kaldırın.
- Bir bölümün ilk hamlesinden önceki yorumu, tüm ağacın başlangıcına değil o bölümün adını taşıyan konuma konur.
- Çalışma ilerlemesi aktarılır: her konum en son tekrarladığınız kopyanın takvimini korur. Tekrar geçmişi kopyalanmaz. Eski dosyalar da durduğu sürece, siz eski dosyaları kendiniz kaldırana kadar çalışma ve hazırlık bu konumları iki kez sayar.
- İki dosya aynı konumda kendi farklı yanıtlarınızı oynuyorsa, ikisi de kalır ve bir dosyanın çalıştığı yanıt tutulur; böylece çalışma eskisi gibi her birini kabul eder. Kendi dosyasında yalnızca yan varyant olan bir yanıt olduğu gibi yan varyant kalır. Birleştirme hiçbir şeyi inceleme için işaretlemez.
- Sondaki bir rapor birleştirilen bölümleri, varyantları, tutulan yanıtları, birden fazla yanıtlı konumları, oluşturulan adları, atlanan veya yerleştirilemeyen bölümleri ve aktarılan ilerlemeyi listeler.
- Tek bir ağaç olarak tutulan bir repertuvar ikinci bir oyun almaz: tahtası {{label:Board.Action.AddGame}} seçeneğini sunmaz ve dosyasına {{label:Databases.NewGame}} veya {{label:Board.Database.Save}} işlemi reddedilir. [[page:library]] içinde kartı adlandırılmış konumlarını listeler; ağacı oradan açmak için birine tıklayın.

Herhangi bir analiz tahtasından bir repertuvara varyant aktarmak için tahtanın {{label:Board.Action.More}} menüsünden {{label:Repertoire.AddLines.Action}} öğesini seçin. Repertuvarı ve bölümleri olan bir repertuvarsa bölümü seçin. Tahtanın hamleleri, yorumları ve işaretleri içeri birleştirilir; repertuvardan farklı olan kendi yanıtınız, oraya ait olduğunu henüz belirtmediğiniz için inceleme için işaretlenir; onu {{label:TreeStats.KeepThisMove}} veya {{label:Notation.KeepBoth}} ile tutun. Bu repertuvar oyununun açık bir sekmesinde kaydedilmemiş değişiklikler veya bir çakışma olduğu sürece, tahtanın başlangıç konumu repertuvarda geçmediğinde ya da yeni bir şey olmadığında hiçbir şey yazılmaz; varyantlar eklenirken repertuvar değişirse hiçbir şey yazılmaz ve yeniden deneyebilirsiniz. Kaydedilmemiş değişikliği olmayan açık bir repertuvar sekmesi yeni varyantları kendiliğinden gösterir.

Adlandırılmış konumlar ve ağacın bir bölümü:
- Notasyondaki bir hamleye sağ tıklayıp {{label:Notation.Name.NamePosition}} seçeneğini seçerek ulaştığı konuma ad verin, örneğin "Najdorf". {{label:Notation.Name.Rename}} ve {{label:Notation.Name.Remove}} bir adı değiştirir veya kaldırır.
- {{label:Board.Tabs.Practice}} -> {{label:Board.Practice.Build}}, {{label:Board.Practice.Build.NamedPositions}} listesini ağaç sırasıyla, varyantları ve tekrar zamanı gelmiş kartlarıyla gösterir; hamle listesinde de bir {{label:Board.Practice.Build.Lines}} sütunu görünür. Oraya gidip yalnızca o bölümü göstermek için adlandırılmış bir konuma tıklayın; menüsündeki {{label:Board.Practice.Build.TrainPart}} yalnızca o bölümü çalıştırır.
- Bir hamleye sağ tıklayıp {{label:Notation.Focus.ShowLinesFromHere}} seçeneğini seçerek yalnızca altındaki bölümü gösterin: oraya götüren hamleler yorumlarıyla birlikte tek bir düz hat olarak görünür, ardından altındaki her şey gelir. Notasyon başlığındaki {{label:Notation.Focus.ShowWhole}} tüm ağacı yeniden gösterir.
- Görünümde 400 hamleden fazlası olduğunda, adlandırılmış bir konum adı ve varyant sayısıyla tek satır halinde katlanmış olarak açılır; açmak için satıra tıklayın.
- Yalnızca bir bölüm gösterilirken {{label:Board.Practice.Train}} yalnızca o bölümün kartlarını sayar ve çalıştırır.

Büyük bir ağacın sınırları:
- Kütüphane senkronizasyonu birleştirilmiş repertuvarı diğer herhangi bir dosya gibi yükler. Web sitesi oyun başına en fazla 20.000 hamle, 40 iç içe varyant ve dosya başına 5 MB kabul eder; konum adlarını ve katlamayı göstermez.
- Coach sorduğunuz konumun altındaki repertuvardan en fazla yaklaşık 8 KB okur. Büyük bir ağacın başlangıcına yakın yerlerde bu yalnızca bir bölümdür ve Coach bundan haberdar edilir.
- Açık bir ağaç uygulamanın oturum depolamasında da tutulur. 100.000 hamleye yaklaşan bir ağaç bu depolamayı aşabilir; bu durumda uygulama uyarır, dosyanın kendisi ise kayıtlı kalır.
