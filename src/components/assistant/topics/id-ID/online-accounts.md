---
id: online-accounts
title: Akun daring dan persiapan menghadapi lawan
summary: Tambahkan akun Lichess dan Chess.com, unduh partai Anda, dan tautkan akun daring ke pemain basis data untuk mempelajari pembukaan lawan.
source: c1c1f3821a5679bc
---

Kelola akun Lichess dan Chess.com Anda di [[page:accounts]] ({{label:SideBar.Accounts}}).

Untuk menambahkan akun:
1. Klik {{label:Home.Accounts.Add}} di [[page:accounts]].
2. Jika mau, masukkan atau pilih {{label:Home.Accounts.PlayerName}} untuk mengelompokkan beberapa akun di bawah satu profil pemain.
3. Pilih Lichess atau Chess.com di {{label:Home.Accounts.Website}} dan masukkan {{label:Home.Accounts.Username}}.
4. Untuk Lichess, Anda dapat mencentang {{label:Home.Accounts.LoginWithBrowser}} untuk masuk dengan OAuth. Dengan masuk, unduhan partai menjadi lebih cepat dan penjelajah pembukaan daring Lichess tersedia di papan analisis.
5. Klik {{label:Common.Add}}.

Pada setiap kartu akun di [[page:accounts]]:
- Klik {{label:Home.Accounts.UpdateStats}} untuk menyegarkan peringkat dan statistik Anda.
- Klik tombol unduh untuk mengunduh partai Anda ke basis data lokal (unduhan berikutnya hanya mengambil partai baru sejak unduhan terakhir).
- Setelah unduhan pertama, Studio mengambil partai baru Anda dengan sendirinya: saat dimulai, saat Anda kembali ke jendelanya, dan setiap setengah jam selama terbuka.
- Di Linux dan macOS, partai yang diunduh disimpan dalam berkas PGN yang dibuat oleh unduhan pertama di folder {{label:Library.Folders.OnlineGames}} pada [[page:library]].
- Klik {{label:Home.Accounts.RemoveAccount}} untuk menghapus akun.
- Setelah partai diunduh, sisi kanan [[page:accounts]] menampilkan statistik pribadi Anda ({{label:Home.Personal.Overview}}, {{label:Home.Personal.Ratings}}, dan {{label:Home.Personal.Openings}}).

Untuk mempelajari pembukaan daring lawan dari basis data:
1. Buka basis data di [[page:library]] dan beralih ke tab {{label:Databases.Card.Players}}.
2. Pilih seorang pemain untuk membuka kartu pemainnya.
3. Klik {{label:Databases.Opponent.AddShort}} di samping nama pemain untuk menautkan satu atau beberapa nama pengguna Lichess atau Chess.com ke pemain itu.
4. Klik {{label:Databases.Opponent.Manage}} untuk memfilter menurut {{label:Databases.OpeningTree.Since}} dan {{label:Databases.Opponent.TimeControls}}, atau untuk memilih {{label:Databases.Opponent.RemoveGames}} atau {{label:Databases.Opponent.Unlink}}.
5. Klik {{label:Databases.Opponent.Download}} (atau {{label:Databases.Opponent.Update}}) untuk mengambil partai daringnya.
6. Klik {{label:Databases.OpeningTree.Prepare}} dari tab kartu pemain ({{label:Home.Personal.Preparation}} atau {{label:Home.Personal.Openings}}) untuk membuka papan analisis dengan partai lawan disematkan di penjelajah; buka {{label:Home.Personal.Openings}} lebih dahulu untuk menjelajahi pohon pembukaannya dari partai tatap muka dan daring, memfilter menurut warna dan {{label:Databases.OpeningTree.Since}}, dan memilih varian tertentu.
