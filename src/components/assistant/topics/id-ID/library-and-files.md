---
id: library-and-files
title: Berkas dan Pustaka
summary: Siapkan folder ruang kerja, buat dan atur berkas PGN, buka dan simpan partai, serta kelola tempat sampah.
source: d38120f1a0951b9c
---

[[page:library]] ({{label:SideBar.Library}}) menyatukan berkas PGN di ruang kerja Anda (partai, repertoar, turnamen, teka-teki, dan berkas lain) dan basis data partai Anda.

Sebelum membuat berkas, pilih folder ruang kerja. Jika belum ada folder yang ditetapkan, klik {{label:Files.ChooseFolder}} di [[page:library]], atau atur [[setting:files-directory]] ({{label:Settings.Directories.Files}}) di [[settings-category:directories]].

Di [[page:library]]:
- Klik {{label:Files.CreateFile}} untuk membuat berkas PGN baru atau {{label:Library.NewFolder}} -> {{label:Library.NewFolder.InFiles}} untuk menata berkas dalam subfolder.
- Gunakan kolom {{label:Common.Search}} dan menu pilihan {{label:Files.FileType}} untuk memfilter menurut jenis berkas atau {{label:Library.GamesDatabase}}.
- Pilih sebuah berkas untuk mempratinjau partainya (pratinjau dapat menyembunyikan langkahnya dengan tombol mata, [[setting:hide-preview-moves]]), buka di papan analisis, atau gunakan {{label:Board.Action.More}} (⋯) -> {{label:Files.Rename}}, {{label:Files.Move}}, dan {{label:Common.Delete}}.
- {{label:Board.Action.More}} (⋯) -> {{label:Databases.Settings.ExportPGN}} di pratinjau berkas menyimpan salinan yang persis sama, misalnya repertoar dengan semua variannya, ke tempat yang Anda pilih.
- Untuk partai yang diunduh dari akun Anda, dan berkas PGN lain dengan indeks pencarian, {{label:Collections.SearchGames}} menampilkan partai yang sama di tampilan basis data, dengan filter serta statistik pemain dan pembukaan. Klik dua kali pada berkas seperti itu di daftar membuka tampilan yang sama. Berkas PGN tetap menjadi aslinya: perubahan yang Anda buat di sana disimpan ke dalamnya.
- Seret berkas PGN atau satu partai ke sebuah basis data untuk menyalinnya. Jatuhkan berkas PGN dari pengelola berkas Anda ke sebuah basis data untuk mengimpornya, atau ke tempat lain untuk membukanya sebagai tab papan.
- {{label:Library.NewFolder}} -> {{label:Library.NewFolder.InDatabases}} membuat folder untuk basis data Anda. Seret basis data dan folder ke dalamnya, atau gunakan {{label:Files.Move}}. Folder itu adalah folder sungguhan di folder Basis data Anda. Unduhan baru partai daring Anda sendiri masuk ke {{label:Library.Folders.OnlineGames}}, partai lawan ke {{label:Library.Folders.Opponents}}; Anda dapat memindahkannya ke mana saja.

Saat mengedit berkas di papan analisis:
- Simpan perubahan dengan tombol simpan di bilah atas papan (tampil jika simpan otomatis mati, tidak tersedia, atau gagal), {{label:Menu.File}} -> {{label:Common.Save}}, atau pintasan {{label:Settings.Keybinds.Actions.SAVE_FILE}}.
- Aktifkan [[setting:auto-save]] ({{label:Settings.AutoSave}}) untuk menyimpan perubahan pada berkas yang dibuka secara otomatis.
- Gunakan {{label:Menu.File}} -> {{label:Board.Database.Save}} (atau {{label:Board.Action.More}} -> {{label:Board.Database.Save}} di bilah atas papan) untuk menyimpan partai saat ini ke berkas pustaka atau basis data lain.

Memindahkan berkas ke {{label:Files.Trash}} tidak langsung menghapusnya secara permanen. Anda dapat segera mengeklik {{label:Common.Undo}} di pemberitahuan, atau menggulir ke bagian {{label:Files.Trash}} di [[page:library]] untuk memilih {{label:Files.Restore}} bagi sebuah berkas, {{label:Files.DeletePermanently}}, atau {{label:Files.EmptyTrash}}.

Jika akun ChessRiddle Anda terhubung, klik {{label:Library.Sync.Action}} di [[page:library]] untuk menyinkronkan berkas PGN dan basis data partai pilihan ke Pustaka pribadi Anda di ChessRiddle (sampai 100 berkas, 5 MB, 40.000 langkah, dan 5.000 partai per berkas). Pengeditan, penggantian nama, pembatalan pilihan, dan penghapusan otomatis memperbarui berkas Anda di ChessRiddle; riwayat partai yang diunduh tetap lokal. Ketika mematikan sinkronisasi, Anda dapat mempertahankan atau menghapus berkas yang sudah disinkronkan di ChessRiddle. Untuk memakai berkas Anda di komputer lain, masuk di sana dengan akun yang sama dan aktifkan sinkronisasi; berkas dari perangkat Anda yang lain tercantum di dialog sinkronisasi, dan {{label:Library.Sync.Remote.Get}} mengunduhnya. Sejak itu, pengeditan di satu perangkat sampai ke perangkat lainnya, dan Studio memeriksa ChessRiddle setiap menit. Nama baru tampil di ChessRiddle, tetapi tidak di komputer Anda yang lain. Jika di satu komputer Anda membatalkan pilihan sebuah berkas, menghapusnya, atau membuangnya dari ChessRiddle, komputer Anda yang lain tetap menyimpan berkasnya dan menampilkan "{{label:Library.Sync.File.RemovedElsewhere}}". Di sana, {{label:Library.Sync.File.UploadAgain}} mengembalikannya ke ChessRiddle, dan {{label:Files.MoveToTrash}} menghapus berkas PGN dari komputer itu juga. Jika sebuah berkas diubah di dua perangkat, atau perangkat Anda dan ChessRiddle memiliki berkas bernama sama dengan isi berbeda, Studio menanyakan versi mana yang dipertahankan: {{label:Library.Sync.Conflict.UseWebsite}}, {{label:Library.Sync.Conflict.KeepMine}}, atau {{label:Library.Sync.Conflict.KeepBoth}}. Jika Anda memilih folder basis data lain dan basis data tersinkron tidak ada di dalamnya, sinkronisasi basis data dijeda dan Studio menanyakan apa yang harus dilakukan dengan salinannya di ChessRiddle: {{label:Library.Sync.DatabaseFolder.Keep}} atau {{label:Library.Sync.DatabaseFolder.Remove}}. Di situs web sendiri semuanya tetap hanya dapat dibaca.
