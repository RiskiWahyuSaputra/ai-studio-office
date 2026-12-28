import "./style.css";
import "./ui/panel.css";
import { api, listen } from "./api.ts";
import { createOffice, type ModeTampilan } from "./office/office.ts";
import { memberForStage } from "./shared/team.ts";
import { STAGES, type InfoKuota, type Platform, type Project, type ServerEvent } from "./shared/types.ts";
import { esc, judulProyek, pilihTabProyek, renderKuota, renderPanel, type ChatItem, type UiState, type View } from "./ui/panel.ts";

const office = createOffice(document.querySelector<HTMLCanvasElement>("#office")!);

// mode tampilan kantor (Pixel / 2D), diingat per browser
const KUNCI_MODE = "kantor-mode";
function pilihMode(m: ModeTampilan) {
  office.setMode(m);
  for (const b of document.querySelectorAll<HTMLButtonElement>(".mode-toggle [data-mode]")) b.setAttribute("aria-pressed", String(b.dataset.mode === m));
  try {
    localStorage.setItem(KUNCI_MODE, m);
  } catch {
    // penyimpanan diblokir: tidak apa-apa, hanya tidak diingat
  }
}
let modeAwal: ModeTampilan = "pixel";
try {
  if (localStorage.getItem(KUNCI_MODE) === "2d") modeAwal = "2d";
} catch {
  // abaikan
}
pilihMode(modeAwal);
document.querySelector(".mode-toggle")?.addEventListener("click", (ev) => {
  const b = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-mode]");
  if (b) pilihMode(b.dataset.mode as ModeTampilan);
});
const panel = document.querySelector<HTMLElement>("#panel")!;
const info = document.querySelector<HTMLElement>("#topbar-info")!;
// tombol Keluar hanya tampil bila login aktif (di server)
fetch("/api/sesi").then((r) => r.json()).then((s: { wajib?: boolean }) => {
  if (s.wajib) document.querySelector<HTMLFormElement>("#keluar")!.hidden = false;
}).catch(() => {});
const toastBox = document.createElement("div");
toastBox.className = "toasts";
toastBox.setAttribute("role", "status");
document.body.appendChild(toastBox);

let state: UiState;
let online = false;
let pending = false;
/** hasil pencocokan terakhir, ditampilkan di atas daftar adegan */
let hasilPencocokan: ({ id: string } & { pasangan: { no: number; nama: string; alasan: string }[]; sisa: string[] }) | null = null;

function toast(text: string, bad = false) {
  const el = document.createElement("div");
  el.className = `toast${bad ? " toast-bad" : ""}`;
  el.textContent = text;
  toastBox.appendChild(el);
  setTimeout(() => el.remove(), bad ? 6000 : 3000);
}

const KUNCI_CHAT = "kantor-chat";
function simpanChat() {
  try {
    // simpan 40 pesan terakhir per karyawan
    const ringkas = Object.fromEntries(Object.entries(state.chat ?? {}).map(([k, v]) => [k, v.slice(-40)]));
    localStorage.setItem(KUNCI_CHAT, JSON.stringify(ringkas));
  } catch {
    // penyimpanan diblokir: riwayat hanya hilang saat halaman dimuat ulang
  }
}
function bacaChat(): Record<string, ChatItem[]> {
  try {
    return JSON.parse(localStorage.getItem(KUNCI_CHAT) ?? "{}") ?? {};
  } catch {
    return {};
  }
}
function gulirChat() {
  const l = panel.querySelector<HTMLElement>("[data-chat-list]");
  if (l) l.scrollTop = l.scrollHeight;
}

async function kirimChat(memberId: string, pesan: string) {
  const daftar = (state.chat ??= {})[memberId] ??= [];
  const riwayat = daftar.slice(-12).map(({ dari, teks }) => ({ dari, teks }));
  daftar.push({ dari: "kamu", teks: pesan });
  state.chatMenunggu = memberId;
  simpanChat();
  render(true);
  gulirChat();
  try {
    const r = await api.post<{ balasan: string; aksi?: string; proyek?: string[] }>("/api/chat", { memberId, pesan, riwayat, proyekAktif: state.proyekTerakhir });
    daftar.push({ dari: "dia", teks: r.balasan, aksi: r.aksi, proyek: r.proyek });
  } catch (e) {
    daftar.push({ dari: "dia", teks: "(Pesan tidak terkirim)", aksi: `Gagal: ${(e as Error).message}` });
  }
  state.chatMenunggu = null;
  simpanChat();
  if (state.view.kind === "member" && state.view.id === memberId) {
    render(true);
    gulirChat();
    panel.querySelector<HTMLInputElement>('#form-chat input[name="pesan"]')?.focus();
  }
}

function setView(v: View) {
  state.view = v;
  if (v.kind === "project") state.proyekTerakhir = v.id;
  office.select(v.kind === "member" ? v.id : null);
  render(true);
  panel.scrollTop = 0;
  gulirChat();
}

