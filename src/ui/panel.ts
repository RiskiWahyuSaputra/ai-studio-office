import type { InfoKuota } from "../shared/types.ts";
import { OWNER, SEKRETARIS, TEAM, memberById, memberForStage } from "../shared/team.ts";
import { cekKebijakan } from "../shared/kebijakan.ts";
import { deteksiGenderProyek, promptGambar } from "../shared/karakter.ts";
import { FORMATS, GAYA, NAMA_PLATFORM, STAGES, type Platform, type Project, type Settings } from "../shared/types.ts";

export type View = { kind: "list" } | { kind: "project"; id: string } | { kind: "member"; id: string };

export interface UiState {
  projects: Map<string, Project>;
  settings: Settings;
  ai: string;
  platform: Record<string, { siap: boolean; akun?: string; catatan?: string; perluLogin: boolean }>;
  suara: { id: string; ket: string }[];
  suaraLokal: { id: string; ket: string }[];
  voxcpm: boolean;
  agy: boolean;
  eleven?: boolean;
  bawaanLokal?: Record<string, string>;
  bawaanLokalWanita?: Record<string, string>;
  view: View;
  /** riwayat chat per karyawan (disimpan di browser) */
  chat?: Record<string, ChatItem[]>;
  /** id karyawan yang sedang membalas */
  chatMenunggu?: string | null;
  /** proyek yang terakhir dibuka: "proyek ini" dalam chat */
  proyekTerakhir?: string;
}

export interface ChatItem {
  dari: "kamu" | "dia";
  teks: string;
  /** aksi kantor yang benar-benar dijalankan */
  aksi?: string;
  proyek?: string[];
}

const CONTOH_CHAT: Record<string, string> = {
  sekretaris: "Bikinin 2 proyek Ide Bermanfaat durasi 1 menit dong",
  penulis: "Ubah hook proyek ini biar lebih bikin penasaran",
  analis: "Jam berapa biasanya video kita paling rame?",
  peneliti: "Topik apa yang lagi naik minggu ini?",
  produser: "Selesaikan semua proyek Ide Bermanfaat",
};

/** Kotak chat langsung dengan karyawan (Gemini + aksi kantor). */
function renderChat(id: string, nama: string, s: UiState): string {
  const isi = s.chat?.[id] ?? [];
  const menunggu = s.chatMenunggu === id;
  const aktif = s.proyekTerakhir ? s.projects.get(s.proyekTerakhir) : undefined;
  const gelembung = (c: ChatItem) =>
    `<li class="chat-${c.dari}"><span class="chat-teks">${esc(c.teks)}</span>${
      c.aksi
        ? `<span class="chat-aksi${c.aksi.startsWith("Gagal") ? " bad" : ""}">⚙ ${esc(c.aksi)}${(c.proyek ?? [])
            .filter((pid) => s.projects.has(pid))
            .map((pid) => ` <button class="link" data-action="buka" data-id="${pid}">${esc(judulProyek(s.projects.get(pid)!))}</button>`)
            .join("")}</span>`
        : ""
    }</li>`;
  return `<section class="card chat">
    <div class="row-between"><h3>Chat dengan ${esc(nama)}</h3>${isi.length ? `<button class="link" data-action="chat-hapus" data-id="${id}">Bersihkan</button>` : ""}</div>
    <ul class="chat-list" data-chat-list aria-live="polite">
      ${isi.length ? isi.map(gelembung).join("") : `<li class="empty">Coba: "${esc(CONTOH_CHAT[id] ?? "Lagi ngerjain apa?")}"</li>`}
      ${menunggu ? `<li class="chat-dia chat-ketik"><span class="chat-teks">${esc(nama)} sedang mengetik…</span></li>` : ""}
    </ul>
    <form id="form-chat" class="chat-form" data-member="${id}">
      <input name="pesan" autocomplete="off" maxlength="1000" placeholder="Tulis pesan ke ${esc(nama)}…" aria-label="Pesan untuk ${esc(nama)}" ${menunggu ? "disabled" : ""} />
      <button class="btn btn-sm btn-primary" ${menunggu ? "disabled" : ""}>Kirim</button>
    </form>
    ${aktif ? `<p class="hint">"Proyek ini" = ${esc(judulProyek(aktif))}</p>` : ""}
  </section>`;
}

export const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const STATUS_LABEL: Record<Project["status"], string> = {
  antre: "Antre",
  jalan: "Dikerjakan",
  "menunggu-kamu": "Menunggu kamu",
  selesai: "Selesai",
  gagal: "Gagal",
};

