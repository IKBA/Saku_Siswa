/**
 * ============================================================================
 * SAKU SISWA — GOOGLE APPS SCRIPT ABSENSI SHOLAT DZUHUR & ASHAR (+ GEOFENCE)
 * SMAN 1 Konawe Utara
 * ============================================================================
 * Cara Pemasangan / Pembaruan:
 * 1. Buka Google Spreadsheet (https://sheets.new atau spreadsheet Anda).
 * 2. Klik menu: Ekstensi (Extensions) -> Apps Script.
 * 3. Hapus semua kode lama, lalu tempel (paste) seluruh kode file ini.
 * 4. Simpan (Ctrl+S), lalu jalankan fungsi "setupSpreadsheet" sekali untuk
 *    membuat/memperbarui sheet "Absensi_Sholat", "Rekap_Siswa", dan "Pengaturan_Mushola".
 * 5. Klik "Terapkan" (Deploy) -> "Deployment baru" (atau "Kelola deployment" -> Edit -> Versi baru)
 *    - Jenis (Type): Aplikasi Web (Web app)
 *    - Jalankan sebagai (Execute as): Saya (Me)
 *    - Yang memiliki akses (Who has access): Siapa saja (Anyone)
 * 6. Untuk menentukan titik lokasi mushola:
 *    - Buka file "admin-atur-lokasi-mushola.html" dari HP/laptop saat di mushola, ATAU
 *    - Isi langsung baris LATITUDE dan LONGITUDE pada sheet "Pengaturan_Mushola".
 * ============================================================================
 */

const CONFIG = {
  SHEET_LOG: "Absensi_Sholat",
  SHEET_REKAP: "Rekap_Siswa",
  SHEET_CONFIG: "Pengaturan_Mushola",
  TIMEZONE: "Asia/Makassar", // WITA (UTC+8) untuk Konawe Utara; ubah ke "Asia/Jakarta" jika WIB

  // Kunci keamanan ringan agar hanya aplikasi resmi yang bisa mencatat absen
  // Harus sama dengan SHOLAT_CONFIG.appKey di app.js
  SHARED_APP_KEY: "SAKU_SISWA_SHOLAT_2026",

  // PIN Admin untuk mengubah titik koordinat mushola via admin-atur-lokasi-mushola.html
  // Sangat disarankan mengubah PIN ini sebelum produksi
  ADMIN_SETUP_PIN: "SMANSAKU2026",

  // Validasi jam sholat di server Google Sheets (mencegah manipulasi jam HP siswa)
  // Ubah sementara menjadi false jika ingin uji coba scan di luar jam sholat
  ENFORCE_TIME_WINDOW: true,

  // Rentang jam absen (format HH:mm, 24 jam)
  WINDOWS: {
    Dzuhur: { start: "11:30", end: "14:30" },
    Ashar:  { start: "14:45", end: "17:45" }
  },

  // Pengaturan lokasi default area mushola (otomatis ditimpa oleh sheet "Pengaturan_Mushola" jika diisi)
  MUSHOLA: {
    namaLokasi: "Mushola SMAN 1 Konawe Utara",
    lat: null,              // Contoh: -3.456789 (isi via Pengaturan_Mushola / admin-atur-lokasi-mushola.html)
    lng: null,              // Contoh: 122.123456
    radiusMeters: 35,       // Radius maksimal area mushola (meter)
    maxAccuracyMeters: 80,  // Batas toleransi akurasi GPS agar tidak memakai perkiraan lokasi IP/BTS yang melenceng jauh
    enforceLocation: true,  // Wajib berada dalam area mushola
    blockMockLocation: true // Blokir jika terdeteksi Fake GPS
  },

  // Daftar kode barcode yang diakui di pintu mushola
  VALID_BARCODES: {
    UNIVERSAL: ["SAKU-SHOLAT-MUSHOLA", "SAKU_SHOLAT_MUSHOLA"],
    DZUHUR:    ["SAKU-SHOLAT-DZUHUR", "SAKU-SHOLAT:DZUHUR", "SAKU_SHOLAT_DZUHUR"],
    ASHAR:     ["SAKU-SHOLAT-ASHAR", "SAKU-SHOLAT:ASHAR", "SAKU_SHOLAT_ASHAR"]
  }
};

const LOG_HEADERS = [
  "No",
  "Tanggal",
  "Hari",
  "Waktu Scan",
  "Jenis Sholat",
  "NISN",
  "NIS",
  "Nama Siswa",
  "Kelas",
  "Status",
  "Kode Barcode",
  "Sumber Perangkat",
  "Timestamp Server",
  "Jarak (m)",
  "Koordinat GPS"
];

