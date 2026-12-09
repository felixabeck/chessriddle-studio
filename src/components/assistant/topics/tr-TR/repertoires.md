---
id: repertoires
title: Açılış repertuvarları
summary: Repertuvar oluşturma, dosya olarak veya tek bir ağaç halinde tutma, varyant içe aktarma ve ekleme, konumları adlandırma ve bir bölüm üzerinde çalışma, referans veritabanına göre kapsam kurma, aralıklı tekrarla çalışma, aynı konumda kendi birkaç yanıtınızı tutma ve açık varyasyonları ve transpozisyonları takip etme. Listeler bir konumun altındaki varyantları ve birden fazla kendi hamlenizin olduğu konumları gösterir.
source: 2193efba11ecff3d
---

Repertuvarlar, analiz tahtasına {{label:Board.Tabs.Repertoire}} ve {{label:Board.Tabs.Practice}} sekmelerini ekleyen Repertuvar türündeki PGN dosyalarıdır. Bir repertuvarın tahtası {{label:Board.Tabs.Repertoire}} sekmesinde açılır.

Repertuvar oluşturmak için [[page:new-tab]] sayfasını açın ve {{label:Home.Card.NewRepertoire.Title}} öğesine tıklayın (veya [[page:library]] içinde bir repertuvar dosyası oluşturun). Bir {{label:Common.Name}} girin, {{label:Common.WHITE}} veya {{label:Common.BLACK}} seçin, isteğe bağlı olarak {{label:Home.Card.NewRepertoire.FromPgn}} altında bir PGN seçin ya da yapıştırın ve {{label:Common.Create}} düğmesine tıklayın. Ayrıca {{label:Import.SaveToCollection}} açık ve dosya türü {{label:Files.FileType.Repertoire}} olacak şekilde {{label:Home.Card.ImportGame.Title}} üzerinden de PGN içe aktarabilirsiniz.

Repertuvarını {{label:Board.Tabs.Repertoire}} sekmesinde oluştur:
- Açık repertuvara bir PGN dosyasını veya yapıştırılan oyunları birleştirmek için {{label:Board.Practice.Build.ImportPgn}} düğmesine tıklayın (referans veritabanı olsa da olmasa da çalışır).
- Oluşturucunun hamle sıklıklarını ve kapsamı gösterebilmesi için [[page:library]] içinde bir {{label:Databases.Settings.ReferenceDatabase}} ayarlayın.
- Boş bir repertuvarda yerleşik {{label:Board.Practice.Build.Presets}} şablonlarından biriyle başlayabilir veya hamleleri tahtaya girebilirsiniz.
- {{label:Board.Practice.Build.SetAsStart}} düğmesini kullanarak (veya notasyondaki bir hamleye sağ tıklayıp {{label:Menu.MarkAsStart}} seçerek) repertuvarınızın başlangıç konumunu işaretleyin. Çalışma o zaman yalnızca bu konumun altındaki varyantları kapsar. Tek bir ağaç olarak tutulan bir repertuvar başlangıç istemez: tüm repertuvarınızı içerir ve bunun yerine {{label:Board.Practice.Build.TrainPart}} onun bir bölümünü çalıştırır.
- Tablo, repertuvarının geçerli konumda tuttuğu her hamleyi, seninkileri ve rakibininkileri, başlangıçtan önce ve dışında olanlar dahil listeler: adlandırılmış bir konuma gidiyorsa adını, referans veritabanındaki payını, oyun sayısını ve sonuçlarını, altındaki varyantları ve {{label:Board.Practice.Build.YourCoverage}} değerini. Veritabanındaki diğer hamleler tablonun altında bir tık uzaklıktadır. İzlemek için repertuvarındaki bir hamleye, eklemek için başka bir hamleye tıkla. Tablonun başlığındaki {{label:Board.Repertoire.Threshold}} altında ayarlanan sayıda (ayrıca [[setting:repertoire-depth]]) en az oyunda oynanmış, karşılanmamış rakip yanıtlarına gitmek için {{label:Board.Practice.Build.NextGap}} ve {{label:Board.Practice.Build.BiggestGap}} kullan.

