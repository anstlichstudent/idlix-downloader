# Privasi IDLIX Downloader 1.3.0

Ekstensi membaca alamat halaman IDLIX untuk mengenali film, serial, dan episode. Saat popup dibuka, detail judul diambil dari IDLIX dan gambar latar dimuat dari `image.tmdb.org`. Permintaan ini mengungkap alamat IP serta identitas gambar kepada penyedia gambar.

Saat pengguna memulai unduhan, situs IDLIX menerima permintaan sesi menggunakan login yang dikelola browser. Ekstensi tidak membaca nilai cookie melalui API cookie. Jika tidak ada tab yang cocok, ekstensi dapat membuka halaman utama IDLIX sementara di latar belakang. Halaman ini dapat memuat layanan pihak ketiga milik situs. Server media dan subtitle menerima alamat IP dan URL media yang dapat memuat token sesi. Tidak ada server analitik ekstensi.

Izin `storage` menyimpan antrean, judul, ID konten, domain, pilihan kualitas, status, nama berkas dan pesan kesalahan di profil lokal. Hapus item selesai melalui **Hapus**. Hapus ekstensi untuk menghapus penyimpanan lokal ekstensi. Izin `offscreen` menjalankan penggabungan di latar belakang. Berkas sementara disimpan di OPFS dan dibersihkan setelah pekerjaan selesai; setelah crash, pembersihan diulang ketika pekerjaan berikutnya mulai menulis berkas.

Izin `downloads` menyerahkan MP4 ke Chrome dan memantau status penyimpanan. Menghapus antrean atau ekstensi tidak menghapus hasil unduhan maupun riwayat Chrome. Kelola keduanya secara terpisah di folder unduhan dan `chrome://downloads`.
