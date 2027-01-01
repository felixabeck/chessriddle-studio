---
id: ai-connections
title: Coach ve yapay zekâ bağlantıları
summary: Coach özelliğini etkinleştirmek için bir yapay zekâ sağlayıcısı veya yerel model bağlayın.
source: 20317703c58b4ebd
---

Yapay zekâ bağlantıları Coach’u her sayfada ve tahtada çalıştırır. Ona satrancınızı veya Studio’nun nasıl çalıştığını sorun. Bağlantılarınızı [[settings-category:coach]] ({{label:Settings.AI}}) altında yönetin.

Bir bağlantı, [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) içinde bir dersin konumunu bir resimden de okuyabilir: yalnızca resim gönderilir, her bağlantı için bir kez soran bir bildirimden sonra.

Bağlantı eklemek için [[settings-category:coach]] içinde şu seçeneklerden birini seçin:
- {{label:Settings.Coach.SignIn.ChatGpt}}: tarayıcıda ChatGPT hesabınızla oturum açın. ChatGPT Plus veya Pro planı gerekir: ChatGPT, diğer uygulamaların ücretsiz hesap kullanmasına izin vermez.
- {{label:Settings.Coach.SignIn.Grok}}: bir cihaz kodu kullanarak Grok ile oturum açın (resmî olmayan).
- {{label:Settings.Coach.Connections.Add}}: OpenAI uyumlu bir temel adres ve isteğe bağlı bir API anahtarı girin. OpenAI, Google Gemini, DeepSeek, Qwen, OpenRouter, Ollama ve LM Studio için hazır ayarlar mevcuttur. Antrenör her soruyla birlikte, sizin sözlerinizden önce, 20.000'den fazla token gönderir. Bu yüzden Ollama veya LM Studio'daki yerel bir modelin en az 64.000 token bağlam uzunluğuna ihtiyacı vardır; bunu o programda ayarlarsınız. Daha azıyla sorular başarısız olur ya da model bir kısmını hiç görmez.

Anahtarlar ve oturum açma bilgileri bilgisayarınızın sistem anahtarlığında saklanır. En az bir bağlantı kaydedildiğinde Coach, {{label:Menu.Help}} menüsünde ({{label:Navigation.AskCoach}}) ve gezinme satırında ({{label:Navigation.AskCoach}}) görünür.

Bağlantıyı, modeli ve akıl yürütme düzeyini [[setting:coach-model]] ({{label:Settings.Coach.Model}}) içinde seçin. Coach bu seçimle yanıt verir. {{label:Coach.Send}} yanındaki model düğmesi hangi modelin yanıt verdiğini gösterir ve aynı seçimi değiştirir; {{label:Coach.NewConversation}} hemen yanında yer alır.

Bir bağlantıyı doğrulamak ve kullanılabilir modellerini listelemek için {{label:Settings.Coach.Connection.Check}} düğmesini veya kaldırmak için {{label:Settings.Coach.Connection.Remove}} düğmesini kullanın.

Analiz tahtasında Coach özelliğini kullanmak için:
- {{label:Board.Tabs.Coach}} sekmesini açın (veya {{label:Settings.Keybinds.Actions.COACH_TAB}} kısayoluna basın).
- Coach, analiz varyantlarını doğrulamak için yerel bir satranç motoruna ihtiyaç duyar. Hangi motorun kullanılacağını [[setting:coach-engine]] ({{label:Settings.Coach.Engine}}) ayarından seçin veya [[page:engines]] ({{label:SideBar.Engines}}) sayfasından bir motor yükleyin.
- Tahtadaki konumu, oyunun tamamını veya antrenmanınızı sorun. Coach, konumu yalnızca sorunuz gerektirdiğinde motorla kontrol eder.
- Coach yanıtlarındaki hamle hatlarının üzerine gelerek veya tıklayarak oyunu değiştirmeden mini bir tahtada önizleyebilirsiniz. Bir hattı varyasyon olarak eklemek için yanındaki {{label:Coach.InsertLine}} düğmesine tıklayın.

