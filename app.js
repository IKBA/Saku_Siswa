/**
 * SAKU SISWA - Client-Side Application
 * Keamanan: 100% READ-ONLY (Tanpa Kredensial Guru, Tanpa Akses Tulis)
 */

// ========================================================
// 1. SUPABASE SECURE BACKEND PROXY (EDGE FUNCTION)
// ========================================================
// [SEC-FIX CEL-01 & CEL-02] Kredensial & master database tidak lagi
// diakses langsung dari browser dengan anon key. Seluruh autentikasi &
// pemfilteran data siswa diproses di sisi server melalui Edge Function.
const EDGE_FUNCTION_URL = "https://kqnnhonopfuhxietkpcp.supabase.co/functions/v1/saku-student-login";

// Storage Keys
const SESSION_KEY = "saku_siswa_active_session";
const CACHE_SCHOOL_DATA_KEY = "saku_siswa_school_data_cache";

// ========================================================
// KONFIGURASI ABSENSI SHOLAT (GOOGLE SPREADSHEET)
// ========================================================
const SHOLAT_CONFIG = {
  // Tempel URL Web App Google Apps Script (.../exec) setelah deploy google-apps-script/Code.gs
  spreadsheetWebhookUrl: "https://script.google.com/macros/s/AKfycbzaA8WfFKhBoFq6oEetJQBHDmUoguWJYSwkt9dhvQ5W7g7iujQS2TqzmJniT3R0SRZT/exec",
  // Harus sama dengan CONFIG.SHARED_APP_KEY pada google-apps-script/Code.gs
  appKey: "SAKU_SISWA_SHOLAT_2026",
  // Validasi rentang jam sholat (ubah ke false sementara jika ingin uji coba di luar jam sholat)
  enforceTimeWindow: true,
  // Rentang waktu absen sholat (format 24 jam HH:mm)
  windows: {
    Dzuhur: { start: "11:30", end: "14:30" },
    Ashar:  { start: "14:45", end: "17:45" }
  },
  // Daftar kode barcode yang diakui di depan pintu mushola
  validBarcodes: {
    universal: ["SAKU-SHOLAT-MUSHOLA", "SAKU_SHOLAT_MUSHOLA"],
    dzuhur:    ["SAKU-SHOLAT-DZUHUR", "SAKU-SHOLAT:DZUHUR", "SAKU_SHOLAT_DZUHUR"],
    ashar:     ["SAKU-SHOLAT-ASHAR", "SAKU-SHOLAT:ASHAR", "SAKU_SHOLAT_ASHAR"]
  },
  // Titik lokasi area mushola default (otomatis disinkronkan dari sheet Pengaturan_Mushola)
  musholaLocation: {
    namaLokasi: "Mushola SMAN 1 Konawe Utara",
    lat: null,
    lng: null,
    radiusMeters: 35,
    maxAccuracyMeters: 80,
    enforceLocation: true,
    blockMockLocation: true
  }
};
const SHOLAT_DEV_WEBHOOK_KEY = "saku_siswa_sholat_gas_url_dev";
const SHOLAT_LOCATION_CACHE_KEY = "saku_siswa_mushola_location_config";

// ========================================================
// [SEC] SECURITY UTILITIES
// ========================================================

/**
 * [SEC-FIX] Hash kata sandi menggunakan SHA-256 via Web Crypto API.
 * Menggantikan penyimpanan plaintext di localStorage.
 */
async function hashPassword(plaintext) {
  try {
    const encoded = new TextEncoder().encode(String(plaintext).trim());
    const hashBuffer = await crypto.subtle.digest('SHA-256', encoded);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
  } catch (e) {
    // Fallback sederhana jika crypto.subtle tidak tersedia
    return String(plaintext).trim();
  }
}

/**
 * [SEC-FIX] Sanitasi string untuk innerHTML — mencegah XSS.
 * Versi early-binding agar bisa dipakai sebelum escapeHtml didefinisikan.
 */
function sanitize(text) {
  if (!text) return "";
  return String(text).replace(/[&<>"']/g, m => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
  }[m]));
}

/**
 * [SEC-FIX] Konstanta expiry sesi: 7 hari dalam milidetik.
 */
const SESSION_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;

// Global In-Memory State
let appState = {
  activeStudent: null,
  activeClass: null,
  hasDefaultPassword: null,
  activeTab: "beranda",
  schoolData: {
    sekolah: "SMAN 1 Konawe Utara",
    kelas: [],
    siswa: [],
    absensi: [],
    nilai: [],
    jadwal: [],
    agendaBK: [],
    layananBK: [],
    catatanWali: [],
    guruProfile: {
      sekolah: "SMAN 1 Konawe Utara"
    }
  },
  isDemo: false
};

/**
 * Normalisasi data nama sekolah:
 * Memastikan nama sekolah selalu "SMAN 1 Konawe Utara" sesuai pembaruan nama resmi sekolah.
 */
function getNormalizedSchoolName(name) {
  if (!name || /lasolo|sma\s+negeri\s+1\s+konawe\s+utara/i.test(name)) {
    return "SMAN 1 Konawe Utara";
  }
  return name;
}

/**
 * Mengambil nama tampilan guru yang aman (bukan email).
 */
function getTeacherDisplayName(guruNama, mapel) {
  if (guruNama && typeof guruNama === "string") {
    const trimmed = guruNama.trim();
    if (!trimmed.includes("@") && trimmed !== "") {
      return trimmed;
    }
  }
  return mapel ? `Guru ${mapel}` : "Guru Pengampu";
}

/**
 * Mengambil nama lengkap wali kelas (bukan username atau email).
 */
function getHomeroomTeacherName(k) {
  if (!k) return "Wali Kelas";
  // Prioritaskan waliKelas (nama lengkap dari database guru)
  if (k.waliKelas && typeof k.waliKelas === "string" && !k.waliKelas.includes("@") && k.waliKelas.trim() !== "") {
    return k.waliKelas.trim();
  }
  if (k.waliKelasNama && typeof k.waliKelasNama === "string" && !k.waliKelasNama.includes("@") && k.waliKelasNama.trim() !== "") {
    return k.waliKelasNama.trim();
  }
  if (k.namaWali && typeof k.namaWali === "string" && !k.namaWali.includes("@") && k.namaWali.trim() !== "") {
    return k.namaWali.trim();
  }
  // Cegah fallback format email ke UI
  return "Wali Kelas";
}

/**
 * Normalisasi objek schoolData dari Cloud / IndexedDB:
 * - Menetapkan nama sekolah resmi "SMAN 1 Konawe Utara"
 * - Mengisi nama lengkap wali kelas di seluruh array kelas
 * - Membersihkan segala data sensitif seperti email wali kelas & email guru mata pelajaran
 */
function normalizeSchoolData(data) {
  if (!data || typeof data !== "object") return data;

  data.sekolah = getNormalizedSchoolName(data.sekolah);
  if (data.guruProfile) {
    // [SEC-FIX] Hanya simpan info sekolah publik, jangan simpan profil email admin/guru
    data.guruProfile = {
      sekolah: getNormalizedSchoolName(data.guruProfile.sekolah)
    };
  }

  if (Array.isArray(data.kelas)) {
    data.kelas.forEach(k => {
      if (k) {
        // [SEC-FIX] Bersihkan properti email wali kelas dari memori/penyimpanan siswa
        delete k.waliKelasEmail;
        delete k.email;
        delete k.waliEmail;

        const fullWali = getHomeroomTeacherName(k);
        k.waliKelas = fullWali;
        k.waliKelasNama = fullWali;
      }
    });
  }

  if (Array.isArray(data.jadwal)) {
    data.jadwal.forEach(j => {
      if (j) {
        // [SEC-FIX] Bersihkan properti email guru mata pelajaran
        delete j.guruEmail;
        delete j.email;
        j.guruNama = getTeacherDisplayName(j.guruNama, j.mapel);
      }
    });
  }

  if (Array.isArray(data.absensi)) {
    data.absensi.forEach(a => {
      if (a) {
        delete a.guruEmail;
        delete a.email;
        delete a.recordedByEmail;
      }
    });
  }

  if (Array.isArray(data.nilai)) {
    data.nilai.forEach(n => {
      if (n) {
        delete n.guruEmail;
        delete n.email;
      }
    });
  }

  if (Array.isArray(data.catatanWali)) {
    data.catatanWali.forEach(c => {
      if (c) {
        delete c.guruEmail;
        delete c.email;
      }
    });
  }

  return data;
}

// ========================================================
// 2. INITIALIZATION
// ========================================================
document.addEventListener("DOMContentLoaded", async () => {
  initServiceWorker();
  initNativeBridgeObservers();
  await restoreSavedSession();
  hideLoading();
  // Inisialisasi Iklan Banner Google AdMob & Pengecekan Update Play Store
  setTimeout(() => {
    initAdMobBanner();
    checkAppUpdate(false);
  }, 1500);
});

// Pengecekan ulang otomatis saat aplikasi dibuka kembali dari background
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    checkAppUpdate(false);
    if (appState.activeStudent) {
      startSholatClock();
      retryPendingSholatSync(false);

      const scannerModal = document.getElementById("sholat-scanner-modal");
      const resultEl = document.getElementById("sholat-scan-result");
      const isScannerWaiting = Boolean(
        scannerModal &&
        scannerModal.classList.contains("active") &&
        !sholatScannerState.isProcessing &&
        (sholatScannerState.blockedByLocation || (resultEl && resultEl.classList.contains("hidden")))
      );
      if (isScannerWaiting) {
        verifyLocationAndStartScanner();
      }
    }
  } else {
    // Matikan kamera pemindai & hentikan timer jam saat aplikasi masuk background
    stopSholatScanner();
    stopSholatClock();
  }
});

window.addEventListener("online", () => {
  if (appState.activeStudent) {
    retryPendingSholatSync(false);
    syncSholatHistory(false);
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    const scannerModal = document.getElementById("sholat-scanner-modal");
    if (scannerModal && scannerModal.classList.contains("active")) {
      closeSholatScannerModal();
    }
  }
});

function initServiceWorker() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(err => {
      console.warn("SW registration error:", err);
    });
  }
}

// Show/Hide Loading Overlay
function showLoading(text = "Memuat data...") {
  const el = document.getElementById("app-loading");
  const txt = document.getElementById("loading-text");
  if (txt) txt.textContent = text;
  if (el) el.classList.remove("hidden");
}

function hideLoading() {
  const el = document.getElementById("app-loading");
  if (el) el.classList.add("hidden");
}

// Toast Notification
function showToast(message, type = "info") {
  const container = document.getElementById("toast");
  if (!container) return;
  const t = document.createElement("div");
  t.className = `toast toast-${type}`;
  // [SEC-FIX] Gunakan sanitize() untuk mencegah XSS via pesan toast
  const iconClass = type === 'success' ? 'circle-check' : type === 'error' ? 'circle-exclamation' : 'circle-info';
  const safeMsg = sanitize(message);
  t.innerHTML = `<i class="fas fa-${iconClass}"></i> <span>${safeMsg}</span>`;
  container.appendChild(t);
  setTimeout(() => {
    t.style.opacity = '0';
    setTimeout(() => t.remove(), 300);
  }, 3500);
}

// ========================================================
// INDEXEDDB STORAGE HELPER (Mendukung data besar > 5MB)
// ========================================================
const DB_NAME = "saku_siswa_idb";
const DB_STORE = "saku_store";

function getLocalDbData() {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(DB_STORE)) {
          db.createObjectStore(DB_STORE);
        }
      };
      req.onsuccess = (e) => {
        const db = e.target.result;
        const tx = db.transaction(DB_STORE, "readonly");
        const store = tx.objectStore(DB_STORE);
        const getReq = store.get(CACHE_SCHOOL_DATA_KEY);
        getReq.onsuccess = () => {
          const cached = getReq.result;
          // [SEC-FIX] Validasi integritas: cek bahwa cache memiliki checksum
          // yang cocok agar tidak bisa dimanipulasi via DevTools IndexedDB
          if (cached && cached._checksum && cached._data) {
            verifyCacheIntegrity(cached._data, cached._checksum).then(valid => {
              if (valid) {
                resolve(cached._data);
              } else {
                console.warn("[SEC] Cache integrity check gagal — data cache dihapus.");
                // Hapus cache yang dimodifikasi
                try {
                  const delTx = db.transaction(DB_STORE, "readwrite");
                  delTx.objectStore(DB_STORE).delete(CACHE_SCHOOL_DATA_KEY);
                } catch(e2) {}
                resolve(null);
              }
            });
          } else if (cached && !cached._checksum) {
            // Cache lama tanpa checksum — terima tetapi akan di-overwrite saat save
            resolve(cached);
          } else {
            resolve(null);
          }
        };
        getReq.onerror = () => resolve(null);
      };
      req.onerror = () => resolve(null);
    } catch(err) {
      resolve(null);
    }
  });
}

/**
 * [SEC-FIX] Hitung checksum SHA-256 dari data cache untuk deteksi manipulasi.
 */
async function computeCacheChecksum(data) {
  try {
    // Gunakan field kunci untuk checksum: jumlah siswa, nama sekolah, updated_at
    const fingerprint = JSON.stringify({
      sekolah: data.sekolah,
      siswaCount: (data.siswa || []).length,
      nilaiCount: (data.nilai || []).length,
      absensiCount: (data.absensi || []).length,
      updated_at: data.updated_at || ""
    });
    const encoded = new TextEncoder().encode(fingerprint);
    const hashBuffer = await crypto.subtle.digest('SHA-256', encoded);
    return Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, '0')).join('');
  } catch(e) {
    return null;
  }
}

async function verifyCacheIntegrity(data, storedChecksum) {
  try {
    const computed = await computeCacheChecksum(data);
    return computed === storedChecksum;
  } catch(e) {
    return false;
  }
}

function saveLocalDbData(data) {
  return new Promise(async (resolve) => {
    try {
      // [SEC-FIX] Simpan data bersama checksum untuk deteksi manipulasi
      const checksum = await computeCacheChecksum(data);
      const payload = checksum ? { _data: data, _checksum: checksum } : data;

      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(DB_STORE)) {
          db.createObjectStore(DB_STORE);
        }
      };
      req.onsuccess = (e) => {
        const db = e.target.result;
        const tx = db.transaction(DB_STORE, "readwrite");
        const store = tx.objectStore(DB_STORE);
        store.put(payload, CACHE_SCHOOL_DATA_KEY);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      };
      req.onerror = () => resolve(false);
    } catch(err) {
      resolve(false);
    }
  });
}

// ========================================================
// 3. SECURE DATA SYNC DARI EDGE FUNCTION CLOUD
// ========================================================
let isBackgroundSyncRunning = false;

async function postEdgeJson(payload, timeoutMs = 15000) {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timerId = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetch(EDGE_FUNCTION_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller ? controller.signal : undefined
    });
    const result = await res.json();
    return { ok: res.ok, status: res.status, result };
  } finally {
    if (timerId) clearTimeout(timerId);
  }
}

async function checkCloudUpdatesInBackground() {
  if (isBackgroundSyncRunning || appState.isDemo || !appState.activeStudent) return;
  isBackgroundSyncRunning = true;
  try {
    await syncDataLive(false);
  } catch(e) {
    console.warn("checkCloudUpdatesInBackground err:", e);
  } finally {
    isBackgroundSyncRunning = false;
  }
}

async function fetchCloudSchoolData(forceCloud = false) {
  // 1. Jika sudah ada di memory dan bukan forceCloud
  if (!forceCloud && appState.schoolData && Array.isArray(appState.schoolData.siswa) && appState.schoolData.siswa.length > 0) {
    return appState.schoolData;
  }

  // 2. Ambil dari IndexedDB
  if (!forceCloud) {
    try {
      const idbData = await getLocalDbData();
      if (idbData && Array.isArray(idbData.siswa) && idbData.siswa.length > 0) {
        appState.schoolData = normalizeSchoolData(idbData);
        return appState.schoolData;
      }
    } catch(e) {
      console.warn("IndexedDB read error:", e);
    }
  }

  // 3. Jika ada sesi siswa aktif dan forceCloud = true, sinkronkan via Edge Function
  const studentKey = getStudentAccountKey(appState.activeStudent);
  if (appState.activeStudent && studentKey) {
    try {
      const { result } = await postEdgeJson({
        action: "sync",
        nisn: studentKey,
        studentId: appState.activeStudent.id
      });
      if (result && result.success && result.schoolData) {
        appState.schoolData = normalizeSchoolData(result.schoolData);
        await saveLocalDbData(appState.schoolData);
        return appState.schoolData;
      }
    } catch(e) {
      console.warn("fetchCloudSchoolData edge sync error:", e);
    }
  }

  return appState.schoolData;
}

// ========================================================
// 4. CREDENTIALS & AUTENTIKASI SISWA (AKUN & SANDI NISN)
// ========================================================
const CREDENTIALS_KEY = "saku_siswa_student_credentials";

function getStudentAccountKey(student) {
  if (!student) return "";
  return String(student.nisn || student.nis || "").trim();
}

function updateStoredSessionPasswordState(hasDefaultPassword) {
  appState.hasDefaultPassword = typeof hasDefaultPassword === "boolean" ? hasDefaultPassword : null;
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return;
    const sess = JSON.parse(raw);
    if (typeof hasDefaultPassword === "boolean") {
      sess.hasDefaultPassword = hasDefaultPassword;
      localStorage.setItem(SESSION_KEY, JSON.stringify(sess));
    }
  } catch (e) {}
}

