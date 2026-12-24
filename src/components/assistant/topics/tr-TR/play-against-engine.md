---
id: play-against-engine
title: Motora karşı oynama
summary: Yerel bir motora veya başka bir insana karşı oyun yapılandırma, zaman kontrollerini ve açılış kitaplarını ayarlama ve herhangi bir konumdan oynama.
source: 99ededc7612811bf
---

Bir oyun başlatmak için [[page:new-tab]] sayfasını açın ve {{label:Home.Card.PlayChess.Button}} düğmesine tıklayın. Ayrıca tahtanın üst çubuğundaki {{label:Board.Action.PlayFromHere}} düğmesine tıklayarak veya notasyondaki bir hamleye sağ tıklayarak analiz tahtasındaki herhangi bir konumdan oynayabilirsiniz.

Oyuna başlamadan önce:
- Her taraf için {{label:Board.Opponent.Human}} (bir adla birlikte) veya {{label:Common.Engine}} ([[page:engines]] üzerinden yüklü bir motor seçip oyun içi UCI seçeneklerini ayarlayın) seçin.
- Beyaz ve Siyah tarafları değiştirmek için {{label:Board.Action.ChangeColors}} düğmesine tıklayın.
- {{label:Board.Opponent.TimeSettings}} altında insan tarafı {{label:GoMode.Time}} ({{label:GoMode.Time}} ve {{label:Board.Opponent.Increment}} ile) veya {{label:Board.Opponent.Unlimited}} seçer. Motor tarafı {{label:Board.Opponent.PerMove}} seçerse her hamlede sabit bir süre düşünür (değiştirmezseniz 3 saniye ya da bunun yerine bir derinlik veya düğüm sayısı); {{label:Board.Opponent.Clock}} seçerse bir insan gibi saatle oynar. İki taraf da saatle oynarken {{label:Board.Opponent.SameTimeControl}} sürelerini eşit tutar: bir tarafın süresini değiştirirsen diğerininki de değişir. Bir motor {{label:Board.Opponent.PerMove}} ile oynarken bu seçenek görünmez, çünkü o motor kendi süresini korur.
- Motor tarafı için {{label:Board.Opponent.Strength}}, {{label:Board.Opponent.FullStrength}} veya {{label:Board.Opponent.LimitedStrength}} seçeneği sunar. {{label:Board.Opponent.LimitedStrength}} seçildiğinde bir kaydırıcı motorun oynadığı reytingi belirler, örneğin yaklaşık 1500 Elo. Bu yalnızca Stockfish gibi güç sınırlamayı destekleyen motorlarda görünür. Motorun CPU iş parçacıkları ve hash boyutu {{label:Board.Opponent.AdvancedSettings}} altındadır. Maia'nın tam gücü yoktur: kaydırıcısı, taklit ettiği insanın Lichess reytingini belirler.
- İsteğe bağlı olarak {{label:Board.Opponent.EnableOpeningBook}} kutusunu işaretleyin, bir {{label:Board.Opponent.OpeningBookFile}} seçin ve {{label:Board.Opponent.OpeningBookMaxPlies}} değerini ayarlayın. PGN veya EPD kitabı oyuna rastgele bir başlangıç verir; kendi konumunuzdan veya hamlelerinizden başlarsanız kullanılmaz.
- Özel bir konumdan oynamak istiyorsanız başlamadan önce tahtanın üst çubuğundaki {{label:Board.Action.More}} menüsünden {{label:Board.Action.EditPosition}} seçeneğini kullanın (veya `E` tuşuna basın).
- Başlamak için {{label:Board.Opponent.StartGame}} düğmesine tıklayın.

Oyun sırasında:
- Motora karşı insan olarak oynarken ön hamleler (premove) etkindir.
- Son hamlenizi geri almak için tahtanın üst çubuğundaki {{label:Board.Action.TakeBack}} düğmesini kullanın.
- Oyunu sonlandırmak için {{label:Board.Opponent.Resign}} (veya motor-motora maçta {{label:Board.Opponent.Abort}}) düğmesine tıklayın.
- Sekmeyi analiz moduna geçirmek için istediğiniz zaman {{label:Board.Analysis.Analyze}} düğmesine veya motor kayıtlarını incelemek için {{label:Board.Analysis.Logs}} düğmesine tıklayın.
- Oyun bittiğinde yeni bir oyun kurmak için {{label:Home.NewGame}} düğmesine tıklayın.

Oyunu PGN olarak kopyalamak için {{label:Board.Action.More}} menüsünde {{label:Board.Action.CopyPgn}} seçeneğini seçin (`Ctrl/Cmd+K`). Oyundan önce veya sonra {{label:Board.Action.PasteGame}} (tahta odaktayken `Ctrl/Cmd+V`) panodaki PGN veya FEN'i yeni bir analiz sekmesinde açar. Oyun sürerken kullanılamaz.