Antrenörün bildikleri ve yaptıkları:
- Antrenör eğitim planınızı ve materyallerinizi, not defterinizi, eğitim günlüğünüzü, değerlendirmelerinizi ve incelenen oyunlarınızı bilir; eğitiminiz, oyunlarınız ve gelişiminiz hakkında sizinle konuşur. Puanınız için okuduğu incelenen oyunlar arasından her site ve zaman kontrolü için en yeni puanlı oyunu, o oyunun tarihiyle birlikte kullanır; böylece eski bir puan eski olarak görünür. Her eğitim materyalinin başlığını, türünü, alanını, notunu, kaynağını, serisini, durumunu ve onunla kaydettiğiniz süreyi bilir, konumunu asla bilmez ve materyalin kendisini açamaz. Bir materyale dosya eklediğinizde Antrenör onda arama yapabilir ve bir sorunun gerektirdiği bölümleri okuyabilir.
- Antrenör bildirimini her yapay zeka bağlantısı için bir kez kabul edin: bir bağlantıyla gönderdiğiniz ilk soru bildirimi açar ve {{label:PersonalCoach.Notice.Accept}} düğmesine tıklamak soruyu gönderir (öncesinde hiçbir şey gönderilmez). Bildirim, o bağlantının sağlayıcısına neyin gönderildiğini listeler; aynı liste bu sayfanın sonundadır. Bildirimi önceden [[page:personal-coach]] ({{label:PersonalCoach.Intro.Title}}) tanıtım kartındaki {{label:PersonalCoach.ShowNotice}} ile ya da bir içe aktarma iletişim kutusu veya başlatılan bir işlem henüz kabul etmemiş bir bağlantı için sunduğunda da açabilirsiniz. Bir bağlantı için Antrenörü durdurmak üzere bağlantıyı [[settings-category:coach]] ({{label:Settings.AI}}) altından kaldırın. Yeni bir bildirim metni gönderilenleri değiştirdiğinde, Antrenör bir sonraki sorunuzdan önce bir kez daha sorar; tanıtım kartı ve Antrenör paneli bunu belirtir.
- Üst çubuktaki {{label:Navigation.AskCoach}} düğmesine tıklayarak analiz tahtası dışındaki her sayfanın yanında yan paneli Coach ile açın veya [[page:coach]] ({{label:SideBar.Coach}}) sayfasını açın. Analiz tahtasında {{label:Navigation.AskCoach}}, tahtanın {{label:Board.Tabs.Coach}} panelini açar. Orada aynı Koç aynı sohbetle karşındadır: oyunu da görür, varyantları motorla kontrol eder ve varyantlarını oyuna ekleyebilirsin. Varyantları denetlemek için bir motora ihtiyaç duyar. Koç oyundan bir hamle andığında, ona tıklamak tahtayı o hamleye getirir. Yan panelin üstündeki {{label:Board.SecondWindow.Move}} ile Koç ikinci bir pencereye taşınır ve tahtalar ile sayfalar arasında geçerken orada kalır. Soruları ve yanıtları seçip kopyalayabilirsin. Sohbet oyuna değil pencereye aittir. Studio onu bu bilgisayarda saklar, bu yüzden yeniden başlatınca yine açıktır. {{label:Coach.NewConversation}} yanındaki {{label:Coach.Conversations}} önceki konuşmalarınızı açmanız, yeniden adlandırmanız veya silmeniz için günlere göre listeler, uzun listede arama da vardır; açtığınız önceki bir konuşma o anda açık olan oyunu okur.
- Yan paneli ilk kez açtığınızda, Coach'un henüz sizinle ilgili notu yoksa bir kart Coach'un sizi tanımasını önerir: {{label:PersonalCoach.Setup.Start}} hedefiniz, zamanınız ve nasıl çalıştığınız hakkında birkaç kısa soru başlatır, bunlardan herhangi birini atlayabilirsiniz, ardından Coach bir antrenman planı önerebilir. {{label:PersonalCoach.Setup.NotNow}} kartı kaldırır, {{label:PersonalCoach.Setup.Button}} ise soruları daha sonra başlatır.
- [[page:coach]] → {{label:Coach.Section.MyGames}} içinde {{label:Coach.Insights.AskCoach}}, Koça bölümün gösterdiği oyunlarda neyin tekrar ettiğini, bölümün zaman aralığı ve filtreleriyle sorar; Koç her oyun için bir satır okur, en fazla 100. [[page:coach-training]] içindeki en yeni haftalık ve en yeni aylık değerlendirmede {{label:Coach.Training.Review.Discuss}} o değerlendirmeyi konuşur. İkisi de bir yapay zeka bağlantısı varken görünür.
- Koça oynadığınız oyunlar hakkında sorun; örneğin son oyunlarınız, birine karşı bir oyun ya da bir açılışta veya belirli bir dönemde oynanan bir oyun: Koç onları incelenen oyunlarınız arasında bulur ve sorunun gerektirdiklerini yorumlarınız, inceleme ve oyun notunuzla birlikte okur. Çalışırken oyunlarınıza ne zaman göz attığını ve hangi oyunu okuduğunu gösterir. Yalnızca incelenen oyunlar bulunabilir: yeterince uzun, çok uzun olmayan ve inceleme döneminin içinde kalan oyunlar. Koç bir yanıtta oyunlarınızdan birini andığında, yanındaki bir düğme oyunu incelemesiyle birlikte açar.
- Oyunlarınızdan biri henüz incelenmediyse Koç nedenini söyleyebilir ve Koçtan oyunu inceletmesini isteyebilirsiniz: bir seferde en fazla 20 oyun, 12 aydan eski oyunlar ve otomatik inceleme kapalıyken de. Motorunuz bunları bu bilgisayarda arka planda, diğer tüm oyunlardan önce inceler. Sonucun üzerinden geçmek için daha sonra Koça yeniden sorun. Yalnızca kendi oynadığınız oyunlar bu şekilde incelenebilir.
- Antrenör sizin hakkınızdaki hafızasını [[page:coach]] → {{label:Coach.Section.Profile}} ({{label:Coach.Profile.Title}}) içinde tutar: profiliniz ve kendiliğinden güncel tuttuğu, her soruda okuduğu {{label:Coach.Profile.CoachNotesTitle}}. Satranç geçmişiniz de oradadır; Antrenör onu bir soru gerektirdiğinde okur. Siz istediğinizde veya bunu konuştuktan sonra Antrenör kendi not defteri kayıtlarınızı da değiştirir; bunlar "{{label:Coach.Notebook.Badge.ChangedByCoach}}" olarak işaretlenir. Ayrıca ona gönderdiğiniz metinden antrenman materyalleri oluşturur. Bir değişikliği geri almak için bir yanıtın veya {{label:Coach.Profile.CoachNotesTitle}} bölümünün altında {{label:Coach.Notebook.Changes.Action.Undo}} öğesine tıklayın. [[page:coach]] → {{label:Coach.Section.MyGames}} içindeki {{label:Coach.WriteAccess.Title}} altında {{label:Coach.WriteAccess.GameNotes}} açık olduğu sürece oyun notlarını da kendisi yazar: sizin yazdığınız bir nota ekleme yapar ve kendi metninizi yalnızca onay verirseniz değiştirir. Bir yanıt birden fazla değişiklik yaptıysa {{label:Coach.Notebook.Changes.Action.UndoAll}} hepsini birlikte geri alır.
- Elle yapabildiğiniz şeyleri Antrenör istediğinizde yapar ve isteğiniz yeterlidir: odaktaki ilkeler, arşivlenmiş kayıtlar, hata türleri, not defteri kayıtlarını silmek, bir oyunu, sayfayı veya antrenörü açmak, bir alıştırma oturumu başlatmak ve Studio'nun bu sayfanın sonundaki listede adı geçen ayarlarını değiştirmek. {{label:Coach.WriteAccess.Title}} altındaki üç anahtar, bunların dışında ne yazabileceğini sınırlar; başlangıçta hepsi açıktır. {{label:Coach.WriteAccess.GameComments}} açıkken Antrenör, istediğinizde kayıtlı oyunlarınıza ve repertuvarlarınıza yorum, varyant ve hamle sembolü yazar, oyunlarınızın bilgilerini değiştirir ve oyun, varyant, bölüm ve repertuvar dosyası ekler. Oyun notlarını yalnızca {{label:Coach.WriteAccess.GameNotes}} açıkken siler, eğitim materyallerini yalnızca {{label:Coach.WriteAccess.Training}} açıkken değiştirir veya siler. Değişikliklerini geri alabilirsiniz; yeni bir repertuvar dosyası ile kendiniz geri çevirdiğiniz ayarlar ve hangi oyunların sizin sayıldığı hariç. Asla dosya veya veritabanı silmez, oynadığınız hamleleri değiştirmez, para harcamaz ve kendi bağlantılarını ve anahtarlarını değiştirmez. Yapay zeka bağlantınızın sağlayıcısına gidenler dışında yalnızca bir durumda Studio dışına veri gönderir: Ondan repertuvarınızı kontrol etmesini istediğinizde Studio, repertuvarınızdaki konumları ChessDB'ye gönderir ve siz bir bildirimi kabul etmeden hiçbir şey gönderilmez. Repertuvar egzersizindeki, ChessRiddle Training'deki, çevrimdışı bulmacalardaki, oyun sonu antrenöründeki ve koordinat antrenöründeki alıştırma oturumlarınızı okur. Başka bir addaki ya da başka bir veritabanındaki oyunların sizin olduğunu söylediğinizde adı ekler ya da kaynağı [[page:coach]] içinde {{label:Coach.YourGames.Title}} altında açar; bunu orada kendiniz geri alırsınız. ChessBase açılış kitaplarınızın bir konumda ne verdiğini ona sorun: yalnızca açılış gezginine eklediğiniz kitapları ({{label:Board.Database.OpeningBooks}}) okur, başkasını okumaz.
- {{label:Coach.WriteAccess.Title}} altında {{label:Coach.WriteAccess.Training}} için yazma erişimi açıkken, başlangıçta olduğu gibi, Antrenör antrenman planlarını kendisi kaydeder. Kapalıyken yalnızca önerir; planı [[page:coach-training]] ({{label:Coach.Section.Training}}) içinde {{label:PersonalCoach.Proposal.Review}} ile açıp kendiniz kaydedersiniz.
- Bir yanıtı dinlemek için altındaki hoparlöre ({{label:CoachVoice.Read}}) tıklayın. Studio ilk seferde konuşma programını ve yanıtın dili için bir sesi indirmeyi önerir; henüz her dilin bir sesi yoktur. [[setting:coach-read-aloud]] ({{label:Settings.Coach.ReadAloud}}) yanıtların ne zaman kendiliğinden okunacağını, [[setting:coach-voice-speed]] ({{label:Settings.Coach.VoiceSpeed}}) ise ne kadar hızlı okunacağını belirler. Ses bu bilgisayarda çalışır.
- Sorunuzu söylemek için soru alanının yanındaki mikrofona ({{label:CoachVoice.Input.Start}}) tıklayın; bitirmek için yeniden tıklayın veya Enter tuşuna basın. Bir kayıt en fazla 2 dakika sürer. Studio söylediklerinizi bu bilgisayarda yazıya döker ve alana yerleştirir; metni orada değiştirebilirsiniz. Metin ancak siz gönderdiğinizde gönderilir. Kayıt saklanmaz.

