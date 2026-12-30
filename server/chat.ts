/**
 * Chat langsung dengan karyawan (dan Laiza). Gemini menjawab sebagai karyawan itu dan boleh memilih satu aksi kantor:
 * membuat proyek, merevisi naskah, mengulang tahap, atau menyetujui tahap. Aksi dijalankan di server, hasilnya
 * ditambahkan ke balasan supaya kamu tahu apa yang benar-benar terjadi.
 */
import { generateJson } from "./ai.ts";
import { activity } from "./events.ts";
import { TAHAP_AKHIR_OTOMATIS, kick, lanjut, setujuiOtomatis, ulang } from "./pipeline.ts";
import { addLog, createProject, getProject, listProjects, updateProject } from "./store.ts";
import { OWNER, SEKRETARIS, TEAM, memberById } from "../src/shared/team.ts";
import { FORMATS, STAGES, type Format, type Naskah, type Project } from "../src/shared/types.ts";
import type { StageId } from "../src/shared/team.ts";

export interface PesanChat {
  dari: "kamu" | "dia";
  teks: string;
}

interface Aksi {
  jenis: "buat_proyek" | "ubah_naskah" | "ulang_tahap" | "setujui" | "selesaikan" | "tidak_ada";
  format?: string;
  jumlah?: number;
  durasi?: number;
  ide?: string[];
  projectId?: string;
  instruksi?: string;
  tahap?: string;
}

const judul = (p: Project) => p.naskah?.judulKerja ?? p.riset?.topik ?? p.ide ?? "(belum ada judul)";
const jamWib = (iso: string) => new Date(iso).toLocaleString("id-ID", { timeZone: "Asia/Jakarta", weekday: "short", hour: "2-digit", minute: "2-digit" });

/** Ringkasan kantor untuk konteks: proyek terbaru, plus data unggahan & statistik untuk pertanyaan analisis. */
function ringkasKantor(): string {
  return listProjects()
    .slice(0, 40)
    .map((p) => {
      const views = p.statistik.reduce((n, s) => n + s.views, 0);
      const tayang = p.unggahan.filter((u) => u.status === "berhasil").map((u) => `${u.platform} ${jamWib(u.waktu)}`);
      return `- id=${p.id} | ${FORMATS[p.format]?.nama ?? p.format} | "${judul(p)}" | tahap ${p.tahap} (${p.status}) | dibuat ${jamWib(p.dibuat)}${
        tayang.length ? ` | tayang: ${tayang.join(", ")}` : ""
      }${p.statistik.length ? ` | views ${views} (${p.statistik.map((s) => `${s.platform} ${s.views} views/${s.likes} likes/${s.komentar} komen`).join("; ")})` : ""}`;
    })
    .join("\n");
}

function persona(id: string): string {
  if (id === SEKRETARIS.id) {
    return `Kamu Laiza, sekretaris pribadi sekaligus pacar ${OWNER.nama} (pemilik DPO Studio). Bicara hangat, manis, dan perhatian ("sayang" boleh sesekali), tapi tetap rapi dan efisien seperti sekretaris. Kamu bisa menyuruh tim membuat proyek baru, menyetujui tahap, dan merangkum agenda.`;
  }
  const m = memberById(id) ?? TEAM[0];
  return `Kamu ${m.nama}, ${m.role} di DPO Studio, kantor konten video pendek. Tugasmu: ${m.tugas} Bicara santai, akrab, dan profesional ke bosmu ${OWNER.nama}, seperti rekan kerja di kantor kreatif Indonesia.`;
}

const DAFTAR_FORMAT = Object.entries(FORMATS)
  .map(([id, f]) => `${id} (${f.nama})`)
  .join(", ");

