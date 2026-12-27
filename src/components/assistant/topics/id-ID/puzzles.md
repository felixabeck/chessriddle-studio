---
id: puzzles
title: Teka-teki dan latihan taktik
summary: Selesaikan taktik dengan latihan daring ChessRiddle atau basis data teka-teki luring.
source: 2d4ef8ea80d2d71b
---

Untuk mulai menyelesaikan teka-teki, buka [[page:new-tab]] dan klik {{label:Home.Card.Puzzle.Title}}.

Jika latihan ChessRiddle tersedia, Anda dapat beralih antara {{label:Puzzle.Source.ChessRiddle}} dan {{label:Puzzle.Source.Offline}} dengan pemilih sumber di bagian atas panel teka-teki (atau klik {{label:Puzzle.Source.UseOffline}} untuk langsung menuju teka-teki luring). Pemilih itu juga menawarkan {{label:Puzzle.Source.Lessons}} dan tetap tampil meskipun latihan ChessRiddle tidak tersedia.

**{{label:Puzzle.Source.ChessRiddle}}** memerlukan akun ChessRiddle yang terhubung (Anda dapat menghubungkannya langsung dari panel teka-teki atau di [[page:accounts]]):
- Pilih {{label:Training.Tactics}}, {{label:Training.Positional}}, {{label:Training.Mixed}}, atau {{label:Training.Mistakes}} di menu mode. Teka-teki posisional terdiri dari tepat satu langkah.
- Di {{label:Training.Mixed}}, tentukan lebih dahulu apakah teka-teki itu taktis atau posisional. Tebakan yang salah membuat percobaan dihitung salah. {{label:Training.Settings.PositionalPercentage}} di pengaturan menentukan berapa banyak teka-teki campuran yang posisional.
- Tiga mode melatih Anda melihat papan di dalam kepala. Yang Anda perlukan ada di panel di bawah kolom latihan, tempat mesin muncul setelah Anda mengirim jawaban.
  - {{label:Training.PreMoves}}: panel mencantumkan langkah yang baru saja dimainkan, tetapi papan masih menunjukkan posisi sebelumnya. Selesaikan posisi yang dihasilkannya.
  - {{label:Training.Pieceless}}: papan kosong dan panel mencantumkan buahnya. {{label:Training.ShowPieces}} menampilkannya.
  - {{label:Training.OpeningBlunder}}: satu langkah di daftar {{label:Training.OpeningMoves}} adalah kesalahan lawan Anda. Pilih langkah itu, lalu masukkan bantahannya. {{label:Training.ShowOpeningMoves}} membuat papan mengikuti daftar itu. Dengan {{label:Training.Opening.All}} di atas daftar, Anda dapat melatih satu pembukaan atau variasi saja.
  - {{label:Training.Voice.TurnOn}} di bagian atas panel membuat sebuah suara membacakan langkah atau buah. `Space` memutar dan menjedanya. Sampai Anda memasukkan langkah, tombol panah menelusuri daftar itu.
  - Menampilkan buah atau langkah, atau meminta petunjuk, membuat percobaan tidak dihitung untuk peringkat.
