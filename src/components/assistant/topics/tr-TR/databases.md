---
id: databases
title: Veritabanları, gezgin, konum arama, oyuncular ve turnuvalar
summary: Oyun veritabanları ekleme veya indirme, referans veritabanı seçme, gezginde konum arama ve oyunları, oyuncuları ve turnuvaları inceleme.
source: 9170b4b79c5e4af2
---

Veritabanları PGN dosyalarınızla birlikte [[page:library]] ({{label:SideBar.Library}}) içinde yer alır ve [[setting:databases-directory]] konumunda saklanır.

Bir veritabanı eklemek için [[page:library]] sayfasını açın ve {{label:Library.AddDatabase}} düğmesine tıklayın:
- {{label:Databases.Add.Web}}: katalogdan seçilmiş oyun veritabanlarını indirin.
- {{label:Common.Local}}: yerel bir PGN dosyası seçin (`.pgn.zst` veya `.pgn.bz2` dahil), bir {{label:Common.Name}} ve isteğe bağlı {{label:Common.Description}} girin ve {{label:Databases.Add.Convert}} düğmesine tıklayın.

Yönetmek için [[page:library]] içinde bir veritabanı seçin:
- Gezgin, repertuvar oluşturucu, oyun raporu yenilikleri ve Coach için varsayılan referans veritabanı yapmak amacıyla {{label:Databases.Settings.ReferenceDatabase}} kutusunu işaretleyin.
- Daha hızlı aramalar için arama indeksleri oluşturmak veya kaldırmak üzere {{label:Databases.Settings.Indexed}} seçeneğini işaretleyin.
- Veritabanı tablo görünümünü açmak için {{label:Databases.Settings.Explore}} düğmesine tıklayın.
- {{label:Databases.Settings.Actions}} altında PGN dosyaları eklemek için {{label:Databases.Settings.AddGames}}, PGN olarak dışa aktarmak için {{label:Databases.Settings.ExportPGN}} veya veritabanını silmek için {{label:Common.Delete}} seçeneğini kullanın.
- {{label:Databases.Settings.AdvancedTools}} altında yinelenen oyuncu kayıtlarını birleştirmek için {{label:Databases.Settings.MergePlayers}} ya da oyunları temizlemek için {{label:Databases.Settings.RemoveDup}} ve {{label:Databases.Settings.RemoveEmpty}} seçeneklerini kullanın.

Veritabanı tablo görünümünde {{label:Common.Games}}, {{label:Databases.Card.Players}} ve {{label:Databases.Settings.Events}} arasında geçiş yapın:
- Oyunları arayın ve sıralayın, bir oyunu önizleyin (önizleme, göz düğmesiyle hamleleri gizleyebilir, [[setting:hide-preview-moves]]) veya analiz tahtasında açın. Diğer filtreler için {{label:Common.MoreOptions}} düğmesine tıklayın; bunlardan biri {{label:Databases.Game.Event}} (düzenli yapılan bir turnuvanın her edisyonu yılıyla listelenir). Filtreler gizliyken düğmedeki nokta, birinin ayarlı olduğunu gösterir. {{label:Databases.Game.SearchByPosition}}, {{label:Board.Tabs.Database}} panelinde orada kurduğunuz ya da oynadığınız pozisyon için bu veritabanının oyunlarını gösteren bir tahta açar.
- {{label:Databases.Card.Players}} bölümünde bir oyuncu seçerek {{label:Home.Personal.Overview}}, {{label:Home.Personal.Ratings}} ve {{label:Home.Personal.Openings}} (etkileşimli açılış ağacı) sekmelerini ve ayrıca {{label:Databases.FIDE.Info}} üzerinden FIDE bilgilerini görüntüleyin. {{label:Home.Personal.Openings}} sekmesindeki {{label:Databases.OpeningTree.Prepare}} düğmesi seçilen hattı, rengi ve {{label:Databases.OpeningTree.Since}} dönemini aktarır.
- Bir oyuncunun resmî FIDE ratinglerini görmek için {{label:Databases.FIDE.Info}} bölümünü açın ve doğru oyuncuyu {{label:Databases.FIDE.ThisIsThePlayer}} ile seçin. Studio seçimi hatırlar, güncel FIDE ratinglerini oyuncunun adının altında ve rating geçmişini {{label:Databases.FIDE.Info}} içinde gösterir. {{label:Databases.FIDE.Change}} ve {{label:Databases.FIDE.Unlink}} seçimi düzeltir.
- {{label:Databases.Settings.Events}} bölümünde turnuvaları ada göre arayın ve tarihe, oyuncu sayısına, oyun sayısına veya ortalama ELO'ya göre sıralayın. Oyunlarını görmek için bir turnuva seçin: bir oyunu açmak için çift tıklayın veya Enter'a basın; oyun bilgilerini düzenlemek için kaleme ({{label:Databases.Game.EditData}}) tıklayın veya F2'ye basın. Bir turnuvada {{label:Databases.Tournament.ShowInGameList}}, {{label:Common.Games}} listesini o turnuvaya göre filtrelenmiş olarak açar.