function sedangMengetik() {
  const a = document.activeElement;
  return !!a && panel.contains(a) && (a.tagName === "TEXTAREA" || (a.tagName === "INPUT" && (a as HTMLInputElement).type !== "radio" && (a as HTMLInputElement).type !== "checkbox"));
}

function render(force = false) {
  renderTopbar();
  syncBoard();
  if (!force && sedangMengetik()) {
    pending = true;
    return;
  }
  pending = false;
  const open = [...panel.querySelectorAll("details")].map((d) => d.open);
  const scroll = panel.scrollTop;
  panel.innerHTML = renderPanel(state);
  tampilkanPencocokan();
  void isiKuota();
  // pertahankan details yang dibuka/ditutup
  const ds = panel.querySelectorAll("details");
  if (!force && ds.length === open.length) ds.forEach((d, i) => (d.open = open[i]));
  panel.scrollTop = scroll;
  panel.querySelectorAll<HTMLElement>(".counter").forEach(updateCounter);
}

let kuota: { waktu: number; data: InfoKuota | null } | null = null;
let ambilKuota: Promise<void> | null = null;

/** Ambil angka kuota untuk navbar; paling sering tiap 30 detik. */
async function isiKuota() {
  if (!kuota || Date.now() - kuota.waktu > 30_000) {
    ambilKuota ??= api
      .kuota()
      // server lama (belum direstart) belum punya /api/kuota: meter tidak ditampilkan
      .then((data) => void (kuota = { waktu: Date.now(), data: data?.eleven && data?.agy ? data : null }))
      .catch(() => {})
      .finally(() => (ambilKuota = null));
    await ambilKuota;
    renderTopbar();
  }
}

function tampilkanPencocokan() {
  const p = current();
  const box = panel.querySelector<HTMLElement>("[data-pencocokan]");
  if (!box || !p || !hasilPencocokan || hasilPencocokan.id !== p.id) return;
  const r = hasilPencocokan;
  box.innerHTML = `<div class="pencocokan">
      <div class="row-between"><strong>Hasil pencocokan</strong><button class="link" data-action="tutup-pencocokan">Tutup</button></div>
      <ul>${r.pasangan.map((x) => `<li>Adegan ${x.no} ← ${esc(x.nama)} <em>(${esc(x.alasan)})</em></li>`).join("")}</ul>
      ${r.sisa.length ? `<p class="bad">Tidak terpakai (adegan sudah penuh): ${r.sisa.map(esc).join(", ")}</p>` : ""}
      ${r.pasangan.some((x) => x.alasan === "urutan") ? `<p class="hint">Yang bertanda "urutan" ditebak dari urutan waktu dibuat. Cek pratinjaunya.</p>` : ""}
    </div>`;
}

function updateCounter(c: HTMLElement) {
  const f = c.closest("label")?.querySelector<HTMLInputElement | HTMLTextAreaElement>("input, textarea");
  if (!f) return;
  const max = Number(c.dataset.max);
  c.textContent = `${f.value.length}/${max}`;
  c.classList.toggle("over", f.value.length > max);
}

panel.addEventListener("input", (ev) => {
  const c = (ev.target as HTMLElement).closest("label")?.querySelector<HTMLElement>(".counter");
  if (c) updateCounter(c);
});

panel.addEventListener("focusout", () => {
  setTimeout(() => pending && !sedangMengetik() && render(), 150);
});

function renderTopbar() {
  const s = state.settings;
  const sisa = s.kreditBulanan - s.kreditTerpakai;
  const pct = s.kreditBulanan ? Math.max(0, Math.min(100, (sisa / s.kreditBulanan) * 100)) : 0;
  // proyek Flow masih ada: tampilkan kredit Flow hanya kalau ada proyek yang memakai Flow
  const pakaiFlow = [...state.projects.values()].some((p) => p.sumberVisual === "flow" && p.status !== "selesai");
  info.innerHTML = `
    ${kuota?.data ? renderKuota(kuota.data) : ""}
    ${pakaiFlow ? `<span class="meter" title="Sisa kredit Google Flow bulan ini">
      <span class="meter-label">Kredit Flow</span>
      <span class="meter-bar"><span style="width:${pct}%" class="${pct < 20 ? "low" : ""}"></span></span>
      <strong>${sisa}</strong>/${s.kreditBulanan}
    </span>` : ""}
    <span title="Otak karyawan">Otak: <strong>${esc(state.ai)}</strong></span>
    <span class="dot ${online ? "on" : ""}" title="${online ? "Tersambung" : "Terputus"}">${online ? "Live" : "Offline"}</span>`;
}