- Di {{label:Training.Evaluation.Mode}}, Anda tidak memainkan langkah. Perkirakan evaluasi mesin dari -5 sampai +5 dengan bilah di samping papan atau angka di panel. Plus berarti lebih baik untuk Putih. Perkiraan Anda boleh meleset 40% dari nilai sebenarnya, dan selalu boleh meleset 0,7 bidak. {{label:Training.Settings.ShowMoves}} tidak memengaruhi peringkat di sini.
- Di {{label:Training.Conversion.Mode}} Anda jelas lebih unggul, di {{label:Training.Resistance.Mode}} posisi Anda lebih buruk. Temukan langkah terkuat. Keduanya terdiri dari tepat satu langkah, yang boleh sampai 1 bidak lebih buruk daripada yang terbaik, dan keduanya dihitung untuk peringkat posisional Anda.
- Setelah teka-teki posisional, atau teka-teki di {{label:Training.Evaluation.Mode}}, {{label:Training.Conversion.Mode}}, atau {{label:Training.Resistance.Mode}}, {{label:Training.Explanation.Title}} menjelaskan dengan kata-kata mengapa solusinya berhasil, jika chessriddle.com memiliki teks untuknya. Klik langkah di sampingnya untuk melihatnya di papan. Setelah teka-teki taktis, penjelasan hanya muncul jika langkah pertama Anda salah atau Anda memilih {{label:Training.ShowSolution}} tanpa memasukkan langkah.
- Masukkan langkah untuk kedua pihak di papan, lalu kirim varian Anda.
- Dengan koneksi AI, {{label:Training.CoachFeedback}} membuat Pelatih melihat teka-teki dari putaran Anda saat ini. Ia melihat setiap varian yang Anda kirim dan mengapa sebuah teka-teki gagal. Setelah setiap teka-teki Anda dapat menulis catatan singkat: {{label:Training.Note.Title}} setelah jawaban salah, {{label:Training.Note.Add}} setelah jawaban benar, atau tekan `N`. Dengan {{label:Training.Settings.AskNote}} di pengaturan, catatan terbuka sendiri saat Anda lanjut setelah teka-teki yang salah; {{label:TrainingRun.Skip}} melanjutkan tanpa catatan. Menyimpan catatan tidak memulai Pelatih. Pelatih juga dapat menulis, mengubah, atau menghapus catatan seperti itu bila Anda memintanya. Kapan pun Anda mau, minta Pelatih meninjau latihan Anda selama seminggu atau periode lain: ia mendapat hasil Anda di samping hasil periode sebelumnya, semua catatan Anda, dan teka-teki yang gagal. Jika akun ChessRiddle Anda terhubung, teka-teki yang Anda selesaikan di chessriddle.com, di aplikasi, atau di Studio pada komputer lain juga termasuk. Duel berperingkat ikut dihitung, Arena yang sudah selesai ditampilkan terpisah, sedangkan Riddle Streak dan duel tanpa peringkat tidak termasuk. Ketika Pelatih menyebut salah satu teka-teki Anda, klik nomornya untuk membukanya di papan analisis.
- Klik {{label:Training.Settings.Title}} untuk memilih {{label:Training.Settings.Difficulty}}, {{label:Training.Settings.Motif}}, {{label:Training.Settings.ShowSolutionLength}}, {{label:Training.Settings.ShowTimer}}, dan {{label:Training.Settings.TimerMode}}.
- Klik {{label:Training.Shortcuts.Title}} (atau tekan `?`) untuk melihat pintasan papan ketik latihan.

**{{label:Puzzle.Source.Offline}}** memakai basis data teka-teki lokal yang disimpan di [[setting:puzzles-directory]]:
- Buka menu pilihan basis data dan pilih {{label:Common.AddNew}} untuk mengunduh basis data teka-teki dari katalog, atau klik {{label:Puzzle.ChooseLocalFolder}} untuk memilih folder lokal.
- Klik {{label:SideBar.Settings}} (ikon roda gigi) untuk menetapkan {{label:Puzzle.RatingRange}}, memfilter menurut {{label:Puzzle.Theme}}, dan mengaktifkan atau menonaktifkan {{label:Puzzle.Progressive}}, {{label:Puzzle.HideRating}}, {{label:Puzzle.JumpToNextPuzzleImmediately}}, dan {{label:Puzzle.TrackPuzzleTime}}.
- {{label:Training.ReplyLabel}} ({{label:Training.Reply.Instant}}, {{label:Training.Reply.Normal}}, atau {{label:Training.Reply.Slow}}) menentukan berapa lama Studio menunggu setelah langkah Anda sebelum memainkan balasan lawan. Pengaturan ini sama dengan yang ada di tab Akhir permainan.
- Hapus basis data teka-teki yang dipilih dengan {{label:Puzzle.DeleteDatabase}}.
- Dengan koneksi AI, Pelatih pribadi Anda dapat membaca hasil pertama setiap teka-teki: langkah yang Anda mainkan, petunjuk atau solusi yang ditampilkan, dan waktunya.

**{{label:Puzzle.Source.Lessons}}** melatih pelajaran di buku catatan Anda yang memiliki posisi, seperti kartu hafalan:
- Papan hanya menunjukkan posisi dan pihak yang melangkah; judul pelajaran tetap tersembunyi sampai Anda menampilkannya.
- Pikirkan posisinya, lalu mainkan satu langkah. Papan kemudian terkunci sampai Anda mengeklik {{label:LessonTraining.Reveal}}. Pelajaran tanpa varian langkah langsung menuju {{label:LessonTraining.Reveal}}.
- Setelah itu Anda melihat judul, catatan Anda, dan varian yang tersimpan, dengan langkah Anda sendiri sebagai varian, serta apakah langkah Anda sama dengan langkah pelajaran. Papan bebas lagi dan mesin mulai bekerja.
- Nilai diri Anda dengan {{label:Board.Practice.Again}}, {{label:Board.Practice.Hard}}, {{label:Board.Practice.Good}}, atau {{label:Board.Practice.Easy}}, atau tekan 1 sampai 4. Pelajaran yang Anda kuasai lebih jarang muncul; pelajaran yang dinilai {{label:Board.Practice.Again}} muncul lagi nanti dalam sesi yang sama.
- Pilih {{label:LessonTraining.AllGroups}} atau satu grup pelajaran Anda di bagian atas.