const REKAP_HEADERS = [
  "No",
  "NISN",
  "NIS",
  "Nama Siswa",
  "Kelas",
  "Total Dzuhur",
  "Total Ashar",
  "Total Hadir Sholat",
  "Terakhir Hadir",
  "Sholat Terakhir"
];

const CONFIG_HEADERS = [
  "Parameter",
  "Nilai",
  "Keterangan"
];

/**
 * Jalankan fungsi ini satu kali dari editor Apps Script untuk membuat /
 * memperbarui sheet "Absensi_Sholat", "Rekap_Siswa", dan "Pengaturan_Mushola".
 */
function setupSpreadsheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  ensureLogSheet_(ss);
  ensureRekapSheet_(ss);
  ensureConfigSheet_(ss);
  return "Setup selesai! Sheet '" + CONFIG.SHEET_LOG + "', '" + CONFIG.SHEET_REKAP + "', dan '" + CONFIG.SHEET_CONFIG + "' siap digunakan.";
}

/**
 * HTTP GET Handler
 * - ?action=ping -> Cek status koneksi Spreadsheet & konfigurasi lokasi mushola
 * - ?action=location_config -> Ambil konfigurasi titik koordinat & radius mushola
 * - ?action=history&nisn=... -> Ambil riwayat absen sholat milik siswa tertentu + locationConfig
 */
function doGet(e) {
  try {
    const params = (e && e.parameter) ? e.parameter : {};
    const action = String(params.action || "ping").trim();

    if (CONFIG.SHARED_APP_KEY && String(params.appKey || "") !== CONFIG.SHARED_APP_KEY) {
      return jsonResponse_({ success: false, error: "Kunci aplikasi tidak valid." });
    }

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const now = new Date();
    const locationConfig = getMusholaLocationConfig_(ss);

    if (action === "ping") {
      const sheet = ensureLogSheet_(ss);
      ensureRekapSheet_(ss);
      ensureConfigSheet_(ss);
      return jsonResponse_({
        success: true,
        message: "Koneksi Google Spreadsheet Absensi Sholat aktif.",
        spreadsheetName: ss.getName(),
        sheetName: sheet.getName(),
        timezone: CONFIG.TIMEZONE,
        enforceTimeWindow: CONFIG.ENFORCE_TIME_WINDOW,
        serverDate: formatDate_(now),
        serverTime: formatTime_(now),
        totalRows: Math.max(0, sheet.getLastRow() - 1),
        locationConfig: locationConfig
      });
    }

    if (action === "location_config") {
      ensureConfigSheet_(ss);
      return jsonResponse_({
        success: true,
        locationConfig: locationConfig
      });
    }

    if (action === "history") {
      const nisn = normalizeId_(params.nisn || "");
      if (!nisn) {
        return jsonResponse_({ success: false, error: "Parameter NISN wajib diisi." });
      }

      const sheet = ensureLogSheet_(ss);
      const lastRow = sheet.getLastRow();
      const records = [];

      if (lastRow >= 2) {
        const colCount = Math.min(LOG_HEADERS.length, Math.max(13, sheet.getLastColumn()));
        const values = sheet.getRange(2, 1, lastRow - 1, colCount).getDisplayValues();
        for (let i = values.length - 1; i >= 0; i--) {
          const row = values[i];
          const rowNisn = normalizeId_(row[5]);
          if (rowNisn === nisn) {
            records.push({
              no: row[0],
              tanggal: String(row[1] || "").trim(),
              hari: String(row[2] || "").trim(),
              waktu: String(row[3] || "").trim(),
              sholat: String(row[4] || "").trim(),
              nisn: rowNisn,
              nis: normalizeId_(row[6]),
              nama: String(row[7] || "").trim(),
              kelas: String(row[8] || "").trim(),
              status: String(row[9] || "Hadir").trim(),
              kodeBarcode: String(row[10] || "").trim(),
              jarakLabel: String(row[13] || "").trim(),
              koordinat: String(row[14] || "").trim(),
              synced: true
            });
          }
        }
      }

      return jsonResponse_({
        success: true,
        serverDate: formatDate_(now),
        serverTime: formatTime_(now),
        locationConfig: locationConfig,
        records: records
      });
    }

    return jsonResponse_({ success: false, error: "Action GET tidak dikenali." });
  } catch (err) {
    return jsonResponse_({ success: false, error: "Server error: " + err.message });
  }
}

/**
 * HTTP POST Handler
 * - action="absen_sholat" -> Menerima & memvalidasi absensi sholat (+ geofence area mushola)
 * - action="set_mushola_location" -> Menyimpan titik koordinat & radius mushola (butuh PIN Admin)
 */