function syncBoard() {
  const ps = [...state.projects.values()];
  const di = (ids: string[]) => ps.filter((p) => p.status !== "selesai" && ids.includes(p.tahap)).length;
  office.setBoard([
    { label: "Ide", count: di(["riset", "naskah", "storyboard"]), color: "#f2b33d" },
    { label: "Produksi", count: di(["render", "edit"]), color: "#6ab8f0" },
    { label: "Rilis", count: di(["paket", "unggah"]), color: "#d65f8a" },
    { label: "Tayang", count: ps.filter((p) => p.tahap === "analisis" || p.status === "selesai").length, color: "#6fcf7f" },
  ]);
}

function onEvent(e: ServerEvent) {
  switch (e.type) {
    case "project": {
      const lama = state.projects.get(e.project.id);
      state.projects.set(e.project.id, e.project);
      if (lama && lama.status !== "menunggu-kamu" && e.project.status === "menunggu-kamu") {
        toast(`Giliranmu: ${STAGES.find((s) => s.id === e.project.tahap)?.nama}`);
      }
      if (lama && lama.status !== "gagal" && e.project.status === "gagal") toast(`Gagal: ${e.project.galat}`, true);
      laporKeOwner(lama, e.project);
      render();
      break;
    }
    case "hapus":
      state.projects.delete(e.id);
      if (state.view.kind === "project" && state.view.id === e.id) state.view = { kind: "list" };
      render(true);
      break;
    case "settings":
      state.settings = e.settings;
      render();
      break;
    case "aktivitas": {
      const a = e.activity;
      if (a.type === "kerja") office.setWorking(a.memberId, true, a.status);
      else if (a.type === "selesai-kerja") {
        office.setWorking(a.memberId, false);
        if (kuota) kuota.waktu = 0; // ambil ulang, tapi angka lama tetap tampil sementara
      }
      else if (a.type === "serah") office.handoff(a.dari, a.ke, a.label);
      else if (a.type === "bicara") office.say(a.memberId, a.teks);
      break;
    }
  }
}

/** Setiap kejadian penting (tahap beres, menunggu persetujuan, gagal) dilaporkan ke Kiyu oleh yang mengerjakan. */
function laporKeOwner(lama: Project | undefined, p: Project) {
  // momen besar: video jadi atau berhasil tayang → satu kantor merayakan
  const tayang = (x: Project) => x.unggahan.filter((u) => u.status === "berhasil").length;
  if (lama && !lama.video && p.video) office.rayakan("Video baru jadi! 🎬");
  else if (lama && tayang(p) > tayang(lama)) office.rayakan("Tayang! 🚀");
  if (!lama || (lama.status === p.status && lama.tahap === p.tahap)) return;
  const pelapor = memberForStage(lama.tahap);
  const judul = judulProyek(p);
  const pendek = judul.length > 28 ? `${judul.slice(0, 27)}…` : judul;
  if (p.status === "gagal") office.lapor(pelapor.id, `ada kendala di "${pendek}"`);
  else if (p.status === "menunggu-kamu") {
    office.lapor(memberForStage(p.tahap).id, `"${pendek}" siap dicek`);
    // Laiza ikut mengingatkan Kiyu dari mejanya
    setTimeout(() => office.say("sekretaris", "Sayang, ada yang nunggu dicek 📋", 3200), 1200);
  }
  else if (lama.tahap !== p.tahap) office.lapor(pelapor.id, `tahap ${STAGES.find((x) => x.id === lama.tahap)?.nama ?? lama.tahap} beres`);
}

const current = (): Project | undefined => (state.view.kind === "project" ? state.projects.get(state.view.id) : undefined);

async function run<T>(fn: () => Promise<T>, ok?: string) {
  try {
    const r = await fn();
    if (ok) toast(ok);
    return r;
  } catch (e) {
    toast((e as Error).message, true);
  }
}

function collect(root: Element, sel = "[data-f]") {
  const out: Record<string, string> = {};
  root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(sel).forEach((el) => (out[el.dataset.f!] = el.value));
  return out;
}

