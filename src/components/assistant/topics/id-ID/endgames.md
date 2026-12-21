---
id: endgames
title: Latihan akhir permainan
summary: Mainkan akhir permainan teoretis melawan Studio, yang memeriksa setiap langkah dengan tabel akhir permainan.
source: 5dccc0c9b8c936f4
---

Untuk melatih akhir permainan, buka [[page:new-tab]] dan klik {{label:Home.Card.Endgames.Title}}. Studio membawa tabel akhir permainan untuk semua akhir permainan kecuali satu, sehingga tab ini berjalan luring; tabel untuk {{label:Endgames.Family.RookPawnRook}} cukup diunduh satu kali.

Pilih yang ingin Anda latih di panel sebelah kanan:
- {{label:Endgames.FamilyLabel}}: {{label:Endgames.Family.KingPawnKing}}, {{label:Endgames.Family.QueenPawn}}, {{label:Endgames.Family.RookPawn}}, {{label:Endgames.Family.BishopKnightMate}}, {{label:Endgames.Family.QueenRook}}, atau {{label:Endgames.Family.RookPawnRook}}.
- {{label:Endgames.RoleLabel}}: sebagai {{label:Endgames.Attacker}} Anda mendapat posisi menang dan harus memenangkannya; sebagai {{label:Endgames.Defender}} Anda mendapat posisi remis dengan kekurangan satu bidak atau satu buah dan harus mempertahankan remis. {{label:Endgames.Family.BishopKnightMate}} dan {{label:Endgames.Family.QueenRook}} tidak memiliki peran pihak bertahan.
- {{label:Endgames.LevelLabel}}: {{label:Endgames.Level.Easy}}, {{label:Endgames.Level.Medium}}, {{label:Endgames.Level.Hard}}, atau {{label:Endgames.Level.Any}}. Posisi yang lebih sulit memiliki lebih banyak saat ketika hanya satu langkah mempertahankan hasilnya, dan lebih banyak langkah yang menyia-nyiakannya. Bidak yang tinggal berjalan menuju promosi hanya muncul di tingkat termudah.
- {{label:Endgames.ColourLabel}}: {{label:Endgames.White}}, {{label:Endgames.Black}}, atau {{label:Endgames.Random}}. Ini hanya menentukan pihak yang Anda mainkan.
- {{label:Training.ReplyLabel}}: {{label:Training.Reply.Instant}}, {{label:Training.Reply.Normal}}, atau {{label:Training.Reply.Slow}}. Ini menentukan berapa lama Studio menunggu setelah langkah Anda sebelum memainkan balasannya.

Jika Anda mengubah pilihan sebelum langkah pertama, atau setelah sebuah posisi selesai, posisi yang sesuai langsung dimulai. Jika Anda sudah melangkah di posisi itu, Studio bertanya lebih dahulu: {{label:Endgames.NewPosition}} memulai posisi yang sesuai, dan {{label:Endgames.KeepPlaying}} mempertahankan posisi di papan. Pilihan baru Anda kemudian berlaku untuk posisi berikutnya.

Saat pertama kali Anda memilih {{label:Endgames.Family.RookPawnRook}}, sebuah kartu untuk tabel akhir permainannya (33 MB) menggantikan {{label:Endgames.NewPosition}}. Klik {{label:Common.Install}}: setelah unduhan selesai, posisi pertama dimulai, dan sesi berikutnya berjalan luring. Pilihan {{label:Endgames.TechniqueLabel}}-nya adalah {{label:Endgames.Technique.Lucena}} untuk penyerang dan {{label:Endgames.Technique.Philidor}}, {{label:Endgames.Technique.Vancura}}, dan {{label:Endgames.Technique.ShortSide}} untuk pihak bertahan.

Klik {{label:Endgames.NewPosition}} dan mainkan langkah Anda di papan. Studio menjawab dengan pertahanan paling alot atau serangan yang paling menguji. Sebagai penyerang, Studio terus berusaha menang: ia menghindari pertukaran dan pengulangan selama bisa.

Jika sebuah langkah menyia-nyiakan hasilnya, permainan langsung berhenti dan Studio menjelaskan alasannya. Lalu pilih:
- {{label:Endgames.TakeBack}}: hapus langkah itu dan coba langkah lain.
- {{label:Endgames.ShowMove}}: hapus langkah itu dan lihat langkah yang benar sebagai panah. Posisi itu kemudian dihitung tidak selesai.
- {{label:Endgames.NewPosition}}: tinggalkan posisi ini.

Sebuah posisi selesai ketika hasilnya aman: bagi penyerang saat sekakmat atau ketika material berubah dan kemenangan tetap ada; bagi pihak bertahan saat remis menurut aturan, ketika material berubah dan remis tetap ada, ketika Studio tidak lagi punya cara untuk menguji Anda, atau setelah Anda bertahan selama 40 langkah. Klik {{label:Endgames.NextPosition}} untuk posisi berikutnya, atau {{label:Endgames.Analyse}} untuk membuka langkah-langkahnya di papan analisis.

Hitungan di bagian atas menunjukkan hasil sesi ini: {{label:Endgames.Results.FirstTry}}, {{label:Endgames.Results.WithTakeBacks}}, dan {{label:Endgames.Results.NotSolved}}.

Dengan koneksi AI, Pelatih pribadi Anda dapat membaca bagaimana setiap posisi berjalan: langkah yang Anda mainkan, langkah yang ditarik kembali, dan langkah yang ditampilkan.
