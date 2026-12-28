/**
 * Tayang otomatis. Proyek di antrean (urut waktu masuk) dibuat sampai siap unggah tanpa menunggu persetujuan,
 * lalu dijadwalkan tayang di jam yang ditentukan, tiap `tiapHari` hari, ke platform pilihan.
 * Begitu video siap, waktu tayangnya ditetapkan dan dikabarkan; pemilik bisa mengeluarkannya dari antrean
 * sebelum jam tayang kalau belum cocok.
 */
import path from "node:path";
import { projectDir } from "./editor.ts";
import { kabarkan } from "./kabar.ts";
import { lanjut, setujuiOtomatis } from "./pipeline.ts";
import { mulaiUnggah, platformStatus } from "./routes/social.ts";
import { addLog, getProject, getSettings, listProjects, updateProject, updateSettings } from "./store.ts";
import { NAMA_PLATFORM, STAGES, type Platform, type Project } from "../src/shared/types.ts";

const MENIT = 60_000;
const HARI = 24 * 60 * MENIT;
const WIB = 7 * 60 * MENIT;
/** proyek teratas yang dikerjakan bersamaan, supaya selalu ada stok video tanpa membebani server */
const STOK = 2;

const urutan = (s: Project["tahap"]) => STAGES.findIndex((x) => x.id === s);
const judul = (p: Project) => p.naskah?.judulKerja || p.produk?.nama || p.ide || p.id;

/** Daftar antrean yang belum tayang, urut waktu masuk. */
export const daftarAntrean = () =>
  listProjects()
    .filter((p) => p.antrean && !p.antrean.selesai)
    .sort((a, b) => a.antrean!.masuk.localeCompare(b.antrean!.masuk));

/** Waktu pertama (ms) >= `dari` yang jatuh pada jam "HH:MM" WIB. */
function jamBerikut(dari: number, jam: string): number {
  const [h, m] = jam.split(":").map(Number);
  const d = new Date(dari + WIB);
  let t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h || 0, m || 0) - WIB;
  if (t < dari) t += HARI;
  return t;
}

/** Jadwal tayang berikutnya menurut tayang terakhir. Telat kurang dari 2 jam masih dianggap tepat waktu. */
export function slotBerikut(): number {
  const j = getSettings().jadwal;
  const sekarang = Date.now();
  const slot = j.terakhir ? jamBerikut(new Date(j.terakhir).getTime() + j.tiapHari * HARI - 12 * 60 * MENIT, j.jam) : jamBerikut(sekarang, j.jam);
  return slot >= sekarang - 2 * 60 * MENIT ? slot : jamBerikut(sekarang, j.jam);
}

