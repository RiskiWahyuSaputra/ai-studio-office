/**
 * Mesin video "Antigravity": Nanda menyiapkan folder Remotion (aset + data + brief), lalu agen Antigravity
 * (`agy` CLI, dengan skill Remotion) MENULIS kode video khusus untuk cerita itu. Aplikasi sendiri yang merender,
 * karena agy berjalan di sandbox (tidak bisa menjalankan npm/render). Kalau render gagal, error dikirim balik
 * ke agy untuk diperbaiki sekali; kalau tetap gagal, pemanggil jatuh ke template bawaan.
 *
 * Folder kerja tetap ada setelah selesai: kamu bisa membukanya di Antigravity untuk menyempurnakan kodenya,
 * lalu klik "Render ulang". Kode yang sudah ada dipakai lagi selama struktur videonya (adegan, aset, teks) tidak berubah;
 * ganti suara narasi cukup render ulang.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { probe } from "./editor.ts";
import { potongProduk } from "./potong.ts";
import { renderFolder } from "./remotion.ts";
import { catatAgy, catatGalatKuotaAgy, pesanKuota, segarkanKuotaAgy } from "./pemakaian.ts";
import { FORMATS, type Project } from "../src/shared/types.ts";
import type { KataWaktu } from "../src/shared/video.ts";

const AGY = process.env.AGY_BIN || path.join(os.homedir(), ".local", "bin", "agy");
const ID_KOMPOSISI = "PovQAgy";
const PENANDA_KOSONG = "// POVQ-BELUM-DIRANCANG";
const BATAS_MENIT = Number(process.env.AGY_TIMEOUT_MENIT) || 45;
/** model utama (kosong = model bawaan di pengaturan Antigravity) dan model cadangan saat kuota model utama habis */
const MODEL_UTAMA = process.env.AGY_MODEL?.trim() || undefined;
const MODEL_CADANGAN = process.env.AGY_MODEL_CADANGAN?.trim() || "gemini-4-neon-high";

class KuotaAgyHabis extends Error {}

/**
 * Perancang kode video: Claude Code (`claude -p`, langganan Claude) atau Antigravity (`agy`).
 * PERANCANG_VIDEO=claude|agy; kosong = Claude Code kalau terpasang, selain itu Antigravity.
 */
const CLAUDE = process.env.CLAUDE_BIN || path.join(os.homedir(), ".local", "bin", "claude");
const CLAUDE_MODEL = process.env.CLAUDE_MODEL?.trim() || undefined;
const bisaJalan = (bin: string) => existsSync(bin) && spawnSync(bin, ["--version"], { timeout: 15000 }).status === 0;

let mesin: "claude" | "agy" | null | undefined;
function mesinRancang(): "claude" | "agy" | null {
  if (mesin === undefined) {
    const pilih = process.env.PERANCANG_VIDEO?.trim().toLowerCase();
    if (pilih === "agy") mesin = bisaJalan(AGY) ? "agy" : null;
    else if (pilih === "claude") mesin = bisaJalan(CLAUDE) ? "claude" : null;
    else mesin = bisaJalan(CLAUDE) ? "claude" : bisaJalan(AGY) ? "agy" : null;
  }
  return mesin;
}
/** Ada perancang kode video (Claude Code atau Antigravity) yang bisa dipakai. */
export const agyTersedia = () => mesinRancang() !== null;
/** Perancangnya Antigravity (untuk meter kuota agy). */
export const pakaiAntigravity = () => mesinRancang() === "agy";
const nama = () => (mesinRancang() === "claude" ? "Claude Code" : "Antigravity");

export interface AdeganAgy {
  no: number;
  /** path file gambar/klip di folder proyek; kosong = visual adegan ini digambar agy dengan kode */
  media?: string;
  jenis: "gambar" | "video" | "kode";
  narasi?: string;
  /** detik narasi mulai di dalam adegan */
  mulaiNarasi: number;
  durasiFrame: number;
  teks: string;
  visual: string;
  /** true = adegan peragaan produk (produk digambar 2D setia pada foto asli; foto asli di kartu harga akhir) */
  pakaiProduk?: boolean;
  /** arahan visual rinci dari sutradara (penanda {{Nama}} = tokoh di lembar karakter) */
  arahan?: string;
  kata: KataWaktu[];
  gerak: unknown;
}