panel.addEventListener("click", async (ev) => {
  const el = (ev.target as HTMLElement).closest<HTMLElement>("[data-action]");
  if (!el) return;
  const p = current();
  const act = el.dataset.action;
  if (el.tagName === "BUTTON" && el.closest("summary")) ev.preventDefault();
  switch (act) {
    case "buka":
      return setView({ kind: "project", id: el.dataset.id! });
    case "member":
      return setView({ kind: "member", id: el.dataset.id! });
    case "kembali":
      return setView({ kind: "list" });
    case "hapus": {
      // konfirmasi dua langkah di panel (dialog confirm() browser bisa diblokir tanpa terlihat)
      const box = el.closest(".hapus-box");
      if (!box) return;
      box.innerHTML = `<span class="muted">Hapus beserta video & catatannya?</span>
        <button class="btn btn-sm btn-bahaya" data-action="hapus-yakin">Ya, hapus</button>
        <button class="link" data-action="hapus-batal">Batal</button>`;
      setTimeout(() => {
        if (box.isConnected && box.querySelector('[data-action="hapus-yakin"]')) render(true);
      }, 8000);
      return;
    }
    case "chat-hapus":
      if (state.chat) delete state.chat[el.dataset.id!];
      simpanChat();
      return render(true);
    case "hapus-batal":
      render(true);
      return;
    case "hapus-yakin":
      if (!p) return;
      el.setAttribute("disabled", "");
      await run(async () => {
        await api.remove(p.id);
        state.projects.delete(p.id);
        setView({ kind: "list" });
      }, "Proyek dihapus");
      return;
    case "lanjut":
      if (p) await run(() => api.lanjut(p.id));
      return;
    case "ulang":
      if (p) await run(() => api.ulang(p.id, el.dataset.tahap!), "Diminta ulang");
      return;
    case "rancang-ulang":
      // kosongkan rancangan lalu langsung jalankan tahap edit lagi, supaya cukup sekali klik
      if (p) await run(async () => {
        await api.rancangUlang(p.id);
        return api.ulang(p.id, "edit");
      }, "Antigravity diminta merancang ulang, video dirender lagi");
      return;
    case "salin": {
      const a = p?.adegan?.find((x) => x.no === Number(el.dataset.no));
      const ta = el.closest(".scene")?.querySelector("textarea");
      if (a) await run(() => navigator.clipboard.writeText(ta?.value ?? a.prompt), `Prompt adegan ${a.no} disalin`);
      return;
    }
    case "salin-semua": {
      const scenes = [...panel.querySelectorAll<HTMLElement>(".scene")];
      const n = scenes.length;
      // Asisten Flow butuh perintah eksplisit, kalau tidak semua prompt dianggap satu video
      const gambar = current()?.sumberVisual === "ilustrasi";
      const kepala = gambar
        ? `Buat ${n} GAMBAR terpisah, satu gambar untuk setiap adegan di bawah, berurutan dari adegan 1. Rasio vertikal 9:16. Pakai prompt tiap adegan persis seperti tertulis, tokoh harus sama persis di semua gambar.`
        : `Buat ${n} video TERPISAH: tepat satu video untuk setiap ${n} adegan di bawah (total ${n} video). ` +
        `JANGAN gabungkan adegan menjadi satu video. Pakai prompt tiap adegan persis seperti tertulis, vertikal 9:16, sekitar ${state.settings.durasiKlip} detik per video.`;
      const isi = scenes
        .map((sc) => `=== ADEGAN ${sc.dataset.no} dari ${n} (video ke-${sc.dataset.no}) ===\n${sc.querySelector("textarea")?.value.trim() ?? ""}`)
        .join("\n\n");
      await run(
        () => navigator.clipboard.writeText(`${kepala}\n\n${isi}\n\n=== SELESAI: total ${n} ${gambar ? "gambar" : "video"} ===`),
        gambar ? `${n} prompt gambar disalin` : `${n} prompt disalin. Flow akan membuat ${n} video terpisah.`,
      );
      return;
    }
    case "simpan-naskah": {
      const box = el.closest("[data-edit]")!;
      if (p) await run(() => api.patch(p.id, { naskah: collect(box) }), "Naskah disimpan");
      return;
    }
    case "simpan-naskah-part": {
      const box = el.closest("[data-edit]")!;
      const part = [...box.querySelectorAll<HTMLElement>("[data-part]")].map((fs) => {
        const o: Record<string, string> = {};
        fs.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("[data-p]").forEach((f) => (o[f.dataset.p!] = f.value));
        return o;
      });
      const judulKerja = box.querySelector<HTMLInputElement>('[data-f="judulKerja"]')?.value;
      if (p) await run(() => api.patch(p.id, { naskah: { judulKerja, part } }), "Naskah disimpan");
      return;
    }
    case "simpan-paket": {
      const box = el.closest("[data-edit]")!;
      const f = collect(box);
      const paket = {
        youtube: { judul: f["youtube.judul"], deskripsi: f["youtube.deskripsi"], tags: f["youtube.tags"].split(",").map((t) => t.trim()).filter(Boolean) },
        tiktok: { caption: f["tiktok.caption"] },
        instagram: { caption: f["instagram.caption"] },
        komentar: Object.keys(f).filter((x) => x.startsWith("komentar.")).sort().map((x) => f[x]),
      };
      if (p) await run(() => api.patch(p.id, { paket }), "Caption disimpan");
      return;
    }
    case "tab-proyek":
      pilihTabProyek(el.dataset.tab ?? "semua");
      render(true);
      return;
    case "salin-komentar": {
      const ta = panel.querySelector<HTMLTextAreaElement>(`[data-f="komentar.${el.dataset.i}"]`);
      if (ta) await run(() => navigator.clipboard.writeText(ta.value), "Komentar disalin");
      return;
    }
    case "buat-komentar": {
      if (!p) return;
      el.setAttribute("disabled", "");
      const baru = await run(() => api.komentar(p.id), "Komentar tersemat siap");
      if (baru) {
        state.projects.set(baru.id, baru);
        render(true);
      } else el.removeAttribute("disabled");
      return;
    }
    case "salin-caption": {
      const ta = panel.querySelector<HTMLTextAreaElement>(`[data-f="${el.dataset.p}.caption"]`);
      if (ta) await run(() => navigator.clipboard.writeText(ta.value), "Caption disalin");
      return;
    }
    case "unggah": {
      if (!p) return;
      const box = el.closest<HTMLElement>("[data-platform]")!;
      const opsi = Object.fromEntries([...box.querySelectorAll<HTMLSelectElement>("[data-opsi]")].map((x) => [x.dataset.opsi!, x.value]));
      el.setAttribute("disabled", "");
      await run(() => api.post(`/api/projects/${p.id}/unggah/${el.dataset.p}`, opsi), "Unggahan dimulai");
      return;
    }
    case "antrean": {
      const pesan = { masuk: "Masuk antrean tayang otomatis", keluar: "Dikeluarkan dari antrean", duluan: "Didahulukan di antrean" }[el.dataset.aksi as "masuk"];
      await run(() => api.post(`/api/projects/${el.dataset.id}/antrean`, { aksi: el.dataset.aksi }), pesan);
      return;
    }
    case "putus": {
      const st = await run(() => api.post<UiState["platform"]>(`/api/oauth/${el.dataset.p}/putus`));
      if (st) {
        state.platform = st;
        render(true);
      }
      return;
    }
    case "gambar-ulang":
      if (p) await run(() => api.post(`/api/projects/${p.id}/gambar`, { no: Number(el.dataset.no) }), `Bayu menggambar ulang adegan ${el.dataset.no}`);
      return;
    case "gambar-semua":
      if (p) await run(() => api.post(`/api/projects/${p.id}/gambar`), "Bayu melanjutkan menggambar");
      return;
    case "tukar-klip": {
      if (!p) return;
      const sel = el.closest(".scene")?.querySelector<HTMLSelectElement>("[data-tukar]");
      const b = Number(sel?.value);
      if (!b) return toast("Pilih adegan tujuan dulu", true);
      hasilPencocokan = null;
      await run(() => api.post(`/api/projects/${p.id}/klip-tukar`, { a: Number(el.dataset.no), b }), `Klip adegan ${el.dataset.no} dan ${b} ditukar`);
      return;
    }
    case "tutup-pencocokan":
      hasilPencocokan = null;
      render(true);
      return;
    case "buat-lanjutan": {
      if (!p) return;
      const sel = panel.querySelector<HTMLSelectElement>('[data-seri="total"]');
      const body = sel ? { totalPart: Number(sel.value) } : {};
      el.setAttribute("disabled", "");
      const baru = await run(() => api.post(`/api/projects/${p.id}/lanjutan`, body), "Part berikutnya diserahkan ke Sari");
      el.removeAttribute("disabled");
      if (baru) {
        state.projects.set(baru.id, baru);
        setView({ kind: "project", id: baru.id });
      }
      return;
    }
    case "ekstrak-karakter": {
      if (!p) return;
      el.setAttribute("disabled", "");
      el.textContent = "Bayu menyusun karakter...";
      await run(() => api.post(`/api/projects/${p.id}/karakter/ekstrak`), "Lembar karakter siap");
      el.removeAttribute("disabled");
      return;
    }
    case "simpan-karakter": {
      if (!p) return;
      const karakter = [...panel.querySelectorAll<HTMLElement>(".karakter")].map((li) => ({
        nama: li.querySelector<HTMLInputElement>('[data-k="nama"]')!.value,
        gender: li.querySelector<HTMLSelectElement>('[data-k="gender"]')?.value || undefined,
        deskripsi: li.querySelector<HTMLTextAreaElement>('[data-k="deskripsi"]')!.value,
      }));
      await run(() => api.patch(p.id, { karakter }), "Karakter disimpan, prompt & suara diperbarui");
      return;
    }
    case "salin-gambar-karakter":
      await run(() => navigator.clipboard.writeText(el.dataset.prompt ?? ""), "Prompt gambar karakter disalin");
      return;
    case "contoh-suara": {
      if (!p) return;
      const sel = panel.querySelector<HTMLSelectElement>('[data-action-change="ganti-suara"]');
      el.setAttribute("disabled", "");
      el.textContent = "Membuat contoh...";
      const r = await run(() => api.post<{ url: string }>(`/api/projects/${p.id}/suara/contoh`, { suara: sel?.value }));
      el.removeAttribute("disabled");
      el.textContent = "Dengar contoh";
      const audio = panel.querySelector<HTMLAudioElement>(".contoh-suara");
      if (r && audio) {
        audio.hidden = false;
        audio.src = r.url;
        void audio.play().catch(() => {});
      }
      return;
    }
    case "simpan-adegan": {
      const adegan = [...panel.querySelectorAll<HTMLElement>(".scene")].map((sc) => ({ no: Number(sc.dataset.no), ...collect(sc) }));
      if (p) await run(() => api.patch(p.id, { adegan }), "Prompt disimpan");
      return;
    }
    case "simpan-produk": {
      const box = el.closest("[data-edit]")!;
      if (p) await run(() => api.patch(p.id, { produk: collect(box) }), "Info produk disimpan");
      return;
    }
    case "perbarui-etalase": {
      el.setAttribute("disabled", "");
      toast("Memperbarui etalase…");
      const r = await run(() => api.post<{ jumlah: number; tanpaLink: string[]; url?: string; catatan: string }>("/api/etalase"));
      el.removeAttribute("disabled");
      if (r) toast(`${r.catatan}: ${r.jumlah} produk${r.url ? ` (${r.url})` : ""}${r.tanpaLink.length ? `. Belum ada link: ${r.tanpaLink.join(", ")}` : ""}`);
      return;
    }
    case "hapus-foto-produk": {
      if (p && el.dataset.file) await run(() => api.hapusProduk(p.id, el.dataset.file!), "Aset produk dihapus");
      return;
    }
    case "pakai-produk-semua": {
      if (p) await run(() => api.pakaiProduk(p.id), "Aset produk dipasang ulang ke adegan produk");
      return;
    }
  }
});

