/**
 * Alur produksi: tiap tahap dikerjakan satu karyawan. Satu karyawan hanya memegang
 * satu proyek dalam satu waktu; proyek lain menunggu di antrean.
 */
import { memberForStage, memberById, type StageId } from "../src/shared/team.ts";
import { STAGES, type Project } from "../src/shared/types.ts";
import { activity } from "./events.ts";
import { GeminiSibuk } from "./ai.ts";
import { kabarkan } from "./kabar.ts";
import { projectDir } from "./editor.ts";
import path from "node:path";
import { addLog, getProject, getSettings, listProjects, updateProject } from "./store.ts";

export interface StageResult {
  apply: (p: Project) => void;
  pesan: string;
  /** true = tahap ini butuh tindakanmu sebelum lanjut */
  tunggu?: boolean;
  /** true = proyek ini selesai di tahap ini (mis. sudah dipecah jadi proyek per part) */
  selesai?: boolean;
  /** dijalankan setelah hasil disimpan (mis. membuat proyek lain) */
  sesudah?: () => Promise<void>;
}

export interface StageDef {
  status: string;
  run: (p: Project) => Promise<StageResult>;
  /** pesan galat bila tahap belum boleh dilanjutkan */
  siap?: (p: Project) => string | null;
  /** dipanggil saat kamu menekan "Lanjut" dari tahap ini */
  saatLanjut?: (p: Project) => Promise<void> | void;
}

const defs: Partial<Record<StageId, StageDef>> = {};
const busy = new Set<string>();

/** Proyek yang ditunda karena Gemini sibuk: id -> { kapan boleh dicoba, sudah berapa kali } */
const tunda = new Map<string, { sampai: number; kali: number }>();
const MAKS_ULANG = 5;
const JEDA_ULANG_MS = [60_000, 120_000, 180_000, 300_000, 300_000];

export function registerStage(stage: StageId, def: StageDef) {
  defs[stage] = def;
}

export const nextStage = (s: StageId): StageId | null => {
  const i = STAGES.findIndex((x) => x.id === s);
  return STAGES[i + 1]?.id ?? null;
};

export function kick() {
  const antre = listProjects()
    .filter((p) => p.status === "antre")
    .reverse();
  for (const p of antre) {
    const def = defs[p.tahap];
    if (!def) continue;
    const t = tunda.get(p.id);
    if (t && Date.now() < t.sampai) continue;
    const m = memberForStage(p.tahap);
    if (busy.has(m.id)) continue;
    busy.add(m.id);
    void jalankan(p.id, p.tahap, def, m.id).finally(() => {
      busy.delete(m.id);
      setTimeout(kick, 400);
    });
  }
}

async function jalankan(id: string, stage: StageId, def: StageDef, memberId: string) {
  const m = memberById(memberId)!;
  try {
    const p = await updateProject(id, (x) => {
      x.status = "jalan";
      x.galat = undefined;
    });
    activity({ type: "kerja", memberId, status: def.status });
    // jeda minimum supaya karyawan sempat terlihat bekerja di kantor
    const minimum = new Promise((r) => setTimeout(r, 4000 + Math.random() * 3000));
    const [hasil] = await Promise.all([def.run(structuredClone(p)), minimum]);
    if (!getProject(id)) return;
    let pindahKe: StageId | null = null;
    await updateProject(id, (x) => {
      if (x.tahap !== stage) return;
      hasil.apply(x);
      addLog(x, m.nama, hasil.pesan);
      if (hasil.selesai) {
        x.status = "selesai";
      } else if (hasil.tunggu || !getSettings().otomatis) {
        x.status = "menunggu-kamu";
      } else {
        pindahKe = nextStage(stage);
        if (pindahKe) {
          x.tahap = pindahKe;
          x.status = "antre";
        } else {
          x.status = "selesai";
        }
      }
    });
    tunda.delete(id);
    await hasil.sesudah?.();
    activity({ type: "selesai-kerja", memberId });
    setujuiOtomatis(id);
    if (pindahKe) serah(memberId, pindahKe, hasil.pesan);
    else activity({ type: "bicara", memberId, teks: hasil.tunggu ? "Giliranmu, Bos!" : "Beres!" });
  } catch (e) {
    const pesan = e instanceof Error ? e.message : String(e);
    activity({ type: "selesai-kerja", memberId });
    const kali = (tunda.get(id)?.kali ?? 0) + 1;
    if (e instanceof GeminiSibuk && kali <= MAKS_ULANG && getProject(id)) {
      const jeda = JEDA_ULANG_MS[kali - 1];
      tunda.set(id, { sampai: Date.now() + jeda, kali });
      setTimeout(kick, jeda + 500);
      activity({ type: "bicara", memberId, teks: "Gemini penuh, ngopi dulu..." });
      await updateProject(id, (x) => {
        x.status = "antre";
        x.galat = undefined;
        addLog(x, m.nama, `Gemini sedang penuh, dicoba lagi ${jeda / 60000} menit lagi (percobaan ${kali}/${MAKS_ULANG})`);
      });
      return;
    }
    tunda.delete(id);
    activity({ type: "bicara", memberId, teks: "Waduh, ada kendala..." });
    if (getProject(id)) {
      await updateProject(id, (x) => {
        x.status = "gagal";
        x.galat = pesan;
        addLog(x, m.nama, `Gagal: ${pesan}`);
      });
      const p = getProject(id);
      if (perluKabar(p)) kabarkan({ proyekId: id, teks: `❌ Gagal di tahap ${STAGES.find((s) => s.id === stage)?.nama}: ${judulKabar(p!)}\n${pesan.slice(0, 300)}\nBuka Kantor untuk mencoba ulang.` });
    }
  }
}

