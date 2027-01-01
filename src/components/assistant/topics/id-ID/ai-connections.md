---
id: ai-connections
title: Pelatih dan koneksi AI
summary: Hubungkan penyedia AI atau model lokal untuk mengaktifkan Pelatih.
source: 20317703c58b4ebd
---

Koneksi AI menggerakkan Pelatih, di setiap halaman dan di papan. Tanyakan tentang catur Anda atau cara kerja Studio. Kelola koneksi Anda di [[settings-category:coach]] ({{label:Settings.AI}}).

Sebuah koneksi juga dapat membaca posisi sebuah pelajaran dari gambar di [[page:coach-notebook]] ({{label:Coach.Section.Notebook}}): hanya gambarnya yang dikirim, setelah pemberitahuan yang bertanya satu kali per koneksi.

Untuk menambahkan koneksi, pilih salah satu opsi ini di [[settings-category:coach]]:
- {{label:Settings.Coach.SignIn.ChatGpt}}: masuk dengan akun ChatGPT Anda di browser. Ini memerlukan paket ChatGPT Plus atau Pro: ChatGPT tidak mengizinkan aplikasi lain memakai akun gratis.
- {{label:Settings.Coach.SignIn.Grok}}: masuk dengan Grok menggunakan kode perangkat (tidak resmi).
- {{label:Settings.Coach.Connections.Add}}: masukkan alamat dasar yang kompatibel dengan OpenAI dan kunci API opsional. Tersedia prasetel untuk OpenAI, Google Gemini, DeepSeek, Qwen, OpenRouter, Ollama, dan LM Studio. Pelatih mengirim lebih dari 20.000 token dengan setiap pertanyaan, sebelum kata-kata Anda sendiri. Karena itu, model lokal di Ollama atau LM Studio memerlukan panjang konteks minimal 64.000 token, yang diatur di program itu. Jika kurang, pertanyaan gagal atau model tidak pernah melihat sebagiannya.

Kunci dan kredensial masuk disimpan di penyimpanan kunci sistem komputer Anda. Setelah setidaknya satu koneksi tersimpan, Pelatih muncul di menu {{label:Menu.Help}} ({{label:Navigation.AskCoach}}) dan di baris navigasi ({{label:Navigation.AskCoach}}).

Pilih koneksi, model, dan tingkat upaya penalaran di [[setting:coach-model]] ({{label:Settings.Coach.Model}}). Pelatih menjawab dengan pilihan itu. Tombol model di samping {{label:Coach.Send}} menunjukkan model yang menjawab dan mengubah pilihan yang sama; {{label:Coach.NewConversation}} ada di sampingnya.

Gunakan {{label:Settings.Coach.Connection.Check}} pada sebuah koneksi untuk memastikannya berfungsi dan menampilkan model yang tersedia, atau {{label:Settings.Coach.Connection.Remove}} untuk menghapusnya.

Untuk menggunakan Pelatih di papan analisis:
- Buka tab {{label:Board.Tabs.Coach}} (atau tekan pintasan {{label:Settings.Keybinds.Actions.COACH_TAB}}).
- Pelatih memerlukan mesin catur lokal untuk memeriksa varian analisisnya. Pilih mesin yang dipakainya di [[setting:coach-engine]] ({{label:Settings.Coach.Engine}}), atau pasang mesin di [[page:engines]] ({{label:SideBar.Engines}}).
- Tanyakan tentang posisi di papan, seluruh partai, atau latihan Anda. Pelatih memeriksa posisi dengan mesin hanya jika pertanyaan Anda memerlukannya.
- Varian langkah dalam jawaban Pelatih dapat dilihat di papan kecil dengan mengarahkan penunjuk atau mengekliknya, tanpa mengubah partai. Klik {{label:Coach.InsertLine}} di samping sebuah varian untuk menyisipkannya.