export async function chat(memberId: string, pesan: string, riwayat: PesanChat[], proyekAktif?: string): Promise<{ balasan: string; aksi?: string; proyek?: string[] }> {
  const m = memberById(memberId);
  if (!m || m.id === OWNER.id) throw new Error("Karyawan tidak dikenal");
  const aktif = proyekAktif ? getProject(proyekAktif) : undefined;
  const percakapan = riwayat
    .slice(-12)
    .map((r) => `${r.dari === "kamu" ? OWNER.nama : m.nama}: ${r.teks}`)
    .join("\n");

  const keputusan = await generateJson<{ balasan: string; aksi?: Aksi }>(`${persona(m.id)}
Waktu sekarang: ${jamWib(new Date().toISOString())} WIB.

DATA KANTOR (proyek terbaru, waktu dalam WIB):
${ringkasKantor() || "(belum ada proyek)"}
${aktif ? `\nPROYEK YANG SEDANG DIBUKA KIYU: id=${aktif.id} "${judul(aktif)}"${aktif.naskah ? `\nNaskah sekarang:\nHook: ${aktif.naskah.hook}\nNarasi:\n${aktif.naskah.narasi}\nCTA: ${aktif.naskah.cta}` : ""}` : ""}

AKSI yang boleh kamu jalankan (pilih paling banyak SATU, hanya kalau Kiyu jelas memintanya):
- buat_proyek: {format, jumlah (1-5), durasi (60/90/120/180 detik), ide: string[] (opsional, satu ide per proyek; kosongkan supaya Dimas memilih topik sendiri)}. Format yang ada: ${DAFTAR_FORMAT}.
- ubah_naskah: {projectId, instruksi} untuk merevisi hook/narasi/cta. "Proyek ini" = proyek yang sedang dibuka.
- ulang_tahap: {projectId, tahap} untuk mengerjakan ulang satu tahap. Tahap: ${STAGES.map((s) => s.id).join(", ")}.
- setujui: {projectId} untuk menyetujui tahap yang sedang menunggu keputusan Kiyu.
- selesaikan: {format (id format, atau "semua"), projectId (opsional, kalau hanya satu proyek)} untuk menjalankan proyek terus sampai video & caption siap (tinggal unggah), tanpa menunggu persetujuan tiap tahap. Proyek yang gagal dicoba ulang.
- tidak_ada: hanya mengobrol atau menjawab pertanyaan.

Aturan:
- Jawab pertanyaan data (jam ramai, views, topik terbaik) HANYA dari DATA KANTOR di atas. Kalau datanya belum cukup, bilang terus terang dan sarankan cara mengumpulkannya.
- Jangan mengaku sudah melakukan aksi yang tidak kamu pilih. Kalau memilih aksi, balasanmu cukup menyebut bahwa kamu mengerjakannya.
- Kalau permintaan kurang jelas (mis. proyek mana), tanya balik dan pilih tidak_ada.
- Balasan singkat, 1-4 kalimat, bahasa Indonesia sehari-hari, tanpa markdown.

${percakapan ? `Percakapan sebelumnya:\n${percakapan}\n` : ""}${OWNER.nama}: ${pesan}

Balas JSON: {"balasan": string, "aksi": {"jenis": "buat_proyek"|"ubah_naskah"|"ulang_tahap"|"setujui"|"selesaikan"|"tidak_ada", ...field aksinya}}`);

  let balasan = String(keputusan.balasan ?? "").trim() || "Siap!";
  activity({ type: "bicara", memberId: m.id, teks: balasan.slice(0, 40) });
  const a = keputusan.aksi;
  if (!a || !a.jenis || a.jenis === "tidak_ada") return { balasan };

  try {
    const hasil = await jalankan(a, m.nama, aktif);
    return { balasan, aksi: hasil.teks, proyek: hasil.proyek };
  } catch (e) {
    balasan += ` (Tapi gagal: ${(e as Error).message})`;
    return { balasan, aksi: `Gagal: ${(e as Error).message}` };
  }
}