const judulKabar = (p: Project) => p.naskah?.judulKerja || p.produk?.nama || p.ide || p.id;
/** Proyek dari Telegram / antrean tayang: kendala dikabarkan supaya tidak diam-diam berhenti. */
const perluKabar = (p?: Project) => Boolean(p && (p.dariTelegram || (p.antrean && !p.antrean.selesai)));

function serah(dari: string, ke: StageId, label: string) {
  const tujuan = memberForStage(ke);
  activity({ type: "serah", dari, ke: tujuan.id, label: label.length > 28 ? `${label.slice(0, 26)}…` : label });
}

/** Batas "selesaikan": berhenti di tahap Unggah, karena mengunggah ke akunmu tetap keputusanmu. */
export const TAHAP_AKHIR_OTOMATIS: StageId = "unggah";

/**
 * Proyek yang diminta "selesaikan": tahap yang menunggu persetujuan langsung disetujui,
 * sampai tinggal unggah. Kalau tidak bisa disetujui (mis. klip belum ada), mode otomatis dimatikan dan dicatat.
 */
export function setujuiOtomatis(id: string) {
  const p = getProject(id);
  if (!p?.autoSelesai || p.status !== "menunggu-kamu") return;
  if (STAGES.findIndex((s) => s.id === p.tahap) >= STAGES.findIndex((s) => s.id === TAHAP_AKHIR_OTOMATIS)) {
    void updateProject(id, (x) => {
      x.autoSelesai = undefined;
      addLog(x, "Ratna", "Selesai otomatis: video & caption siap, tinggal pilih platform untuk diunggah");
    });
    // kalau jadwal tayang aktif dan proyek ada di antrean, kabar "siap" dikirim jadwal beserta jam tayangnya
    const lewatJadwal = getSettings().jadwal?.aktif && p.antrean && !p.antrean.selesai;
    if (p.dariTelegram && !lewatJadwal && p.video) {
      kabarkan({
        proyekId: id,
        teks: `🎬 Video siap: ${judulKabar(p)}\n${p.antrean ? "Jadwal tayang otomatis sedang mati, nyalakan di Kantor supaya tayang sendiri." : "Unggah dari Kantor, atau ketik \"tayangkan\" untuk memasukkannya ke antrean."}`,
        video: path.join(projectDir(id), path.basename(p.video.file)),
      });
    }
    activity({ type: "bicara", memberId: "produser", teks: "Siap diunggah, Bos!" });
    return;
  }
  setTimeout(() => {
    lanjut(id).catch((e) =>
      updateProject(id, (x) => {
        x.autoSelesai = undefined;
        addLog(x, "Ratna", `Selesai otomatis berhenti: ${(e as Error).message}`);
        if (perluKabar(x)) kabarkan({ proyekId: id, teks: `⏸ Berhenti: ${judulKabar(x)}\n${(e as Error).message}` });
      }),
    );
  }, 1500);
}

/** Tombol "Lanjut": konfirmasi tahap sekarang lalu pindah ke tahap berikutnya. */
export async function lanjut(id: string) {
  const p = getProject(id);
  if (!p) throw new Error("Proyek tidak ditemukan");
  if (p.status === "jalan") throw new Error("Tahap ini masih dikerjakan");
  const def = defs[p.tahap];
  const belum = def?.siap?.(p);
  if (belum) throw new Error(belum);
  await def?.saatLanjut?.(p);
  const dari = memberForStage(p.tahap);
  const ke = nextStage(p.tahap);
  const hasil = await updateProject(id, (x) => {
    addLog(x, "Kamu", `Menyetujui tahap ${STAGES.find((s) => s.id === x.tahap)?.nama}`);
    if (ke) {
      x.tahap = ke;
      x.status = "antre";
    } else {
      x.status = "selesai";
    }
  });
  if (ke) serah(dari.id, ke, "Lanjut!");
  kick();
  return hasil;
}

/** Ulangi tahap tertentu (misal minta naskah baru). */
export async function ulang(id: string, stage: StageId) {
  const p = getProject(id);
  if (!p) throw new Error("Proyek tidak ditemukan");
  if (p.status === "jalan") throw new Error("Tunggu tahap yang sedang jalan selesai dulu");
  const urutan = STAGES.findIndex((s) => s.id === stage);
  if (urutan < 0 || urutan > STAGES.findIndex((s) => s.id === p.tahap)) throw new Error("Tahap belum dicapai");
  tunda.delete(id);
  const hasil = await updateProject(id, (x) => {
    x.tahap = stage;
    x.status = defs[stage] ? "antre" : "menunggu-kamu";
    x.galat = undefined;
    addLog(x, "Kamu", `Minta ulang tahap ${STAGES[urutan].nama}`);
  });
  kick();
  return hasil;
}
