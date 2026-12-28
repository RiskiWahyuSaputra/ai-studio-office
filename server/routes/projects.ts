import { Router } from "express";
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { projectDir } from "../editor.ts";
import { ROOT } from "../paths.ts";
import { SUARA, kunciTts, narasi as buatNarasi, suaraBawaan } from "../tts.ts";
import { SUARA_LOKAL, bawaanLokal, narasiLokal, voxcpmTersedia } from "../voxcpm.ts";
import { elevenTersedia } from "../elevenlabs.ts";
import { infoKuota } from "../pemakaian.ts";
import { agyTersedia, pakaiAntigravity, resetRancangan } from "../antigravity.ts";
import { mulaiGambar } from "../gambar.ts";
import { FORMATS, GAYA, type Format, type Gaya, type Karakter, type ProdukAfiliasi } from "../../src/shared/types.ts";
import { deteksiGenderProyek, deteksiGenderTeks, terapkanKarakter } from "../../src/shared/karakter.ts";
import { ekstrakKarakter, komentarTersemat, rangkumPart, rapikanKomentar } from "../agents.ts";
import {
  createLanjutan,
  createProject,
  deleteProject,
  getProject,
  getSettings,
  listProjects,
  updateSettings,
} from "../store.ts";
import { activity, subscribe } from "../events.ts";
import { namaModel } from "../ai.ts";
import { chat, type PesanChat } from "../chat.ts";
import { perbaruiEtalase } from "../etalase.ts";
import { platformStatus } from "./social.ts";
import { kick, lanjut, ulang } from "../pipeline.ts";
import { aturAntrean } from "../jadwal.ts";
import { STAGES } from "../../src/shared/types.ts";
import type { StageId } from "../../src/shared/team.ts";
import { addLog, updateProject } from "../store.ts";

export const projects = Router();

projects.get("/events", (_req, res) => subscribe(res));

projects.get("/state", async (_req, res) => {
  res.json({
    projects: listProjects(),
    settings: getSettings(),
    ai: namaModel(),
    platform: await platformStatus(),
    suara: SUARA,
    suaraLokal: SUARA_LOKAL.filter((v) => !v.eleven || elevenTersedia()),
    voxcpm: voxcpmTersedia(),
    agy: agyTersedia(),
    eleven: elevenTersedia(),
    bawaanLokal: Object.fromEntries(Object.keys(FORMATS).map((f) => [f, bawaanLokal(f as Format, "pria")])),
    bawaanLokalWanita: Object.fromEntries(Object.keys(FORMATS).map((f) => [f, bawaanLokal(f as Format, "wanita")])),
  });
});

projects.get("/kuota", async (_req, res) => {
  res.json(await infoKuota(pakaiAntigravity(), kunciTts()));
});

function rapikanProduk(raw: unknown): ProdukAfiliasi | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const o = raw as Record<string, unknown>;
  const str = (k: string, max: number) => (typeof o[k] === "string" ? o[k].trim().slice(0, max) : "");
  const nama = str("nama", 160);
  const harga = str("harga", 80) || undefined;
  const keunggulan = str("keunggulan", 1000) || undefined;
  const cta = str("cta", 160) || undefined;
  const link = str("link", 500) || undefined;
  const tampilanProduk = o.tampilanProduk === "foto" ? ("foto" as const) : undefined;
  if (!nama && !harga && !keunggulan && !cta && !link) return undefined;
  return { nama, harga, keunggulan, cta, link, tampilanProduk };
}

projects.post("/projects", async (req, res) => {
  const format = req.body?.format as Format;
  if (!(format in FORMATS)) return void res.status(400).json({ error: "Format tidak dikenal" });
  const ide = String(req.body?.ide ?? "").slice(0, 500);
  const gayaBawaan: Gaya = format === "afiliasi" ? "komersial" : "animasi-2d";
  const gaya: Gaya = req.body?.gaya in GAYA ? req.body.gaya : gayaBawaan;
  const rencanaPart = Math.min(5, Math.max(1, Math.floor(Number(req.body?.rencanaPart) || 1)));
  const sumber = (["antigravity", "ilustrasi", "flow"] as const).find((x) => x === req.body?.sumberVisual) ?? "antigravity";
  const durasi = Number(req.body?.durasiTarget);
  const durasiTarget = [90, 120, 180].includes(durasi) ? durasi : undefined;
  const produk = format === "afiliasi" ? rapikanProduk(req.body?.produk) : undefined;
  const p = await createProject(format, ide, gaya, rencanaPart, sumber, durasiTarget, produk);
  activity({ type: "bicara", memberId: "produser", teks: "Proyek baru masuk!" });
  activity({ type: "serah", dari: "produser", ke: "peneliti", label: (ide || produk?.nama || "Cari topik ya").slice(0, 26) });
  setTimeout(kick, 2500);
  res.status(201).json(p);
});

