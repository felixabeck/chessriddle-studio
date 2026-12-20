---
id: import-game
title: Mengimpor partai
summary: Impor partai dari berkas PGN, teks PGN yang ditempel, URL Lichess atau Chess.com, posisi FEN, atau foto atau pindaian PDF dari lembar notasi tulisan tangan.
source: 9c5afa83faf7e7df
---

Untuk mengimpor partai atau posisi, buka [[page:new-tab]] dan klik {{label:Home.Card.ImportGame.Button}} untuk membuka dialog {{label:Home.Card.ImportGame.Title}}. Anda juga dapat membuka berkas PGN langsung lewat {{label:Menu.File}} -> {{label:Menu.File.OpenFile}} (atau pintasan {{label:Settings.Keybinds.Actions.OPEN_FILE}}). Jika fitur AI tersedia, Anda juga dapat langsung membaca lembar notasi: klik {{label:Import.PhotoGame}} di samping {{label:Databases.NewGame}} pada detail basis data di [[page:library]], atau pilih {{label:Menu.File}} -> {{label:Menu.File.GameFromPhoto}} (atau pintasan {{label:Settings.Keybinds.Actions.PHOTO_GAME}}).

Di dialog {{label:Home.Card.ImportGame.Title}}, pilih salah satu opsi:
- **PGN**: pilih {{label:Common.PGNFile}} dari komputer Anda atau tempelkan teks ke {{label:Common.PGNGame}}. Centang {{label:Import.SaveToCollection}} untuk menyimpan salinan ke folder ruang kerja Anda di [[page:library]], lalu masukkan {{label:Common.Name}} dan pilih {{label:Files.FileType}}.
- **{{label:Import.Online}}**: tempelkan {{label:Import.GameURL}} dari Lichess atau Chess.com untuk mengambil partai dan membukanya di papan analisis.
- **FEN**: tempelkan teks FEN untuk membuka papan analisis dari posisi itu.
- **{{label:Import.FromPhoto}}** (jika fitur AI tersedia): salin 1 sampai 4 foto atau halaman PDF dari lembar notasi tulisan tangan menjadi partai baru. Ini memerlukan setidaknya satu koneksi AI di [[settings-category:coach]] ({{label:Settings.AI}}).

Untuk PGN, {{label:Import.Online}}, dan FEN, klik {{label:Home.Card.ImportGame.Button}} untuk memuat partai ke tab saat ini.

Untuk mengimpor dengan **{{label:Import.FromPhoto}}**:
- Tambahkan sampai 4 foto JPEG, PNG, atau WebP atau halaman PDF dengan {{label:Scoresheet.Intake.ChoosePhotos}}, {{label:Scoresheet.Intake.PasteFromClipboard}} (atau Ctrl+V / Cmd+V selama panel terbuka), atau dengan menyeret foto atau berkas PDF ke panel yang terbuka. Menempel hanya berlaku untuk foto. Setiap halaman PDF dihitung sebagai satu foto; dari PDF yang lebih panjang, halaman-halaman pertama yang dipakai.
- Pilih koneksi AI dan model yang dapat membaca gambar dengan tombol model atau di [[setting:coach-model]] ({{label:Settings.Coach.Model}}).
- Klik {{label:Scoresheet.Read.Button}} untuk memulai. Sebelum pembacaan pertama dengan sebuah koneksi, {{label:Scoresheet.Notice.Title}} menjelaskan bahwa foto yang dipilih (termasuk nama pemain dan semua yang tertulis di lembar itu) dikirim ke penyedia tersebut, bahwa metadata seperti lokasi kamera dihapus lebih dahulu, dan bahwa tidak ada data lain yang dikirim.
- Studio memeriksa setiap langkah menurut aturan catur standar dari posisi awal dan membuka partai di tab analisis baru yang belum disimpan, dengan panel {{label:Board.Tabs.Photo}} di samping papan.
- Waktu jam yang ditulis di samping langkah ikut dibaca dan tampil setelah setiap langkah di notasi. Jika kontrol waktu tertulis di lembar, Studio mengisinya. Selama Anda memeriksa, panel {{label:Board.Tabs.Photo}} menampilkan {{label:GameInfo.TimeControl}} partai itu; kontrol waktu yang Anda pilih di sana juga dipakai untuk lembar berikutnya yang tidak mencantumkannya.
- Jika Anda hanya menulis waktu ketika berubah, aktifkan {{label:Scoresheet.CopyBlankTimes}} di panel: langkah tanpa waktu lalu mendapat waktu dari langkah sebelumnya oleh pemain yang sama dan dihitung seperti waktu yang tertulis, juga untuk lembar berikutnya. Tidak ada yang disalin setelah waktu tertulis terakhir seorang pemain, melewati tambahan waktu pada batas kontrol waktu, atau untuk pemain yang menulis waktu pada kurang dari separuh langkahnya.
- Untuk melengkapi nama dan peringkat pemain, klik {{label:Scoresheet.Players.FindInFide}} di samping sebuah nama di bawah {{label:Scoresheet.Players}} pada panel {{label:Board.Tabs.Photo}}. Perbaiki nama di kolom pencarian jika lembar salah dibaca, lalu klik {{label:Databases.FIDE.UseForGame}} pada pemain yang tepat: Studio menulis nama menurut ejaan FIDE, mengingat ID FIDE pemain itu, dan mengisi Elo yang kosong dengan peringkat FIDE pada bulan partai itu. Elo yang sudah ada di partai dipertahankan.
- Langkah yang meragukan atau dikoreksi ditandai tidak pasti di notasi. Telusuri satu per satu di panel {{label:Board.Tabs.Photo}} dan klik {{label:Scoresheet.MarkAsChecked}} setelah Anda memastikan setiap langkah. Jika Anda mengoreksi langkah di tengah atau melanjutkan melewati titik berhenti, klik {{label:Scoresheet.ContinueWithSheet}} untuk memainkan langkah sah berikutnya dari lembar. Tanda tetap ada sampai setiap langkah dikoreksi atau ditandai sudah diperiksa, dan panel {{label:Board.Tabs.Photo}} dapat diseret keluar dari tab dan ditempatkan seperti panel lainnya.
- Simpan partai ke berkas atau basis data dengan cara biasa ({{label:Menu.File}} -> {{label:Common.Save}}, tombol simpan, atau {{label:Board.Database.Save}}). Partai yang dimulai dengan {{label:Import.PhotoGame}} di sebuah basis data disimpan langsung ke basis data itu.
- Studio menyimpan foto di komputer ini segera setelah partai diimpor. Ketika Anda menyimpan partai di berkas PGN atau basis data, partai itu menyimpan rujukan ke fotonya, sehingga panel {{label:Board.Tabs.Photo}} menampilkannya lagi setiap kali partai dibuka. Foto tidak pernah diunggah, dan sinkronisasi Pustaka tidak mengirimnya.
- Jika sebuah foto tidak ada di komputer ini (misalnya PGN yang disalin dari komputer lain), panel memberitahukannya dan {{label:Scoresheet.LoadPhotoAgain}} melampirkannya lagi tanpa mengirimnya ke mana pun.
- Foto yang tidak lagi dirujuk oleh partai mana pun yang dikenal Studio dihapus setelah satu hari, sehingga partai yang disalin di luar Studio hanya menyimpan rujukan ke fotonya.
