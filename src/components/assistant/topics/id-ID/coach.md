---
id: coach
title: Pelatih: partai dan wawasan Anda
summary: Tinjau partai Anda sendiri secara otomatis di latar belakang dengan mesin lokal, ikuti wawasan lintas partai, dan lihat tinjauan tersimpan tanpa analisis ulang.
source: 28b33f6cbfabfda6
---

Buka [[page:coach]] ({{label:SideBar.Coach}}) dari tautan tetap di bagian atas untuk meninjau partai Anda sendiri dan mengikuti pola di dalamnya. Peninjauan berjalan secara lokal dengan mesin catur Anda sendiri, dan partai serta tinjauan Anda tetap di komputer ini. Dari halaman Pelatih, sesuatu dikirim ke penyedia AI hanya ketika Anda memakainya dengan koneksi AI: pertanyaan kepada Pelatih pribadi Anda, dan gambar papan yang Anda baca menjadi posisi pelajaran di buku catatan. Catatan yang Anda impor ke buku catatan juga dikirim, bagian demi bagian, setelah Anda memulai pembacaan, begitu juga partai yang Anda baca menjadi catatan partai, masing-masing dengan komentar Anda, satu per satu. Gambar dari dokumen yang diimpor dikirim ketika Anda meminta posisinya dibaca. Ketika sebuah pertanyaan memerlukan berkas yang Anda lampirkan ke materi latihan, Pelatih pribadi membaca sebagian isinya, dan bagian itu dikirim ke penyedia beserta nama berkasnya. Ketika Anda meminta pelajaran dari diagramnya, gambar yang dibaca Pelatih juga dikirim ke sana. Ketika Anda mengimpor catatan, judul dan awal prinsip, pelajaran, dan catatan yang sudah ada di buku catatan Anda ikut dikirim, agar yang ganda dapat ditemukan.

Di jendela yang lebih kecil, {{label:Coach.Section.MyGames}} memiliki tiga tab: {{label:Coach.Insights.Title}}, {{label:Coach.Games.Title}}, dan {{label:Coach.Games.SetupTab}}. Jendela yang lebar menampilkan semuanya berdampingan.

Di {{label:Coach.YourGames.Title}}, Studio menggabungkan akun Lichess, Chess.com, atau alias Anda yang terhubung dari [[page:accounts]] dengan nama pemain yang Anda masukkan lewat {{label:Coach.YourGames.AddName}}. Koleksi akun dan basis data akun disertakan secara otomatis; koleksi atau basis data lain di pustaka Anda dapat diaktifkan atau dinonaktifkan sebagai sumber partai. Sebuah partai dianggap milik Anda jika tepat satu pemain cocok dengan salah satu nama Anda, dan partai yang tidak cocok memunculkan saran untuk menambahkan nama lain.

Di {{label:Coach.Status.Title}}, peninjauan di latar belakang aktif secara bawaan dan mengerjakan satu partai pada satu waktu selama Studio terbuka:
- Pilih mesin catur lokal di [[page:engines]] ({{label:SideBar.Engines}}) jika belum ada yang terpasang.
- Peninjauan di latar belakang otomatis dijeda setiap kali Anda menjalankan laporan partai manual. Anda juga dapat menggunakan {{label:Coach.Status.Pause}} dan {{label:Coach.Status.Resume}} kapan saja.
- Matikan peninjauan otomatis dengan [[setting:background-review-enabled]] ({{label:Settings.BackgroundReview.Enabled}}), di sini atau di [[settings-category:analysis]].
- Secara bawaan, Studio meninjau partai dari 12 bulan terakhir, yang terbaru lebih dahulu. Aktifkan [[setting:background-review-include-older]] ({{label:Settings.BackgroundReview.IncludeOlder}}) untuk menyertakan juga partai yang lebih lama.
- [[setting:background-review-strength]] menentukan berapa lama mesin menghitung setiap posisi: {{label:Settings.BackgroundReview.Strength.Quick}} atau {{label:Settings.BackgroundReview.Strength.Own}}, yang memakai batas yang terakhir Anda pilih untuk laporan. Berlaku untuk partai yang ditinjau sejak saat itu; tinjauan yang lebih kuat memakan waktu lebih lama.

Pelatih dapat memeriksa repertoar Anda dengan ChessDB, basis data publik berisi posisi yang sudah dinilai. Mintalah hal itu dan katakan repertoar mana yang harus diperiksa dan mulai dari kerugian berapa sebuah langkah penting bagi Anda. Studio lalu bertanya kepada ChessDB di latar belakang tentang setiap posisi saat giliran Anda melangkah, sekitar satu per detik. Pertama kali, Studio menunjukkan apa yang dikirim, dan tidak ada yang dikirim sebelum Anda setuju. Sebuah baris di panel Pelatih dan di halaman ini menunjukkan sejauh mana pemeriksaan berjalan, dengan {{label:Coach.Status.Pause}} dan {{label:Common.Stop}}. Setelah itu tanyakan kepada Pelatih apa yang ditemukannya: ia menyebutkan langkahnya dengan tautan ke posisinya dan dapat meminta mesin Anda melihat kasus yang serius. Beri tahu langkah mana yang sengaja Anda mainkan: langkah itu hanya kembali bila penilaiannya jelas memburuk.

Di {{label:Coach.Insights.Title}}, filter menurut rentang (30 partai terakhir, 100 partai terakhir, atau 12 bulan terakhir), kontrol waktu, dan warna untuk melihat:
- Akurasi keseluruhan dan akurasi per fase partai (pembukaan, tengah permainan, akhir permainan).
- Kesalahan per partai menurut jenis dan menurut fase.
- Seberapa sering partai memiliki data jam, mengalami krisis waktu, dan memuat kesalahan dalam krisis waktu.
- Seberapa sering Anda lebih dahulu meninggalkan repertoar dan titik penyimpangan yang paling sering. Klik sebuah titik penyimpangan untuk menampilkan posisi itu di repertoar Anda, atau untuk membuka salah satu partai yang menyimpang di sana; papan menunjukkan posisi sebelum langkah yang menyimpang.

Diperlukan setidaknya 5 partai yang sudah ditinjau dan cocok sebelum angka muncul, dan perubahan terhadap rentang sebelumnya muncul setelah kedua rentang memiliki cukup partai. Peringkat, persentase kemenangan, dan hasil partai tidak ditampilkan di Wawasan.

Di {{label:Coach.Games.Title}}, Studio mencantumkan sampai 50 partai terbaru Anda yang sudah ditinjau. Klik baris mana pun untuk membuka partai itu di papan analisis dengan {{label:Board.Analysis.Report}} di depan.

Setiap kali Anda membuka partai yang langkahnya cocok dengan tinjauan tersimpan, tinjauan itu terbuka dengan sendirinya, tanpa menjalankan mesin lagi: {{label:Board.Analysis.Report}} menampilkannya, dan evaluasi serta tanda langkahnya tampil di notasi sesuai pilihan Anda di [[setting:review-marks]]. Tinjauan hanya ditampilkan, tidak pernah disimpan ke dalam partai, dan tanda Anda sendiri tetap ada.