panel.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const form = ev.target as HTMLFormElement;
  const fd = new FormData(form);
  if (form.id === "form-chat") {
    const pesan = String(fd.get("pesan") ?? "").trim();
    if (pesan && !state.chatMenunggu) await kirimChat(form.dataset.member!, pesan);
  } else if (form.id === "form-baru") {
    const format = String(fd.get("format"));
    const produk =
      format === "afiliasi"
        ? {
            nama: String(fd.get("produkNama") ?? "").trim(),
            harga: String(fd.get("produkHarga") ?? "").trim() || undefined,
            keunggulan: String(fd.get("produkKeunggulan") ?? "").trim() || undefined,
            cta: String(fd.get("produkCta") ?? "").trim() || undefined,
            link: String(fd.get("produkLink") ?? "").trim() || undefined,
            tampilanProduk: fd.get("produkTampilan") === "foto" ? ("foto" as const) : undefined,
          }
        : undefined;
    const fotoInput = form.querySelector<HTMLInputElement>('input[name="produkFoto"]');
    const fotoFiles = format === "afiliasi" ? mediaProdukSaja(fotoInput?.files) : [];
    const p = await run(
      () =>
        api.create(
          format,
          String(fd.get("ide") ?? ""),
          String(fd.get("gaya") ?? (format === "afiliasi" ? "komersial" : "animasi-2d")),
          Number(fd.get("rencanaPart") ?? 1),
          String(fd.get("sumberVisual") ?? "antigravity"),
          Number(fd.get("durasiTarget") ?? 60),
          produk,
        ),
      fotoFiles.length ? "Proyek dibuat, mengunggah foto produk..." : "Proyek diserahkan ke tim",
    );
    if (p) {
      let akhir = p;
      if (fotoFiles.length) {
        const up = await unggahProduk(p, fotoFiles);
        if (up) akhir = up;
      }
      state.projects.set(akhir.id, akhir);
      setView({ kind: "project", id: akhir.id });
    }
  } else if (form.id === "form-statistik") {
    const p = current();
    if (p) {
      await run(
        () => api.post(`/api/projects/${p.id}/statistik`, Object.fromEntries(fd.entries())),
        "Statistik disimpan. Klik \"Tarik ulang & analisis\" untuk analisis baru.",
      );
    }
  } else if (form.id === "form-jadwal") {
    await run(
      () =>
        api.settings({
          jadwal: {
            ...state.settings.jadwal,
            aktif: fd.get("jadwalAktif") === "on",
            tiapHari: Number(fd.get("jadwalTiap")),
            jam: String(fd.get("jadwalJam") ?? ""),
            platform: fd.getAll("jadwalPlatform").map(String) as Platform[],
          },
        }),
      "Jadwal disimpan",
    );
  } else if (form.id === "form-settings") {
    const num = (k: string) => Number(fd.get(k));
    await run(
      () =>
        api.settings({
          kreditBulanan: num("kreditBulanan"),
          kreditTerpakai: num("kreditTerpakai"),
          biayaFast: num("biayaFast"),
          biayaQuality: num("biayaQuality"),
          durasiKlip: num("durasiKlip"),
          modeRender: fd.get("modeRender") as "fast" | "quality",
          otomatis: fd.get("otomatis") === "on",
          subtitle: fd.get("subtitle") === "on",
          narasiTts: fd.get("narasiTts") === "on",
          efekSuara: fd.get("efekSuara") === "on",
          mesinSuara: fd.get("mesinSuara") === "gemini" ? "gemini" : "voxcpm",
          mesinVideo: fd.get("mesinVideo") === "antigravity" ? "antigravity" : "template",
          watermark: String(fd.get("watermark") ?? ""),
          mesinGambar: fd.get("mesinGambar") === "manual" ? "manual" : "otomatis",
          volumeKlip: Math.min(100, Math.max(0, num("volumeKlip"))) / 100,
        }),
      "Pengaturan disimpan",
    );
  }
});

