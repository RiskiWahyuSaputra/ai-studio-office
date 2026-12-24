import { Router } from "express";
import multer from "multer";
import fs from "node:fs";
import path from "node:path";
import { projectDir, probe } from "../editor.ts";
import { bongkarZip, cocokkanDenganAi, pasangkan, type Kandidat } from "../pasangkan.ts";
import { kick } from "../pipeline.ts";
import { pasangFotoProduk } from "../stages.ts";
import { addLog, getProject, getSettings, updateProject, updateSettings } from "../store.ts";

export const media = Router();

const upload = multer({
  storage: multer.diskStorage({
    destination(req, _file, cb) {
      const dir = projectDir(String(req.params.id));
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename(req, file, cb) {
      const ext = (path.extname(file.originalname) || ".mp4").toLowerCase().replace(/[^.a-z0-9]/g, "");
      const nama = req.params.no ? `klip-${req.params.no}` : "video-unggahan";
      cb(null, `${nama}-${Date.now()}${ext}`);
    },
  }),
  limits: { fileSize: 1024 * 1024 * 1024 },
  fileFilter(_req, file, cb) {
    cb(null, file.mimetype.startsWith("video/") || file.mimetype.startsWith("image/"));
  },
});

const hapusFile = (id: string, file?: string) => {
  if (file) fs.rm(path.join(projectDir(id), path.basename(file)), { force: true }, () => {});
};

/** Unggah klip hasil render Flow untuk satu adegan. */
media.post("/projects/:id/klip/:no", upload.single("file"), async (req, res) => {
  const p = getProject(String(req.params.id));
  const no = Number(req.params.no);
  if (!req.file) return void res.status(400).json({ error: "File harus berupa video atau gambar" });
  const a = p?.adegan?.find((x) => x.no === no);
  if (!p || !a) {
    hapusFile(String(req.params.id), req.file.filename);
    return void res.status(404).json({ error: "Adegan tidak ditemukan" });
  }
  const lama = a.klip;
  const hasil = await updateProject(p.id, (x) => {
    x.adegan!.find((y) => y.no === no)!.klip = req.file!.filename;
    addLog(x, "Kamu", `Mengunggah klip adegan ${no}`);
  });
  if (lama && !p.produk?.foto?.includes(lama)) hapusFile(p.id, lama);
  res.json(hasil);
});

/** Unggah foto/video produk asli untuk proyek afiliasi agar AI tidak halusinasi wujud produk. */
const uploadProduk = multer({
  storage: multer.diskStorage({
    destination(req, _file, cb) {
      const dir = projectDir(String(req.params.id));
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename(_req, file, cb) {
      const ext = (path.extname(file.originalname) || ".jpg").toLowerCase().replace(/[^.a-z0-9]/g, "");
      cb(null, `produk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}${ext}`);
    },
  }),
  limits: { fileSize: 512 * 1024 * 1024, files: 12 },
  fileFilter(_req, file, cb) {
    cb(null, file.mimetype.startsWith("image/") || file.mimetype.startsWith("video/"));
  },
});

media.post("/projects/:id/produk", uploadProduk.array("files", 12), async (req, res) => {
  const p = getProject(String(req.params.id));
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (!p) {
    files.forEach((f) => hapusFile(String(req.params.id), f.filename));
    return void res.status(404).json({ error: "Proyek tidak ditemukan" });
  }
  if (!files.length) return void res.status(400).json({ error: "Pilih minimal satu file foto atau video produk" });
  let dipasang = 0;
  const hasil = await updateProject(p.id, (x) => {
    x.produk ??= { nama: x.ide || "" };
    x.produk.foto = [...(x.produk.foto ?? []), ...files.map((f) => f.filename)].slice(0, 12);
    dipasang = pasangFotoProduk(x);
    addLog(
      x,
      "Kamu",
      `Mengunggah ${files.length} aset produk asli${dipasang ? ` (otomatis terpasang ke ${dipasang} adegan produk)` : ""}`,
    );
  });
  res.json(hasil);
});

media.delete("/projects/:id/produk/:file", async (req, res) => {
  const p = getProject(String(req.params.id));
  const file = path.basename(String(req.params.file));
  if (!p) return void res.status(404).json({ error: "Proyek tidak ditemukan" });
  if (!p.produk?.foto?.includes(file)) return void res.status(404).json({ error: "Foto produk tidak ditemukan" });
  // tahap yang sedang jalan masih memakai foto ini; menghapusnya sekarang membuat tahap itu gagal
  if (p.status === "jalan") return void res.status(400).json({ error: "Tunggu tahap yang sedang jalan selesai, baru hapus foto produk" });
  const hasil = await updateProject(p.id, (x) => {
    if (x.produk?.foto) x.produk.foto = x.produk.foto.filter((f) => f !== file);
    let kosong = 0;
    for (const a of x.adegan ?? []) if (a.klip === file) { a.klip = undefined; kosong++; }
    // adegan produk yang kehilangan foto langsung diisi foto produk lain yang masih ada
    const diisi = kosong ? pasangFotoProduk(x) : 0;
    addLog(x, "Kamu", `Menghapus aset produk ${file}${diisi ? ` (${diisi} adegan dipindah ke foto produk lain)` : ""}`);
  });
  hapusFile(p.id, file);
  res.json(hasil);
});

/** Pasang foto produk asli ke satu adegan tertentu, atau distribusikan ulang ke semua adegan produk. */
media.post("/projects/:id/produk/pakai", async (req, res) => {
  const p = getProject(String(req.params.id));
  if (!p) return void res.status(404).json({ error: "Proyek tidak ditemukan" });
  if (!p.adegan?.length) return void res.status(400).json({ error: "Proyek ini belum punya adegan" });
  const no = Number(req.body?.no);
  const file = typeof req.body?.file === "string" ? path.basename(req.body.file) : "";
  if (no) {
    const a = p.adegan.find((x) => x.no === no);
    if (!a) return void res.status(404).json({ error: "Adegan tidak ditemukan" });
    if (file && !p.produk?.foto?.includes(file)) return void res.status(400).json({ error: "Aset produk tidak ditemukan di proyek ini" });
    const lama = a.klip;
    const hasil = await updateProject(p.id, (x) => {
      const target = x.adegan!.find((y) => y.no === no)!;
      target.klip = file || undefined;
      if (file && x.format === "afiliasi") target.pakaiProduk = true;
      addLog(x, "Kamu", file ? `Memasang aset produk asli ke adegan ${no}` : `Melepas media adegan ${no}`);
    });
    if (lama && lama !== file && !p.produk?.foto?.includes(lama)) hapusFile(p.id, lama);
    return void res.json(hasil);
  }
  if (!p.produk?.foto?.length) return void res.status(400).json({ error: "Unggah minimal 1 foto/video produk dulu" });
  let dipasang = 0;
  const hasil = await updateProject(p.id, (x) => {
    dipasang = pasangFotoProduk(x, true);
    addLog(x, "Kamu", `Memasang ulang aset produk asli ke ${dipasang} adegan produk`);
  });
  res.json(hasil);
});

/** Lewati Nanda: unggah video final yang sudah kamu edit sendiri. */
media.post("/projects/:id/video", upload.single("file"), async (req, res) => {
  const p = getProject(String(req.params.id));
  if (!req.file) return void res.status(400).json({ error: "File harus berupa video" });
  if (!p) return void res.status(404).json({ error: "Proyek tidak ditemukan" });
  if (p.status === "jalan") return void res.status(400).json({ error: "Tunggu tahap yang sedang jalan selesai" });
  let durasi = 0;
  try {
    durasi = (await probe(req.file.path)).durasi;
  } catch {
    hapusFile(p.id, req.file.filename);
    return void res.status(400).json({ error: "Video tidak bisa dibaca" });
  }
  if (p.kredit && !p.kredit.dicatat) {
    await updateSettings({ kreditTerpakai: getSettings().kreditTerpakai + p.kredit.total });
  }
  const lama = p.video?.file;
  const hasil = await updateProject(p.id, (x) => {
    x.video = { file: req.file!.filename, durasi, subtitle: "", dibuat: new Date().toISOString() };
    if (x.kredit) x.kredit.dicatat = true;
    if (["riset", "naskah", "storyboard", "render", "edit"].includes(x.tahap)) {
      x.tahap = "paket";
      x.status = "antre";
    }
    addLog(x, "Kamu", "Mengunggah video final sendiri");
  });
  if (lama && lama !== "final.mp4") hapusFile(p.id, lama);
  kick();
  res.json(hasil);
});

/** Unggahan massal: banyak video dan/atau ZIP "download proyek" dari Flow, dipasangkan otomatis ke adegan. */
const uploadMassal = multer({
  storage: multer.diskStorage({
    destination(req, _file, cb) {
      const dir = path.join(projectDir(String(req.params.id)), `_masuk-${(req as unknown as { masuk: string }).masuk}`);
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename(_req, file, cb) {
      cb(null, `${Date.now()}-${Math.random().toString(36).slice(2, 7)}${path.extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, "")}`);
    },
  }),
  limits: { fileSize: 2 * 1024 * 1024 * 1024, files: 40 },
  fileFilter(_req, file, cb) {
    cb(null, file.mimetype.startsWith("video/") || file.mimetype.startsWith("image/") || /zip/.test(file.mimetype) || /\.zip$/i.test(file.originalname));
  },
});

media.post(
  "/projects/:id/klip-massal",
  (req, _res, next) => {
    (req as unknown as { masuk: string }).masuk = String(Date.now());
    next();
  },
  uploadMassal.array("files", 40),
  async (req, res) => {
    const p = getProject(String(req.params.id));
    const files = (req.files as Express.Multer.File[] | undefined) ?? [];
    const tmp = path.join(projectDir(String(req.params.id)), `_masuk-${(req as unknown as { masuk: string }).masuk}`);
    const bersihkan = () => fs.promises.rm(tmp, { recursive: true, force: true }).catch(() => {});
    if (!p?.adegan?.length) {
      bersihkan();
      return void res.status(400).json({ error: "Proyek ini belum punya adegan" });
    }
    if (!files.length) {
      bersihkan();
      return void res.status(400).json({ error: "Tidak ada video atau ZIP yang diterima" });
    }
    try {
      let waktuAsli: Record<string, number> = {};
      try {
        waktuAsli = JSON.parse(String(req.body?.waktu ?? "{}"));
      } catch {
        // abaikan
      }
      const kandidat: Kandidat[] = [];
      for (const [i, f] of files.entries()) {
        if (/zip/.test(f.mimetype) || /\.zip$/i.test(f.originalname)) {
          kandidat.push(...(await bongkarZip(f.path, path.join(tmp, `zip-${i}`))));
        } else {
          kandidat.push({ nama: f.originalname, path: f.path, waktu: Number(waktuAsli[f.originalname]) || i });
        }
      }
      if (!kandidat.length) {
        bersihkan();
        return void res.status(400).json({ error: "Tidak ada file video di dalam unggahan/ZIP" });
      }
      // nama yang tidak mengandung nomor adegan (mis. judul Flow bahasa Inggris) dicocokkan dengan AI
      const tanpaNomor = kandidat.filter((k) => !/(?:^|[^a-z0-9])\d{1,2}(?=[^a-z0-9]|$)/i.test(k.nama.replace(/\.[a-z0-9]+$/i, "")));
      const petaAi = await cocokkanDenganAi(tanpaNomor, p.adegan);
      const { pasangan, sisa } = pasangkan(kandidat, p.adegan, petaAi);
      const dir = projectDir(p.id);
      const lama: string[] = [];
      const pindah: { no: number; file: string }[] = [];
      for (const ps of pasangan) {
        const ext = (path.extname(ps.kandidat.nama) || ".mp4").toLowerCase().replace(/[^.a-z0-9]/g, "");
        const file = `klip-${ps.no}-${Date.now()}-${ps.no}${ext}`;
        await fs.promises.rename(ps.kandidat.path, path.join(dir, file));
        pindah.push({ no: ps.no, file });
      }
      const hasil = await updateProject(p.id, (x) => {
        for (const { no, file } of pindah) {
          const a = x.adegan!.find((y) => y.no === no)!;
          if (a.klip) lama.push(a.klip);
          a.klip = file;
        }
        addLog(x, "Kamu", `Mengunggah ${pasangan.length} klip sekaligus${files.some((f) => /\.zip$/i.test(f.originalname)) ? " dari ZIP Flow" : ""}`);
      });
      lama.filter((f) => !p.produk?.foto?.includes(f)).forEach((f) => hapusFile(p.id, f));
      await bersihkan();
      res.json({
        project: hasil,
        pasangan: pasangan.map((x) => ({ no: x.no, nama: x.kandidat.nama, alasan: x.alasan })),
        sisa: sisa.map((k) => k.nama),
      });
    } catch (e) {
      bersihkan();
      res.status(400).json({ error: (e as Error).message });
    }
  },
);

/** Tukar klip dua adegan (kalau pencocokan otomatis tertukar). */
media.post("/projects/:id/klip-tukar", async (req, res) => {
  const p = getProject(String(req.params.id));
  const a = Number(req.body?.a);
  const b = Number(req.body?.b);
  const A = p?.adegan?.find((x) => x.no === a);
  const B = p?.adegan?.find((x) => x.no === b);
  if (!p || !A || !B || a === b) return void res.status(400).json({ error: "Adegan tidak valid" });
  res.json(
    await updateProject(p.id, (x) => {
      const xa = x.adegan!.find((y) => y.no === a)!;
      const xb = x.adegan!.find((y) => y.no === b)!;
      [xa.klip, xb.klip] = [xb.klip, xa.klip];
      addLog(x, "Kamu", `Menukar klip adegan ${a} dan ${b}`);
    }),
  );
});