Yang diketahui dan dilakukan Pelatih:
- Pelatih mengetahui rencana dan materi latihan Anda, buku catatan, log dan tinjauan latihan, serta partai Anda yang sudah ditinjau, dan berbicara dengan Anda tentang latihan, partai, dan kemajuan Anda. Untuk peringkat Anda, ia memakai partai berperingkat terbaru dari setiap situs dan kontrol waktu di antara partai yang dibacanya, masing-masing dengan tanggal partainya, sehingga peringkat lama terlihat sebagai peringkat lama. Dari setiap materi latihan ia mengetahui judul, jenis, bidang, catatan, sumber, seri, status, dan waktu yang Anda catat dengannya, tidak pernah lokasinya, dan ia tidak dapat membuka materi itu sendiri. Jika Anda melampirkan berkas ke sebuah materi, Pelatih dapat menelusurinya dan membaca bagian yang diperlukan sebuah pertanyaan.
- Pertanyaan pertama yang Anda kirim dengan sebuah koneksi AI membuka pemberitahuan Pelatih; klik {{label:PersonalCoach.Notice.Accept}} untuk mengirim pertanyaan itu (tidak ada yang dikirim sebelumnya). Pemberitahuan itu merinci apa yang dikirim ke penyedia koneksi tersebut; daftar yang sama ada di akhir halaman ini. Anda juga dapat membuka pemberitahuan itu lebih dahulu dengan {{label:PersonalCoach.ShowNotice}} pada kartu pengantar di [[page:personal-coach]] ({{label:PersonalCoach.Intro.Title}}), atau ketika dialog impor atau tindakan yang dimulai menawarkannya untuk koneksi yang belum menyetujuinya. Untuk menghentikan Pelatih bagi sebuah koneksi, hapus koneksi itu di [[settings-category:coach]] ({{label:Settings.AI}}). Jika teks pemberitahuan baru mengubah apa yang dikirim, Pelatih bertanya sekali lagi sebelum pertanyaan Anda berikutnya; kartu pengantar dan panel Pelatih memberitahukannya.
- Klik {{label:Navigation.AskCoach}} di bagian atas untuk membuka panel samping dengan Pelatih di samping halaman mana pun selain analisis, atau buka [[page:coach]] ({{label:SideBar.Coach}}). Di papan analisis, {{label:Navigation.AskCoach}} membuka panel {{label:Board.Tabs.Coach}} milik papan. Di sana Pelatih dan percakapannya sama: ia juga melihat partai, memeriksa varian dengan mesin, dan Anda dapat menyisipkan variannya. Untuk memeriksa varian ia memerlukan mesin. Ketika Pelatih menyebut sebuah langkah partai, klik langkah itu untuk membawa papan ke sana. Dengan {{label:Board.SecondWindow.Move}} di bagian atas panel samping, Pelatih pindah ke jendela kedua dan tetap di sana saat Anda berpindah papan dan halaman. Anda dapat menandai dan menyalin pertanyaan atau jawaban mana pun. Percakapan terikat pada jendela, bukan pada partai. Studio menyimpannya di komputer ini, sehingga terbuka lagi setelah dimulai ulang. {{label:Coach.Conversations}} di samping {{label:Coach.NewConversation}} mencantumkan percakapan Anda sebelumnya menurut hari untuk dibuka, diganti namanya, atau dihapus, dengan pencarian jika jumlahnya sudah banyak; percakapan lama yang Anda buka membaca partai yang sedang terbuka sekarang.
- Saat pertama kali Anda membuka panel samping, selama Pelatih belum memiliki catatan tentang Anda, sebuah kartu menawarkan agar Pelatih mengenal Anda: {{label:PersonalCoach.Setup.Start}} memulai beberapa pertanyaan singkat tentang tujuan, waktu, dan cara Anda berlatih, yang masing-masing dapat Anda lewati, dan Pelatih kemudian dapat menyarankan rencana latihan. {{label:PersonalCoach.Setup.NotNow}} menyingkirkan kartu itu, dan {{label:PersonalCoach.Setup.Button}} memulai pertanyaannya nanti.
- Di [[page:coach]] → {{label:Coach.Section.MyGames}}, {{label:Coach.Insights.AskCoach}} menanyakan kepada Pelatih apa yang berulang dalam partai yang ditampilkan bagian itu, dengan rentang dan filternya; Pelatih lalu membaca satu baris per partai, sampai 100. Pada tinjauan mingguan terbaru dan tinjauan bulanan terbaru di [[page:coach-training]], {{label:Coach.Training.Review.Discuss}} membahas tinjauan itu. Keduanya muncul selama ada koneksi AI.
- Tanyakan kepada Pelatih tentang partai yang Anda mainkan, misalnya partai terakhir Anda, partai melawan seseorang, atau partai dengan pembukaan atau dari waktu tertentu: ia mencarinya di antara partai yang sudah ditinjau dan membaca partai yang diperlukan pertanyaan itu, dengan komentar Anda, tinjauannya, dan catatan partai Anda. Selama bekerja, ia menunjukkan kapan ia menelusuri partai Anda dan partai mana yang dibacanya. Hanya partai yang sudah ditinjau yang dapat ditemukan: partai yang cukup panjang, tidak terlalu panjang, dan di dalam rentang tinjauan. Ketika Pelatih menyebut salah satu partai Anda dalam jawaban, tombol di sampingnya membuka partai itu beserta tinjauannya.
- Jika salah satu partai Anda belum memiliki tinjauan, Pelatih dapat menjelaskan alasannya, dan Anda dapat memintanya agar partai itu ditinjau: sampai 20 partai sekaligus, juga partai yang lebih lama dari 12 bulan dan ketika peninjauan otomatis dimatikan. Mesin Anda meninjaunya di latar belakang di komputer ini, sebelum partai lain. Tanyakan lagi kepada Pelatih nanti untuk membahas hasilnya. Hanya partai yang Anda mainkan sendiri yang dapat ditinjau dengan cara ini.
- Pelatih menyimpan ingatannya tentang Anda di [[page:coach]] → {{label:Coach.Section.Profile}} ({{label:Coach.Profile.Title}}): profil Anda dan {{label:Coach.Profile.CoachNotesTitle}}, yang dimutakhirkannya sendiri dan dibacanya dengan setiap pertanyaan. Latar belakang catur Anda juga ada di sana; Pelatih membacanya ketika sebuah pertanyaan memerlukannya. Jika Anda memintanya, atau setelah Anda membahasnya, Pelatih juga mengubah entri buku catatan Anda sendiri, yang ditandai "{{label:Coach.Notebook.Badge.ChangedByCoach}}", dan ia membuat materi latihan dari teks yang Anda kirim kepadanya. Klik {{label:Coach.Notebook.Changes.Action.Undo}} di bawah jawaban atau di bawah {{label:Coach.Profile.CoachNotesTitle}} untuk membatalkan perubahan. Ia juga menulis catatan partai sendiri selama {{label:Coach.WriteAccess.GameNotes}} aktif di {{label:Coach.WriteAccess.Title}} pada [[page:coach]] → {{label:Coach.Section.MyGames}}: ia menambahkan pada catatan yang Anda tulis dan mengganti teks Anda sendiri hanya setelah Anda setuju. Jika satu jawaban membuat beberapa perubahan, {{label:Coach.Notebook.Changes.Action.UndoAll}} membatalkan semuanya sekaligus.
- Apa yang bisa Anda lakukan secara manual, Pelatih lakukan saat Anda memintanya, dan permintaan Anda sudah cukup: prinsip dalam fokus, entri yang diarsipkan, jenis kesalahan, menghapus entri buku catatan, membuka partai, halaman, atau pelatih, memulai sesi latihan, serta mengubah pengaturan Studio yang disebut dalam daftar di akhir halaman ini. Tiga sakelar di {{label:Coach.WriteAccess.Title}} membatasi apa lagi yang ditulisnya; pada awalnya semuanya aktif. Selama {{label:Coach.WriteAccess.GameComments}} aktif, Pelatih menulis komentar, varian, dan simbol langkah ke dalam partai dan repertoar Anda yang tersimpan saat Anda memintanya, mengubah detail partai Anda, dan menambahkan partai, varian, bab, dan berkas repertoar. Pelatih menghapus catatan partai hanya selama {{label:Coach.WriteAccess.GameNotes}} aktif, dan mengubah atau menghapus materi latihan hanya selama {{label:Coach.WriteAccess.Training}} aktif. Anda dapat membatalkan perubahannya, kecuali berkas repertoar baru, pengaturan, dan partai mana yang dihitung sebagai milik Anda, yang Anda kembalikan sendiri. Pelatih tidak pernah menghapus berkas atau basis data, tidak mengubah langkah yang Anda mainkan, tidak membelanjakan uang, dan tidak mengubah koneksi serta sakelarnya sendiri. Selain yang dikirim ke penyedia koneksi AI Anda, Pelatih mengirim data keluar dari Studio hanya dalam satu hal: saat Anda memintanya memeriksa repertoar Anda, Studio mengirim posisi dari repertoar itu ke ChessDB, dan tidak ada yang dikirim sebelum Anda menyetujui sebuah pemberitahuan. Pelatih membaca sesi latihan Anda dari Latihan repertoar, Latihan ChessRiddle, teka-teki luring, pelatih babak akhir, dan pelatih koordinat. Jika Anda memberi tahu bahwa permainan dengan nama lain atau di basis data lain adalah milik Anda, ia menambahkan nama itu atau menyalakan sumbernya di {{label:Coach.YourGames.Title}} pada [[page:coach]]; Anda sendiri yang mengembalikannya di sana. Tanyakan apa isi buku pembukaan ChessBase Anda untuk suatu posisi: ia membaca buku yang Anda tambahkan ke penjelajah pembukaan ({{label:Board.Database.OpeningBooks}}) dan tidak membaca buku lain.
- Selama akses tulis untuk {{label:Coach.WriteAccess.Training}} aktif di {{label:Coach.WriteAccess.Title}}, seperti pada awalnya, Pelatih menyimpan rencana latihan sendiri. Jika dinonaktifkan, Pelatih hanya mengusulkannya, lalu Anda membukanya dengan {{label:PersonalCoach.Proposal.Review}} di [[page:coach-training]] ({{label:Coach.Section.Training}}) dan menyimpannya sendiri.
- Klik pengeras suara ({{label:CoachVoice.Read}}) di bawah jawaban untuk mendengarkannya. Pertama kali, Studio menawarkan unduhan program suara dan suara untuk bahasa jawaban itu; belum semua bahasa memiliki suara. [[setting:coach-read-aloud]] ({{label:Settings.Coach.ReadAloud}}) menentukan kapan jawaban dibacakan dengan sendirinya, dan [[setting:coach-voice-speed]] ({{label:Settings.Coach.VoiceSpeed}}) seberapa cepat. Suara berjalan di komputer ini.
- Klik mikrofon ({{label:CoachVoice.Input.Start}}) di samping kolom pertanyaan untuk mengucapkan pertanyaan Anda, lalu klik lagi atau tekan Enter untuk berhenti. Satu rekaman berlangsung paling lama 2 menit. Studio menuliskan ucapan Anda di komputer ini dan menaruhnya di kolom, tempat Anda dapat mengubahnya; teks baru dikirim saat Anda mengirimnya. Rekaman tidak disimpan.

