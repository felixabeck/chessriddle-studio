---
id: coach
title: Antrenör: kendi oyunlarınız ve içgörüler
summary: Kendi oyunlarınızı yerel motorunuzla arka planda otomatik olarak analiz edin, oyunlar arası eğilimleri izleyin ve kayıtlı analizleri yeniden hesaplamadan açın.
source: 28b33f6cbfabfda6
---

Kendi oyunlarınızı incelemek ve aralarındaki örüntüleri izlemek için [[page:coach]] ({{label:SideBar.Coach}}) sayfasını başlıktaki sabitlenmiş bağlantıdan açın. İnceleme kendi satranç motorunuzla yerel olarak çalışır; oyunlarınız ve incelemeleriniz bu bilgisayarda kalır. Coach sayfasından bir yapay zekâ sağlayıcısına yalnızca bir yapay zekâ bağlantısıyla kullandığınız şeyler gider: kişisel Coach'unuza sorduğunuz sorular ve not defterinde bir dersin konumunu okuduğunuz tahta resmi. Deftere aktardığınız notlar da okumayı başlattığınızda bölüm bölüm gönderilir. Oyun notlarına dönüştürdüğünüz oyunlar da gönderilir; her biri yorumlarınızla, her seferinde bir oyun. İçe aktarılan bir belgedeki resim, konumunun okunmasını istediğinizde gönderilir. Bir soru, bir eğitim materyaline eklediğiniz bir dosyaya ihtiyaç duyduğunda kişisel Coach dosyanın bölümlerini okur ve bu bölümler dosyanın adıyla birlikte sağlayıcıya gider. Diyagramlarından ders istediğinizde Coach’un okuduğu resimler de oraya gider. Not aktardığınızda, kopyaların bulunabilmesi için not defterinizde zaten bulunan ilke, ders ve notların başlıkları ile başlangıçları da onlarla birlikte gönderilir.

Daha küçük bir pencerede {{label:Coach.Section.MyGames}} üç sekmeden oluşur: {{label:Coach.Insights.Title}}, {{label:Coach.Games.Title}} ve {{label:Coach.Games.SetupTab}}. Geniş bir pencere her şeyi yan yana gösterir.

{{label:Coach.YourGames.Title}} altında Studio, [[page:accounts]] sayfasındaki bağlı Lichess, Chess.com veya takma ad hesaplarınızı {{label:Coach.YourGames.AddName}} ile eklediğiniz oyuncu adlarıyla birleştirir. Hesap koleksiyonları ve hesap veritabanları otomatik olarak dahil edilir; kitaplığınızdaki diğer tüm koleksiyon veya veritabanları kaynak olarak açılıp kapatılabilir. İki oyuncudan yalnızca biri adlarınızdan biriyle eşleştiğinde oyun size ait sayılır; eşleşmeyen oyunlar varsa yeni bir ad eklemeniz önerilir.

{{label:Coach.Status.Title}} altında arka plan incelemesi varsayılan olarak açıktır ve Studio açıkken oyunları tek tek analiz eder:
- Henüz kurulu bir motor yoksa [[page:engines]] ({{label:SideBar.Engines}}) üzerinden bir yerel satranç motoru seçin.
- Siz elle bir oyun raporu çalıştırırken arka plan incelemesi otomatik olarak duraklatılır. Ayrıca istediğiniz zaman {{label:Coach.Status.Pause}} ve {{label:Coach.Status.Resume}} düğmelerini kullanabilirsiniz.
- Otomatik incelemeyi buradaki veya [[settings-category:analysis]] altındaki [[setting:background-review-enabled]] ({{label:Settings.BackgroundReview.Enabled}}) anahtarıyla kapatabilirsiniz.
- Varsayılan olarak Studio son 12 aydaki oyunları en yenisinden başlayarak inceler. Daha eski oyunları da katmak için [[setting:background-review-include-older]] ({{label:Settings.BackgroundReview.IncludeOlder}}) seçeneğini açın.
- [[setting:background-review-strength]], motorun her konumu ne kadar süre hesapladığını belirler: {{label:Settings.BackgroundReview.Strength.Quick}} veya {{label:Settings.BackgroundReview.Strength.Own}}; ikincisi bir rapor için en son seçtiğiniz sınırı kullanır. Bundan sonra incelenen oyunlar için geçerlidir; daha güçlü bir inceleme daha uzun sürer.

Antrenör, repertuvarınızı değerlendirilmiş konumlardan oluşan herkese açık bir veritabanı olan ChessDB ile kontrol edebilir. Bunu isteyin ve hangi repertuvarı kontrol edeceğini ve hangi kayıptan itibaren bir hamlenin sizin için önemli olduğunu söyleyin. Studio bunun üzerine arka planda, hamle sırasının sizde olduğu her konumu ChessDB'ye sorar, saniyede yaklaşık bir tane. İlk seferinde neyin gönderildiğini gösterir ve siz kabul etmeden hiçbir şey gönderilmez. Antrenör panelindeki ve bu sayfadaki bir satır, kontrolün ne kadar ilerlediğini gösterir; {{label:Coach.Status.Pause}} ve {{label:Common.Stop}} oradadır. Sonra Antrenöre ne bulduğunu sorun: Hamleleri konumlara bağlantılarla söyler ve ciddi durumlara motorunuzun bakmasını sağlayabilir. Hangi hamleleri bilerek oynadığınızı ona söyleyin: Yalnızca değerlendirmeleri belirgin biçimde kötüleşirse geri gelirler.

{{label:Coach.Insights.Title}} altında pencereye (son 30 oyun, son 100 oyun veya son 12 ay), zaman kontrolüne ve renge göre filtreleyerek şunları görebilirsiniz:
- Genel doğruluk ve oyun aşamalarına göre doğruluk (açılış, oyun ortası, oyun sonu).
- Türüne ve aşamasına göre oyun başına hata sayıları.
- Saat bilgisi bulunan oyunların, zaman sıkışmasına giren oyunların ve zaman sıkışmasında yapılan hataların oranı.
- Repertuvarınızdan ilk olarak ne sıklıkla çıktığınız ve en sık sapma noktalarınız. Bir sapma noktasına tıklayarak o pozisyonu repertuvarınızda gösterebilir veya orada sapan oyunlardan birini açabilirsiniz. Tahta, sapan hamleden önceki pozisyonu gösterir.

Sayıların gösterilmesi için eşleşen en az 5 incelenmiş oyun gerekir; her iki pencerede de yeterli oyun olduğunda önceki pencereye göre değişimler gösterilir. Reytingler, kazanma oranları ve oyun sonuçları içgörülerde gösterilmez.

{{label:Coach.Games.Title}} altında Studio en yeni 50 incelenmiş oyununuzu listeler. Oyunu analiz tahtasında {{label:Board.Analysis.Report}} sekmesi önde olacak şekilde açmak için herhangi bir satıra tıklayın.

Hamleleri kayıtlı bir analizle eşleşen bir oyunu açtığınızda analiz, motoru yeniden çalıştırmadan kendiliğinden açılır: {{label:Board.Analysis.Report}} onu gösterir, değerlendirmeleri ve hamle işaretleri de [[setting:review-marks]] içindeki seçiminize göre notasyonda yer alır. Yalnızca gösterilir, oyuna asla kaydedilmez ve kendi işaretleriniz kalır.
