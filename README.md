<p align="center"><img src="icons/icon128.png" width="76" alt=""></p>

# IDLIX Downloader

[![Lisensi: GPL v3](https://img.shields.io/badge/Lisensi-GPLv3-blue.svg)](LICENSE)

Ekstensi Chrome dan Chromium untuk menyimpan **satu film atau episode sebagai MP4**. Jika tersedia, subtitle Indonesia disertakan di dalam video dan bisa dinyalakan atau dimatikan di pemutar.

**Versi 1.3.1 · Kandidat rilis · Chrome/Chromium desktop 116+**

Proyek independen, tidak berafiliasi dengan IDLIX. Gunakan hanya untuk konten yang Anda miliki atau yang diizinkan untuk diunduh. Patuhi ketentuan situs dan batas akun. Media terenkripsi tidak didukung.

## Pasang dalam 3 langkah

1. **[Unduh IDLIX Downloader 1.3.1 (.zip)](https://github.com/anstlichstudent/idlix-downloader/releases/download/v1.3.1/idlix-downloader-1.3.1.zip)** atau pilih paket dari [halaman Releases](https://github.com/anstlichstudent/idlix-downloader/releases). Pilih `idlix-downloader-1.3.1.zip`, bukan arsip *Source code*.
2. **Ekstrak ZIP** ke folder tetap, misalnya `Documents/IDLIX-Downloader`. Cari folder yang langsung berisi `manifest.json`, `icons/`, dan `src/`. Untuk ZIP dari tombol Code, biasanya ada satu folder tambahan bernama `idlix-downloader-main`.
3. Buka `chrome://extensions` di bilah alamat Chrome. Aktifkan **Developer mode / Mode developer**, klik **Load unpacked / Muat yang tidak dipaketkan**, lalu pilih folder yang berisi `manifest.json`.

Klik ikon puzzle di toolbar dan sematkan **IDLIX Downloader**. Jika halaman IDLIX sudah terbuka sebelum pemasangan, muat ulang halaman tersebut. Biarkan folder ekstraksi di tempatnya selama ekstensi digunakan.

Anda tidak perlu memasang Node.js, FFmpeg, atau aplikasi pendamping untuk memakai ekstensi.

## Unduh video

1. Buka halaman judul di subdomain HTTPS `idlixku.com`. Masuk ke akun Anda jika diperlukan.
2. Klik ikon merah **IDLIX Downloader** di toolbar.

   | Halaman aktif | Pilihan di popup |
   | --- | --- |
   | Film | Film yang sedang dibuka |
   | Serial | Pilih musim dan satu episode |
   | Episode | Episode yang sedang dibuka |

3. Pilih **1080p** (bawaan) atau **720p**. Kualitas mengikuti ketersediaan dan batas akun. Perkiraan ukuran dapat berubah setelah unduhan berjalan.
4. Klik **Unduh MP4**. Tunggu persiapan sesi, lalu lihat progres di **Antrean unduhan**. Anda dapat menambahkan judul lain; ekstensi memprosesnya satu per satu.
5. Setelah status **Selesai**, klik ikon folder di popup atau buka `chrome://downloads`. Berkas muncul di Chrome Downloads pada tahap penyimpanan akhir.

Popup boleh ditutup. **Biarkan browser tetap berjalan**. Jika browser tidak mendukung `chrome.offscreen`, ekstensi membuka tab **IDLIX Downloader — Mesin Unduhan**. Biarkan tab ini terbuka sampai antrean selesai. Ekstensi juga dapat membuka tab IDLIX sementara untuk menyiapkan atau memperbarui sesi. Sediakan ruang kosong untuk berkas sementara dan hasil akhir, idealnya lebih dari dua kali perkiraan ukuran video.

### Subtitle dan pemutaran

Hasilnya satu berkas, misalnya `Judul.Film.2026.1080p.mp4`. Video dan audio disalin tanpa kompresi ulang. Jika nama sudah ada, Chrome dapat menambahkan `(1)`.

Di VLC, buka **Subtitle → Sub Track → Indonesia**. Jika subtitle tidak tersedia atau gagal dimuat, lihat keterangan di antrean. Subtitle berupa teks pilihan, bukan tulisan permanen pada gambar. Gaya visual WebVTT tidak dipertahankan.

## Jika ada masalah

| Gejala | Yang bisa dilakukan |
| --- | --- |
| Chrome tidak menemukan manifest | Ekstrak ZIP, lalu pilih folder yang langsung berisi `manifest.json`. |
| Popup tidak mengenali halaman | Buka halaman film, serial, atau episode, lalu muat ulang tab setelah memasang atau memperbarui ekstensi. |
| Sesi ditolak atau kedaluwarsa | Periksa login di tab IDLIX yang sama. Jika batas akun tercapai, tunggu sesuai pesan situs. |
| Unduhan berhenti atau Chrome ditutup | Periksa koneksi dan ruang kosong. Klik **Coba lagi** untuk mengulang dari awal. Tidak ada fitur lanjut dari segmen terakhir. |
| MP4 selesai tetapi subtitle tidak muncul | Periksa keterangan di antrean dan pilih trek subtitle di VLC. |
| Nama judul masih ada di antrean | **Hapus** hanya menghapus catatan antrean. Berkas di komputer tetap ada. |

Saat melaporkan masalah melalui **Issues**, sertakan versi Chrome, versi ekstensi, jenis halaman, kualitas, dan pesan kesalahan. Jangan sertakan cookie, token, URL media lengkap, atau informasi akun.

## Perbarui atau hapus

Tunggu antrean selesai. Ekstrak versi baru, ganti isi folder ekstensi lama dengan versi baru, lalu klik **Reload** di `chrome://extensions`. Muat ulang tab IDLIX. Pemasangan manual tidak memperbarui ekstensi secara otomatis.

Untuk menghapus ekstensi, pilih **Remove / Hapus** di `chrome://extensions`. Berkas yang sudah disimpan tetap ada.

## Izin dan privasi

| Izin | Kegunaan |
| --- | --- |
| `storage` | Menyimpan antrean dan status di profil lokal |
| `downloads` | Menyimpan MP4 dan memantau hasil penyimpanan |
| `offscreen` | Menggabungkan video, audio, dan subtitle saat popup ditutup |
| `https://*.idlixku.com/*` | Membaca judul dan memakai sesi browser untuk permintaan ke situs |

Gambar latar berasal dari TMDB. Video dan subtitle diminta dari server media yang ditunjuk situs. Baca [kebijakan privasi](PRIVACY.md) untuk detail penyimpanan dan layanan pihak ketiga.

## Untuk pengembang

Lingkungan build: Node.js 22.14+ dan PowerShell 7.4+ (`pwsh`) di Windows.

```powershell
npm ci
npm audit
npm run build
```

`npm run build` menjalankan tes, memeriksa manifest, ID ekstensi, ikon, sintaks JavaScript, dan hash mux.js, lalu memverifikasi setiap file ZIP. Hasilnya ada di `dist/` beserta checksum SHA-256. Bandingkan hasil `Get-FileHash dist/idlix-downloader-1.3.1.zip` dengan berkas `.sha256` yang disertakan.

Untuk menjalankan tes saja, gunakan `npm test`. Data uji MP4 sintetis dapat dibuat ulang dengan `node tests/fixtures/generate.mjs`. Tes antrean memakai simulasi API Chrome. Sebelum rilis, uji juga pemasangan bersih, pembatalan, restart browser, unduhan penuh yang diizinkan, audio, subtitle, dan perpindahan posisi di VLC.

## Lisensi

Hak cipta © 2026 anstlichstudent. Kode asli IDLIX Downloader menggunakan [GNU General Public License versi 3 saja](LICENSE) (`GPL-3.0-only`).

Anda boleh menggunakan, mempelajari, mengubah, dan mendistribusikan perangkat lunak ini, termasuk untuk tujuan komersial. Jika membagikan versi modifikasi, pertahankan pemberitahuan hak cipta dan lisensi, tandai perubahan beserta tanggalnya, dan lisensikan karya turunan sesuai GPLv3. Jika membagikan versi biner, sediakan kode sumber yang sesuai menurut ketentuan GPLv3. Perubahan untuk penggunaan pribadi tidak wajib dipublikasikan.

Perangkat lunak disediakan tanpa jaminan. Lisensi ini tidak memberikan hak atas film, subtitle, gambar, atau merek pihak ketiga.

[mux.js 6.3.0](https://github.com/videojs/mux.js) tetap menggunakan [Apache License 2.0](src/lib/MUX-LICENSE.txt). Lihat juga [NOTICE.txt](NOTICE.txt).
