---
id: feedback
title: Masukan, log, menghapus data tersimpan, dan pembaruan
summary: Kirim masukan, buka log aplikasi, muat ulang atau hapus data tersimpan, periksa versi aplikasi, dan pasang pembaruan.
source: d54fc43e08ba6e57
---

Gunakan [[feedback]] ({{label:Menu.Help.SendFeedback}}) untuk melaporkan masalah, menyarankan fitur, mengirim pujian, atau menyampaikan masukan lain langsung kepada pengembang.

Anda dapat membuka formulir masukan kapan saja lewat tombol {{label:Navigation.Feedback}} di baris navigasi atau lewat {{label:Menu.Help}} -> {{label:Menu.Help.SendFeedback}}.

Di formulir masukan Anda dapat memilih jenis ({{label:Feedback.Type.Bug}}, {{label:Feedback.Type.Suggestion}}, {{label:Feedback.Type.Praise}}, atau {{label:Feedback.Type.Other}}), menulis pesan (10 sampai 5.000 karakter), dan jika mau memasukkan alamat surel untuk balasan serta melampirkan tangkapan layar ({{label:Feedback.TakeScreenshot}}) atau gambar ({{label:Feedback.ChooseImage}}). Versi aplikasi dan sistem operasi Anda disertakan dalam pesan.

Jika ada yang tidak berfungsi atau kurang di Studio, Coach dapat menyiapkan pesan untuk Felix, pembuat Studio. Pesan itu muncul pada kartu di bawah jawaban: kirim dengan {{label:PersonalCoach.Feedback.Send}}, ubah di formulir masukan dengan {{label:PersonalCoach.Feedback.Edit}}, atau tolak dengan {{label:PersonalCoach.Feedback.Decline}}. Anda dapat membaca seluruh pesan pada kartu, dan tidak ada yang dikirim tanpa klik Anda.

Alat untuk mengatasi masalah ada di [[settings-category:advanced]] ({{label:Settings.Advanced}}):
- **Log**: buka [[setting:open-logs]] ({{label:Menu.Help.OpenLogs}}) untuk membuka folder yang berisi berkas log aplikasi.
- **Muat ulang**: buka [[setting:reload]] ({{label:Menu.View.Reload}}) untuk memuat ulang jendela aplikasi.
- **Hapus data tersimpan**: buka [[setting:clear-saved-data]] ({{label:Menu.Help.ClearSavedData}}) untuk menghapus, setelah konfirmasi, pengaturan, daftar akun dan mesin, tata letak papan, persiapan lawan, dan tab yang terbuka. Partai dengan perubahan yang belum disimpan akan hilang; jumlahnya disebutkan dalam pertanyaan konfirmasi. Berkas PGN, basis data, dan kemajuan latihan tetap ada.

**Versi aplikasi dan pembaruan**:
- Periksa versi terpasang, versi Tauri, dan sistem operasi lewat {{label:Menu.Help}} -> {{label:Menu.Help.About}} di menu aplikasi. Versi terpasang juga ditampilkan di bagian bawah [[page:settings]].
- Studio memeriksa pembaruan secara otomatis setelah dimulai. Jika pembaruan tersedia, dialog konfirmasi menanyakan apakah pembaruan akan diunduh. Setelah itu, sebuah pemberitahuan menampilkan kemajuannya dan, setelah pembaruan siap, tombol {{label:Updater.RestartNow}}. Studio tidak pernah memulai ulang dengan sendirinya. Jika sebuah tab mungkin memiliki perubahan yang belum disimpan, tombol itu tidak memulai ulang Studio: simpan perubahan Anda, lalu tekan lagi. Tanpa tombol itu, di Linux dan macOS versi baru berjalan saat Anda membuka Studio berikutnya. Di Windows versi itu belum dipasang, dan Studio menawarkannya lagi saat itu.