export const waktuWib = (ms: number) =>
  new Date(ms).toLocaleString("id-ID", { timeZone: "Asia/Jakarta", weekday: "long", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) + " WIB";

const siapTayang = (p: Project) => urutan(p.tahap) >= urutan("unggah") && Boolean(p.video && p.paket) && p.status !== "jalan";

/** Opsi unggah untuk tayang otomatis: langsung publik. */
const OPSI: Record<Platform, Record<string, string>> = {
  youtube: { privasi: "public" },
  tiktok: { privasi: "OTOMATIS" },
  instagram: {},
  facebook: {},
};

let sibuk = false;

export async function detak() {
  if (sibuk) return;
  sibuk = true;
  try {
    const j = getSettings().jadwal;
    if (!j?.aktif) return;
    const antre = daftarAntrean();

    // produksi: proyek teratas yang belum gagal dikerjakan sampai siap unggah
    for (const p of antre.filter((x) => x.status !== "gagal").slice(0, STOK)) {
      if (urutan(p.tahap) >= urutan("unggah")) continue;
      if (!p.autoSelesai) {
        await updateProject(p.id, (x) => {
          x.autoSelesai = true;
          addLog(x, "Ratna", "Mulai dikerjakan untuk tayang otomatis");
        });
      }
      if (getProject(p.id)?.status === "menunggu-kamu") setujuiOtomatis(p.id);
    }

    // tayang: proyek siap pertama di antrean
    const p = antre.find(siapTayang);
    if (!p) return;
    if (!p.antrean!.tayang) {
      const tayang = slotBerikut();
      await updateProject(p.id, (x) => {
        x.antrean!.tayang = new Date(tayang).toISOString();
        addLog(x, "Ratna", `Dijadwalkan tayang otomatis ${waktuWib(tayang)}`);
      });
      kabarkan({
        proyekId: p.id,
        teks: `🎬 Video siap: ${judul(p)}\nTayang otomatis ${waktuWib(tayang)} ke ${j.platform.map((k) => NAMA_PLATFORM[k]).join(", ")}.\nKalau belum cocok, keluarkan dari antrean sebelum jam itu.`,
        video: path.join(projectDir(p.id), path.basename(p.video!.file)),
      });
      return;
    }
    if (Date.now() < new Date(p.antrean!.tayang).getTime()) return;

    const status = await platformStatus();
    const target = j.platform.filter((k) => status[k]?.siap && !p.unggahan.some((u) => u.platform === k && u.status === "berhasil"));
    const hasil: { k: Platform; ok: boolean }[] = [];
    for (const k of target) {
      const terkini = getProject(p.id);
      if (!terkini) return;
      try {
        const { selesai } = await mulaiUnggah(terkini, k, OPSI[k]);
        hasil.push({ k, ok: await selesai });
      } catch (e) {
        hasil.push({ k, ok: false });
        await updateProject(p.id, (x) => addLog(x, "Putri", `Gagal unggah otomatis ke ${NAMA_PLATFORM[k]}: ${(e as Error).message}`));
      }
    }
    const akhir = getProject(p.id);
    if (!akhir) return;
    const berhasil = akhir.unggahan.filter((u) => u.status === "berhasil" && j.platform.includes(u.platform));
    const gagal = hasil.filter((h) => !h.ok).map((h) => NAMA_PLATFORM[h.k]);
    const belumTerhubung = j.platform.filter((k) => !status[k]?.siap).map((k) => NAMA_PLATFORM[k]);

    if (!berhasil.length) {
      // semua gagal (mis. akun terputus): coba lagi besok di jam yang sama
      const besok = jamBerikut(Date.now() + MENIT, j.jam);
      await updateProject(p.id, (x) => {
        x.antrean!.tayang = new Date(besok).toISOString();
        addLog(x, "Putri", `Tayang otomatis gagal di semua platform, dicoba lagi ${waktuWib(besok)}`);
      });
      kabarkan({ proyekId: p.id, teks: `⚠️ Gagal tayang: ${judul(p)}\nSemua platform gagal${belumTerhubung.length ? ` (belum terhubung: ${belumTerhubung.join(", ")})` : ""}. Dicoba lagi ${waktuWib(besok)}.` });
      return;
    }
    const sekarang = new Date().toISOString();
    await updateProject(p.id, (x) => {
      x.antrean!.selesai = sekarang;
      x.autoSelesai = undefined;
      addLog(x, "Putri", `Tayang otomatis selesai: ${berhasil.map((u) => NAMA_PLATFORM[u.platform]).join(", ")}`);
    });
    await updateSettings({ jadwal: { ...getSettings().jadwal, terakhir: sekarang } });
    const baris = berhasil.map((u) => `✅ ${NAMA_PLATFORM[u.platform]}${u.url ? `: ${u.url}` : ""}${u.pesan ? ` (${u.pesan})` : ""}`);
    if (gagal.length) baris.push(`❌ Gagal: ${gagal.join(", ")} (cek di Kantor)`);
    if (belumTerhubung.length) baris.push(`⏸ Belum terhubung: ${belumTerhubung.join(", ")}`);
    const berikut = daftarAntrean().length;
    kabarkan({
      proyekId: p.id,
      teks: `📢 Sudah tayang: ${judul(p)}\n${baris.join("\n")}\n\nTayang berikutnya ${berikut ? waktuWib(slotBerikut()) : "belum ada (antrean kosong)"}.`,
    });
    if (akhir.status === "menunggu-kamu" && akhir.tahap === "unggah") await lanjut(p.id).catch(() => {});
  } catch (e) {
    console.warn(`[jadwal] ${(e as Error).message}`);
  } finally {
    sibuk = false;
  }
}

export function mulaiJadwal() {
  setTimeout(() => void detak(), 20_000);
  setInterval(() => void detak(), 5 * MENIT);
}

/** Masukkan / keluarkan / dahulukan proyek di antrean. */
export async function aturAntrean(id: string, aksi: "masuk" | "keluar" | "duluan") {
  const p = getProject(id);
  if (!p) throw new Error("Proyek tidak ditemukan");
  const hasil = await updateProject(id, (x) => {
    if (aksi === "keluar") {
      x.antrean = undefined;
      x.autoSelesai = undefined;
      addLog(x, "Kamu", "Mengeluarkan dari antrean tayang otomatis");
    } else if (aksi === "masuk") {
      if (x.antrean && !x.antrean.selesai) return;
      x.antrean = { masuk: new Date().toISOString() };
      addLog(x, "Kamu", "Memasukkan ke antrean tayang otomatis");
    } else if (x.antrean) {
      const pertama = daftarAntrean()[0];
      x.antrean.masuk = new Date(Math.min(Date.now(), new Date(pertama?.antrean?.masuk ?? Date.now()).getTime()) - 1000).toISOString();
      x.antrean.tayang = undefined;
      addLog(x, "Kamu", "Mendahulukan di antrean tayang otomatis");
    }
  });
  // proyek yang didahului melepas jadwal tayangnya, supaya yang didahulukan tayang lebih dulu
  if (aksi === "duluan") for (const q of daftarAntrean()) if (q.id !== id && q.antrean?.tayang) await updateProject(q.id, (x) => void (x.antrean!.tayang = undefined));
  setTimeout(() => void detak(), 1000);
  return hasil;
}
