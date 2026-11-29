---
id: coach-training
title: Koç: antrenmanınız
summary: Kendi antrenman planınızı, çalışma kaynaklarınızı, dakika cinsinden oturum notlarınızı ve haftalık ya da aylık değerlendirmelerinizi Studio içinde, tamamen yerel ve kendi kurallarınızla tutun.
source: 09e000469197f4d2
---

Antrenman planınızı, kaynaklarınızı, oturum notlarınızı ve değerlendirmelerinizi tek bir yerde tutmak için [[page:coach]] ({{label:SideBar.Coach}}) sayfasını açın ve [[page:coach-training]] ({{label:Coach.Section.Training}}) bölümüne geçin. Buradaki her şey yapay zeka bağlantısı olmadan çalışır, hiçbir şey zorunlu değildir ve antrenörle plan yapmadığınız sürece hiçbir veri bu bilgisayardan dışarı çıkmaz.

Henüz plan yoksa {{label:Coach.Section.Training}} planınızı nasıl oluşturmak istediğinizi sorar:
- {{label:Coach.Training.Setup.PlanWithCoach}}: kişisel antrenör açıkken görünür. Antrenörü yan panelde açar ve mevcut sohbette ondan bir antrenman planı oluşturmanıza yardım etmesini ister. Antrenörün önerdiği plan yalnızca siz onu plan düzenleyicisinde kaydettiğinizde saklanır.
- {{label:Coach.Training.Setup.StartFromTemplate}}: haftada kaç saat (1 ile 40 arası) çalışmak istediğinizi girin ve {{label:Coach.Training.Setup.UseTemplate}} seçeneğini seçin. Basit şablon saatleri dört alana (kendi oyunlarını oynama ve analiz, taktik ve hesaplama, açılışlar, oyun sonları ve strateji) 3:3:2:2 oranında böler; üç haftalık ve üç aylık soru ekler. Sizin hakkınızda hiçbir şey bilmez; kaydetmeden önce istediğinizi değiştirin.
- {{label:Coach.Training.Setup.HavePlan}}: kendi yapınızı sıfırdan girebilmeniz için boş plan düzenleyicisini açar.
- {{label:Coach.Training.Setup.NotNow}}: kurulumu şimdilik atlar ve seçiminizi hatırlar; aynı soruya istediğiniz zaman {{label:Coach.Training.Tab.Plan}} altındaki {{label:Coach.Training.Plan.StartPlan}} ile dönebilirsiniz.

Kişisel antrenör yoksa seçeneklerin altındaki bir satır {{label:Coach.Training.Setup.OpenAiSettings}} bağlantısına götürür; orada bir antrenör bağlayabilirsiniz.

Bölümde dört görünüm ve üst kısımda {{label:Coach.Training.Action.LogSession}} düğmesi yer alır:
- {{label:Coach.Training.Tab.Week}}: geçerli haftayı (planınızda seçili başlangıç gününden itibaren, varsayılan olarak Pazartesi), önceki veya sonraki haftalara geçmek için okları, her alanın isteğe bağlı haftalık hedefinin yanında kaydedilen dakikaların çubuklarını, alansız dakikaları, toplamı ve oturum sayısını, ayrıca haftanın oturum notlarını en yeniden eskiye gösterir. Burada puan, sonuç veya seri gösterilmez.
- {{label:Coach.Training.Tab.Plan}}: hedefinizi, serbest notu (dinlenme günleri gibi kendi kurallarınızı yazdığınız alan — Studio'da günlere göre takvim yoktur), haftanın ilk gününü, isteğe bağlı haftalık hedefleri olan antrenman alanlarınızı ve haftalık/aylık değerlendirme sorularınızı gösterir. Herhangi bir şeyi değiştirmek için {{label:Coach.Notebook.Action.Edit}} üzerine tıklayın; bir alanı yeniden adlandırmak oturumlarını korur, kaldırmak ise o oturumları alansız bırakır.
- {{label:Coach.Training.Tab.Materials}}: kitapları, kursları, bulmaca setlerini veya diğer kaynakları isteğe bağlı tür, alan, konum ve notla listeler. Web adresleri tıklandığında tarayıcıda açılır; raf notu gibi konumlar düz metin kalır. Bir kaynağı tamamlandı işaretlemek için {{label:Coach.Training.Materials.Finish}} kullanın, bitenleri görmek için {{label:Coach.Training.Materials.ShowFinished}} anahtarını açın ve geri açmak için {{label:Coach.Training.Materials.Reopen}} üzerine tıklayın.
- {{label:Coach.Training.Tab.Reviews}}: sunulan değerlendirmeleri ve kayıtlı haftalık ile aylık değerlendirmelerinizi en yeniden eskiye gösterir.

İster Studio'da, ister kitapla, ister gerçek tahtada yapılmış olsun bir oturumu dakika cinsinden elle kaydetmek için {{label:Coach.Section.Training}} içindeki herhangi bir yerden {{label:Coach.Training.Action.LogSession}} üzerine tıklayın. Tarih (varsayılan bugün), dakika, isteğe bağlı alan, isteğe bağlı bitmemiş kaynak ve not seçin; notları daha sonra düzenleyip silebilirsiniz.

Haftalık ve aylık değerlendirmeler önerilir, asla dayatılmaz:
- [[page:coach]] açıldığında Studio, en son biten haftanın veya en son biten takvim ayının henüz değerlendirilip atlanmadığını ve o dönemde bir plan ya da kaydedilmiş oturum bulunup bulunmadığını kontrol eder. Yalnızca en son biten dönem önerilir, birikmiş liste oluşmaz ve [[page:coach]] dışında hiçbir şey gösterilmez.
- Bir öneriyi değerlendirme yazmadan kapatmak için {{label:Coach.Training.Review.Skip}} seçin ya da sorularınızın yanında üç bilgi bloğunu görmek için değerlendirmeyi başlatın: {{label:Coach.Training.Review.Facts.Training}} (hedeflere karşı kaydedilen dakikalar), {{label:Coach.Training.Review.Facts.OwnGames}} (yerel inceleme önbelleğinden incelenen oyun sayısı ve türe göre hatalar) ve {{label:Coach.Training.Review.Facts.GameNotes}} (not sayısı, kategoriye göre çıkarımlar ve uyulan ya da bozulan ilkeler).
- Aylık değerlendirmelerde ayrıca {{label:Coach.Training.Review.RatingsTitle}} bulunur; buraya istediğiniz reyting satırlarını elle yazarsınız (ör. hızlı veya masa başı), önceki aylık değerlendirmelerdeki etiketler ve en fazla altı eski değer yanlarında gösterilir. Kaydederken bir satırı hariç tutmak için değerini boş bırakın.
- Değerlendirmeler kaydedildikleri anda gösterilen verileri olduğu gibi saklar; daha sonra düzenlemek yalnızca yanıtları ve reytingleri günceller, kayıtlı verileri yeniden yazmaz ve {{label:Common.Delete}} silmeden önce bir kez onay ister.

Antrenman, [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) ile aynı yerel veritabanını paylaşır. Planınızı, kaynaklarınızı, aylara göre oturum notlarınızı ve değerlendirmelerinizi içeren {{label:Coach.Notebook.Menu.Export}} işlemini çalıştırmak ve aynı günlük yedekleme ile kurtarma seçeneklerini kullanmak için defter bölümünde {{label:Coach.Notebook.Menu.Label}} menüsünü açın.