export interface OpsiAgy {
  p: Project;
  dirProyek: string;
  /** nama file keluaran di folder proyek, mis. final.mp4 / final-part-2.mp4 */
  keluaran: string;
  fps: number;
  judul: string;
  label: string;
  subtitle: boolean;
  latar: { file: string; volume: number } | null;
  adegan: AdeganAgy[];
  onStatus?: (pesan: string) => void;
  onProgress?: (persen: number) => void;
}

/** Folder kerja Antigravity untuk satu video keluaran. */
export const folderAgy = (dirProyek: string, keluaran: string) => path.join(dirProyek, `agy-${keluaran.replace(/\.mp4$/i, "")}`);

const sha = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 16);

/** Siapkan folder lalu dapatkan video: pakai kode yang ada, atau minta agy merancangnya. */
export async function videoAntigravity(o: OpsiAgy): Promise<{ file: string; durasi: number; folder: string }> {
  const dir = folderAgy(o.dirProyek, o.keluaran);
  const keluar = path.join(o.dirProyek, o.keluaran);
  const { berubah } = await siapkanFolder(dir, o);

  const videoTsx = path.join(dir, "src", "Video.tsx");
  const belumDirancang = (await fs.readFile(videoTsx, "utf8")).includes(PENANDA_KOSONG);
  if (berubah || belumDirancang) {
    o.onStatus?.(`${nama()} merancang video...`);
    // file dari percobaan sebelumnya yang terhenti (mis. kuota habis) dilanjutkan, bukan dibuang
    const sisa = (await fs.readdir(path.join(dir, "src"))).filter((f) => !["index.ts", "Root.tsx", "data.ts", "Video.tsx"].includes(f));
    const lanjutan = sisa.length
      ? `\n\nCatatan: di src/ sudah ada file dari percobaan sebelumnya yang terhenti (${sisa.join(", ")}). Periksa dan pakai ulang yang sudah benar, lengkapi yang kurang, lalu tulis src/Video.tsx.`
      : "";
    await agy(dir, promptRancang(o) + lanjutan, o.onStatus, true);
    if ((await fs.readFile(videoTsx, "utf8")).includes(PENANDA_KOSONG)) {
      const tegas = `${promptRancang(o)}${lanjutan}\n\nPENTING: percobaan sebelumnya selesai tanpa mengubah src/Video.tsx. Langsung tulis implementasi lengkap di src/Video.tsx sekarang.`;
      if (mesinRancang() === "claude") {
        o.onStatus?.("Claude Code belum menulis src/Video.tsx, mencoba ulang...");
        await jalankanClaude(dir, tegas, o.onStatus, true);
      } else {
        o.onStatus?.("Antigravity belum menulis src/Video.tsx, mencoba ulang dengan Gemini...");
        await jalankanAgy(dir, tegas, o.onStatus, true, MODEL_CADANGAN);
      }
    }
    if ((await fs.readFile(videoTsx, "utf8")).includes(PENANDA_KOSONG)) {
      const logAkhir = (await fs.readFile(path.join(dir, "agy-terakhir.log"), "utf8").catch(() => "")).trim().slice(-240);
      throw new Error(`${nama()} tidak menulis src/Video.tsx${logAkhir ? ` (${logAkhir})` : ""}`);
    }
  }

  // render ulang hanya kalau kode atau data berubah sejak render terakhir
  const sidik = await sidikKode(dir);
  const fileSidik = `${keluar}.sidik-agy`;
  if ((await fs.readFile(fileSidik, "utf8").catch(() => "")) === sidik && existsSync(keluar)) {
    return { file: o.keluaran, durasi: (await probe(keluar)).durasi, folder: dir };
  }
  await fs.rm(fileSidik, { force: true });

  try {
    o.onStatus?.(`Merender rancangan ${nama()}...`);
    await renderFolder(dir, ID_KOMPOSISI, keluar, o.onProgress);
  } catch (e) {
    const pesan = (e as Error).message.slice(0, 2500);
    o.onStatus?.(`${nama()} memperbaiki error render...`);
    await agy(
      dir,
      `Kode Remotion di folder ini gagal di-bundle/dirender oleh aplikasi dengan error berikut:\n\n${pesan}\n\nPerbaiki file di src/ (jangan ubah src/index.ts, src/Root.tsx, src/data.ts). Ingat: hanya boleh memakai paket remotion, @remotion/media, @remotion/transitions, @remotion/google-fonts. Jangan menjalankan npm atau render. Balas singkat apa yang kamu perbaiki.`,
      o.onStatus,
    );
    await renderFolder(dir, ID_KOMPOSISI, keluar, o.onProgress);
  }
  await fs.writeFile(fileSidik, await sidikKode(dir));
  return { file: o.keluaran, durasi: (await probe(keluar)).durasi, folder: dir };
}

