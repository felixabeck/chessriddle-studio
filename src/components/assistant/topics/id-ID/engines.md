---
id: engines
title: Mesin catur dan panel analisis
summary: Pasang atau tambahkan mesin lokal dan cloud, atur opsi UCI, dan gunakan analisis langsung di papan.
source: 7edcdf42ce9e6e78
---

Kelola mesin catur Anda di [[page:engines]] ({{label:SideBar.Engines}}).

Untuk menambahkan mesin, klik {{label:Common.AddNew}} di [[page:engines]] untuk membuka {{label:Engines.Add.Title}}:
- {{label:Common.Download}}: pasang mesin yang sudah dikonfigurasi (seperti Stockfish) dari katalog dengan {{label:Common.Install}}. Maia bermain seperti manusia dengan peringkat yang Anda pilih. Leela Chess Zero, yang ditawarkan di Windows, memerlukan kartu grafis NVIDIA.
- {{label:Engines.Add.Cloud}}: tambahkan mesin analisis daring (ChessDB atau Lichess Cloud) dengan {{label:Common.Add}}.
- {{label:Engines.Add.FromFile}}: daftarkan program mesin UCI yang sudah ada di komputer Anda.

Pilih mesin mana pun di [[page:engines]] untuk mengaturnya. Untuk mesin lokal, Anda dapat mengedit detail umum, menetapkan opsi UCI bawaan (seperti Threads, Hash, dan MultiPV), melampirkan berkas sumber daya seperti tabel akhir permainan Syzygy, mengeklik {{label:Engines.Settings.Reset}} untuk memulihkan nilai bawaan, {{label:Common.Duplicate}} untuk menyalin konfigurasi, atau {{label:Common.Remove}} untuk menghapusnya. Untuk mesin cloud, Anda dapat mengedit nama dan {{label:Engines.Settings.NumOfLines}}. Untuk setiap mesin, Anda dapat memilih {{label:Settings.Drawing.Color}} kartu dan panahnya di papan, dan mengeklik gambarnya untuk memilih gambar lain.

Untuk memakai versi mesin yang lebih baru, atau jika berkas programnya dipindahkan atau diganti, klik {{label:Engines.Upgrade.Title}}: pilih versi dari katalog atau klik {{label:Engines.Program.ChooseFile}}. Mesin mempertahankan semua pengaturan yang didukung program baru, juga warna dan gambarnya.

Di papan analisis, buka tab {{label:Board.Tabs.Analysis}}:
- Klik {{label:Board.Analysis.SelectEngines}} untuk memilih mesin terpasang yang dimuat di panel, atau {{label:Board.Analysis.ManageEngines}} untuk menuju [[page:engines]].
- Klik {{label:Board.Analysis.EnableEngine}} atau {{label:Board.Analysis.DisableEngine}} pada kartu mesin untuk memulai atau menjeda analisis, atau gunakan {{label:Board.Analysis.EnableAllEngines}} di baris bawah.
- Saat pertama kali Anda membuka papan, papan memulai mesin dengan sendirinya sesuai [[setting:engine-start]]: secara bawaan, mesin yang terakhir Anda mulai secara manual.
- Klik {{label:Board.Analysis.CheckThreat}} (atau tekan pintasan {{label:Settings.Keybinds.Actions.TOGGLE_THREAT_MODE}}) untuk menganalisis ancaman lawan.
- Gunakan pemilih varian pada kartu untuk memilih 1 sampai 5 varian, atau klik {{label:Board.Analysis.EngineSettings}} untuk menyesuaikan pengaturan per tab seperti batas pencarian dan opsi UCI.
- Seret kartu mesin pada pegangan enam titiknya ({{label:Board.Analysis.ReorderEngine}}) untuk mengubah urutannya atau menariknya ke papan sebagai jendela tersendiri, atau klik pegangannya untuk memindahkannya dengan papan ketik. Klik {{label:Board.Area.ReturnToEngines}} atau seret jendela itu kembali ke atas daftar tab (atau judul {{label:Board.Tabs.Analysis}}) untuk mengembalikannya. Klik nama mesin di jendelanya untuk menempatkan mesin Anda yang lain di tempat yang sama. Untuk menampilkan mesin di layar lain, pilih {{label:Board.SecondWindow.Move}} di menu pegangannya atau di tajuk jendelanya (lebarkan jendela yang sempit untuk melihatnya); topik “Papan analisis, varian, komentar, dan panah” menjelaskan jendela kedua.
- Jika sebuah mesin gagal, klik {{label:Board.Analysis.Logs}} di samping {{label:Board.Analysis.RetryEngine}} untuk memeriksa komunikasi UCI-nya. Untuk mesin yang sedang berjalan, tombol yang sama ada di {{label:Board.Analysis.EngineSettings}} pada kartunya.

Atur panah mesin di papan dengan [[setting:arrows]] ({{label:Settings.Arrows}}). Mesin lokal disimpan di folder yang ditetapkan pada [[setting:engines-directory]].