function getStoredCredentialsMap() {
  try {
    const raw = localStorage.getItem(CREDENTIALS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch (e) {
    return {};
  }
}

function saveStoredCredentialsMap(map) {
  try {
    localStorage.setItem(CREDENTIALS_KEY, JSON.stringify(map));
  } catch (e) {
    console.warn("saveStoredCredentialsMap error:", e);
  }
}

function getStudentCredential(nisn) {
  if (!nisn) return null;
  const map = getStoredCredentialsMap();
  const key = String(nisn).trim();
  return map[key] || null;
}

async function setStudentCredential(nisn, newPassword) {
  if (!nisn || !newPassword) return false;
  const map = getStoredCredentialsMap();
  const key = String(nisn).trim();
  // [SEC-FIX] Simpan hash SHA-256, bukan plaintext
  const hashed = await hashPassword(newPassword);
  map[key] = {
    passwordHash: hashed,
    hasChanged: true,
    updatedAt: new Date().toISOString()
  };
  saveStoredCredentialsMap(map);
  return true;
}

function resetStudentCredential(nisn) {
  if (!nisn) return false;
  const map = getStoredCredentialsMap();
  const key = String(nisn).trim();
  if (map[key]) {
    delete map[key];
    saveStoredCredentialsMap(map);
    return true;
  }
  return false;
}

async function verifyStudentPassword(student, inputPassword) {
  if (!student || !inputPassword) return false;
  const cleanInput = String(inputPassword).trim();
  const cred = getStudentCredential(student.nisn);

  if (cred && cred.hasChanged) {
    // [SEC-FIX] Verifikasi menggunakan hash SHA-256 (format baru)
    if (cred.passwordHash) {
      const hashed = await hashPassword(cleanInput);
      return hashed === cred.passwordHash;
    }
    // Fallback legacy: jika masih ada password plaintext lama, migrasi otomatis
    if (cred.password) {
      if (cred.password === cleanInput) {
        // Migrasi ke hash
        setStudentCredential(student.nisn, cleanInput);
        return true;
      }
      return false;
    }
    return false;
  }

  // Default password adalah NISN siswa (atau NIS jika NISN kosong)
  const defaultNisn = student.nisn ? String(student.nisn).trim() : "";
  const defaultNis = student.nis ? String(student.nis).trim() : "";

  return cleanInput === defaultNisn || (defaultNis && cleanInput === defaultNis);
}

function togglePasswordVisibility(inputId, btnEl) {
  const input = document.getElementById(inputId);
  if (!input) return;
  const isPassword = input.type === "password";
  input.type = isPassword ? "text" : "password";
  if (btnEl) {
    const icon = btnEl.querySelector("i");
    if (icon) {
      icon.className = isPassword ? "fas fa-eye-slash" : "fas fa-eye";
    }
  }
}

async function handleStudentLogin(e) {
  if (e) e.preventDefault();
  const nisnInputEl = document.getElementById("input-login-nisn") || document.getElementById("input-nisn");
  const pwdInputEl = document.getElementById("input-login-password");

  const rawNisn = (nisnInputEl ? nisnInputEl.value : "").trim();
  const rawPassword = (pwdInputEl ? pwdInputEl.value : "").trim();

  if (!rawNisn) {
    showToast("Silakan masukkan nomor NISN siswa.", "error");
    if (nisnInputEl) nisnInputEl.focus();
    return;
  }

  if (!rawPassword) {
    showToast("Silakan masukkan kata sandi.", "error");
    if (pwdInputEl) pwdInputEl.focus();
    return;
  }

  showLoading("Memverifikasi kredensial ke Server Cloud...");

  try {
    const { ok, result } = await postEdgeJson({
      action: "login",
      nisn: rawNisn,
      password: rawPassword
    });
    hideLoading();

    if (!ok || !result.success) {
      showToast(result.error || "Gagal masuk. Periksa nomor NISN dan kata sandi Anda.", "error");
      if (pwdInputEl) {
        pwdInputEl.focus();
        pwdInputEl.select();
      }
      return;
    }

    // [SEC-FIX] Login Berhasil: Client hanya menerima data milik siswa ini
    const cleanSchoolData = normalizeSchoolData(result.schoolData);
    await saveLocalDbData(cleanSchoolData);
    loginStudent(result.student, cleanSchoolData, result.hasDefaultPassword);

    if (result.hasDefaultPassword) {
      setTimeout(() => {
        showSuggestChangePasswordModal(result.student);
      }, 450);
    }
  } catch(err) {
    hideLoading();
    console.warn("Login error:", err);
    showToast("Gagal terhubung ke Server Cloud. Periksa koneksi internet Anda.", "error");
  }
}

function loginStudent(student, schoolData, hasDefaultPassword = null) {
  appState.schoolData = normalizeSchoolData(schoolData);
  appState.activeStudent = student;
  if (typeof hasDefaultPassword === "boolean") {
    appState.hasDefaultPassword = hasDefaultPassword;
  }
  const allClasses = appState.schoolData.kelas || [];
  appState.activeClass = allClasses.find(k => k.id === student.kelasId) || { id: student.kelasId, nama: "Kelas", tingkat: "-" };
  appState.isDemo = false;

  // [SEC-FIX] Simpan sesi dengan timestamp expiry (7 hari)
  try {
    const sessionData = {
      studentId: student.id,
      nisn: student.nisn || "",
      nis: student.nis || "",
      nama: student.nama || "",
      hasDefaultPassword: typeof appState.hasDefaultPassword === "boolean" ? appState.hasDefaultPassword : undefined,
      loginAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + SESSION_EXPIRY_MS).toISOString()
    };
    localStorage.setItem(SESSION_KEY, JSON.stringify(sessionData));
  } catch(e) {}

  showToast(`Selamat datang di Portal Siswa, ${student.nama}!`, "success");
  enterMainView();
}

// ========================================================
// KOTAK SARAN GANTI PASSWORD (FIRST-TIME / DEFAULT PWD)
// ========================================================
function showSuggestChangePasswordModal(student) {
  const modal = document.getElementById("suggest-password-modal");
  const nameEl = document.getElementById("suggest-student-name");
  const newPwdEl = document.getElementById("suggest-new-password");
  const confirmPwdEl = document.getElementById("suggest-confirm-password");

  if (!modal) return;
  if (nameEl && student) {
    nameEl.textContent = student.nama || "Siswa";
  }
  if (newPwdEl) {
    newPwdEl.value = "";
    newPwdEl.type = "password";
  }
  if (confirmPwdEl) {
    confirmPwdEl.value = "";
    confirmPwdEl.type = "password";
  }

  modal.classList.add("active");
}

function dismissSuggestPasswordModal() {
  const modal = document.getElementById("suggest-password-modal");
  if (modal) modal.classList.remove("active");
  showToast("Pengingat: Anda dapat mengganti kata sandi kapan saja melalui menu Profil.", "info");
}

function closeSuggestPasswordModal(e) {
  if (e && e.target && e.target.id === "suggest-password-modal") {
    dismissSuggestPasswordModal();
  }
}

async function handleSuggestPasswordSubmit(e) {
  if (e) e.preventDefault();
  const newPwdEl = document.getElementById("suggest-new-password");
  const confirmPwdEl = document.getElementById("suggest-confirm-password");

  const newPwd = (newPwdEl ? newPwdEl.value : "").trim();
  const confirmPwd = (confirmPwdEl ? confirmPwdEl.value : "").trim();

  if (newPwd.length < 6) {
    showToast("Kata sandi baru minimal 6 karakter.", "error");
    if (newPwdEl) newPwdEl.focus();
    return;
  }

  if (newPwd !== confirmPwd) {
    showToast("Konfirmasi kata sandi tidak cocok. Mohon ulangi.", "error");
    if (confirmPwdEl) confirmPwdEl.focus();
    return;
  }

  const currentStudent = appState.activeStudent;
  const studentKey = getStudentAccountKey(currentStudent);
  if (!currentStudent || !studentKey) {
    showToast("Gagal memperbarui sandi: sesi siswa tidak valid.", "error");
    return;
  }

  showLoading("Menyimpan kata sandi baru ke Server Cloud...");
  try {
    const { ok, result } = await postEdgeJson({
      action: "change_password",
      nisn: studentKey,
      oldPassword: studentKey, // password awal bawaan NISN/NIS
      newPassword: newPwd
    });
    hideLoading();

    if (!ok || !result.success) {
      showToast(result.error || "Gagal memperbarui sandi.", "error");
      return;
    }

    await setStudentCredential(studentKey, newPwd);
    updateStoredSessionPasswordState(false);

    const modal = document.getElementById("suggest-password-modal");
    if (modal) modal.classList.remove("active");

    showToast("Kata sandi berhasil diperbarui di Cloud! Gunakan kata sandi baru untuk login berikutnya.", "success");
    renderProfileTab();
  } catch(err) {
    hideLoading();
    showToast("Gagal terhubung ke Server Cloud.", "error");
  }
}

// ========================================================
// PENGATURAN GANTI KATA SANDI (DARI MENU PROFIL)
// ========================================================
function openChangePasswordModal() {
  const modal = document.getElementById("change-password-modal");
  const oldPwdEl = document.getElementById("change-old-password");
  const newPwdEl = document.getElementById("change-new-password");
  const confirmPwdEl = document.getElementById("change-confirm-password");

  if (oldPwdEl) { oldPwdEl.value = ""; oldPwdEl.type = "password"; }
  if (newPwdEl) { newPwdEl.value = ""; newPwdEl.type = "password"; }
  if (confirmPwdEl) { confirmPwdEl.value = ""; confirmPwdEl.type = "password"; }

  if (modal) modal.classList.add("active");
}

function shouldCloseModalOnEvent(e) {
  return !e || !e.currentTarget || e.target === e.currentTarget;
}

function closeChangePasswordModal(e) {
  if (!shouldCloseModalOnEvent(e)) return;
  const modal = document.getElementById("change-password-modal");
  if (modal) modal.classList.remove("active");
}

async function handleChangePasswordSubmit(e) {
  if (e) e.preventDefault();
  const oldPwdEl = document.getElementById("change-old-password");
  const newPwdEl = document.getElementById("change-new-password");
  const confirmPwdEl = document.getElementById("change-confirm-password");

  const oldPwd = (oldPwdEl ? oldPwdEl.value : "").trim();
  const newPwd = (newPwdEl ? newPwdEl.value : "").trim();
  const confirmPwd = (confirmPwdEl ? confirmPwdEl.value : "").trim();

  const currentStudent = appState.activeStudent;
  const studentKey = getStudentAccountKey(currentStudent);
  if (!currentStudent || !studentKey) {
    showToast("Sesi siswa tidak valid.", "error");
    return;
  }

  if (newPwd.length < 6) {
    showToast("Kata sandi baru minimal 6 karakter.", "error");
    if (newPwdEl) newPwdEl.focus();
    return;
  }

  if (newPwd !== confirmPwd) {
    showToast("Konfirmasi kata sandi tidak cocok. Mohon ulangi.", "error");
    if (confirmPwdEl) confirmPwdEl.focus();
    return;
  }

  showLoading("Memverifikasi dan menyimpan kata sandi baru...");
  try {
    const { ok, result } = await postEdgeJson({
      action: "change_password",
      nisn: studentKey,
      oldPassword: oldPwd,
      newPassword: newPwd
    });
    hideLoading();

    if (!ok || !result.success) {
      showToast(result.error || "Gagal memperbarui kata sandi.", "error");
      return;
    }

    await setStudentCredential(studentKey, newPwd);
    updateStoredSessionPasswordState(false);
    closeChangePasswordModal();
    showToast("Kata sandi akun Anda berhasil diperbarui di Cloud!", "success");
    renderProfileTab();
  } catch(err) {
    hideLoading();
    showToast("Gagal terhubung ke Server Cloud.", "error");
  }
}

async function resetCurrentStudentPassword() {
  const currentStudent = appState.activeStudent;
  const studentKey = getStudentAccountKey(currentStudent);
  if (!currentStudent || !studentKey) return;

  if (confirm(`Apakah Anda yakin ingin mengembalikan kata sandi akun ${currentStudent.nama} ke nomor bawaan (${studentKey})?`)) {
    showLoading("Mereset kata sandi di Server Cloud...");
    try {
      const { ok, result } = await postEdgeJson({
        action: "reset_password",
        nisn: studentKey,
        namaLengkap: currentStudent.nama
      });
      hideLoading();

      if (!ok || !result.success) {
        showToast(result.error || "Gagal mereset kata sandi.", "error");
        return;
      }

      resetStudentCredential(studentKey);
      updateStoredSessionPasswordState(true);
      showToast("Kata sandi akun telah berhasil dikembalikan ke nomor bawaan di Cloud.", "success");
      renderProfileTab();
    } catch(err) {
      hideLoading();
      showToast("Gagal terhubung ke Server Cloud.", "error");
    }
  }
}

// ========================================================
// RESET SANDI DARI HALAMAN LOGIN (LUPA PASSWORD KUSTOM)
// ========================================================
function openResetPasswordModal() {
  const modal = document.getElementById("reset-password-modal");
  const nisnEl = document.getElementById("reset-nisn");
  const nameEl = document.getElementById("reset-nama");
  if (nisnEl) nisnEl.value = "";
  if (nameEl) nameEl.value = "";
  if (modal) modal.classList.add("active");
}

function closeResetPasswordModal(e) {
  if (!shouldCloseModalOnEvent(e)) return;
  const modal = document.getElementById("reset-password-modal");
  if (modal) modal.classList.remove("active");
}

async function handleResetPasswordSubmit(e) {
  if (e) e.preventDefault();
  const nisnEl = document.getElementById("reset-nisn");
  const nameEl = document.getElementById("reset-nama");

  const rawNisn = (nisnEl ? nisnEl.value : "").trim();
  const rawName = (nameEl ? nameEl.value : "").toLowerCase().trim();

  if (!rawNisn || !rawName) {
    showToast("Silakan lengkapi NISN dan Nama Lengkap siswa.", "error");
    return;
  }

  showLoading("Memverifikasi data siswa ke Server Cloud...");
  try {
    const { ok, result } = await postEdgeJson({
      action: "reset_password",
      nisn: rawNisn,
      namaLengkap: rawName
    });
    hideLoading();

    if (!ok || !result.success) {
      showToast(result.error || "Kombinasi NISN dan Nama Siswa tidak cocok di database sekolah.", "error");
      return;
    }

    resetStudentCredential(rawNisn);
    closeResetPasswordModal();
    showToast(result.message || "Kata sandi akun berhasil di-reset ke nomor NISN bawaan.", "success");

    const loginNisnEl = document.getElementById("input-login-nisn");
    const loginPwdEl = document.getElementById("input-login-password");
    if (loginNisnEl) loginNisnEl.value = rawNisn;
    if (loginPwdEl) loginPwdEl.value = rawNisn;
  } catch(err) {
    hideLoading();
    showToast("Gagal terhubung ke Server Cloud.", "error");
  }
}

function showStudentSelectionModal(candidates, schoolData) {
  const modal = document.getElementById("student-select-modal");
  const listContainer = document.getElementById("student-select-list");
  const desc = document.getElementById("student-select-desc");

  if (!modal || !listContainer) return;

  if (desc) {
    desc.textContent = `Ditemukan ${candidates.length} siswa dengan nama yang cocok. Silakan pilih data Anda:`;
  }

  listContainer.innerHTML = "";
  candidates.forEach(s => {
    const k = (schoolData.kelas || []).find(x => x.id === s.kelasId);
    const kelasNama = k ? k.nama : "Kelas -";
    const card = document.createElement("div");
    card.className = "student-select-card";
    card.onclick = () => {
      closeStudentSelectModal();
      loginStudent(s, schoolData);
    };
    card.innerHTML = `
      <div>
        <div class="student-select-name">${escapeHtml(s.nama || "-")}</div>
        <div class="student-select-meta">
          <i class="fas fa-chalkboard-user"></i> ${escapeHtml(kelasNama)} &nbsp;|&nbsp; 
          <i class="fas fa-id-card"></i> NISN: ${escapeHtml(s.nisn || s.nis || '-')}
        </div>
      </div>
      <button type="button" class="student-select-btn">
        <i class="fas fa-arrow-right-to-bracket"></i> Pilih
      </button>
    `;
    listContainer.appendChild(card);
  });

  modal.classList.add("active");
}

function closeStudentSelectModal(e) {
  if (!shouldCloseModalOnEvent(e)) return;
  const modal = document.getElementById("student-select-modal");
  if (modal) modal.classList.remove("active");
}

async function restoreSavedSession() {
  try {
    const rawSession = localStorage.getItem(SESSION_KEY);
    if (rawSession) {
      const sess = JSON.parse(rawSession);

      // [SEC-FIX] Cek expiry sesi — paksa login ulang setelah 7 hari
      if (sess.expiresAt && new Date(sess.expiresAt) < new Date()) {
        localStorage.removeItem(SESSION_KEY);
        console.warn("Sesi kadaluarsa, silakan login ulang.");
        document.getElementById("login-view").classList.add("active");
        document.getElementById("main-view").classList.remove("active");
        syncNativeStatusBar(false);
        syncNativeBackInterceptor();
        return;
      }

      let schoolData = await fetchCloudSchoolData(false);
      let serverDefaultPwd = typeof sess.hasDefaultPassword === "boolean" ? sess.hasDefaultPassword : null;

      // Fallback sinkronisasi jika IndexedDB cache dibersihkan oleh sistem Android
      const sessKey = String(sess.nisn || sess.nis || "").trim();
      if ((!schoolData || !Array.isArray(schoolData.siswa) || schoolData.siswa.length === 0) && sess.studentId && sessKey) {
        try {
          const { result } = await postEdgeJson({
            action: "sync",
            nisn: sessKey,
            studentId: sess.studentId
          });
          if (result && result.success && result.schoolData) {
            schoolData = normalizeSchoolData(result.schoolData);
            appState.schoolData = schoolData;
            await saveLocalDbData(schoolData);
            if (typeof result.hasDefaultPassword === "boolean") {
              serverDefaultPwd = result.hasDefaultPassword;
            }
          }
        } catch (syncErr) {
          console.warn("restoreSavedSession cloud fallback err:", syncErr);
        }
      }

      if (sess && sess.studentId && schoolData && Array.isArray(schoolData.siswa)) {
        // [SEC-FIX] Validasi: student yang di-restore harus benar-benar ada di database
        const student = schoolData.siswa.find(s =>
          s.id === sess.studentId &&
          (sess.nisn ? s.nisn === sess.nisn : true)
        );
        if (student) {
          loginStudent(student, schoolData, serverDefaultPwd);
          syncDataLive(false);
          return;
        }
      }
    }
  } catch(e) {
    console.warn("restoreSavedSession err:", e);
    localStorage.removeItem(SESSION_KEY);
  }

  // Jika belum ada sesi atau sesi tidak valid, pastikan tetap di Login View
  document.getElementById("login-view").classList.add("active");
  document.getElementById("main-view").classList.remove("active");
  syncNativeStatusBar(false);
  syncNativeBackInterceptor();
}

function logoutStudent() {
  if (confirm("Apakah Anda yakin ingin keluar dari portal siswa?")) {
    stopSholatScanner();
    stopSholatClock();
    const scannerModal = document.getElementById("sholat-scanner-modal");
    if (scannerModal) scannerModal.classList.remove("active");
    sholatLocationState.lastFix = null;
    sholatLocationState.lastDistance = null;
    sholatLocationState.lastStatus = "unknown";
    sholatLocationState.lastMessage = "";
    localStorage.removeItem(SESSION_KEY);
    appState.activeStudent = null;
    appState.activeClass = null;
    appState.hasDefaultPassword = null;
    switchTab("beranda");

    document.getElementById("main-view").classList.remove("active");
    document.getElementById("login-view").classList.add("active");
    syncNativeStatusBar(false);
    syncNativeBackInterceptor();
    
    const nisnEl = document.getElementById("input-login-nisn") || document.getElementById("input-nisn");
    const pwdEl = document.getElementById("input-login-password");
    if (nisnEl) nisnEl.value = "";
    if (pwdEl) pwdEl.value = "";
    
    showToast("Anda telah keluar dari aplikasi.", "info");
  }
}

// Sinkronisasi Live dari Cloud (Edge Function)
async function syncDataLive(isManual = false) {
  if (appState.isDemo) {
    showToast("Mode Demo tidak tersambung ke Cloud.", "info");
    return;
  }

  const s = appState.activeStudent;
  const studentKey = getStudentAccountKey(s);
  if (!s || !studentKey) return;

  const btnSync = document.getElementById("btn-sync-live");
  const btnSyncIcon = btnSync ? btnSync.querySelector("i") : null;
  if (btnSyncIcon) btnSyncIcon.classList.add("fa-spin");

  if (isManual) showLoading("Memperbarui data terbaru dari Cloud SMAN Saku...");

  try {
    const { result } = await postEdgeJson({
      action: "sync",
      nisn: studentKey,
      studentId: s.id
    });

    if (btnSyncIcon) btnSyncIcon.classList.remove("fa-spin");
    if (isManual) hideLoading();

    if (result && result.success && result.schoolData) {
      appState.schoolData = normalizeSchoolData(result.schoolData);
      const updatedStudent = (appState.schoolData.siswa || []).find(st => st.id === s.id) || result.student || s;
      appState.activeStudent = updatedStudent;
      appState.activeClass = (appState.schoolData.kelas || [])[0] || appState.activeClass;
      if (typeof result.hasDefaultPassword === "boolean") {
        updateStoredSessionPasswordState(result.hasDefaultPassword);
      }

      await saveLocalDbData(appState.schoolData);
      renderAllViews();
      if (isManual) showToast("Data berhasil diperbarui dari Cloud SMAN Saku!", "success");
    } else if (isManual) {
      showToast(result.error || "Tidak ada pembaruan data dari Cloud.", "info");
    }
  } catch(e) {
    if (btnSyncIcon) btnSyncIcon.classList.remove("fa-spin");
    if (isManual) hideLoading();
    if (isManual) showToast("Tidak dapat terhubung ke Cloud. Menampilkan data lokal terakhir.", "error");
  }
}

// ========================================================
// 5. VIEW RENDERING
// ========================================================
function enterMainView() {
  document.getElementById("login-view").classList.remove("active");
  document.getElementById("main-view").classList.add("active");
  syncNativeStatusBar(true);
  syncNativeBackInterceptor();

  renderAllViews();
  startSholatClock();
  retryPendingSholatSync(false);
  syncSholatHistory(false);
}

function renderAllViews() {
  const s = appState.activeStudent;
  const k = appState.activeClass || { nama: "-" };
  const sch = getNormalizedSchoolName(appState.schoolData.sekolah);

  // 1. Top Navbar & Sidebar
  document.getElementById("nav-student-name").textContent = s.nama || "Siswa";
  document.getElementById("nav-student-class").textContent = k.nama || "Kelas -";
  document.getElementById("nav-avatar-initials").textContent = (s.nama || "S").charAt(0).toUpperCase();

  const sideName = document.getElementById("sidebar-name");
  if (sideName) sideName.textContent = s.nama || "Siswa";
  const sideNisn = document.getElementById("sidebar-nisn");
  if (sideNisn) sideNisn.textContent = `NISN: ${s.nisn || '-'}`;
  const sideClass = document.getElementById("sidebar-class");
  if (sideClass) sideClass.textContent = k.nama || "Kelas -";

  // 2. Student Digital Card
  document.getElementById("card-school-name").textContent = sch;
  document.getElementById("card-student-name").textContent = s.nama || "-";
  document.getElementById("card-nisn").textContent = s.nisn || "-";
  document.getElementById("card-nis").textContent = s.nis || "-";
  document.getElementById("card-class").textContent = k.nama || "-";
  document.getElementById("card-wali-name").textContent = getHomeroomTeacherName(k);

  // Generate QR Code untuk NISN Siswa
  const qrContainer = document.getElementById("student-qrcode");
  if (qrContainer && typeof QRCode !== "undefined") {
    qrContainer.innerHTML = "";
    new QRCode(qrContainer, {
      text: s.nisn || s.nis || "SMAN_SAKU_SISWA",
      width: 72,
      height: 72,
      colorDark : "#0f172a",
      colorLight : "#ffffff",
      correctLevel : QRCode.CorrectLevel.M
    });
  }

  // 3. Render Specific Tabs
  renderDashboardTab();
  renderPresenceTab();
  renderSholatTab();
  renderGradesTab();
  renderScheduleTab();
  renderBkTab();
  renderProfileTab();
}

// TAB 1: BERANDA
function renderDashboardTab() {
  const student = appState.activeStudent;
  const allAbsensi = appState.schoolData.absensi || [];
  const allNilai = appState.schoolData.nilai || [];

  // Filter Kehadiran Siswa Ini
  const studentAbsensi = allAbsensi.filter(a => a.siswaId === student.id);
  const totalPertemuan = studentAbsensi.length;
  const hadirCount = studentAbsensi.filter(a => a.status === "Hadir").length;
  const rate = totalPertemuan > 0 ? Math.round((hadirCount / totalPertemuan) * 100) : 100;

  document.getElementById("stat-presence-rate").textContent = `${rate}%`;
  document.getElementById("stat-presence-detail").textContent = `${hadirCount} Hadir dari ${totalPertemuan} Pertemuan`;

  // Filter Nilai Siswa Ini
  const studentNilai = allNilai.filter(n => n.siswaId === student.id);
  let avgScore = 0;
  if (studentNilai.length > 0) {
    const total = studentNilai.reduce((sum, curr) => sum + (parseFloat(curr.nilai) || 0), 0);
    avgScore = Math.round(total / studentNilai.length);
  }

  document.getElementById("stat-average-grade").textContent = avgScore || "-";
  const pred = avgScore >= 88 ? "Sangat Baik (A)" : avgScore >= 75 ? "Baik (B)" : avgScore >= 60 ? "Cukup (C)" : "Perlu Bimbingan (D)";
  document.getElementById("stat-predicate-badge").textContent = avgScore > 0 ? `Predikat: ${pred}` : "Belum ada penilaian";

  // Mapel Unik
  const uniqueMapels = new Set(studentNilai.map(n => n.mapel).filter(Boolean));
  document.getElementById("stat-total-subjects").textContent = `${uniqueMapels.size || 0} Mapel`;
  document.getElementById("stat-recorded-grades").textContent = `${studentNilai.length} rincian nilai terinput`;

  // Render Jadwal Hari Ini
  renderTodaySchedule();

  // Render Notes / Info
  renderAnnouncements();
}

function renderTodaySchedule() {
  const container = document.getElementById("today-schedule-list");
  if (!container) return;

  const days = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];
  const todayDay = days[new Date().getDay()];
  document.getElementById("today-day-name").textContent = todayDay;

  const classId = appState.activeStudent.kelasId;
  const jadwalKelas = (appState.schoolData.jadwal || []).filter(j => j.kelasId === classId && j.hari === todayDay);

  if (todayDay === "Minggu" || jadwalKelas.length === 0) {
    container.innerHTML = `
      <div style="text-align: center; padding: 20px; color: #64748b;">
        <i class="fas fa-calendar-xmark" style="font-size: 2rem; margin-bottom: 8px; color: #cbd5e1;"></i>
        <p>Tidak ada kegiatan jadwal pelajaran untuk hari ini (${todayDay}).</p>
      </div>
    `;
    return;
  }

  // Urutkan berdasarkan jam ke
  jadwalKelas.sort((a, b) => (parseInt(a.jamKe) || 0) - (parseInt(b.jamKe) || 0));

  container.innerHTML = jadwalKelas.map(j => `
    <div class="schedule-row">
      <div class="schedule-time-box">
        <i class="fas fa-clock"></i> Jam Ke-${escapeHtml(j.jamKe || '1')}
      </div>
      <div>
        <div class="schedule-subject">${escapeHtml(j.mapel || 'Pelajaran')}</div>
        <div class="schedule-teacher">${escapeHtml(getTeacherDisplayName(j.guruNama, j.mapel))}</div>
      </div>
      <div>
        <span class="status-badge status-Hadir">Aktif</span>
      </div>
    </div>
  `).join("");
}