async function unggahSatu(p: Project, no: number, file: File) {
  const fd = new FormData();
  fd.append("file", file);
  toast(`Mengunggah ${file.name} ke adegan ${no}...`);
  await run(() => api.upload(`/api/projects/${p.id}/klip/${no}`, fd), `Klip adegan ${no} terunggah`);
}

interface HasilMassal {
  pasangan: { no: number; nama: string; alasan: string }[];
  sisa: string[];
}

/** Banyak video dan/atau ZIP "download proyek" Flow: server yang memasangkan ke adegan. */
async function unggahMassal(p: Project, files: File[]) {
  if (!files.length) return toast("Yang diseret bukan video atau ZIP", true);
  const fd = new FormData();
  const waktu: Record<string, number> = {};
  for (const f of files) {
    fd.append("files", f);
    waktu[f.name] = f.lastModified;
  }
  fd.append("waktu", JSON.stringify(waktu));
  const zona = panel.querySelector(".dropzone");
  zona?.classList.add("is-busy");
  toast(`Mengunggah ${files.length} file${files.some((f) => /\.zip$/i.test(f.name)) ? " (ZIP dibongkar di server)" : ""}...`);
  const r = await run(() => api.post<HasilMassal>(`/api/projects/${p.id}/klip-massal`, fd));
  zona?.classList.remove("is-busy");
  if (!r) return;
  hasilPencocokan = { id: p.id, ...r };
  render(true);
  toast(`${r.pasangan.length} klip terpasang. Cek pratinjau tiap adegan; pakai "Tukar" kalau ada yang tertukar.`);
}

