---
id: endgames
title: Oyunsonu antrenmanı
summary: Studio'ya karşı teorik oyunsonları oynayın; Studio her hamleyi oyunsonu tablolarıyla kontrol eder.
source: 8b98f7479b9827f0
---

Oyunsonu çalışmak için [[page:new-tab]] sayfasını açın ve {{label:Home.Card.Endgames.Title}} öğesine tıklayın. Studio, biri dışında tüm oyunsonlarının tablolarını içerir; bu yüzden sekme çevrimdışı çalışır. {{label:Endgames.Family.RookPawnRook}} tabloları bir kez indirilir.

Sağdaki panelde ne çalışacağınızı seçin:
- {{label:Endgames.FamilyLabel}}: {{label:Endgames.Family.KingPawnKing}}, {{label:Endgames.Family.QueenPawn}}, {{label:Endgames.Family.RookPawn}}, {{label:Endgames.Family.BishopKnightMate}}, {{label:Endgames.Family.QueenRook}} veya {{label:Endgames.Family.RookPawnRook}}.
- {{label:Endgames.RoleLabel}}: {{label:Endgames.Attacker}} olarak kazanılmış bir konum alırsınız ve onu kazanmalısınız; {{label:Endgames.Defender}} olarak bir piyon veya bir taş eksikle berabere bir konum alırsınız ve beraberliği korumalısınız. {{label:Endgames.Family.BishopKnightMate}} ve {{label:Endgames.Family.QueenRook}} için savunan rolü yoktur.
- {{label:Endgames.LevelLabel}}: {{label:Endgames.Level.Easy}}, {{label:Endgames.Level.Medium}}, {{label:Endgames.Level.Hard}} veya {{label:Endgames.Level.Any}}. Zor konumlar daha fazla hamle ve sonucu yalnızca tek bir hamlenin koruduğu daha fazla an içerir.
- {{label:Endgames.ColourLabel}}: {{label:Endgames.White}}, {{label:Endgames.Black}} veya {{label:Endgames.Random}}. Bu yalnızca hangi tarafı oynayacağınızı belirler.

{{label:Endgames.Family.RookPawnRook}} oyunsonunu ilk kez seçtiğinizde, {{label:Endgames.NewPosition}} düğmesinin yerinde tabloları için bir kart (33 MB) görünür. {{label:Common.Install}} düğmesine tıklayın: indirme bitince ilk pozisyon başlar ve sonraki oturumlar çevrimdışı çalışır. {{label:Endgames.TechniqueLabel}} seçeneğinde saldıran olarak {{label:Endgames.Technique.Lucena}}, savunan olarak {{label:Endgames.Technique.Philidor}}, {{label:Endgames.Technique.Vancura}} veya {{label:Endgames.Technique.ShortSide}} seçilir.

{{label:Endgames.NewPosition}} düğmesine tıklayın ve hamlenizi tahtada yapın. Studio en inatçı savunmayla veya en zorlayıcı hücumla karşılık verir.

Bir hamle sonucu elden kaçırırsa oyun hemen durur ve Studio nedenini söyler. Ardından seçin:
- {{label:Endgames.TakeBack}}: hamleyi kaldırın ve başka bir hamle deneyin.
- {{label:Endgames.ShowMove}}: hamleyi kaldırın ve doğru bir hamleyi ok olarak görün. Konum bu durumda çözülmedi sayılır.
- {{label:Endgames.NewPosition}}: bu konumdan çıkın.

Sonuç güvenceye alındığında konum çözülmüş olur: hücum eden için mat olduğunda veya materyal değişip galibiyet korunduğunda; savunan için kurallara göre beraberlikte, materyal değişip beraberlik korunduğunda veya Studio'nun sizi zorlayacak bir yolu kalmadığında. Sonraki konum için {{label:Endgames.NextPosition}} düğmesine, hamleleri bir analiz tahtasında açmak için {{label:Training.Analyse}} düğmesine tıklayın.

Üstteki sayılar bu oturumun sonuçlarını gösterir: {{label:Endgames.Results.FirstTry}}, {{label:Endgames.Results.WithTakeBacks}} ve {{label:Endgames.Results.NotSolved}}.