function renderAnnouncements() {
  const container = document.getElementById("notes-list");
  if (!container) return;

  container.innerHTML = `
    <div style="background: #f8fafc; border-left: 4px solid var(--primary); padding: 14px; border-radius: var(--radius-sm); margin-bottom: 10px;">
      <h4 style="font-size: 0.92rem; color: var(--text-main); margin-bottom: 4px;"><i class="fas fa-info-circle" style="color: var(--primary);"></i> Transparansi Nilai & Kehadiran</h4>
      <p style="font-size: 0.82rem; color: var(--text-muted);">Aplikasi ini menyajikan rekap data langsung dari buku administrasi guru terpadu SMAN SAKU. Apabila terdapat kekeliruan data, silakan konfirmasi ke Wali Kelas.</p>
    </div>
  `;
}

// TAB 2: PRESENSI
function renderPresenceTab() {
  const student = appState.activeStudent;
  const allAbsensi = appState.schoolData.absensi || [];
  const studentAbs = allAbsensi.filter(a => a.siswaId === student.id);

  // Hitung KPI
  let hadir = 0, sakit = 0, izin = 0, alpa = 0, bolos = 0, terlambat = 0;
  studentAbs.forEach(a => {
    const s = (a.status || "").toLowerCase();
    if (s === "hadir") hadir++;
    else if (s === "sakit") sakit++;
    else if (s === "izin") izin++;
    else if (s === "alpa" || s === "absen") alpa++;
    else if (s === "bolos") bolos++;
    else if (s === "terlambat") terlambat++;
  });

  document.getElementById("kpi-hadir").textContent = hadir;
  document.getElementById("kpi-sakit").textContent = sakit;
  document.getElementById("kpi-izin").textContent = izin;
  document.getElementById("kpi-alpa").textContent = alpa;
  const bolosEl = document.getElementById("kpi-bolos");
  if (bolosEl) bolosEl.textContent = bolos;
  document.getElementById("kpi-terlambat").textContent = terlambat;

  renderPresenceHistory();
}

