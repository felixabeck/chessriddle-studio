---
id: endgames
title: Oyunsonu antrenmanı
summary: Studio'ya karşı teorik oyunsonları oynayın; Studio her hamleyi oyunsonu tablolarıyla kontrol eder.
source: 5dccc0c9b8c936f4
---

Oyunsonu çalışmak için [[page:new-tab]] sayfasını açın ve {{label:Home.Card.Endgames.Title}} öğesine tıklayın. Studio, biri dışında tüm oyunsonlarının tablolarını içerir; bu yüzden sekme çevrimdışı çalışır. {{label:Endgames.Family.RookPawnRook}} tabloları bir kez indirilir.

Sağdaki panelde ne çalışacağınızı seçin:
- {{label:Endgames.FamilyLabel}}: {{label:Endgames.Family.KingPawnKing}}, {{label:Endgames.Family.QueenPawn}}, {{label:Endgames.Family.RookPawn}}, {{label:Endgames.Family.BishopKnightMate}}, {{label:Endgames.Family.QueenRook}} veya {{label:Endgames.Family.RookPawnRook}}.
- {{label:Endgames.RoleLabel}}: {{label:Endgames.Attacker}} olarak kazanılmış bir konum alırsınız ve onu kazanmalısınız; {{label:Endgames.Defender}} olarak bir piyon veya bir taş eksikle berabere bir konum alırsınız ve beraberliği korumalısınız. {{label:Endgames.Family.BishopKnightMate}} ve {{label:Endgames.Family.QueenRook}} için savunan rolü yoktur.
- {{label:Endgames.LevelLabel}}: {{label:Endgames.Level.Easy}}, {{label:Endgames.Level.Medium}}, {{label:Endgames.Level.Hard}} veya {{label:Endgames.Level.Any}}. Zor konumlar, sonucu yalnızca tek bir hamlenin koruduğu daha fazla an ve sonucu elden kaçıran daha fazla hamle içerir. Terfiye doğru sadece koşan bir piyon yalnızca en kolay seviyede çıkar.
- {{label:Endgames.ColourLabel}}: {{label:Endgames.White}}, {{label:Endgames.Black}} veya {{label:Endgames.Random}}. Bu yalnızca hangi tarafı oynayacağınızı belirler.
- {{label:Training.ReplyLabel}}: {{label:Training.Reply.Instant}}, {{label:Training.Reply.Normal}} veya {{label:Training.Reply.Slow}}. Studio'nun hamlenizden sonra yanıt vermeden önce ne kadar bekleyeceğini belirler.

Bir seçimi ilk hamlenizden önce ya da bir konum bittikten sonra değiştirirseniz, uygun bir konum hemen başlar. Konumda zaten hamle yaptıysanız Studio önce sorar: {{label:Endgames.NewPosition}} uygun bir konum başlatır, {{label:Endgames.KeepPlaying}} tahtadaki konumu tutar. Yeni seçimleriniz o zaman bir sonraki konumda geçerli olur.

{{label:Endgames.Family.RookPawnRook}} oyunsonunu ilk kez seçtiğinizde, {{label:Endgames.NewPosition}} düğmesinin yerinde tabloları için bir kart (33 MB) görünür. {{label:Common.Install}} düğmesine tıklayın: indirme bitince ilk pozisyon başlar ve sonraki oturumlar çevrimdışı çalışır. {{label:Endgames.TechniqueLabel}} seçeneğinde saldıran olarak {{label:Endgames.Technique.Lucena}}, savunan olarak {{label:Endgames.Technique.Philidor}}, {{label:Endgames.Technique.Vancura}} veya {{label:Endgames.Technique.ShortSide}} seçilir.

{{label:Endgames.NewPosition}} düğmesine tıklayın ve hamlenizi tahtada yapın. Studio en inatçı savunmayla veya en zorlayıcı hücumla karşılık verir. Hücum eden taraf olarak Studio kazanmaya çalışmayı sürdürür: elinden geldiğince değişimlerden ve tekrarlardan kaçınır.

Bir hamle sonucu elden kaçırırsa oyun hemen durur ve Studio nedenini söyler. Ardından seçin:
- {{label:Endgames.TakeBack}}: hamleyi kaldırın ve başka bir hamle deneyin.
- {{label:Endgames.ShowMove}}: hamleyi kaldırın ve doğru bir hamleyi ok olarak görün. Konum bu durumda çözülmedi sayılır.
- {{label:Endgames.NewPosition}}: bu konumdan çıkın.

Sonuç güvenceye alındığında konum çözülmüş olur: hücum eden için mat olduğunda veya materyal değişip galibiyet korunduğunda; savunan için kurallara göre beraberlikte, materyal değişip beraberlik korunduğunda Studio'nun sizi zorlayacak bir yolu kalmadığında veya beraberliği 40 hamle boyunca koruduğunuzda. Sonraki konum için {{label:Endgames.NextPosition}} düğmesine, hamleleri bir analiz tahtasında açmak için {{label:Endgames.Analyse}} düğmesine tıklayın.

Üstteki sayılar bu oturumun sonuçlarını gösterir: {{label:Endgames.Results.FirstTry}}, {{label:Endgames.Results.WithTakeBacks}} ve {{label:Endgames.Results.NotSolved}}.

Bir yapay zekâ bağlantısıyla kişisel antrenörünüz her konumun nasıl geçtiğini okuyabilir: oynadığınız hamleler, geri alınan hamleler ve gösterilen hamle.