const waktu = (iso: string) =>
  new Date(iso).toLocaleString("id-ID", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export const judulProyek = (p: Project) => p.naskah?.judulKerja ?? p.riset?.sudut ?? (p.ide || "Ide baru");

export function renderPanel(s: UiState): string {
  switch (s.view.kind) {
    case "project": {
      const p = s.projects.get(s.view.id);
      return p ? renderProject(p, s) : renderList(s);
    }
    case "member":
      return renderMember(s.view.id, s);
    default:
      return renderList(s);
  }
}

function badge(p: Project) {
  const auto = p.autoSelesai ? ` <span class="badge badge-auto" title="Diselesaikan otomatis sampai siap unggah">Auto</span>` : "";
  return `<span class="badge badge-${p.status}">${STATUS_LABEL[p.status]}</span>${auto}`;
}

/** Tab daftar proyek: "semua" atau satu format. Diingat per browser. */
let tabProyek: string = (() => {
  try {
    return localStorage.getItem("povq-tab-proyek") ?? "semua";
  } catch {
    return "semua";
  }
})();
export function pilihTabProyek(tab: string) {
  tabProyek = tab;
  try {
    localStorage.setItem("povq-tab-proyek", tab);
  } catch {
    /* penyimpanan browser tidak tersedia */
  }
}

function renderList(s: UiState): string {
  const semua = [...s.projects.values()].sort((a, b) => b.dibuat.localeCompare(a.dibuat));
  // tab per tema; tema tanpa proyek tidak ditampilkan supaya ringkas
  const tabs = [
    { id: "semua", nama: "Semua", n: semua.length },
    ...(Object.keys(FORMATS) as Project["format"][])
      .map((f) => ({ id: f, nama: FORMATS[f].nama, n: semua.filter((p) => p.format === f).length }))
      .filter((t) => t.n > 0),
  ];
  const aktif = tabs.some((t) => t.id === tabProyek) ? tabProyek : "semua";
  const list = aktif === "semua" ? semua : semua.filter((p) => p.format === aktif);
  const formats = Object.entries(FORMATS)
    .map(
      ([id, f], i) => `
      <label class="format-opt">
        <input type="radio" name="format" value="${id}" ${i === 0 ? "checked" : ""} />
        <span><strong>${esc(f.nama)}</strong><small>${esc(f.ringkas)}</small></span>
      </label>`,
    )
    .join("");
  return `
  <section class="card">
    <h2>Proyek baru</h2>
    <form id="form-baru" class="stack">
      <div class="format-list">${formats}</div>
      <fieldset class="gaya-pilih">
        <legend>Gaya visual</legend>
        ${Object.entries(GAYA)
          .map(
            ([id, g], i) => `<label class="gaya-opt" title="${esc(g.ringkas)}">
              <input type="radio" name="gaya" value="${id}" ${i === 0 ? "checked" : ""} /><span>${esc(g.nama)}</span></label>`,
          )
          .join("")}
      </fieldset>
      <fieldset class="gaya-pilih">
        <legend>Sumber visual</legend>
        <label class="gaya-opt" title="Seluruh visual dirancang agen Antigravity sebagai kode Remotion. Tanpa Flow, tanpa unggah apa pun.${s.agy ? "" : " (agy belum terpasang)"}">
          <input type="radio" name="sumberVisual" value="antigravity" ${s.agy ? "checked" : "disabled"} /><span>Full Antigravity</span></label>
        <label class="gaya-opt" title="Satu gambar diam per adegan dari aplikasi Gemini, digerakkan oleh React (Remotion). Tanpa kredit Flow.">
          <input type="radio" name="sumberVisual" value="ilustrasi" ${s.agy ? "" : "checked"} /><span>Ilustrasi + gerak</span></label>
        <label class="gaya-opt" title="Klip video dari Google Flow (Veo). Memakai kredit Flow.">
          <input type="radio" name="sumberVisual" value="flow" /><span>Klip Google Flow</span></label>
      </fieldset>
      <label class="field">
        <span>Durasi per video (panjang narasi; tiap part kalau cerita dipecah)</span>
        <select name="durasiTarget">
          <option value="60">± 1 menit</option>
          <option value="90">± 1,5 menit</option>
          <option value="120">± 2 menit</option>
          <option value="180">± 3 menit (batas Shorts & Reels)</option>
        </select>
      </label>
      <label class="field">
        <span>Jumlah part (cerita utuh, nanti dipecah jadi beberapa video)</span>
        <select name="rencanaPart">
          <option value="1">1 video</option>
          <option value="2">2 part</option>
          <option value="3">3 part</option>
          <option value="4">4 part</option>
          <option value="5">5 part</option>
        </select>
      </label>
      <fieldset class="produk-box" data-produk-form>
        <legend>Detail produk afiliasi</legend>
        <p class="hint">Unggah foto/video produk asli dari toko agar AI tidak halusinasi bentuk produk. Adegan masalah/hook tetap pakai animasi AI.</p>
        <label class="field">
          <span>Nama produk</span>
          <input name="produkNama" maxlength="160" placeholder="mis. Kotak Organizer Kabel Meja Kerja" />
        </label>
        <div class="grid-2">
          <label class="field">
            <span>Kisaran harga (opsional)</span>
            <input name="produkHarga" maxlength="80" placeholder="mis. Rp39.000" />
          </label>
          <label class="field">
            <span>Arahan CTA / platform</span>
            <input name="produkCta" list="cta-preset" maxlength="160" value="cek link produk di bio" />
            <datalist id="cta-preset">
              <option value="cek link produk di bio"></option>
              <option value="cek link produk di bio atau kolom komentar"></option>
              <option value="cek keranjang kuning di kiri bawah (khusus TikTok Shop)"></option>
            </datalist>
          </label>
        </div>
        <label class="field">
          <span>Keunggulan utama produk</span>
          <textarea name="produkKeunggulan" rows="2" maxlength="1000" placeholder="mis. Muat stop kontak 6 lubang, anti berantakan, bagian atas bisa buat tatakan HP"></textarea>
        </label>
        <label class="field"><span>Tampilan produk di video</span><select name="produkTampilan">
            <option value="2d">Digambar 2D & diperagakan (seperti kartun)</option>
            <option value="foto">Foto asli beranimasi (lebih nyata, untuk toko sendiri)</option>
          </select></label>
        <label class="field">
          <span>Link afiliasi (opsional, untuk deskripsi YouTube)</span>
          <input name="produkLink" maxlength="500" placeholder="https://..." />
        </label>
        <label class="field">
          <span>Foto / video produk asli (bisa pilih beberapa sekaligus)</span>
          <input type="file" name="produkFoto" accept="image/*,video/*" multiple />
        </label>
      </fieldset>
      <label class="field">
        <span>Ide / sudut cerita (opsional)</span>
        <input name="ide" maxlength="200" placeholder="mis. kabel meja kerja selalu kusut, atau kosongkan" />
      </label>
      <button class="btn btn-primary" type="submit">Serahkan ke tim</button>
      <p class="hint">Kosongkan ide supaya Dimas memilih topik sendiri.</p>
    </form>
  </section>

  <section class="card">
    <h2>Proyek <span class="count">${semua.length}</span></h2>
    ${
      tabs.length > 2
        ? `<div class="tab-proyek" role="tablist" aria-label="Tema proyek">${tabs
            .map(
              (t) =>
                `<button type="button" role="tab" aria-selected="${t.id === aktif}" data-action="tab-proyek" data-tab="${t.id}">${esc(t.nama)} <span class="count">${t.n}</span></button>`,
            )
            .join("")}</div>`
        : ""
    }
    ${
      list.length
        ? `<ul class="project-list">${list
            .map(
              (p) => `
          <li>
            <button class="project-row" data-action="buka" data-id="${p.id}">
              <span class="project-title">${esc(judulProyek(p))}</span>
              <span class="project-meta">${aktif === "semua" ? `${esc(FORMATS[p.format].nama)} · ` : ""}${esc(STAGES.find((x) => x.id === p.tahap)?.nama)}</span>
              ${badge(p)}
            </button>
          </li>`,
            )
            .join("")}</ul>`
        : `<p class="empty">Belum ada proyek. Buat satu di atas, lalu lihat timnya bekerja.</p>`
    }
  </section>

  ${renderAntrean(s)}
  ${renderSettings(s)}
  ${renderTeam()}`;
}

/** Antrean tayang otomatis + pengaturan jadwalnya. */
function renderAntrean(s: UiState): string {
  const j = s.settings.jadwal;
  const antre = [...s.projects.values()]
    .filter((p) => p.antrean && !p.antrean.selesai)
    .sort((a, b) => a.antrean!.masuk.localeCompare(b.antrean!.masuk));
  const baris = antre
    .map((p, i) => {
      const ket = p.antrean!.tayang
        ? `Tayang ${waktu(p.antrean!.tayang)}`
        : p.status === "gagal"
          ? "Gagal dibuat, buka proyeknya"
          : i < 2
            ? `Sedang dibuat · ${esc(STAGES.find((x) => x.id === p.tahap)?.nama)}`
            : "Menunggu giliran";
      return `<li class="antrean-baris">
        <button class="link" data-action="buka" data-id="${p.id}">${i + 1}. ${esc(judulProyek(p))}</button>
        <span class="muted">${ket}</span>
        <span class="row">${i ? `<button class="btn btn-sm btn-ghost" data-action="antrean" data-aksi="duluan" data-id="${p.id}">Dahulukan</button>` : ""}
          <button class="btn btn-sm btn-ghost" data-action="antrean" data-aksi="keluar" data-id="${p.id}">Keluarkan</button></span>
      </li>`;
    })
    .join("");
  const cek = (k: Platform) =>
    `<label class="check"><input type="checkbox" name="jadwalPlatform" value="${k}" ${j.platform.includes(k) ? "checked" : ""} /> ${NAMA_PLATFORM[k]}${s.platform[k]?.siap ? "" : ' <span class="muted">(belum terhubung)</span>'}</label>`;
  return `
  <section class="card">
    <h2>Tayang otomatis</h2>
    <form id="form-jadwal" class="stack">
      <label class="check"><input type="checkbox" name="jadwalAktif" ${j.aktif ? "checked" : ""} /> Aktif: video di antrean dibuat lalu tayang sendiri</label>
      <div class="grid-2">
        <label class="field"><span>Tayang tiap (hari)</span><input type="number" min="1" max="14" name="jadwalTiap" value="${j.tiapHari}" /></label>
        <label class="field"><span>Jam tayang (WIB)</span><input type="time" name="jadwalJam" value="${esc(j.jam)}" /></label>
      </div>
      <div class="row">${(Object.keys(NAMA_PLATFORM) as Platform[]).map(cek).join("")}</div>
      <button class="btn btn-sm" type="submit">Simpan jadwal</button>
    </form>
    ${j.terakhir ? `<p class="hint">Tayang otomatis terakhir ${waktu(j.terakhir)}.</p>` : ""}
    ${antre.length ? `<ol class="antrean-list">${baris}</ol>` : `<p class="empty">Antrean kosong. Buka proyek lalu klik "Masukkan antrean tayang".</p>`}
    <p class="hint">Dua proyek teratas dibuat sampai siap tanpa menunggu persetujuan. Begitu video jadi, jam tayangnya ditetapkan; keluarkan dari antrean kalau belum cocok.</p>
  </section>`;
}

function renderSettings(s: UiState): string {
  const st = s.settings;
  return `
  <details class="card">
    <summary><h2>Pengaturan</h2></summary>
    <form id="form-settings" class="stack">
      <div class="grid-2">
        <label class="field"><span>Kredit Flow / bulan</span><input type="number" min="0" name="kreditBulanan" value="${st.kreditBulanan}" /></label>
        <label class="field"><span>Terpakai bulan ini</span><input type="number" min="0" name="kreditTerpakai" value="${st.kreditTerpakai}" /></label>
        <label class="field"><span>Biaya klip Fast</span><input type="number" min="0" name="biayaFast" value="${st.biayaFast}" /></label>
        <label class="field"><span>Biaya klip Quality</span><input type="number" min="0" name="biayaQuality" value="${st.biayaQuality}" /></label>
        <label class="field"><span>Mode render</span>
          <select name="modeRender">
            <option value="fast" ${st.modeRender === "fast" ? "selected" : ""}>Fast (hemat)</option>
            <option value="quality" ${st.modeRender === "quality" ? "selected" : ""}>Quality</option>
          </select>
        </label>
        <label class="field"><span>Durasi per klip (detik)</span><input type="number" min="1" name="durasiKlip" value="${st.durasiKlip}" /></label>
      </div>
      <label class="check"><input type="checkbox" name="otomatis" ${st.otomatis ? "checked" : ""} /> Lanjut otomatis antar tahap AI</label>
      <label class="check"><input type="checkbox" name="subtitle" ${st.subtitle ? "checked" : ""} /> Tempel subtitle ke video</label>
      <label class="check"><input type="checkbox" name="narasiTts" ${st.narasiTts ? "checked" : ""} /> Narasi suara dari Gemini TTS (suara konsisten, prompt Veo tanpa dialog)</label>
      <label class="field"><span>Gambar adegan (mode Ilustrasi)</span>
        <select name="mesinGambar">
          <option value="otomatis" ${st.mesinGambar === "otomatis" ? "selected" : ""}>Otomatis (Flux via Pollinations, gratis)</option>
          <option value="manual" ${st.mesinGambar === "manual" ? "selected" : ""}>Manual di aplikasi Gemini (kualitas terbaik)</option>
        </select>
      </label>
      <label class="check"><input type="checkbox" name="efekSuara" ${st.efekSuara ? "checked" : ""} /> Efek suara per format (horor: suara lebih berat & bergema + dengung latar mencekam)</label>
      <label class="field"><span>Watermark di pojok kanan atas video</span>
        <input name="watermark" maxlength="30" value="${esc(st.watermark ?? "PovQ")}" placeholder="kosongkan = tanpa watermark" />
      </label>
      <label class="field"><span>Mesin video</span>
        <select name="mesinVideo">
          <option value="template" ${st.mesinVideo !== "antigravity" ? "selected" : ""}>Template bawaan (cepat)</option>
          <option value="antigravity" ${st.mesinVideo === "antigravity" ? "selected" : ""}>Antigravity: dirancang khusus per cerita (lebih lama)${s.agy ? "" : " — agy belum terpasang"}</option>
        </select>
      </label>
      <label class="field"><span>Mesin suara narasi</span>
        <select name="mesinSuara">
          <option value="voxcpm" ${st.mesinSuara === "voxcpm" ? "selected" : ""}>Gratis tanpa kuota (Edge TTS cepat / VoxCPM lokal)${s.voxcpm ? "" : " — belum terpasang"}</option>
          <option value="gemini" ${st.mesinSuara === "gemini" ? "selected" : ""}>Gemini TTS (cepat, kuota harian)</option>
        </select>
      </label>
      <label class="field"><span>Volume suara asli klip saat ada narasi (%)</span><input type="number" min="0" max="100" name="volumeKlip" value="${Math.round(st.volumeKlip * 100)}" /></label>
      <p class="hint">Cek angka biaya di Google Flow karena bisa berubah. Kalau "lanjut otomatis" mati, tiap tahap menunggu persetujuanmu.</p>
      <button class="btn" type="submit">Simpan pengaturan</button>
    </form>
  </details>`;
}

function renderTeam(): string {
  return `
  <section class="card">
    <h2>Tim</h2>
    <ul class="team-list">
      <li><button class="team-row" data-action="member" data-id="${OWNER.id}">
        <span class="swatch" style="background:${OWNER.look.shirt2}"></span>
        <span><strong>${esc(OWNER.nama)}</strong> · ${esc(OWNER.role)}</span>
      </button></li>
      <li><button class="team-row" data-action="member" data-id="${SEKRETARIS.id}">
        <span class="swatch" style="background:${SEKRETARIS.look.shirt}"></span>
        <span><strong>${esc(SEKRETARIS.nama)}</strong> · ${esc(SEKRETARIS.role)}</span>
      </button></li>
      ${TEAM.map(
        (m) => `
        <li><button class="team-row" data-action="member" data-id="${m.id}">
          <span class="swatch" style="background:${m.look.shirt}"></span>
          <span><strong>${esc(m.nama)}</strong> · ${esc(m.role)}</span>
        </button></li>`,
      ).join("")}
    </ul>
  </section>`;
}

function renderOwner(s: UiState): string {
  const semua = [...s.projects.values()];
  const tunggu = semua.filter((p) => p.status === "menunggu-kamu").sort((a, b) => b.dibuat.localeCompare(a.dibuat));
  const jalan = semua.filter((p) => p.status === "jalan" || p.status === "antre").length;
  const tayang = semua.filter((p) => p.unggahan.some((u) => u.status === "berhasil")).length;
  const video = semua.filter((p) => p.video).length;
  // semua catatan kerja tim (bukan tindakanmu sendiri), terbaru dulu
  const laporan = semua
    .flatMap((p) => p.log.filter((l) => l.oleh !== "Kamu").map((l) => ({ ...l, p })))
    .sort((a, b) => b.waktu.localeCompare(a.waktu))
    .slice(0, 25);
  const baris = (p: Project) =>
    `<li><button class="project-row" data-action="buka" data-id="${p.id}"><span class="project-title">${esc(judulProyek(p))}</span>${badge(p)}</button></li>`;
  return `
  <div class="crumbs"><button class="link" data-action="kembali">← Semua proyek</button></div>
  <section class="card">
    <div class="member-head">
      <span class="swatch swatch-lg" style="background:${OWNER.look.shirt2}"></span>
      <div><h2>Ruang ${esc(OWNER.nama)}</h2><p class="role">${esc(OWNER.role)} DPO Studio</p></div>
    </div>
    <p>${esc(OWNER.tugas)}</p>
    <dl class="owner-stat">
      <div><dt>Proyek</dt><dd>${semua.length}</dd></div>
      <div><dt>Sedang jalan</dt><dd>${jalan}</dd></div>
      <div><dt>Video jadi</dt><dd>${video}</dd></div>
      <div><dt>Sudah tayang</dt><dd>${tayang}</dd></div>
    </dl>
  </section>
  <section class="card">
    <h3>Menunggu keputusanmu</h3>
    ${tunggu.length ? `<ul class="project-list">${tunggu.map(baris).join("")}</ul>` : `<p class="empty">Tidak ada yang perlu dicek. Tim sedang aman.</p>`}
  </section>
  <section class="card">
    <h3>Laporan tim</h3>
    ${
      laporan.length
        ? `<ul class="log">${laporan
            .map((l) => `<li><time>${waktu(l.waktu)}</time> <strong>${esc(l.oleh)}</strong> · ${esc(l.pesan)} <button class="link" data-action="buka" data-id="${l.p.id}">${esc(judulProyek(l.p))}</button></li>`)
            .join("")}</ul>`
        : `<p class="empty">Belum ada laporan.</p>`
    }
  </section>`;
}

/** Laiza: agenda Kiyu hari ini (yang perlu diputuskan, yang sedang jalan, yang baru selesai). */
function renderSekretaris(s: UiState): string {
  const semua = [...s.projects.values()];
  const baris = (p: Project) =>
    `<li><button class="project-row" data-action="buka" data-id="${p.id}"><span class="project-title">${esc(judulProyek(p))}</span>${badge(p)}</button></li>`;
  const bagian = (judul: string, list: Project[], kosong: string) =>
    `<section class="card"><h3>${judul}</h3>${list.length ? `<ul class="project-list">${list.map(baris).join("")}</ul>` : `<p class="empty">${kosong}</p>`}</section>`;
  const tunggu = semua.filter((p) => p.status === "menunggu-kamu");
  const gagal = semua.filter((p) => p.status === "gagal");
  const jalan = semua.filter((p) => p.status === "jalan" || p.status === "antre");
  const hariIni = new Date().toDateString();
  const selesaiHariIni = semua.filter((p) => p.video && new Date(p.video.dibuat).toDateString() === hariIni);
  return `
  <div class="crumbs"><button class="link" data-action="kembali">← Semua proyek</button></div>
  <section class="card">
    <div class="member-head">
      <span class="swatch swatch-lg" style="background:${SEKRETARIS.look.shirt}"></span>
      <div><h2>${esc(SEKRETARIS.nama)}</h2><p class="role">${esc(SEKRETARIS.role)}</p></div>
    </div>
    <p>${esc(SEKRETARIS.tugas)}</p>
    <p class="hint">${tunggu.length ? `Sayang, ada ${tunggu.length} proyek yang nunggu keputusanmu.` : "Agenda kamu aman hari ini. Istirahat juga ya."}</p>
  </section>
  ${renderChat(SEKRETARIS.id, SEKRETARIS.nama, s)}
  ${bagian("Perlu keputusan Kiyu", tunggu, "Tidak ada.")}
  ${gagal.length ? bagian("Ada kendala", gagal, "") : ""}
  ${bagian("Sedang dikerjakan tim", jalan, "Tim sedang santai.")}
  ${bagian("Video jadi hari ini", selesaiHariIni, "Belum ada video baru hari ini.")}`;
}

function renderMember(id: string, s: UiState): string {
  if (id === OWNER.id) return renderOwner(s);
  if (id === SEKRETARIS.id) return renderSekretaris(s);
  const m = memberById(id);
  if (!m) return renderList(s);
  const kerjaan = [...s.projects.values()].filter((p) => m.stages.includes(p.tahap) && p.status !== "selesai");
  const log = [...s.projects.values()]
    .flatMap((p) => p.log.filter((l) => l.oleh === m.nama).map((l) => ({ ...l, p })))
    .sort((a, b) => b.waktu.localeCompare(a.waktu))
    .slice(0, 12);
  return `
  <div class="crumbs"><button class="link" data-action="kembali">← Semua proyek</button></div>
  <section class="card">
    <div class="member-head">
      <span class="swatch swatch-lg" style="background:${m.look.shirt}"></span>
      <div><h2>${esc(m.nama)}</h2><p class="role">${esc(m.role)}</p></div>
    </div>
    <p>${esc(m.tugas)}</p>
  </section>
  ${renderChat(m.id, m.nama, s)}
  <section class="card">
    <h3>Sedang dipegang</h3>
    ${
      kerjaan.length
        ? `<ul class="project-list">${kerjaan
            .map((p) => `<li><button class="project-row" data-action="buka" data-id="${p.id}"><span class="project-title">${esc(judulProyek(p))}</span>${badge(p)}</button></li>`)
            .join("")}</ul>`
        : `<p class="empty">${m.id === "produser" ? "Ratna mengawasi semua proyek." : "Tidak ada kerjaan. Waktunya ngopi."}</p>`
    }
  </section>
  <section class="card">
    <h3>Catatan kerja</h3>
    ${log.length ? `<ul class="log">${log.map((l) => `<li><time>${waktu(l.waktu)}</time> ${esc(l.pesan)}</li>`).join("")}</ul>` : `<p class="empty">Belum ada catatan.</p>`}
  </section>`;
}

function stepper(p: Project): string {
  const idx = STAGES.findIndex((x) => x.id === p.tahap);
  return `<ol class="stepper">${STAGES.map((st, i) => {
    const cls = i < idx || p.status === "selesai" ? "done" : i === idx ? `now now-${p.status}` : "";
    return `<li class="${cls}" title="${esc(st.nama)} — ${esc(memberForStage(st.id).nama)}"><span>${i + 1}</span><em>${esc(st.pendek)}</em></li>`;
  }).join("")}</ol>`;
}

function aksi(p: Project, s: UiState): string {
  const m = memberForStage(p.tahap);
  const tahapNama = STAGES.find((x) => x.id === p.tahap)?.nama;
  if (p.status === "jalan") return `<div class="callout">${esc(m.nama)} sedang mengerjakan <strong>${esc(tahapNama)}</strong>…</div>`;
  if (p.status === "antre") return `<div class="callout">Menunggu ${esc(m.nama)} (${esc(tahapNama)}).</div>`;
  if (p.status === "gagal")
    return `<div class="callout callout-bad"><strong>${esc(tahapNama)} gagal:</strong> ${esc(p.galat)}
      <div class="row"><button class="btn" data-action="ulang" data-tahap="${p.tahap}">Coba lagi</button></div></div>`;
  if (p.status === "selesai" && p.dipecahMenjadi?.length)
    return `<div class="callout callout-ok">Video sudah dipecah menjadi ${p.dipecahMenjadi.length} part. Lanjutkan caption & unggah di proyek tiap part:
      <div class="row">${p.dipecahMenjadi
        .map((id, i) => (s.projects.has(id) ? `<button class="btn btn-sm" data-action="buka" data-id="${id}">Buka Part ${i + 1}</button>` : ""))
        .join("")}</div></div>`;
  if (p.status === "selesai")
    return `<div class="callout callout-ok">Proyek selesai. Lihat saran Yoga di bawah untuk video berikutnya.</div>`;
  const petunjuk = PETUNJUK[p.tahap]?.(p, s) ?? `Cek hasil ${esc(tahapNama)}, sunting bila perlu, lalu lanjutkan.`;
  return `<div class="callout callout-you">
    <strong>Giliranmu:</strong> ${petunjuk}
    <div class="row"><button class="btn btn-primary" data-action="lanjut">Setujui & lanjut</button></div>
  </div>`;
}

export const PETUNJUK: Partial<Record<Project["tahap"], (p: Project, s: UiState) => string>> = {
  paket: () => "Cek judul, caption, dan hashtag dari Putri di bawah. Sunting bila perlu, simpan, lalu setujui.",
  unggah: (p) =>
    p.format === "afiliasi"
      ? /keranjang kuning/i.test(p.produk?.cta ?? "")
        ? "Hubungkan akun lalu unggah ke platform pilihanmu. Untuk TikTok Shop Affiliate, kirim ke <strong>Draft TikTok</strong> dulu lalu tautkan keranjang kuning secara manual di aplikasi TikTok sebelum publish."
        : "Hubungkan akun lalu unggah ke platform pilihanmu. Pastikan link afiliasi Shopee produk ini sudah ada di link bio sebelum video tayang, karena CTA video mengarah ke sana."
      : "Hubungkan akun lalu unggah ke platform pilihanmu di bagian Unggah. Setelah minimal satu tayang, lanjutkan ke Analisis.",
  render: (p, s) => {
    if (p.sumberVisual === "antigravity") {
      if (p.format === "afiliasi") {
        const kurang = (p.adegan ?? []).filter((a) => a.pakaiProduk && !a.klip);
        if (kurang.length) {
          return `Unggah minimal 1 <strong>foto/video produk asli</strong> di kartu <strong>Produk Afiliasi</strong> di bawah agar adegan produk (${kurang.map((a) => a.no).join(", ")}) memakai wujud produk asli (tidak halusinasi AI). Setelah terpasang, klik <strong>Setujui & lanjut</strong>.`;
        }
        return "Foto produk asli sudah terpasang ke adegan produk, sedangkan adegan hook/masalah dirancang Antigravity. Cek pratinjau di bawah lalu setujui untuk merender.";
      }
      return "Visual proyek ini dirancang Antigravity langsung di tahap edit. Tidak perlu Flow atau unggah apa pun, cukup setujui untuk lanjut.";
    }
    if (p.sumberVisual === "ilustrasi" && s.settings.mesinGambar === "otomatis") {
      const ada = p.adegan?.filter((a) => a.klip).length ?? 0;
      const kurangProduk = p.format === "afiliasi" ? (p.adegan ?? []).filter((a) => a.pakaiProduk && !a.klip).length : 0;
      return `Bayu sedang menggambar otomatis (${ada}/${p.adegan?.length ?? 0} selesai).${
        kurangProduk ? ` <strong>${kurangProduk} adegan produk</strong> sengaja tidak digambar AI: unggah foto produk asli di kartu <strong>Produk Afiliasi</strong>.` : " Setelah semua jadi, video dirakit sendiri."
      } Kalau ada gambar yang kurang pas, klik <strong>Gambar ulang</strong> atau seret gambarmu sendiri ke adegan itu.
        <div class="row"><button class="btn btn-sm" data-action="gambar-semua">Lanjutkan menggambar</button></div>`;
    }
    if (p.sumberVisual === "ilustrasi") {
      return `Buka <a href="https://gemini.google.com/app" target="_blank" rel="noopener">aplikasi Gemini</a>, salin prompt gambar tiap adegan (tombol <strong>Salin prompt</strong>), unduh gambarnya berurutan, lalu seret semua gambar ke kotak di bagian Adegan.${p.format === "afiliasi" ? " Untuk adegan bertanda <strong>Foto produk asli</strong>, unggah foto produk dari toko di kartu Produk Afiliasi." : ""} Tidak memakai kredit Flow.`;
    }
    const sisa = s.settings.kreditBulanan - s.settings.kreditTerpakai;
    return `Buka <a href="https://labs.google/fx/tools/flow" target="_blank" rel="noopener">Google Flow</a>, salin prompt tiap adegan, render (mode ${p.kredit?.mode === "quality" ? "Quality" : "Fast"}), lalu unggah klipnya di bawah. Estimasi <strong>${p.kredit?.total ?? 0}</strong> kredit, sisa ${sisa}.
      <span class="sub">Sudah edit sendiri? <label class="link file-link">Unggah video final<input type="file" accept="video/*" data-upload="video" /></label> dan lewati Nanda.</span>`;
  },
};

function sectionRiset(p: Project) {
  const r = p.riset;
  if (!r) return "";
  return `<details class="card" open><summary><h3>Riset · Dimas</h3>${ulangBtn("riset")}</summary>
    <p><strong>${esc(r.sudut)}</strong></p>
    <p class="muted">${esc(r.alasan)}</p>
    <ul class="bullets">${(r.fakta ?? []).map((f) => `<li>${esc(f)}</li>`).join("")}</ul>
    <p class="tags">${(r.kataKunci ?? []).map((k) => `<span>${esc(k)}</span>`).join("")}</p>
  </details>`;
}

function sectionNaskah(p: Project) {
  const n = p.naskah;
  if (!n) return "";
  if (n.part?.length) {
    return `<details class="card" open><summary><h3>Naskah utuh · Sari</h3>${ulangBtn("naskah")}</summary>
    <div class="stack" data-edit="naskah-part">
      <label class="field"><span>Judul cerita</span><input data-f="judulKerja" value="${esc(n.judulKerja)}" /></label>
      ${n.part
        .map(
          (b, i) => `<fieldset class="part-box" data-part="${i}">
          <legend>Part ${i + 1}${i === n.part!.length - 1 ? " (tamat)" : ""}</legend>
          <label class="field"><span>Hook</span><textarea data-p="hook" rows="2">${esc(b.hook)}</textarea></label>
          <label class="field"><span>Narasi</span><textarea data-p="narasi" rows="5">${esc(b.narasi)}</textarea></label>
          <label class="field"><span>Ajakan (CTA)</span><input data-p="cta" value="${esc(b.cta)}" /></label>
        </fieldset>`,
        )
        .join("")}
      <div class="row"><button class="btn btn-sm" data-action="simpan-naskah-part">Simpan naskah</button></div>
    </div>
  </details>`;
  }
  return `<details class="card" open><summary><h3>Naskah · Sari</h3>${ulangBtn("naskah")}</summary>
    <div class="stack" data-edit="naskah">
      <label class="field"><span>Judul kerja</span><input data-f="judulKerja" value="${esc(n.judulKerja)}" /></label>
      <label class="field"><span>Hook</span><textarea data-f="hook" rows="2">${esc(n.hook)}</textarea></label>
      <label class="field"><span>Narasi</span><textarea data-f="narasi" rows="6">${esc(n.narasi)}</textarea></label>
      <label class="field"><span>Ajakan (CTA)</span><input data-f="cta" value="${esc(n.cta)}" /></label>
      <div class="row"><button class="btn btn-sm" data-action="simpan-naskah">Simpan naskah</button></div>
    </div>
  </details>`;
}

const urutan = (t: Project["tahap"]) => STAGES.findIndex((x) => x.id === t);
const bolehUnggahKlip = (p: Project) =>
  (p.format === "afiliasi" ? urutan(p.tahap) >= urutan("storyboard") : urutan(p.tahap) >= urutan("render")) &&
  urutan(p.tahap) <= urutan("edit") &&
  p.status !== "jalan";

function sectionProduk(p: Project) {
  if (p.format !== "afiliasi") return "";
  const pr = p.produk ?? { nama: p.ide || "" };
  const foto = pr.foto ?? [];
  return `<details class="card" open><summary><h3>Produk Afiliasi · Aset Asli</h3></summary>
    <p class="hint">Foto/video produk asli dipakai langsung di adegan showcase (tidak digambar ulang AI) supaya bentuk produk 100% akurat dan tidak melanggar aturan marketplace.</p>
    <div class="dropzone" data-drop="produk" tabindex="0">
      <strong>Seret foto atau video produk asli ke sini</strong>
      <span>Format JPG, PNG, WebP, atau MP4 (bisa pilih beberapa sekaligus). Foto 1:1 marketplace otomatis dibingkai utuh agar tidak terpotong.</span>
      <label class="btn btn-sm file-btn">Unggah foto/video produk<input type="file" accept="image/*,video/*" multiple data-upload="produk" /></label>
    </div>
    ${
      foto.length
        ? `<div class="produk-grid">${foto
            .map(
              (f, idx) => `<div class="produk-thumb">
                ${
                  /\.(png|jpe?g|webp)$/i.test(f)
                    ? `<img src="/media/${p.id}/${encodeURIComponent(f)}" alt="Produk ${idx + 1}" loading="lazy" />`
                    : `<video src="/media/${p.id}/${encodeURIComponent(f)}#t=0.5" muted playsinline preload="metadata"></video>`
                }
                <div class="produk-meta">
                  <span>Produk ${idx + 1}</span>
                  <button class="link link-bad" data-action="hapus-foto-produk" data-file="${esc(f)}" title="Hapus aset produk ini">Hapus</button>
                </div>
              </div>`,
            )
            .join("")}</div>
          ${p.adegan?.length ? `<div class="row"><button class="btn btn-sm" data-action="pakai-produk-semua">Pasang ulang ke semua adegan produk</button></div>` : ""}`
        : `<p class="empty">Belum ada foto/video produk asli yang diunggah.</p>`
    }
    <div class="stack produk-info-edit" data-edit="produk">
      <label class="field"><span>Nama produk</span><input data-f="nama" maxlength="160" value="${esc(pr.nama)}" /></label>
      <div class="grid-2">
        <label class="field"><span>Kisaran harga</span><input data-f="harga" maxlength="80" value="${esc(pr.harga ?? "")}" placeholder="mis. Rp39.000" /></label>
        <label class="field"><span>Arahan CTA</span><input data-f="cta" maxlength="160" value="${esc(pr.cta ?? "")}" placeholder="mis. cek link produk di bio" /></label>
      </div>
      <label class="field"><span>Keunggulan utama</span><textarea data-f="keunggulan" rows="2" maxlength="1000">${esc(pr.keunggulan ?? "")}</textarea></label>
      <label class="field"><span>Tampilan produk di video</span><select data-f="tampilanProduk">
            <option value="2d">Digambar 2D & diperagakan (seperti kartun)</option>
            <option value="foto"${pr.tampilanProduk === "foto" ? " selected" : ""}>Foto asli beranimasi (lebih nyata, untuk toko sendiri)</option>
          </select></label>
      <label class="field"><span>Link afiliasi Shopee</span><input data-f="link" maxlength="500" value="${esc(pr.link ?? "")}" placeholder="https://s.shopee.co.id/..." /></label>
      <div class="row"><button class="btn btn-sm" data-action="simpan-produk">Simpan info produk</button></div>
    </div>
    <div class="etalase-box">
      <p class="hint">${
        pr.nomor
          ? `Di etalase link bio sebagai <strong>#${pr.nomor}</strong>. CTA bisa: "cari nomor ${pr.nomor} di link bio".`
          : pr.link
            ? "Belum masuk etalase link bio. Klik Perbarui etalase."
            : "Isi link afiliasi Shopee dulu supaya produk ini tampil di etalase link bio."
      }</p>
      <div class="row"><button class="btn btn-sm" data-action="perbarui-etalase">Perbarui etalase</button></div>
    </div>
  </details>`;
}

function sectionVideo(p: Project) {
  const v = p.video;
  if (!v) return "";
  const src = `/media/${p.id}/${encodeURIComponent(v.file)}?v=${encodeURIComponent(v.dibuat)}`;
  return `<section class="card"><h3>Video final · Nanda</h3>
    <video class="preview" controls preload="metadata" src="${src}"></video>
    <p class="muted">${Math.round(v.durasi)} detik · 1080×1920${v.mesin === "antigravity" ? " · dirancang Antigravity" : ""}</p>
    ${
      v.agy
        ? `<p class="hint">Mau disempurnakan? Buka folder <code>${esc(v.agy)}</code> di Antigravity, minta perubahan pada <code>src/Video.tsx</code>, lalu klik "Render ulang"${p.seri ? " di proyek induknya" : ""}. "Rancang ulang" langsung meminta Antigravity membuat rancangan baru dari awal lalu merender.</p>`
        : ""
    }
    <div class="row">
      <a class="btn btn-sm" href="${src}" download>Unduh video</a>
      ${v.subtitle ? `<a class="btn btn-sm" href="/media/${p.id}/${v.subtitle}" download>Unduh subtitle (.srt)</a>` : ""}
      ${p.sumberVisual === "antigravity" || p.adegan?.every((a) => a.klip) ? ulangBtn("edit").replace("Ulangi", "Render ulang") : ""}
      ${v.agy ? `<button class="btn btn-sm" data-action="rancang-ulang">Rancang ulang</button>` : ""}
    </div>
  </section>`;
}


function sectionPaket(p: Project) {
  const k = p.paket;
  if (!k) return "";
  return `<details class="card" open><summary><h3>Judul & caption · Putri</h3>${ulangBtn("paket")}</summary>
    <div class="stack" data-edit="paket">
      <p class="eyebrow">YouTube Shorts</p>
      <label class="field"><span>Judul <em class="counter" data-max="100"></em></span><input data-f="youtube.judul" maxlength="100" value="${esc(k.youtube.judul)}" /></label>
      <label class="field"><span>Deskripsi</span><textarea data-f="youtube.deskripsi" rows="6">${esc(k.youtube.deskripsi)}</textarea></label>
      <label class="field"><span>Tag (pisah koma)</span><input data-f="youtube.tags" value="${esc(k.youtube.tags.join(", "))}" /></label>
      <p class="eyebrow">TikTok</p>
      <label class="field"><span>Caption <em class="counter" data-max="2200"></em></span><textarea data-f="tiktok.caption" rows="3">${esc(k.tiktok.caption)}</textarea></label>
      <p class="eyebrow">Instagram Reels</p>
      <label class="field"><span>Caption <em class="counter" data-max="2200"></em></span><textarea data-f="instagram.caption" rows="5">${esc(k.instagram.caption)}</textarea></label>
      <div class="row">
        <button class="btn btn-sm" data-action="simpan-paket">Simpan caption</button>
        <button class="btn btn-sm btn-ghost" data-action="salin-caption" data-p="tiktok">Salin caption TikTok</button>
        <button class="btn btn-sm btn-ghost" data-action="salin-caption" data-p="instagram">Salin caption IG</button>
      </div>
      <p class="eyebrow">Komentar tersemat (dari akun PovQ)</p>
      <p class="hint">Setelah video tayang, kirim salah satu komentar ini dari akun PovQ lalu sematkan (tekan lama komentar → Sematkan). Pertanyaan yang gampang dijawab memancing penonton ikut berkomentar.</p>
      ${
        k.komentar?.length
          ? k.komentar
              .map(
                (c, i) => `<div class="komentar-opsi">
                  <label class="field"><span>Pilihan ${i + 1} <em class="counter" data-max="150"></em></span><textarea data-f="komentar.${i}" maxlength="150" rows="2">${esc(c)}</textarea></label>
                  <button class="btn btn-sm btn-ghost" data-action="salin-komentar" data-i="${i}">Salin</button>
                </div>`,
              )
              .join("")
          : ""
      }
      <div class="row">
        <button class="btn btn-sm${k.komentar?.length ? " btn-ghost" : ""}" data-action="buat-komentar">${k.komentar?.length ? "Buat ulang komentar" : "Buatkan komentar"}</button>
      </div>
    </div>
  </details>`;
}

function sectionUnggah(p: Project, s: UiState) {
  if (!p.paket || !p.video || urutan(p.tahap) < urutan("unggah")) return "";
  const kartu = (Object.keys(NAMA_PLATFORM) as Platform[])
    .filter((k) => s.platform[k])
    .map((k) => {
      const st = s.platform[k];
      const riwayat = p.unggahan.filter((u) => u.platform === k);
      const proses = riwayat.some((u) => u.status === "proses");
      const status = st.siap
        ? `<span class="ok">Terhubung${st.akun ? `: ${esc(st.akun)}` : ""}</span>`
        : st.catatan
          ? `<span class="muted">${esc(st.catatan)}</span>`
          : `<span class="muted">Belum terhubung</span>`;
      const tombolAkun = st.perluLogin && !st.catatan
        ? st.siap
          ? `<button class="btn btn-sm btn-ghost" data-action="putus" data-p="${k}">Putuskan</button>`
          : `<a class="btn btn-sm" href="/api/oauth/${k}">Hubungkan ${NAMA_PLATFORM[k]}</a>`
        : "";
      const opsi = k === "youtube"
        ? `<select data-opsi="privasi" aria-label="Privasi YouTube">
             <option value="private">Privat</option><option value="unlisted">Tidak publik</option><option value="public">Publik</option>
           </select>`
        : k === "tiktok"
          ? `<select data-opsi="privasi" aria-label="Privasi TikTok">
               <option value="DRAFT">Kirim ke draft TikTok (posting dari aplikasi)</option><option value="SELF_ONLY">Langsung, hanya saya</option><option value="PUBLIC_TO_EVERYONE">Langsung, publik</option><option value="MUTUAL_FOLLOW_FRIENDS">Langsung, teman</option>
             </select>`
          : "";
      return `<div class="platform" data-platform="${k}">
        <div class="platform-head"><strong>${NAMA_PLATFORM[k]}</strong>${status}</div>
        <div class="row">${tombolAkun}
          ${st.siap ? `${opsi}<button class="btn btn-sm btn-primary" data-action="unggah" data-p="${k}" ${proses ? "disabled" : ""}>${proses ? "Mengunggah..." : `Unggah ke ${NAMA_PLATFORM[k]}`}</button>` : ""}
        </div>
        ${riwayat.length ? `<ul class="log">${riwayat
          .map((u) => `<li><time>${waktu(u.waktu)}</time> <span class="st-${u.status}">${u.status}</span> ${u.url ? `<a href="${esc(u.url)}" target="_blank" rel="noopener">${esc(u.url)}</a>` : ""} ${u.pesan ? esc(u.pesan) : ""}</li>`)
          .join("")}</ul>` : ""}
      </div>`;
    })
    .join("");
  return `<section class="card"><h3>Unggah · Putri</h3>
    <p class="hint">Video ditandai sebagai konten AI. Mulai dari privat dulu, cek di aplikasinya, baru publikasikan.</p>
    <div class="stack">${kartu}</div>
  </section>`;
}

const angka = (n: number) => n.toLocaleString("id-ID");

function sectionAnalisis(p: Project) {
  if (urutan(p.tahap) < urutan("analisis")) return "";
  const a = p.analisis;
  const st = p.statistik;
  const tot = st.reduce((acc, x) => ({ v: acc.v + x.views, l: acc.l + x.likes, k: acc.k + x.komentar }), { v: 0, l: 0, k: 0 });
  return `<section class="card"><h3>Analisis · Yoga</h3>
    ${
      st.length
        ? `<table class="stats"><thead><tr><th>Platform</th><th>Views</th><th>Like</th><th>Komentar</th></tr></thead><tbody>
          ${st.map((x) => `<tr><td>${NAMA_PLATFORM[x.platform]}</td><td>${angka(x.views)}</td><td>${angka(x.likes)}</td><td>${angka(x.komentar)}</td></tr>`).join("")}
          <tr class="total"><td>Total</td><td>${angka(tot.v)}</td><td>${angka(tot.l)}</td><td>${angka(tot.k)}</td></tr>
        </tbody></table>
        <p class="hint">Diambil ${waktu(st[0].diambil)}</p>`
        : `<p class="empty">Belum ada statistik.</p>`
    }
    ${a ? `<p>${esc(a.ringkasan)}</p><p class="eyebrow">Saran</p><ul class="bullets">${a.saran.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
    <div class="row">${p.status !== "jalan" ? ulangBtn("analisis").replace("Ulangi", "Tarik ulang & analisis") : ""}</div>
    <details class="manual"><summary>Isi angka manual</summary>
      <form id="form-statistik" class="manual-form">
        <select name="platform" aria-label="Platform">
          <option value="youtube">YouTube</option><option value="tiktok">TikTok</option><option value="instagram">Instagram</option>
        </select>
        <input name="views" type="number" min="0" placeholder="Views" aria-label="Views" />
        <input name="likes" type="number" min="0" placeholder="Like" aria-label="Like" />
        <input name="komentar" type="number" min="0" placeholder="Komentar" aria-label="Komentar" />
        <button class="btn btn-sm" type="submit">Simpan</button>
      </form>
    </details>
  </section>`;
}

function peringatan(prompt: string) {
  const w = cekKebijakan(prompt);
  return w.length
    ? `<div class="warn" role="note"><strong>Berisiko ditolak Flow:</strong><ul>${w.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>Sunting prompt ini dulu sebelum render.</div>`
    : "";
}

const SUARA_BAWAAN = (p: Project) => {
  if (p.suara) return p.suara;
  if (deteksiGenderProyek(p) === "wanita") {
    if (p.format === "cerita-horor") return "Aoede";
    if (p.format === "pov-sejarah") return "Sulafat";
    return "Laomedeia";
  }
  return FORMATS[p.format].suara;
};

function sectionSuara(p: Project, s: UiState) {
  if (!s.settings.narasiTts || !p.adegan?.length) return "";
  const lokal = s.settings.mesinSuara === "voxcpm" && s.voxcpm;
  const gender = deteksiGenderProyek(p);
  const bawaan = gender === "wanita" ? (s.bawaanLokalWanita?.[p.format] ?? "edge-gadis") : (s.bawaanLokal?.[p.format] ?? "edge-ardi");
  const now = lokal ? (p.suaraLokal ?? bawaan) : SUARA_BAWAAN(p);
  const daftar = lokal ? s.suaraLokal : s.suara;
  return `<section class="card"><h3>Suara narasi · Nanda</h3>
    ${
      gender
        ? `<p class="hint">Karakter utama terdeteksi: <strong>${gender === "wanita" ? "Perempuan" : "Laki-laki"}</strong> — suara otomatis menyesuaikan (bisa kamu ganti di bawah).</p>`
        : ""
    }
    ${
      lokal
        ? `${s.eleven ? `<p class="hint">Suara "ElevenLabs" memakai kredit akun ElevenLabs-mu (kunci di .env). Tiap kalimat disimpan, jadi render ulang tidak memakai kredit lagi. Kalau kuota habis, Nanda otomatis memakai suara Edge (Ardi).</p>` : ""}<p class="hint">Suara "Gemini TTS" (Fenrir, Puck) gratis memakai kunci Gemini (GEMINI_TTS_API_KEY kalau diisi). Sisa kuotanya ada di navbar. Kalau habis, render berhenti dan menunggu kuota pulih supaya suaranya tetap sama, tidak diganti suara lain.</p><p class="hint">Suara "cepat" (Ardi/Gadis, Edge TTS) jadi dalam beberapa detik per kalimat dan butuh internet. Suara "VoxCPM" dibuat di laptopmu, sekitar 1–2 menit per kalimat.</p>
           <p class="hint">Satu suara dipakai untuk semua adegan dan part supaya konsisten.</p>`
        : `<p class="hint">Satu suara dipakai untuk semua adegan. Nanda membacakan seluruh narasi sekaligus dengan Gemini TTS saat mengedit, lalu memotongnya per adegan.</p>
           <p class="hint">Kuota gratis Gemini TTS sekitar 10 permintaan/hari per model. Satu video memakai 1 permintaan, "Dengar contoh" juga 1.</p>`
    }
    <div class="row">
      <label class="gaya-ganti">Suara
        <select data-action-change="ganti-suara" data-lokal="${lokal ? "1" : ""}" aria-label="Pilih suara narasi">
          ${daftar.map((v) => `<option value="${v.id}" ${v.id === now ? "selected" : ""}>${lokal ? esc(v.ket) : `${esc(v.id)} · ${esc(v.ket)}`}</option>`).join("")}
        </select>
      </label>
      <button class="btn btn-sm" data-action="contoh-suara">Dengar contoh</button>
    </div>
    <audio class="contoh-suara" controls hidden></audio>
    ${p.video ? `<p class="hint">Sudah ganti suara? Klik "Render ulang" di bagian Video final.</p>` : ""}
  </section>`;
}

function sectionAdegan(p: Project) {
  if (!p.adegan?.length) return "";
  const gayaNow = p.gaya ?? "sinematik";
  const gantiGaya = p.status === "jalan"
    ? ""
    : `<label class="gaya-ganti">Gaya visual
        <select data-action-change="ganti-gaya" aria-label="Ganti gaya visual">
          ${Object.entries(GAYA).map(([id, g]) => `<option value="${id}" ${id === gayaNow ? "selected" : ""}>${esc(g.nama)}</option>`).join("")}
        </select></label>`;
  const zonaSemua = bolehUnggahKlip(p) && p.sumberVisual !== "antigravity"
    ? `<div class="dropzone" data-drop="semua" tabindex="0">
        <strong>${p.sumberVisual === "ilustrasi" ? "Seret semua gambar (atau ZIP-nya) ke sini" : 'Seret ZIP "download proyek" Flow atau semua klip ke sini'}</strong>
        <span>Tiap file dipasangkan ke adegan lewat angka di nama file, kemiripan nama dengan prompt, lalu urutan waktu dibuat/diunduh. Hasilnya bisa dicek dan ditukar di bawah.</span>
        <label class="btn btn-sm file-btn">atau pilih file<input type="file" accept="video/*,image/*,.zip,application/zip" multiple data-upload="semua" /></label>
      </div>
      <div data-pencocokan></div>`
    : "";
  return `<details class="card" open><summary><h3>${p.sumberVisual === "antigravity" ? "Adegan & arahan visual" : "Adegan & prompt Veo"} · Bayu</h3>${ulangBtn("storyboard")}</summary>
    ${gantiGaya}
    ${zonaSemua}
    <ol class="scenes">${p.adegan
      .map(
        (a) => `
      ${a.part && a.part !== p.adegan![p.adegan!.indexOf(a) - 1]?.part ? `<li class="part-judul">Part ${a.part}</li>` : ""}
      <li class="scene${bolehUnggahKlip(p) ? " droppable" : ""}" data-no="${a.no}" ${bolehUnggahKlip(p) ? `data-drop="klip"` : ""}>
        <div class="scene-head"><strong>Adegan ${a.no}</strong><span class="muted">${a.durasi} dtk</span>${
          p.format === "afiliasi"
            ? a.pakaiProduk
              ? `<span class="badge badge-produk">Produk asli</span>`
              : `<span class="badge">Animasi AI</span>`
            : ""
        }${a.klip ? `<span class="badge badge-selesai">${a.pakaiProduk ? "Foto produk ada" : "Klip ada"}</span>` : ""}</div>
        <p class="muted">${esc(a.visual)}</p>
        <p class="narasi">“${esc(a.narasi)}”</p>
        ${a.gerak ? `<p class="tags"><span>🎥 ${esc(a.gerak.kamera)}</span>${a.gerak.efek.map((e) => `<span>✨ ${esc(e)}</span>`).join("")}</p>` : ""}
        ${peringatan(a.prompt)}
        <label class="field"><span>${a.pakaiProduk ? "Arahan showcase produk" : "Prompt"}</span><textarea data-f="prompt" rows="4">${esc(a.prompt)}</textarea></label>
        <div class="row">
          <button class="btn btn-sm" data-action="salin" data-no="${a.no}">Salin prompt</button>
          ${p.sumberVisual === "ilustrasi" && bolehUnggahKlip(p) && !a.pakaiProduk ? `<button class="btn btn-sm" data-action="gambar-ulang" data-no="${a.no}">${a.klip ? "Gambar ulang" : "Gambar otomatis"}</button>` : ""}
          ${
            bolehUnggahKlip(p) && p.format === "afiliasi" && p.produk?.foto?.length
              ? `<select data-action-change="pilih-foto-produk" data-no="${a.no}" aria-label="Pilih foto produk untuk adegan ${a.no}">
                  <option value="">${a.klip ? "Lepas media (pakai AI)" : "Pilih foto produk…"}</option>
                  ${p.produk.foto.map((f, idx) => `<option value="${esc(f)}" ${a.klip === f ? "selected" : ""}>Produk ${idx + 1}</option>`).join("")}
                </select>`
              : ""
          }
          ${
            bolehUnggahKlip(p)
              ? `<label class="btn btn-sm file-btn">${a.klip ? "Ganti" : a.pakaiProduk ? "Unggah foto produk" : p.sumberVisual === "ilustrasi" ? "Unggah gambar" : "Unggah klip"}<input type="file" accept="video/*,image/*" data-upload="klip" data-no="${a.no}" /></label><span class="hint">atau seret file ke kartu ini</span>`
              : ""
          }
        </div>
        ${
          a.klip
            ? `<div class="klip-mini">
                ${
                  /\.(png|jpe?g|webp)$/i.test(a.klip)
                    ? `<img src="/media/${p.id}/${encodeURIComponent(a.klip)}" alt="Gambar adegan ${a.no}" loading="lazy" />`
                    : `<video src="/media/${p.id}/${encodeURIComponent(a.klip)}#t=1" muted playsinline preload="metadata" controls></video>`
                }
                ${
                  bolehUnggahKlip(p) && p.adegan!.length > 1
                    ? `<div class="tukar">
                        <select data-tukar aria-label="Tukar klip dengan adegan">
                          <option value="">Tukar dengan…</option>
                          ${p.adegan!.filter((b) => b.no !== a.no).map((b) => `<option value="${b.no}">Adegan ${b.no}</option>`).join("")}
                        </select>
                        <button class="btn btn-sm" data-action="tukar-klip" data-no="${a.no}">Tukar</button>
                      </div>`
                    : ""
                }
              </div>`
            : ""
        }
      </li>`,
      )
      .join("")}</ol>
    <div class="row"><button class="btn btn-sm" data-action="salin-semua">Salin semua prompt</button><button class="btn btn-sm" data-action="simpan-adegan">Simpan prompt</button></div>
  </details>`;
}

function sectionKredit(p: Project, s: UiState) {
  const k = p.kredit;
  if (!k) return "";
  const sisa = s.settings.kreditBulanan - s.settings.kreditTerpakai;
  return `<section class="card"><h3>Kredit Flow · Hadi</h3>
    <dl class="kv">
      <dt>Mode</dt><dd>${k.mode === "fast" ? "Fast" : "Quality"}</dd>
      <dt>Klip</dt><dd>${k.jumlahKlip} × ${k.perKlip}</dd>
      <dt>Total</dt><dd><strong>${k.total}</strong> kredit ${k.dicatat ? "(sudah dicatat)" : ""}</dd>
      <dt>Sisa bulan ini</dt><dd class="${sisa < k.total && !k.dicatat ? "bad" : ""}">${sisa}</dd>
    </dl></section>`;
}

function sectionLog(p: Project) {
  return `<details class="card"><summary><h3>Riwayat</h3></summary>
    <ul class="log">${[...p.log]
      .reverse()
      .map((l) => `<li><time>${waktu(l.waktu)}</time> <strong>${esc(l.oleh)}</strong> ${esc(l.pesan)}</li>`)
      .join("")}</ul></details>`;
}

const ulangBtn = (tahap: string) =>
  `<button class="btn btn-ghost btn-sm" data-action="ulang" data-tahap="${tahap}" title="Minta karyawan mengerjakan ulang">Ulangi</button>`;

function sectionKarakter(p: Project) {
  if (!p.adegan?.length && !p.karakter?.length) return "";
  const daftar = p.karakter ?? [];
  if (!daftar.length) {
    return `<section class="card"><h3>Karakter · Bayu</h3>
      <p class="muted">Proyek ini belum punya lembar karakter, jadi wajah tokoh bisa berubah-ubah antar klip.</p>
      <div class="row"><button class="btn btn-sm btn-primary" data-action="ekstrak-karakter">Buat lembar karakter dari prompt</button></div>
      <p class="hint">Bayu menyusun deskripsi tokoh yang lengkap dari prompt yang ada. Part berikutnya akan mewarisinya.</p>
    </section>`;
  }
  return `<details class="card" open><summary><h3>Karakter · Bayu</h3></summary>
    <p class="hint">Deskripsi ini ditempel persis sama ke setiap prompt dan diwariskan ke part berikutnya.</p>
    <ol class="karakter-list">${daftar
      .map(
        (k, i) => `<li class="karakter" data-i="${i}">
        <div class="grid-2">
          <label class="field"><span>Nama</span><input data-k="nama" value="${esc(k.nama)}" maxlength="40" /></label>
          <label class="field"><span>Jenis kelamin (penentu suara)</span>
            <select data-k="gender">
              <option value="" ${!k.gender ? "selected" : ""}>Deteksi otomatis</option>
              <option value="pria" ${k.gender === "pria" ? "selected" : ""}>Laki-laki</option>
              <option value="wanita" ${k.gender === "wanita" ? "selected" : ""}>Perempuan</option>
            </select>
          </label>
        </div>
        <label class="field"><span>Deskripsi tetap</span><textarea data-k="deskripsi" rows="4">${esc(k.deskripsi)}</textarea></label>
        ${peringatan(k.deskripsi)}
        <div class="row"><button class="btn btn-sm" data-action="salin-gambar-karakter" data-i="${i}" data-prompt="${esc(promptGambar(k, p.gaya))}">Salin prompt gambar referensi</button></div>
      </li>`,
      )
      .join("")}</ol>
    <div class="row"><button class="btn btn-sm" data-action="simpan-karakter">Simpan karakter</button></div>
    <details class="manual"><summary>Supaya wajahnya benar-benar sama di Flow</summary>
      <ol class="langkah">
        <li>Klik <strong>Salin prompt gambar referensi</strong>, lalu buat gambarnya di Flow (menu <strong>Karakter</strong>) atau di aplikasi Gemini.</li>
        <li>Simpan gambar itu sebagai <strong>Karakter</strong> di Flow dengan nama yang sama.</li>
        <li>Saat merender tiap adegan, pilih karakter itu sebagai referensi (bahan/ingredient) sebelum menempel prompt.</li>
        <li>Pakai karakter Flow yang sama untuk semua part cerita ini.</li>
      </ol>
    </details>
  </details>`;
}

function sectionSeri(p: Project, s: UiState) {
  if (!p.naskah || p.dipecahMenjadi?.length || p.naskah.part?.length) return "";
  const idSeri = p.seri?.id ?? p.id;
  const anggota = [...s.projects.values()]
    .filter((x) => (x.id === idSeri && !x.dipecahMenjadi?.length) || x.seri?.id === idSeri)
    .sort((a, b) => (a.seri?.part ?? 1) - (b.seri?.part ?? 1));
  const part = p.seri?.part ?? 1;
  const total = p.seri?.totalPart;
  const berikut = anggota.find((x) => x.seri?.sebelumnya.at(-1) === p.id);
  const tamat = total !== undefined && part >= total;

  const daftar =
    anggota.length > 1
      ? `<ol class="seri-list">${anggota
          .map(
            (x) => `<li>${
              x.id === p.id
                ? `<strong>Part ${x.seri?.part ?? 1}</strong> (sedang dibuka)`
                : `<button class="link" data-action="buka" data-id="${x.id}">Part ${x.seri?.part ?? 1}</button>`
            } ${badge(x)}</li>`,
          )
          .join("")}</ol>`
      : "";

  let aksiSeri: string;
  if (berikut) {
    aksiSeri = `<button class="btn btn-sm" data-action="buka" data-id="${berikut.id}">Buka Part ${part + 1}</button>`;
  } else if (tamat) {
    aksiSeri = `<p class="hint">Ini part terakhir. Ceritanya tamat di sini.</p>`;
  } else {
    const pilihan = Array.from({ length: 10 - part }, (_, i) => part + 1 + i)
      .map((n) => `<option value="${n}" ${n === (total ?? part + 1) ? "selected" : ""}>${n} part</option>`)
      .join("");
    aksiSeri = `<div class="row">
        ${total ? "" : `<label class="gaya-ganti">Cerita tamat di<select data-seri="total" aria-label="Jumlah part sampai tamat">${pilihan}</select></label>`}
        <button class="btn btn-sm btn-primary" data-action="buat-lanjutan">Buat Part ${part + 1}${total ? ` dari ${total}` : ""}</button>
      </div>
      <p class="hint">Sari melanjutkan dari akhir part ini. Tokoh, latar, gaya visual, dan suara narasi sama persis. Part terakhir ditulis sebagai penutup cerita.</p>`;
  }

  return `<section class="card"><h3>Cerita bersambung</h3>
    <p class="muted">${p.seri || anggota.length > 1 ? `Part ${part}${total ? ` dari ${total}` : ""}` : "Belum bersambung. Lanjutkan cerita ini ke part berikutnya?"}</p>
    ${daftar}
    ${aksiSeri}
  </section>`;
}

function tombolAntrean(p: Project): string {
  if (p.antrean?.selesai) return `<p class="hint">Sudah tayang otomatis ${waktu(p.antrean.selesai)}.</p>`;
  if (p.antrean)
    return `<p class="row"><span class="badge badge-auto">Antrean tayang</span><span class="muted">${p.antrean.tayang ? `Tayang ${waktu(p.antrean.tayang)}` : "Menunggu giliran / sedang dibuat"}</span>
      <button class="btn btn-sm btn-ghost" data-action="antrean" data-aksi="keluar" data-id="${p.id}">Keluarkan</button></p>`;
  return `<p class="row"><button class="btn btn-sm" data-action="antrean" data-aksi="masuk" data-id="${p.id}">Masukkan antrean tayang otomatis</button></p>`;
}

function renderProject(p: Project, s: UiState): string {
  return `
  <div class="crumbs"><button class="link" data-action="kembali">← Semua proyek</button>
    <span class="hapus-box"><button class="link link-bad" data-action="hapus">Hapus proyek</button></span></div>
  <section class="card">
    <p class="eyebrow">${esc(FORMATS[p.format].nama)} · ${esc(GAYA[p.gaya ?? "sinematik"].nama)}${p.seri ? ` · Part ${p.seri.part} dari ${p.seri.totalPart}` : ""}${p.sumberVisual === "ilustrasi" ? " · Ilustrasi" : p.sumberVisual === "antigravity" ? " · Full Antigravity" : ""}${p.naskah?.part?.length ? ` · Cerita utuh ${p.naskah.part.length} part` : p.rencanaPart ? ` · Rencana ${p.rencanaPart} part` : ""}</p>
    <h2>${esc(judulProyek(p))}</h2>
    <p class="muted">Dibuat ${waktu(p.dibuat)} ${badge(p)}</p>
    ${tombolAntrean(p)}
    ${stepper(p)}
    ${aksi(p, s)}
  </section>
  ${sectionProduk(p)}
  ${sectionAnalisis(p)}
  ${sectionUnggah(p, s)}
  ${sectionSeri(p, s)}
  ${sectionPaket(p)}
  ${sectionVideo(p)}
  ${sectionSuara(p, s)}
  ${sectionKarakter(p)}
  ${sectionKredit(p, s)}
  ${sectionAdegan(p)}
  ${sectionNaskah(p)}
  ${sectionRiset(p)}
  ${sectionLog(p)}`;
}

const ribuan = (n: number) => n.toLocaleString("id-ID");

/** Meter kuota di navbar: sisa karakter ElevenLabs, sisa permintaan Gemini TTS, dan pemakaian Antigravity hari ini. */
export function renderKuota(k: InfoKuota): string {
  const e = k.eleven;
  const a = k.agy;
  let html = "";
  if (e.aktif) {
    const sisa = Math.max(0, e.batas - e.terpakai);
    const pct = e.batas ? Math.max(0, Math.min(100, (sisa / e.batas) * 100)) : 0;
    const reset = e.reset ? new Date(e.reset).toLocaleDateString("id-ID", { day: "numeric", month: "long" }) : "awal bulan depan";
    const judul = `Sisa karakter ElevenLabs${e.paket ? ` (paket ${e.paket})` : ""}: ${ribuan(sisa)} dari ${ribuan(e.batas)}, cukup untuk sekitar ${Math.floor(sisa / 900)} video 1 menit. Reset ${reset}.${e.catatan ? ` ${e.catatan}` : ""}`;
    html += `<span class="meter" title="${esc(judul)}">
      <span class="meter-label">ElevenLabs</span>
      <span class="meter-bar"><span style="width:${pct}%" class="${pct < 20 ? "low" : ""}"></span></span>
      <strong>${ribuan(sisa)}</strong>/${ribuan(e.batas)}${e.sumber === "lokal" ? "*" : ""}
    </span>`;
  }
  const t = k.tts;
  if (t?.aktif) {
    const sisa = Math.max(0, t.batas - t.terpakai);
    const habis = t.habis || sisa === 0;
    const judul = `Suara narasi Gemini TTS (Fenrir)${t.akunKhusus ? ", kunci GEMINI_TTS_API_KEY" : ""}: ${t.terpakai} dari sekitar ${t.batas} permintaan hari ini (hitungan DPO Studio, Google tidak menyediakan angka resminya). Satu video biasanya 1–2 permintaan. Pulih pukul ${t.reset}.`;
    html += habis
      ? `<span class="kuota-habis" title="${esc(judul)}">⚠ Gemini TTS: kuota habis, pulih ${esc(t.reset)}</span>`
      : `<span class="meter" title="${esc(judul)}">
      <span class="meter-label">Gemini TTS</span>
      <span class="meter-bar"><span style="width:${(sisa / t.batas) * 100}%" class="${sisa / t.batas < 0.2 ? "low" : ""}"></span></span>
      <strong>${sisa}</strong>/${t.batas}*
    </span>`;
  }
  if (a.aktif) {
    const ringkas = `Hari ini ${a.rancanganHari} rancangan, ${ribuan(a.tokenHari)} token. Bulan ini ${a.rancanganBulan} rancangan, ${ribuan(a.tokenBulan)} token.`;
    if (a.resmi?.length) {
      // per kelompok model, yang menentukan adalah jendela dengan sisa paling kecil (5 jam atau mingguan)
      const grup = [...new Set(a.resmi.map((r) => r.grup))].map((g) => {
        const baris = a.resmi!.filter((r) => r.grup === g);
        const batas = baris.reduce((m, r) => (r.sisa < m.sisa ? r : m));
        const nama = /gemini/i.test(g) ? "Gemini" : /claude/i.test(g) ? "Claude" : g;
        return { nama, batas, baris };
      });
      const jam = (iso: string) => new Date(iso).toLocaleString("id-ID", { weekday: "short", hour: "2-digit", minute: "2-digit" });
      const judul = grup
        .map((g) => `${g.nama}: ${g.baris.map((r) => `${r.jendela === "5jam" ? "5 jam" : "mingguan"} ${r.sisa}% (reset ${jam(r.reset)})`).join(", ")}`)
        .join(". ");
      html += `<span title="${esc(`Sisa kuota Antigravity. ${judul}. ${ringkas}`)}">Antigravity: ${grup
        .map((g) => `${esc(g.nama)} <strong class="${g.batas.sisa <= 10 ? "kuota-habis" : ""}">${g.batas.sisa}%</strong>`)
        .join(" · ")}</span>`;
    } else {
      const jamGalat = a.galatKuota ? (Date.now() - new Date(a.galatKuota.waktu).getTime()) / 3_600_000 : Infinity;
      html += jamGalat < 24
        ? `<span class="kuota-habis" title="${esc(`Kuota Antigravity sempat habis ${Math.max(1, Math.round(jamGalat))} jam lalu. ${ringkas}`)}">⚠ Antigravity: kuota model utama habis, pakai Gemini</span>`
        : `<span title="${esc(ringkas)}">Antigravity: <strong>${a.rancanganHari}</strong> rancangan hari ini</span>`;
    }
  }
  return html;
}