function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);

    const rawBody = (e && e.postData && e.postData.contents) ? e.postData.contents : "";
    if (!rawBody) {
      return jsonResponse_({ success: false, error: "Body request kosong." });
    }

    let payload;
    try {
      payload = JSON.parse(rawBody);
    } catch (parseErr) {
      return jsonResponse_({ success: false, error: "Format JSON tidak valid." });
    }

    if (CONFIG.SHARED_APP_KEY && String(payload.appKey || "") !== CONFIG.SHARED_APP_KEY) {
      return jsonResponse_({ success: false, error: "Kunci aplikasi tidak valid." });
    }

    const action = String(payload.action || "absen_sholat").trim();
    const ss = SpreadsheetApp.getActiveSpreadsheet();

    // --------------------------------------------------------
    // ACTION: set_mushola_location (Khusus Admin / Operator)
    // --------------------------------------------------------
    if (action === "set_mushola_location") {
      if (String(payload.adminPin || "").trim() !== CONFIG.ADMIN_SETUP_PIN) {
        return jsonResponse_({ success: false, error: "PIN Admin salah. Perubahan lokasi mushola ditolak." });
      }

      const lat = parseCoord_(payload.lat, -90, 90);
      const lng = parseCoord_(payload.lng, -180, 180);
      if (lat === null || lng === null || (lat === 0 && lng === 0)) {
        return jsonResponse_({ success: false, error: "Koordinat Latitude/Longitude tidak valid." });
      }

      const radiusRaw = parseInt(payload.radiusMeters, 10);
      const radiusMeters = isNaN(radiusRaw) ? 35 : Math.min(500, Math.max(5, radiusRaw));
      const accRaw = parseInt(payload.maxAccuracyMeters, 10);
      const maxAccuracyMeters = isNaN(accRaw) ? 80 : Math.min(300, Math.max(15, accRaw));
      const namaLokasi = sanitizeSheetCell_(String(payload.namaLokasi || CONFIG.MUSHOLA.namaLokasi).trim()) || CONFIG.MUSHOLA.namaLokasi;
      const enforceLocation = payload.enforceLocation !== false;
      const blockMockLocation = payload.blockMockLocation !== false;

      const updatedConfig = saveMusholaLocationConfig_(ss, {
        namaLokasi: namaLokasi,
        lat: lat,
        lng: lng,
        radiusMeters: radiusMeters,
        maxAccuracyMeters: maxAccuracyMeters,
        enforceLocation: enforceLocation,
        blockMockLocation: blockMockLocation
      });

      return jsonResponse_({
        success: true,
        message: "Titik lokasi area mushola berhasil disimpan ke sheet '" + CONFIG.SHEET_CONFIG + "'.",
        locationConfig: updatedConfig
      });
    }

    if (action !== "absen_sholat") {
      return jsonResponse_({ success: false, error: "Action POST tidak dikenali." });
    }

    // --------------------------------------------------------
    // ACTION: absen_sholat
    // --------------------------------------------------------
    const nisn = normalizeId_(payload.nisn || "");
    const nis = normalizeId_(payload.nis || "");
    const nama = sanitizeSheetCell_(String(payload.nama || "").trim());
    const kelas = sanitizeSheetCell_(String(payload.kelas || "-").trim());
    const kodeBarcode = String(payload.kodeBarcode || "").trim().toUpperCase();
    const perangkat = sanitizeSheetCell_(String(payload.perangkat || "Aplikasi Saku Siswa").trim());

    if (!nisn || !nama) {
      return jsonResponse_({ success: false, error: "Data siswa (NISN dan Nama) tidak lengkap." });
    }

    // 1. Validasi kode barcode mushola
    const barcodeType = classifyBarcode_(kodeBarcode);
    if (!barcodeType) {
      return jsonResponse_({
        success: false,
        code: "INVALID_BARCODE",
        error: "Barcode tidak dikenali sebagai barcode absensi mushola resmi."
      });
    }

    // 2. Validasi Lokasi GPS Area Mushola & Fake GPS
    const locCfg = getMusholaLocationConfig_(ss);
    let distanceMeters = null;
    let coordSummary = "-";

    if (locCfg.enforceLocation) {
      if (!locCfg.configured || locCfg.lat === null || locCfg.lng === null) {
        return jsonResponse_({
          success: false,
          code: "MUSHOLA_NOT_CONFIGURED",
          error: "Titik lokasi mushola belum diatur oleh Admin sekolah pada Google Spreadsheet."
        });
      }

      if (locCfg.blockMockLocation && payload.isMock === true) {
        return jsonResponse_({
          success: false,
          code: "MOCK_LOCATION_DETECTED",
          error: "Terdeteksi aplikasi lokasi palsu (Fake GPS). Matikan Fake GPS untuk dapat melakukan absensi sholat."
        });
      }

      const studentLat = parseCoord_(payload.lat, -90, 90);
      const studentLng = parseCoord_(payload.lng, -180, 180);
      const accuracy = parseFloat(payload.accuracy);

      if (studentLat === null || studentLng === null || (studentLat === 0 && studentLng === 0)) {
        return jsonResponse_({
          success: false,
          code: "MISSING_LOCATION",
          error: "Koordinat GPS siswa tidak valid atau belum aktif. Aktifkan GPS perangkat lalu coba lagi."
        });
      }

      if (isNaN(accuracy) || accuracy < 0) {
        return jsonResponse_({
          success: false,
          code: "LOW_GPS_ACCURACY",
          error: "Nilai akurasi GPS tidak valid. Aktifkan Lokasi Akurat (GPS) dan coba lagi."
        });
      }

      if (accuracy > locCfg.maxAccuracyMeters) {
        return jsonResponse_({
          success: false,
          code: "LOW_GPS_ACCURACY",
          accuracy: Math.round(accuracy),
          maxAccuracyMeters: locCfg.maxAccuracyMeters,
          error: "Akurasi GPS terlalu rendah (" + Math.round(accuracy) + " m, maks " + locCfg.maxAccuracyMeters + " m). Aktifkan Lokasi Akurat (GPS) dan coba lagi."
        });
      }

      distanceMeters = calculateDistanceMeters_(studentLat, studentLng, locCfg.lat, locCfg.lng);
      coordSummary = studentLat.toFixed(6) + ", " + studentLng.toFixed(6) + (!isNaN(accuracy) ? " (±" + Math.round(accuracy) + "m)" : "");

      if (distanceMeters > locCfg.radiusMeters) {
        return jsonResponse_({
          success: false,
          code: "OUTSIDE_MUSHOLA_AREA",
          distanceMeters: distanceMeters,
          radiusMeters: locCfg.radiusMeters,
          error: "Anda berada di luar area mushola (jarak " + distanceMeters + " m, batas maksimal " + locCfg.radiusMeters + " m). Silakan absen langsung di area mushola."
        });
      }
    } else if (payload.lat !== undefined && payload.lng !== undefined) {
      const sLat = parseCoord_(payload.lat, -90, 90);
      const sLng = parseCoord_(payload.lng, -180, 180);
      if (sLat !== null && sLng !== null) {
        coordSummary = sLat.toFixed(6) + ", " + sLng.toFixed(6);
      }
    }

    // 3. Gunakan waktu server resmi (aman dari manipulasi jam HP siswa)
    const now = new Date();
    const tanggal = formatDate_(now);
    const waktuScan = formatTimeWithSeconds_(now);
    const waktuHHMM = formatTime_(now);
    const hari = formatHariIndo_(now);
    const timestampServer = Utilities.formatDate(now, CONFIG.TIMEZONE, "yyyy-MM-dd HH:mm:ss");

    // 4. Tentukan jenis sholat (Dzuhur / Ashar)
    let sholat = "";
    const activeWindowSholat = detectActivePrayerByTime_(waktuHHMM);

    if (barcodeType === "DZUHUR") {
      sholat = "Dzuhur";
    } else if (barcodeType === "ASHAR") {
      sholat = "Ashar";
    } else {
      if (activeWindowSholat) {
        sholat = activeWindowSholat;
      } else if (!CONFIG.ENFORCE_TIME_WINDOW && (payload.sholat === "Dzuhur" || payload.sholat === "Ashar")) {
        sholat = payload.sholat;
      } else {
        return jsonResponse_({
          success: false,
          code: "OUTSIDE_TIME_WINDOW",
          serverTime: waktuScan,
          error: "Saat ini (" + waktuHHMM + ") di luar jam absen Sholat Dzuhur (" +
            CONFIG.WINDOWS.Dzuhur.start + "-" + CONFIG.WINDOWS.Dzuhur.end + ") maupun Ashar (" +
            CONFIG.WINDOWS.Ashar.start + "-" + CONFIG.WINDOWS.Ashar.end + ")."
        });
      }
    }

    // 5. Validasi kesesuaian waktu sholat jika ENFORCE_TIME_WINDOW aktif
    if (CONFIG.ENFORCE_TIME_WINDOW) {
      const win = CONFIG.WINDOWS[sholat];
      if (!isTimeInRange_(waktuHHMM, win.start, win.end)) {
        return jsonResponse_({
          success: false,
          code: "WRONG_PRAYER_TIME",
          sholat: sholat,
          serverTime: waktuScan,
          error: "Saat ini pukul " + waktuHHMM + ". Waktu absen Sholat " + sholat +
            " hanya dibuka pukul " + win.start + " - " + win.end + "."
        });
      }
    }

    const sheet = ensureLogSheet_(ss);
    const rekapSheet = ensureRekapSheet_(ss);

    // 6. Cek duplikasi: maksimal 1x absen per sholat per hari per siswa
    const lastRow = sheet.getLastRow();
    if (lastRow >= 2) {
      const existingValues = sheet.getRange(2, 1, lastRow - 1, 10).getDisplayValues();
      for (let i = 0; i < existingValues.length; i++) {
        const r = existingValues[i];
        const rTanggal = String(r[1] || "").trim();
        const rWaktu = String(r[3] || "").trim();
        const rSholat = String(r[4] || "").trim();
        const rNisn = normalizeId_(r[5]);

        if (rTanggal === tanggal && rSholat === sholat && rNisn === nisn) {
          return jsonResponse_({
            success: false,
            duplicate: true,
            code: "DUPLICATE_ATTENDANCE",
            error: "Anda sudah absen Sholat " + sholat + " hari ini pada pukul " + rWaktu + ".",
            existingRecord: {
              tanggal: rTanggal,
              waktu: rWaktu,
              sholat: rSholat,
              status: String(r[9] || "Hadir").trim()
            }
          });
        }
      }
    }

    // 7. Tambahkan baris baru (pertahankan format teks agar angka 0 di depan NISN tidak hilang)
    const prevLastNo = lastRow >= 2
      ? (parseInt(sheet.getRange(lastRow, 1).getValue(), 10) || (lastRow - 1))
      : 0;
    const nextNo = Math.max(lastRow >= 2 ? lastRow : 1, prevLastNo + 1);
    const newRowIndex = lastRow + 1;
    const jarakText = distanceMeters !== null ? (distanceMeters + " m") : "-";
    const rowData = [
      nextNo,
      tanggal,
      hari,
      waktuScan,
      sholat,
      nisn,
      nis || "-",
      nama,
      kelas,
      "Hadir",
      kodeBarcode,
      perangkat,
      timestampServer,
      jarakText,
      coordSummary
    ];

    const targetRange = sheet.getRange(newRowIndex, 1, 1, LOG_HEADERS.length);
    sheet.getRange(newRowIndex, 2).setNumberFormat("@");
    sheet.getRange(newRowIndex, 4).setNumberFormat("@");
    sheet.getRange(newRowIndex, 6, 1, 2).setNumberFormat("@");
    sheet.getRange(newRowIndex, 13, 1, 3).setNumberFormat("@");
    targetRange.setValues([rowData]);
    targetRange.setVerticalAlignment("middle");

    sheet.getRange(newRowIndex, 10)
      .setBackground("#dcfce7")
      .setFontColor("#166534")
      .setFontWeight("bold")
      .setHorizontalAlignment("center");

    sheet.getRange(newRowIndex, 5)
      .setBackground(sholat === "Dzuhur" ? "#e0f2fe" : "#fef3c7")
      .setFontColor(sholat === "Dzuhur" ? "#075985" : "#92400e")
      .setFontWeight("bold")
      .setHorizontalAlignment("center");

    sheet.getRange(newRowIndex, 14).setHorizontalAlignment("center");

    // 8. Perbarui ringkasan pada sheet Rekap_Siswa
    upsertRekapSiswa_(rekapSheet, {
      nisn: nisn,
      nis: nis || "-",
      nama: nama,
      kelas: kelas,
      sholat: sholat,
      tanggal: tanggal,
      waktu: waktuScan
    });

    return jsonResponse_({
      success: true,
      message: "Alhamdulillah, absensi Sholat " + sholat + " berhasil disimpan ke Spreadsheet.",
      record: {
        no: nextNo,
        tanggal: tanggal,
        hari: hari,
        waktu: waktuScan,
        sholat: sholat,
        nisn: nisn,
        nis: nis || "-",
        nama: nama,
        kelas: kelas,
        status: "Hadir",
        kodeBarcode: kodeBarcode,
        distanceMeters: distanceMeters,
        jarakLabel: jarakText,
        koordinat: coordSummary,
        synced: true
      }
    });
  } catch (err) {
    return jsonResponse_({ success: false, error: "Gagal mencatat absensi: " + err.message });
  } finally {
    try { lock.releaseLock(); } catch (e) {}
  }
}

