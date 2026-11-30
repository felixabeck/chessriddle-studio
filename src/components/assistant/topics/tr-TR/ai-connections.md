---
id: ai-connections
title: Coach ve yapay zekâ bağlantıları
summary: Analiz tahtasındaki Coach ve Assistant özelliklerini etkinleştirmek için bir yapay zekâ sağlayıcısı veya yerel model bağlayın.
source: b1f02bf70009b757
---

Yapay zekâ bağlantıları hem Coach (analiz tahtasında) hem de Assistant için çalışır. Bağlantılarınızı [[settings-category:coach]] ({{label:Settings.AI}}) altında yönetin.

Bir bağlantı, [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) içinde bir dersin konumunu bir resimden de okuyabilir: yalnızca resim gönderilir, her bağlantı için bir kez soran bir bildirimden sonra.

Bağlantı eklemek için [[settings-category:coach]] içinde şu seçeneklerden birini seçin:
- {{label:Settings.Coach.SignIn.ChatGpt}}: tarayıcıda ChatGPT hesabınızla oturum açın.
- {{label:Settings.Coach.SignIn.Grok}}: bir cihaz kodu kullanarak Grok ile oturum açın (resmî olmayan).
- {{label:Settings.Coach.Connections.Add}}: OpenAI uyumlu bir temel adres ve isteğe bağlı bir API anahtarı girin. OpenAI, Google Gemini, DeepSeek, Qwen, OpenRouter, Ollama ve LM Studio için hazır ayarlar mevcuttur.

Anahtarlar ve oturum açma bilgileri bilgisayarınızın sistem anahtarlığında saklanır. En az bir bağlantı kaydedildiğinde Assistant, {{label:Menu.Help}} menüsünde ({{label:Menu.Help.Assistant}}) ve gezinme satırında ({{label:Navigation.Assistant}}) görünür.

Bağlantıyı, modeli ve akıl yürütme düzeyini [[setting:coach-model]] ({{label:Settings.Coach.Model}}) içinde seçin. Hem Coach hem de Assistant bu tek seçimle yanıt verir. Her iki panelde de {{label:Coach.Send}} yanındaki model düğmesi hangi modelin yanıt verdiğini gösterir ve aynı seçimi değiştirir; {{label:Coach.NewConversation}} hemen yanında yer alır.

Bir bağlantıyı doğrulamak ve kullanılabilir modellerini listelemek için {{label:Settings.Coach.Connection.Check}} düğmesini veya kaldırmak için {{label:Settings.Coach.Connection.Remove}} düğmesini kullanın.

