---
id: coach
title: Antrenör: kendi oyunlarınız ve içgörüler
summary: Kendi oyunlarınızı yerel motorunuzla arka planda otomatik olarak analiz edin, oyunlar arası eğilimleri izleyin ve kayıtlı analizleri yeniden hesaplamadan açın.
source: 895353619e48ecbb
---

Kendi oyunlarınızı gözden geçirmek ve oyunlar boyunca tekrarlayan örüntüleri görmek için üst çubuktaki sabit bağlantıdan veya uygulama menüsünden [[page:coach]] ({{label:SideBar.Coach}}) sayfasını açın. Buradaki her şey kendi yerel satranç motorunuzla çalışır ve bu bilgisayarda kalır — hiçbir yapay zeka sağlayıcısına veya çevrimiçi sunucuya veri gönderilmez.

{{label:Coach.YourGames.Title}} altında Studio, [[page:accounts]] sayfasındaki bağlı Lichess, Chess.com veya takma ad hesaplarınızı {{label:Coach.YourGames.AddName}} ile eklediğiniz oyuncu adlarıyla birleştirir. Hesap koleksiyonları ve hesap veritabanları otomatik olarak dahil edilir; kitaplığınızdaki diğer tüm koleksiyon veya veritabanları kaynak olarak açılıp kapatılabilir. İki oyuncudan yalnızca biri adlarınızdan biriyle eşleştiğinde oyun size ait sayılır; eşleşmeyen oyunlar varsa yeni bir ad eklemeniz önerilir.

{{label:Coach.Status.Title}} altında arka plan incelemesi varsayılan olarak açıktır ve Studio açıkken oyunları tek tek analiz eder:
- Henüz kurulu bir motor yoksa [[page:engines]] ({{label:SideBar.Engines}}) üzerinden bir yerel satranç motoru seçin.
- Siz elle bir oyun raporu çalıştırırken arka plan incelemesi otomatik olarak duraklatılır. Ayrıca istediğiniz zaman {{label:Coach.Status.Pause}} ve {{label:Coach.Status.Resume}} düğmelerini kullanabilirsiniz.
- Otomatik incelemeyi buradaki veya [[settings-category:analysis]] altındaki [[setting:background-review-enabled]] ({{label:Settings.BackgroundReview.Enabled}}) anahtarıyla kapatabilirsiniz.
- Varsayılan olarak Studio son 12 aydaki oyunları en yenisinden başlayarak inceler. Daha eski oyunları da katmak için [[setting:background-review-include-older]] ({{label:Settings.BackgroundReview.IncludeOlder}}) seçeneğini açın.

{{label:Coach.Insights.Title}} altında pencereye (son 30 oyun, son 100 oyun veya son 12 ay), zaman kontrolüne ve renge göre filtreleyerek şunları görebilirsiniz:
- Genel doğruluk ve oyun aşamalarına göre doğruluk (açılış, oyun ortası, oyun sonu).
- Türüne ve aşamasına göre oyun başına hata sayıları.
- Saat bilgisi bulunan oyunların, zaman sıkışmasına giren oyunların ve zaman sıkışmasında yapılan hataların oranı.
- Repertuvarınızdan ilk olarak ne sıklıkla çıktığınız ve en sık sapma noktalarınız.

Sayıların gösterilmesi için eşleşen en az 5 incelenmiş oyun gerekir; her iki pencerede de yeterli oyun olduğunda önceki pencereye göre değişimler gösterilir. Reytingler, kazanma oranları ve oyun sonuçları içgörülerde gösterilmez.

{{label:Coach.Games.Title}} altında Studio en yeni 50 incelenmiş oyununuzu listeler. Oyunu analiz tahtasında {{label:Board.Analysis.Report}} sekmesi önde olacak şekilde açmak için herhangi bir satıra tıklayın.

Hamleleri kayıtlı bir analizle eşleşen bir oyunu açtığınızda {{label:Board.Analysis.Report}}, {{label:Board.Analysis.GenerateReport}} yanında «… tarihli analizi göster» düğmesini sunar; böylece motoru yeniden çalıştırmadan incelemeyi hemen görebilirsiniz. Kayıtlı bir analizi uygulamak, tıpkı yeni oluşturulan bir rapor gibi hamle işaretlerini [[setting:review-marks]] içindeki seçiminize göre yazar ve geri alınabilir.
