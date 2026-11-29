---
id: ai-connections
title: Coach ve yapay zekâ bağlantıları
summary: Analiz tahtasındaki Coach ve Assistant özelliklerini etkinleştirmek için bir yapay zekâ sağlayıcısı veya yerel model bağlayın.
source: e3cd2c920609bcfa
---

Yapay zekâ bağlantıları hem Coach (analiz tahtasında) hem de Assistant için çalışır. Bağlantılarınızı [[settings-category:coach]] ({{label:Settings.AI}}) altında yönetin.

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
- Kişisel Coach eğitim planınızı, not defterinizi, eğitim günlüğünüzü, değerlendirmelerinizi ve incelenen oyunlarınızı bilir; eğitiminiz, oyunlarınız ve gelişiminiz hakkında sizinle konuşur.
- [[page:personal-coach]] ({{label:PersonalCoach.Intro.Title}}) sayfasındaki tanıtım kartından veya yan panelin {{label:PersonalCoach.Title}} modundan {{label:PersonalCoach.TurnOn}} ile her yapay zekâ bağlantısı için ayrı açın. [[settings-category:coach]] ({{label:Settings.AI}}) → [[setting:coach-personal]] ({{label:Settings.Coach.PersonalCoach}}) altından her bağlantı için kapatın.
- Açmadan önce Studio, her sorunun o bağlantının sağlayıcısına neler gönderdiğini listeleyen bir bildirim gösterir: sorunuz ve geçerli konuşma; Coach notları; eğitim planınız; odaktaki ilkeleriniz; eğitim günlüğünüz ve değerlendirmeleriniz; Coach tarafından bakılan not defteri kayıtları ve oyun notları; tarihler, sonuçlar ve rakip adlarıyla incelenen oyunlarınızın özeti; ayrıca açık sayfada görünenler. Studio her soruda açık sayfada ne göründüğünü Coach'a bildirir.
- Açtıktan sonra üst çubuktaki {{label:Navigation.AskCoach}} düğmesine tıklayarak analiz tahtası dışındaki her sayfanın yanında yan paneli {{label:PersonalCoach.Title}} modunda açın (üstteki anahtar {{label:PersonalCoach.Title}} ile {{label:Assistant.Title}} arasında geçiş yapar) veya [[page:coach]] ({{label:SideBar.Coach}}) sayfasını açın. Analiz tahtasında {{label:Navigation.AskCoach}}, konum hakkında yanıt veren tahtanın {{label:Board.Tabs.Coach}} panelini açar.
- Coach, [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) içinde {{label:Coach.Notebook.Tab.CoachNotes}} sekmesinde "{{label:Coach.Notebook.Badge.WrittenByCoach}}" işaretiyle not tutar. Bir değişikliği geri almak için yanıtın altındaki veya {{label:Coach.Notebook.Tab.CoachNotes}} içindeki {{label:Coach.Notebook.Changes.Action.Undo}} düğmesine tıklayın.
- Yalnızca eğitim planı önerir; planı [[page:coach-training]] ({{label:Coach.Section.Training}}) içinde {{label:PersonalCoach.Proposal.Review}} ile açıp kendiniz kaydedersiniz. Konuşmanız pencere kapandıktan sonra saklanmaz.