/** Kosongkan rancangan sehingga render berikutnya meminta Antigravity merancang dari awal. */
export async function resetRancangan(dirProyek: string, folder?: string[]) {
  const daftar = folder ?? (await fs.readdir(dirProyek).catch(() => [] as string[])).filter((n) => n.startsWith("agy-")).map((n) => path.join(dirProyek, n));
  for (const d of daftar) {
    if (existsSync(path.join(d, "src"))) await fs.writeFile(path.join(d, "src", "Video.tsx"), VIDEO_KOSONG);
  }
}

async function sidikKode(dir: string): Promise<string> {
  const src = path.join(dir, "src");
  const isi: string[] = [];
  const telusuri = async (d: string) => {
    for (const e of (await fs.readdir(d, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await telusuri(p);
      else isi.push(`${path.relative(src, p)}\n${await fs.readFile(p, "utf8")}`);
    }
  };
  await telusuri(src);
  return sha(isi.join("\n---\n"));
}

const VIDEO_KOSONG = `${PENANDA_KOSONG}
import { AbsoluteFill } from "remotion";

export const Video: React.FC = () => <AbsoluteFill style={{ backgroundColor: "black" }} />;
`;

async function siapkanFolder(dir: string, o: OpsiAgy): Promise<{ berubah: boolean }> {
  const pub = path.join(dir, "public");
  const src = path.join(dir, "src");
  await fs.mkdir(pub, { recursive: true });
  await fs.mkdir(src, { recursive: true });

  const salin = async (asal: string, nama: string) => {
    const tujuan = path.join(pub, nama);
    const [a, b] = await Promise.all([fs.stat(asal), fs.stat(tujuan).catch(() => null)]);
    if (!b || b.size !== a.size || b.mtimeMs < a.mtimeMs) await fs.copyFile(asal, tujuan);
  };

  let mulai = 0;
  const adegan = [];
  for (const a of o.adegan) {
    let media: string | null = null;
    if (a.media) {
      media = `adegan-${a.no}${path.extname(a.media).toLowerCase() || (a.jenis === "video" ? ".mp4" : ".jpg")}`;
      await salin(a.media, media);
    }
    let narasi: string | null = null;
    if (a.narasi) {
      narasi = `narasi-${a.no}${path.extname(a.narasi).toLowerCase() || ".wav"}`;
      await salin(a.narasi, narasi);
    }
    adegan.push({
      no: a.no,
      media,
      jenis: a.jenis,
      mulaiFrame: mulai,
      durasiFrame: a.durasiFrame,
      narasi: narasi ? { file: narasi, mulaiDetikDalamAdegan: a.mulaiNarasi } : null,
      teks: a.teks,
      visual: a.visual,
      pakaiProduk: Boolean(a.pakaiProduk),
      arahan: a.arahan ? a.arahan.replace(/\{\{\s*([^}]+?)\s*\}\}/g, "$1") : null,
      kata: a.kata,
      gerakSaran: a.gerak,
    });
    mulai += a.durasiFrame;
  }
  if (o.latar) await salin(o.latar.file, "latar.wav");

  const fotoProduk: string[] = [];
  const potonganProduk: (string | null)[] = [];
  if (o.p.format === "afiliasi" && o.p.produk?.foto?.length) {
    const asalSemua = o.p.produk.foto.map((f) => path.join(o.dirProyek, path.basename(f))).filter((f) => existsSync(f));
    // produk tanpa latar (rembg) supaya bisa ditempel ke ilustrasi & dianimasikan; null = pakai foto utuh
    const potongan = await potongProduk(asalSemua);
    for (const [idx, asal] of asalSemua.entries()) {
      const nama = `produk-${idx + 1}${path.extname(asal).toLowerCase() || ".jpg"}`;
      await salin(asal, nama);
      fotoProduk.push(nama);
      const pot = potongan[asal];
      if (pot && existsSync(pot)) {
        await salin(pot, `produk-${idx + 1}-potong.png`);
        potonganProduk.push(`produk-${idx + 1}-potong.png`);
      } else potonganProduk.push(null);
    }
  }

  const data = {
    judul: o.judul,
    label: o.label,
    format: FORMATS[o.p.format].nama,
    produk: o.p.format === "afiliasi" && o.p.produk
      ? {
          nama: o.p.produk.nama,
          harga: o.p.produk.harga ?? "",
          keunggulan: o.p.produk.keunggulan ?? "",
          cta: o.p.produk.cta ?? "",
          // hanya ditulis kalau "foto", supaya sidik struktur rancangan lama (2D) tidak ikut berubah
          ...(o.p.produk.tampilanProduk === "foto" ? { tampilan: "foto" } : {}),
          foto: fotoProduk,
          /** produk yang sama tanpa latar (PNG transparan), sejajar dengan foto; null = tidak ada */
          potongan: potonganProduk,
        }
      : null,
    fps: o.fps,
    width: 1080,
    height: 1920,
    totalFrame: mulai,
    subtitle: o.subtitle,
    latar: o.latar ? { file: "latar.wav", volume: o.latar.volume } : null,
    adegan,
  };
  const isiData = `// Dibuat otomatis oleh Kantor PovQ. Jangan diubah: dibuat ulang setiap render.\nexport const DATA = ${JSON.stringify(data, null, 2)} as const;\n`;
  const fileData = path.join(src, "data.ts");
  const lama = await fs.readFile(fileData, "utf8").catch(() => "");
  // rancangan hanya perlu dibuat ulang kalau STRUKTUR video berubah (jumlah adegan, aset, teks, judul).
  // Ganti suara narasi atau waktu kata cukup render ulang: kodenya membaca semua angka dari DATA.
  const struktur = sha(JSON.stringify({ judul: o.judul, label: o.label, produk: data.produk, adegan: adegan.map((a) => [a.no, a.media, a.jenis, a.pakaiProduk, a.teks, a.visual]) }));
  const fileStruktur = path.join(dir, ".struktur");
  const strukturLama = await fs.readFile(fileStruktur, "utf8").catch(() => "");
  // file .pertahankan = perubahan kecil (mis. harga atau beberapa kata narasi) cukup render ulang dengan rancangan yang ada
  const filePertahankan = path.join(dir, ".pertahankan");
  const pertahankan = existsSync(filePertahankan);
  if (pertahankan) await fs.rm(filePertahankan, { force: true });
  const berubah = pertahankan ? false : strukturLama ? strukturLama !== struktur : lama !== "" && lama !== isiData;
  await fs.writeFile(fileData, isiData);
  await fs.writeFile(fileStruktur, struktur);

  await fs.writeFile(path.join(src, "index.ts"), `import { registerRoot } from "remotion";\nimport { RemotionRoot } from "./Root";\n\nregisterRoot(RemotionRoot);\n`);
  await fs.writeFile(
    path.join(src, "Root.tsx"),
    `import { Composition } from "remotion";
import { DATA } from "./data";
import { Video } from "./Video";

export const RemotionRoot: React.FC = () => (
  <Composition id="${ID_KOMPOSISI}" component={Video} durationInFrames={DATA.totalFrame} fps={DATA.fps} width={DATA.width} height={DATA.height} />
);
`,
  );
  await fs.writeFile(
    path.join(dir, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { target: "ES2022", module: "ESNext", moduleResolution: "bundler", jsx: "react-jsx", strict: true, skipLibCheck: true, esModuleInterop: true, lib: ["DOM", "ES2022"] }, include: ["src"] }, null, 2),
  );
  const videoTsx = path.join(src, "Video.tsx");
  // data baru (narasi/gambar berubah) → rancangan lama tidak cocok lagi
  if (!existsSync(videoTsx) || berubah) await fs.writeFile(videoTsx, VIDEO_KOSONG);
  await fs.writeFile(path.join(dir, "BRIEF.md"), brief(o, data.totalFrame));
  return { berubah };
}