async function unggahProduk(p: Project, files: File[]) {
  if (!files.length) return toast("Pilih file foto (JPG/PNG/WebP) atau video produk", true);
  const fd = new FormData();
  for (const f of files) fd.append("files", f);
  const zona = panel.querySelector('[data-drop="produk"]');
  zona?.classList.add("is-busy");
  const hasil = await run(() => api.uploadProduk(p.id, fd), `${files.length} aset produk asli terunggah`);
  zona?.classList.remove("is-busy");
  return hasil;
}

const mediaProdukSaja = (list: FileList | null | undefined) =>
  [...(list ?? [])].filter((f) => f.type.startsWith("image/") || f.type.startsWith("video/") || /\.(mp4|mov|webm|mkv|m4v|png|jpe?g|webp)$/i.test(f.name));

const videoSaja = (list: FileList | null | undefined) =>
  [...(list ?? [])].filter((f) => f.type.startsWith("video/") || f.type.startsWith("image/") || /\.(mp4|mov|webm|mkv|m4v|zip|png|jpe?g|webp)$/i.test(f.name) || /zip/.test(f.type));

panel.addEventListener("dragover", (ev) => {
  const zona = (ev.target as HTMLElement).closest<HTMLElement>("[data-drop]");
  if (!zona || !ev.dataTransfer?.types.includes("Files")) return;
  ev.preventDefault();
  ev.dataTransfer.dropEffect = "copy";
  panel.querySelectorAll(".drag-over").forEach((x) => x !== zona && x.classList.remove("drag-over"));
  zona.classList.add("drag-over");
});
panel.addEventListener("dragleave", (ev) => {
  const zona = (ev.target as HTMLElement).closest<HTMLElement>("[data-drop]");
  if (zona && !zona.contains(ev.relatedTarget as Node)) zona.classList.remove("drag-over");
});
panel.addEventListener("drop", async (ev) => {
  const zona = (ev.target as HTMLElement).closest<HTMLElement>("[data-drop]");
  const p = current();
  if (!zona || !p) return;
  ev.preventDefault();
  zona.classList.remove("drag-over");
  if (zona.dataset.drop === "produk") {
    await unggahProduk(p, mediaProdukSaja(ev.dataTransfer?.files));
    return;
  }
  const files = videoSaja(ev.dataTransfer?.files);
  if (!files.length) return toast("Yang diseret bukan file video", true);
  if (zona.dataset.drop === "klip" && files.length === 1 && !/\.zip$/i.test(files[0].name)) {
    await unggahSatu(p, Number(zona.dataset.no), files[0]);
  } else {
    await unggahMassal(p, files);
  }
});
// cegah browser membuka file video kalau dilepas di luar zona
window.addEventListener("dragover", (ev) => ev.preventDefault());
window.addEventListener("drop", (ev) => ev.preventDefault());

