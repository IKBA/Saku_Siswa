/**
 * SAKU SISWA - Client-Side Application
 * Keamanan: 100% READ-ONLY (Tanpa Kredensial Guru, Tanpa Akses Tulis)
 */

// ========================================================
// 1. SUPABASE CONFIGURATION (READ-ONLY)
// ========================================================
const RAW_SUPABASE_URL = "https://kqnnhonopfuhxietkpcp.supabase.co/rest/v1/";
const SUPABASE_URL = RAW_SUPABASE_URL.replace(/\/rest\/v1\/?$/, "").replace(/\/+$/, "");
const SUPABASE_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imtxbm5ob25vcGZ1aHhpZXRrcGNwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTI0NTE2NTMsImV4cCI6MjEwODAyNzY1M30.v_iZAsliZA44HXAA8S0Jqid7sd1GmpRdj_bvQF2fImE";

const supabaseHeaders = {
  "apikey": SUPABASE_KEY,
  "Authorization": `Bearer ${SUPABASE_KEY}`,
  "Content-Type": "application/json"
};

// Storage Keys
const SESSION_KEY = "saku_siswa_active_session";
const CACHE_SCHOOL_DATA_KEY = "saku_siswa_school_data_cache";

// Global In-Memory State
let appState = {
  activeStudent: null,
  activeClass: null,
  schoolData: {
    sekolah: "SMA Negeri 1 Konawe Utara",
    kelas: [],
    siswa: [],
    absensi: [],
    nilai: [],
    jadwal: [],
    agendaBK: [],
    layananBK: [],
    catatanWali: [],
    guruProfile: {}
  },
  isDemo: false
};

// ========================================================
// 2. INITIALIZATION
// ========================================================
document.addEventListener("DOMContentLoaded", async () => {
  initServiceWorker();
  await restoreSavedSession();
  hideLoading();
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
  t.innerHTML = `<i class="fas fa-${type === 'success' ? 'circle-check' : type === 'error' ? 'circle-exclamation' : 'circle-info'}"></i> <span>${message}</span>`;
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
        getReq.onsuccess = () => resolve(getReq.result || null);
        getReq.onerror = () => resolve(null);
      };
      req.onerror = () => resolve(null);
    } catch(err) {
      resolve(null);
    }
  });
}