Repertuvarını {{label:Board.Tabs.Practice}} sekmesinde çalış:
- Tekrar zamanı gelen ve yeni konumları aralıklı tekrarla çalışmak için {{label:Board.Practice.StartPractice}} düğmesine veya repertuvardaki her konumu çalışmak için {{label:Board.Practice.PracticeFullRepertoire}} düğmesine tıklayın.
- Hazırladığınız hamleyi tahtada oynayın. Yanlış bir hamleden sonra takılırsanız {{label:Board.Practice.ShowMove}} düğmesine tıklayın.
- {{label:Board.Practice.ShowAll}} ile tüm kartları inceleyin, {{label:Board.Practice.ShowLogs}} ile geçmişi görün veya {{label:Common.Reset}} ile ilerlemeyi sıfırlayın.
- Tekrar zamanı gelmiş kartları olan repertuvarlar [[page:new-tab]] sayfasındaki {{label:Home.Library.Due}} filtresi altında da görünür.
- Aralıklı tekrar derecelendirmesini ve yeni kart sınırlarını [[settings-category:repertoire]] ([[setting:practice-grading]], [[setting:practice-new-per-session]]) içinde yapılandırın.

Analiz tahtasındaki notasyonda:
- Yalnızca bir hamle uzunluğundaki bir yan varyant, tamamlanmamış dalları fark edebilmeniz için {{label:Notation.OpenVariation}} olarak kesikli çerçeveyle gösterilir. Bir sonrakine atlamak için {{label:Settings.Keybinds.Actions.NEXT_OPEN_VARIATION}} kısayoluna basın.
- Bir konum aynı repertuvarın başka bir dalında da ortaya çıktığında hamlenin yanında bir {{label:Notation.Transposition}} simgesi görünür; diğer dala atlamak için bu simgeye tıklayın.
- Konumu başka bir dalda devam eden bir varyantın sonunda sağ ok tuşu oradan devam eder. O dalda kaldığınız sürece sol ok tuşu sizi geldiğiniz varyantın sonuna geri götürür; başka bir yere tıkladıktan sonra diğer dal boyunca geri gider.

Kendi birkaç yanıtınız:
Bir repertuvar bir konumda çoğu zaman kendi birden fazla yanıtınızı içerir, örneğin rakip tek birine hazırlanamasın diye hazırlanmış iki yanıt. Bu normaldir: antrenmanda repertuvarın bir konumda içerdiği kendi her yanıtınız doğru sayılır ve antrenman oynadığınız hamleden devam eder. İlk kez gördüğünüz bir konum ilk yanıtı öğretir. Bir hamleyi repertuvarda oynamadığınız bir varyant olarak tutmak için onu hata olarak işaretleyin (?, ?? veya ?!): antrenman onu o zaman yanlış sayar ve hiç sormaz.

Ağaç üzerindeki listeler:
- {{label:Board.Tabs.Repertoire}} sekmesindeki tablonun altındaki {{label:Board.Repertoire.Lines.Open}}, geçerli konumun altındaki her varyantı satır başına bir tane olarak listeler: buradan numaralanan hamleleri, üzerindeki en derin ad ve hamle sayısı. Transpozisyon işareti, başka bir hamle sırasıyla kayıtlı ya da ağaçta başka bir yerde devam eden bir varyantı gösterir. Bir varyantı yeni bir analiz tahtasında açmak için çift tıklayın ya da Enter'a basın; oradaki değişiklikler repertuvarı değiştirmez.
- Varyantları seçmek için tıklayın (aralık için Shift+tıklama ya da {{label:Board.Repertoire.Lines.SelectAll}}) ve birlikte silin. Onay penceresi kaç varyant ve hamlenin silineceğini söyler; {{label:Settings.Keybinds.Actions.UNDO}} (`Ctrl/Cmd+Z`) onları geri getirir. Ağaçta istemediğiniz model oyunları ya da başka varyantları da böyle kaldırırsınız.
- {{label:Board.Repertoire.Replies.Open}}, repertuvarınızda size ait birden fazla hamle bulunan konumları listeler; ?, ?? ya da ?! işaretli hamleler sayılmaz. Oraya gitmek için bir konuma ya da hamlelerinden birine tıklayın; liste açık kalır, böylece notasyonda bir hamleyi değiştirip silebilir ve devam edebilirsiniz. {{label:Board.Repertoire.Replies.Confirm}} bir girişi yalnızca bu listeden gizler: dosyanız ve çalışmanız olduğu gibi kalır, giriş ise hamleleri değiştiğinde yeniden görünür. Liste yalnızca siz açtığınızda görünür ve başka hiçbir yerde bir şey saymaz.