Bir oyuncunun kartında oyunlarını repertuvar dosyalarınızla karşılaştırmak için {{label:Home.Personal.Preparation}} sekmesini açın:
- Rakibin rengini, {{label:Databases.OpeningTree.Since}} dönemini ve (bağlı çevrimiçi hesaplar varsa) {{label:Databases.OpeningTree.OverTheBoard}}, {{label:Databases.OpeningTree.Online}} veya {{label:Databases.Preparation.Both}} seçeneğini belirleyin. Karşılaştırmayı yeniden çalıştırmak için {{label:Databases.Preparation.Refresh}} düğmesine tıklayın veya bu sekmenin rengini ve {{label:Databases.OpeningTree.Since}} dönemini kullanarak başlangıç konumunu analiz tahtasında açmak için {{label:Databases.OpeningTree.Prepare}} düğmesine tıklayın.
- Rakibin yalnızca nadiren oynadığı varyantları ve boşlukları gizlemek için {{label:Databases.Preparation.MinGames}} değerini artırın; dosyanız bu varyantları katlar ve antrenman onları dışarıda bırakır.
- Rakibin oynadığı varyantları ve {{label:Databases.Preparation.GapsTitle}} listesini inceleyin. Repertuvar dosyanızı o konumda diğer yan varyantlar gizli olarak açmak için bir satıra tıklayın; notasyon başlığında {{label:Notation.PreparationOpponentLines}} ile {{label:Notation.PreparationAllLines}} arasında geçiş yapın.
- Bu varyantlar üzerinde süreli bir alıştırma başlatmak için {{label:Databases.Preparation.TrainLines}} düğmesine tıklayın; yanıtlarınız normal aralıklı tekrar programını günceller.
- Yalnızca Lichess veya Chess.com hesabı olan bir rakibe hazırlanmak için [[page:library]] içinde {{label:Library.OnlineOpponent}} düğmesine tıklayarak hesabını arayın, oyunlarını indirin ve kartını doğrudan {{label:Home.Personal.Preparation}} sekmesinde açın (aynı hesabı tekrar girdiğinizde yeniden indirmeden açılır).

Analiz tahtasında açılış gezginini kullanmak için {{label:Board.Tabs.Database}} sekmesini açın:
- Kaynak menüsünde ve {{label:Board.Database.Compare}} içinde {{label:Board.Database.LichessAll}} veya {{label:Board.Database.LichessMaster}} seçin (Lichess çevrimiçi gezginleri için [[page:accounts]] sayfasında oturum açılmış bir Lichess hesabı gerekir).
- {{label:Board.Database.Stats}} (hamle istatistikleri) üstte, {{label:Board.Database.Games}} (eşleşen oyunlar) altta görünür; her iki bölge de gösterilirken yüksekliği paylaşmak için aradaki ayırıcıyı sürükleyin. Oyun listesini gizlemek veya göstermek için {{label:Board.Database.HideGames}} ya da {{label:Board.Database.ShowGames}} düğmesini, kaynak denetimlerini açıp kapatmak için ise ayarlar dişlisini kullanın — her ikisi de panel kendi kutucuğu olarak açıldığında panel başlığında, sekmelerdeyken üst denetim satırında yer alır. {{label:Board.Area.Notation}} sütunu tahta konumundan itibaren hamleleri gösterir ve sıradaki hamleyi kalın yazar.
- İki kaynağı yan yana görmek üzere {{label:Board.Database.Compare}} düğmesine tıklayın veya {{label:Board.Database.Local.Exact}} ve {{label:Board.Database.Local.Partial}} konum aramaları (piyon yapısı araması için {{label:Board.Database.Local.SimilarStructure}} ve özel kalıplar için {{label:Fen.Empty}} dahil) arasında geçiş yapmak üzere {{label:Board.Database.Local.Position}} menüsünü açın.
- Analiz tahtasında {{label:Board.Tabs.Database}} panelini ayrı bir alan olarak da gösterebilir ve {{label:Board.Area.ReturnToTabs}} ile sekmelere geri döndürebilirsiniz.
- {{label:Databases.OpeningTree.Prepare}} bir veritabanı oyuncusu için tahta açtığında gezgin referans veritabanınızla rakibin oyunlarının yanında ek bir sütun olarak başlar; bir sütunu gizlemek için {{label:Board.Database.RemoveReference}}, başka bir sütun eklemek için {{label:Board.Database.AddColumn}} düğmesine tıklayın.