/* ============================================================================
 * HELPER FUNCTIONS (SHEET & GEOFENCING)
 * ============================================================================ */

function ensureLogSheet_(ss) {
  let sheet = ss.getSheetByName(CONFIG.SHEET_LOG);
  if (!sheet) {
    sheet = ss.insertSheet(CONFIG.SHEET_LOG);
  }
  const widths = [50, 110, 90, 95, 110, 125, 100, 220, 110, 90, 185, 180, 165, 95, 220];

  if (sheet.getLastRow() === 0) {
    const headerRange = sheet.getRange(1, 1, 1, LOG_HEADERS.length);
    headerRange.setValues([LOG_HEADERS]);
    headerRange
      .setBackground("#0284c7")
      .setFontColor("#ffffff")
      .setFontWeight("bold")
      .setHorizontalAlignment("center")
      .setVerticalAlignment("middle");
    sheet.setRowHeight(1, 32);
    sheet.setFrozenRows(1);
    widths.forEach((w, idx) => sheet.setColumnWidth(idx + 1, w));
  } else if (sheet.getLastColumn() < LOG_HEADERS.length) {
    // Upgrade otomatis kolom header baru pada sheet yang sudah ada
    const startCol = sheet.getLastColumn() + 1;
    const count = LOG_HEADERS.length - sheet.getLastColumn();
    const extraHeaders = LOG_HEADERS.slice(startCol - 1);
    const extraRange = sheet.getRange(1, startCol, 1, count);
    extraRange.setValues([extraHeaders]);
    extraRange
      .setBackground("#0284c7")
      .setFontColor("#ffffff")
      .setFontWeight("bold")
      .setHorizontalAlignment("center")
      .setVerticalAlignment("middle");
    for (let i = startCol - 1; i < LOG_HEADERS.length; i++) {
      sheet.setColumnWidth(i + 1, widths[i]);
    }
  }
  return sheet;
}

