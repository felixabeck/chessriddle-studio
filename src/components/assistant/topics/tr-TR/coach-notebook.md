---
id: coach-notebook
title: Antrenör: defteriniz
summary: Kendi satranç ilkelerinizi, konum derslerinizi ve çalışma notlarınızı günlük yedeklemeler ve Markdown dışa aktarımıyla Studio'da tutun.
source: 6a6c0ad25072eb30
---

Kendi satranç ilkelerinizi, konum derslerinizi ve çalışma notlarınızı tek yerde toplamak için [[page:coach]] ({{label:SideBar.Coach}}) sayfasını açın ve [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}) bölümüne geçin. Defter boş başlar, bu bilgisayarda kalır ve yapay zeka bağlantısı olmadan çalışır.

Defterde sayaçlı üç sekme vardır:
- {{label:Coach.Notebook.Tab.Principles}}: uygulamak istediğiniz kurallar ve alışkanlıklar. {{label:Coach.Notebook.Focus.Heading}} altında en üstte görünmeleri için en fazla beş ilkeyi odağa alın. Studio yaklaşık üç ilke önerir; bir ilkeyi arşivlemek onu odaktan çıkarır.
- {{label:Coach.Notebook.Tab.Lessons}}: isteğe bağlı bir hamle dizisi ve notlar içeren kilit konumlar. Bu konumu ve devam yolunu yeni bir analiz sekmesinde açmak için ders kartındaki {{label:Coach.Notebook.Action.OpenInAnalysis}} düğmesine tıklayın.
- {{label:Coach.Notebook.Tab.Notes}}: serbest çalışma notları, değerlendirmeler ve hatırlatmalar.

Yeni kayıt eklemek için {{label:Coach.Notebook.Action.New}} düğmesine veya düzenlemek için karttaki {{label:Coach.Notebook.Action.Edit}} düğmesine tıklayın:
- Kartları grup başlıkları altında toplamak için isteğe bağlı bir grup etiketi girin; grupsuz kayıtlar önce gelir. Mevcut grup adları öneri olarak sunulur.
- Notları hafif biçimlendirmeli düz metin olarak yazın: paragraflar, `-` ve `1.` listeleri, `**kalın**`, `*italik*` ve ters tırnak içinde satır içi kod.
- Başlık, notlar, grup veya kaynağa göre süzmek için arama kutusunu kullanın.
- Eski kayıtları gizlemek için {{label:Coach.Notebook.Action.Archive}} kullanın, tekrar görmek için {{label:Coach.Notebook.ShowArchived}} seçeneğini açın ve geri almak için {{label:Coach.Notebook.Action.Restore}} düğmesine tıklayın. {{label:Coach.Notebook.Action.Delete}} bir kez onay ister ve kalıcı olarak siler.

Bir konumu doğrudan analiz tahtasından kaydetmek için üst çubukta {{label:Board.Action.More}} menüsünü açın ve {{label:Board.Action.SavePositionToNotebook}} seçeneğini seçin. Studio oyunu değiştirmeden seçili konumu, tahta yönünü, en fazla on sonraki hamleyi ve oyun başlıklarından bir kaynağı önceden doldurur.

Dışa aktarmak veya yedekleri görmek için {{label:Coach.Notebook.Menu.Label}} menüsünü açın:
- Tüm etkin kayıtları ve arşivlenen kayıtların bulunduğu bir eki tek bir Markdown belgesine kaydetmek için {{label:Coach.Notebook.Menu.Export}} seçeneğini seçin.
- Studio her gün ilk değişiklikten önce otomatik olarak günlük yedek alır ve en yeni yedi yedeği saklar. Menüde son yedeğin tarihi görünür.
- Defter dosyası zarar görürse Studio dosyaya dokunmaz ve iki kurtarma seçeneği sunar: en yeni geçerli yedeği geri yüklemek veya {{label:Coach.Notebook.Recovery.StartEmpty}} seçmek. Her iki işlem de hasarlı dosyayı ayrı bir kopya olarak saklar.
