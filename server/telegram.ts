/**
 * Bot Telegram untuk memesan video afiliasi dari HP.
 *
 *  - Cukup perintah teks, mis. "buat video LVN Collagenia 250rb sudut kado hari ibu": foto diambil dari galeri
 *    produk (server/galeri.ts), deskripsi ditulis AI dari fotonya, lalu masuk antrean tayang otomatis.
 *  - Produk di luar galeri: kirim fotonya + keterangan.
 *  - /produk, /antrean, /bantuan.
 *
 * Video yang sudah jadi dikirim ke chat ini, begitu juga kabar setelah tayang.
 * Hanya chat di TELEGRAM_CHAT_ID yang dilayani (boleh beberapa, pisahkan koma, mis. pemilik dan bos);
 * chat lain cukup diberi tahu id-nya supaya bisa ditambahkan.
 * Memakai long polling (getUpdates), jadi tidak perlu webhook atau port terbuka.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { generateJson, type GambarAi } from "./ai.ts";
import { projectDir } from "./editor.ts";
import { activity } from "./events.ts";
import { aturAntrean, daftarAntrean, detak, waktuWib } from "./jadwal.ts";
import { dengarKabar, type Kabar } from "./kabar.ts";
import { deskripsiGaleri, dirGaleri, isiGaleri, type ItemGaleri } from "./galeri.ts";
import { kick } from "./pipeline.ts";
import { pasangFotoProduk } from "./stages.ts";
import { addLog, createProject, getProject, getSettings, listProjects, updateProject } from "./store.ts";
import { NAMA_PLATFORM, STAGES, type Project, type ProdukAfiliasi } from "../src/shared/types.ts";

const token = () => process.env.TELEGRAM_BOT_TOKEN?.trim() ?? "";
const chatDiizinkan = () =>
  (process.env.TELEGRAM_CHAT_ID ?? "").split(",").map((x) => x.trim()).filter(Boolean);
const diizinkan = (chat: string | number | undefined) => chatDiizinkan().includes(String(chat));
export const telegramAktif = () => Boolean(token());

const API = () => `https://api.telegram.org/bot${token()}`;
/** batas unggah file lewat Bot API */
const MAKS_VIDEO = 50 * 1024 * 1024;

interface Foto {
  file_id: string;
  file_size?: number;
  width: number;
  height: number;
}
interface Pesan {
  message_id: number;
  chat: { id: number };
  from?: { first_name?: string; username?: string };
  text?: string;
  caption?: string;
  photo?: Foto[];
  document?: { file_id: string; mime_type?: string; file_name?: string };
  media_group_id?: string;
}
interface Update {
  update_id: number;
  message?: Pesan;
  callback_query?: { id: string; data?: string; message?: Pesan };
}

