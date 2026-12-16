---
id: chessbase-import
title: ChessBase'ten veritabanı içe aktarma
summary: Bir ChessBase veritabanını veya arşivini doğrudan bir Studio veritabanına aktarın.
source: 82575b7dc213ad38
---

ChessRiddle Studio, ChessBase veritabanlarını (`.cbh`, `.2cbh`) ve ChessBase arşivlerini (`.cbv`, `.cbz`) doğrudan içe aktarır. Varyantlar, her dildeki yorumlar, semboller, renkli oklar ve kareler, motor değerlendirmeleri ve süre notları aktarılır.

ChessBase'ten içe aktarmak için:
1. [[page:library]] sayfasını açın, {{label:Library.AddDatabase}} düğmesine tıklayın ve {{label:Common.Local}} sekmesine geçin.
2. Veritabanının `.cbh` ya da `.2cbh` dosyasını veya bir `.cbv` ya da `.cbz` arşivini seçin. Dosyayı pencereye de bırakabilirsiniz.
3. Veritabanına bir {{label:Common.Name}} verin. Bir `.cbz` arşivi için {{label:Databases.Add.ArchivePassword}} alanını da doldurun.
4. {{label:Databases.Add.Convert}} düğmesine tıklayın.

Studio veritabanının geçici bir kopyasını okur ve ChessBase dosyalarınızı asla değiştirmez. Mega Database gibi büyük bir veritabanı zaman alır ve bu kopya için boş disk alanı gerektirir.

Studio `.cbone` ve `.cbf` veritabanlarını içe aktaramaz. Bunları ChessBase'de `.cbh` veritabanı olarak kaydedin ya da PGN olarak dışa aktarın ve o dosyayı içe aktarın. Bunlardan birini seçerseniz Studio {{label:ChessBaseGuide.Title}} penceresini açar.

İçe aktarılan veritabanı [[page:library]] sayfasında görünür; burada oyunlarını, oyuncularını ve turnuvalarını inceleyebilir ya da onu {{label:Databases.Settings.ReferenceDatabase}} olarak ayarlayabilirsiniz. Oyunlarınızı başka yerde kullanmak için veritabanını PGN olarak dışa aktarın.

Açılış kitapları (`.ctg`) içe aktarılmaz; Studio onları bulundukları yerde okur ve asla değiştirmez. Bir kitabı {{label:Board.Database.AddBook}} ile tahtanın açılış gezginine ekleyin veya bir motora karşı oynarken {{label:Board.Opponent.OpeningBookFile}} olarak seçin. Kitabın `.ctg`, `.cto` ve `.ctb` dosyalarını aynı klasörde tutun.
