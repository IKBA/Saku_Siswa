/**
 * ============================================================================
 * SAKU SISWA — GOOGLE APPS SCRIPT ABSENSI SHOLAT DZUHUR & ASHAR
 * SMAN 1 Konawe Utara
 * ============================================================================
 * Cara Pemasangan Singkat:
 * 1. Buka Google Spreadsheet baru (https://sheets.new).
 * 2. Klik menu: Ekstensi (Extensions) -> Apps Script.
 * 3. Hapus semua kode bawaan, lalu tempel (paste) seluruh kode file ini.
 * 4. Simpan (Ctrl+S), lalu jalankan fungsi "setupSpreadsheet" sekali untuk
 *    membuat sheet & format kolom otomatis (izinkan akses saat diminta).
 * 5. Klik "Terapkan" (Deploy) -> "Deployment baru" (New deployment)
 *    - Jenis (Type): Aplikasi Web (Web app)
 *    - Jalankan sebagai (Execute as): Saya (Me)
 *    - Yang memiliki akses (Who has access): Siapa saja (Anyone)
 * 6. Salin URL Web App (berakhiran /exec) lalu tempel ke SHOLAT_CONFIG
 *    pada file app.js di aplikasi Saku Siswa.
 * ============================================================================
 */

const CONFIG = {
  SHEET_LOG: "Absensi_Sholat",
  SHEET_REKAP: "Rekap_Siswa",
  TIMEZONE: "Asia/Makassar", // WITA (UTC+8) untuk Konawe Utara; ubah ke "Asia/Jakarta" jika WIB

  // Kunci keamanan ringan agar hanya aplikasi resmi yang bisa mencatat absen
  // Harus sama dengan SHOLAT_CONFIG.appKey di app.js (kosongkan "" jika tidak ingin pakai kunci)
  SHARED_APP_KEY: "SAKU_SISWA_SHOLAT_2026",

  // Validasi jam sholat di server Google Sheets (mencegah manipulasi jam HP siswa)
  // Ubah sementara menjadi false jika ingin uji coba scan di luar jam sholat
  ENFORCE_TIME_WINDOW: true,

  // Rentang jam absen (format HH:mm, 24 jam)
  WINDOWS: {
    Dzuhur: { start: "11:30", end: "14:30" },
    Ashar:  { start: "14:45", end: "17:45" }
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
  "Timestamp Server"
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

/**
 * Jalankan fungsi ini satu kali dari editor Apps Script untuk membuat
 * sheet "Absensi_Sholat" dan "Rekap_Siswa" beserta format header.
 */
function setupSpreadsheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  ensureLogSheet_(ss);
  ensureRekapSheet_(ss);
  return "Setup selesai! Sheet '" + CONFIG.SHEET_LOG + "' dan '" + CONFIG.SHEET_REKAP + "' siap digunakan.";
}

/**
 * HTTP GET Handler
 * - ?action=ping -> Cek status koneksi Spreadsheet
 * - ?action=history&nisn=... -> Ambil riwayat absen sholat milik siswa tertentu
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

    if (action === "ping") {
      const sheet = ensureLogSheet_(ss);
      ensureRekapSheet_(ss);
      return jsonResponse_({
        success: true,
        message: "Koneksi Google Spreadsheet Absensi Sholat aktif.",
        spreadsheetName: ss.getName(),
        sheetName: sheet.getName(),
        timezone: CONFIG.TIMEZONE,
        enforceTimeWindow: CONFIG.ENFORCE_TIME_WINDOW,
        serverDate: formatDate_(now),
        serverTime: formatTime_(now),
        totalRows: Math.max(0, sheet.getLastRow() - 1)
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
        const values = sheet.getRange(2, 1, lastRow - 1, LOG_HEADERS.length).getDisplayValues();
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
              synced: true
            });
          }
        }
      }

      return jsonResponse_({
        success: true,
        serverDate: formatDate_(now),
        serverTime: formatTime_(now),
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
 * Menerima pencatatan absensi sholat Dzuhur / Ashar dari aplikasi Saku Siswa.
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
    if (action !== "absen_sholat") {
      return jsonResponse_({ success: false, error: "Action POST tidak dikenali." });
    }

    const nisn = normalizeId_(payload.nisn || "");
    const nis = normalizeId_(payload.nis || "");
    const nama = String(payload.nama || "").trim();
    const kelas = String(payload.kelas || "-").trim();
    const kodeBarcode = String(payload.kodeBarcode || "").trim().toUpperCase();
    const perangkat = String(payload.perangkat || "Aplikasi Saku Siswa").trim();

    if (!nisn || !nama) {
      return jsonResponse_({ success: false, error: "Data siswa (NISN dan Nama) tidak lengkap." });
    }

    // Validasi kode barcode mushola
    const barcodeType = classifyBarcode_(kodeBarcode);
    if (!barcodeType) {
      return jsonResponse_({
        success: false,
        code: "INVALID_BARCODE",
        error: "Barcode tidak dikenali sebagai barcode absensi mushola resmi."
      });
    }

    // Gunakan waktu server resmi (agar aman dari manipulasi jam HP siswa)
    const now = new Date();
    const tanggal = formatDate_(now);
    const waktuScan = formatTimeWithSeconds_(now);
    const waktuHHMM = formatTime_(now);
    const hari = formatHariIndo_(now);
    const timestampServer = Utilities.formatDate(now, CONFIG.TIMEZONE, "yyyy-MM-dd HH:mm:ss");

    // Tentukan jenis sholat (Dzuhur / Ashar)
    let sholat = "";
    const activeWindowSholat = detectActivePrayerByTime_(waktuHHMM);

    if (barcodeType === "DZUHUR") {
      sholat = "Dzuhur";
    } else if (barcodeType === "ASHAR") {
      sholat = "Ashar";
    } else {
      // Barcode universal: deteksi dari jam sholat, atau fallback dari payload jika enforce=false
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

    // Validasi kesesuaian waktu sholat jika ENFORCE_TIME_WINDOW aktif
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

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ensureLogSheet_(ss);
    const rekapSheet = ensureRekapSheet_(ss);

    // Cek duplikasi: maksimal 1x absen per sholat per hari per siswa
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

    // Tambahkan baris baru (pertahankan format teks agar angka 0 di depan NISN tidak hilang)
    const nextNo = lastRow >= 2 ? lastRow : 1;
    const newRowIndex = lastRow + 1;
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
      timestampServer
    ];

    const targetRange = sheet.getRange(newRowIndex, 1, 1, LOG_HEADERS.length);
    // Format kolom teks (Tanggal, Waktu, NISN, NIS, Timestamp) sebelum menulis nilai
    sheet.getRange(newRowIndex, 2).setNumberFormat("@");
    sheet.getRange(newRowIndex, 4).setNumberFormat("@");
    sheet.getRange(newRowIndex, 6, 1, 2).setNumberFormat("@");
    sheet.getRange(newRowIndex, 13).setNumberFormat("@");
    targetRange.setValues([rowData]);
    targetRange.setVerticalAlignment("middle");

    // Warnai badge status Hadir & jenis sholat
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

    // Perbarui ringkasan pada sheet Rekap_Siswa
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
 * HELPER FUNCTIONS
 * ============================================================================ */

function ensureLogSheet_(ss) {
  let sheet = ss.getSheetByName(CONFIG.SHEET_LOG);
  if (!sheet) {
    sheet = ss.insertSheet(CONFIG.SHEET_LOG);
  }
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

    const widths = [50, 110, 90, 95, 110, 125, 100, 220, 110, 90, 185, 180, 165];
    widths.forEach((w, idx) => sheet.setColumnWidth(idx + 1, w));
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
    const no = lastRow >= 2 ? lastRow : 1;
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