/** Kirim produk afiliasi (yang punya link) ke situs etalase link bio, lalu deploy ke Vercel. */
projects.post("/etalase", async (_req, res) => {
  try {
    res.json(await perbaruiEtalase());
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

/** Chat langsung dengan karyawan/Laiza; boleh menjalankan satu aksi kantor (buat proyek, revisi naskah, dll). */
projects.post("/chat", async (req, res) => {
  const b = req.body ?? {};
  const pesan = String(b.pesan ?? "").trim().slice(0, 1000);
  if (!pesan) return void res.status(400).json({ error: "Pesannya kosong" });
  const riwayat: PesanChat[] = (Array.isArray(b.riwayat) ? b.riwayat : [])
    .filter((r: PesanChat) => (r?.dari === "kamu" || r?.dari === "dia") && typeof r.teks === "string")
    .slice(-12)
    .map((r: PesanChat) => ({ dari: r.dari, teks: r.teks.slice(0, 1000) }));
  try {
    res.json(await chat(String(b.memberId ?? ""), pesan, riwayat, b.proyekAktif ? String(b.proyekAktif) : undefined));
  } catch (e) {
    res.status(503).json({ error: (e as Error).message });
  }
});

/** Buat part berikutnya dari cerita ini. */
projects.post("/projects/:id/lanjutan", async (req, res) => {
  const asal = getProject(req.params.id);
  if (!asal) return void res.status(404).json({ error: "Proyek tidak ditemukan" });
  if (!asal.naskah) return void res.status(400).json({ error: "Part ini belum punya naskah" });
  const partSekarang = asal.seri?.part ?? 1;
  const totalPart = Math.floor(Number(req.body?.totalPart ?? asal.seri?.totalPart ?? partSekarang + 1));
  if (!Number.isFinite(totalPart) || totalPart <= partSekarang || totalPart > 10) {
    return void res.status(400).json({ error: `Total part harus antara ${partSekarang + 1} dan 10` });
  }
  const sudahAda = listProjects().find((x) => x.seri?.sebelumnya.at(-1) === asal.id);
  if (sudahAda) return void res.status(409).json({ error: "Part berikutnya untuk cerita ini sudah dibuat", id: sudahAda.id });
  const p = await createLanjutan(asal, totalPart);
  await updateProject(p.id, (x) => addLog(x, "Ratna", `Lanjutan Part ${x.seri!.part} dari ${totalPart} dibuat dari proyek ${asal.id}`));
  activity({ type: "bicara", memberId: "produser", teks: `Part ${p.seri!.part} dimulai!` });
  activity({ type: "serah", dari: "produser", ke: "penulis", label: `Lanjutan Part ${p.seri!.part}` });
  setTimeout(kick, 2500);
  res.status(201).json(getProject(p.id));
});

projects.post("/projects/:id/lanjut", async (req, res) => {
  try {
    res.json(await lanjut(req.params.id));
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

projects.post("/projects/:id/ulang", async (req, res) => {
  const tahap = req.body?.tahap as StageId;
  if (!STAGES.some((s) => s.id === tahap)) return void res.status(400).json({ error: "Tahap tidak dikenal" });
  try {
    res.json(await ulang(req.params.id, tahap));
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

/** Contoh suara narasi: bacakan adegan pertama dengan suara pilihan. */
/** Kosongkan rancangan Antigravity (video ini saja, atau semua part di proyek induk). */
projects.post("/projects/:id/antigravity/reset", async (req, res) => {
  const p = getProject(req.params.id);
  if (!p) return void res.status(404).json({ error: "Proyek tidak ditemukan" });
  const target = p.video?.agy ? [path.join(ROOT, p.video.agy)] : undefined;
  await resetRancangan(projectDir(p.id), target);
  res.json({ ok: true });
});

/** Putri membuatkan (ulang) komentar tersemat untuk video ini. */
projects.post("/projects/:id/komentar", async (req, res) => {
  const p = getProject(req.params.id);
  if (!p) return void res.status(404).json({ error: "Proyek tidak ditemukan" });
  if (!p.naskah || !p.paket) return void res.status(400).json({ error: "Caption video ini belum dibuat" });
  try {
    const komentar = await komentarTersemat(p);
    res.json(
      await updateProject(p.id, (x) => {
        if (x.paket) x.paket.komentar = komentar;
        addLog(x, "Putri", "Komentar tersemat untuk akun PovQ siap");
      }),
    );
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});

/** Contoh suara tetap (tools/voxcpm/contoh), tanpa memakai kuota layanan suara. */
projects.get("/contoh-suara/:nama", (req, res) => {
  const nama = String(req.params.nama);
  if (!/^[a-z0-9-]+\.mp3$/.test(nama)) return void res.status(404).end();
  res.sendFile(path.join(ROOT, "tools", "voxcpm", "contoh", nama), (e) => e && !res.headersSent && res.status(404).end());
});

projects.post("/projects/:id/suara/contoh", async (req, res) => {
  const p = getProject(req.params.id);
  if (!p) return void res.status(404).json({ error: "Proyek tidak ditemukan" });
  const teks = p.adegan?.[0]?.narasi || p.naskah?.hook;
  if (!teks) return void res.status(400).json({ error: "Belum ada naskah untuk dibacakan" });
  if (getSettings().mesinSuara === "voxcpm" && voxcpmTersedia()) {
    // suara Gemini TTS: putar contoh tetap kalau file contohnya ada, supaya tidak menghabiskan kuota harian
    const pilihId = SUARA_LOKAL.find((v) => v.id === req.body?.suara)?.id ?? p.suaraLokal ?? bawaanLokal(p.format, deteksiGenderProyek(p));
    const gemini = SUARA_LOKAL.find((v) => v.id === pilihId)?.gemini;
    if (gemini) {
      const namaContoh = `gemini-${gemini.suara.toLowerCase()}.mp3`;
      if (existsSync(path.join(ROOT, "tools", "voxcpm", "contoh", namaContoh))) {
        return void res.json({ url: `/api/contoh-suara/${namaContoh}` });
      }
    }
    try {
      const pilih = SUARA_LOKAL.find((v) => v.id === req.body?.suara)?.id ?? p.suaraLokal;
      const h = await narasiLokal({ ...p, suaraLokal: pilih }, [teks]);
      if (h.acuan && (!p.acuanSuara || p.acuanSuara.suara !== h.acuan.suara)) await updateProject(p.id, (x) => void (x.acuanSuara = h.acuan));
      return void res.json({ url: `/media/${p.id}/${h.files[0]}` });
    } catch (e) {
      return void res.status(503).json({ error: (e as Error).message });
    }
  }
  const suara = SUARA.some((v) => v.id === req.body?.suara) ? String(req.body.suara) : (p.suara ?? suaraBawaan(p.format, deteksiGenderProyek(p)));
  try {
    const file = await buatNarasi(projectDir(p.id), teks, suara, p.format, p.modelSuara);
    res.json({ url: `/media/${p.id}/${file}` });
  } catch (e) {
    res.status(503).json({ error: (e as Error).message });
  }
});

/** Gambar otomatis: semua adegan yang belum bergambar, atau gambar ulang satu adegan. */
projects.post("/projects/:id/gambar", (req, res) => {
  const p = getProject(req.params.id);
  if (!p?.adegan?.length) return void res.status(400).json({ error: "Proyek ini belum punya adegan" });
  const no = Number(req.body?.no);
  mulaiGambar(p.id, no ? [no] : undefined);
  res.json({ ok: true });
});

/** Buat lembar karakter dari prompt yang sudah ada (proyek lama). */
projects.post("/projects/:id/karakter/ekstrak", async (req, res) => {
  const p = getProject(req.params.id);
  if (!p?.adegan?.length) return void res.status(400).json({ error: "Proyek ini belum punya adegan" });
  try {
    const karakter = await ekstrakKarakter(p);
    res.json(await updateProject(p.id, (x) => {
      x.karakter = karakter;
      addLog(x, "Bayu", `Membuat lembar karakter: ${karakter.map((k) => k.nama).join(", ")}`);
    }));
  } catch (e) {
    res.status(503).json({ error: (e as Error).message });
  }
});

/** Isi statistik manual (mis. TikTok yang belum lolos audit API). */
projects.post("/projects/:id/statistik", async (req, res) => {
  const b = req.body ?? {};
  const p = getProject(req.params.id);
  if (!p) return void res.status(404).json({ error: "Proyek tidak ditemukan" });
  if (!["youtube", "tiktok", "instagram", "facebook"].includes(b.platform)) return void res.status(400).json({ error: "Platform tidak dikenal" });
  const n = (v: unknown) => Math.max(0, Math.floor(Number(v) || 0));
  const hasil = await updateProject(p.id, (x) => {
    x.statistik = x.statistik.filter((s) => s.platform !== b.platform);
    x.statistik.push({ platform: b.platform, views: n(b.views), likes: n(b.likes), komentar: n(b.komentar), diambil: new Date().toISOString() });
    addLog(x, "Kamu", `Mengisi statistik ${b.platform} manual`);
  });
  res.json(hasil);
});

/** Simpan suntinganmu pada hasil kerja karyawan. */
projects.patch("/projects/:id", async (req, res) => {
  const b = req.body ?? {};
  const p = getProject(req.params.id);
  if (!p) return void res.status(404).json({ error: "Proyek tidak ditemukan" });
  const hasil = await updateProject(p.id, (x) => {
    if (b.gaya in GAYA) x.gaya = b.gaya;
    if (b.produk && x.format === "afiliasi") {
      const baru = rapikanProduk(b.produk);
      x.produk = { ...(baru ?? { nama: "" }), foto: x.produk?.foto, nomor: x.produk?.nomor };
      if (baru?.nama && !x.ide) x.ide = baru.nama;
    }
    if (typeof b.suara === "string" && SUARA.some((v) => v.id === b.suara)) x.suara = b.suara;
    if (typeof b.suaraLokal === "string" && SUARA_LOKAL.some((v) => v.id === b.suaraLokal)) x.suaraLokal = b.suaraLokal;
    if (b.naskah && x.naskah) {
      if (Array.isArray(b.naskah.part) && x.naskah.part) {
        const part = x.naskah.part.map((lama, i) => ({ ...lama, ...pickStr(b.naskah.part[i] ?? {}, ["hook", "narasi", "cta"]) }));
        x.naskah = rangkumPart(typeof b.naskah.judulKerja === "string" ? b.naskah.judulKerja : x.naskah.judulKerja, part);
      } else {
        x.naskah = { ...x.naskah, ...pickStr(b.naskah, ["judulKerja", "hook", "narasi", "cta"]) };
      }
    }
    if (Array.isArray(b.adegan) && x.adegan) {
      for (const a of b.adegan) {
        const t = x.adegan.find((y) => y.no === a.no);
        if (t) {
          const lama = t.prompt;
          Object.assign(t, pickStr(a, ["visual", "narasi", "prompt"]));
          if (typeof a.pakaiProduk === "boolean" && x.format === "afiliasi") t.pakaiProduk = a.pakaiProduk;
          // prompt yang kamu sunting sendiri tidak ditimpa lagi oleh lembar karakter
          if (t.prompt !== lama) t.promptMentah = undefined;
        }
      }
    }
    if (Array.isArray(b.karakter)) {
      const genderLama = deteksiGenderProyek(x);
      x.karakter = b.karakter
        .filter((k: unknown) => typeof (k as Karakter)?.nama === "string" && typeof (k as Karakter)?.deskripsi === "string")
        .slice(0, 5)
        .map((k: Karakter) => {
          const nama = k.nama.trim().slice(0, 40);
          const deskripsi = k.deskripsi.trim().slice(0, 1500);
          const gender = k.gender === "pria" || k.gender === "wanita" ? k.gender : (deteksiGenderTeks(`${deskripsi} ${nama}`) ?? undefined);
          return { nama, gender, deskripsi };
        });
      if (x.adegan) x.adegan = terapkanKarakter(x.adegan, x.karakter!);
      const genderBaru = deteksiGenderProyek(x);
      if (genderBaru && genderBaru !== genderLama && !b.suara && !b.suaraLokal) {
        x.suaraLokal = bawaanLokal(x.format, genderBaru);
        x.suara = suaraBawaan(x.format, genderBaru);
        addLog(x, "Nanda", `Suara narasi otomatis disesuaikan ke ${genderBaru === "wanita" ? "wanita" : "pria"}`);
      }
    }
    if (b.paket && x.paket) {
      if (b.paket.youtube) {
        Object.assign(x.paket.youtube, pickStr(b.paket.youtube, ["judul", "deskripsi"]));
        if (Array.isArray(b.paket.youtube.tags)) x.paket.youtube.tags = b.paket.youtube.tags.map(String).slice(0, 30);
      }
      if (b.paket.tiktok) Object.assign(x.paket.tiktok, pickStr(b.paket.tiktok, ["caption"]));
      if (b.paket.instagram) Object.assign(x.paket.instagram, pickStr(b.paket.instagram, ["caption"]));
      if (b.paket.komentar !== undefined) x.paket.komentar = rapikanKomentar(b.paket.komentar);
    }
    addLog(x, "Kamu", "Menyunting hasil kerja");
  });
  res.json(hasil);
});

projects.get("/projects/:id", (req, res) => {
  const p = getProject(req.params.id);
  if (!p) return void res.status(404).json({ error: "Proyek tidak ditemukan" });
  res.json(p);
});

projects.delete("/projects/:id", async (req, res) => {
  await deleteProject(req.params.id);
  await fs.rm(projectDir(req.params.id), { recursive: true, force: true });
  res.status(204).end();
});

projects.post("/projects/:id/antrean", async (req, res) => {
  const aksi = req.body?.aksi;
  if (!["masuk", "keluar", "duluan"].includes(aksi)) return void res.status(400).json({ error: "Aksi antrean tidak dikenal" });
  try {
    res.json(await aturAntrean(req.params.id, aksi));
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

projects.patch("/settings", async (req, res) => {
  const b = req.body ?? {};
  const patch: Record<string, unknown> = {};
  for (const k of ["kreditBulanan", "kreditTerpakai", "biayaFast", "biayaQuality", "durasiKlip"]) {
    if (k in b) {
      const n = Number(b[k]);
      if (!Number.isFinite(n) || n < 0) return void res.status(400).json({ error: `${k} harus angka >= 0` });
      patch[k] = n;
    }
  }
  if (b.modeRender === "fast" || b.modeRender === "quality") patch.modeRender = b.modeRender;
  if (typeof b.otomatis === "boolean") patch.otomatis = b.otomatis;
  if (typeof b.subtitle === "boolean") patch.subtitle = b.subtitle;
  if (typeof b.narasiTts === "boolean") patch.narasiTts = b.narasiTts;
  if (typeof b.efekSuara === "boolean") patch.efekSuara = b.efekSuara;
  if (b.mesinVideo === "template" || b.mesinVideo === "antigravity") patch.mesinVideo = b.mesinVideo;
  if (typeof b.watermark === "string") patch.watermark = b.watermark.replace(/\s+/g, " ").trim().slice(0, 30);
  if (b.jadwal && typeof b.jadwal === "object") {
    const j = b.jadwal;
    const lama = getSettings().jadwal;
    const tiap = Number(j.tiapHari);
    patch.jadwal = {
      ...lama,
      aktif: typeof j.aktif === "boolean" ? j.aktif : lama.aktif,
      tiapHari: Number.isInteger(tiap) && tiap >= 1 && tiap <= 14 ? tiap : lama.tiapHari,
      jam: typeof j.jam === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(j.jam) ? j.jam : lama.jam,
      platform: Array.isArray(j.platform) ? j.platform.filter((k: string) => ["youtube", "tiktok", "instagram", "facebook"].includes(k)) : lama.platform,
    };
  }
  if (b.mesinSuara === "voxcpm" || b.mesinSuara === "gemini") patch.mesinSuara = b.mesinSuara;
  if (b.mesinGambar === "otomatis" || b.mesinGambar === "manual") patch.mesinGambar = b.mesinGambar;
  if ("volumeKlip" in b) {
    const v = Number(b.volumeKlip);
    if (!Number.isFinite(v) || v < 0 || v > 1) return void res.status(400).json({ error: "volumeKlip harus 0 sampai 1" });
    patch.volumeKlip = v;
  }
  res.json(await updateSettings(patch));
});

function pickStr(o: Record<string, unknown>, keys: string[]) {
  const out: Record<string, string> = {};
  for (const k of keys) if (typeof o?.[k] === "string") out[k] = (o[k] as string).slice(0, 5000);
  return out;
}