async function panggil<T>(metode: string, body: Record<string, unknown> | FormData, timeoutMs = 30_000): Promise<T> {
  const res = await fetch(`${API()}/${metode}`, {
    method: "POST",
    ...(body instanceof FormData ? { body } : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const j = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: T; description?: string };
  if (!j.ok) throw new Error(`Telegram ${metode}: ${j.description ?? res.status}`);
  return j.result as T;
}

type Tombol = { text: string; callback_data: string }[][];

const kirim = (chat: string | number, teks: string, tombol?: Tombol) =>
  panggil<{ message_id: number }>("sendMessage", { chat_id: chat, text: teks.slice(0, 4000), disable_web_page_preview: true, ...(tombol ? { reply_markup: { inline_keyboard: tombol } } : {}) });

/** Ukuran & durasi video; tanpa ini Telegram menampilkan video tegak jadi gepeng/persegi. */
const ukuranVideo = (file: string) =>
  new Promise<{ width?: number; height?: number; duration?: number }>((ok) =>
    execFile(
      "ffprobe",
      ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:format=duration", "-of", "json", file],
      { timeout: 30_000 },
      (e, out) => {
        if (e) return ok({});
        try {
          const j = JSON.parse(out) as { streams?: { width?: number; height?: number }[]; format?: { duration?: string } };
          ok({ width: j.streams?.[0]?.width, height: j.streams?.[0]?.height, duration: Math.round(Number(j.format?.duration ?? 0)) || undefined });
        } catch {
          ok({});
        }
      },
    ),
  );

async function kirimVideo(chat: string, file: string, teks: string, tombol?: Tombol) {
  if (!fs.existsSync(file) || fs.statSync(file).size > MAKS_VIDEO) {
    return kirim(chat, `${teks}\n\n(Videonya tidak bisa dikirim lewat Telegram karena lebih dari 50 MB, lihat langsung di Kantor.)`, tombol);
  }
  const fd = new FormData();
  fd.append("chat_id", chat);
  fd.append("caption", teks.slice(0, 1000));
  fd.append("supports_streaming", "true");
  for (const [k, v] of Object.entries(await ukuranVideo(file))) if (v) fd.append(k, String(v));
  if (tombol) fd.append("reply_markup", JSON.stringify({ inline_keyboard: tombol }));
  fd.append("video", new Blob([fs.readFileSync(file)], { type: "video/mp4" }), path.basename(file));
  return panggil("sendVideo", fd, 300_000);
}

const tombolProyek = (id: string): Tombol => {
  const p = getProject(id);
  if (!p?.antrean || p.antrean.selesai) return [];
  return [
    [
      ...(p.antrean.tayang ? [{ text: "▶️ Tayang sekarang", callback_data: `sekarang:${id}` }] : []),
      { text: "✋ Keluarkan dari antrean", callback_data: `keluar:${id}` },
    ],
  ];
};

/** Kabar dari Kantor diteruskan ke semua chat yang diizinkan. */
async function teruskanKabar(k: Kabar) {
  if (!telegramAktif()) return;
  const tombol = k.proyekId ? tombolProyek(k.proyekId) : undefined;
  for (const chat of chatDiizinkan()) {
    try {
      if (k.video) await kirimVideo(chat, k.video, k.teks, tombol?.length ? tombol : undefined);
      else await kirim(chat, k.teks, tombol?.length ? tombol : undefined);
    } catch (e) {
      console.warn(`[telegram] kabar ke ${chat} gagal: ${(e as Error).message}`);
    }
  }
}

// ---------- progres pesanan: satu pesan per video, diperbarui tiap tahap dengan perkiraan selesai ----------

const MENIT = 60_000;
const TAHAP_TAMPIL = ["riset", "naskah", "storyboard", "render", "edit", "paket"] as const;
const urutanTahap = (s: string) => STAGES.findIndex((x) => x.id === s);
const jamWib = (ms: number) => new Date(ms).toLocaleTimeString("id-ID", { timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit" });

/** Lama rata-rata (median) dari pesanan sampai video jadi, dari proyek Antigravity sebelumnya. */
function perkiraanMenit(): number {
  const lama = listProjects()
    .filter((p) => p.sumberVisual === "antigravity" && p.video?.dibuat && !p.seri)
    .map((p) => (new Date(p.video!.dibuat).getTime() - new Date(p.dibuat).getTime()) / MENIT)
    .filter((m) => m > 3 && m < 240)
    .slice(0, 10)
    .sort((a, b) => a - b);
  return lama.length ? Math.round(Math.min(90, Math.max(15, lama[Math.floor(lama.length / 2)]))) : 35;
}

const selesaiDibuat = (p: Project) => urutanTahap(p.tahap) >= urutanTahap("unggah") && Boolean(p.video);

/** Perkiraan jam selesai: pesanan yang lebih dulu dikerjakan dulu (tahap edit/render bergiliran). */
function perkiraanSelesai(p: Project): number {
  const menit = perkiraanMenit();
  const sebelum = listProjects().filter(
    (x) => x.dariTelegram && x.id !== p.id && x.dibuat < p.dibuat && !selesaiDibuat(x) && x.status !== "gagal",
  ).length;
  return new Date(p.dibuat).getTime() + menit * (1 + 0.8 * sebelum) * MENIT;
}

export function teksProgres(p: Project): string {
  const judul = `${p.produk?.nama ?? p.ide}${p.ide && p.ide !== p.produk?.nama ? ` · ${p.ide}` : ""}`;
  if (selesaiDibuat(p)) {
    const menit = Math.round((new Date(p.video!.dibuat).getTime() - new Date(p.dibuat).getTime()) / MENIT);
    return `✅ ${judul}\nVideo selesai dalam ${menit} menit${p.paket ? "" : ", caption menyusul"}.`;
  }
  const sekarang = urutanTahap(p.tahap);
  const baris = TAHAP_TAMPIL.map((id) => {
    const nama = STAGES.find((x) => x.id === id)!.nama;
    const i = urutanTahap(id);
    if (i < sekarang) return `✅ ${nama}`;
    if (i > sekarang) return `⬜ ${nama}`;
    if (p.status === "gagal") return `❌ ${nama}: gagal`;
    const sejak = p.log.at(-1)?.waktu;
    const lama = sejak ? Math.max(0, Math.round((Date.now() - new Date(sejak).getTime()) / MENIT)) : 0;
    const ket = id === "edit" ? "suara, rancangan & render video" : "";
    return `⏳ ${nama}${ket ? `: ${ket}` : ""}${p.status === "jalan" && lama ? ` (${lama} mnt)` : p.status === "antre" ? " (menunggu giliran)" : ""}`;
  });
  if (p.status === "gagal") return `❌ ${judul}\n${baris.join("\n")}\n\n${(p.galat ?? "").slice(0, 200)}\nBuka Kantor untuk mencoba ulang.`;
  const eta = perkiraanSelesai(p);
  const sisa = Math.round((eta - Date.now()) / MENIT);
  const kapan = sisa > 1 ? `± ${jamWib(eta)} WIB (sekitar ${sisa} menit lagi)` : "sebentar lagi, sedikit lebih lama dari perkiraan";
  return `⏳ ${judul}\n${baris.join("\n")}\n\nPerkiraan selesai: ${kapan}`;
}

const progresTerakhir = new Map<string, string>();

/** Kirim pesan progres baru untuk pesanan ini. */
async function mulaiProgres(chat: string | number, id: string) {
  const p = getProject(id);
  if (!p) return;
  const teks = teksProgres(p);
  const m = await kirim(chat, teks);
  progresTerakhir.set(id, teks);
  await updateProject(id, (x) => {
    x.telegramProgres = m.message_id;
    x.telegramChat = String(chat);
  });
}

/** Perbarui pesan progres yang berubah; berhenti setelah video jadi atau gagal. */
async function perbaruiProgres() {
  for (const p of listProjects().filter((x) => x.dariTelegram && x.telegramProgres)) {
    const chat = p.telegramChat ?? chatDiizinkan()[0];
    if (!chat) continue;
    const teks = teksProgres(p);
    if (progresTerakhir.get(p.id) === teks) continue;
    progresTerakhir.set(p.id, teks);
    await panggil("editMessageText", { chat_id: chat, message_id: p.telegramProgres, text: teks }).catch((e) => {
      if (!/not modified/i.test((e as Error).message)) console.warn(`[telegram] ${(e as Error).message}`);
    });
    if (selesaiDibuat(p) || p.status === "gagal") {
      progresTerakhir.delete(p.id);
      await updateProject(p.id, (x) => void (x.telegramProgres = undefined));
    }
  }
}

// ---------- galeri produk ----------

interface Calon {
  nama: string;
  harga?: string;
  link?: string;
  keunggulan?: string;
  /** foto (path absolut) */
  foto: string[];
  /** file di folder galeri produk; deskripsi AI ditulis dari foto ini kalau belum ada */
  galeri?: ItemGaleri;
  tampilan?: "2d" | "foto";
}

/** Folder galeri produk + produk proyek lama yang fotonya bukan dari galeri (mis. dikirim lewat Telegram). */
export function galeriProduk(): Calon[] {
  const daftar: Calon[] = isiGaleri()
    .filter((g) => !g.terlarang)
    .map((g) => ({ nama: g.nama, harga: g.harga, link: g.link, keunggulan: g.keunggulan, foto: [g.path], galeri: g }));
  const ada = new Set(daftar.map((c) => c.nama.toLowerCase()));
  for (const p of listProjects()) {
    const pr = p.produk;
    if (p.format !== "afiliasi" || !pr?.nama || pr.sumberGaleri || ada.has(pr.nama.trim().toLowerCase())) continue;
    const foto = (pr.foto ?? []).map((f) => path.join(projectDir(p.id), f)).filter((f) => /\.(jpe?g|png|webp)$/i.test(f) && fs.existsSync(f));
    if (!foto.length) continue;
    ada.add(pr.nama.trim().toLowerCase());
    daftar.push({ nama: pr.nama.trim(), harga: pr.harga, link: pr.link, keunggulan: pr.keunggulan, foto, tampilan: pr.tampilanProduk });
  }
  return daftar.sort((a, b) => a.nama.localeCompare(b.nama));
}

/** Buat proyek afiliasi baru, salin fotonya, lalu masukkan antrean tayang otomatis. */
async function buatProyek(produk: ProdukAfiliasi, arahan: string, foto: { file: string; hapusAsal?: boolean }[]): Promise<Project> {
  const p = await createProject("afiliasi", arahan || produk.nama, "komersial", 1, "antigravity", undefined, { ...produk, foto: undefined, nomor: undefined });
  const dir = projectDir(p.id);
  fs.mkdirSync(dir, { recursive: true });
  const nama: string[] = [];
  for (const f of foto) {
    const tujuan = `produk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}${path.extname(f.file).toLowerCase() || ".jpg"}`;
    if (f.hapusAsal) fs.renameSync(f.file, path.join(dir, tujuan));
    else fs.copyFileSync(f.file, path.join(dir, tujuan));
    nama.push(tujuan);
  }
  await updateProject(p.id, (x) => {
    x.produk = { ...(x.produk ?? { nama: produk.nama }), foto: nama };
    x.dariTelegram = true;
    x.autoSelesai = true;
    x.antrean = { masuk: new Date().toISOString() };
    pasangFotoProduk(x);
    addLog(x, "Ratna", `Pesanan dari Telegram${arahan ? `: ${arahan}` : ""}. Dikerjakan sampai siap lalu masuk antrean tayang`);
  });
  activity({ type: "bicara", memberId: "produser", teks: "Pesanan Telegram masuk!" });
  setTimeout(kick, 1500);
  setTimeout(() => void detak(), 4000);
  return getProject(p.id)!;
}

// ---------- foto masuk ----------

async function unduhFile(fileId: string, ke: string): Promise<string> {
  const f = await panggil<{ file_path: string }>("getFile", { file_id: fileId });
  const res = await fetch(`https://api.telegram.org/file/bot${token()}/${f.file_path}`, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`Gagal mengunduh foto dari Telegram (${res.status})`);
  const tujuan = `${ke}${path.extname(f.file_path).toLowerCase() || ".jpg"}`;
  fs.writeFileSync(tujuan, Buffer.from(await res.arrayBuffer()));
  return tujuan;
}

const mimeDari = (f: string) => (/\.png$/i.test(f) ? "image/png" : /\.webp$/i.test(f) ? "image/webp" : "image/jpeg");

/**
 * Pesanan dari Telegram: produk digambar 2D & diperagakan dalam animasi (bawaan).
 * Foto asli beranimasi hanya kalau diminta, mis. "pakai foto asli".
 */
const tampilanDari = (teks: string): "2d" | "foto" =>
  /foto\s*(produk\s*)?(asli|nyata)|pakai\s*foto|realistis/i.test(teks) ? "foto" : "2d";
const NAMA_TAMPILAN = { "2d": "digambar 2D & diperagakan", foto: "foto asli beranimasi" } as const;

/** Foto + keterangan → produk baru. Deskripsi produk ditulis AI dari foto. */
async function pesananFoto(chat: number, pesan: Pesan[]) {
  const keterangan = pesan.map((m) => m.caption ?? "").join(" ").trim();
  const sementara = path.join(projectDir("_telegram"));
  fs.mkdirSync(sementara, { recursive: true });
  const file: string[] = [];
  for (const m of pesan) {
    const id = m.photo?.length ? m.photo.reduce((a, b) => (a.width * a.height >= b.width * b.height ? a : b)).file_id : m.document?.mime_type?.startsWith("image/") ? m.document.file_id : undefined;
    if (id) file.push(await unduhFile(id, path.join(sementara, `${Date.now()}-${file.length}`)));
  }
  if (!file.length) return void (await kirim(chat, "Fotonya tidak terbaca. Kirim sebagai foto (bukan file), ya."));
  await kirim(chat, `📸 ${file.length} foto diterima. Sebentar, deskripsi produknya sedang ditulis...`);

  const gambar: GambarAi[] = file.slice(0, 4).map((f) => ({ mime: mimeDari(f), data: fs.readFileSync(f).toString("base64") }));
  const r = await generateJson<{ nama: string; harga?: string; link?: string; keunggulan: string; arahan?: string }>(
    `Kamu membantu pemilik toko/afiliator Shopee membuat video promosi produk. Lihat foto produk terlampir dan keterangan dari pemilik di bawah.
Keterangan pemilik: """${keterangan || "(kosong)"}"""

Tugas:
1. "nama": nama produk. Pakai nama dari keterangan kalau ada; kalau tidak, baca dari kemasan/foto (singkat, sesuai merek di kemasan).
2. "harga": harga kalau disebut di keterangan (mis. "250rb" → "250.000"), kalau tidak ada kosongkan.
3. "link": tautan (https://...) kalau ada di keterangan, kalau tidak kosongkan.
4. "keunggulan": 3–6 poin keunggulan dan cara pakai, hanya dari yang TERLIHAT di foto/kemasan atau disebut pemilik. Jangan mengarang angka, sertifikasi, atau klaim kesehatan/medis. Untuk suplemen/kosmetik pakai kata "membantu", "mendukung", "merawat"; jangan "menyembuhkan", "menghilangkan", "memutihkan". Bahasa Indonesia, satu poin per baris diawali "• ".
5. "arahan": sudut/ide video yang diminta pemilik (mis. "hitung harga per saset", "kado hari ibu"), tanpa nama produk. Kosongkan kalau tidak ada.

Balas JSON: {"nama": string, "harga": string, "link": string, "keunggulan": string, "arahan": string}`,
    gambar,
  );
  const nama = (r.nama || keterangan.split(/[,\n]/)[0] || "Produk").trim().slice(0, 160);
  const link = r.link && /^https:\/\/\S+$/.test(r.link.trim()) ? r.link.trim() : undefined;
  const p = await buatProyek(
    { nama, harga: r.harga?.trim() || undefined, keunggulan: r.keunggulan?.trim().slice(0, 1000) || undefined, cta: "cek link produk di bio", link, tampilanProduk: tampilanDari(keterangan) },
    (r.arahan ?? "").trim().slice(0, 300),
    file.map((f) => ({ file: f, hapusAsal: true })),
  );
  await kirim(
    chat,
    `✅ Pesanan dibuat: ${nama}${r.arahan ? `\nSudut: ${r.arahan}` : ""}${r.harga ? `\nHarga: Rp${r.harga}` : "\nHarga: belum ada (tulis di keterangan berikutnya, mis. \"250rb\")"}${link ? "" : "\nLink: belum ada, isi di Kantor supaya masuk etalase"}\n\nDeskripsi dari AI:\n${r.keunggulan}\n\n${keteranganAntrean(p.id)}`,
  );
  await mulaiProgres(chat, p.id);
}

function keteranganAntrean(id: string): string {
  const j = getSettings().jadwal;
  const no = daftarAntrean().findIndex((p) => p.id === id) + 1;
  if (!j.aktif) return `Masuk antrean #${no}. Jadwal tayang otomatis sedang MATI: video tetap dibuat dan dikirim ke sini, tapi tidak tayang sendiri sampai jadwal dinyalakan di Kantor.`;
  return `Masuk antrean #${no}, tayang tiap ${j.tiapHari} hari jam ${j.jam} WIB ke ${j.platform.map((k) => NAMA_PLATFORM[k]).join(", ")}. Videonya dikirim ke sini dulu begitu jadi.`;
}

// ---------- teks masuk ----------

const BANTUAN = `Cukup ketik perintah, foto produk diambil dari galeri Kantor. Contoh:
"buat video LVN Collagenia 250rb sudut kado hari ibu"
"bikin 3 video LVN Day Cream: kulit kusam, kerja kantoran, harga per hari"
"video Spirulina"

Harga boleh ditulis di perintah (mis. 250rb); kalau tidak, dipakai harga yang tersimpan.
Produk digambar 2D & diperagakan dalam animasi. Mau pakai foto asli produk? Tambahkan "pakai foto asli".

Perintah:
/produk — semua produk di galeri
/produk lvn — cari produk
/antrean — antrean tayang
/bantuan — pesan ini

(Produk baru di luar galeri: kirim fotonya + nama.)`;

/** Daftar produk untuk dibaca di Telegram (dibatasi supaya muat satu pesan). */
function daftarProduk(g: Calon[], cari: string): string {
  const kata = cari.toLowerCase().split(/\s+/).filter(Boolean);
  const cocok = kata.length ? g.filter((c) => kata.every((k) => c.nama.toLowerCase().includes(k))) : g;
  if (!cocok.length) return `Tidak ada produk yang cocok dengan "${cari}".`;
  const baris = cocok.slice(0, 80).map((c) => `• ${c.nama}${c.harga ? ` (Rp${c.harga})` : ""}`);
  return `${cocok.length} produk${kata.length ? ` cocok "${cari}"` : " di galeri"}:\n${baris.join("\n")}${cocok.length > 80 ? `\n…dan ${cocok.length - 80} lagi. Persempit, mis. /produk lvn` : ""}`;
}

async function pesananTeks(chat: number, teks: string) {
  const t = teks.trim();
  if (/^\/(start|bantuan|help)\b/i.test(t)) return void (await kirim(chat, BANTUAN));
  const g = galeriProduk();
  const mProduk = t.match(/^\/produk\b\s*(.*)$/i);
  if (mProduk) return void (await kirim(chat, g.length ? daftarProduk(g, mProduk[1]) : `Galeri produk kosong. Salin foto produk ke folder ${dirGaleri()} di server.`));
  if (/^\/antrean\b/i.test(t)) {
    const a = daftarAntrean();
    if (!a.length) return void (await kirim(chat, "Antrean kosong."));
    return void (await kirim(
      chat,
      `Antrean tayang (${getSettings().jadwal.aktif ? "jadwal aktif" : "jadwal MATI"}):\n${a
        .map((p, i) => `${i + 1}. ${p.naskah?.judulKerja || p.produk?.nama || p.ide} — ${p.antrean!.tayang ? `tayang ${waktuWib(new Date(p.antrean!.tayang).getTime())}` : p.status === "gagal" ? "gagal, cek Kantor" : "sedang dibuat / menunggu giliran"}`)
        .join("\n")}`,
    ));
  }

  const terlarang = isiGaleri().filter((x) => x.terlarang);
  // Gemini kadang lambat (lebih dari semenit); beri tanda pesanan diterima supaya tidak dikira bot mati
  await kirim(chat, "⏳ Pesanan diterima, sedang dibaca...").catch(() => {});
  const r = await generateJson<{ produk: number; terlarang: boolean; harga: string; link: string; jumlah: number; arahan: string[] }>(
    `Pemilik kanal mengirim pesan ke bot pembuat video promosi produk. Tentukan produk mana yang dimaksud dan sudut/ide video yang diminta.
Daftar produk (nomor: nama):
${g.map((x, i) => `${i + 1}: ${x.nama}`).join("\n") || "(kosong)"}

Produk yang TIDAK boleh dibuatkan video (rokok elektrik/cairan nikotin): ${terlarang.map((x) => x.nama).join(", ") || "-"}

Pesan: """${t.slice(0, 800)}"""

Aturan:
- "produk": nomor produk dari daftar yang paling cocok dengan pesan (nama boleh tidak persis, mis. "collagenia" = "LVN Collagenia" bila ada); 0 kalau tidak ada yang cocok atau pesan bukan permintaan membuat video.
- "terlarang": true kalau yang diminta termasuk produk yang tidak boleh dibuatkan video.
- "harga": harga kalau disebut di pesan (mis. "250rb" → "250.000"), selain itu "".
- "link": tautan https kalau ada di pesan, selain itu "".
- "jumlah": banyak video yang DIMINTA TEGAS di pesan (mis. "3 video", "dua video", atau daftar sudut A, B, C → 3). Kalau tidak disebut, 1. Jangan menambah video sendiri. Maksimal 5.
- "arahan": tepat sebanyak "jumlah", satu sudut/ide per video, memakai kata-kata pemilik (mis. "untuk ibu rumah tangga" → ["untuk ibu rumah tangga"]). Jangan mengarang sasaran atau klaim baru (mis. sebelum–sesudah) yang tidak diminta. Kalau diminta beberapa video tanpa sudut, isi sudut berbeda yang menarik. Kalau satu video tanpa sudut, [""].
Balas JSON: {"produk": number, "terlarang": boolean, "harga": string, "link": string, "jumlah": number, "arahan": string[]}`,
  );
  if (r.terlarang) {
    return void (await kirim(chat, "Produk rokok elektrik / cairan nikotin tidak bisa dibuatkan video: promosinya dilarang di TikTok, Instagram, Facebook, dan YouTube, jadi akunmu bisa kena sanksi."));
  }
  const pilih = g[(r.produk ?? 0) - 1];
  if (!pilih) {
    return void (await kirim(chat, `Produknya belum ketemu. Cek nama di /produk (bisa dicari, mis. /produk collagen), lalu ketik lagi.`));
  }
  const harga = r.harga?.trim() || pilih.harga;
  const link = r.link && /^https:\/\/\S+$/.test(r.link.trim()) ? r.link.trim() : pilih.link;
  if (!pilih.keunggulan && pilih.galeri) await kirim(chat, `✍️ Menulis deskripsi ${pilih.nama} dari fotonya...`);
  const keunggulan = pilih.galeri ? await deskripsiGaleri(pilih.galeri) : pilih.keunggulan;
  const jumlah = Math.min(5, Math.max(1, Math.round(Number(r.jumlah) || 1)));
  const arahan = Array.from({ length: jumlah }, (_, i) => String(r.arahan?.[i] ?? ""));
  const baru: string[] = [];
  for (const a of arahan) {
    const p = await buatProyek(
      { nama: pilih.nama, harga, link, keunggulan, cta: "cek link produk di bio", tampilanProduk: tampilanDari(t), sumberGaleri: pilih.galeri?.file },
      a.trim().slice(0, 300),
      pilih.foto.map((file) => ({ file })),
    );
    baru.push(p.id);
  }
  const terakhir = daftarAntrean().at(-1);
  await kirim(
    chat,
    `✅ ${arahan.length} video ${pilih.nama} dipesan:\n${arahan.map((a) => `• ${a.trim() || "sudut bebas"}`).join("\n")}\nTampilan produk: ${NAMA_TAMPILAN[tampilanDari(t)]}\n\nHarga: ${harga ? `Rp${harga}` : "belum ada (tulis di perintah, mis. 250rb)"}${link ? "" : "\nLink: belum ada, isi di Kantor supaya masuk etalase"}${keunggulan ? `\n\nDeskripsi:\n${keunggulan}` : ""}\n\n${terakhir ? keteranganAntrean(terakhir.id) : ""}`,
  );
  for (const id of baru) await mulaiProgres(chat, id);
}

async function tombolDitekan(q: NonNullable<Update["callback_query"]>) {
  const [aksi, id] = (q.data ?? "").split(":");
  let jawab = "";
  try {
    if (aksi === "keluar") {
      await aturAntrean(id, "keluar");
      jawab = "Dikeluarkan dari antrean, tidak akan tayang otomatis.";
    } else if (aksi === "sekarang") {
      await updateProject(id, (x) => {
        if (x.antrean && !x.antrean.selesai) x.antrean.tayang = new Date().toISOString();
        addLog(x, "Kamu", "Minta tayang sekarang lewat Telegram");
      });
      setTimeout(() => void detak(), 500);
      jawab = "Oke, diunggah sekarang. Kabarnya menyusul.";
    }
  } catch (e) {
    jawab = (e as Error).message;
  }
  await panggil("answerCallbackQuery", { callback_query_id: q.id, text: jawab.slice(0, 190) }).catch(() => {});
  if (jawab && q.message) await kirim(q.message.chat.id, jawab).catch(() => {});
}

// ---------- putaran utama ----------

/** foto album datang sebagai beberapa pesan dengan media_group_id yang sama */
const sudahDitolak = new Set<number>();
const album = new Map<string, { pesan: Pesan[]; timer: NodeJS.Timeout }>();

async function tangani(u: Update) {
  if (u.callback_query) {
    if (!diizinkan(u.callback_query.message?.chat.id)) return;
    return tombolDitekan(u.callback_query);
  }
  const m = u.message;
  if (!m) return;
  const chat = m.chat.id;
  if (!chatDiizinkan().length) {
    return void (await kirim(chat, `Bot belum dikunci ke pemilik. Isi TELEGRAM_CHAT_ID=${chat} di .env server, lalu restart Kantor.`));
  }
  if (!diizinkan(chat)) {
    // cukup sekali per chat, supaya orang asing tidak bisa membuat bot terus membalas
    if (sudahDitolak.has(chat)) return;
    sudahDitolak.add(chat);
    const siapa = [m.from?.first_name, m.from?.username ? `@${m.from.username}` : ""].filter(Boolean).join(" ");
    console.log(`[telegram] chat ${chat} (${siapa}) minta akses`);
    return void (await kirim(chat, `Kamu belum punya akses ke bot ini.\nID chat kamu: ${chat}\nKirim ID ini ke pemilik Kantor supaya ditambahkan.`));
  }

  const kerjakan = async (f: () => Promise<void>) => {
    try {
      await f();
    } catch (e) {
      await kirim(chat, `⚠️ ${(e as Error).message.slice(0, 500)}`).catch(() => {});
    }
  };
  if (m.photo?.length || m.document?.mime_type?.startsWith("image/")) {
    if (!m.media_group_id) return kerjakan(() => pesananFoto(chat, [m]));
    const a = album.get(m.media_group_id);
    if (a) clearTimeout(a.timer);
    const pesan = [...(a?.pesan ?? []), m];
    album.set(m.media_group_id, {
      pesan,
      timer: setTimeout(() => {
        album.delete(m.media_group_id!);
        void kerjakan(() => pesananFoto(chat, pesan));
      }, 2500),
    });
    return;
  }
  if (m.text) return kerjakan(() => pesananTeks(chat, m.text!));
}

export function mulaiTelegram() {
  if (!telegramAktif()) return;
  dengarKabar(teruskanKabar);
  setInterval(() => void perbaruiProgres().catch((e) => console.warn(`[telegram] ${(e as Error).message}`)), MENIT);
  let offset = 0;
  const putar = async () => {
    for (;;) {
      try {
        const upd = await panggil<Update[]>("getUpdates", { offset, timeout: 50, allowed_updates: ["message", "callback_query"] }, 65_000);
        for (const u of upd) {
          offset = u.update_id + 1;
          void tangani(u).catch((e) => console.warn(`[telegram] ${(e as Error).message}`));
        }
      } catch (e) {
        console.warn(`[telegram] ${(e as Error).message}`);
        await new Promise((r) => setTimeout(r, 10_000));
      }
    }
  };
  void putar();
  console.log("Bot Telegram aktif");
}
