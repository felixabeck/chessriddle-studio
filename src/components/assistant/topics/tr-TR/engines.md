---
id: engines
title: Satranç motorları ve analiz paneli
summary: Yerel ve bulut motorları yükleme veya ekleme, UCI seçeneklerini yapılandırma ve tahta üzerinde canlı analiz kullanma.
source: 7edcdf42ce9e6e78
---

Satranç motorlarınızı [[page:engines]] ({{label:SideBar.Engines}}) sayfasından yönetin.

Motor eklemek için [[page:engines]] sayfasında {{label:Common.AddNew}} düğmesine tıklayarak {{label:Engines.Add.Title}} penceresini açın:
- {{label:Common.Download}}: katalogdan önceden yapılandırılmış bir motoru (örneğin Stockfish) {{label:Common.Install}} ile yükleyin. Maia, seçtiğiniz reytingdeki bir insan gibi oynar. Windows için sunulan Leela Chess Zero, NVIDIA ekran kartı gerektirir.
- {{label:Engines.Add.Cloud}}: çevrimiçi analiz motorlarını (ChessDB veya Lichess Cloud) {{label:Common.Add}} ile ekleyin.
- {{label:Engines.Add.FromFile}}: bilgisayarınızda zaten bulunan bir UCI motoru yürütülebilir dosyasını kaydedin.

Yapılandırmak için [[page:engines]] sayfasında herhangi bir motoru seçin. Yerel motorlar için genel ayrıntıları düzenleyebilir, varsayılan UCI seçeneklerini (Threads, Hash ve MultiPV gibi) ayarlayabilir, Syzygy oyunsonu tabloları gibi kaynak dosyalar ekleyebilir, varsayılanlara dönmek için {{label:Engines.Settings.Reset}}, yapılandırmayı kopyalamak için {{label:Common.Duplicate}} veya kaldırmak için {{label:Common.Remove}} düğmelerine tıklayabilirsiniz. Bulut motorları için adı ve {{label:Engines.Settings.NumOfLines}} ayarını düzenleyebilirsiniz. Her motor için {{label:Settings.Drawing.Color}} altında kartının ve tahtadaki oklarının rengini seçebilir, resmine tıklayarak başka bir resim seçebilirsiniz.

Bir motorun daha yeni sürümünü kullanmak için ya da program dosyası taşındığında veya değiştirildiğinde {{label:Engines.Upgrade.Title}} düğmesine tıklayın: katalogdan bir sürüm seçin veya {{label:Engines.Program.ChooseFile}} düğmesine tıklayın. Motor, yeni programın desteklediği tüm ayarları, rengini ve resmini korur.

Analiz tahtasında {{label:Board.Tabs.Analysis}} sekmesini açın:
- Panelde hangi yüklü motorların çalıştırılacağını seçmek için {{label:Board.Analysis.SelectEngines}} düğmesine veya [[page:engines]] sayfasına geçmek için {{label:Board.Analysis.ManageEngines}} düğmesine tıklayın.
- Analizi başlatmak veya duraklatmak için motor kartındaki {{label:Board.Analysis.EnableEngine}} ya da {{label:Board.Analysis.DisableEngine}} düğmesine tıklayın veya alt satırdaki {{label:Board.Analysis.EnableAllEngines}} düğmesini kullanın.
- Bir tahtayı ilk açtığınızda, [[setting:engine-start]] ayarına göre motorları kendiliğinden başlatır: varsayılan olarak en son elle başlattığınız motorları.
- Rakibin tehdidini analiz etmek için {{label:Board.Analysis.CheckThreat}} düğmesine tıklayın (veya {{label:Settings.Keybinds.Actions.TOGGLE_THREAT_MODE}} kısayoluna basın).
- Karttaki varyant seçiciden 1 ile 5 arasında varyant seçin veya arama sınırı ve UCI seçenekleri gibi sekmeye özel ayarlar için {{label:Board.Analysis.EngineSettings}} düğmesine tıklayın.
- Bir motor kartını altı noktalı tutamacından ({{label:Board.Analysis.ReorderEngine}}) sürükleyerek sırasını değiştirin ya da kendi penceresi olarak tahtaya çıkarın; klavyeyle taşımak için tutamaca tıklayın. Geri döndürmek için {{label:Board.Area.ReturnToEngines}} düğmesine tıklayın veya pencereyi sekme listesinin (ya da {{label:Board.Tabs.Analysis}} başlığının) üzerine sürükleyin. Aynı yere başka bir motorunuzu koymak için penceresindeki motor adına tıklayın. Bir motoru başka bir ekranda göstermek için tutamaç menüsünden veya pencere başlığından {{label:Board.SecondWindow.Move}} seçeneğini seçin (düğmeyi görmek için dar pencereyi genişletin); «Analiz tahtası, varyasyonlar, yorumlar ve oklar» konusu ikinci pencereyi açıklar.
- Bir motor hata verdiğinde, UCI iletişimini incelemek için {{label:Board.Analysis.RetryEngine}} yanındaki {{label:Board.Analysis.Logs}} düğmesine tıklayın. Çalışan bir motorda aynı düğme kartındaki {{label:Board.Analysis.EngineSettings}} altında bulunur.

Tahta üzerindeki motor oklarını [[setting:arrows]] ({{label:Settings.Arrows}}) ile denetleyin. Yerel motorlar [[setting:engines-directory]] konumunda ayarlanan klasörde saklanır.
