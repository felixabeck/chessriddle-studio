---
id: chess-books
title: Satranç kitapları (PDF)
summary: Bir satranç kitabını PDF olarak tahtanın yanında açın, pozisyonunu tahtaya almak için bir diyagrama tıklayın ve analiz edin.
source: 622f521b79d6a351
---

Bir satranç kitabı açmak için {{label:Menu.File}} -> {{label:Menu.File.OpenBook}} seçin veya [[page:new-tab]] sayfasında {{label:Home.Card.OpenBook.Button}} düğmesine tıklayın ve bir PDF dosyası seçin. Kitap bir analiz sekmesinde açılır: solda tahta, sağda {{label:Board.Tabs.Book}} panelinde sayfalar. Studio, kaldığınız sayfayı yeniden başlattıktan sonra da hatırlar.

- Studio her sayfadaki diyagramları kendisi bulur. Çerçevesini görmek için işaretçiyi bir diyagramın üzerine getirin ve tıklayın.
- Bir diyagramın çerçevesi yoksa {{label:Book.SelectDiagram}} düğmesine tıklayın ve etrafına bir çerçeve çizin.
- Bir iletişim kutusu tanınan pozisyonu gösterir. Kitapla karşılaştırın, gerekirse kareleri düzeltin, hamle sırasının kimde olduğunu seçin ve {{label:Book.Dialog.Analyse}} düğmesine tıklayın. Kitap tahtayı siyahın tarafından gösteriyorsa önce {{label:Book.Dialog.TurnBoard}} düğmesine tıklayın.
- Pozisyon, bu sekmenin tahtasındaki oyunun yerini alır. Oyunda kaydedilmemiş değişiklikler varsa Studio önce sorar.
- Tanıma bu bilgisayarda çalışır ve yapay zekâ bağlantısı gerektirmez. [[settings-category:coach]] içinde bir yapay zekâ bağlantısıyla iletişim kutusu diyagramı yapay zekâyla da okuyabilir. İlk okumadan önce Studio ne gönderdiğini söyler.
- Bir yapay zekâ bağlantısıyla {{label:Book.Dialog.AnalyseWithMoves}}, kitabın diyagramdan sonra verdiği hamleleri de diyagramın sayfasından ve metin orada devam ediyorsa sonraki sayfadan okur. Studio her hamleyi kontrol eder: oynanamayan bir hamle kendi varyantını bitirir ve "Kitapta belirsiz" yorumu olarak kalır. İlk okumadan önce Studio ne gönderdiğini söyler.
- Kitabın dosyası taşındıysa veya yeniden adlandırıldıysa panel {{label:Book.OpenAgain}} seçeneğini sunar.