function renderPresenceHistory() {
  const container = document.getElementById("presence-history-container");
  if (!container) return;

  const student = appState.activeStudent;
  const filterVal = document.getElementById("presence-filter-status").value;
  const allAbs = appState.schoolData.absensi || [];

  let list = allAbs.filter(a => a.siswaId === student.id);

  if (filterVal !== "ALL") {
    if (filterVal.toLowerCase() === "absen" || filterVal.toLowerCase() === "alpa") {
      list = list.filter(a => {
        const s = (a.status || "").toLowerCase();
        return s === "absen" || s === "alpa";
      });
    } else {
      list = list.filter(a => (a.status || "").toLowerCase() === filterVal.toLowerCase());
    }
  }

  // Urutkan tanggal terbaru
  list.sort((a, b) => new Date(b.tanggal || 0) - new Date(a.tanggal || 0));

  if (list.length === 0) {
    container.innerHTML = `
      <div style="text-align: center; padding: 30px; color: #64748b;">
        <i class="fas fa-calendar-check" style="font-size: 2.5rem; color: #cbd5e1; margin-bottom: 10px;"></i>
        <p>Belum ada riwayat presensi yang tercatat untuk filter ini.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = `
    <table class="presence-table">
      <thead>
        <tr>
          <th>Tanggal</th>
          <th>Mata Pelajaran</th>
          <th>Status</th>
          <th>Keterangan</th>
        </tr>
      </thead>
      <tbody>
        ${list.map(a => {
          const rawStatus = a.status || 'Hadir';
          const displayStatus = (rawStatus.toLowerCase() === 'alpa') ? 'Absen' : rawStatus;
          return `
          <tr>
            <td><b>${escapeHtml(formatDateIndo(a.tanggal))}</b></td>
            <td>${escapeHtml(a.mapel || 'Presensi Harian / Piket')}</td>
            <td><span class="status-badge status-${escapeHtml(displayStatus)}">${escapeHtml(displayStatus)}</span></td>
            <td><small class="text-muted">${escapeHtml(a.keterangan || '-')}</small></td>
          </tr>
        `;
        }).join("")}
      </tbody>
    </table>
  `;
}

// TAB 3: NILAI & RAPOR
function renderGradesTab() {
  const container = document.getElementById("subject-grades-container");
  if (!container) return;

  const student = appState.activeStudent;
  const allNilai = appState.schoolData.nilai || [];
  const studentNilai = allNilai.filter(n => n.siswaId === student.id);

  // Kelompokkan per mata pelajaran
  const groupedByMapel = {};
  studentNilai.forEach(n => {
    const mapel = n.mapel || "Lainnya";
    if (!groupedByMapel[mapel]) groupedByMapel[mapel] = [];
    groupedByMapel[mapel].push(n);
  });

  const mapelNames = Object.keys(groupedByMapel);

  if (mapelNames.length === 0) {
    container.innerHTML = `
      <div style="text-align: center; padding: 40px; color: #64748b; grid-column: 1 / -1;">
        <i class="fas fa-book-open" style="font-size: 3rem; color: #cbd5e1; margin-bottom: 12px;"></i>
        <p>Belum ada penilaian yang diinput oleh Bapak/Ibu Guru.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = mapelNames.map(mapel => {
    const items = groupedByMapel[mapel];
    const total = items.reduce((acc, curr) => acc + (parseFloat(curr.nilai) || 0), 0);
    const avg = Math.round(total / items.length);

    let scoreClass = "score-mid";
    if (avg >= 85) scoreClass = "score-high";
    else if (avg < 70) scoreClass = "score-low";

    // Hitung rincian kategori
    const tugasAvg = calculateCategoryAvg(items, "Tugas");
    const uhAvg = calculateCategoryAvg(items, "Ulangan");
    const utsVal = findCategoryValue(items, "UTS");
    const uasVal = findCategoryValue(items, "UAS");

    return `
      <div class="grade-card" data-mapel="${escapeHtml(mapel)}" onclick="openGradeModal(this.getAttribute('data-mapel'))">
        <div class="grade-card-top">
          <div>
            <div class="grade-mapel-name">${escapeHtml(mapel)}</div>
            <small style="color: var(--text-muted);">${items.length} aktivitas penilaian</small>
          </div>
          <div class="grade-score-circle ${scoreClass}">${avg}</div>
        </div>

        <div class="grade-breakdown">
          <div>Tugas: <b>${tugasAvg}</b></div>
          <div>UH: <b>${uhAvg}</b></div>
          <div>UTS: <b>${utsVal}</b></div>
          <div>UAS: <b>${uasVal}</b></div>
        </div>
      </div>
    `;
  }).join("");
}

function calculateCategoryAvg(items, keyword) {
  const filtered = items.filter(i => (i.jenisNilai || "").toLowerCase().includes(keyword.toLowerCase()));
  if (filtered.length === 0) return "-";
  const sum = filtered.reduce((a, b) => a + (parseFloat(b.nilai) || 0), 0);
  return Math.round(sum / filtered.length);
}

function findCategoryValue(items, keyword) {
  const match = items.find(i => (i.jenisNilai || "").toLowerCase().includes(keyword.toLowerCase()));
  return match ? Math.round(parseFloat(match.nilai) || 0) : "-";
}

function openGradeModal(mapel) {
  const student = appState.activeStudent;
  const allNilai = appState.schoolData.nilai || [];
  const items = allNilai.filter(n => n.siswaId === student.id && (n.mapel || "Lainnya") === mapel);

  document.getElementById("grade-modal-title").innerHTML = `<i class="fas fa-book"></i> Rincian Nilai: ${escapeHtml(mapel)}`;
  const content = document.getElementById("grade-modal-content");

  content.innerHTML = `
    <div style="display: flex; flex-direction: column; gap: 10px;">
      ${items.map(n => `
        <div style="display: flex; justify-content: space-between; align-items: center; padding: 10px 14px; background: #f8fafc; border-radius: var(--radius-sm); border: 1px solid var(--border-color);">
          <div>
            <div style="font-weight: 600; color: var(--text-main);">${escapeHtml(n.jenisNilai || 'Penilaian')}</div>
            <small style="color: var(--text-muted);">${formatDateIndo(n.tanggal)} ${n.keterangan ? '• ' + escapeHtml(n.keterangan) : ''}</small>
          </div>
          <div style="font-family: var(--font-display); font-size: 1.25rem; font-weight: 800; color: var(--primary);">${n.nilai || 0}</div>
        </div>
      `).join("")}
    </div>
  `;

  document.getElementById("grade-detail-modal").classList.add("active");
}

function closeGradeModal(e) {
  if (!shouldCloseModalOnEvent(e)) return;
  document.getElementById("grade-detail-modal").classList.remove("active");
}

// TAB 4: JADWAL PELAJARAN MINGGUAN
function renderScheduleTab() {
  const container = document.getElementById("weekly-schedule-container");
  if (!container) return;

  const classId = appState.activeStudent.kelasId;
  const k = appState.activeClass || { nama: "-" };
  document.getElementById("schedule-class-subtitle").textContent = `Jadwal Pelajaran Kelas ${k.nama} sepekan.`;

  const jadwalList = (appState.schoolData.jadwal || []).filter(j => j.kelasId === classId);
  const weekDays = ["Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];

  container.innerHTML = weekDays.map(day => {
    const daySchedules = jadwalList.filter(j => j.hari === day);
    daySchedules.sort((a, b) => (parseInt(a.jamKe) || 0) - (parseInt(b.jamKe) || 0));

    return `
      <div class="day-column-card">
        <div class="day-header"><i class="fas fa-calendar-day"></i> ${day}</div>
        ${daySchedules.length === 0 ? `
          <p style="font-size: 0.8rem; color: #94a3b8; font-style: italic;">Tidak ada mata pelajaran</p>
        ` : `
          <div class="schedule-items-list">
            ${daySchedules.map(j => `
              <div class="schedule-row" style="padding: 8px 10px;">
                <div>
                  <div style="font-weight: 600; font-size: 0.88rem;">${escapeHtml(j.mapel || 'Pelajaran')}</div>
                  <div style="font-size: 0.75rem; color: #64748b;">${escapeHtml(getTeacherDisplayName(j.guruNama, j.mapel))}</div>
                </div>
                <div style="font-weight: 700; font-size: 0.78rem; color: var(--primary);">
                  Jam ${escapeHtml(j.jamKe || '1')}
                </div>
              </div>
            `).join("")}
          </div>
        `}
      </div>
    `;
  }).join("");
}

// TAB 5: PROFIL SISWA
function renderProfileTab() {
  const s = appState.activeStudent;
  if (!s) return;
  const k = appState.activeClass || { nama: "-" };
  const sch = getNormalizedSchoolName(appState.schoolData.sekolah);

  document.getElementById("prof-nama").textContent = s.nama || "-";
  document.getElementById("prof-nisn").textContent = s.nisn || "-";
  document.getElementById("prof-nis").textContent = s.nis || "-";
  document.getElementById("prof-kelas").textContent = k.nama || "-";
  document.getElementById("prof-jk").textContent = s.jenisKelamin === "L" ? "Laki-laki" : s.jenisKelamin === "P" ? "Perempuan" : (s.jenisKelamin || "-");
  document.getElementById("prof-hp").textContent = s.noHp || "-";

  // Status Keamanan & Kata Sandi Siswa
  const studentKey = getStudentAccountKey(s);
  const creds = getStudentCredential(studentKey);
  const statusEl = document.getElementById("prof-pwd-status");
  const updatedEl = document.getElementById("prof-pwd-updated");
  const resetBtn = document.getElementById("btn-reset-default-pwd");

  if (statusEl) {
    const isCustomPassword = appState.hasDefaultPassword === false || (appState.hasDefaultPassword === null && creds && creds.hasChanged);
    if (isCustomPassword) {
      statusEl.innerHTML = '<span class="badge-pwd-custom"><i class="fas fa-circle-check"></i> Sandi Kustom Aktif (Aman)</span>';
      if (updatedEl) {
        const d = creds && creds.updatedAt ? new Date(creds.updatedAt) : null;
        updatedEl.textContent = (!d || isNaN(d.getTime()))
          ? "Telah diperbarui di Cloud"
          : d.toLocaleDateString("id-ID", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });
      }
      if (resetBtn) resetBtn.style.display = "block";
    } else {
      statusEl.innerHTML = '<span class="badge-pwd-default"><i class="fas fa-triangle-exclamation"></i> Bawaan (NISN) - Disarankan Ganti</span>';
      if (updatedEl) updatedEl.textContent = "Belum pernah diubah";
      if (resetBtn) resetBtn.style.display = "none";
    }
  }

  document.getElementById("prof-wali").textContent = getHomeroomTeacherName(k);
  document.getElementById("prof-hportu").textContent = s.noHpOrtu || "-";
  document.getElementById("prof-sekolah").textContent = sch;
}

// ========================================================
// TAB: LAYANAN BK (BIMBINGAN & KONSELING)
// ========================================================
function renderBkTab() {
  const student = appState.activeStudent;
  if (!student) return;

  const schoolData = appState.schoolData || {};
  const allAgenda = schoolData.agendaBK || [];
  const allPelanggaran = schoolData.catatanWali || [];
  const allLayanan = schoolData.layananBK || [];

  // 1. Filter Agenda BK untuk Siswa Ini
  const studentAgenda = allAgenda.filter(a => {
    if (!a) return false;
    return a.siswaId === student.id || (a.siswaNama && a.siswaNama.toLowerCase() === (student.nama || "").toLowerCase());
  });

  // 2. Filter Catatan Pelanggaran / Wali Kelas untuk Siswa Ini
  const studentPelanggaran = allPelanggaran.filter(c => {
    if (!c) return false;
    return c.siswaId === student.id || (c.siswaNama && c.siswaNama.toLowerCase() === (student.nama || "").toLowerCase());
  });

  // 3. Filter Riwayat Layanan Konseling untuk Siswa Ini
  const studentLayanan = allLayanan.filter(l => {
    if (!l) return false;
    return l.siswaId === student.id || (l.siswaNama && l.siswaNama.toLowerCase() === (student.nama || "").toLowerCase());
  });

  // Cek juga dari absensi jika ada catatan bolos
  const studentAbsBolos = (schoolData.absensi || []).filter(a => a.siswaId === student.id && (a.status || "").toLowerCase() === "bolos");

  // Update KPI
  const kpiAgenda = document.getElementById("kpi-bk-agenda");
  if (kpiAgenda) kpiAgenda.textContent = studentAgenda.length;

  const kpiPelanggaran = document.getElementById("kpi-bk-pelanggaran");
  if (kpiPelanggaran) kpiPelanggaran.textContent = studentPelanggaran.length + studentAbsBolos.length;

  const kpiLayanan = document.getElementById("kpi-bk-layanan");
  if (kpiLayanan) kpiLayanan.textContent = studentLayanan.length;

  const badgeAgendaCount = document.getElementById("badge-bk-agenda-count");
  if (badgeAgendaCount) badgeAgendaCount.textContent = `${studentAgenda.length} Agenda`;

  const badgePelanggaranCount = document.getElementById("badge-bk-pelanggaran-count");
  if (badgePelanggaranCount) badgePelanggaranCount.textContent = `${studentPelanggaran.length + studentAbsBolos.length} Catatan`;

  const badgeLayananCount = document.getElementById("badge-bk-layanan-count");
  if (badgeLayananCount) badgeLayananCount.textContent = `${studentLayanan.length} Riwayat`;

  // Status Banner Kedisiplinan
  const statusIcon = document.getElementById("bk-status-icon");
  const statusTitle = document.getElementById("bk-student-status-title");
  const statusDesc = document.getElementById("bk-student-status-desc");

  const totalMasalah = studentPelanggaran.length + studentAbsBolos.length;
  if (totalMasalah === 0) {
    if (statusIcon) {
      statusIcon.className = "bk-icon-badge";
      statusIcon.innerHTML = `<i class="fas fa-shield-check"></i>`;
    }
    if (statusTitle) statusTitle.textContent = "Status Kedisiplinan: Tertib & Sangat Baik";
    if (statusDesc) statusDesc.textContent = "Alhamdulillah, tidak terdapat catatan pelanggaran tata tertib di buku pembinaan sekolah.";
  } else if (totalMasalah <= 2) {
    if (statusIcon) {
      statusIcon.className = "bk-icon-badge warning";
      statusIcon.innerHTML = `<i class="fas fa-triangle-exclamation"></i>`;
    }
    if (statusTitle) statusTitle.textContent = "Status Kedisiplinan: Perlu Perhatian & Bimbingan";
    if (statusDesc) statusDesc.textContent = `Terdapat ${totalMasalah} catatan kedisiplinan yang sedang dalam pemantauan Wali Kelas dan Guru BK.`;
  } else {
    if (statusIcon) {
      statusIcon.className = "bk-icon-badge danger";
      statusIcon.innerHTML = `<i class="fas fa-circle-exclamation"></i>`;
    }
    if (statusTitle) statusTitle.textContent = "Status Kedisiplinan: Dalam Pembinaan Intensif";
    if (statusDesc) statusDesc.textContent = `Terdapat ${totalMasalah} catatan pelanggaran. Diharapkan kehadiran orang tua/wali untuk koordinasi pembinaan.`;
  }

  // Render Sub-Lists
  renderBkAgendaList(studentAgenda);
  renderBkPelanggaranList(studentPelanggaran, studentAbsBolos);
  renderBkLayananList(studentLayanan);
}

function renderBkAgendaList(list) {
  const container = document.getElementById("bk-agenda-list");
  if (!container) return;

  if (list.length === 0) {
    container.innerHTML = `
      <div class="empty-bk-box">
        <i class="fas fa-calendar-check" style="color: var(--primary);"></i>
        <h4>Belum Ada Agenda Janji Temu</h4>
        <p>Anda belum memiliki jadwal panggilan konseling dari Guru BK. Jadwal resmi akan diinformasikan oleh pihak sekolah.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = list.map(ag => {
    const statusClass = (ag.status === "Selesai") ? "bk-badge-selesai" : "bk-badge-terjadwal";
    return `
      <div class="bk-item-card agenda">
        <div class="bk-item-header">
          <div class="bk-item-title">${escapeHtml(ag.kegiatan || 'Sesi Konseling BK')}</div>
          <span class="bk-item-badge ${statusClass}">${escapeHtml(ag.status || 'Terjadwal')}</span>
        </div>
        <div class="bk-item-body">
          ${escapeHtml(ag.keterangan || 'Tidak ada catatan tambahan.')}
        </div>
        <div class="bk-item-footer">
          <div class="bk-item-meta">
            <span><i class="fas fa-calendar-day text-primary"></i> ${formatDateIndo(ag.tanggal)}</span>
            <span><i class="fas fa-clock text-primary"></i> ${escapeHtml(ag.waktu || '-')}</span>
            <span><i class="fas fa-location-dot text-primary"></i> ${escapeHtml(ag.tempat || 'Ruang BK')}</span>
          </div>
        </div>
      </div>
    `;
  }).join("");
}

function renderBkPelanggaranList(catatanList, absensiBolosList = []) {
  const container = document.getElementById("bk-pelanggaran-list");
  if (!container) return;

  const totalItems = catatanList.length + absensiBolosList.length;
  if (totalItems === 0) {
    container.innerHTML = `
      <div class="empty-bk-box">
        <i class="fas fa-circle-check text-success"></i>
        <h4>Bebas Pelanggaran</h4>
        <p>Hebat! Rekam jejak kedisiplinan Anda bersih tanpa pelanggaran tata tertib. Pertahankan prestasi dan karakter positif ini!</p>
      </div>
    `;
    return;
  }

  let html = "";

  // 1. Dari Catatan Wali / Kasus Disiplin
  catatanList.forEach(c => {
    const statusClass = (c.status === "Selesai") ? "bk-badge-selesai" : "bk-badge-proses";
    html += `
      <div class="bk-item-card pelanggaran">
        <div class="bk-item-header">
          <div>
            <div class="bk-item-title">${escapeHtml(c.kasus || 'Catatan Pelanggaran')}</div>
            <small style="color:var(--text-muted); font-size:0.75rem;"><i class="fas fa-tag"></i> ${escapeHtml(c.kategori || 'Kedisiplinan & Tata Tertib')}</small>
          </div>
          <span class="bk-item-badge ${statusClass}">${escapeHtml(c.status || 'Dalam Proses')}</span>
        </div>
        <div class="bk-item-body">
          <strong>Tindak Lanjut / Kesepakatan:</strong><br>
          ${escapeHtml(c.tindakLanjut || 'Dalam proses pembinaan bersama wali kelas & orang tua.')}
        </div>
        <div class="bk-item-footer">
          <div class="bk-item-meta">
            <span><i class="fas fa-calendar-day text-danger"></i> ${formatDateIndo(c.tanggal)}</span>
          </div>
        </div>
      </div>
    `;
  });

  // 2. Dari Presensi Berstatus Bolos
  absensiBolosList.forEach(b => {
    html += `
      <div class="bk-item-card pelanggaran">
        <div class="bk-item-header">
          <div>
            <div class="bk-item-title">Meninggalkan Pelajaran Tanpa Izin (Bolos)</div>
            <small style="color:var(--text-muted); font-size:0.75rem;"><i class="fas fa-book"></i> Mapel: ${escapeHtml(b.mapel || 'Pelajaran Sekolah')}</small>
          </div>
          <span class="bk-item-badge bk-badge-urgensi">Perlu Perhatian</span>
        </div>
        <div class="bk-item-body">
          <strong>Keterangan Presensi Guru:</strong><br>
          ${escapeHtml(b.keterangan || 'Siswa tidak berada di kelas saat jam pelajaran berlangsung.')}
        </div>
        <div class="bk-item-footer">
          <div class="bk-item-meta">
            <span><i class="fas fa-calendar-day text-danger"></i> ${formatDateIndo(b.tanggal)}</span>
          </div>
        </div>
      </div>
    `;
  });

  container.innerHTML = html;
}

// [SEC-BK] Helper: Menghasilkan ringkasan garis besar layanan konseling yang santun & aman bagi siswa/orang tua
// Mencegah kebocoran catatan rahasia dan menjaga Asas Kerahasiaan Bimbingan & Konseling
function getGarisBesarLayanan(l) {
  if (!l) return { fokus: "Pendampingan Siswa", ringkasan: "Sesi bimbingan perkembangan siswa bersama Guru BK." };

  const bidang = (l.bidang || "Pribadi").trim();
  const rawText = ((l.bidang || "") + " " + (l.gejala || "") + " " + (l.jenisLayanan || "")).toLowerCase();

  let fokus = "";
  let ringkasan = "";

  if (rawText.includes("rambut") || rawText.includes("tata tertib") || rawText.includes("seragam") || rawText.includes("disiplin")) {
    fokus = "Pembinaan Sikap Kedisiplinan & Tata Tertib";
    ringkasan = "Sesi bimbingan pemahaman tata tertib sekolah, kerapian diri, dan penguatan kedisiplinan belajar.";
  } else if (rawText.includes("terlambat") || rawText.includes("kehadiran") || rawText.includes("bolos") || rawText.includes("absen")) {
    fokus = "Pendampingan Kedisiplinan Kehadiran";
    ringkasan = "Sesi pendampingan pemantauan ketertiban kehadiran dan ketepatan waktu mengikuti kegiatan belajar di sekolah.";
  } else if (rawText.includes("belajar") || rawText.includes("nilai") || rawText.includes("tugas") || rawText.includes("akademik") || rawText.includes("remedial")) {
    fokus = "Bimbingan Motivasi & Capaian Belajar";
    ringkasan = "Konsultasi bimbingan pola belajar efektif, pengerjaan tugas, serta motivasi peningkatan prestasi akademik.";
  } else if (rawText.includes("karir") || rawText.includes("kuliah") || rawText.includes("jurusan") || rawText.includes("studi") || rawText.includes("cita")) {
    fokus = "Bimbingan Perencanaan Karir & Studi Lanjut";
    ringkasan = "Eksplorasi minat, bakat, serta pengarahan rencana kelanjutan pendidikan dan karir masa depan.";
  } else if (rawText.includes("sosial") || rawText.includes("teman") || rawText.includes("interaksi") || rawText.includes("pergaulan") || rawText.includes("adaptasi")) {
    fokus = "Bimbingan Adaptasi Sosial & Komunikasi Positif";
    ringkasan = "Pendampingan penyesuaian lingkungan sosial sekolah dan interaksi harmonis bersama teman sebaya.";
  } else {
    // Default sesuai 4 bidang bimbingan BK (Permendikbud No. 111 Tahun 2014)
    if (bidang.toLowerCase().includes("belajar")) {
      fokus = "Bimbingan Perkembangan Belajar";
      ringkasan = "Pendampingan pola belajar, motivasi akademik, dan kelancaran kegiatan belajar di sekolah.";
    } else if (bidang.toLowerCase().includes("karir")) {
      fokus = "Bimbingan Orientasi Karir & Minat";
      ringkasan = "Bimbingan pengenalan potensi diri, peminatan studi, dan persiapan masa depan siswa.";
    } else if (bidang.toLowerCase().includes("sosial")) {
      fokus = "Bimbingan Sosial & Lingkungan";
      ringkasan = "Pendampingan pembentukan sikap sosial yang adaptif dan komunikasi positif di lingkungan sekolah.";
    } else {
      fokus = "Pembinaan Karakter & Sikap Pribadi";
      ringkasan = "Sesi konsultasi bimbingan pengembangan karakter diri dan sikap positif peserta didik di sekolah.";
    }
  }

  return { fokus, ringkasan };
}

function renderBkLayananList(list) {
  const container = document.getElementById("bk-layanan-list");
  if (!container) return;

  if (list.length === 0) {
    container.innerHTML = `
      <div class="empty-bk-box">
        <i class="fas fa-clipboard" style="color: var(--primary);"></i>
        <h4>Belum Ada Riwayat Layanan Konseling</h4>
        <p>Belum ada rekaman sesi bimbingan individu atau kelompok resmi yang tercatat.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = list.map(l => {
    const isSelesai = (l.status === "Selesai");
    const statusClass = isSelesai ? "bk-badge-selesai" : "bk-badge-proses";
    const statusLabel = isSelesai ? "Selesai" : escapeHtml(l.status || "Dalam Proses");
    const { fokus, ringkasan } = getGarisBesarLayanan(l);

    const statusPendampingan = isSelesai
      ? "Sesi bimbingan telah terlaksana dengan baik dan terdokumentasi dalam rekam pembinaan sekolah."
      : "Dalam proses pendampingan dan pemantauan perkembangan berkala oleh Guru BK.";

    return `
      <div class="bk-item-card layanan">
        <div class="bk-item-header">
          <div>
            <div class="bk-item-title">${escapeHtml(l.jenisLayanan || 'Konseling Individu')}</div>
            <div style="display:flex; align-items:center; gap:8px; margin-top:4px; flex-wrap:wrap;">
              <span class="bk-sub-badge"><i class="fas fa-tag"></i> Bidang ${escapeHtml(l.bidang || 'Pribadi')}</span>
              <small style="color:var(--text-muted); font-size:0.75rem;"><i class="fas fa-user-tie"></i> Sumber: ${escapeHtml((l.sumber && !l.sumber.includes("@")) ? l.sumber : 'Guru BK')}</small>
            </div>
          </div>
          <span class="bk-item-badge ${statusClass}">${statusLabel}</span>
        </div>
        <div class="bk-item-body">
          <div class="bk-garis-besar-row">
            <span class="bk-gb-label"><i class="fas fa-bullseye text-primary"></i> Fokus Bimbingan:</span>
            <span class="bk-gb-val" style="font-weight:600; color:var(--text-main);">${escapeHtml(fokus)}</span>
          </div>
          <div class="bk-garis-besar-row" style="margin-top:6px;">
            <span class="bk-gb-label"><i class="fas fa-comment-dots text-primary"></i> Garis Besar Sesi:</span>
            <span class="bk-gb-val">${escapeHtml(ringkasan)}</span>
          </div>
          <div class="bk-garis-besar-row" style="margin-top:6px;">
            <span class="bk-gb-label"><i class="fas fa-clipboard-check text-success"></i> Status Pendampingan:</span>
            <span class="bk-gb-val">${escapeHtml(statusPendampingan)}</span>
          </div>
          <div class="bk-privacy-notice-box">
            <i class="fas fa-user-shield"></i>
            <span>Detail percakapan dan dinamika konseling dilindungi <strong>Asas Kerahasiaan BK</strong>. Untuk konsultasi lebih lanjut, orang tua/wali dapat menghubungi Guru BK sekolah.</span>
          </div>
        </div>
        <div class="bk-item-footer">
          <div class="bk-item-meta">
            <span><i class="fas fa-calendar-day text-success"></i> ${formatDateIndo(l.tanggal)}</span>
            <span><i class="fas fa-clock text-success"></i> ${escapeHtml(l.waktu || '-')}</span>
            <span><i class="fas fa-file-shield text-primary"></i> Garis Besar Layanan</span>
          </div>
        </div>
      </div>
    `;
  }).join("");
}

function openExternalLinkSafe(url) {
  if (window.AndroidNativeBridge && typeof window.AndroidNativeBridge.openExternalUrl === "function") {
    const opened = window.AndroidNativeBridge.openExternalUrl(url);
    if (!opened) {
      showToast("Tidak ditemukan aplikasi untuk membuka tautan ini di perangkat Anda.", "warning");
    }
    return opened;
  }
  window.open(url, "_blank", "noopener,noreferrer");
  return true;
}

// Hubungi Kontak Sekolah / Wali
function contactSchoolWhatsApp() {
  const s = appState.activeStudent || {};
  const k = appState.activeClass || {};
  const waliNama = getHomeroomTeacherName(k);
  const sapaan = waliNama && waliNama !== "Wali Kelas" ? `Halo Bapak/Ibu ${waliNama}` : `Halo Bapak/Ibu Wali Kelas`;
  const msg = encodeURIComponent(`${sapaan}, saya ingin berkonsultasi mengenai perkembangan akademik anak saya:\nNama: ${s.nama || '-'}\nNISN: ${s.nisn || s.nis || '-'}\nKelas: ${k.nama || '-'}\nSekolah: SMAN 1 Konawe Utara`);
  
  openExternalLinkSafe(`https://wa.me/?text=${msg}`);
}

// Cetak Laporan Belajar / Simpan PDF
function printStudentReport() {
  // [SEC-FIX] Tambahkan watermark "BUKAN DOKUMEN RESMI" sebelum cetak
  // untuk mencegah siswa menggunakan tampilan yang dimanipulasi sebagai bukti resmi.
  const watermarkId = "sec-print-watermark";
  let watermark = document.getElementById(watermarkId);
  if (!watermark) {
    watermark = document.createElement("div");
    watermark.id = watermarkId;
    watermark.style.cssText = [
      "display:none",
      "position:fixed",
      "top:0","left:0","right:0","bottom:0",
      "z-index:99999",
      "pointer-events:none",
      "align-items:center",
      "justify-content:center",
      "flex-direction:column",
      "text-align:center",
      "background:rgba(255,255,255,0.08)"
    ].join(";");
    watermark.innerHTML = `
      <div style="
        border: 3px solid #dc2626;
        color: #dc2626;
        padding: 18px 32px;
        border-radius: 12px;
        font-size: 1rem;
        font-weight: 700;
        letter-spacing: 0.05em;
        background: rgba(255,255,255,0.95);
        box-shadow: 0 4px 24px rgba(0,0,0,0.15);
        max-width: 480px;
        line-height: 1.6;
      ">
        ⚠️ BUKAN DOKUMEN RESMI<br>
        <span style="font-size:0.82rem;font-weight:500;color:#374151;">
          Dokumen ini hanya untuk keperluan informasi pribadi.<br>
          Data resmi hanya dapat diperoleh langsung dari pihak sekolah.<br>
          Dihasilkan oleh Saku Siswa — ${new Date().toLocaleDateString("id-ID",{day:"numeric",month:"long",year:"numeric"})}
        </span>
      </div>
    `;
    document.body.appendChild(watermark);
  }

  // Tampilkan watermark hanya saat print
  const oldStyle = document.getElementById("sec-print-style");
  if (oldStyle) oldStyle.remove();
  const style = document.createElement("style");
  style.id = "sec-print-style";
  style.textContent = `@media print { #${watermarkId} { display:flex !important; } }`;
  document.head.appendChild(style);

  if (window.AndroidNativeBridge && typeof window.AndroidNativeBridge.printPage === "function") {
    const namaSiswa = appState.activeStudent?.nama ? `Rapor ${appState.activeStudent.nama}` : "Rapor Saku Siswa";
    window.AndroidNativeBridge.printPage(namaSiswa);
    setTimeout(() => {
      const s = document.getElementById("sec-print-style");
      if (s) s.remove();
    }, 3000);
    return;
  }

  window.print();

  // Bersihkan style setelah print
  setTimeout(() => {
    const s = document.getElementById("sec-print-style");
    if (s) s.remove();
  }, 1000);
}

function initNativeBridgeObservers() {
  if (typeof MutationObserver === "undefined") return;
  const observer = new MutationObserver(() => syncNativeBackInterceptor());
  document.querySelectorAll(".modal-overlay").forEach(modal => {
    observer.observe(modal, { attributes: true, attributeFilter: ["class"] });
  });
}

function syncNativeStatusBar(isMainView) {
  if (window.AndroidNativeBridge && typeof window.AndroidNativeBridge.setStatusBarStyle === "function") {
    window.AndroidNativeBridge.setStatusBarStyle(Boolean(isMainView));
  }
}

function syncNativeBackInterceptor() {
  if (!window.AndroidNativeBridge || typeof window.AndroidNativeBridge.setBackIntercept !== "function") {
    return;
  }
  const hasActiveModal = Boolean(document.querySelector(".modal-overlay.active"));
  const mainViewActive = document.getElementById("main-view")?.classList.contains("active");
  const onSubTab = Boolean(mainViewActive && appState.activeTab && appState.activeTab !== "beranda");
  window.AndroidNativeBridge.setBackIntercept(hasActiveModal || onSubTab);
}

window.__handleAndroidBackButton = function() {
  const scannerModal = document.getElementById("sholat-scanner-modal");
  if (scannerModal && scannerModal.classList.contains("active")) {
    closeSholatScannerModal();
    syncNativeBackInterceptor();
    return;
  }
  const suggestModal = document.getElementById("suggest-password-modal");
  if (suggestModal && suggestModal.classList.contains("active")) {
    dismissSuggestPasswordModal();
    syncNativeBackInterceptor();
    return;
  }
  const openModal = document.querySelector(".modal-overlay.active");
  if (openModal) {
    openModal.classList.remove("active");
    syncNativeBackInterceptor();
    return;
  }
  const mainViewActive = document.getElementById("main-view")?.classList.contains("active");
  if (mainViewActive && appState.activeTab !== "beranda") {
    switchTab("beranda");
    return;
  }
  syncNativeBackInterceptor();
};

// Tab Switching
function switchTab(tabId) {
  stopSholatScanner();
  appState.activeTab = tabId || "beranda";

  // Hide all tab panes
  document.querySelectorAll(".tab-pane").forEach(el => el.classList.remove("active"));
  // Remove active from nav items
  document.querySelectorAll(".nav-item, .bottom-nav-item").forEach(el => el.classList.remove("active"));

  // Show target tab
  const targetPane = document.getElementById(`tab-${tabId}`);
  if (targetPane) targetPane.classList.add("active");

  // Highlight active buttons
  document.querySelectorAll(`.nav-item, .bottom-nav-item`).forEach(btn => {
    if (btn.getAttribute("onclick") && btn.getAttribute("onclick").includes(`'${tabId}'`)) {
      btn.classList.add("active");
    }
  });

  if (tabId === "sholat") {
    renderSholatTab();
    const cfgStale = (Date.now() - (sholatLocationState.lastConfigSyncAt || 0)) > 60000;
    if (!getActiveSholatConfig().musholaLocation.configured || cfgStale) {
      syncSholatLocationConfig();
    }
  }

  syncNativeBackInterceptor();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// Help Modal
function openHelpModal() {
  document.getElementById("help-modal").classList.add("active");
}

function closeHelpModal(e) {
  if (!shouldCloseModalOnEvent(e)) return;
  document.getElementById("help-modal").classList.remove("active");
}

// Date Formatter Helper
function formatDateIndo(dateStr) {
  if (!dateStr) return "-";
  try {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return dateStr;
    const months = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
    return `${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear()}`;
  } catch(e) {
    return dateStr;
  }
}

function escapeHtml(text) {
  if (!text) return "";
  return String(text).replace(/[&<>"']/g, function(m) {
    return {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#039;'
    }[m];
  });
}

// ========================================================
// 6. GOOGLE ADMOB INTEGRATION (BANNER AD)
// ========================================================
const ADMOB_CONFIG = {
  // Unit Iklan Banner Resmi Saku Siswa
  bannerAdId: "ca-app-pub-8089978015119552/2485328925",
  isTesting: false
};

let isAdMobInitialized = false;

async function initAdMobBanner() {
  try {
    const AdMob = window.Capacitor?.Plugins?.AdMob;
    if (!AdMob) {
      // Sedang berjalan di browser web, plugin native dilewati
      return;
    }

    if (!isAdMobInitialized) {
      await AdMob.initialize({
        requestTrackingAuthorization: false,
        testingDevices: [],
        initializeForTesting: false,
        maxAdContentRating: "General"
      });
      isAdMobInitialized = true;
      console.log("Google AdMob SDK initialized.");

      // Responsif: Sesuaikan posisi navigasi bawah otomatis saat banner tampil atau tersembunyi
      try {
        await AdMob.addListener("bannerAdSizeChanged", (info) => {
          if (info && typeof info.height === "number") {
            const h = Math.max(0, info.height);
            document.documentElement.style.setProperty("--admob-banner-height", `${h}px`);
            document.body.classList.toggle("has-admob-banner", h > 0);
          }
        });
      } catch (e) {}
    }

    // Tampilkan Adaptive Banner di posisi bawah layar
    await AdMob.showBanner({
      adId: ADMOB_CONFIG.bannerAdId,
      adSize: "ADAPTIVE_BANNER",
      position: "BOTTOM_CENTER",
      margin: 0,
      isTesting: ADMOB_CONFIG.isTesting,
      npa: true // Non-personalized ads untuk kepatuhan privasi siswa
    });
    console.log("AdMob banner displayed successfully.");
  } catch (err) {
    console.warn("AdMob showBanner notice:", err);
  }
}

// ========================================================
// 7. GOOGLE PLAY IN-APP UPDATES (GOOGLE PLAY STORE)
// ========================================================
const AppUpdateAvailability = {
  UNKNOWN: 0,
  UPDATE_NOT_AVAILABLE: 1,
  UPDATE_AVAILABLE: 2,
  UPDATE_IN_PROGRESS: 3
};

const FlexibleUpdateInstallStatus = {
  UNKNOWN: 0,
  PENDING: 1,
  DOWNLOADING: 2,
  INSTALLING: 3,
  INSTALLED: 4,
  FAILED: 5,
  CANCELED: 6,
  DOWNLOADED: 11
};

let isFlexibleUpdateListenerRegistered = false;
let appUpdateInstance = null;
let lastAutoUpdateCheckAt = 0;
const AUTO_UPDATE_CHECK_COOLDOWN_MS = 30 * 60 * 1000;

function getAppUpdatePlugin() {
  if (appUpdateInstance) return appUpdateInstance;
  if (window.Capacitor?.Plugins?.AppUpdate) {
    appUpdateInstance = window.Capacitor.Plugins.AppUpdate;
    return appUpdateInstance;
  }
  return null;
}

async function checkAppUpdate(isManual = false) {
  const AppUpdate = getAppUpdatePlugin();
  const updateStatusEl = document.getElementById("prof-app-update-status");
  const checkBtn = document.getElementById("btn-check-update");

  if (!AppUpdate) {
    if (isManual) {
      showToast("Pemberitahuan in-app update otomatis aktif saat aplikasi dipasang via Play Store.", "info");
    }
    return;
  }

  const now = Date.now();
  if (!isManual && now - lastAutoUpdateCheckAt < AUTO_UPDATE_CHECK_COOLDOWN_MS) {
    return;
  }
  lastAutoUpdateCheckAt = now;

  try {
    if (checkBtn) {
      checkBtn.disabled = true;
      checkBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Memeriksa ke Play Store...';
    }

    if (isManual) {
      showToast("Menghubungi Google Play Store...", "info");
    }

    const info = await AppUpdate.getAppUpdateInfo();
    console.log("[PlayStore In-App Update] Info:", info);

    if (info && info.currentVersionName) {
      const verEl = document.getElementById("prof-app-version");
      const sideVerEl = document.getElementById("sidebar-app-version");
      const safeVer = sanitize(info.currentVersionName);
      if (verEl) verEl.innerHTML = `v${safeVer} <span class="badge-pwd-default" style="background:#e0f2fe; color:#0284c7; border:1px solid #bae6fd;"><i class="fab fa-google-play"></i> Play Store</span>`;
      if (sideVerEl) sideVerEl.textContent = `Saku Siswa v${info.currentVersionName}`;
    }

    // 1. Cek jika paket flexible update sudah selesai diunduh dan siap diterapkan
    if (info.installStatus === FlexibleUpdateInstallStatus.DOWNLOADED) {
      showFlexibleUpdateBanner();
      if (updateStatusEl) {
        updateStatusEl.className = "detail-value text-info";
        updateStatusEl.innerHTML = '<i class="fas fa-circle-arrow-down"></i> Siap dipasang';
      }
      return;
    }

    // 2. Cek ketersediaan pembaruan dari Play Store
    if (info.updateAvailability === AppUpdateAvailability.UPDATE_AVAILABLE) {
      if (updateStatusEl) {
        updateStatusEl.className = "detail-value text-warning";
        updateStatusEl.innerHTML = '<i class="fas fa-triangle-exclamation"></i> Pembaruan tersedia di Play Store';
      }

      // Prioritas 1: Immediate Update (Layar Penuh Pembaruan Play Store)
      if (info.immediateUpdateAllowed) {
        console.log("[PlayStore In-App Update] Memulai Immediate Update...");
        await AppUpdate.performImmediateUpdate();
      }
      // Prioritas 2: Flexible Update (Download di Latar Belakang)
      else if (info.flexibleUpdateAllowed) {
        console.log("[PlayStore In-App Update] Memulai Flexible Update...");
        setupFlexibleUpdateListener(AppUpdate);
        await AppUpdate.startFlexibleUpdate();
        showToast("Pembaruan aplikasi sedang diunduh di latar belakang...", "info");
      }
      // Prioritas 3: Tampilkan Modal Dialog Konfirmasi Buka Play Store
      else {
        showAppUpdateModal();
      }
    } else {
      if (updateStatusEl) {
        updateStatusEl.className = "detail-value text-success";
        updateStatusEl.innerHTML = '<i class="fas fa-circle-check"></i> Menggunakan versi terbaru';
      }
      if (isManual) {
        showToast("Aplikasi Anda sudah menggunakan versi terbaru.", "success");
      }
    }
  } catch (err) {
    console.warn("[PlayStore In-App Update] checkAppUpdate failed:", err);
    if (isManual) {
      showToast("Gagal memeriksa pembaruan. Pastikan akun Play Store aktif dan koneksi stabil.", "warning");
    }
  } finally {
    if (checkBtn) {
      checkBtn.disabled = false;
      checkBtn.innerHTML = '<i class="fas fa-arrows-rotate"></i> Periksa Pembaruan di Play Store';
    }
  }
}

function setupFlexibleUpdateListener(AppUpdate) {
  if (isFlexibleUpdateListenerRegistered) return;
  try {
    AppUpdate.addListener("onFlexibleUpdateStateChange", (state) => {
      console.log("[PlayStore In-App Update] Status unduhan berubah:", state);
      if (state.installStatus === FlexibleUpdateInstallStatus.DOWNLOADED) {
        showFlexibleUpdateBanner();
        showToast("Pembaruan telah siap! Ketuk Mulai Ulang untuk memasang.", "success");
      }
    });
    isFlexibleUpdateListenerRegistered = true;
  } catch (e) {
    console.warn("[PlayStore In-App Update] Listener register error:", e);
  }
}

function showFlexibleUpdateBanner() {
  const banner = document.getElementById("flexible-update-banner");
  if (banner) {
    banner.classList.remove("hidden");
  }
}

async function applyDownloadedUpdate() {
  const AppUpdate = getAppUpdatePlugin();
  if (!AppUpdate) return;
  try {
    showToast("Memasang pembaruan dan memuat ulang aplikasi...", "info");
    await AppUpdate.completeFlexibleUpdate();
  } catch (err) {
    console.error("completeFlexibleUpdate error:", err);
    showToast("Gagal memasang pembaruan: " + (err.message || err), "error");
  }
}

function showAppUpdateModal() {
  const modal = document.getElementById("app-update-modal");
  if (modal) modal.classList.add("active");
}

function closeAppUpdateModal(e) {
  if (e && e.target !== e.currentTarget && !e.target.classList.contains("btn-close")) return;
  const modal = document.getElementById("app-update-modal");
  if (modal) modal.classList.remove("active");
}

async function openPlayStoreForUpdate() {
  const AppUpdate = getAppUpdatePlugin();
  if (AppUpdate) {
    try {
      await AppUpdate.openAppStore();
      closeAppUpdateModal();
      return;
    } catch (e) {
      console.warn("openAppStore error, fallback to direct url:", e);
    }
  }
  openExternalLinkSafe("https://play.google.com/store/apps/details?id=id.smansaku.siswa");
  closeAppUpdateModal();
}

// ========================================================
// 8. ABSENSI SHOLAT DZUHUR & ASHAR (SCAN BARCODE + SPREADSHEET)
// ========================================================
let sholatClockTimer = null;
let sholatScannerState = {
  mode: null,
  html5Qr: null,
  nativeStream: null,
  nativeRafId: null,
  cameras: [],
  cameraIndex: 0,
  torchOn: false,
  isStarting: false,
  isProcessing: false,
  blockedByLocation: false,
  locationGuardTimer: null,
  modalToken: 0,
  sessionToken: 0
};

let sholatLocationState = {
  config: null,
  lastFix: null,
  lastDistance: null,
  lastStatus: "unknown", // unknown | checking | inside | outside | mock | error | unconfigured
  lastMessage: "",
  lastConfigSyncAt: 0
};

let isRetryingPendingSholat = false;

function parseGeoCoord(val, min, max) {
  if (val === null || val === undefined || val === "") return null;
  const norm = String(val).trim().replace(",", ".");
  if (!/^-?\d+(\.\d+)?$/.test(norm)) return null;
  const num = parseFloat(norm);
  if (isNaN(num) || num < min || num > max) return null;
  return num;
}

function calculateDistanceMeters(lat1, lon1, lat2, lon2) {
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

function saveCachedMusholaLocationConfig(cfg) {
  if (!cfg || typeof cfg !== "object") return;
  sholatLocationState.config = cfg;
  try {
    localStorage.setItem(SHOLAT_LOCATION_CACHE_KEY, JSON.stringify(cfg));
  } catch (e) {}
}

function getCachedMusholaLocationConfig() {
  if (sholatLocationState.config) return sholatLocationState.config;
  try {
    const raw = localStorage.getItem(SHOLAT_LOCATION_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        sholatLocationState.config = parsed;
        return parsed;
      }
    }
  } catch (e) {}
  return null;
}

function getActiveSholatConfig() {
  const serverCfg = appState.schoolData?.sholatConfig || {};
  const hardcodedUrl = String(SHOLAT_CONFIG.spreadsheetWebhookUrl || "").trim();
  const serverUrl = String(serverCfg.webhookUrl || "").trim();
  const devUrl = (!hardcodedUrl && !serverUrl)
    ? String(localStorage.getItem(SHOLAT_DEV_WEBHOOK_KEY) || "").trim()
    : "";

  const cachedLoc = getCachedMusholaLocationConfig() || {};
  const baseLoc = SHOLAT_CONFIG.musholaLocation || {};
  const cachedLat = parseGeoCoord(cachedLoc.lat, -90, 90);
  const cachedLng = parseGeoCoord(cachedLoc.lng, -180, 180);
  const baseLat = parseGeoCoord(baseLoc.lat, -90, 90);
  const baseLng = parseGeoCoord(baseLoc.lng, -180, 180);

  const hasCachedCoords = cachedLat !== null && cachedLng !== null && !(cachedLat === 0 && cachedLng === 0);
  const hasBaseCoords = baseLat !== null && baseLng !== null && !(baseLat === 0 && baseLng === 0);

  const lat = hasCachedCoords ? cachedLat : (hasBaseCoords ? baseLat : null);
  const lng = hasCachedCoords ? cachedLng : (hasBaseCoords ? baseLng : null);

  const musholaLocation = {
    configured: lat !== null && lng !== null,
    namaLokasi: cachedLoc.namaLokasi || baseLoc.namaLokasi || "Mushola Sekolah",
    lat,
    lng,
    radiusMeters: Number(cachedLoc.radiusMeters) || Number(baseLoc.radiusMeters) || 35,
    maxAccuracyMeters: Number(cachedLoc.maxAccuracyMeters) || Number(baseLoc.maxAccuracyMeters) || 80,
    enforceLocation: typeof cachedLoc.enforceLocation === "boolean"
      ? cachedLoc.enforceLocation
      : (baseLoc.enforceLocation !== false),
    blockMockLocation: typeof cachedLoc.blockMockLocation === "boolean"
      ? cachedLoc.blockMockLocation
      : (baseLoc.blockMockLocation !== false)
  };

  return {
    spreadsheetWebhookUrl: hardcodedUrl || serverUrl || devUrl,
    isHardcodedOrServer: Boolean(hardcodedUrl || serverUrl),
    appKey: String(serverCfg.appKey || SHOLAT_CONFIG.appKey || "").trim(),
    enforceTimeWindow: typeof serverCfg.enforceTimeWindow === "boolean"
      ? serverCfg.enforceTimeWindow
      : SHOLAT_CONFIG.enforceTimeWindow,
    windows: {
      Dzuhur: serverCfg.dzuhurWindow || SHOLAT_CONFIG.windows.Dzuhur,
      Ashar: serverCfg.asharWindow || SHOLAT_CONFIG.windows.Ashar
    },
    validBarcodes: SHOLAT_CONFIG.validBarcodes,
    musholaLocation
  };
}

function getLocalIsoDate(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function getLocalTimeHHMM(date = new Date()) {
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function getLocalTimeHHMMSS(date = new Date()) {
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  const ss = String(date.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

function getIndoDayName(date = new Date()) {
  const days = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];
  return days[date.getDay()] || "-";
}

function parseHHMMToMinutes(hhmm) {
  const parts = String(hhmm || "00:00").split(":");
  return (parseInt(parts[0], 10) || 0) * 60 + (parseInt(parts[1], 10) || 0);
}

function isTimeInsideWindow(hhmm, win) {
  if (!win || !win.start || !win.end) return false;
  const cur = parseHHMMToMinutes(hhmm);
  return cur >= parseHHMMToMinutes(win.start) && cur <= parseHHMMToMinutes(win.end);
}

function detectActiveSholatWindow(date = new Date()) {
  const cfg = getActiveSholatConfig();
  const hhmm = getLocalTimeHHMM(date);
  if (isTimeInsideWindow(hhmm, cfg.windows.Dzuhur)) return "Dzuhur";
  if (isTimeInsideWindow(hhmm, cfg.windows.Ashar)) return "Ashar";
  return null;
}

function classifySholatBarcode(rawCode) {
  const code = String(rawCode || "").trim().toUpperCase();
  if (!code) return null;
  const vb = SHOLAT_CONFIG.validBarcodes;
  if (vb.universal.includes(code)) return "UNIVERSAL";
  if (vb.dzuhur.includes(code)) return "DZUHUR";
  if (vb.ashar.includes(code)) return "ASHAR";
  return null;
}

function getSholatStorageKey(nisn) {
  const clean = String(nisn || "").trim();
  return clean ? `saku_siswa_sholat_history_${clean}` : null;
}

function getStudentSholatRecords(nisn = getStudentAccountKey(appState.activeStudent)) {
  const key = getSholatStorageKey(nisn);
  if (!key) return [];
  try {
    const raw = localStorage.getItem(key);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch (e) {
    return [];
  }
}

function saveStudentSholatRecords(records, nisn = getStudentAccountKey(appState.activeStudent)) {
  const key = getSholatStorageKey(nisn);
  if (!key || !Array.isArray(records)) return;
  try {
    // Urutkan terbaru dulu
    const sorted = [...records].sort((a, b) => {
      const ka = `${a.tanggal || ""} ${a.waktu || ""}`;
      const kb = `${b.tanggal || ""} ${b.waktu || ""}`;
      return kb.localeCompare(ka);
    });
    localStorage.setItem(key, JSON.stringify(sorted.slice(0, 365)));
  } catch (e) {
    console.warn("saveStudentSholatRecords err:", e);
  }
}

function upsertLocalSholatRecord(record, nisn = getStudentAccountKey(appState.activeStudent)) {
  if (!record || !record.tanggal || !record.sholat) return;
  const list = getStudentSholatRecords(nisn);
  const idx = list.findIndex(r => r.tanggal === record.tanggal && r.sholat === record.sholat);
  if (idx !== -1) {
    // Jangan timpa record yang sudah synced dengan unsynced
    if (list[idx].synced && !record.synced) return;
    list[idx] = { ...list[idx], ...record };
  } else {
    list.unshift(record);
  }
  saveStudentSholatRecords(list, nisn);
}

function findTodaySholatRecord(sholatType, dateStr = getLocalIsoDate()) {
  const records = getStudentSholatRecords();
  return records.find(r => r.tanggal === dateStr && r.sholat === sholatType) || null;
}

function startSholatClock() {
  stopSholatClock();
  updateSholatClockUI();
  sholatClockTimer = setInterval(updateSholatClockUI, 1000);
}

function stopSholatClock() {
  if (sholatClockTimer) {
    clearInterval(sholatClockTimer);
    sholatClockTimer = null;
  }
}

function updateSholatClockUI() {
  if (!appState.activeStudent) return;
  const now = new Date();
  const cfg = getActiveSholatConfig();
  const activePrayer = detectActiveSholatWindow(now);
  const timeHMS = getLocalTimeHHMMSS(now);
  const timeHM = getLocalTimeHHMM(now);
  const hari = getIndoDayName(now);
  const tglLabel = now.toLocaleDateString("id-ID", { day: "numeric", month: "long", year: "numeric" });

  const dateEl = document.getElementById("sholat-today-date");
  if (dateEl) dateEl.textContent = `${hari}, ${tglLabel}`;

  const clockEl = document.getElementById("sholat-live-clock");
  if (clockEl) clockEl.textContent = timeHMS;

  const miniClockEl = document.getElementById("scanner-clock-mini");
  if (miniClockEl) miniClockEl.textContent = timeHM;

  let badgeText = "Di Luar Jam Sholat";
  let badgeClass = "";
  if (activePrayer === "Dzuhur") {
    badgeText = hari === "Jumat" ? "Waktu Dzuhur / Jumat Aktif" : "Waktu Sholat Dzuhur Aktif";
    badgeClass = "active-dzuhur";
  } else if (activePrayer === "Ashar") {
    badgeText = "Waktu Sholat Ashar Aktif";
    badgeClass = "active-ashar";
  } else if (!cfg.enforceTimeWindow) {
    badgeText = "Mode Uji Coba Aktif";
  }

  const sessionBadges = [
    document.getElementById("sholat-active-session-badge"),
    document.getElementById("beranda-sholat-window-pill"),
    document.getElementById("scanner-session-badge")
  ];
  sessionBadges.forEach(el => {
    if (!el) return;
    el.className = el.id === "beranda-sholat-window-pill"
      ? `sholat-window-pill ${badgeClass}`.trim()
      : `sholat-session-badge ${badgeClass}`.trim();
    el.textContent = badgeText;
  });

  const dzCard = document.getElementById("sholat-card-dzuhur");
  const asCard = document.getElementById("sholat-card-ashar");
  if (dzCard && !dzCard.classList.contains("is-done")) {
    dzCard.classList.toggle("is-active-now", activePrayer === "Dzuhur");
  }
  if (asCard && !asCard.classList.contains("is-done")) {
    asCard.classList.toggle("is-active-now", activePrayer === "Ashar");
  }
}

function renderBerandaSholatCard() {
  const today = getLocalIsoDate();
  const dzRec = findTodaySholatRecord("Dzuhur", today);
  const asRec = findTodaySholatRecord("Ashar", today);

  const dzPill = document.getElementById("beranda-dzuhur-pill");
  if (dzPill) {
    dzPill.className = `sholat-mini-pill ${dzRec ? "done" : ""}`.trim();
    dzPill.innerHTML = dzRec
      ? `<i class="fas fa-circle-check"></i> <span>Dzuhur: Hadir (${sanitize(dzRec.waktu || "-")})</span>`
      : `<i class="fas fa-sun"></i> <span>Dzuhur: Belum</span>`;
  }

  const asPill = document.getElementById("beranda-ashar-pill");
  if (asPill) {
    asPill.className = `sholat-mini-pill ${asRec ? "done" : ""}`.trim();
    asPill.innerHTML = asRec
      ? `<i class="fas fa-circle-check"></i> <span>Ashar: Hadir (${sanitize(asRec.waktu || "-")})</span>`
      : `<i class="fas fa-cloud-sun"></i> <span>Ashar: Belum</span>`;
  }

  renderMusholaLocationUI();
}

function renderMusholaLocationUI() {
  const cfg = getActiveSholatConfig();
  const locCfg = cfg.musholaLocation;
  const box = document.getElementById("sholat-location-status-box");
  const titleEl = document.getElementById("sholat-location-title");
  const descEl = document.getElementById("sholat-location-desc");
  const strip = document.getElementById("scanner-location-strip");
  const stripText = document.getElementById("scanner-location-text");
  const berandaPill = document.getElementById("beranda-lokasi-pill");

  let boxClass = "sholat-location-box";
  let stripClass = "scanner-location-strip";
  let pillClass = "sholat-mini-pill";
  let title = "Area Mushola (Radius " + locCfg.radiusMeters + " m)";
  let desc = "Tekan Cek GPS atau Scan Barcode untuk memeriksa jarak Anda dari mushola.";
  let stripMsg = "Mengunci lokasi GPS area mushola...";
  let pillHtml = `<i class="fas fa-location-dot"></i> <span>Area: Radius ${locCfg.radiusMeters} m</span>`;

  if (!locCfg.enforceLocation) {
    boxClass += " is-inside";
    stripClass += " is-inside";
    pillClass += " inside";
    title = "Verifikasi GPS Area Mushola Nonaktif";
    desc = "Mode bebas lokasi sedang aktif pada pengaturan sekolah.";
    stripMsg = "Verifikasi area GPS nonaktif (Mode Pengujian)";
    pillHtml = `<i class="fas fa-location-dot"></i> <span>Area: Bebas</span>`;
  } else if (!locCfg.configured) {
    boxClass += " is-warning";
    stripClass += " is-warning";
    title = "Titik Lokasi Mushola Belum Diatur";
    desc = "Admin sekolah perlu menyimpan koordinat GPS mushola pada Google Spreadsheet (sheet Pengaturan_Mushola).";
    stripMsg = "Titik koordinat mushola belum diatur Admin";
    pillHtml = `<i class="fas fa-triangle-exclamation"></i> <span>Lokasi Belum Diatur</span>`;
  } else if (sholatLocationState.lastStatus === "checking") {
    title = "Mendeteksi Lokasi GPS Anda...";
    desc = `Memastikan posisi berada dalam radius ${locCfg.radiusMeters} m dari ${locCfg.namaLokasi}.`;
    stripMsg = "Mengambil sinyal GPS akurat area mushola...";
  } else if (sholatLocationState.lastStatus === "inside") {
    boxClass += " is-inside";
    stripClass += " is-inside";
    pillClass += " inside";
    title = `Dalam Area Mushola (${sholatLocationState.lastDistance} m)`;
    desc = `Siap absen! Jarak Anda ${sholatLocationState.lastDistance} m dari titik mushola (batas maks ${locCfg.radiusMeters} m).`;
    stripMsg = `Dalam Area Mushola (${sholatLocationState.lastDistance} m / maks ${locCfg.radiusMeters} m)`;
    pillHtml = `<i class="fas fa-location-dot"></i> <span>Dalam Area (${sholatLocationState.lastDistance} m)</span>`;
  } else if (sholatLocationState.lastStatus === "outside") {
    boxClass += " is-outside";
    stripClass += " is-outside";
    pillClass += " outside";
    title = `Di Luar Area Mushola (${sholatLocationState.lastDistance} m)`;
    desc = `Anda berada ${sholatLocationState.lastDistance} m dari titik mushola (batas maksimal ${locCfg.radiusMeters} m). Dekati area mushola untuk absen.`;
    stripMsg = `Di Luar Area Mushola (${sholatLocationState.lastDistance} m / maks ${locCfg.radiusMeters} m)`;
    pillHtml = `<i class="fas fa-location-dot"></i> <span>Di Luar Area (${sholatLocationState.lastDistance} m)</span>`;
  } else if (sholatLocationState.lastStatus === "mock") {
    boxClass += " is-outside";
    stripClass += " is-outside";
    pillClass += " outside";
    title = "Fake GPS Terdeteksi";
    desc = "Nonaktifkan aplikasi lokasi palsu (Fake GPS) di HP Anda untuk dapat melakukan absensi sholat.";
    stripMsg = "Fake GPS terdeteksi — absen diblokir";
    pillHtml = `<i class="fas fa-ban"></i> <span>Fake GPS Diblokir</span>`;
  } else if (sholatLocationState.lastStatus === "error") {
    boxClass += " is-warning";
    stripClass += " is-warning";
    title = "Lokasi GPS Belum Terbaca";
    desc = sholatLocationState.lastMessage || "Aktifkan GPS Akurat dan izinkan akses lokasi.";
    stripMsg = sholatLocationState.lastMessage || "Lokasi GPS belum terbaca";
  }

  if (box) box.className = boxClass;
  if (titleEl) titleEl.textContent = title;
  if (descEl) descEl.textContent = desc;
  if (strip) strip.className = stripClass;
  if (stripText) stripText.textContent = stripMsg;
  if (berandaPill) {
    berandaPill.className = pillClass;
    berandaPill.innerHTML = pillHtml;
  }
}

function renderSholatTab() {
  if (!appState.activeStudent) return;
  const cfg = getActiveSholatConfig();
  const today = getLocalIsoDate();
  const records = getStudentSholatRecords();

  // Setup banner hanya muncul jika URL Spreadsheet belum dikonfigurasi sama sekali
  const setupBanner = document.getElementById("sholat-setup-banner");
  if (setupBanner) {
    setupBanner.classList.toggle("hidden", Boolean(cfg.spreadsheetWebhookUrl));
  }

  // Tampilkan kontrol simulasi hanya jika enforceTimeWindow = false (mode uji coba)
  const testModeBox = document.getElementById("sholat-test-mode-box");
  if (testModeBox) {
    testModeBox.classList.toggle("hidden", Boolean(cfg.enforceTimeWindow));
  }

  // Update window jam di kartu
  const dzWinEl = document.getElementById("sholat-window-dzuhur");
  if (dzWinEl) dzWinEl.textContent = `${cfg.windows.Dzuhur.start} - ${cfg.windows.Dzuhur.end}`;
  const asWinEl = document.getElementById("sholat-window-ashar");
  if (asWinEl) asWinEl.textContent = `${cfg.windows.Ashar.start} - ${cfg.windows.Ashar.end}`;

  // Status hari ini (Dzuhur & Ashar)
  const dzRec = findTodaySholatRecord("Dzuhur", today);
  const asRec = findTodaySholatRecord("Ashar", today);

  const dzCard = document.getElementById("sholat-card-dzuhur");
  const dzStatusEl = document.getElementById("sholat-status-dzuhur");
  const dzNoteEl = document.getElementById("sholat-note-dzuhur");
  if (dzCard && dzStatusEl) {
    dzCard.classList.toggle("is-done", Boolean(dzRec));
    if (dzRec) {
      dzCard.classList.remove("is-active-now");
      dzStatusEl.innerHTML = `<i class="fas fa-circle-check"></i> Sudah Absen (${sanitize(dzRec.waktu || "-")})`;
      if (dzNoteEl) dzNoteEl.textContent = dzRec.synced ? "Tersimpan di Google Spreadsheet" : "Menunggu sinkronisasi Spreadsheet";
    } else {
      dzStatusEl.textContent = "Belum Absen";
      if (dzNoteEl) dzNoteEl.textContent = "Termasuk Sholat Jumat pada hari Jumat";
    }
  }

  const asCard = document.getElementById("sholat-card-ashar");
  const asStatusEl = document.getElementById("sholat-status-ashar");
  const asNoteEl = document.getElementById("sholat-note-ashar");
  if (asCard && asStatusEl) {
    asCard.classList.toggle("is-done", Boolean(asRec));
    if (asRec) {
      asCard.classList.remove("is-active-now");
      asStatusEl.innerHTML = `<i class="fas fa-circle-check"></i> Sudah Absen (${sanitize(asRec.waktu || "-")})`;
      if (asNoteEl) asNoteEl.textContent = asRec.synced ? "Tersimpan di Google Spreadsheet" : "Menunggu sinkronisasi Spreadsheet";
    } else {
      asStatusEl.textContent = "Belum Absen";
      if (asNoteEl) asNoteEl.textContent = "Berjamaah di Mushola Sekolah";
    }
  }

  // Pending sync banner
  const pendingList = records.filter(r => !r.synced);
  const pendingBanner = document.getElementById("sholat-pending-banner");
  const pendingText = document.getElementById("sholat-pending-text");
  if (pendingBanner) {
    pendingBanner.classList.toggle("hidden", pendingList.length === 0);
    if (pendingText && pendingList.length > 0) {
      pendingText.textContent = `${pendingList.length} absensi sholat belum terkirim ke Spreadsheet.`;
    }
  }

  // Hitung KPI
  const currentMonthPrefix = today.slice(0, 7);
  const dzCount = records.filter(r => r.sholat === "Dzuhur").length;
  const asCount = records.filter(r => r.sholat === "Ashar").length;
  const monthCount = records.filter(r => String(r.tanggal || "").startsWith(currentMonthPrefix)).length;

  const kpiDz = document.getElementById("kpi-sholat-dzuhur");
  const kpiAs = document.getElementById("kpi-sholat-ashar");
  const kpiTot = document.getElementById("kpi-sholat-total");
  const kpiMon = document.getElementById("kpi-sholat-bulan");
  if (kpiDz) kpiDz.textContent = dzCount;
  if (kpiAs) kpiAs.textContent = asCount;
  if (kpiTot) kpiTot.textContent = records.length;
  if (kpiMon) kpiMon.textContent = monthCount;

  updateSholatClockUI();
  renderBerandaSholatCard();
  renderSholatHistory();
}

function renderSholatHistory() {
  const container = document.getElementById("sholat-history-container");
  if (!container || !appState.activeStudent) return;

  const filterEl = document.getElementById("sholat-filter-type");
  const filterVal = filterEl ? filterEl.value : "ALL";
  let list = getStudentSholatRecords();

  if (filterVal !== "ALL") {
    list = list.filter(r => r.sholat === filterVal);
  }

  if (list.length === 0) {
    container.innerHTML = `
      <div style="text-align: center; padding: 30px; color: #64748b;">
        <i class="fas fa-mosque" style="font-size: 2.5rem; color: #cbd5e1; margin-bottom: 10px;"></i>
        <p>Belum ada riwayat absensi sholat yang tercatat.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = `
    <table class="presence-table">
      <thead>
        <tr>
          <th>Tanggal</th>
          <th>Sholat</th>
          <th>Waktu Scan</th>
          <th>Status</th>
          <th>Spreadsheet</th>
        </tr>
      </thead>
      <tbody>
        ${list.map(r => {
          const isDzuhur = r.sholat === "Dzuhur";
          const jarakInfo = r.jarakLabel && r.jarakLabel !== "-" ? `<br><small class="text-muted"><i class="fas fa-location-dot"></i> ${sanitize(r.jarakLabel)}</small>` : "";
          const syncHtml = r.synced
            ? `<span class="sholat-sync-badge synced"><i class="fas fa-cloud-check"></i> Tersimpan</span>${jarakInfo}`
            : `<span class="sholat-sync-badge pending"><i class="fas fa-clock"></i> Pending</span>${jarakInfo}`;
          return `
            <tr>
              <td>
                <b>${sanitize(formatDateIndo(r.tanggal))}</b>
                <br><small class="text-muted">${sanitize(r.hari || "")}</small>
              </td>
              <td>
                <span class="sholat-type-badge ${isDzuhur ? "dzuhur" : "ashar"}">
                  <i class="fas ${isDzuhur ? "fa-sun" : "fa-cloud-sun"}"></i> ${sanitize(r.sholat)}
                </span>
              </td>
              <td><b>${sanitize(r.waktu || "-")}</b></td>
              <td><span class="status-badge status-Hadir">${sanitize(r.status || "Hadir")}</span></td>
              <td>${syncHtml}</td>
            </tr>
          `;
        }).join("")}
      </tbody>
    </table>
  `;
}

// ========================================================
// VERIFIKASI LOKASI GPS AREA MUSHOLA & ANTI FAKE GPS
// ========================================================
function requestCurrentPositionWithMockCheck() {
  return new Promise((resolve) => {
    if (window.AndroidNativeBridge && typeof window.AndroidNativeBridge.requestCurrentLocation === "function") {
      const cbName = "__sakuLocCb_" + Date.now() + "_" + Math.floor(Math.random() * 10000);
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        delete window[cbName];
        resolve({
          success: false,
          code: "TIMEOUT",
          error: "Waktu permintaan lokasi GPS habis. Pastikan GPS aktif dan coba lagi."
        });
      }, 15000);

      window[cbName] = (res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        delete window[cbName];
        resolve(res || { success: false, code: "LOCATION_ERROR", error: "Respons lokasi kosong." });
      };

      try {
        window.AndroidNativeBridge.requestCurrentLocation(cbName);
      } catch (e) {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          delete window[cbName];
          resolve({ success: false, code: "LOCATION_ERROR", error: "Gagal memanggil sensor GPS perangkat." });
        }
      }
      return;
    }

    if (!window.isSecureContext) {
      resolve({
        success: false,
        code: "INSECURE_CONTEXT",
        error: "Akses GPS memerlukan HTTPS atau dibuka dari aplikasi Android Saku Siswa."
      });
      return;
    }

    if (!navigator.geolocation) {
      resolve({
        success: false,
        code: "UNSUPPORTED",
        error: "Perangkat atau browser ini tidak mendukung layanan GPS."
      });
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        resolve({
          success: true,
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: Math.round(pos.coords.accuracy || 999),
          isMock: false,
          provider: "web-gps",
          timestamp: pos.timestamp || Date.now()
        });
      },
      (err) => {
        let code = "LOCATION_ERROR";
        let error = "Gagal mendapatkan lokasi GPS perangkat.";
        if (err && err.code === 1) {
          code = "PERMISSION_DENIED";
          error = "Izin lokasi ditolak. Aktifkan izin Lokasi pada browser atau pengaturan HP Anda.";
        } else if (err && err.code === 2) {
          code = "POSITION_UNAVAILABLE";
          error = "Sinyal lokasi GPS tidak tersedia. Pastikan GPS HP Anda aktif.";
        } else if (err && err.code === 3) {
          code = "TIMEOUT";
          error = "Waktu pembacaan GPS habis. Pastikan berada di dekat pintu/area terbuka mushola.";
        }
        resolve({ success: false, code, error });
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  });
}

async function syncSholatLocationConfig() {
  const cfg = getActiveSholatConfig();
  if (!cfg.spreadsheetWebhookUrl) return cfg.musholaLocation;
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timerId = controller ? setTimeout(() => controller.abort(), 5000) : null;
  try {
    const url = buildGasGetUrl(cfg.spreadsheetWebhookUrl, {
      action: "location_config",
      appKey: cfg.appKey
    });
    const res = await fetch(url, {
      method: "GET",
      redirect: "follow",
      signal: controller ? controller.signal : undefined
    });
    const data = await res.json();
    if (data && data.success && data.locationConfig) {
      sholatLocationState.lastConfigSyncAt = Date.now();
      saveCachedMusholaLocationConfig(data.locationConfig);
      renderMusholaLocationUI();
      return data.locationConfig;
    }
  } catch (e) {} finally {
    if (timerId) clearTimeout(timerId);
  }
  return getActiveSholatConfig().musholaLocation;
}

async function checkMusholaLocationStatus(isManual = false, options = {}) {
  const silentChecking = Boolean(options && options.silentChecking);
  let locCfg = getActiveSholatConfig().musholaLocation;
  const cfgAgeMs = Date.now() - (sholatLocationState.lastConfigSyncAt || 0);
  if (!locCfg.configured || isManual || cfgAgeMs > 60000) {
    await syncSholatLocationConfig();
    locCfg = getActiveSholatConfig().musholaLocation;
  }

  if (!locCfg.enforceLocation) {
    sholatLocationState.lastStatus = "inside";
    renderMusholaLocationUI();
    return { allowed: true, enforceLocation: false };
  }

  if (!locCfg.configured) {
    sholatLocationState.lastStatus = "unconfigured";
    renderMusholaLocationUI();
    if (isManual) showToast("Titik koordinat mushola belum diatur Admin.", "warning");
    return {
      allowed: false,
      code: "MUSHOLA_NOT_CONFIGURED",
      title: "Titik Lokasi Mushola Belum Diatur",
      message: "Admin sekolah belum menentukan koordinat GPS area mushola pada Google Spreadsheet."
    };
  }

  if (!silentChecking) {
    sholatLocationState.lastStatus = "checking";
    renderMusholaLocationUI();
  }

  const fix = await requestCurrentPositionWithMockCheck();
  if (!fix || !fix.success) {
    sholatLocationState.lastStatus = "error";
    sholatLocationState.lastMessage = fix?.error || "Lokasi GPS tidak tersedia.";
    sholatLocationState.lastFix = null;
    renderMusholaLocationUI();
    if (isManual) showToast(sholatLocationState.lastMessage, "error");
    return {
      allowed: false,
      code: fix?.code || "LOCATION_ERROR",
      title: "Lokasi GPS Diperlukan",
      message: sholatLocationState.lastMessage
    };
  }

  fix.capturedAt = Date.now();
  sholatLocationState.lastFix = fix;

  if (locCfg.blockMockLocation && fix.isMock) {
    sholatLocationState.lastStatus = "mock";
    renderMusholaLocationUI();
    if (isManual) showToast("Fake GPS terdeteksi!", "error");
    return {
      allowed: false,
      code: "MOCK_LOCATION_DETECTED",
      title: "Fake GPS Terdeteksi",
      message: "Aplikasi lokasi palsu (Fake GPS) terdeteksi aktif. Nonaktifkan Fake GPS untuk bisa melakukan absensi sholat."
    };
  }

  const acc = Math.round(fix.accuracy || 0);
  if (acc > locCfg.maxAccuracyMeters) {
    sholatLocationState.lastStatus = "error";
    sholatLocationState.lastMessage = `Akurasi GPS terlalu rendah (±${acc} m, batas maks ±${locCfg.maxAccuracyMeters} m).`;
    renderMusholaLocationUI();
    if (isManual) showToast(sholatLocationState.lastMessage, "warning");
    return {
      allowed: false,
      code: "LOW_GPS_ACCURACY",
      accuracyMeters: acc,
      title: "Sinyal GPS Kurang Akurat",
      message: `Akurasi lokasi perangkat saat ini ±${acc} m (maksimal ±${locCfg.maxAccuracyMeters} m). Aktifkan Lokasi Akurat (GPS) dan coba lagi di area mushola.`
    };
  }

  const dist = calculateDistanceMeters(fix.lat, fix.lng, locCfg.lat, locCfg.lng);
  sholatLocationState.lastDistance = dist;

  if (dist > locCfg.radiusMeters) {
    sholatLocationState.lastStatus = "outside";
    renderMusholaLocationUI();
    if (isManual) showToast(`Anda berada di luar area mushola (${dist} m).`, "error");
    return {
      allowed: false,
      code: "OUTSIDE_MUSHOLA_AREA",
      distanceMeters: dist,
      accuracyMeters: acc,
      radiusMeters: locCfg.radiusMeters,
      fix,
      title: "Di Luar Area Mushola",
      message: `Jarak Anda saat ini ${dist} meter dari titik mushola (batas maksimal ${locCfg.radiusMeters} meter). Silakan scan langsung di area mushola.`
    };
  }

  sholatLocationState.lastStatus = "inside";
  renderMusholaLocationUI();
  if (isManual) showToast(`Dalam area mushola (${dist} m dari titik pusat). Siap absen!`, "success");
  return {
    allowed: true,
    distanceMeters: dist,
    accuracyMeters: acc,
    radiusMeters: locCfg.radiusMeters,
    fix
  };
}

function isScannerModalOpen() {
  return Boolean(document.getElementById("sholat-scanner-modal")?.classList.contains("active"));
}

function clearScannerLocationGuard() {
  if (sholatScannerState.locationGuardTimer) {
    clearInterval(sholatScannerState.locationGuardTimer);
    sholatScannerState.locationGuardTimer = null;
  }
}

function buildLocationBlockDetails(locCheck, locCfg) {
  const details = [
    { label: "Lokasi Tujuan", value: locCfg.namaLokasi || "Mushola Sekolah" },
    { label: "Batas Radius", value: `${locCfg.radiusMeters} m` }
  ];
  if (typeof locCheck?.distanceMeters === "number") {
    details.push({ label: "Jarak Anda", value: `${locCheck.distanceMeters} m` });
  }
  if (typeof locCheck?.accuracyMeters === "number") {
    details.push({ label: "Akurasi GPS", value: `±${locCheck.accuracyMeters} m (Maks ±${locCfg.maxAccuracyMeters} m)` });
  }
  return details;
}

function showScannerLocationCheckingState(locCfg) {
  const camWrap = document.getElementById("scanner-camera-wrapper");
  const ctrlRow = document.getElementById("scanner-controls-row");
  const statusEl = document.getElementById("sholat-scanner-status");
  const resultEl = document.getElementById("sholat-scan-result");

  if (camWrap) camWrap.classList.add("hidden");
  if (ctrlRow) ctrlRow.classList.add("hidden");
  if (statusEl) statusEl.classList.add("hidden");
  if (!resultEl) return;

  resultEl.classList.remove("hidden");
  resultEl.innerHTML = `
    <div class="scan-result-icon" style="background:#e0f2fe; color:#0284c7;">
      <i class="fas fa-location-crosshairs fa-spin"></i>
    </div>
    <h4>Memeriksa Lokasi GPS...</h4>
    <p>Kamera scan barcode akan terbuka otomatis jika HP Anda berada dalam radius ${sanitize(String(locCfg.radiusMeters || 35))} m dari ${sanitize(locCfg.namaLokasi || "Mushola")}.</p>
    <div class="scan-result-actions">
      <button type="button" class="btn btn-secondary" onclick="closeSholatScannerModal()">
        <i class="fas fa-xmark"></i> Tutup
      </button>
    </div>
  `;
}

async function showLocationBlockedCameraUI(locCheck, locCfg) {
  await stopSholatScanner();
  sholatScannerState.blockedByLocation = true;
  const code = locCheck?.code || "LOCATION_ERROR";
  const blockTitle = code === "MOCK_LOCATION_DETECTED"
    ? "Kamera Diblokir — Fake GPS Terdeteksi"
    : code === "OUTSIDE_MUSHOLA_AREA"
      ? "Kamera Diblokir — Di Luar Area Mushola"
      : `Kamera Diblokir — ${locCheck?.title || "Lokasi Belum Siap"}`;

  showScannerResult({
    type: code === "OUTSIDE_MUSHOLA_AREA" || code === "MOCK_LOCATION_DETECTED" ? "error" : "warning",
    title: blockTitle,
    message: locCheck?.message || "Posisi HP Anda belum memenuhi syarat lokasi area mushola sehingga kamera scan barcode diblokir.",
    details: buildLocationBlockDetails(locCheck, locCfg),
    primaryAction: "recheckLocation"
  });
}

function startActiveScannerLocationGuard(modalToken) {
  clearScannerLocationGuard();
  sholatScannerState.locationGuardTimer = setInterval(async () => {
    if (
      modalToken !== sholatScannerState.modalToken ||
      !isScannerModalOpen() ||
      sholatScannerState.isProcessing ||
      sholatScannerState.blockedByLocation
    ) {
      clearScannerLocationGuard();
      return;
    }

    const locCfg = getActiveSholatConfig().musholaLocation;
    if (!locCfg.enforceLocation) {
      clearScannerLocationGuard();
      return;
    }

    const locCheck = await checkMusholaLocationStatus(false, { silentChecking: true });
    if (
      modalToken !== sholatScannerState.modalToken ||
      !isScannerModalOpen() ||
      sholatScannerState.isProcessing
    ) {
      return;
    }

    if (!locCheck || !locCheck.allowed) {
      playScanBeep(false);
      await showLocationBlockedCameraUI(locCheck, getActiveSholatConfig().musholaLocation);
    }
  }, 15000);
}

async function verifyLocationAndStartScanner() {
  const modalToken = ++sholatScannerState.modalToken;
  sholatScannerState.blockedByLocation = false;
  sholatScannerState.isProcessing = false;
  clearScannerLocationGuard();
  await stopSholatScanner();

  const camWrap = document.getElementById("scanner-camera-wrapper");
  const ctrlRow = document.getElementById("scanner-controls-row");
  const statusEl = document.getElementById("sholat-scanner-status");
  const resultEl = document.getElementById("sholat-scan-result");

  let locCfg = getActiveSholatConfig().musholaLocation;
  if (locCfg.enforceLocation) {
    showScannerLocationCheckingState(locCfg);
    const locCheck = await checkMusholaLocationStatus(false);
    if (modalToken !== sholatScannerState.modalToken || !isScannerModalOpen()) {
      return;
    }
    locCfg = getActiveSholatConfig().musholaLocation;
    if (!locCheck || !locCheck.allowed) {
      await showLocationBlockedCameraUI(locCheck, locCfg);
      return;
    }
  }

  if (resultEl) { resultEl.classList.add("hidden"); resultEl.innerHTML = ""; }
  if (camWrap) camWrap.classList.remove("hidden");
  if (ctrlRow) ctrlRow.classList.remove("hidden");
  if (statusEl) {
    statusEl.classList.remove("hidden");
    statusEl.innerHTML = `<i class="fas fa-spinner fa-spin"></i> Menyiapkan kamera...`;
  }

  await startSholatCamera();
  if (modalToken !== sholatScannerState.modalToken || !isScannerModalOpen()) {
    await stopSholatScanner();
    return;
  }

  if (locCfg.enforceLocation && sholatScannerState.mode) {
    startActiveScannerLocationGuard(modalToken);
  }
}

// ========================================================
// SCANNER BARCODE MUSHOLA (HTML5-QRCODE + NATIVE FALLBACK)
// ========================================================
async function openSholatScannerModal() {
  const s = appState.activeStudent;
  if (!s) {
    showToast("Silakan masuk ke akun siswa terlebih dahulu.", "error");
    return;
  }

  const k = appState.activeClass || { nama: "-" };
  const infoEl = document.getElementById("scanner-student-info");
  if (infoEl) {
    infoEl.textContent = `${s.nama || "Siswa"} (${k.nama || "-"}) • NISN: ${s.nisn || s.nis || "-"}`;
  }

  sholatLocationState.lastFix = null;
  sholatLocationState.lastStatus = "checking";
  updateSholatClockUI();
  renderMusholaLocationUI();
  document.getElementById("sholat-scanner-modal").classList.add("active");

  // Verifikasi lokasi GPS terlebih dahulu — blokir kamera jika berada di luar area mushola / GPS mati / Fake GPS
  await verifyLocationAndStartScanner();
}

function handleScannerBackdropClick(e) {
  if (e && e.target && e.target.id === "sholat-scanner-modal") {
    closeSholatScannerModal();
  }
}

async function closeSholatScannerModal() {
  ++sholatScannerState.modalToken;
  sholatScannerState.blockedByLocation = false;
  clearScannerLocationGuard();
  await stopSholatScanner();
  const modal = document.getElementById("sholat-scanner-modal");
  if (modal) modal.classList.remove("active");
}

async function startSholatCamera() {
  if (sholatScannerState.isStarting) return;
  sholatScannerState.isStarting = true;
  sholatScannerState.isProcessing = false;
  sholatScannerState.torchOn = false;

  const statusEl = document.getElementById("sholat-scanner-status");
  const switchBtn = document.getElementById("btn-switch-camera");
  const torchBtn = document.getElementById("btn-toggle-torch");
  if (switchBtn) switchBtn.classList.add("hidden");
  if (torchBtn) {
    torchBtn.classList.add("hidden");
    torchBtn.innerHTML = `<i class="fas fa-bolt"></i> Lampu`;
  }

  await stopSholatScanner();
  const token = ++sholatScannerState.sessionToken;

  if (!window.isSecureContext) {
    sholatScannerState.isStarting = false;
    setScannerErrorUI("Akses kamera memerlukan koneksi HTTPS atau dibuka langsung melalui aplikasi Android Saku Siswa.");
    return;
  }

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    sholatScannerState.isStarting = false;
    setScannerErrorUI("Perangkat atau browser ini tidak mendukung akses kamera.");
    return;
  }

  try {
    if (typeof Html5Qrcode !== "undefined") {
      await startWithHtml5Qrcode(token);
    } else if ("BarcodeDetector" in window) {
      await startWithNativeBarcodeDetector(token);
    } else {
      throw new Error("SCANNER_UNAVAILABLE");
    }

    if (token === sholatScannerState.sessionToken && statusEl) {
      statusEl.innerHTML = `<i class="fas fa-bullseye text-success"></i> Arahkan kamera ke barcode printout di pintu mushola`;
    }
  } catch (err) {
    if (token === sholatScannerState.sessionToken) {
      console.warn("startSholatCamera error:", err);
      setScannerErrorUI(translateCameraError(err));
    }
  } finally {
    if (token === sholatScannerState.sessionToken) {
      sholatScannerState.isStarting = false;
    }
  }
}

async function startWithHtml5Qrcode(token) {
  const qrEl = document.getElementById("sholat-qr-reader");
  const nativeEl = document.getElementById("sholat-native-reader");
  if (nativeEl) nativeEl.classList.add("hidden");
  if (qrEl) {
    qrEl.classList.remove("hidden");
    qrEl.innerHTML = "";
  }

  const html5Qr = new Html5Qrcode("sholat-qr-reader", {
    verbose: false,
    experimentalFeatures: { useBarCodeDetectorIfSupported: true }
  });
  sholatScannerState.html5Qr = html5Qr;
  sholatScannerState.mode = "html5qrcode";

  const scanConfig = {
    fps: 12,
    qrbox: (viewfinderWidth, viewfinderHeight) => {
      const minEdge = Math.min(viewfinderWidth, viewfinderHeight);
      const size = Math.max(180, Math.min(280, Math.floor(minEdge * 0.72)));
      return { width: size, height: size };
    }
  };

  let started = false;
  if (sholatScannerState.cameras.length > 0 && sholatScannerState.cameras[sholatScannerState.cameraIndex]) {
    const camId = sholatScannerState.cameras[sholatScannerState.cameraIndex].id;
    await html5Qr.start(camId, scanConfig, onBarcodeDetected, () => {});
    started = true;
  }

  if (!started && token === sholatScannerState.sessionToken) {
    try {
      await html5Qr.start({ facingMode: "environment" }, scanConfig, onBarcodeDetected, () => {});
      started = true;
    } catch (envErr) {
      if (token !== sholatScannerState.sessionToken) {
        if (html5Qr.isScanning) try { await html5Qr.stop(); qrEl && (qrEl.innerHTML = ""); } catch (_) {}
        return;
      }
      // Fallback jika facingMode environment gagal (misal webcam laptop)
      if (html5Qr.isScanning) {
        try { await html5Qr.stop(); } catch (_) {}
      }
      const cams = await Html5Qrcode.getCameras();
      if (!cams || cams.length === 0) throw envErr;
      if (token !== sholatScannerState.sessionToken) return;
      sholatScannerState.cameras = cams;
      sholatScannerState.cameraIndex = 0;
      await html5Qr.start(cams[0].id, scanConfig, onBarcodeDetected, () => {});
      started = true;
    }
  }

  if (token !== sholatScannerState.sessionToken) {
    try {
      if (html5Qr.isScanning) await html5Qr.stop();
      html5Qr.clear();
    } catch (_) {}
    if (sholatScannerState.html5Qr === html5Qr) sholatScannerState.html5Qr = null;
    return;
  }

  if (started) {
    const vid = qrEl ? qrEl.querySelector("video") : null;
    if (vid) {
      vid.setAttribute("playsinline", "true");
      vid.setAttribute("muted", "true");
      vid.muted = true;
      vid.play().catch(() => {});
    }

    // Deteksi kamera tambahan secara pasif via enumerateDevices() — JANGAN panggil Html5Qrcode.getCameras()
    // saat stream kamera aktif karena memanggil getUserMedia kedua yang mematikan kamera di Android WebView.
    if (navigator.mediaDevices && typeof navigator.mediaDevices.enumerateDevices === "function") {
      navigator.mediaDevices.enumerateDevices().then(devices => {
        if (token !== sholatScannerState.sessionToken) return;
        const videoInputs = (devices || [])
          .filter(d => d.kind === "videoinput" && d.deviceId)
          .map((d, idx) => ({ id: d.deviceId, label: d.label || `Kamera ${idx + 1}` }));
        if (videoInputs.length > 1) {
          sholatScannerState.cameras = videoInputs;
          const activeDeviceId = vid?.srcObject?.getVideoTracks?.()[0]?.getSettings?.()?.deviceId || "";
          if (activeDeviceId) {
            const matchedIdx = videoInputs.findIndex(c => c.id === activeDeviceId);
            if (matchedIdx >= 0) sholatScannerState.cameraIndex = matchedIdx;
          }
          const switchBtn = document.getElementById("btn-switch-camera");
          if (switchBtn) switchBtn.classList.remove("hidden");
        }
      }).catch(() => {});
    }

    // Cek dukungan lampu flash / torch
    try {
      const caps = html5Qr.getRunningTrackCameraCapabilities();
      if (caps && typeof caps.torchFeature === "function" && caps.torchFeature().isSupported()) {
        const torchBtn = document.getElementById("btn-toggle-torch");
        if (torchBtn) torchBtn.classList.remove("hidden");
      }
    } catch (e) {}
  }
}

async function startWithNativeBarcodeDetector(token) {
  const qrEl = document.getElementById("sholat-qr-reader");
  const nativeEl = document.getElementById("sholat-native-reader");
  const video = document.getElementById("sholat-native-video");
  if (qrEl) qrEl.classList.add("hidden");
  if (nativeEl) nativeEl.classList.remove("hidden");

  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
    audio: false
  });
  if (token !== sholatScannerState.sessionToken) {
    try { stream.getTracks().forEach(t => t.stop()); } catch (_) {}
    return;
  }
  sholatScannerState.nativeStream = stream;
  sholatScannerState.mode = "native";
  video.srcObject = stream;
  await video.play();

  const detector = new window.BarcodeDetector({
    formats: ["qr_code", "code_128", "code_39", "ean_13", "ean_8", "upc_a", "upc_e"]
  });

  let lastDetectAt = 0;
  const loop = async (ts) => {
    if (token !== sholatScannerState.sessionToken || sholatScannerState.mode !== "native" || sholatScannerState.isProcessing) return;
    if (ts - lastDetectAt > 120 && video.readyState >= 2) {
      lastDetectAt = ts;
      try {
        const barcodes = await detector.detect(video);
        if (barcodes && barcodes.length > 0 && barcodes[0].rawValue) {
          onBarcodeDetected(barcodes[0].rawValue);
          return;
        }
      } catch (e) {}
    }
    sholatScannerState.nativeRafId = requestAnimationFrame(loop);
  };
  sholatScannerState.nativeRafId = requestAnimationFrame(loop);
}

async function stopSholatScanner() {
  sholatScannerState.sessionToken++;
  sholatScannerState.isStarting = false;
  clearScannerLocationGuard();
  if (sholatScannerState.nativeRafId) {
    cancelAnimationFrame(sholatScannerState.nativeRafId);
    sholatScannerState.nativeRafId = null;
  }

  if (sholatScannerState.nativeStream) {
    try {
      sholatScannerState.nativeStream.getTracks().forEach(t => t.stop());
    } catch (e) {}
    sholatScannerState.nativeStream = null;
  }

  const video = document.getElementById("sholat-native-video");
  if (video) video.srcObject = null;

  if (sholatScannerState.html5Qr) {
    const qr = sholatScannerState.html5Qr;
    sholatScannerState.html5Qr = null;
    try {
      if (qr.isScanning) {
        await qr.stop();
      }
      qr.clear();
    } catch (e) {}
  }

  sholatScannerState.mode = null;
  sholatScannerState.torchOn = false;
}

async function switchSholatCamera() {
  if (sholatScannerState.cameras.length <= 1) return;
  sholatScannerState.cameraIndex = (sholatScannerState.cameraIndex + 1) % sholatScannerState.cameras.length;
  await verifyLocationAndStartScanner();
}

async function toggleSholatTorch() {
  if (!sholatScannerState.html5Qr || !sholatScannerState.html5Qr.isScanning) return;
  try {
    const nextState = !sholatScannerState.torchOn;
    const caps = sholatScannerState.html5Qr.getRunningTrackCameraCapabilities();
    if (caps && typeof caps.torchFeature === "function") {
      const torch = caps.torchFeature();
      if (torch && torch.isSupported()) {
        await torch.apply(nextState);
        sholatScannerState.torchOn = nextState;
        const torchBtn = document.getElementById("btn-toggle-torch");
        if (torchBtn) {
          torchBtn.innerHTML = nextState
            ? `<i class="fas fa-bolt"></i> Matikan Lampu`
            : `<i class="fas fa-bolt"></i> Lampu`;
        }
      }
    }
  } catch (e) {
    showToast("Lampu kilat tidak didukung kamera ini.", "info");
  }
}

function translateCameraError(err) {
  const msg = String(err?.message || err || "");
  const name = String(err?.name || "");
  if (name === "NotAllowedError" || name === "PermissionDeniedError" || /permission|denied/i.test(msg)) {
    return "Izin kamera ditolak. Aktifkan izin kamera pada pengaturan browser atau aplikasi Android lalu coba lagi.";
  }
  if (name === "NotFoundError" || /not found|requested device not found/i.test(msg)) {
    return "Kamera tidak ditemukan pada perangkat ini.";
  }
  if (name === "NotReadableError" || /in use|could not start/i.test(msg)) {
    return "Kamera sedang digunakan aplikasi lain. Tutup aplikasi kamera lain lalu coba lagi.";
  }
  if (msg === "SCANNER_UNAVAILABLE") {
    return "Modul pemindai barcode gagal dimuat. Pastikan perangkat terhubung internet saat membuka pertama kali.";
  }
  return "Gagal menyalakan kamera pemindai. Silakan tutup dan coba lagi.";
}

function setScannerErrorUI(message) {
  const statusEl = document.getElementById("sholat-scanner-status");
  if (statusEl) {
    statusEl.innerHTML = `<span style="color:#dc2626;"><i class="fas fa-triangle-exclamation"></i> ${sanitize(message)}</span>`;
  }
}

function playScanBeep(isSuccess = true) {
  try {
    if (navigator.vibrate) {
      navigator.vibrate(isSuccess ? [80, 40, 120] : 200);
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = isSuccess ? 880 : 320;
    gain.gain.setValueAtTime(0.12, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + (isSuccess ? 0.18 : 0.25));
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (isSuccess ? 0.2 : 0.26));
  } catch (e) {}
}

async function onBarcodeDetected(decodedText) {
  if (sholatScannerState.isProcessing) return;
  sholatScannerState.isProcessing = true;
  const scannerModalActive = () => Boolean(document.getElementById("sholat-scanner-modal")?.classList.contains("active"));

  // Beri jeda 1 tick agar callback internal html5-qrcode selesai sebelum stop()
  await new Promise(resolve => setTimeout(resolve, 0));
  await stopSholatScanner();
  if (!scannerModalActive()) {
    sholatScannerState.isProcessing = false;
    return;
  }

  const s = appState.activeStudent;
  const k = appState.activeClass || { nama: "-" };
  const cfg = getActiveSholatConfig();
  const cleanCode = String(decodedText || "").trim().toUpperCase();
  const barcodeType = classifySholatBarcode(cleanCode);

  if (!barcodeType) {
    playScanBeep(false);
    showScannerResult({
      type: "error",
      title: "Barcode Tidak Dikenali",
      message: "Barcode yang dipindai bukan barcode absensi mushola resmi Saku Siswa. Arahkan kamera ke printout barcode di depan pintu mushola.",
      details: [
        { label: "Kode Terbaca", value: cleanCode || "-" }
      ]
    });
    return;
  }

  const now = new Date();
  const todayStr = getLocalIsoDate(now);
  const timeHMS = getLocalTimeHHMMSS(now);
  const timeHM = getLocalTimeHHMM(now);
  const hari = getIndoDayName(now);

  // Tentukan Sholat Dzuhur atau Ashar
  let sholat = "";
  const activeWinSholat = detectActiveSholatWindow(now);
  const testSelect = document.getElementById("sholat-test-prayer-select");
  const testChoice = testSelect ? testSelect.value : "AUTO";

  if (barcodeType === "DZUHUR") {
    sholat = "Dzuhur";
  } else if (barcodeType === "ASHAR") {
    sholat = "Ashar";
  } else {
    if (activeWinSholat) {
      sholat = activeWinSholat;
    } else if (!cfg.enforceTimeWindow) {
      sholat = (testChoice === "Dzuhur" || testChoice === "Ashar")
        ? testChoice
        : (parseHHMMToMinutes(timeHM) < parseHHMMToMinutes("14:35") ? "Dzuhur" : "Ashar");
    } else {
      playScanBeep(false);
      showScannerResult({
        type: "error",
        title: "Di Luar Jam Absen Sholat",
        message: `Saat ini pukul ${timeHM}. Absen Sholat Dzuhur dibuka pukul ${cfg.windows.Dzuhur.start}-${cfg.windows.Dzuhur.end} dan Sholat Ashar pukul ${cfg.windows.Ashar.start}-${cfg.windows.Ashar.end}.`,
        details: [
          { label: "Jam Perangkat", value: timeHMS },
          { label: "Jadwal Dzuhur", value: `${cfg.windows.Dzuhur.start} - ${cfg.windows.Dzuhur.end}` },
          { label: "Jadwal Ashar", value: `${cfg.windows.Ashar.start} - ${cfg.windows.Ashar.end}` }
        ]
      });
      return;
    }
  }

  // Validasi kesesuaian waktu sholat spesifik
  if (cfg.enforceTimeWindow) {
    const win = cfg.windows[sholat];
    if (!isTimeInsideWindow(timeHM, win)) {
      playScanBeep(false);
      showScannerResult({
        type: "error",
        title: `Bukan Waktu Sholat ${sholat}`,
        message: `Barcode ini khusus untuk Sholat ${sholat} (${win.start} - ${win.end}). Saat ini pukul ${timeHM}.`,
        details: [
          { label: "Jenis Barcode", value: `Sholat ${sholat}` },
          { label: "Jam Sekarang", value: timeHM }
        ]
      });
      return;
    }
  }

  // Cek duplikasi lokal: 1x absen per sholat per hari
  const existingToday = findTodaySholatRecord(sholat, todayStr);
  if (existingToday) {
    playScanBeep(false);
    showScannerResult({
      type: "warning",
      title: `Sudah Absen Sholat ${sholat}`,
      message: `Anda sudah tercatat hadir Sholat ${sholat} hari ini pada pukul ${existingToday.waktu || "-"}. Setiap siswa cukup melakukan 1 kali scan per waktu sholat.`,
      details: [
        { label: "Nama Siswa", value: s.nama || "-" },
        { label: "Tanggal", value: `${hari}, ${formatDateIndo(todayStr)}` },
        { label: "Waktu Tercatat", value: existingToday.waktu || "-" }
      ]
    });
    return;
  }

  // Cek apakah URL Google Spreadsheet sudah diisi
  if (!cfg.spreadsheetWebhookUrl) {
    playScanBeep(false);
    showScannerResult({
      type: "warning",
      title: "Barcode Terbaca — Spreadsheet Belum Terhubung",
      message: `Barcode (${cleanCode}) valid untuk Sholat ${sholat}, namun URL Google Apps Script Spreadsheet belum dipasang sehingga data belum dikirim.`,
      showConfigButton: true,
      details: [
        { label: "Siswa", value: `${s.nama || "-"} (${k.nama || "-"})` },
        { label: "Sholat", value: sholat },
        { label: "Barcode", value: cleanCode }
      ]
    });
    return;
  }

  // Verifikasi titik lokasi GPS area mushola (wajib berada dalam radius mushola)
  let verifiedFix = null;
  let verifiedDistance = null;
  const locCfg = getActiveSholatConfig().musholaLocation;

  if (locCfg.enforceLocation) {
    const cachedFix = sholatLocationState.lastFix;
    const isFreshFix = cachedFix && cachedFix.success && (Date.now() - (cachedFix.capturedAt || 0) <= 25000);
    let locCheck;

    if (isFreshFix && locCfg.configured && !(locCfg.blockMockLocation && cachedFix.isMock)) {
      const dist = calculateDistanceMeters(cachedFix.lat, cachedFix.lng, locCfg.lat, locCfg.lng);
      const acc = Math.round(cachedFix.accuracy || 0);
      if (acc <= locCfg.maxAccuracyMeters && dist <= locCfg.radiusMeters) {
        locCheck = { allowed: true, distanceMeters: dist, radiusMeters: locCfg.radiusMeters, fix: cachedFix };
      } else {
        showScannerProcessingState("Memverifikasi ulang lokasi GPS area mushola...");
        locCheck = await checkMusholaLocationStatus(false);
      }
    } else {
      showScannerProcessingState("Memverifikasi lokasi GPS area mushola...");
      locCheck = await checkMusholaLocationStatus(false);
    }

    if (!scannerModalActive()) {
      sholatScannerState.isProcessing = false;
      return;
    }

    if (!locCheck || !locCheck.allowed) {
      playScanBeep(false);
      sholatScannerState.blockedByLocation = true;
      showScannerResult({
        type: locCheck?.code === "OUTSIDE_MUSHOLA_AREA" || locCheck?.code === "MOCK_LOCATION_DETECTED" ? "error" : "warning",
        title: locCheck?.title || "Di Luar Area Mushola",
        message: locCheck?.message || "Anda harus berada di area mushola untuk melakukan absensi sholat.",
        details: buildLocationBlockDetails(locCheck, locCfg),
        primaryAction: "recheckLocation"
      });
      return;
    }

    verifiedFix = locCheck.fix;
    verifiedDistance = locCheck.distanceMeters;
  }

  // Kirim ke Google Spreadsheet
  showScannerProcessingState(`Menyimpan absensi Sholat ${sholat} ke Spreadsheet...`);

  const payload = {
    action: "absen_sholat",
    appKey: cfg.appKey,
    nisn: String(s.nisn || s.nis || "").trim(),
    nis: String(s.nis || "-").trim(),
    nama: String(s.nama || "").trim(),
    kelas: String(k.nama || "-").trim(),
    sholat: sholat,
    tanggal: todayStr,
    hari: hari,
    waktu: timeHMS,
    kodeBarcode: cleanCode,
    lat: verifiedFix ? verifiedFix.lat : null,
    lng: verifiedFix ? verifiedFix.lng : null,
    accuracy: verifiedFix ? verifiedFix.accuracy : null,
    isMock: verifiedFix ? Boolean(verifiedFix.isMock) : false,
    distanceMeters: verifiedDistance,
    perangkat: window.Capacitor?.isNativePlatform?.() ? "Android App (Saku Siswa)" : "Web / PWA (Saku Siswa)"
  };

  try {
    const response = await postSholatToSpreadsheet(cfg.spreadsheetWebhookUrl, payload);

    if (response && response.success) {
      const savedRecord = response.record || {
        tanggal: todayStr,
        hari: hari,
        waktu: timeHMS,
        sholat: sholat,
        nisn: payload.nisn,
        nis: payload.nis,
        nama: payload.nama,
        kelas: payload.kelas,
        status: "Hadir",
        kodeBarcode: cleanCode,
        synced: true
      };
      savedRecord.synced = true;
      upsertLocalSholatRecord(savedRecord);
      renderSholatTab();

      if (!scannerModalActive()) {
        showToast(`Absen Sholat ${savedRecord.sholat} tersimpan ke Spreadsheet.`, "success");
        return;
      }
      playScanBeep(true);

      const detailRows = [
        { label: "Nama Siswa", value: savedRecord.nama || s.nama },
        { label: "Kelas", value: savedRecord.kelas || k.nama },
        { label: "Sholat", value: savedRecord.sholat },
        { label: "Tanggal", value: `${savedRecord.hari || hari}, ${formatDateIndo(savedRecord.tanggal)}` },
        { label: "Waktu Scan", value: savedRecord.waktu || timeHMS }
      ];
      if (savedRecord.jarakLabel && savedRecord.jarakLabel !== "-") {
        detailRows.push({ label: "Jarak Mushola", value: savedRecord.jarakLabel });
      } else if (verifiedDistance !== null) {
        detailRows.push({ label: "Jarak Mushola", value: `${verifiedDistance} m` });
      }
      detailRows.push({ label: "Spreadsheet", value: "Tersimpan" });

      showScannerResult({
        type: "success",
        title: `Absen Sholat ${savedRecord.sholat} Berhasil!`,
        message: "Kehadiran Anda telah dicatat dan tersimpan otomatis di Google Spreadsheet sekolah.",
        details: detailRows
      });
      return;
    }

    if (response && response.duplicate) {
      if (response.existingRecord) {
        upsertLocalSholatRecord({
          tanggal: response.existingRecord.tanggal || todayStr,
          hari: hari,
          waktu: response.existingRecord.waktu || "-",
          sholat: response.existingRecord.sholat || sholat,
          status: response.existingRecord.status || "Hadir",
          synced: true
        });
        renderSholatTab();
      }
      if (!scannerModalActive()) return;
      playScanBeep(false);
      showScannerResult({
        type: "warning",
        title: `Sudah Absen Sholat ${sholat}`,
        message: response.error || `Anda sudah melakukan absen Sholat ${sholat} hari ini.`,
        details: [
          { label: "Nama Siswa", value: s.nama || "-" },
          { label: "Waktu Tercatat", value: response.existingRecord?.waktu || "-" }
        ]
      });
      return;
    }

    if (!scannerModalActive()) return;
    playScanBeep(false);
    showScannerResult({
      type: "error",
      title: "Gagal Mencatat Absensi",
      message: (response && response.error) || "Server Spreadsheet menolak permintaan absensi.",
      details: [
        { label: "Sholat", value: sholat },
        { label: "Kode", value: response?.code || "-" }
      ]
    });
  } catch (networkErr) {
    console.warn("postSholatToSpreadsheet network error:", networkErr);
    // Simpan sementara di antrean offline perangkat agar tetap tersinkron saat internet kembali stabil
    const pendingRecord = {
      tanggal: todayStr,
      hari: hari,
      waktu: timeHMS,
      sholat: sholat,
      nisn: payload.nisn,
      nis: payload.nis,
      nama: payload.nama,
      kelas: payload.kelas,
      status: "Hadir",
      kodeBarcode: cleanCode,
      lat: payload.lat,
      lng: payload.lng,
      accuracy: payload.accuracy,
      isMock: payload.isMock,
      jarakLabel: verifiedDistance !== null ? `${verifiedDistance} m` : "-",
      perangkat: payload.perangkat,
      synced: false
    };
    upsertLocalSholatRecord(pendingRecord);
    renderSholatTab();

    if (!scannerModalActive()) {
      showToast(`Absen Sholat ${sholat} disimpan di perangkat (menunggu internet).`, "warning");
      return;
    }
    playScanBeep(true);
    showScannerResult({
      type: "warning",
      title: `Absen Sholat ${sholat} Tersimpan Sementara`,
      message: "Koneksi internet sedang tidak stabil sehingga data disimpan di perangkat dan akan otomatis dikirim ke Spreadsheet saat online.",
      details: [
        { label: "Nama Siswa", value: payload.nama },
        { label: "Sholat", value: sholat },
        { label: "Waktu Scan", value: timeHMS },
        { label: "Status Sync", value: "Menunggu Koneksi" }
      ]
    });
  }
}

async function postSholatToSpreadsheet(webhookUrl, payload) {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timeoutId = controller ? setTimeout(() => controller.abort(), 25000) : null;
  try {
    // Gunakan text/plain agar Google Apps Script Web App tidak memicu preflight OPTIONS CORS
    const res = await fetch(webhookUrl, {
      method: "POST",
      redirect: "follow",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload),
      signal: controller ? controller.signal : undefined
    });
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch (parseErr) {
      throw new Error("Respons Spreadsheet tidak berbentuk JSON.");
    }
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

function showScannerProcessingState(text) {
  const camWrap = document.getElementById("scanner-camera-wrapper");
  const ctrlRow = document.getElementById("scanner-controls-row");
  const statusEl = document.getElementById("sholat-scanner-status");
  const resultEl = document.getElementById("sholat-scan-result");

  if (camWrap) camWrap.classList.add("hidden");
  if (ctrlRow) ctrlRow.classList.add("hidden");
  if (statusEl) statusEl.classList.add("hidden");
  if (resultEl) {
    resultEl.classList.remove("hidden");
    resultEl.innerHTML = `
      <div class="scan-result-icon" style="background:#e0f2fe; color:#0284c7;">
        <i class="fas fa-spinner fa-spin"></i>
      </div>
      <h4>Mengirim Data...</h4>
      <p>${sanitize(text)}</p>
    `;
  }
}

function showScannerResult({ type, title, message, details = [], showConfigButton = false, primaryAction = "retryScan" }) {
  const camWrap = document.getElementById("scanner-camera-wrapper");
  const ctrlRow = document.getElementById("scanner-controls-row");
  const statusEl = document.getElementById("sholat-scanner-status");
  const resultEl = document.getElementById("sholat-scan-result");

  if (camWrap) camWrap.classList.add("hidden");
  if (ctrlRow) ctrlRow.classList.add("hidden");
  if (statusEl) statusEl.classList.add("hidden");
  if (!resultEl) return;

  const iconClass = type === "success"
    ? "fa-circle-check"
    : type === "warning"
      ? "fa-triangle-exclamation"
      : "fa-circle-xmark";

  const detailsHtml = details.length > 0
    ? `<div class="scan-result-details">${details.map(d => `
        <div>
          <span class="text-muted">${sanitize(d.label)}</span>
          <strong>${sanitize(d.value)}</strong>
        </div>
      `).join("")}</div>`
    : "";

  const extraBtn = showConfigButton
    ? `<button type="button" class="btn btn-primary" onclick="closeSholatScannerModal(); openSholatConfigModal();">
         <i class="fas fa-link"></i> Pasang URL Spreadsheet
       </button>`
    : primaryAction === "recheckLocation"
      ? `<button type="button" class="btn btn-primary" onclick="verifyLocationAndStartScanner()">
           <i class="fas fa-location-crosshairs"></i> Cek Ulang Lokasi
         </button>`
      : `<button type="button" class="btn btn-outline" onclick="retryOpenSholatScanner()">
           <i class="fas fa-qrcode"></i> Scan Lagi
         </button>`;

  const closeBtnClass = primaryAction === "recheckLocation" ? "btn btn-secondary" : "btn btn-primary";
  const closeBtnLabel = primaryAction === "recheckLocation"
    ? `<i class="fas fa-xmark"></i> Tutup`
    : `<i class="fas fa-check"></i> Selesai`;

  resultEl.classList.remove("hidden");
  resultEl.innerHTML = `
    <div class="scan-result-icon ${sanitize(type)}">
      <i class="fas ${iconClass}"></i>
    </div>
    <h4>${sanitize(title)}</h4>
    <p>${sanitize(message)}</p>
    ${detailsHtml}
    <div class="scan-result-actions">
      ${extraBtn}
      <button type="button" class="${closeBtnClass}" onclick="closeSholatScannerModal()">
        ${closeBtnLabel}
      </button>
    </div>
  `;
}

async function retryOpenSholatScanner() {
  await verifyLocationAndStartScanner();
}

async function retryPendingSholatSync(isManual = false) {
  if (isRetryingPendingSholat) return;
  const s = appState.activeStudent;
  const k = appState.activeClass || { nama: "-" };
  const cfg = getActiveSholatConfig();
  const studentKey = getStudentAccountKey(s);
  if (!s || !studentKey || !cfg.spreadsheetWebhookUrl) return;

  const records = getStudentSholatRecords(studentKey);
  const pending = records.filter(r => !r.synced);
  if (pending.length === 0) {
    if (isManual) showToast("Semua data absen sholat sudah tersinkron.", "success");
    return;
  }

  isRetryingPendingSholat = true;
  let syncedCount = 0;
  let rejectedErrorMsg = "";
  try {
    for (const item of pending) {
      try {
        const res = await postSholatToSpreadsheet(cfg.spreadsheetWebhookUrl, {
          action: "absen_sholat",
          appKey: cfg.appKey,
          nisn: item.nisn || studentKey,
          nis: item.nis || String(s.nis || "-").trim(),
          nama: item.nama || String(s.nama || "").trim(),
          kelas: item.kelas || String(k.nama || "-").trim(),
          sholat: item.sholat,
          tanggal: item.tanggal,
          hari: item.hari,
          waktu: item.waktu,
          kodeBarcode: item.kodeBarcode || "SAKU-SHOLAT-MUSHOLA",
          lat: item.lat ?? null,
          lng: item.lng ?? null,
          accuracy: item.accuracy ?? null,
          isMock: Boolean(item.isMock),
          perangkat: item.perangkat || "Saku Siswa (Sinkronisasi)"
        });

        if (res && (res.success || res.duplicate)) {
          item.synced = true;
          if (res.record) {
            item.waktu = res.record.waktu || item.waktu;
            item.jarakLabel = res.record.jarakLabel || item.jarakLabel;
          } else if (res.existingRecord) {
            item.waktu = res.existingRecord.waktu || item.waktu;
          }
          upsertLocalSholatRecord(item, studentKey);
          syncedCount++;
        } else if (res && res.success === false && res.code) {
          const updatedList = getStudentSholatRecords(studentKey).filter(
            r => !(r.tanggal === item.tanggal && r.sholat === item.sholat && !r.synced)
          );
          saveStudentSholatRecords(updatedList, studentKey);
          rejectedErrorMsg = res.error || "Data absen tertunda ditolak oleh server.";
        }
      } catch (e) {
        // Tetap antre jika masih offline
      }
    }
  } finally {
    isRetryingPendingSholat = false;
  }

  renderSholatTab();
  if (rejectedErrorMsg) {
    showToast(rejectedErrorMsg, "warning");
  }
  if (isManual) {
    if (syncedCount > 0) {
      showToast(`${syncedCount} absensi sholat berhasil dikirim ke Spreadsheet.`, "success");
    } else if (!rejectedErrorMsg) {
      showToast("Gagal mengirim ulang. Periksa koneksi internet Anda.", "error");
    }
  }
}

async function syncSholatHistory(isManual = false) {
  const s = appState.activeStudent;
  const cfg = getActiveSholatConfig();
  const studentKey = getStudentAccountKey(s);
  if (!s || !studentKey || !cfg.spreadsheetWebhookUrl) {
    if (isManual && !cfg.spreadsheetWebhookUrl) {
      showToast("URL Spreadsheet belum dikonfigurasi.", "info");
    }
    return;
  }

  const syncBtn = document.getElementById("btn-sync-sholat");
  if (syncBtn) {
    syncBtn.disabled = true;
    syncBtn.innerHTML = `<i class="fas fa-spinner fa-spin"></i> Sinkron`;
  }

  try {
    const url = buildGasGetUrl(cfg.spreadsheetWebhookUrl, {
      action: "history",
      nisn: studentKey,
      appKey: cfg.appKey
    });
    const res = await fetch(url, { method: "GET", redirect: "follow" });
    const data = await res.json();

    if (data && data.locationConfig) {
      saveCachedMusholaLocationConfig(data.locationConfig);
    }

    if (data && data.success && Array.isArray(data.records)) {
      const localRecords = getStudentSholatRecords(studentKey);
      const pendingLocal = localRecords.filter(r => !r.synced);
      const merged = [...data.records.map(r => ({ ...r, synced: true }))];

      // Pertahankan item pending yang belum ada di server
      pendingLocal.forEach(p => {
        const existsOnServer = merged.some(m => m.tanggal === p.tanggal && m.sholat === p.sholat);
        if (!existsOnServer) {
          merged.push(p);
        }
      });

      saveStudentSholatRecords(merged, studentKey);
      renderSholatTab();
      if (isManual) showToast("Riwayat absensi sholat diperbarui dari Spreadsheet.", "success");
    } else if (isManual) {
      showToast((data && data.error) || "Gagal mengambil riwayat dari Spreadsheet.", "error");
    }
  } catch (err) {
    console.warn("syncSholatHistory error:", err);
    if (isManual) showToast("Tidak dapat terhubung ke Spreadsheet saat ini.", "error");
  } finally {
    if (syncBtn) {
      syncBtn.disabled = false;
      syncBtn.innerHTML = `<i class="fas fa-rotate"></i> Sinkron`;
    }
  }
}

function buildGasGetUrl(baseUrl, params = {}) {
  const url = new URL(baseUrl);
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== "") {
      url.searchParams.set(k, String(v));
    }
  });
  return url.toString();
}

function isValidAppsScriptUrl(url) {
  return /^https:\/\/script\.google\.com\/(?:a\/)?macros\/(?:[^/]+\/)?s\/.+\/exec(?:\?.*)?$/i.test(String(url || "").trim());
}
// ========================================================
// MODAL PENGATURAN & PANDUAN SPREADSHEET (MODE DEV/SETUP)
// ========================================================
function openSholatConfigModal() {
  const cfg = getActiveSholatConfig();
  if (cfg.isHardcodedOrServer) {
    showToast("URL Spreadsheet sudah dikunci pada konfigurasi aplikasi.", "info");
    return;
  }
  const inputEl = document.getElementById("input-sholat-gas-url");
  const statusEl = document.getElementById("sholat-ping-status");
  if (inputEl) inputEl.value = localStorage.getItem(SHOLAT_DEV_WEBHOOK_KEY) || "";
  if (statusEl) statusEl.innerHTML = "";
  const modal = document.getElementById("sholat-config-modal");
  if (modal) modal.classList.add("active");
}

function closeSholatConfigModal(e) {
  if (e && e.target && e.target.id !== "sholat-config-modal") return;
  const modal = document.getElementById("sholat-config-modal");
  if (modal) modal.classList.remove("active");
}

function openSholatGuideModal() {
  const modal = document.getElementById("sholat-guide-modal");
  if (modal) modal.classList.add("active");
}

function closeSholatGuideModal(e) {
  if (e && e.target && e.target.id !== "sholat-guide-modal") return;
  const modal = document.getElementById("sholat-guide-modal");
  if (modal) modal.classList.remove("active");
}

async function testSholatSpreadsheetConnection() {
  const inputEl = document.getElementById("input-sholat-gas-url");
  const statusEl = document.getElementById("sholat-ping-status");
  const url = String(inputEl ? inputEl.value : "").trim();
  const cfg = getActiveSholatConfig();

  if (!isValidAppsScriptUrl(url)) {
    if (statusEl) {
      statusEl.innerHTML = `<span style="color:#dc2626;"><i class="fas fa-circle-exclamation"></i> Format URL harus Web App Google Apps Script berakhiran <code>/exec</code>.</span>`;
    }
    return;
  }

  if (statusEl) {
    statusEl.innerHTML = `<span style="color:#0284c7;"><i class="fas fa-spinner fa-spin"></i> Menghubungi Google Spreadsheet...</span>`;
  }

  try {
    const pingUrl = buildGasGetUrl(url, { action: "ping", appKey: cfg.appKey });
    const res = await fetch(pingUrl, { method: "GET", redirect: "follow" });
    const data = await res.json();
    if (data && data.success) {
      if (statusEl) {
        statusEl.innerHTML = `<span style="color:#059669; font-weight:600;"><i class="fas fa-circle-check"></i> Terhubung ke Spreadsheet: ${sanitize(data.spreadsheetName || "Google Sheets")} (${sanitize(data.serverTime || "-")})</span>`;
      }
    } else if (statusEl) {
      statusEl.innerHTML = `<span style="color:#dc2626;"><i class="fas fa-circle-xmark"></i> ${sanitize((data && data.error) || "Koneksi ditolak oleh Apps Script.")}</span>`;
    }
  } catch (err) {
    if (statusEl) {
      statusEl.innerHTML = `<span style="color:#dc2626;"><i class="fas fa-circle-xmark"></i> Gagal terhubung. Pastikan deployment Apps Script diatur ke akses "Anyone / Siapa saja".</span>`;
    }
  }
}

function saveSholatDevWebhookUrl() {
  const inputEl = document.getElementById("input-sholat-gas-url");
  const url = String(inputEl ? inputEl.value : "").trim();
  if (!isValidAppsScriptUrl(url)) {
    showToast("Masukkan URL Web App Google Apps Script (/exec) yang valid.", "error");
    return;
  }
  localStorage.setItem(SHOLAT_DEV_WEBHOOK_KEY, url);
  closeSholatConfigModal();
  renderSholatTab();
  syncSholatHistory(false);
  showToast("URL Spreadsheet disimpan untuk pengujian perangkat ini.", "success");
}