function ensureRekapSheet_(ss) {
  let sheet = ss.getSheetByName(CONFIG.SHEET_REKAP);
  if (!sheet) {
    sheet = ss.insertSheet(CONFIG.SHEET_REKAP);
  }
  if (sheet.getLastRow() === 0) {
    const headerRange = sheet.getRange(1, 1, 1, REKAP_HEADERS.length);
    headerRange.setValues([REKAP_HEADERS]);
    headerRange
      .setBackground("#059669")
      .setFontColor("#ffffff")
      .setFontWeight("bold")
      .setHorizontalAlignment("center")
      .setVerticalAlignment("middle");
    sheet.setRowHeight(1, 32);
    sheet.setFrozenRows(1);

    const widths = [50, 125, 100, 220, 110, 110, 110, 130, 150, 120];
    widths.forEach((w, idx) => sheet.setColumnWidth(idx + 1, w));
  }
  return sheet;
}

function ensureConfigSheet_(ss) {
  let sheet = ss.getSheetByName(CONFIG.SHEET_CONFIG);
  if (!sheet) {
    sheet = ss.insertSheet(CONFIG.SHEET_CONFIG);
  }
  if (sheet.getLastRow() === 0) {
    const headerRange = sheet.getRange(1, 1, 1, CONFIG_HEADERS.length);
    headerRange.setValues([CONFIG_HEADERS]);
    headerRange
      .setBackground("#0f172a")
      .setFontColor("#ffffff")
      .setFontWeight("bold")
      .setHorizontalAlignment("center")
      .setVerticalAlignment("middle");
    sheet.setRowHeight(1, 32);
    sheet.setFrozenRows(1);

    const rows = [
      ["NAMA_LOKASI", CONFIG.MUSHOLA.namaLokasi, "Nama lokasi area absen sholat"],
      ["LATITUDE", CONFIG.MUSHOLA.lat !== null ? String(CONFIG.MUSHOLA.lat) : "", "Garis lintang titik tengah mushola (contoh: -3.456789)"],
      ["LONGITUDE", CONFIG.MUSHOLA.lng !== null ? String(CONFIG.MUSHOLA.lng) : "", "Garis bujur titik tengah mushola (contoh: 122.123456)"],
      ["RADIUS_METER", String(CONFIG.MUSHOLA.radiusMeters), "Jarak maksimal siswa dari titik mushola (meter)"],
      ["MAX_AKURASI_METER", String(CONFIG.MUSHOLA.maxAccuracyMeters), "Batas toleransi akurasi GPS perangkat (meter)"],
      ["WAJIB_AREA_MUSHOLA", CONFIG.MUSHOLA.enforceLocation ? "TRUE" : "FALSE", "TRUE = wajib berada dalam radius mushola untuk bisa absen"],
      ["BLOKIR_FAKE_GPS", CONFIG.MUSHOLA.blockMockLocation ? "TRUE" : "FALSE", "TRUE = tolak jika terdeteksi aplikasi Fake GPS (Android)"],
      ["DIPERBARUI_PADA", "", "Waktu terakhir titik lokasi diperbarui"]
    ];
    sheet.getRange(2, 2, rows.length, 1).setNumberFormat("@");
    sheet.getRange(2, 1, rows.length, 3).setValues(rows);
    sheet.setColumnWidth(1, 190);
    sheet.setColumnWidth(2, 220);
    sheet.setColumnWidth(3, 420);
  }
  return sheet;
}

