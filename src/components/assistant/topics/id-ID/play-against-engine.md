---
id: play-against-engine
title: Bermain melawan mesin
summary: Atur partai melawan mesin lokal atau manusia lain, tentukan kontrol waktu dan buku pembukaan, dan bermain dari posisi mana pun.
source: 99ededc7612811bf
---

Untuk memulai partai, buka [[page:new-tab]] dan klik {{label:Home.Card.PlayChess.Button}}. Anda juga dapat bermain dari posisi mana pun di papan analisis dengan mengeklik {{label:Board.Action.PlayFromHere}} di bilah atas papan atau mengeklik kanan sebuah langkah di notasi.

Sebelum memulai partai:
- Untuk setiap pihak, pilih {{label:Board.Opponent.Human}} (dengan nama) atau {{label:Common.Engine}} (pilih mesin yang terpasang dari [[page:engines]] dan sesuaikan opsi UCI-nya untuk partai ini).
- Klik {{label:Board.Action.ChangeColors}} untuk menukar Putih dan Hitam.
- Di bawah {{label:Board.Opponent.TimeSettings}}, pihak manusia memilih {{label:GoMode.Time}} (dengan {{label:GoMode.Time}} dan {{label:Board.Opponent.Increment}}) atau {{label:Board.Opponent.Unlimited}}. Pihak mesin memilih {{label:Board.Opponent.PerMove}}, yaitu berpikir selama waktu tetap untuk setiap langkah (3 detik kecuali Anda mengubahnya, atau kedalaman atau jumlah node sebagai gantinya), atau {{label:Board.Opponent.Clock}}, yaitu bermain dengan jam seperti manusia. Jika kedua pihak bermain dengan jam, {{label:Board.Opponent.SameTimeControl}} menjaga waktu mereka tetap sama: mengubah waktu satu pihak mengubah waktu pihak lain. Opsi itu tersembunyi selama sebuah mesin bermain {{label:Board.Opponent.PerMove}}, karena mesin itu memakai waktunya sendiri.
- Untuk pihak mesin, {{label:Board.Opponent.Strength}} menawarkan {{label:Board.Opponent.FullStrength}} atau {{label:Board.Opponent.LimitedStrength}}. Dengan {{label:Board.Opponent.LimitedStrength}}, sebuah penggeser menentukan peringkat permainan mesin, misalnya sekitar 1500 Elo. Opsi ini hanya muncul untuk mesin yang mendukung pembatasan kekuatan, seperti Stockfish. Thread CPU dan ukuran hash mesin ada di {{label:Board.Opponent.AdvancedSettings}}. Maia tidak memiliki kekuatan penuh: penggesernya menentukan peringkat Lichess manusia yang ditirunya.
- Jika mau, centang {{label:Board.Opponent.EnableOpeningBook}}, pilih {{label:Board.Opponent.OpeningBookFile}}, dan atur {{label:Board.Opponent.OpeningBookMaxPlies}}. Buku PGN atau EPD memberi partai awal yang acak; buku itu tidak dipakai jika Anda memulai dari posisi atau langkah Anda sendiri.
- Gunakan {{label:Board.Action.EditPosition}} di menu {{label:Board.Action.More}} pada bilah atas papan (atau tekan `E`) sebelum mulai jika Anda ingin bermain dari posisi buatan sendiri.
- Klik {{label:Board.Opponent.StartGame}} untuk memulai.

Selama partai:
- Pralangkah aktif ketika Anda bermain sebagai manusia melawan mesin.
- Gunakan {{label:Board.Action.TakeBack}} di bilah atas papan untuk menarik langkah terakhir Anda.
- Klik {{label:Board.Opponent.Resign}} (atau {{label:Board.Opponent.Abort}} dalam pertandingan mesin lawan mesin) untuk mengakhiri partai.
- Klik {{label:Board.Analysis.Analyze}} kapan saja untuk mengalihkan tab ke mode analisis, atau {{label:Board.Analysis.Logs}} untuk memeriksa log mesin.
- Setelah partai selesai, klik {{label:Home.NewGame}} untuk menyiapkan partai lain.

Untuk menyalin partai sebagai PGN, pilih {{label:Board.Action.CopyPgn}} di menu {{label:Board.Action.More}} (`Ctrl/Cmd+K`). Sebelum atau sesudah partai, {{label:Board.Action.PasteGame}} (`Ctrl/Cmd+V` ketika papan memiliki fokus) membuka PGN atau FEN dari papan klip di tab analisis baru. Tindakan ini tidak tersedia selama partai berlangsung.
