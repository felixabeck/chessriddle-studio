---
id: chess-books
title: Buku catur (PDF)
summary: Buka buku catur PDF di samping papan, klik diagram untuk meletakkan posisinya di papan, dan analisis posisi itu.
source: d92cada682162fe9
---

Untuk membuka buku catur, pilih {{label:Menu.File}} -> {{label:Menu.File.OpenBook}} atau klik {{label:Home.Card.OpenBook.Button}} di [[page:new-tab]], lalu pilih berkas PDF. Buku terbuka di tab analisis: papan di kiri, halaman di panel {{label:Board.Tabs.Book}} di kanan. Studio mengingat halaman terakhir Anda, juga setelah dimulai ulang.

- {{label:Book.FitPage}} menampilkan satu halaman utuh, dan roda tetikus membalik halaman. {{label:Book.FitWidth}} menampilkan semua halaman sebagai satu daftar panjang. Tahan Ctrl (Cmd di Mac) dan putar roda untuk memperbesar atau memperkecil, atau gunakan tombol bergambar kaca pembesar.
- Buku-buku terakhir Anda ada di daftar pada [[page:new-tab]] beserta halaman terakhirnya, juga di bawah {{label:Home.Library.Books}}. Klik salah satu untuk melanjutkan membaca.
- {{label:Book.Contents.Title}} membuka daftar isi buku dan {{label:Book.Search.Open}} mencari teks di dalamnya, jika PDF memilikinya. Buku hasil pindai tidak memuat teks yang bisa dicari.
- Studio menemukan diagram di setiap halaman dengan sendirinya. Arahkan penunjuk ke sebuah diagram untuk melihat garis tepinya, lalu klik.
- Jika sebuah diagram tidak memiliki garis tepi, klik {{label:Book.SelectDiagram}} dan gambar kotak di sekelilingnya.
- Sebuah dialog menampilkan posisi yang dikenali Studio. Bandingkan dengan buku, perbaiki petak jika perlu, pilih pihak yang melangkah, dan klik {{label:Book.Dialog.Analyse}}. Jika buku mencetak papan dari sisi Hitam, klik {{label:Book.Dialog.TurnBoard}} lebih dahulu.
- Posisi itu menggantikan partai di papan tab ini. Jika partai itu memiliki perubahan yang belum disimpan, Studio bertanya lebih dahulu.
- Pengenalan berjalan di komputer ini dan tidak memerlukan koneksi AI. Dengan koneksi AI di [[settings-category:coach]], dialog juga dapat membaca diagram dengan AI. Sebelum pembacaan pertama, Studio memberi tahu apa yang dikirimnya.
- Dengan koneksi AI, {{label:Book.Dialog.AnalyseWithMoves}} juga membaca langkah-langkah yang diberikan buku setelah diagram, dari halamannya dan, jika teksnya berlanjut di sana, dari halaman berikutnya. Studio memeriksa setiap langkah: langkah yang tidak dapat dimainkan mengakhiri variannya dan tetap ada sebagai komentar "Tidak jelas di buku". Sebelum pembacaan pertama, Studio memberi tahu apa yang dikirimnya.
- Jika berkas buku dipindahkan atau diganti namanya, panel menawarkan {{label:Book.OpenAgain}}.