Tek bir ağaç olarak repertuvar:
- Bir repertuvar iki şekilde tutulabilir: bölümleri olan dosyalar (bölüm başına bir oyun) olarak veya her varyantı, yorumu ve işareti tutan tek bir dosyadaki tek bir ağaç olarak. Tahtada ikisi de aynı çalışır: çalışma, kapsam, rakip hazırlığı ve Coach ikisini de aynı şekilde okur.
- Dosyalarınızdan tek bir ağaç oluşturmak için [[page:library]] sayfasını açın, onları içeren klasörü seçin (veya Kütüphanenin kendi içindeki dosyalar için hiçbir şey seçmeyin) ve {{label:Repertoire.Combine.Action}} düğmesine tıklayın. Dosyaları işaretleyin, yeni repertuvara bir ad ve renk verin ve {{label:Repertoire.Combine.Submit}} düğmesine tıklayın.
- Birleştirme yeni bir dosya oluşturur. Asıl dosyalarınız değiştirilmez, taşınmaz veya silinmez; her iki tür de yan yana varlığını sürdürür.
- Hiçbir şey onları eşzamanlı tutmaz: birleştirilmiş repertuvardaki bir düzenleme dosyalara ulaşmaz ve bir dosyadaki düzenleme birleştirilmiş repertuvara ulaşmaz. Birleştirilmiş bir repertuvar yeniden dosyalara bölünemez.
- Ağaç başlangıç konumundan başlar. Diğer renkteki bölümler atlanır; başka bir konumdan başlayan bir bölüm o konumun geçtiği yere bağlanır veya yerleştirilemedi olarak bildirilir.
- Bölüm başlıkları ve dosya adları konum adlarına dönüşür (aşağıya bakın). Bir bölüm başlığı, o bölümün diğer bölümlerden ayrıldığı hamleye, aynı başlığa sahip tüm bölümler için bir kez konur. Bir dosya adı, kendi bölümlerinin ortak olduğu konuma konur; ancak 1. e4 gibi başka bir dosyanın bölümlerinin de içinden geçtiği bir konuma asla konmaz; tüm dosya adlarının başında ortak olan metin ("Beyaz_") dışarıda bırakılır. Adlar ilk öneridir: dilediğinizi yeniden adlandırın veya kaldırın.
- Bir bölümün ilk hamlesinden önceki yorumu, tüm ağacın başlangıcına değil o bölümün adını taşıyan konuma konur.
- Çalışma ilerlemesi aktarılır: her konum en son tekrarladığınız kopyanın takvimini korur. Tekrar geçmişi kopyalanmaz. Eski dosyalar da durduğu sürece, siz eski dosyaları kendiniz kaldırana kadar çalışma ve hazırlık bu konumları iki kez sayar.
- İki dosya aynı konumda kendi farklı yanıtlarınızı oynuyorsa ikisi de kalır ve antrenman her birini kabul eder.
- Sonda bir rapor bölüm, varyant ve adlandırılmış konum sayısını, aktarılan antrenman ilerlemesini ve varsa atlanan ya da yerleştirilemeyen bölümleri verir.
- Tek bir ağaç olarak tutulan bir repertuvar ikinci bir oyun almaz: tahtası {{label:Board.Action.AddGame}} seçeneğini sunmaz ve dosyasına {{label:Databases.NewGame}} veya {{label:Board.Database.Save}} işlemi reddedilir. [[page:library]] içinde kartı adlandırılmış konumlarını listeler; ağacı oradan açmak için birine tıklayın.

Herhangi bir analiz tahtasından bir repertuvara varyant aktarmak için tahtanın {{label:Board.Action.More}} menüsünden {{label:Repertoire.AddLines.Action}} öğesini seçin. Repertuvarı ve bölümleri olan bir repertuvarsa bölümü seçin. Tahtanın hamleleri, yorumları ve işaretleri birleştirilir; repertuvardakinden farklı olan kendi yanıtınız onun yerine değil yanına eklenir ve antrenman ikisini de kabul eder. Bu repertuvar oyununun açık bir sekmesinde kaydedilmemiş değişiklikler veya bir çakışma olduğu sürece, tahtanın başlangıç konumu repertuvarda geçmediğinde ya da yeni bir şey olmadığında hiçbir şey yazılmaz; varyantlar eklenirken repertuvar değişirse hiçbir şey yazılmaz ve yeniden deneyebilirsiniz. Kaydedilmemiş değişikliği olmayan açık bir repertuvar sekmesi yeni varyantları kendiliğinden gösterir.

