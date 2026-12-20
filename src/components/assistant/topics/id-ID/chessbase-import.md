---
id: chessbase-import
title: Mengimpor basis data dari ChessBase
summary: Impor basis data atau arsip ChessBase langsung ke basis data Studio.
source: 82575b7dc213ad38
---

ChessRiddle Studio mengimpor basis data ChessBase (`.cbh`, `.2cbh`) dan arsip ChessBase (`.cbv`, `.cbz`) secara langsung. Varian, komentar dalam semua bahasa, simbol, panah dan petak berwarna, evaluasi mesin, dan catatan waktu ikut terbawa.

Ikuti langkah-langkah ini untuk mengimpor dari ChessBase:
1. Buka [[page:library]], klik {{label:Library.AddDatabase}}, dan beralih ke tab {{label:Common.Local}}.
2. Pilih berkas `.cbh` atau `.2cbh` basis data itu, atau arsip `.cbv` atau `.cbz`. Anda juga dapat menjatuhkan berkasnya ke jendela.
3. Isi {{label:Common.Name}} basis data. Untuk arsip `.cbz`, masukkan juga {{label:Databases.Add.ArchivePassword}}.
4. Klik {{label:Databases.Add.Convert}}.

Studio membaca salinan sementara basis data itu dan tidak pernah mengubah berkas ChessBase Anda. Basis data besar seperti Mega Database memerlukan waktu dan ruang disk kosong untuk salinan itu.

Studio tidak dapat mengimpor basis data `.cbone` atau `.cbf`. Simpan sebagai basis data `.cbh` di ChessBase, atau ekspor sebagai PGN, lalu impor berkas itu. Jika Anda memilih salah satunya, Studio membuka dialog {{label:ChessBaseGuide.Title}}.

Basis data yang diimpor muncul di [[page:library]]. Di sana Anda dapat menjelajahi partai, pemain, dan turnamennya atau menetapkannya sebagai {{label:Databases.Settings.ReferenceDatabase}}. Untuk membawa partai Anda ke tempat lain, ekspor basis data sebagai PGN.

Buku pembukaan (`.ctg`) tidak diimpor; Studio membacanya di tempatnya berada dan tidak pernah mengubahnya. Tambahkan buku ke penjelajah pembukaan di papan dengan {{label:Board.Database.AddBook}}, atau pilih sebagai {{label:Board.Opponent.OpeningBookFile}} ketika Anda bermain melawan mesin. Simpan berkas `.ctg`, `.cto`, dan `.ctb` buku itu dalam satu folder.