function brief(o: OpsiAgy, totalFrame: number): string {
  const fotoAsli = o.p.produk?.tampilanProduk === "foto";
  const f = FORMATS[o.p.format];
  const kode = o.adegan.some((a) => !a.media);
  const n = o.p.naskah;
  const judulBrief = o.judul || n?.judulKerja || o.p.produk?.nama || o.p.ide || f.nama;
  return `# Brief video PovQ: ${judulBrief}${o.label ? ` (${o.label})` : ""}

Kanal: **PovQ** (TikTok, YouTube Shorts, Instagram Reels). Format: **${f.nama}**. Bahasa: Indonesia.

## Cerita
- Judul: ${judulBrief}
${n ? `- Hook: ${n.hook}\n- Ajakan akhir: ${n.cta}` : ""}

${o.p.format === "afiliasi" && o.p.produk ? `## Produk Afiliasi (${fotoAsli ? "produk tampil sebagai FOTO ASLI beranimasi, tidak digambar ulang" : "produk digambar 2D setia pada foto asli, foto asli di kartu harga akhir"})
- Nama produk: **${o.p.produk.nama}**
${o.p.produk.harga ? `- Harga: ${o.p.produk.harga}\n` : ""}${o.p.produk.keunggulan ? `- Keunggulan: ${o.p.produk.keunggulan}\n` : ""}${o.p.produk.cta ? `- CTA: ${o.p.produk.cta}\n` : ""}- Aset produk asli tersedia di \`DATA.produk.foto\` dan di \`DATA.adegan[i].media\` untuk setiap adegan bertanda \`pakaiProduk: true\`.
- \`DATA.produk.potongan[i]\` = produk yang SAMA dengan latar sudah dihapus (PNG transparan), atau \`null\` kalau tidak ada. Boleh dipakai sebagai acuan bentuk atau di kartu harga.

` : ""}${o.p.karakter?.length ? `## Tokoh (desain harus SAMA di semua adegan)\n${o.p.karakter.map((k) => `- **${k.nama}**: ${k.deskripsi}`).join("\n")}\n` : ""}
## Adegan (lihat src/data.ts untuk angka persisnya)
${o.adegan.map((a, i) => `${i + 1}. ${a.visual}${a.pakaiProduk ? (fotoAsli ? " _(ADEGAN PRODUK: foto produk asli dianimasikan)_" : " _(ADEGAN PRODUK: peragakan produk versi 2D yang setia pada foto asli, beranimasi)_") : a.media ? "" : " _(tanpa aset: gambar dengan kode)_"}\n   Narasi: "${a.teks}"`).join("\n")}