panel.addEventListener("change", async (ev) => {
  const input = ev.target as HTMLInputElement;
  if (input.name === "format" && input.closest("#form-baru")) {
    const form = input.closest("#form-baru")!;
    const box = form.querySelector<HTMLElement>("[data-produk-form]");
    if (box) box.hidden = input.value !== "afiliasi";
    // sarankan gaya 2D Cerah (Produk) otomatis saat memilih format Afiliasi
    const gayaTarget = input.value === "afiliasi" ? "komersial" : "animasi-2d";
    const radioGaya = form.querySelector<HTMLInputElement>(`input[name="gaya"][value="${gayaTarget}"]`);
    if (radioGaya) radioGaya.checked = true;
    return;
  }
  const p = current();
  if (p && input.dataset.upload === "produk") {
    await unggahProduk(p, mediaProdukSaja(input.files));
    input.value = "";
    return;
  }
  if (p && input.dataset.actionChange === "pilih-foto-produk") {
    await run(
      () => api.pakaiProduk(p.id, { no: Number(input.dataset.no), file: input.value }),
      input.value ? `Foto produk dipasang ke adegan ${input.dataset.no}` : `Media adegan ${input.dataset.no} dilepas`,
    );
    return;
  }
  if (p && input.dataset.upload === "semua") {
    await unggahMassal(p, videoSaja(input.files));
    input.value = "";
    return;
  }
  if (p && input.dataset.actionChange === "ganti-suara") {
    const lokal = input.dataset.lokal === "1";
    await run(() => api.patch(p.id, lokal ? { suaraLokal: input.value } : { suara: input.value }), "Suara narasi diganti");
    return;
  }
  if (p && input.dataset.actionChange === "ganti-gaya") {
    const adaKlip = p.adegan?.some((a) => a.klip);
    const pesan = `Ganti gaya ke ${(input as unknown as HTMLSelectElement).selectedOptions[0].text}? Bayu akan menulis ulang semua prompt${adaKlip ? " dan klip yang sudah diunggah akan dilepas" : ""}.`;
    if (!confirm(pesan)) {
      input.value = p.gaya ?? "sinematik";
      return;
    }
    await run(async () => {
      await api.patch(p.id, { gaya: input.value });
      await api.ulang(p.id, "storyboard");
    }, "Bayu menulis ulang prompt dengan gaya baru");
    return;
  }
  if (!p || input.type !== "file" || !input.files?.[0]) return;
  const fd = new FormData();
  fd.append("file", input.files[0]);
  const url = input.dataset.upload === "klip" ? `/api/projects/${p.id}/klip/${input.dataset.no}` : `/api/projects/${p.id}/video`;
  const label = input.closest("label");
  label?.classList.add("is-busy");
  toast(`Mengunggah ${input.files[0].name}...`);
  await run(() => api.upload(url, fd), "Unggahan selesai");
  label?.classList.remove("is-busy");
  input.value = "";
});

office.onSelect((id) => {
  if (id && (state.view.kind !== "member" || state.view.id !== id)) setView({ kind: "member", id });
});

async function boot() {
  const s = await api.state();
  state = { projects: new Map(s.projects.map((p) => [p.id, p])), settings: s.settings, ai: s.ai, platform: s.platform, suara: s.suara, suaraLokal: s.suaraLokal, voxcpm: s.voxcpm, agy: s.agy, eleven: s.eleven, bawaanLokal: s.bawaanLokal, view: { kind: "list" }, chat: state?.chat ?? bacaChat(), proyekTerakhir: state?.proyekTerakhir };
  for (const p of s.projects) {
    if (p.status === "jalan") office.setWorking(memberForStage(p.tahap).id, true, "Lanjut kerja...");
  }
  const q = new URLSearchParams(location.search);
  if (q.get("terhubung")) toast(`${q.get("terhubung")} terhubung`);
  if (q.get("gagal")) toast(`Gagal menghubungkan: ${q.get("gagal")}`, true);
  if (q.size) history.replaceState(null, "", "/");
  render(true);
  listen(onEvent, async (on) => {
    const wasOffline = !online;
    online = on;
    renderTopbar();
    if (on && wasOffline && state) {
      // sinkron ulang setelah koneksi pulih
      const fresh = await api.state();
      state.projects = new Map(fresh.projects.map((p) => [p.id, p]));
      state.settings = fresh.settings;
      state.platform = fresh.platform;
      render();
    }
  });
}

boot().catch((e) => {
  panel.innerHTML = `<div class="card"><h2>Server tidak bisa dihubungi</h2><p>${esc(e.message)}</p></div>`;
});
