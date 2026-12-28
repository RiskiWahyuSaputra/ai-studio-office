/**
 * Galeri foto produk: satu folder berisi foto produk (satu file = satu produk), dipakai bot Telegram
 * supaya video cukup dipesan dengan perintah teks. Nama produk diambil dari nama file
 * (mis. "lvn-day-cream-v2.jpg" → "LVN Day Cream"), bisa ditimpa lewat produk.json di folder yang sama:
 *   { "collageniav2.png": { "nama": "LVN Collagenia", "harga": "250.000", "link": "https://..." } }
 * Deskripsi yang ditulis AI dari foto disimpan di data/galeri-deskripsi.json supaya tidak ditulis ulang.
 *
 * Folder: GALERI_PRODUK_DIR, bawaan data/galeri-produk (tidak ikut git).
 */
import fs from "node:fs";
import path from "node:path";
import { generateJson } from "./ai.ts";
import { ROOT } from "./paths.ts";
import { listProjects } from "./store.ts";

export const dirGaleri = () => path.resolve(process.env.GALERI_PRODUK_DIR?.trim() || path.join(ROOT, "data", "galeri-produk"));
const FILE_DESKRIPSI = path.join(ROOT, "data", "galeri-deskripsi.json");

/** Rokok elektrik / cairan nikotin: dilarang dipromosikan di TikTok, Instagram, Facebook, dan YouTube. */
export const produkTerlarang = (file: string) => /power[- ]?juice|power[- ]?pod|saltnic|bpods|cartridge|vape|nikotin|nicotine/i.test(file);

export interface ItemGaleri {
  file: string;
  /** path absolut foto */
  path: string;
  nama: string;
  harga?: string;
  link?: string;
  keunggulan?: string;
  terlarang: boolean;
}

const SINGKATAN = new Set(["lvn", "aha", "bcr", "blk", "gt", "pod", "cho", "str", "van"]);

/** "lvn-day-cream-v2.jpg" → "LVN Day Cream"; "01 Bright Serum.jpg" → "Bright Serum"; "ecofarming-new.jpg" → "Ecofarming". */
export function namaDariFile(file: string): string {
  const dasar = path
    .basename(file, path.extname(file))
    .replace(/^\d+\s+/, "")
    .replace(/[-_]+/g, " ")
    .replace(/\s*\bv\d+\b\s*/gi, " ")
    .replace(/\s+new$/i, "")
    .replace(/v\d+$/i, "")
    .trim();
  return dasar
    .split(/\s+/)
    .map((k) => (SINGKATAN.has(k.toLowerCase()) ? k.toUpperCase() : k[0].toUpperCase() + k.slice(1)))
    .join(" ");
}

function bacaJson<T>(f: string, bawaan: T): T {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8")) as T;
  } catch {
    return bawaan;
  }
}

/** Isi galeri, urut nama. Data dari proyek yang pernah memakai foto itu (harga, link, deskripsi) ikut dipakai. */
export function isiGaleri(): ItemGaleri[] {
  const dir = dirGaleri();
  if (!fs.existsSync(dir)) return [];
  const timpa = bacaJson<Record<string, Partial<ItemGaleri>>>(path.join(dir, "produk.json"), {});
  const deskripsi = bacaJson<Record<string, string>>(FILE_DESKRIPSI, {});
  // proyek terbaru per foto galeri (listProjects urut terbaru dulu)
  const dariProyek = new Map<string, NonNullable<ReturnType<typeof listProjects>[number]["produk"]>>();
  for (const p of listProjects()) if (p.produk?.sumberGaleri && !dariProyek.has(p.produk.sumberGaleri)) dariProyek.set(p.produk.sumberGaleri, p.produk);

  return fs
    .readdirSync(dir)
    .filter((f) => /\.(jpe?g|png|webp)$/i.test(f) && !/no-image/i.test(f))
    .map((file) => {
      const t = timpa[file] ?? {};
      const pr = dariProyek.get(file);
      return {
        file,
        path: path.join(dir, file),
        nama: t.nama || pr?.nama || namaDariFile(file),
        harga: t.harga || pr?.harga,
        link: t.link || pr?.link,
        keunggulan: t.keunggulan || pr?.keunggulan || deskripsi[file],
        terlarang: produkTerlarang(file),
      };
    })
    .sort((a, b) => a.nama.localeCompare(b.nama));
}

const mime = (f: string) => (/\.png$/i.test(f) ? "image/png" : /\.webp$/i.test(f) ? "image/webp" : "image/jpeg");

/** Deskripsi produk dari foto (AI), disimpan supaya pesanan berikutnya tidak menulis ulang. */
export async function deskripsiGaleri(item: ItemGaleri): Promise<string> {
  if (item.keunggulan) return item.keunggulan;
  const r = await generateJson<{ keunggulan: string }>(
    `Lihat foto produk terlampir. Nama produk: "${item.nama}".
Tulis 3–6 poin keunggulan dan cara pakai produk ini dalam bahasa Indonesia, hanya dari yang TERLIHAT di foto/kemasan atau yang umum diketahui dari jenis produknya. Jangan mengarang angka, sertifikasi, atau klaim kesehatan/medis. Untuk suplemen/kosmetik pakai kata "membantu", "mendukung", "merawat"; jangan "menyembuhkan", "menghilangkan", "memutihkan". Satu poin per baris diawali "• ".
Balas JSON: {"keunggulan": string}`,
    [{ mime: mime(item.file), data: fs.readFileSync(item.path).toString("base64") }],
  );
  const teks = (r.keunggulan ?? "").trim().slice(0, 1000);
  if (teks) {
    const semua = bacaJson<Record<string, string>>(FILE_DESKRIPSI, {});
    semua[item.file] = teks;
    fs.mkdirSync(path.dirname(FILE_DESKRIPSI), { recursive: true });
    fs.writeFileSync(FILE_DESKRIPSI, JSON.stringify(semua, null, 2));
  }
  return teks;
}