function getMusholaLocationConfig_(ss) {
  const sheet = ensureConfigSheet_(ss);
  const lastRow = sheet.getLastRow();
  const map = {};

  if (lastRow >= 2) {
    const rows = sheet.getRange(2, 1, lastRow - 1, 2).getDisplayValues();
    rows.forEach(r => {
      const k = String(r[0] || "").trim().toUpperCase();
      const v = String(r[1] || "").trim();
      if (k) map[k] = v;
    });
  }

  const sheetLat = parseCoord_(map.LATITUDE, -90, 90);
  const sheetLng = parseCoord_(map.LONGITUDE, -180, 180);
  const cfgLat = parseCoord_(CONFIG.MUSHOLA.lat, -90, 90);
  const cfgLng = parseCoord_(CONFIG.MUSHOLA.lng, -180, 180);

  const lat = (sheetLat !== null && sheetLng !== null) ? sheetLat : cfgLat;
  const lng = (sheetLat !== null && sheetLng !== null) ? sheetLng : cfgLng;

  const radiusParsed = parseInt(map.RADIUS_METER, 10);
  const radiusMeters = !isNaN(radiusParsed) && radiusParsed >= 5
    ? radiusParsed
    : CONFIG.MUSHOLA.radiusMeters;

  const accParsed = parseInt(map.MAX_AKURASI_METER, 10);
  const maxAccuracyMeters = !isNaN(accParsed) && accParsed >= 15
    ? accParsed
    : CONFIG.MUSHOLA.maxAccuracyMeters;

  const enforceLocation = map.WAJIB_AREA_MUSHOLA !== undefined && map.WAJIB_AREA_MUSHOLA !== ""
    ? String(map.WAJIB_AREA_MUSHOLA).toUpperCase() !== "FALSE"
    : CONFIG.MUSHOLA.enforceLocation;

  const blockMockLocation = map.BLOKIR_FAKE_GPS !== undefined && map.BLOKIR_FAKE_GPS !== ""
    ? String(map.BLOKIR_FAKE_GPS).toUpperCase() !== "FALSE"
    : CONFIG.MUSHOLA.blockMockLocation;

  return {
    configured: lat !== null && lng !== null && !(lat === 0 && lng === 0),
    namaLokasi: map.NAMA_LOKASI || CONFIG.MUSHOLA.namaLokasi,
    lat: lat,
    lng: lng,
    radiusMeters: radiusMeters,
    maxAccuracyMeters: maxAccuracyMeters,
    enforceLocation: enforceLocation,
    blockMockLocation: blockMockLocation,
    updatedAt: map.DIPERBARUI_PADA || ""
  };
}

