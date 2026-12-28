---
id: library-and-files
title: Dosyalar ve Kütüphane
summary: Çalışma alanı klasörü belirleme, PGN dosyaları oluşturup düzenleme, oyun açıp kaydetme ve çöp kutusunu yönetme.
source: 562e4aeca7da4565
---

[[page:library]] ({{label:SideBar.Library}}) sayfası çalışma alanı PGN dosyalarınızı (oyunlar, repertuvarlar, turnuvalar, bulmacalar ve diğer dosyalar) ve oyun veritabanlarınızı bir araya getirir.

Dosya oluşturmadan önce bir çalışma alanı klasörü seçin. Henüz bir klasör ayarlanmadıysa [[page:library]] sayfasında {{label:Files.ChooseFolder}} düğmesine tıklayın veya [[settings-category:directories]] altında [[setting:files-directory]] ({{label:Settings.Directories.Files}}) ayarını yapılandırın.

[[page:library]] sayfasında:
- Yeni bir PGN dosyası oluşturmak için {{label:Files.CreateFile}} düğmesine, dosyaları alt klasörlerde düzenlemek için {{label:Library.NewFolder}} -> {{label:Library.NewFolder.InFiles}} düğmesine tıklayın.
- Dosya türüne veya {{label:Library.GamesDatabase}} seçeneğine göre filtrelemek için {{label:Common.Search}} kutusunu ve {{label:Files.FileType}} açılır listesini kullanın.
- Oyunlarını önizlemek (önizleme, göz düğmesiyle hamleleri gizleyebilir, [[setting:hide-preview-moves]]), analiz tahtasında açmak veya {{label:Board.Action.More}} (⋯) -> {{label:Files.Rename}}, {{label:Files.Move}} ve {{label:Common.Delete}} işlemlerini uygulamak için bir dosya seçin.
- Bir dosyanın önizlemesindeki {{label:Board.Action.More}} (⋯) -> {{label:Databases.Settings.ExportPGN}}, dosyanın birebir aynı bir kopyasını (örneğin tüm varyantlarıyla bir repertuvarı) seçtiğiniz yere kaydeder.
- Hesaplarınızdan indirilen oyunlar ve arama dizini olan diğer PGN dosyaları için {{label:Collections.SearchGames}}, aynı oyunları filtrelerle ve oyuncu ile açılış istatistikleriyle veritabanı görünümünde gösterir. Listede böyle bir dosyaya çift tıklamak aynı görünümü açar. PGN dosyası asıl kaynak olarak kalır: orada yaptığınız değişiklikler bu dosyaya kaydedilir.
- Bir PGN dosyasını veya tek bir oyunu kopyalamak için bir veritabanının üzerine sürükleyin. Dosya yöneticisinden PGN dosyalarını içe aktarmak için bir veritabanının üzerine, tahta sekmeleri olarak açmak için ise başka herhangi bir yere bırakın.
- {{label:Library.NewFolder}} -> {{label:Library.NewFolder.InDatabases}} veritabanlarınız için bir klasör oluşturur. Veritabanlarını ve klasörleri içine sürükleyin ya da {{label:Files.Move}} kullanın. Klasörler, veritabanı klasörünüzdeki gerçek klasörlerdir. Kendi çevrimiçi oyunlarınızın yeni indirmeleri {{label:Library.Folders.OnlineGames}} klasörüne, bir rakibin oyunları {{label:Library.Folders.Opponents}} klasörüne gider; onları istediğiniz yere taşıyabilirsiniz.

Bir dosyayı analiz tahtasında düzenlerken:
- Değişiklikleri tahtanın üst çubuğundaki kaydet düğmesiyle (otomatik kaydetme kapalıyken, kullanılamıyorken veya başarısız olduğunda gösterilir), {{label:Menu.File}} -> {{label:Common.Save}} yoluyla veya {{label:Settings.Keybinds.Actions.SAVE_FILE}} kısayoluyla kaydedin.
- Açık dosyalardaki düzenlemelerin otomatik olarak kaydedilmesi için [[setting:auto-save]] ({{label:Settings.AutoSave}}) ayarını açın.
- Geçerli oyunu başka bir kütüphane dosyasına veya veritabanına kaydetmek için {{label:Menu.File}} -> {{label:Board.Database.Save}} (veya tahtanın üst çubuğundaki {{label:Board.Action.More}} -> {{label:Board.Database.Save}}) yolunu kullanın.

Bir dosyayı {{label:Files.Trash}} bölümüne taşımak onu hemen kalıcı olarak silmez. Bildirimdeki {{label:Common.Undo}} düğmesine hemen tıklayabilir veya bir dosyayı {{label:Files.Restore}}, {{label:Files.DeletePermanently}} ya da {{label:Files.EmptyTrash}} işlemleriyle yönetmek için [[page:library]] içindeki {{label:Files.Trash}} bölümüne kaydırabilirsiniz.

ChessRiddle hesabınız bağlıyken seçili PGN dosyalarını ve oyun veritabanlarını ChessRiddle üzerindeki özel Kütüphanenize senkronize etmek için [[page:library]] sayfasında {{label:Library.Sync.Action}} düğmesine tıklayın (en fazla 100 dosya, dosya başına 5 MB, 40.000 hamle ve 5.000 oyun). Düzenlemeler, ad değişiklikleri, seçim kaldırmalar ve silmeler otomatik olarak güncellenir; indirilen oyun geçmişleri yerel olarak kalır. Senkronizasyonu kapatırken ChessRiddle üzerindeki senkronize dosyaları tutabilir veya kaldırabilirsiniz. Dosyalarını başka bir bilgisayarda kullanmak için orada aynı hesapla oturum aç ve eşitlemeyi aç; diğer cihazlarındaki dosyalar eşitleme penceresinde listelenir ve {{label:Library.Sync.Remote.Get}} onları indirir. Bundan sonra bir cihazdaki değişiklikler diğerlerine ulaşır ve Studio ChessRiddle'ı her dakika kontrol eder. Bir dosya iki cihazda değiştirildiyse veya cihazında ve ChessRiddle'da aynı adlı ama farklı içerikli dosyalar varsa Studio hangi sürümün kalacağını sorar: {{label:Library.Sync.Conflict.UseWebsite}}, {{label:Library.Sync.Conflict.KeepMine}} veya {{label:Library.Sync.Conflict.KeepBoth}}. Başka bir veritabanı klasörü seçersen ve eşitlenmiş veritabanları orada değilse veritabanı eşitlemesi duraklar ve Studio ChessRiddle’daki kopyalarına ne olacağını sorar: {{label:Library.Sync.DatabaseFolder.Keep}} veya {{label:Library.Sync.DatabaseFolder.Remove}}. Web sitesi salt okunur kalır.
