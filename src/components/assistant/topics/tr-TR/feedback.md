---
id: feedback
title: Geri bildirim, kayıtlar, kaydedilmiş veriyi silme ve güncellemeler
summary: Geri bildirim gönderme, uygulama kayıtlarını açma, kaydedilmiş veriyi yeniden yükleme veya silme, uygulama sürüm bilgisini kontrol etme ve güncellemeleri yükleme.
source: d54fc43e08ba6e57
---

Bir hata bildirmek, özellik önermek, övgü göndermek veya diğer geri bildirimleri doğrudan geliştiriciyle paylaşmak için [[feedback]] ({{label:Menu.Help.SendFeedback}}) kullanın.

Geri bildirim formunu istediğiniz zaman gezinme satırındaki {{label:Navigation.Feedback}} düğmesinden veya {{label:Menu.Help}} -> {{label:Menu.Help.SendFeedback}} menüsünden açabilirsiniz.

Geri bildirim formunda bir tür seçebilir ({{label:Feedback.Type.Bug}}, {{label:Feedback.Type.Suggestion}}, {{label:Feedback.Type.Praise}} veya {{label:Feedback.Type.Other}}), bir mesaj yazabilir (10 ila 5.000 karakter), isteğe bağlı olarak yanıt için bir e-posta adresi girebilir ve isteğe bağlı olarak bir ekran görüntüsü ({{label:Feedback.TakeScreenshot}}) veya görüntü ({{label:Feedback.ChooseImage}}) ekleyebilirsiniz. Uygulama sürümünüz ve işletim sisteminiz mesajla birlikte gönderilir.

Studio'da bir şey çalışmadığında veya eksik olduğunda Coach, Studio'yu geliştiren Felix'e bir ileti hazırlayabilir. İleti, yanıtın altındaki bir kartta görünür: {{label:PersonalCoach.Feedback.Send}} ile gönderin, {{label:PersonalCoach.Feedback.Edit}} ile geri bildirim formunda değiştirin veya {{label:PersonalCoach.Feedback.Decline}} ile reddedin. İletinin tamamını kartta okuyabilirsiniz; siz tıklamadan hiçbir şey gönderilmez.

Sorun giderme araçları [[settings-category:advanced]] ({{label:Settings.Advanced}}) bölümünde yer alır:
- **Kayıtlar**: uygulama kayıt dosyalarını içeren klasörü açmak için [[setting:open-logs]] ({{label:Menu.Help.OpenLogs}}) öğesini açın.
- **Yenile**: uygulama penceresini yeniden yüklemek için [[setting:reload]] ({{label:Menu.View.Reload}}) öğesini açın.
- **Kaydedilmiş veriyi sil**: onayladıktan sonra ayarlarınızı, hesap ve motor listelerini, tahta düzenlerini, rakip hazırlıklarını ve açık sekmeleri silmek için [[setting:clear-saved-data]] ({{label:Menu.Help.ClearSavedData}}) öğesini açın. Kaydedilmemiş değişiklikleri olan oyunlar kaybolur; soru bunların sayısını belirtir. PGN dosyaları, veritabanları ve antrenman ilerlemesi korunur.

**Uygulama sürümü ve güncellemeler**:
- Yüklü sürümü, Tauri sürümünü ve işletim sistemini uygulama menüsündeki {{label:Menu.Help}} -> {{label:Menu.Help.About}} üzerinden kontrol edin. Yüklü sürüm, [[page:settings]] sayfasının en altında da gösterilir.
- Studio başlangıçtan sonra güncellemeleri otomatik olarak denetler. Bir güncelleme kullanılabilir olduğunda, bir onay iletişim kutusu indirilmesini isteyip istemediğinizi sorar. Ardından bir bildirim ilerlemeyi ve güncelleme hazır olduğunda {{label:Updater.RestartNow}} düğmesini gösterir. Studio hiçbir zaman kendiliğinden yeniden başlamaz. Bir sekmede kaydedilmemiş değişiklikler olabilirse düğme Studio'yu yeniden başlatmaz: değişikliklerinizi kaydedin, ardından düğmeye yeniden basın. Düğmeyi kullanmazsanız Linux ve macOS'ta yeni sürüm, Studio'yu bir sonraki açışınızda başlar. Windows'ta henüz kurulmamıştır ve Studio onu o zaman yeniden önerir.
