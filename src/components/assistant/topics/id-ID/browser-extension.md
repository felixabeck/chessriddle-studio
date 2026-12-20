---
id: browser-extension
title: Ekstensi browser dan tautan partai
summary: Buka partai Lichess dan Chess.com langsung di Studio dengan tautan partai chessriddle-studio://.
source: 252539a8c43c64d1
---

ChessRiddle Studio menangani tautan partai `chessriddle-studio://` yang dikirim oleh ekstensi browser atau sistem operasi Anda.

Ketika tautan `chessriddle-studio://import?url=<game URL>` untuk partai Lichess atau Chess.com dibuka:
- Studio mengambil PGN partai itu dari Lichess atau Chess.com.
- Partai terbuka di tab analisis baru dan jendela beralih ke papan.
- Partai selesai yang Anda mainkan dengan akun yang partainya sudah Anda unduh dibuka sebagai partai tersimpan di antara partai unduhan Anda, sehingga menyimpan analisis akan memperbaruinya di sana. Jika partai itu belum ada, Studio menambahkannya lebih dahulu.
- Selama partai dimuat, sebuah notifikasi menampilkan kemajuan dan melaporkan kesalahan jika partai tidak dapat diambil.

Di macOS dan Windows, penginstal mendaftarkan skema URL `chessriddle-studio://` secara otomatis. Pada versi AppImage untuk Linux, Studio mendaftarkan penangan desktop untuk `chessriddle-studio://` saat dijalankan sehingga browser dapat meneruskan tautan ke aplikasi.

Anda juga dapat mengimpor URL partai Lichess atau Chess.com secara manual tanpa ekstensi: buka [[page:new-tab]], klik {{label:Home.Card.ImportGame.Button}}, pilih {{label:Import.Online}}, lalu tempelkan {{label:Import.GameURL}}.