function saveMusholaLocationConfig_(ss, cfg) {
  const sheet = ensureConfigSheet_(ss);
  const nowStr = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, "yyyy-MM-dd HH:mm:ss");
  const updates = {
    NAMA_LOKASI: cfg.namaLokasi,
    LATITUDE: Number(cfg.lat).toFixed(6),
    LONGITUDE: Number(cfg.lng).toFixed(6),
    RADIUS_METER: String(cfg.radiusMeters),
    MAX_AKURASI_METER: String(cfg.maxAccuracyMeters),
    WAJIB_AREA_MUSHOLA: cfg.enforceLocation ? "TRUE" : "FALSE",
    BLOKIR_FAKE_GPS: cfg.blockMockLocation ? "TRUE" : "FALSE",
    DIPERBARUI_PADA: nowStr
  };

  const lastRow = sheet.getLastRow();
  const existingKeys = lastRow >= 2
    ? sheet.getRange(2, 1, lastRow - 1, 1).getDisplayValues().map(r => String(r[0] || "").trim().toUpperCase())
    : [];

  Object.keys(updates).forEach(key => {
    const idx = existingKeys.indexOf(key);
    if (idx !== -1) {
      const cell = sheet.getRange(idx + 2, 2);
      cell.setNumberFormat("@");
      cell.setValue(updates[key]);
    } else {
      const newRow = sheet.getLastRow() + 1;
      sheet.getRange(newRow, 2).setNumberFormat("@");
      sheet.getRange(newRow, 1, 1, 3).setValues([[key, updates[key], ""]]);
      existingKeys.push(key);
    }
  });

  return getMusholaLocationConfig_(ss);
}

function parseCoord_(val, minVal, maxVal) {
  if (val === null || val === undefined || val === "") return null;
  const normalized = String(val).trim().replace(",", ".");
  if (!/^-?\d+(\.\d+)?$/.test(normalized)) return null;
  const num = parseFloat(normalized);
  if (isNaN(num) || num < minVal || num > maxVal) return null;
  return num;
}

function calculateDistanceMeters_(lat1, lon1, lat2, lon2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c);
}