async function jalankan(a: Aksi, oleh: string, aktif?: Project): Promise<{ teks: string; proyek?: string[] }> {
  const target = () => {
    const p = getProject(String(a.projectId ?? "")) ?? aktif;
    if (!p) throw new Error("proyeknya tidak ketemu, buka dulu proyeknya lalu minta lagi");
    return p;
  };
  switch (a.jenis) {
    case "buat_proyek": {
      const format = (a.format && a.format in FORMATS ? a.format : "ide-bermanfaat") as Format;
      const jumlah = Math.min(5, Math.max(1, Math.floor(Number(a.jumlah) || 1)));
      const durasi = [90, 120, 180].includes(Number(a.durasi)) ? Number(a.durasi) : undefined;
      const ide = Array.isArray(a.ide) ? a.ide.map((x) => String(x).slice(0, 500)) : [];
      const dibuat: string[] = [];
      const gaya = format === "afiliasi" ? "komersial" : "animasi-2d";
      for (let i = 0; i < jumlah; i++) {
        const p = await createProject(format, ide[i] ?? "", gaya, 1, "antigravity", durasi);
        await updateProject(p.id, (x) => addLog(x, oleh, "Proyek dibuat lewat chat"));
        dibuat.push(p.id);
      }
      activity({ type: "serah", dari: "produser", ke: "peneliti", label: `${jumlah} proyek baru` });
      setTimeout(kick, 2500);
      return { teks: `${jumlah} proyek ${FORMATS[format].nama} (${durasi ?? 60} detik) dibuat dan masuk antrean`, proyek: dibuat };
    }
    case "ubah_naskah": {
      const p = target();
      if (!p.naskah) throw new Error("proyek ini belum punya naskah");
      if (p.status === "jalan") throw new Error("proyek ini sedang dikerjakan, tunggu selesai dulu");
      const instruksi = String(a.instruksi ?? "").slice(0, 600);
      const baru = await generateJson<Partial<Naskah>>(`Kamu Sari, penulis naskah video pendek ${FORMATS[p.format].nama}.
Revisi naskah ini sesuai instruksi Kiyu. Ubah hanya yang diminta; bagian lain biarkan sama persis.
Instruksi: ${instruksi}

Naskah sekarang:
${JSON.stringify({ judulKerja: p.naskah.judulKerja, hook: p.naskah.hook, narasi: p.naskah.narasi, cta: p.naskah.cta })}

Balas JSON dengan field yang sama: {"judulKerja": string, "hook": string, "narasi": string (baris dipisah "\\n", jumlah baris sama), "cta": string}`);
      const lama = p.naskah;
      const berubah = (["judulKerja", "hook", "narasi", "cta"] as const).filter((k) => typeof baru[k] === "string" && baru[k]!.trim() && baru[k] !== lama[k]);
      if (!berubah.length) throw new Error("Sari tidak menemukan bagian yang perlu diubah");
      const sudahLewat = STAGES.findIndex((s) => s.id === p.tahap) > STAGES.findIndex((s) => s.id === "naskah");
      await updateProject(p.id, (x) => {
        for (const k of berubah) x.naskah![k] = baru[k]!.trim();
        addLog(x, "Sari", `Merevisi ${berubah.join(", ")} lewat chat: ${instruksi.slice(0, 80)}`);
      });
      const nama: Record<string, string> = { judulKerja: "judul", hook: "hook", narasi: "narasi", cta: "CTA" };
      return {
        teks: `Naskah "${judul(p)}" direvisi (${berubah.map((k) => nama[k]).join(", ")})${
          sudahLewat ? ". Adegan & video masih memakai naskah lama: minta ulang tahap Storyboard kalau mau ikut berubah" : ""
        }`,
        proyek: [p.id],
      };
    }
    case "ulang_tahap": {
      const p = target();
      const tahap = STAGES.find((s) => s.id === a.tahap);
      if (!tahap) throw new Error(`tahap "${a.tahap}" tidak dikenal`);
      await ulang(p.id, tahap.id as StageId);
      return { teks: `Tahap ${tahap.nama} untuk "${judul(p)}" diulang`, proyek: [p.id] };
    }
    case "setujui": {
      const p = target();
      if (p.status !== "menunggu-kamu") throw new Error("proyek ini tidak sedang menunggu persetujuan");
      const nama = STAGES.find((s) => s.id === p.tahap)?.nama;
      await lanjut(p.id);
      return { teks: `Tahap ${nama} untuk "${judul(p)}" disetujui`, proyek: [p.id] };
    }
    case "selesaikan": {
      const batas = STAGES.findIndex((s) => s.id === TAHAP_AKHIR_OTOMATIS);
      const satu = a.projectId ? getProject(String(a.projectId)) : undefined;
      const format = a.format && a.format in FORMATS ? (a.format as Format) : undefined;
      if (!satu && !format && a.format !== "semua") throw new Error("sebutkan proyek atau tema mana yang mau diselesaikan");
      const daftar = (satu ? [satu] : listProjects().filter((p) => !format || p.format === format)).filter(
        // yang masih berjalan, belum sampai Unggah, dan bukan induk yang sudah dipecah jadi part
        (p) => p.status !== "selesai" && STAGES.findIndex((s) => s.id === p.tahap) < batas && !p.dipecahMenjadi?.length,
      );
      if (!daftar.length) return { teks: "Tidak ada proyek yang perlu diselesaikan: semuanya sudah sampai tahap Unggah" };
      let dicoba = 0;
      for (const p of daftar) {
        await updateProject(p.id, (x) => {
          x.autoSelesai = true;
          addLog(x, oleh, "Diminta menyelesaikan proyek ini sampai siap unggah");
        });
        if (p.status === "gagal") {
          dicoba++;
          await ulang(p.id, p.tahap).catch(() => {});
        } else setujuiOtomatis(p.id);
      }
      kick();
      return {
        teks: `${daftar.length} proyek${format ? ` ${FORMATS[format].nama}` : ""} dijalankan sampai siap unggah${dicoba ? ` (${dicoba} yang gagal dicoba ulang)` : ""}. Tiap tahap disetujui otomatis; unggahnya tetap kamu yang pilih`,
        proyek: daftar.map((p) => p.id),
      };
    }
    default:
      return { teks: "" };
  }
}
