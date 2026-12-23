# Panduan Setup Spreadsheet Absensi Sholat (Google Sheets)

Panduan ini menjelaskan langkah demi langkah menghubungkan fitur **Scan Barcode Absen Sholat Dzuhur & Ashar** di aplikasi **Saku Siswa** ke **Google Spreadsheet** menggunakan Google Apps Script (`Code.gs`).

---

## 1. Buat Google Spreadsheet Baru

1. Buka Google Sheets: [https://sheets.new](https://sheets.new) menggunakan akun Google sekolah / admin mushola.
2. Beri nama spreadsheet, misalnya: **`Absensi Sholat Mushola SMAN 1 Konawe Utara`**.

---

## 2. Pasang Script `Code.gs`

1. Di dalam Google Spreadsheet tersebut, klik menu **Ekstensi** (`Extensions`) -> **Apps Script**.
2. Hapus seluruh kode bawaan (`function myFunction() { ... }`).
3. Buka file [Code.gs](Code.gs) di folder ini, salin semua isinya, lalu tempel (`Paste`) ke editor Apps Script.
4. Klik ikon **Simpan** (`Ctrl + S`).
5. Di bagian atas editor, pilih fungsi **`setupSpreadsheet`** lalu klik tombol **Jalankan** (`Run`).
   - Saat pertama kali dijalankan, Google akan meminta otorisasi (*Review permissions*).
   - Klik akun Google Anda -> klik **Advanced / Lanjutan** -> **Go to ... (unsafe)** -> **Allow / Izinkan**.
   - Setelah selesai, cek kembali tab Google Spreadsheet Anda: sheet **`Absensi_Sholat`** dan **`Rekap_Siswa`** sudah otomatis dibuat lengkap dengan header kolomnya!

---

## 3. Deploy sebagai Web App (Mendapatkan URL)

1. Di editor Apps Script, klik tombol biru **Terapkan** (`Deploy`) -> **Deployment baru** (`New deployment`).
2. Pada bagian *Pilih jenis* (ikon gerigi), pilih **Aplikasi Web** (`Web app`).
3. Atur konfigurasi sebagai berikut:
   - **Deskripsi**: `API Absensi Sholat Saku Siswa`
   - **Jalankan sebagai** (`Execute as`): **Saya** (`Me`)
   - **Yang memiliki akses** (`Who has access`): **Siapa saja** (`Anyone`)
4. Klik **Terapkan** (`Deploy`).
5. Salin **URL Aplikasi Web** yang muncul (formatnya: `https://script.google.com/macros/s/AKfycb.../exec`).

> **Catatan Penting Jika Mengubah `Code.gs` di Kemudian Hari:**
> Setiap kali mengedit kode di `Code.gs`, klik **Terapkan** -> **Kelola deployment** -> ikon pensil (**Edit**) -> ubah Versi menjadi **Versi baru** (`New version`) -> **Terapkan**, agar perubahan aktif pada URL yang sama.

---

## 4. Hubungkan URL ke Aplikasi Saku Siswa

Ada 2 cara menghubungkan URL Web App tersebut:

### Cara A (Permanen untuk Semua Siswa — Web & Android APK)
1. Buka file `app.js`.
2. Cari bagian `SHOLAT_CONFIG` di bagian atas file, lalu tempel URL Web App pada properti `spreadsheetWebhookUrl`:
   ```js
   const SHOLAT_CONFIG = {
     spreadsheetWebhookUrl: "https://script.google.com/macros/s/PASTE_URL_ANDA/exec",
     ...
   };
   ```
3. Jalankan build ulang web / Android:
   - Web/PWA: `npm run build:www`
   - Android APK: `npm run build:apk` (atau `npm run build:bundle` untuk Play Store)

### Cara B (Uji Coba Cepat di Browser Sebelum Build APK)
Jika `spreadsheetWebhookUrl` di `app.js` masih kosong (`""`), halaman **Absen Sholat** di aplikasi akan menampilkan tombol **"Pasang / Uji Koneksi Spreadsheet"** sehingga Anda bisa menempel URL Web App secara langsung untuk pengujian di browser.

---

## 5. Atur Titik Lokasi Area Mushola (Anti-Curang GPS Geofencing)

Agar siswa **wajib berada di area mushola** (radius default **35 meter**) dan tidak bisa scan dari rumah/luar mushola:

1. Setelah memperbarui `Code.gs` (dan klik **Terapkan -> Kelola deployment -> Edit -> Versi baru -> Terapkan**), jalankan fungsi `setupSpreadsheet` sekali agar muncul sheet **`Pengaturan_Mushola`**.
2. Untuk menentukan titik koordinat mushola:
   - **Cara Paling Mudah:** Buka [admin-atur-lokasi-mushola.html](../admin-atur-lokasi-mushola.html) saat berada di depan pintu mushola (atau tempel tautan/koordinat Google Maps), isi PIN Admin (`ADMIN_SETUP_PIN` di `Code.gs`, bawaan: `SMANSAKU2026`), lalu klik **Simpan Titik Mushola ke Spreadsheet**.
   - **Atau Manual di Google Sheets:** Buka tab **`Pengaturan_Mushola`**, isi kolom Nilai pada baris `LATITUDE` dan `LONGITUDE` (gunakan tanda titik `.`, mis. `-3.456789`).
3. Semua aplikasi siswa otomatis mengambil titik koordinat tersebut dari Spreadsheet sehingga **tidak perlu build ulang APK** saat titik/radius mushola disesuaikan.

---

## 6. Cetak Barcode Printout untuk Pintu Mushola

1. Buka file `admin-cetak-barcode-sholat.html` di browser (atau akses `http://localhost:8081/admin-cetak-barcode-sholat.html` saat menjalankan `npm run dev`).
2. Pilih mode poster yang diinginkan:
   - **1 Barcode Umum (`SAKU-SHOLAT-MUSHOLA`)**: Paling praktis! Siswa tinggal mengarahkan kamera ke satu barcode di pintu mushola; sistem otomatis mendeteksi waktu Dzuhur (`11:30–14:30`) atau Ashar (`14:45–17:45`).
   - **2 Barcode Terpisah (`SAKU-SHOLAT-DZUHUR` & `SAKU-SHOLAT-ASHAR`)**: Jika ingin menempel kertas terpisah untuk Dzuhur dan Ashar.
3. Klik **Cetak / Simpan PDF**, lalu tempel hasil cetakan di depan pintu mushola.

---

## 6. Catatan Pengujian di Luar Jam Sholat

Secara default, aplikasi dan `Code.gs` membatasi absensi pada rentang jam sholat:
- **Dzuhur**: `11:30 – 14:30` WITA
- **Ashar**: `14:45 – 17:45` WITA

Jika Anda melakukan uji coba di luar jam tersebut (misalnya malam hari), Anda dapat mengubah sementara:
- Di `app.js`: `enforceTimeWindow: false` pada `SHOLAT_CONFIG`
- Di `Code.gs`: `ENFORCE_TIME_WINDOW: false` pada `CONFIG` (lalu deploy ulang versi baru)

Setelah uji coba berhasil, kembalikan keduanya ke `true` sebelum digunakan siswa.
