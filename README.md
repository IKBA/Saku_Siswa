# 🎓 Saku Siswa - Portal Digital Siswa & Orang Tua

Aplikasi portal mandiri bagi siswa dan orang tua untuk memantau nilai, rekapitulasi presensi, jadwal pelajaran mingguan, dan kartu pelajar digital yang terhubung secara aman dengan sistem administrasi sekolah **SMAN Saku**.

---

## 🛡️ Jaminan Keamanan Data (Read-Only)
Aplikasi ini dirancang terpisah dari aplikasi guru dengan prinsip keamanan:
1. **100% Read-Only**: Tidak ada aksi tambah, ubah, atau hapus data (`INSERT`, `UPDATE`, `DELETE`, `UPSERT`). Siswa dan orang tua tidak dapat memanipulasi absensi maupun nilai.
2. **Kredensial Guru Terproteksi**: Tidak ada form login guru/admin, tidak ada kata sandi guru yang tersimpan di dalam aplikasi ini.
3. **Login Khusus Siswa**: Cukup memasukkan **NISN** (10 digit) atau **NIS Sekolah**.

---

## 📂 Struktur Berkas
- `index.html` : Tampilan antarmuka (Login NISN, Kartu Pelajar Digital, Tab Presensi, Nilai, Jadwal, Profil).
- `style.css` : Desain responsif mobile & desktop, styling kartu, badge status, tabel, dan format cetak PDF.
- `app.js` : Pengambilan data dari Supabase cloud (Read-Only), filter siswa, kalkulasi nilai & kehadiran.
- `server.js` : Server lokal statis mandiri (Node.js HTTP, port 8081).
- `manifest.json` & `sw.js` : Dukungan Progressive Web App (PWA) agar bisa di-install langsung di layar HP (Add to Home Screen).
- `package.json` & `capacitor.config.json` : Konfigurasi npm dan pembungkus aplikasi mobile Android (Capacitor).

---

## 🚀 Cara Menjalankan Aplikasi

### Persyaratan:
- Node.js (versi 16 ke atas) terpasang di komputer.

### Langkah-langkah:
1. Buka Terminal / PowerShell di dalam folder ini:
   ```bash
   cd Saku_Siswa
   ```
2. Jalankan server lokal:
   ```bash
   npm start
   ```
   *(Atau bisa juga langsung: `node server.js`)*
3. Buka browser di perangkat Anda (Laptop / HP di jaringan yang sama):
   👉 **`http://localhost:8081`**

---

## 📱 Fitur yang Tersedia
1. **Pencarian Data Siswa**: Masukkan NISN (contoh: dari kartu pelajar atau Dapodik) atau NIS.
2. **Mode Demo**: Tombol cepat untuk menguji tampilan aplikasi secara offline tanpa perlu terhubung ke cloud.
3. **Kartu Pelajar Digital**: Menampilkan identitas siswa lengkap dengan QR Code NISN.
4. **Rekapitulasi Kehadiran**: Menghitung persentase kehadiran, jumlah Hadir, Sakit, Izin, Alpa, dan Terlambat.
5. **Transkrip & Rapor Nilai**: Rincian per mata pelajaran (Tugas, Ulangan Harian, UTS, UAS) beserta predikat mutu.
6. **Cetak / Simpan PDF**: Tombol untuk mencetak atau menyimpan laporan rapor belajar dalam format dokumen PDF.
7. **Jadwal Pelajaran**: Jadwal mingguan per hari sesuai dengan kelas siswa yang bersangkutan.