function upsertRekapSiswa_(rekapSheet, entry) {
  const lastRow = rekapSheet.getLastRow();
  let foundRow = -1;

  if (lastRow >= 2) {
    const nisnList = rekapSheet.getRange(2, 2, lastRow - 1, 1).getDisplayValues();
    for (let i = 0; i < nisnList.length; i++) {
      if (normalizeId_(nisnList[i][0]) === entry.nisn) {
        foundRow = i + 2;
        break;
      }
    }
  }

  const terakhirLabel = entry.tanggal + " " + entry.waktu;

  if (foundRow !== -1) {
    const currentDzuhur = parseInt(rekapSheet.getRange(foundRow, 6).getValue(), 10) || 0;
    const currentAshar = parseInt(rekapSheet.getRange(foundRow, 7).getValue(), 10) || 0;
    const newDzuhur = entry.sholat === "Dzuhur" ? currentDzuhur + 1 : currentDzuhur;
    const newAshar = entry.sholat === "Ashar" ? currentAshar + 1 : currentAshar;

    rekapSheet.getRange(foundRow, 3).setNumberFormat("@").setValue(entry.nis);
    rekapSheet.getRange(foundRow, 4).setValue(entry.nama);
    rekapSheet.getRange(foundRow, 5).setValue(entry.kelas);
    rekapSheet.getRange(foundRow, 6).setValue(newDzuhur);
    rekapSheet.getRange(foundRow, 7).setValue(newAshar);
    rekapSheet.getRange(foundRow, 8).setValue(newDzuhur + newAshar);
    rekapSheet.getRange(foundRow, 9).setNumberFormat("@").setValue(terakhirLabel);
    rekapSheet.getRange(foundRow, 10).setValue(entry.sholat);
  } else {
    const newRow = lastRow + 1;
    const prevRekapNo = lastRow >= 2
      ? (parseInt(rekapSheet.getRange(lastRow, 1).getValue(), 10) || (lastRow - 1))
      : 0;
    const no = Math.max(lastRow >= 2 ? lastRow : 1, prevRekapNo + 1);
    const dz = entry.sholat === "Dzuhur" ? 1 : 0;
    const as = entry.sholat === "Ashar" ? 1 : 0;

    rekapSheet.getRange(newRow, 2, 1, 2).setNumberFormat("@");
    rekapSheet.getRange(newRow, 9).setNumberFormat("@");
    rekapSheet.getRange(newRow, 1, 1, REKAP_HEADERS.length).setValues([[
      no,
      entry.nisn,
      entry.nis,
      entry.nama,
      entry.kelas,
      dz,
      as,
      dz + as,
      terakhirLabel,
      entry.sholat
    ]]);
  }
}

function classifyBarcode_(code) {
  if (!code) return null;
  if (CONFIG.VALID_BARCODES.UNIVERSAL.indexOf(code) !== -1) return "UNIVERSAL";
  if (CONFIG.VALID_BARCODES.DZUHUR.indexOf(code) !== -1) return "DZUHUR";
  if (CONFIG.VALID_BARCODES.ASHAR.indexOf(code) !== -1) return "ASHAR";
  return null;
}

function detectActivePrayerByTime_(hhmm) {
  if (isTimeInRange_(hhmm, CONFIG.WINDOWS.Dzuhur.start, CONFIG.WINDOWS.Dzuhur.end)) {
    return "Dzuhur";
  }
  if (isTimeInRange_(hhmm, CONFIG.WINDOWS.Ashar.start, CONFIG.WINDOWS.Ashar.end)) {
    return "Ashar";
  }
  return null;
}

function isTimeInRange_(hhmm, start, end) {
  const toMin = (str) => {
    const parts = String(str).split(":");
    return (parseInt(parts[0], 10) * 60) + parseInt(parts[1], 10);
  };
  const current = toMin(hhmm);
  return current >= toMin(start) && current <= toMin(end);
}

function sanitizeSheetCell_(val) {
  const s = String(val || "").trim();
  if (!s) return "";
  return /^[=+\-@\t\r]/.test(s) ? ("'" + s) : s;
}

function normalizeId_(val) {
  return String(val || "").replace(/^'+/, "").trim();
}

function formatDate_(date) {
  return Utilities.formatDate(date, CONFIG.TIMEZONE, "yyyy-MM-dd");
}

function formatTime_(date) {
  return Utilities.formatDate(date, CONFIG.TIMEZONE, "HH:mm");
}

function formatTimeWithSeconds_(date) {
  return Utilities.formatDate(date, CONFIG.TIMEZONE, "HH:mm:ss");
}

function formatHariIndo_(date) {
  const dayNum = parseInt(Utilities.formatDate(date, CONFIG.TIMEZONE, "u"), 10); // 1=Mon..7=Sun
  const names = {
    1: "Senin",
    2: "Selasa",
    3: "Rabu",
    4: "Kamis",
    5: "Jumat",
    6: "Sabtu",
    7: "Minggu"
  };
  return names[dayNum] || "-";
}

function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