**{{label:PersonalCoach.Notice.Title}}**

{{label:PersonalCoach.Notice.EveryQuestion.Title}}:
- {{label:PersonalCoach.Notice.EveryQuestion.Conversation}}
- {{label:PersonalCoach.Notice.EveryQuestion.Pictures}}
- {{label:PersonalCoach.Notice.EveryQuestion.Profile}}
- {{label:PersonalCoach.Notice.EveryQuestion.Notes}}
- {{label:PersonalCoach.Notice.EveryQuestion.Log}}
- {{label:PersonalCoach.Notice.EveryQuestion.Calendar}}
- {{label:PersonalCoach.Notice.EveryQuestion.Materials}}
- {{label:PersonalCoach.Notice.EveryQuestion.Games}}
- {{label:PersonalCoach.Notice.EveryQuestion.Overview}}
- {{label:PersonalCoach.Notice.EveryQuestion.Page}}

{{label:PersonalCoach.Notice.LookUp.Title}}:
- {{label:PersonalCoach.Notice.LookUp.Notebook}}
- {{label:PersonalCoach.Notice.LookUp.Background}}
- {{label:PersonalCoach.Notice.LookUp.Games}}
- {{label:PersonalCoach.Notice.LookUp.Repertoire}}
- {{label:PersonalCoach.Notice.LookUp.RepertoireCheck}}
- {{label:PersonalCoach.Notice.LookUp.PracticeSessions}}
- {{label:PersonalCoach.Notice.LookUp.AccountPuzzles}}
- {{label:PersonalCoach.Notice.LookUp.TrainingOptions}}
- {{label:PersonalCoach.Notice.LookUp.Settings}}
- {{label:PersonalCoach.Notice.LookUp.StudioHelp}}
- {{label:PersonalCoach.Notice.LookUp.OwnGames}}
- {{label:PersonalCoach.Notice.LookUp.Databases}}
- {{label:PersonalCoach.Notice.LookUp.OpeningBooks}}
- {{label:PersonalCoach.Notice.LookUp.File}}
- {{label:PersonalCoach.Notice.LookUp.Engine}}

{{label:PersonalCoach.Notice.Board.Title}}:
- {{label:PersonalCoach.Notice.Board.Position}}
- {{label:PersonalCoach.Notice.Board.Repertoire}}
- {{label:PersonalCoach.Notice.Board.Review}}
- {{label:PersonalCoach.Notice.Board.Engine}}

{{label:PersonalCoach.Notice.OnStart.Title}}:
- {{label:PersonalCoach.Notice.OnStart.Job}}
- {{label:PersonalCoach.Notice.OnStart.ImportNotes}}
- {{label:PersonalCoach.Notice.OnStart.GameNotes}}
- {{label:PersonalCoach.Notice.OnStart.TrackingSheet}}
- {{label:PersonalCoach.Notice.OnStart.Picture}}
- {{label:PersonalCoach.Notice.OnStart.PracticeFeedback}}