**{{label:PersonalCoach.Notice.Title}}**

{{label:PersonalCoach.Notice.EveryQuestion.Title}}:
- {{label:PersonalCoach.Notice.EveryQuestion.Conversation}}
- {{label:PersonalCoach.Notice.EveryQuestion.Pictures}}
- {{label:PersonalCoach.Notice.EveryQuestion.Profile}}
- {{label:PersonalCoach.Notice.EveryQuestion.Notes}}
- {{label:PersonalCoach.Notice.EveryQuestion.Log}}
- {{label:PersonalCoach.Notice.EveryQuestion.Calendar}}
- {{label:PersonalCoach.Notice.EveryQuestion.Materials}}
- {{label:PersonalCoach.Notice.EveryQuestion.Games}}
- {{label:PersonalCoach.Notice.EveryQuestion.Overview}}
- {{label:PersonalCoach.Notice.EveryQuestion.Page}}

{{label:PersonalCoach.Notice.LookUp.Title}}:
- {{label:PersonalCoach.Notice.LookUp.Notebook}}
- {{label:PersonalCoach.Notice.LookUp.Background}}
- {{label:PersonalCoach.Notice.LookUp.Games}}
- {{label:PersonalCoach.Notice.LookUp.Repertoire}}
- {{label:PersonalCoach.Notice.LookUp.RepertoireCheck}}
- {{label:PersonalCoach.Notice.LookUp.PracticeSessions}}
- {{label:PersonalCoach.Notice.LookUp.AccountPuzzles}}
- {{label:PersonalCoach.Notice.LookUp.TrainingOptions}}
- {{label:PersonalCoach.Notice.LookUp.Settings}}
- {{label:PersonalCoach.Notice.LookUp.StudioHelp}}
- {{label:PersonalCoach.Notice.LookUp.OwnGames}}
- {{label:PersonalCoach.Notice.LookUp.Databases}}
- {{label:PersonalCoach.Notice.LookUp.OpeningBooks}}
- {{label:PersonalCoach.Notice.LookUp.File}}
- {{label:PersonalCoach.Notice.LookUp.Engine}}

{{label:PersonalCoach.Notice.Board.Title}}:
- {{label:PersonalCoach.Notice.Board.Position}}
- {{label:PersonalCoach.Notice.Board.Repertoire}}
- {{label:PersonalCoach.Notice.Board.Review}}
- {{label:PersonalCoach.Notice.Board.Engine}}

{{label:PersonalCoach.Notice.OnStart.Title}}:
- {{label:PersonalCoach.Notice.OnStart.Job}}
- {{label:PersonalCoach.Notice.OnStart.ImportNotes}}
- {{label:PersonalCoach.Notice.OnStart.GameNotes}}
- {{label:PersonalCoach.Notice.OnStart.TrackingSheet}}
- {{label:PersonalCoach.Notice.OnStart.Picture}}
- {{label:PersonalCoach.Notice.OnStart.PracticeFeedback}}