function saveLocalDbData(data) {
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
        const tx = db.transaction(DB_STORE, "readwrite");
        const store = tx.objectStore(DB_STORE);
        store.put(data, CACHE_SCHOOL_DATA_KEY);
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
// 3. READ-ONLY DATA SYNC DARI SMAN_SAKU SUPABASE
// ========================================================
let isBackgroundSyncRunning = false;

async function checkCloudUpdatesInBackground() {
  if (isBackgroundSyncRunning || appState.isDemo) return;
  isBackgroundSyncRunning = true;
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/saku_guru_databases?email=eq.admin@smansaku.id&select=updated_at`, {
      headers: supabaseHeaders
    });
    if (!res.ok) return;
    const rows = await res.json();
    if (rows && rows[0] && rows[0].updated_at) {
      const cloudUpdated = rows[0].updated_at;
      const currentUpdated = appState.schoolData?.updated_at || "";
      if (cloudUpdated !== currentUpdated) {
        console.log("Cloud master data has updates, syncing in background...");
        await fetchCloudSchoolData(true);
        if (appState.activeStudent) {
          const freshStudent = (appState.schoolData.siswa || []).find(s => s.id === appState.activeStudent.id) || appState.activeStudent;
          appState.activeStudent = freshStudent;
          appState.activeClass = (appState.schoolData.kelas || []).find(k => k.id === freshStudent.kelasId) || appState.activeClass;
          renderAllViews();
        }
      }
    }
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
        appState.schoolData = idbData;
        checkCloudUpdatesInBackground();
        return idbData;
      }
    } catch(e) {
      console.warn("IndexedDB read error:", e);
    }
  }

  // 3. Ambil dari file lokal pre-seed data-cache.json (Sangat Cepat < 50ms)
  if (!forceCloud) {
    try {
      const localRes = await fetch("data-cache.json", { cache: "no-store" });
      if (localRes.ok) {
        const localData = await localRes.json();
        if (localData && Array.isArray(localData.siswa) && localData.siswa.length > 0) {
          appState.schoolData = localData;
          await saveLocalDbData(localData);
          checkCloudUpdatesInBackground();
          return localData;
        }
      }
    } catch(e) {
      console.warn("Local data-cache.json read error:", e);
    }
  }

  // 4. Unduh langsung dari Supabase untuk master admin@smansaku.id
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 45000);

    const res = await fetch(`${SUPABASE_URL}/rest/v1/saku_guru_databases?email=eq.admin@smansaku.id&select=data,updated_at`, {
      headers: supabaseHeaders,
      signal: controller.signal
    });
    clearTimeout(timeoutId);

    if (!res.ok) {
      throw new Error("Gagal menghubungi server database Cloud SMAN Saku");
    }

    const rows = await res.json();
    if (!Array.isArray(rows) || rows.length === 0 || !rows[0].data) {
      throw new Error("Data master sekolah tidak ditemukan di Cloud");
    }

    const adminRow = rows[0];
    const d = adminRow.data;

    const parsedData = {
      sekolah: d.guruProfile?.sekolah || "SMA Negeri 1 Konawe Utara",
      kelas: Array.isArray(d.kelas) ? d.kelas : [],
      siswa: Array.isArray(d.siswa) ? d.siswa : [],
      absensi: Array.isArray(d.absensi) ? d.absensi : [],
      nilai: Array.isArray(d.nilai) ? d.nilai : [],
      jadwal: Array.isArray(d.jadwal) ? d.jadwal : [],
      agendaBK: Array.isArray(d.agendaBK) ? d.agendaBK : [],
      layananBK: Array.isArray(d.layananBK) ? d.layananBK : [],
      catatanWali: Array.isArray(d.catatanWali) ? d.catatanWali : [],
      guruProfile: d.guruProfile || {},
      updated_at: adminRow.updated_at || new Date().toISOString()
    };

    appState.schoolData = parsedData;
    await saveLocalDbData(parsedData);
    return parsedData;
  } catch(e) {
    console.warn("fetchCloudSchoolData direct error:", e);
    const idbData = await getLocalDbData();
    if (idbData && Array.isArray(idbData.siswa) && idbData.siswa.length > 0) {
      appState.schoolData = idbData;
      return idbData;
    }
    return appState.schoolData;
  }
}

// ========================================================
// 4. CREDENTIALS & AUTENTIKASI SISWA (AKUN & SANDI NISN)
// ========================================================
const CREDENTIALS_KEY = "saku_siswa_student_credentials";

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

function setStudentCredential(nisn, newPassword) {
  if (!nisn || !newPassword) return false;
  const map = getStoredCredentialsMap();
  const key = String(nisn).trim();
  map[key] = {
    password: String(newPassword).trim(),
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

function verifyStudentPassword(student, inputPassword) {
  if (!student || !inputPassword) return false;
  const cleanInput = String(inputPassword).trim();
  const cred = getStudentCredential(student.nisn);
  
  if (cred && cred.hasChanged && cred.password) {
    return cred.password === cleanInput;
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

  showLoading("Memeriksa data siswa di database SMAN Saku...");

  // Tarik data sekolah dari database
  let schoolData = await fetchCloudSchoolData();

  if (!schoolData || !Array.isArray(schoolData.siswa) || schoolData.siswa.length === 0) {
    schoolData = getFallbackDemoData();
  }

  hideLoading();

  const cleanNisn = rawNisn.toLowerCase().trim();

  // 1. Cari exact match NISN
  let matchedStudent = schoolData.siswa.find(s => s && s.nisn && String(s.nisn).trim().toLowerCase() === cleanNisn);

  // 2. Cari exact match NIS
  if (!matchedStudent) {
    matchedStudent = schoolData.siswa.find(s => s && s.nis && String(s.nis).trim().toLowerCase() === cleanNisn);
  }

  // 3. Jika input bukan angka, periksa apakah siswa tidak sengaja memasukkan nama lengkap
  if (!matchedStudent) {
    const nameMatch = schoolData.siswa.find(s => s && s.nama && s.nama.trim().toLowerCase() === cleanNisn);
    if (nameMatch) {
      showToast(`Gunakan NISN untuk login. NISN ${nameMatch.nama}: ${nameMatch.nisn || '-'}`, "info");
      if (nisnInputEl) nisnInputEl.value = nameMatch.nisn || "";
      if (pwdInputEl) {
        pwdInputEl.value = "";
        pwdInputEl.focus();
      }
      return;
    }
  }

  if (!matchedStudent) {
    showToast(`Akun dengan NISN "${rawNisn}" tidak ditemukan di database SMAN Saku. Pastikan nomor NISN Anda sudah benar.`, "error");
    return;
  }

  // Verifikasi Password
  const isPasswordValid = verifyStudentPassword(matchedStudent, rawPassword);
  if (!isPasswordValid) {
    showToast("Kata sandi salah! Kata sandi bawaan adalah nomor NISN siswa.", "error");
    if (pwdInputEl) {
      pwdInputEl.focus();
      pwdInputEl.select();
    }
    return;
  }

  // Login berhasil
  const cred = getStudentCredential(matchedStudent.nisn);
  const isDefaultPassword = !cred || !cred.hasChanged;

  loginStudent(matchedStudent, schoolData);

  // Jika masih menggunakan kata sandi bawaan (NISN), munculkan kotak saran ganti password
  if (isDefaultPassword) {
    setTimeout(() => {
      showSuggestChangePasswordModal(matchedStudent);
    }, 450);
  }
}

function loginStudent(student, schoolData) {
  appState.schoolData = schoolData;
  appState.activeStudent = student;
  appState.activeClass = (schoolData.kelas || []).find(k => k.id === student.kelasId) || { id: student.kelasId, nama: "Kelas", tingkat: "-" };
  appState.isDemo = false;

  // Simpan Sesi
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      studentId: student.id,
      nisn: student.nisn || "",
      nis: student.nis || "",
      nama: student.nama || "",
      loginAt: new Date().toISOString()
    }));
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

function handleSuggestPasswordSubmit(e) {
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
  if (!currentStudent || !currentStudent.nisn) {
    showToast("Gagal memperbarui sandi: sesi siswa tidak valid.", "error");
    return;
  }

  setStudentCredential(currentStudent.nisn, newPwd);

  const modal = document.getElementById("suggest-password-modal");
  if (modal) modal.classList.remove("active");

  showToast("Kata sandi berhasil diperbarui! Gunakan kata sandi baru untuk login berikutnya.", "success");
  renderProfileTab();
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

function closeChangePasswordModal(e) {
  const modal = document.getElementById("change-password-modal");
  if (modal) modal.classList.remove("active");
}

function handleChangePasswordSubmit(e) {
  if (e) e.preventDefault();
  const oldPwdEl = document.getElementById("change-old-password");
  const newPwdEl = document.getElementById("change-new-password");
  const confirmPwdEl = document.getElementById("change-confirm-password");

  const oldPwd = (oldPwdEl ? oldPwdEl.value : "").trim();
  const newPwd = (newPwdEl ? newPwdEl.value : "").trim();
  const confirmPwd = (confirmPwdEl ? confirmPwdEl.value : "").trim();

  const currentStudent = appState.activeStudent;
  if (!currentStudent || !currentStudent.nisn) {
    showToast("Sesi siswa tidak valid.", "error");
    return;
  }

  if (!verifyStudentPassword(currentStudent, oldPwd)) {
    showToast("Kata sandi saat ini salah! (Kata sandi bawaan adalah nomor NISN)", "error");
    if (oldPwdEl) { oldPwdEl.focus(); oldPwdEl.select(); }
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

  setStudentCredential(currentStudent.nisn, newPwd);
  closeChangePasswordModal();
  showToast("Kata sandi akun Anda berhasil diperbarui!", "success");
  renderProfileTab();
}

function resetCurrentStudentPassword() {
  const currentStudent = appState.activeStudent;
  if (!currentStudent || !currentStudent.nisn) return;

  if (confirm(`Apakah Anda yakin ingin mengembalikan kata sandi akun ${currentStudent.nama} ke nomor NISN bawaan (${currentStudent.nisn})?`)) {
    resetStudentCredential(currentStudent.nisn);
    showToast("Kata sandi akun telah dikembalikan ke nomor NISN bawaan.", "success");
    renderProfileTab();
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

  showLoading("Memeriksa data siswa di database SMAN Saku...");
  let schoolData = await fetchCloudSchoolData();
  if (!schoolData || !Array.isArray(schoolData.siswa)) {
    schoolData = getFallbackDemoData();
  }
  hideLoading();

  const found = schoolData.siswa.find(s => 
    s && s.nisn && String(s.nisn).trim() === rawNisn &&
    s.nama && s.nama.toLowerCase().trim().includes(rawName)
  );

  if (!found) {
    showToast("Kombinasi NISN dan Nama Siswa tidak cocok di database sekolah.", "error");
    return;
  }

  resetStudentCredential(found.nisn);
  closeResetPasswordModal();
  showToast(`Kata sandi akun ${found.nama} berhasil di-reset ke nomor NISN (${found.nisn}). Silakan masuk.`, "success");

  const loginNisnEl = document.getElementById("input-login-nisn");
  const loginPwdEl = document.getElementById("input-login-password");
  if (loginNisnEl) loginNisnEl.value = found.nisn;
  if (loginPwdEl) loginPwdEl.value = found.nisn;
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
        <div class="student-select-name">${s.nama}</div>
        <div class="student-select-meta">
          <i class="fas fa-chalkboard-user"></i> ${kelasNama} &nbsp;|&nbsp; 
          <i class="fas fa-id-card"></i> NISN: ${s.nisn || '-'}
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
  const modal = document.getElementById("student-select-modal");
  if (modal) modal.classList.remove("active");
}

async function restoreSavedSession() {
  try {
    const rawSession = localStorage.getItem(SESSION_KEY);
    if (rawSession) {
      const sess = JSON.parse(rawSession);
      const schoolData = await fetchCloudSchoolData(false);
      if (sess && sess.studentId && schoolData && Array.isArray(schoolData.siswa)) {
        const student = schoolData.siswa.find(s => s.id === sess.studentId || (sess.nisn && s.nisn === sess.nisn));
        if (student) {
          loginStudent(student, schoolData);
          syncDataLive(false);
          return;
        }
      }
    }
  } catch(e) {
    console.warn("restoreSavedSession err:", e);
  }

  // Jika belum ada sesi, pastikan tetap di Login View
  document.getElementById("login-view").classList.add("active");
  document.getElementById("main-view").classList.remove("active");
}

function logoutStudent() {
  if (confirm("Apakah Anda yakin ingin keluar dari portal siswa?")) {
    localStorage.removeItem(SESSION_KEY);
    appState.activeStudent = null;
    appState.activeClass = null;

    document.getElementById("main-view").classList.remove("active");
    document.getElementById("login-view").classList.add("active");
    
    const nisnEl = document.getElementById("input-login-nisn") || document.getElementById("input-nisn");
    const pwdEl = document.getElementById("input-login-password");
    if (nisnEl) nisnEl.value = "";
    if (pwdEl) pwdEl.value = "";
    
    showToast("Anda telah keluar dari aplikasi.", "info");
  }
}

// Sinkronisasi Live dari Cloud
async function syncDataLive(isManual = false) {
  if (appState.isDemo) {
    showToast("Mode Demo tidak tersambung ke Cloud.", "info");
    return;
  }

  const btnSync = document.getElementById("btn-sync-live");
  if (btnSync) btnSync.classList.add("fa-spin");

  if (isManual) showLoading("Memperbarui data terbaru dari Cloud SMAN Saku...");

  const freshData = await fetchCloudSchoolData(true);

  if (btnSync) btnSync.classList.remove("fa-spin");
  if (isManual) hideLoading();

  if (freshData && appState.activeStudent) {
    appState.schoolData = freshData;
    const updatedStudent = (freshData.siswa || []).find(s => s.id === appState.activeStudent.id) || appState.activeStudent;
    appState.activeStudent = updatedStudent;
    appState.activeClass = (freshData.kelas || []).find(k => k.id === updatedStudent.kelasId) || appState.activeClass;

    renderAllViews();
    if (isManual) showToast("Data berhasil diperbarui dari Cloud SMAN Saku!", "success");
  } else if (isManual) {
    showToast("Tidak dapat terhubung ke Cloud. Menampilkan data lokal terakhir.", "error");
  }
}

// ========================================================
// 5. VIEW RENDERING
// ========================================================
function enterMainView() {
  document.getElementById("login-view").classList.remove("active");
  document.getElementById("main-view").classList.add("active");

  renderAllViews();
}

function renderAllViews() {
  const s = appState.activeStudent;
  const k = appState.activeClass || { nama: "-" };
  const sch = appState.schoolData.sekolah || "SMA Negeri 1 Konawe Utara";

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
  document.getElementById("card-wali-name").textContent = k.waliKelasNama || k.waliKelasEmail || "Wali Kelas";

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
        <i class="fas fa-clock"></i> Jam Ke-${j.jamKe || '1'}
      </div>
      <div>
        <div class="schedule-subject">${j.mapel || 'Pelajaran'}</div>
        <div class="schedule-teacher">${j.guruNama || 'Guru Pengampu'}</div>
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
            <td><b>${formatDateIndo(a.tanggal)}</b></td>
            <td>${a.mapel || 'Presensi Harian / Piket'}</td>
            <td><span class="status-badge status-${displayStatus}">${displayStatus}</span></td>
            <td><small class="text-muted">${a.keterangan || '-'}</small></td>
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
      <div class="grade-card" onclick="openGradeModal('${escapeHtml(mapel)}')">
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

function closeGradeModal() {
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
                  <div style="font-weight: 600; font-size: 0.88rem;">${j.mapel || 'Pelajaran'}</div>
                  <div style="font-size: 0.75rem; color: #64748b;">${j.guruNama || 'Guru Pengampu'}</div>
                </div>
                <div style="font-weight: 700; font-size: 0.78rem; color: var(--primary);">
                  Jam ${j.jamKe || '1'}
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
  const sch = appState.schoolData.sekolah || "SMA Negeri 1 Konawe Utara";

  document.getElementById("prof-nama").textContent = s.nama || "-";
  document.getElementById("prof-nisn").textContent = s.nisn || "-";
  document.getElementById("prof-nis").textContent = s.nis || "-";
  document.getElementById("prof-kelas").textContent = k.nama || "-";
  document.getElementById("prof-jk").textContent = s.jenisKelamin === "L" ? "Laki-laki" : s.jenisKelamin === "P" ? "Perempuan" : (s.jenisKelamin || "-");
  document.getElementById("prof-hp").textContent = s.noHp || "-";

  // Status Keamanan & Kata Sandi Siswa
  const creds = getStudentCredential(s.nisn);
  const statusEl = document.getElementById("prof-pwd-status");
  const updatedEl = document.getElementById("prof-pwd-updated");
  const resetBtn = document.getElementById("btn-reset-default-pwd");

  if (statusEl) {
    if (creds && creds.hasChanged) {
      statusEl.innerHTML = '<span class="badge-pwd-custom"><i class="fas fa-circle-check"></i> Sandi Kustom Aktif (Aman)</span>';
      if (updatedEl) {
        const d = new Date(creds.updatedAt);
        updatedEl.textContent = isNaN(d.getTime()) ? "Telah diperbarui" : d.toLocaleDateString("id-ID", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });
      }
      if (resetBtn) resetBtn.style.display = "block";
    } else {
      statusEl.innerHTML = '<span class="badge-pwd-default"><i class="fas fa-triangle-exclamation"></i> Bawaan (NISN) - Disarankan Ganti</span>';
      if (updatedEl) updatedEl.textContent = "Belum pernah diubah";
      if (resetBtn) resetBtn.style.display = "none";
    }
  }

  document.getElementById("prof-wali").textContent = k.waliKelasNama || k.waliKelasEmail || "Wali Kelas";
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
    const statusClass = (l.status === "Selesai") ? "bk-badge-selesai" : "bk-badge-proses";
    return `
      <div class="bk-item-card layanan">
        <div class="bk-item-header">
          <div>
            <div class="bk-item-title">${escapeHtml(l.jenisLayanan || 'Konseling')} (${escapeHtml(l.bidang || 'Pribadi')})</div>
            <small style="color:var(--text-muted); font-size:0.75rem;"><i class="fas fa-user-tag"></i> Sumber: ${escapeHtml(l.sumber || 'Guru BK')}</small>
          </div>
          <span class="bk-item-badge ${statusClass}">${escapeHtml(l.status || 'Dalam Proses')}</span>
        </div>
        <div class="bk-item-body">
          <p style="margin-bottom:6px;"><strong>Permasalahan / Gejala:</strong> ${escapeHtml(l.gejala || '-')}</p>
          <p style="margin-bottom:6px;"><strong>Uraian Pembahasan:</strong> ${escapeHtml(l.uraian || '-')}</p>
          <p style="margin-bottom:0;"><strong>Tindak Lanjut:</strong> ${escapeHtml(l.tindakLanjut || '-')}</p>
        </div>
        <div class="bk-item-footer">
          <div class="bk-item-meta">
            <span><i class="fas fa-calendar-day text-success"></i> ${formatDateIndo(l.tanggal)}</span>
            <span><i class="fas fa-clock text-success"></i> ${escapeHtml(l.waktu || '-')}</span>
            <span><i class="fas fa-triangle-exclamation"></i> Urgensi: ${escapeHtml(l.urgensi || 'Biasa')}</span>
          </div>
        </div>
      </div>
    `;
  }).join("");
}

// Hubungi Kontak Sekolah / Wali
function contactSchoolWhatsApp() {
  const s = appState.activeStudent;
  const k = appState.activeClass || {};
  const msg = encodeURIComponent(`Halo Bapak/Ibu Wali Kelas, saya ingin berkonsultasi mengenai perkembangan akademik anak saya:\nNama: ${s.nama}\nNISN: ${s.nisn}\nKelas: ${k.nama || '-'}`);
  
  // Buka WhatsApp
  window.open(`https://wa.me/?text=${msg}`, '_blank');
}

// Cetak Laporan Belajar / Simpan PDF
function printStudentReport() {
  window.print();
}

// Tab Switching
function switchTab(tabId) {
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

  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// Help Modal
function openHelpModal() {
  document.getElementById("help-modal").classList.add("active");
}

function closeHelpModal() {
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
// 6. DEMO MODE (JIKA SEDANG OFFLINE ATAU INGIN COBA)
// ========================================================
function startDemoMode() {
  const demoData = getFallbackDemoData();
  appState.schoolData = demoData;
  appState.activeStudent = demoData.siswa[0];
  appState.activeClass = demoData.kelas[0];
  appState.isDemo = true;

  showToast("Masuk dalam Mode Demo (Data Simulasi).", "info");
  enterMainView();
}

function getFallbackDemoData() {
  return {
    sekolah: "SMA Negeri 1 Konawe Utara",
    kelas: [
      { id: "k-1", nama: "X MIPA 1", tingkat: "10", waliKelasNama: "Dra. Hj. Nurhidayah, M.Pd." },
      { id: "k-2", nama: "XI IPS 2", tingkat: "11", waliKelasNama: "Bambang Sudarsono, S.Pd." }
    ],
    siswa: [
      { id: "s-101", nama: "Ahmad Rizky Pratama", nisn: "0071234567", nis: "24101", kelasId: "k-1", jenisKelamin: "L", noHp: "081234567890", noHpOrtu: "081298765432" },
      { id: "s-102", nama: "Siti Rahmawati", nisn: "0077654321", nis: "24102", kelasId: "k-1", jenisKelamin: "P", noHp: "081345678901", noHpOrtu: "081387654321" }
    ],
    absensi: [
      { id: "a-1", siswaId: "s-101", tanggal: "2026-10-27", status: "Hadir", mapel: "Matematika", keterangan: "Tepat waktu" },
      { id: "a-2", siswaId: "s-101", tanggal: "2026-10-28", status: "Hadir", mapel: "Bahasa Indonesia", keterangan: "Hadir" },
      { id: "a-3", siswaId: "s-101", tanggal: "2026-10-29", status: "Sakit", mapel: "Fisika", keterangan: "Surat dokter terlampir" },
      { id: "a-4", siswaId: "s-101", tanggal: "2026-10-30", status: "Hadir", mapel: "Kimia", keterangan: "Hadir" },
      { id: "a-5", siswaId: "s-101", tanggal: "2026-10-31", status: "Hadir", mapel: "Biologi", keterangan: "Hadir" }
    ],
    nilai: [
      { id: "n-1", siswaId: "s-101", mapel: "Matematika", jenisNilai: "Tugas 1", nilai: 88, tanggal: "2026-10-15", keterangan: "Trigonometri" },
      { id: "n-2", siswaId: "s-101", mapel: "Matematika", jenisNilai: "Ulangan Harian 1", nilai: 85, tanggal: "2026-10-22", keterangan: "Bab 1" },
      { id: "n-3", siswaId: "s-101", mapel: "Matematika", jenisNilai: "UTS", nilai: 90, tanggal: "2026-10-28", keterangan: "Tengah Semester" },
      { id: "n-4", siswaId: "s-101", mapel: "Bahasa Indonesia", jenisNilai: "Tugas", nilai: 92, tanggal: "2026-10-18", keterangan: "Teks Laporan" },
      { id: "n-5", siswaId: "s-101", mapel: "Fisika", jenisNilai: "Ulangan", nilai: 80, tanggal: "2026-10-20", keterangan: "Dinamika Gerak" },
      { id: "n-6", siswaId: "s-101", mapel: "Kimia", jenisNilai: "Tugas", nilai: 86, tanggal: "2026-10-25", keterangan: "Ikatan Kimia" },
      { id: "n-7", siswaId: "s-101", mapel: "Bahasa Inggris", jenisNilai: "UTS", nilai: 95, tanggal: "2026-10-29", keterangan: "Reading & Writing" }
    ],
    jadwal: [
      { id: "j-1", kelasId: "k-1", hari: "Senin", jamKe: "1-2", mapel: "Upacara & Matematika", guruNama: "Drs. Mulyadi, M.Pd." },
      { id: "j-2", kelasId: "k-1", hari: "Senin", jamKe: "3-4", mapel: "Bahasa Indonesia", guruNama: "Siti Maryam, S.Pd." },
      { id: "j-3", kelasId: "k-1", hari: "Selasa", jamKe: "1-2", mapel: "Fisika", guruNama: "Ahmad Dahlan, S.Pd." },
      { id: "j-4", kelasId: "k-1", hari: "Selasa", jamKe: "3-4", mapel: "Kimia", guruNama: "Nurul Aini, S.Si." },
      { id: "j-5", kelasId: "k-1", hari: "Rabu", jamKe: "1-2", mapel: "Biologi", guruNama: "Endang Susilowati, S.Pd." },
      { id: "j-6", kelasId: "k-1", hari: "Kamis", jamKe: "1-2", mapel: "Bahasa Inggris", guruNama: "Fitri Handayani, M.Pd." },
      { id: "j-7", kelasId: "k-1", hari: "Jumat", jamKe: "1-2", mapel: "Pendidikan Agama", guruNama: "Ust. Abdullah, S.Ag." }
    ],
    agendaBK: [
      { id: "ag-demo-1", siswaId: "s-101", tanggal: "2026-11-04", waktu: "09:30", kegiatan: "Bimbingan Karir & Studi Lanjut Perguruan Tinggi", tempat: "Ruang Bimbingan & Konseling (BK)", status: "Terjadwal", keterangan: "Konsultasi pemilihan jurusan rumpun Sains & Teknologi SNBP/SNBT." }
    ],
    layananBK: [
      { id: "bk-demo-1", siswaId: "s-101", tanggal: "2026-10-15", waktu: "10:00", jenisLayanan: "Bimbingan Kelompok", bidang: "Belajar", gejala: "Peningkatan motivasi dan manajemen waktu menjelang ujian semester.", uraian: "Siswa menunjukkan antusiasme tinggi dan komitmen belajar.", tindakLanjut: "Pemantauan berkala rapor bulanan.", status: "Selesai", urgensi: "Biasa" }
    ],
    catatanWali: [
      { id: "cw-demo-1", siswaId: "s-101", tanggal: "2026-10-10", kategori: "Kedisiplinan & Tata Tertib", kasus: "Terlambat apel pagi", status: "Selesai", tindakLanjut: "Pembinaan lisan oleh wali kelas, siswa berjanji hadir lebih awal." }
    ]
  };
}
