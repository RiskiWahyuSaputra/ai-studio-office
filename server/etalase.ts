/**
 * Etalase link di bio: produk dari proyek afiliasi (yang sudah punya link) dikirim ke folder situs etalase
 * (ETALASE_DIR, bawaan ../etalase-afiliasi) lalu di-deploy ke Vercel.
 * Tiap produk dapat nomor tetap, supaya video bisa bilang "cari nomor 3 di link bio".
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./paths.ts";
import { listProjects, updateProject } from "./store.ts";
import type { Project } from "../src/shared/types.ts";

export const dirEtalase = () => path.resolve(process.env.ETALASE_DIR?.trim() || path.join(ROOT, "..", "etalase-afiliasi"));

const jalan = (cmd: string, args: string[], cwd: string, timeout = 120_000) =>
  new Promise<{ ok: boolean; out: string }>((ok) =>
    execFile(cmd, args, { cwd, timeout, maxBuffer: 4 << 20 }, (e, stdout, stderr) => ok({ ok: !e, out: `${stdout}\n${stderr}`.trim() })),
  );

/** "27700" → "Rp27.700"; teks yang sudah berformat dibiarkan. */
function rupiah(h?: string) {
  if (!h) return undefined;
  const t = h.trim();
  return /^\d+$/.test(t) ? `Rp${Number(t).toLocaleString("id-ID")}` : t;
}

/** Kalimat pertama keunggulan, maksimal ~100 karakter, untuk kartu etalase. */
function ringkas(s?: string) {
  if (!s) return undefined;
  const satu = s.split(/(?<=[.!?])\s|\n/)[0].trim();
  return satu.length > 100 ? `${satu.slice(0, 97).trimEnd()}…` : satu;
}

const linkSah = (l?: string) => Boolean(l && /^https:\/\/[^\s]+$/.test(l.trim()));

/** Foto produk pertama → img/<nomor>.webp (video: ambil satu bingkai). */
async function siapkanFoto(p: Project, nomor: number, dir: string): Promise<string | undefined> {
  const asal = p.produk?.foto?.map((f) => path.join(ROOT, "uploads", p.id, f)).find((f) => fs.existsSync(f));
  if (!asal) return undefined;
  const nama = `img/${nomor}.webp`;
  const tujuan = path.join(dir, nama);
  fs.mkdirSync(path.dirname(tujuan), { recursive: true });
  const video = !/\.(png|jpe?g|webp)$/i.test(asal);
  const r = await jalan(
    "ffmpeg",
    ["-y", ...(video ? ["-ss", "0.5"] : []), "-i", asal, "-frames:v", "1", "-vf", "scale='min(720,iw)':-2", "-quality", "82", tujuan],
    dir,
  );
  return r.ok ? `${nama}?v=${fs.statSync(tujuan).mtimeMs.toFixed(0)}` : undefined;
}

export interface HasilEtalase {
  jumlah: number;
  tanpaLink: string[];
  url?: string;
  catatan: string;
}

export async function perbaruiEtalase(): Promise<HasilEtalase> {
  const dir = dirEtalase();
  if (!fs.existsSync(path.join(dir, "index.html"))) throw new Error(`Folder situs etalase tidak ditemukan di ${dir} (atur ETALASE_DIR di .env)`);
  const afiliasi = listProjects()
    .filter((p) => p.format === "afiliasi" && p.produk)
    .sort((a, b) => a.dibuat.localeCompare(b.dibuat));
  const tanpaLink = afiliasi.filter((p) => !linkSah(p.produk!.link)).map((p) => p.produk!.nama || p.id);

  // satu link = satu produk; nomor lama dipertahankan, produk baru dapat nomor berikutnya
  const perLink = new Map<string, Project[]>();
  for (const p of afiliasi.filter((x) => linkSah(x.produk!.link))) {
    const l = p.produk!.link!.trim();
    perLink.set(l, [...(perLink.get(l) ?? []), p]);
  }
  let maks = Math.max(0, ...afiliasi.map((p) => p.produk!.nomor ?? 0));
  const produk = [];
  for (const [link, grup] of perLink) {
    const nomor = grup.find((p) => p.produk!.nomor)?.produk!.nomor ?? ++maks;
    for (const p of grup) if (p.produk!.nomor !== nomor) await updateProject(p.id, (x) => void (x.produk!.nomor = nomor));
    // data dari proyek terbaru untuk produk ini (nama/harga paling mutakhir)
    const utama = grup.at(-1)!;
    const pr = utama.produk!;
    let foto: string | undefined;
    for (const p of [...grup].reverse()) if ((foto = await siapkanFoto(p, nomor, dir))) break;
    produk.push({ nomor, nama: pr.nama || utama.naskah?.judulKerja || `Produk ${nomor}`, harga: rupiah(pr.harga), keunggulan: ringkas(pr.keunggulan), link, foto, ditambah: grup[0].dibuat });
  }
  fs.writeFileSync(path.join(dir, "produk.json"), JSON.stringify({ diperbarui: new Date().toISOString(), produk }, null, 2));

  // deploy hanya kalau folder sudah pernah dihubungkan ke Vercel (npx vercel sekali secara manual)
  if (!fs.existsSync(path.join(dir, ".vercel", "project.json"))) {
    return {
      jumlah: produk.length,
      tanpaLink,
      catatan: `Etalase diperbarui di ${dir}, tapi belum terhubung ke Vercel. Jalankan sekali: cd ${dir} && npx vercel --prod`,
    };
  }
  const d = await jalan("npx", ["--yes", "vercel", "deploy", "--prod", "--yes"], dir, 300_000);
  if (!d.ok) throw new Error(`Deploy Vercel gagal: ${d.out.split("\n").slice(-3).join(" ")}`);
  const url = d.out.match(/https:\/\/[^\s]+\.vercel\.app/g)?.at(-1);
  return { jumlah: produk.length, tanpaLink, url, catatan: "Etalase sudah tayang di Vercel" };
}