Adlandırılmış konumlar ve ağacın bir bölümü:
- Notasyondaki bir hamleye sağ tıklayıp {{label:Notation.Name.NamePosition}} seçeneğini seçerek ulaştığı konuma ad verin, örneğin "Najdorf". {{label:Notation.Name.Rename}} ve {{label:Notation.Name.Remove}} bir adı değiştirir veya kaldırır.
- {{label:Board.Tabs.Repertoire}} sekmesi {{label:Board.Practice.Build.NamedPositions}} öğelerini ağaç sırasıyla varyantları ve vadesi gelen kartlarıyla listeler; tablo bir {{label:Board.Practice.Build.Lines}} sütunu gösterir. Oraya gitmek ve yalnızca o bölümü göstermek için adlandırılmış bir konuma tıkla; menüsündeki {{label:Board.Practice.Build.TrainPart}}, {{label:Board.Tabs.Practice}} sekmesini açar ve yalnızca o bölümü çalıştırır.
- Kendi hamleleri üzerinde üstünde adlandırılmış konum olmayan adlandırılmış bir konum, varyantı ona geçen adlandırılmış bölümün altında listelenir; böylece bir geçişi izledikten sonra eklediğiniz ad, geldiğiniz açılışın altında kalır.
- Bir hamleye sağ tıklayıp {{label:Notation.Focus.ShowLinesFromHere}} seçeneğini seçerek yalnızca altındaki bölümü gösterin: oraya götüren hamleler yorumlarıyla birlikte tek bir düz hat olarak görünür, ardından altındaki her şey gelir. Notasyon başlığındaki {{label:Notation.Focus.ShowWhole}} tüm ağacı yeniden gösterir.
- Görünümde 400 hamleden fazlası olduğunda, adlandırılmış bir konum adı ve varyant sayısıyla tek satır halinde katlanmış olarak açılır; açmak için satıra tıklayın.
- Notasyon başlığındaki {{label:Notation.CollapseAll}}, adlandırılmış tüm konumları yeniden daraltır ve listeyi en başa götürür; böylece açılışlarının kısa listesini görürsün. Başka bir hamleye geçene kadar tahta olduğu yerde kalır; yan varyantlar olduğu gibi kalır.
- Hamlelerin üstünde, geçerli hamleye giden yoldaki adlandırdığın konumların adları tek satırda, en dıştaki önce olmak üzere durur, örneğin "Caro-Kann › İlerleme"; ardından açılışın kitap adı gelir. O konuma dönmek için bir ada tıkla; başlığı açılır. Yolda adlandırılmış konum yoksa satır yalnızca kitap adını gösterir.
- Geçerli konumun açılış ağacı, {{label:Board.Tabs.Repertoire}} sekmesindeki tablodur. Hamle sırası değişikliği işaretli bir hamle, konuma başka bir hamle sırasıyla ulaşılan yerde durur; tıklamak oraya götürür. Tabloyu notasyonun yanında tutmak için sekmeyi şeritten ayrı bir alan olarak çıkar.
- Bir bölüm gösterilirken {{label:Board.Tabs.Practice}} yalnızca o bölümün kartlarını sayar ve çalıştırır.

Büyük bir ağacın sınırları:
- Kütüphane senkronizasyonu birleştirilmiş repertuvarı diğer herhangi bir dosya gibi yükler. Web sitesi oyun başına en fazla 20.000 hamle, 40 iç içe varyant ve dosya başına 5 MB kabul eder; konum adlarını ve katlamayı göstermez.
- Coach sorduğunuz konumun altındaki repertuvardan en fazla yaklaşık 8 KB okur. Büyük bir ağacın başlangıcına yakın yerlerde bu yalnızca bir bölümdür ve Coach bundan haberdar edilir.
- Açık bir ağaç uygulamanın oturum depolamasında da tutulur. 100.000 hamleye yaklaşan bir ağaç bu depolamayı aşabilir; bu durumda uygulama uyarır, dosyanın kendisi ise kayıtlı kalır.