Analiz tahtasında Coach özelliğini kullanmak için:
- {{label:Board.Tabs.Coach}} sekmesini açın (veya {{label:Settings.Keybinds.Actions.COACH_TAB}} kısayoluna basın).
- Coach, analiz varyantlarını doğrulamak için yerel bir satranç motoruna ihtiyaç duyar. Hangi motorun kullanılacağını [[setting:coach-engine]] ({{label:Settings.Coach.Engine}}) ayarından seçin veya [[page:engines]] ({{label:SideBar.Engines}}) sayfasından bir motor yükleyin.
- Geçerli konum hakkında sorular sorun. Bir bağlantıya ilk mesajı göndermeden önce Studio, gönderilen verileri (konum, geçerli oyunun PGN'i, motor analizi, seçiliyse referans veritabanı hamle istatistikleri ve eşleşen repertuvar hatları) listeleyen bir bildirim gösterir.
- Coach yanıtlarındaki hamle hatlarının üzerine gelerek veya tıklayarak oyunu değiştirmeden mini bir tahtada önizleyebilirsiniz. Bir hattı varyasyon olarak eklemek için yanındaki {{label:Coach.InsertLine}} düğmesine tıklayın.

Kişisel Coach özelliğini kullanmak için:
- Kişisel Coach eğitim planınızı ve materyallerinizi, not defterinizi, eğitim günlüğünüzü, değerlendirmelerinizi ve incelenen oyunlarınızı bilir; eğitiminiz, oyunlarınız ve gelişiminiz hakkında sizinle konuşur. Puanınız için okuduğu incelenen oyunlar arasından her site ve zaman kontrolü için en yeni puanlı oyunu, o oyunun tarihiyle birlikte kullanır; böylece eski bir puan eski olarak görünür. Her eğitim materyalinin başlığını, türünü, alanını, notunu, bitirip bitirmediğinizi ve onunla kaydettiğiniz süreyi bilir, konumunu asla bilmez ve materyalin kendisini açamaz.
- [[page:personal-coach]] ({{label:PersonalCoach.Intro.Title}}) sayfasındaki tanıtım kartından veya yan panelin {{label:PersonalCoach.Title}} modundan {{label:PersonalCoach.TurnOn}} ile her yapay zekâ bağlantısı için ayrı açın. [[settings-category:coach]] ({{label:Settings.AI}}) → [[setting:coach-personal]] ({{label:Settings.Coach.PersonalCoach}}) altından her bağlantı için kapatın.
- Açmadan önce Studio, her sorunun o bağlantının sağlayıcısına neler gönderdiğini listeleyen bir bildirim gösterir: sorunuz ve geçerli konuşma; Coach notları; eğitim planınız; odaktaki ilkeleriniz; her seansın materyaliyle birlikte eğitim günlüğünüz ve değerlendirmeleriniz; notları, bitip bitmedikleri ve her biriyle kaydedilen süreyle birlikte eğitim materyalleriniz; Coach tarafından bakılan not defteri kayıtları ve oyun notları; tarihleri, sonuçları, rakip adlarını, iki oyuncunun puanlarını ve oyunun nerede oynandığını (Lichess, Chess.com veya başka bir yer) içeren ve her site ile zaman kontrolü için en yeni puanınızı gösteren incelenen oyunlarınızın özeti; ayrıca açık sayfada görünenler. Studio her soruda açık sayfada ne göründüğünü Coach'a bildirir. Bir analiz tahtasından sorduğunda soru ayrıca konumu, yorumlarınla birlikte oyunu, repertuvar dosyalarının o konumdan ne oynadığını, oyunun incelemesini ve oyun notunu, motorun ve bu bilgisayardaki referans veritabanının konum hakkında söylediklerini de gönderir.
- Açtıktan sonra üst çubuktaki {{label:Navigation.AskCoach}} düğmesine tıklayarak analiz tahtası dışındaki her sayfanın yanında yan paneli {{label:PersonalCoach.Title}} modunda açın (üstteki anahtar {{label:PersonalCoach.Title}} ile {{label:Assistant.Title}} arasında geçiş yapar) veya [[page:coach]] ({{label:SideBar.Coach}}) sayfasını açın. Analiz tahtasında {{label:Navigation.AskCoach}}, konum hakkında yanıt veren tahtanın {{label:Board.Tabs.Coach}} panelini açar. Orada aynı Koç aynı sohbetle karşındadır: oyunu da görür, varyantları motorla kontrol eder ve varyantlarını oyuna ekleyebilirsin. Tahtada bir motora ihtiyaç duyar. Sohbet oyuna değil pencereye aittir ve yeniden başlatınca kaybolur; {{label:Board.Tabs.Coach}} panelinin önceden bir sekmeyle sakladığı sohbet, kişisel Koçu kapattığında geri gelir.
- [[page:coach]] → {{label:Coach.Section.MyGames}} içinde {{label:Coach.Insights.AskCoach}}, Koça bölümün gösterdiği oyunlarda neyin tekrar ettiğini, bölümün zaman aralığı ve filtreleriyle sorar; Koç her oyun için bir satır okur, en fazla 100. [[page:coach-training]] içindeki en yeni haftalık ve en yeni aylık değerlendirmede {{label:Coach.Training.Review.Discuss}} o değerlendirmeyi konuşur. İkisi de yalnızca kişisel Koç açıkken görünür.
- Coach, [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) içinde {{label:Coach.Notebook.Tab.CoachNotes}} sekmesinde "{{label:Coach.Notebook.Badge.WrittenByCoach}}" işaretiyle not tutar. Bir değişikliği geri almak için yanıtın altındaki veya {{label:Coach.Notebook.Tab.CoachNotes}} içindeki {{label:Coach.Notebook.Changes.Action.Undo}} düğmesine tıklayın.
- Yalnızca eğitim planı önerir; planı [[page:coach-training]] ({{label:Coach.Section.Training}}) içinde {{label:PersonalCoach.Proposal.Review}} ile açıp kendiniz kaydedersiniz. Konuşmanız pencere kapandıktan sonra saklanmaz.
