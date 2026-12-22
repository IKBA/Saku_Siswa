// supabase/functions/saku-student-login/index.ts
// Edge Function: Saku Siswa — Autentikasi & Pengambilan Data Siswa
// Hanya mengembalikan data milik siswa yang berhasil login

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json; charset=UTF-8",
};

// Helper: Hash SHA-256 (Deno built-in crypto)
async function sha256(text: string): Promise<string> {
  const encoded = new TextEncoder().encode(text);
  const hashBuffer = await crypto.subtle.digest("SHA-256", encoded);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// Helper: Memastikan nama pendidik yang ditampilkan ke siswa adalah nama resmi, bukan alamat email
function getSafeTeacherName(name: any, fallback: string = "Guru Pengampu"): string {
  if (!name || typeof name !== "string") return fallback;
  const trimmed = name.trim();
  if (trimmed.includes("@") || trimmed === "") return fallback;
  return trimmed;
}

// Helper: Membangun schoolData yang disanitasi dari segala bentuk email guru/wali kelas/admin
function buildSafeSchoolData(
  d: any,
  matchedStudent: any,
  officialSekolah: string,
  updatedAt: string
) {
  const studentId = matchedStudent.id;
  const kelasId = matchedStudent.kelasId;

  const rawKelas = (Array.isArray(d.kelas) ? d.kelas : [])
    .find((k: any) => k.id === kelasId) || { id: kelasId, nama: "Kelas", tingkat: "-" };

  // Prioritaskan nama lengkap wali kelas, buang format email jika ada
  const cleanWaliNama = getSafeTeacherName(rawKelas.waliKelas, "") ||
                        getSafeTeacherName(rawKelas.waliKelasNama, "") ||
                        getSafeTeacherName(rawKelas.namaWali, "") ||
                        "Wali Kelas";

  // [SEC-FIX] Hapus dan buang seluruh properti email wali kelas agar tidak bocor ke siswa via Network DevTools
  const { waliKelasEmail, waliEmail, email, ...safeKelas } = rawKelas;
  const studentKelas = {
    ...safeKelas,
    waliKelas: cleanWaliNama,
    waliKelasNama: cleanWaliNama,
  };

  const studentNilai = (Array.isArray(d.nilai) ? d.nilai : [])
    .filter((n: any) => n.siswaId === studentId)
    .map((n: any) => {
      const { guruEmail, email, ...safeNilai } = n;
      return {
        ...safeNilai,
        guruNama: getSafeTeacherName(safeNilai.guruNama, safeNilai.mapel ? `Guru ${safeNilai.mapel}` : "Guru Pengampu"),
      };
    });

  const studentAbsensi = (Array.isArray(d.absensi) ? d.absensi : [])
    .filter((a: any) => a.siswaId === studentId)
    .map((a: any) => {
      const { guruEmail, email, recordedByEmail, ...safeAbsensi } = a;
      return safeAbsensi;
    });

  const studentJadwal = (Array.isArray(d.jadwal) ? d.jadwal : [])
    .filter((j: any) => j.kelasId === kelasId)
    .map((j: any) => {
      // [SEC-FIX] Hapus email guru mata pelajaran agar tidak terpapar di network devtools siswa
      const { guruEmail, email, ...safeJadwal } = j;
      return {
        ...safeJadwal,
        guruNama: getSafeTeacherName(safeJadwal.guruNama, safeJadwal.mapel ? `Guru ${safeJadwal.mapel}` : "Guru Pengampu"),
      };
    });

  const studentAgendaBK = (Array.isArray(d.agendaBK) ? d.agendaBK : [])
    .filter((a: any) =>
      a.siswaId === studentId ||
      (a.siswaNama && a.siswaNama.toLowerCase() === (matchedStudent.nama || "").toLowerCase())
    )
    .map((a: any) => {
      const { guruEmail, email, ...safeAgenda } = a;
      return safeAgenda;
    });

  const studentLayananBK = (Array.isArray(d.layananBK) ? d.layananBK : [])
    .filter((l: any) =>
      l.siswaId === studentId ||
      (l.siswaNama && l.siswaNama.toLowerCase() === (matchedStudent.nama || "").toLowerCase())
    )
    .map((l: any) => {
      // [SEC-FIX] Asas Kerahasiaan BK: Jangan kirim uraian sesi rahasia & catatan internal konselor ke portal siswa/orang tua
      const { uraian, catatan, guruEmail, email, ...safeData } = l;
      return safeData;
    });

  const studentCatatanWali = (Array.isArray(d.catatanWali) ? d.catatanWali : [])
    .filter((c: any) =>
      c.siswaId === studentId ||
      (c.siswaNama && c.siswaNama.toLowerCase() === (matchedStudent.nama || "").toLowerCase())
    )
    .map((c: any) => {
      const { guruEmail, email, ...safeCatatan } = c;
      return safeCatatan;
    });

  const safeSholatConfig = d.sholatConfig && typeof d.sholatConfig === "object"
    ? {
        webhookUrl: typeof d.sholatConfig.webhookUrl === "string" ? d.sholatConfig.webhookUrl.trim() : "",
        enforceTimeWindow: typeof d.sholatConfig.enforceTimeWindow === "boolean" ? d.sholatConfig.enforceTimeWindow : undefined,
        dzuhurWindow: d.sholatConfig.dzuhurWindow || undefined,
        asharWindow: d.sholatConfig.asharWindow || undefined,
      }
    : null;

  return {
    sekolah: officialSekolah,
    // [SEC-FIX] Hindari menyebarkan d.guruProfile agar data profil admin/guru (email, NIP) tidak terekspos
    guruProfile: {
      sekolah: officialSekolah,
    },
    kelas: [studentKelas],
    siswa: [matchedStudent],
    nilai: studentNilai,
    absensi: studentAbsensi,
    jadwal: studentJadwal,
    agendaBK: studentAgendaBK,
    layananBK: studentLayananBK,
    catatanWali: studentCatatanWali,
    sholatConfig: safeSholatConfig,
    updated_at: updatedAt,
  };
}

serve(async (req: Request) => {
  // Handle CORS preflight
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }

  try {
    // ── Parse body ──────────────────────────────────────────
    const body = await req.json().catch(() => null);
    if (!body || !body.action) {
      return new Response(
        JSON.stringify({ error: "Request tidak valid." }),
        { status: 400, headers: CORS_HEADERS }
      );
    }

    // Gunakan service_role key bawaan Supabase environment
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    const supabase = createClient(supabaseUrl, supabaseServiceKey, {
      auth: { persistSession: false },
    });

    // ── ACTION: login ────────────────────────────────────────
    if (body.action === "login") {
      const { nisn, password } = body;

      if (!nisn || !password) {
        return new Response(
          JSON.stringify({ error: "NISN dan kata sandi wajib diisi." }),
          { status: 400, headers: CORS_HEADERS }
        );
      }

      const cleanNisn = String(nisn).trim().toLowerCase();
      const cleanPassword = String(password).trim();

      // 1. Ambil master data sekolah dari Supabase
      const { data: rows, error: dbError } = await supabase
        .from("saku_guru_databases")
        .select("data, updated_at")
        .eq("email", "admin@smansaku.id")
        .single();

      if (dbError || !rows?.data) {
        return new Response(
          JSON.stringify({ error: "Gagal memuat database sekolah." }),
          { status: 500, headers: CORS_HEADERS }
        );
      }

      const d = rows.data;
      const allSiswa: any[] = Array.isArray(d.siswa) ? d.siswa : [];

      // 2. Cari siswa berdasarkan NISN atau NIS
      const matchedStudent = allSiswa.find((s: any) =>
        (s.nisn && String(s.nisn).trim().toLowerCase() === cleanNisn) ||
        (s.nis && String(s.nis).trim().toLowerCase() === cleanNisn)
      );

      if (!matchedStudent) {
        return new Response(
          JSON.stringify({ error: `Akun NISN/NIS "${nisn}" tidak ditemukan di database sekolah.` }),
          { status: 404, headers: CORS_HEADERS }
        );
      }

      // 3. Verifikasi password
      const realNisn = String(matchedStudent.nisn || matchedStudent.nis || "").trim();
      let isPasswordValid = false;

      // Cek apakah ada credential custom di tabel server
      const { data: credRow } = await supabase
        .from("saku_student_credentials")
        .select("password_hash")
        .eq("nisn", realNisn)
        .maybeSingle();

      if (credRow?.password_hash) {
        // Verifikasi hash SHA-256
        const inputHash = await sha256(cleanPassword);
        isPasswordValid = inputHash === credRow.password_hash;
      } else {
        // Default: password = NISN atau NIS
        isPasswordValid =
          cleanPassword === realNisn ||
          (matchedStudent.nis && cleanPassword === String(matchedStudent.nis).trim());
      }

      if (!isPasswordValid) {
        return new Response(
          JSON.stringify({ error: "Kata sandi salah! Kata sandi bawaan adalah nomor NISN siswa." }),
          { status: 401, headers: CORS_HEADERS }
        );
      }

      // 4. Bangun respons — HANYA data milik siswa ini
      // Normalisasi nama sekolah menjadi SMAN 1 Konawe Utara (jika masih SMA Negeri 1 Lasolo dsb.)
      let officialSekolah = d.guruProfile?.sekolah || d.sekolah || "SMAN 1 Konawe Utara";
      if (/lasolo|sma\s+negeri\s+1\s+konawe\s+utara/i.test(officialSekolah)) {
        officialSekolah = "SMAN 1 Konawe Utara";
      }

      // Perbarui row database jika masih tersimpan nama lama agar tersinkronisasi permanen
      if ((d.guruProfile?.sekolah && /lasolo/i.test(d.guruProfile.sekolah)) || (d.sekolah && /lasolo/i.test(d.sekolah))) {
        try {
          if (d.guruProfile) d.guruProfile.sekolah = "SMAN 1 Konawe Utara";
          d.sekolah = "SMAN 1 Konawe Utara";
          await supabase
            .from("saku_guru_databases")
            .update({ data: d, updated_at: new Date().toISOString() })
            .eq("email", "admin@smansaku.id");
        } catch (updateErr) {
          console.warn("Auto-update database sekolah error:", updateErr);
        }
      }

      // Kembalikan HANYA data siswa ini (bukan seluruh sekolah) & disanitasi dari email guru
      const responseData = buildSafeSchoolData(
        d,
        matchedStudent,
        officialSekolah,
        rows.updated_at || new Date().toISOString()
      );

      return new Response(
        JSON.stringify({
          success: true,
          student: matchedStudent,
          schoolData: responseData,
          hasDefaultPassword: !credRow?.password_hash,
        }),
        { status: 200, headers: CORS_HEADERS }
      );
    }

    // ── ACTION: change_password ──────────────────────────────
    if (body.action === "change_password") {
      const { nisn, oldPassword, newPassword } = body;

      if (!nisn || !oldPassword || !newPassword) {
        return new Response(
          JSON.stringify({ error: "Data tidak lengkap." }),
          { status: 400, headers: CORS_HEADERS }
        );
      }

      if (String(newPassword).trim().length < 6) {
        return new Response(
          JSON.stringify({ error: "Kata sandi baru minimal 6 karakter." }),
          { status: 400, headers: CORS_HEADERS }
        );
      }

      const realNisn = String(nisn).trim();
      const cleanOld = String(oldPassword).trim();
      const cleanNew = String(newPassword).trim();

      // Ambil data master untuk validasi siswa
      const { data: masterRows } = await supabase
        .from("saku_guru_databases")
        .select("data")
        .eq("email", "admin@smansaku.id")
        .single();

      const allSiswa2: any[] = masterRows?.data?.siswa || [];
      const cleanKeyLower = realNisn.toLowerCase();
      const student2 = allSiswa2.find((s: any) =>
        (s.nisn && String(s.nisn).trim().toLowerCase() === cleanKeyLower) ||
        (s.nis && String(s.nis).trim().toLowerCase() === cleanKeyLower)
      );

      if (!student2) {
        return new Response(
          JSON.stringify({ error: "Siswa tidak ditemukan." }),
          { status: 404, headers: CORS_HEADERS }
        );
      }

      const credKey2 = String(student2.nisn || student2.nis || "").trim();
      const { data: credRow2 } = await supabase
        .from("saku_student_credentials")
        .select("password_hash")
        .eq("nisn", credKey2)
        .maybeSingle();

      let oldValid = false;
      if (credRow2?.password_hash) {
        const oldHash = await sha256(cleanOld);
        oldValid = oldHash === credRow2.password_hash;
      } else {
        oldValid = (student2.nisn && cleanOld === String(student2.nisn).trim()) ||
          (student2.nis && cleanOld === String(student2.nis).trim());
      }

      if (!oldValid) {
        return new Response(
          JSON.stringify({ error: "Kata sandi lama salah." }),
          { status: 401, headers: CORS_HEADERS }
        );
      }

      // Simpan hash password baru ke tabel server
      const newHash = await sha256(cleanNew);
      await supabase
        .from("saku_student_credentials")
        .upsert(
          { nisn: credKey2, password_hash: newHash },
          { onConflict: "nisn" }
        );

      return new Response(
        JSON.stringify({ success: true, message: "Kata sandi berhasil diperbarui." }),
        { status: 200, headers: CORS_HEADERS }
      );
    }

    // ── ACTION: reset_password ───────────────────────────────
    if (body.action === "reset_password") {
      const { nisn, namaLengkap } = body;

      if (!nisn || !namaLengkap) {
        return new Response(
          JSON.stringify({ error: "NISN dan nama lengkap wajib diisi." }),
          { status: 400, headers: CORS_HEADERS }
        );
      }

      const { data: masterRows } = await supabase
        .from("saku_guru_databases")
        .select("data")
        .eq("email", "admin@smansaku.id")
        .single();

      const allSiswa3: any[] = masterRows?.data?.siswa || [];
      const cleanResetId = String(nisn).trim().toLowerCase();
      // Pencocokan nama LENGKAP secara persis (mendukung NISN atau NIS)
      const found = allSiswa3.find((s: any) =>
        ((s.nisn && String(s.nisn).trim().toLowerCase() === cleanResetId) ||
         (s.nis && String(s.nis).trim().toLowerCase() === cleanResetId)) &&
        (s.nama || "").toLowerCase().trim() === String(namaLengkap).toLowerCase().trim()
      );

      if (!found) {
        return new Response(
          JSON.stringify({ error: "Kombinasi NISN/NIS dan Nama Siswa tidak cocok di database sekolah." }),
          { status: 404, headers: CORS_HEADERS }
        );
      }

      const credKey3 = String(found.nisn || found.nis || "").trim();
      // Hapus credential custom (kembali ke default NISN/NIS)
      await supabase
        .from("saku_student_credentials")
        .delete()
        .eq("nisn", credKey3);

      return new Response(
        JSON.stringify({ success: true, message: `Kata sandi akun ${found.nama} berhasil di-reset ke nomor bawaan (${credKey3}).` }),
        { status: 200, headers: CORS_HEADERS }
      );
    }

    // ── ACTION: sync (Ambil pembaruan nilai & absensi untuk siswa aktif) ──
    if (body.action === "sync") {
      const { nisn, studentId } = body;
      if (!nisn && !studentId) {
        return new Response(
          JSON.stringify({ error: "Sesi tidak valid." }),
          { status: 400, headers: CORS_HEADERS }
        );
      }

      const { data: rows, error: dbError } = await supabase
        .from("saku_guru_databases")
        .select("data, updated_at")
        .eq("email", "admin@smansaku.id")
        .single();

      if (dbError || !rows?.data) {
        return new Response(
          JSON.stringify({ error: "Gagal memuat database sekolah." }),
          { status: 500, headers: CORS_HEADERS }
        );
      }

      const d = rows.data;
      const allSiswa: any[] = Array.isArray(d.siswa) ? d.siswa : [];
      const cleanNisn = nisn ? String(nisn).trim().toLowerCase() : "";

      const matchedStudent = allSiswa.find((s: any) =>
        (studentId && s.id === studentId) ||
        (cleanNisn && (
          (s.nisn && String(s.nisn).trim().toLowerCase() === cleanNisn) ||
          (s.nis && String(s.nis).trim().toLowerCase() === cleanNisn)
        ))
      );

      if (!matchedStudent) {
        return new Response(
          JSON.stringify({ error: "Data siswa tidak ditemukan." }),
          { status: 404, headers: CORS_HEADERS }
        );
      }

      // Normalisasi nama sekolah menjadi SMAN 1 Konawe Utara (jika masih SMA Negeri 1 Lasolo dsb.)
      let officialSekolah = d.guruProfile?.sekolah || d.sekolah || "SMAN 1 Konawe Utara";
      if (/lasolo|sma\s+negeri\s+1\s+konawe\s+utara/i.test(officialSekolah)) {
        officialSekolah = "SMAN 1 Konawe Utara";
      }

      // Perbarui row database jika masih tersimpan nama lama agar tersinkronisasi permanen
      if ((d.guruProfile?.sekolah && /lasolo/i.test(d.guruProfile.sekolah)) || (d.sekolah && /lasolo/i.test(d.sekolah))) {
        try {
          if (d.guruProfile) d.guruProfile.sekolah = "SMAN 1 Konawe Utara";
          d.sekolah = "SMAN 1 Konawe Utara";
          await supabase
            .from("saku_guru_databases")
            .update({ data: d, updated_at: new Date().toISOString() })
            .eq("email", "admin@smansaku.id");
        } catch (updateErr) {
          console.warn("Auto-update database sekolah error:", updateErr);
        }
      }

      const credKeySync = String(matchedStudent.nisn || matchedStudent.nis || "").trim();
      const { data: credRowSync } = credKeySync
        ? await supabase
            .from("saku_student_credentials")
            .select("password_hash")
            .eq("nisn", credKeySync)
            .maybeSingle()
        : { data: null };

      // Kembalikan HANYA data siswa ini & disanitasi dari email guru
      const responseData = buildSafeSchoolData(
        d,
        matchedStudent,
        officialSekolah,
        rows.updated_at || new Date().toISOString()
      );

      return new Response(
        JSON.stringify({
          success: true,
          student: matchedStudent,
          schoolData: responseData,
          hasDefaultPassword: !credRowSync?.password_hash,
        }),
        { status: 200, headers: CORS_HEADERS }
      );
    }

    return new Response(
      JSON.stringify({ error: "Action tidak dikenali." }),
      { status: 400, headers: CORS_HEADERS }
    );

  } catch (err) {
    console.error("Edge Function error:", err);
    return new Response(
      JSON.stringify({ error: "Terjadi kesalahan internal server." }),
      { status: 500, headers: CORS_HEADERS }
    );
  }
});