## Aturan teknis (wajib)
- Komposisi sudah dibuat: id \`${ID_KOMPOSISI}\`, 1080x1920, ${o.fps} fps, **${totalFrame} frame**. Tulis komponen \`Video\` di \`src/Video.tsx\` (boleh menambah file lain di \`src/\`).
- JANGAN ubah \`src/index.ts\`, \`src/Root.tsx\`, \`src/data.ts\`. Ambil semua angka dari \`DATA\` di \`src/data.ts\`.
${kode ? `- Adegan dengan \`media: null\` (jenis \`"kode"\`) TIDAK punya gambar/klip: kamu yang membuat seluruh visualnya dengan kode. Ikuti \`arahan\` dan \`visual\` tiap adegan.\n` : ""}- Aset ada di \`public/\`, panggil dengan \`staticFile(...)\`. Gambar pakai \`<Img>\`, klip video pakai \`<Video>\` dari \`@remotion/media\` (suara klip pelan, ~0.3), audio pakai \`<Audio>\` dari \`@remotion/media\`.
- Narasi tiap adegan HARUS diputar tepat di \`mulaiFrame + mulaiDetikDalamAdegan*fps\`, dengan volume 1. Ini suara narator tetap kanal, jangan diubah/diganti.
- Suara latar \`latar.wav\` (kalau ada) diputar sepanjang video dengan volume dari DATA.
- Paket yang tersedia HANYA: \`remotion\`, \`@remotion/media\`, \`@remotion/transitions\`, \`@remotion/google-fonts\`. Jangan menambah paket, jangan memakai gambar/font dari internet selain lewat @remotion/google-fonts.
- Semua animasi deterministik (pakai \`useCurrentFrame\`, \`interpolate\`, \`spring\`, \`random(seed)\` dari remotion; jangan Math.random/Date).
- JANGAN menjalankan npm, npx, atau render. Aplikasi Kantor PovQ yang akan merender.

## Gaya PovQ
${o.subtitle ? "- Subtitle karaoke besar di bawah tengah (di atas 300px terbawah, aman dari UI TikTok), font tebal (mis. Montserrat 800), kata yang sedang diucapkan disorot. Pastikan ada jarak antar kata (mis. flex dengan `gap`), termasuk di sebelah kata yang disorot, jangan sampai kata menempel. Waktu kata ada di `kata` (detik relatif awal adegan).\n" : ""}- Watermark kecil \`PovQ\` di pojok kanan atas.
${o.label ? `- Tampilkan kartu judul singkat di awal: "${o.judul}" + "${o.label}".\n` : ""}${kode ? `- **Visual dibuat sepenuhnya dengan kode** (tanpa Google Flow / AI gambar). Bangun tiap adegan sebagai ilustrasi vektor berlapis: SVG/div untuk langit, bangunan, jalan, pepohonan, kendaraan, siluet tokoh, dengan gradien, cahaya (lampu, senter, bulan), bayangan, kabut, dan partikel. Gunakan parallax antar lapisan supaya terasa sinematik. Buat tokoh sebagai komponen SVG yang dipakai ulang supaya desainnya konsisten di semua adegan. Kualitas setara video motion graphics premium, bukan slide statis: setiap adegan harus ada gerak.\n` : ""}- Gerak kamera halus pada gambar diam (zoom/geser, Ken Burns), transisi antar adegan.
${o.p.format === "afiliasi" ? "- Gaya AFILIASI PRODUK (HYBRID E-COMMERCE PREMIUM): cerah, bersih, modern, dan terpercaya (palet krem/putih hangat dengan aksen kuning/oranye segar, TANPA efek horor). " + (fotoAsli ? "**PRODUK TAMPIL SEBAGAI FOTO ASLI BERANIMASI (JANGAN digambar ulang):** sebelum menulis kode, BUKA dan amati semua foto produk di `public/` (`DATA.produk.foto`). Di setiap adegan `pakaiProduk: true`, produk ditampilkan dengan foto aslinya: pakai `DATA.produk.potongan[i]` (PNG tanpa latar) kalau ada, kalau `null` pakai fotonya di kartu/bingkai bersudut bulat dengan bayangan lembut (`<Img>`, `objectFit: \"contain\"` atau `\"cover\"` yang tidak memotong bagian penting produk). Warna dan bentuk foto TIDAK boleh diubah (tanpa filter warna berat, tanpa distorsi). Buat foto itu hidup: masuk dengan pegas memantul, zoom pelan (Ken Burns) ke bagian penting, kemiringan 3D ringan (`perspective` + `rotateY` beberapa derajat), melayang pelan dengan bayangan, kilau cahaya yang menyapu permukaan, callout keunggulan berupa label bulat dengan garis penunjuk ke bagian produk di foto, angka/ikon pendukung, dan sebelum–sesudah dengan pembagi geser bila cocok. Kalau ada beberapa foto, pakai bergantian antaradegan (geser/kartu bertumpuk) supaya tidak monoton. Latar adegan produk grafis bersih (gradien hangat, bentuk lembut, partikel ✨) dan boleh diberi ilustrasi 2D pendukung sederhana di sekitar foto (noda yang hilang, cahaya, tetes air) sinkron dengan kata di narasi, tetapi produknya sendiri selalu foto asli. Adegan akhir: kartu harga dengan foto produk asli, `DATA.produk.harga`, dan tombol/panah CTA bertuliskan `DATA.produk.cta`, di atas area subtitle. Adegan `pakaiProduk: false` (hook masalah & reaksi) tetap ilustrasi 2D modern yang cerah & ekspresif.\n" : "**PRODUK DIGAMBAR 2D & BERANIMASI:** sebelum menulis kode, BUKA dan amati foto produk asli di `public/` (`DATA.produk.foto`), lalu gambar ulang produk itu sebagai komponen SVG 2D bergaya sama dengan tokoh & latar (garis bulat, warna datar, bayangan lembut). Versi 2D WAJIB setia pada aslinya: bentuk/proporsi, warna, bahan, tombol/bagian penting, dan cara pakainya sama persis dengan foto; jangan menambah fitur, logo, atau tulisan yang tidak ada di foto atau di DATA.produk. Pakai komponen produk 2D yang SAMA di semua adegan supaya konsisten. Produk harus hidup dan DIPERAGAKAN di dalam ilustrasi sesuai narasi, bukan slide foto: mis. lampu ditempel di bawah rak lemari 2D lalu menyala dengan sorot cahaya hangat yang menyebar saat pintu dibuka dan meredup saat ditutup; tangan tokoh memasang/menekan/memakai produk; efek hasil (cahaya, air, kilau bersih, partikel ✨) sinkron dengan kata di narasi. Tambahkan juga: produk masuk dengan pegas memantul, melayang pelan dengan bayangan, kilau yang menyapu permukaannya, callout keunggulan berupa label bulat dengan garis penunjuk ke bagian produk, dan sebelum–sesudah dengan pembagi geser bila cocok. **Foto produk ASLI** (`<Img>` dengan `objectFit: \"contain\"` di kartu bersudut bulat) cukup muncul di kartu harga/CTA adegan akhir, supaya penonton yakin barangnya sama persis; jangan jadikan foto sebagai visual utama adegan lain. Kartu harga memakai `DATA.produk.harga`, tombol/panah CTA memakai teks `DATA.produk.cta` (mis. \"Link produk di bio 👇\"), di atas area subtitle. Adegan `pakaiProduk: false` (hook masalah & reaksi) juga ilustrasi 2D modern yang cerah & ekspresif.\n") : ""}${o.p.format === "ide-bermanfaat" ? "- Gaya TUTORIAL / IDE BERMANFAAT: cerah, hangat, dan rapi. Kartu daftar alat & bahan (dengan perkiraan harga) yang muncul satu per satu, langkah bernomor besar (LANGKAH 1, 2, 3) yang mengikuti narasi, diagram cara kerja dari SVG (panah siklus, mis. kotoran lele → pupuk → akar kangkung → air bersih), perbandingan sebelum–sesudah, dan linimasa sampai hasil/panen. Objek digambar jelas dan mudah dikenali (ember, botol, tanaman, ikan). Kartu judul & watermark bergaya cerah. Tanpa efek horor.\n" : ""}${o.p.format === "ide-bermanfaat" || o.p.format === "afiliasi" ? "" : o.p.format === "cerita-horor" ? "- Suasana HOROR: vignette gelap, grain, lampu berkedip, kabut, warna dingin kebiruan/hijau, sedikit guncangan kamera di momen kaget, jumpscare ringan di klimaks (tanpa gore). Boleh overlay ala CCTV/VHS bila cocok." : "- Suasana hangat dan hidup sesuai format, teks yang enak dibaca."}
- Pakai skill Remotion yang tersedia untuk praktik terbaik.
`;
}

function promptRancang(o: OpsiAgy): string {
  return `Kamu sutradara motion graphics untuk kanal PovQ. Baca BRIEF.md dan src/data.ts di folder ini, lalu tulis video Remotion yang sinematik dan memukau di src/Video.tsx (export const Video), mengikuti semua aturan teknis di BRIEF.md. Adegan tanpa media (jenis "kode") harus kamu gambar sendiri seluruhnya dengan kode (ilustrasi vektor berlapis, cahaya, partikel, tokoh SVG yang konsisten). Pakai skill Remotion. Jangan menjalankan npm, npx, atau render; aplikasi yang merender. Setelah selesai, balas ringkas apa saja yang kamu buat.`;
}

/** Jalankan perancang. Claude Code langsung; agy dengan model utama, kalau kuotanya habis, ulangi dengan model cadangan (Gemini). */
async function agy(dir: string, prompt: string, onStatus?: (pesan: string) => void, rancanganBaru = false): Promise<void> {
  if (mesinRancang() === "claude") return jalankanClaude(dir, prompt, onStatus, rancanganBaru);
  try {
    await jalankanAgy(dir, prompt, onStatus, rancanganBaru, MODEL_UTAMA);
  } catch (e) {
    if (!(e instanceof KuotaAgyHabis) || MODEL_UTAMA === MODEL_CADANGAN) throw e;
    onStatus?.("Kuota model utama Antigravity habis, pindah ke Gemini...");
    const sisa = (await fs.readdir(path.join(dir, "src")).catch(() => [] as string[])).filter((f) => !["index.ts", "Root.tsx", "data.ts", "Video.tsx"].includes(f));
    const lanjut = sisa.length ? `\n\nCatatan: percobaan sebelumnya terhenti karena kuota. File yang sudah ada di src/ (${sisa.join(", ")}) boleh dipakai ulang dan dilengkapi.` : "";
    await jalankanAgy(dir, prompt + lanjut, onStatus, rancanganBaru, MODEL_CADANGAN);
  }
}

function jalankanAgy(dir: string, prompt: string, onStatus?: (pesan: string) => void, rancanganBaru = false, model?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const mulai = Date.now();
    // keluaran JSON memuat jumlah token yang terpakai (dicatat untuk panel kuota)
    const args = ["-p", prompt, "--print-timeout", `${BATAS_MENIT}m`, "--output-format", "json", ...(model ? ["--model", model] : [])];
    const ps = spawn(AGY, args, { cwd: dir, env: process.env });
    let out = "";
    ps.stdout.on("data", (d) => (out = (out + d).slice(-20000)));
    ps.stderr.on("data", (d) => (out = (out + d).slice(-4000)));
    const detak = setInterval(() => onStatus?.(`Antigravity merancang video (${Math.round((Date.now() - mulai) / 60000)} mnt)...`), 30000);
    ps.on("error", (e) => {
      clearInterval(detak);
      reject(new Error(`agy tidak bisa dijalankan: ${e.message}`));
    });
    ps.on("close", (code) => {
      clearInterval(detak);
      let hasil: { status?: string; finished_reason?: string; error?: string; response?: string; usage?: { total_tokens?: number } } | null = null;
      try {
        hasil = JSON.parse(out.slice(out.indexOf("{")));
      } catch {
        /* bukan JSON (mis. error sebelum mulai) */
      }
      const isiLog = hasil?.response?.trim() ? hasil.response : out;
      fs.writeFile(path.join(dir, "agy-terakhir.log"), isiLog).catch(() => {});
      const gagal = Boolean(hasil?.error) || hasil?.finished_reason === "error" || (hasil?.status !== undefined && hasil.status !== "SUCCESS");
      catatAgy(hasil?.usage?.total_tokens ?? 0, rancanganBaru && code === 0 && !gagal);
      segarkanKuotaAgy();
      if (pesanKuota(out)) {
        catatGalatKuotaAgy(out.slice(-300));
        return reject(new KuotaAgyHabis(`Kuota Antigravity${model ? ` (${model})` : ""} habis: ${out.slice(-200)}`));
      }
      if (code === 0 && !gagal) return resolve();
      const pesan = hasil?.error || hasil?.response || out;
      reject(new Error(`agy berhenti (kode ${code}${hasil?.finished_reason ? `, ${hasil.finished_reason}` : hasil?.status ? `, ${hasil.status}` : ""}): ${pesan.slice(-300)}`));
    });
  });
}

/**
 * Claude Code tanpa antarmuka: hanya boleh membaca dan menulis file di folder kerja (plus skill Remotion),
 * tanpa Bash, jadi tidak bisa menjalankan npm atau render. Memakai login langganan Claude, bukan API key.
 */
function jalankanClaude(dir: string, prompt: string, onStatus?: (pesan: string) => void, rancanganBaru = false): Promise<void> {
  return new Promise((resolve, reject) => {
    const mulai = Date.now();
    const args = [
      "-p",
      prompt,
      "--output-format",
      "json",
      "--permission-mode",
      "acceptEdits",
      "--allowedTools",
      "Read,Write,Edit,MultiEdit,Glob,Grep,Skill",
      "--disallowedTools",
      "Bash,WebFetch,WebSearch,Agent",
      "--no-session-persistence",
      ...(CLAUDE_MODEL ? ["--model", CLAUDE_MODEL] : []),
    ];
    // jangan ikut variabel sesi Claude Code lain / API key: pakai login langganan
    const env = { ...process.env };
    for (const k of ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "ANTHROPIC_API_KEY"]) delete env[k];
    const ps = spawn(CLAUDE, args, { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    ps.stdout.on("data", (d) => (out = (out + d).slice(-40000)));
    ps.stderr.on("data", (d) => (out = (out + d).slice(-40000)));
    const batas = setTimeout(() => ps.kill("SIGTERM"), BATAS_MENIT * 60_000);
    const detak = setInterval(() => onStatus?.(`Claude Code merancang video (${Math.round((Date.now() - mulai) / 60000)} mnt)...`), 30000);
    ps.on("error", (e) => {
      clearTimeout(batas);
      clearInterval(detak);
      reject(new Error(`claude tidak bisa dijalankan: ${e.message}`));
    });
    ps.on("close", (code) => {
      clearTimeout(batas);
      clearInterval(detak);
      let hasil: { is_error?: boolean; subtype?: string; result?: string; usage?: Record<string, number> } | null = null;
      try {
        hasil = JSON.parse(out.slice(out.indexOf("{")));
      } catch {
        /* bukan JSON (mis. belum login) */
      }
      const balasan = hasil?.result?.trim() ? hasil.result : out;
      fs.writeFile(path.join(dir, "agy-terakhir.log"), balasan).catch(() => {});
      const u = hasil?.usage ?? {};
      const token = (u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
      const gagal = code !== 0 || !hasil || Boolean(hasil.is_error);
      catatAgy(token, rancanganBaru && !gagal);
      if (!gagal) return resolve();
      if (pesanKuota(balasan)) return reject(new KuotaAgyHabis(`Batas pemakaian Claude Code habis: ${balasan.slice(-200)}`));
      reject(new Error(`claude berhenti (kode ${code}${hasil?.subtype ? `, ${hasil.subtype}` : ""}): ${balasan.slice(-300)}`));
    });
  });
}
