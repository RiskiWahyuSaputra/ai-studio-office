/**
 * Login PIN untuk pemakaian pribadi di server publik.
 *
 * Aktif hanya bila APP_PASSWORD diisi di .env (PIN angka, minimal 6 digit). Kosong = tanpa login (laptop tetap seperti biasa).
 * Bila isinya bukan angka saja, halaman masuk meminta password biasa.
 * Sesi disimpan di cookie bertanda tangan HMAC (tanpa database), berlaku 30 hari.
 * Mengganti APP_PASSWORD otomatis mengeluarkan semua perangkat.
 *
 * Pengecualian: permintaan dari server ini sendiri ke /media (renderer Remotion mengambil gambar/audio lewat
 * http://127.0.0.1). Permintaan lewat nginx selalu membawa X-Forwarded-For, jadi tidak ikut dikecualikan.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import express from "express";

const COOKIE = "povq_sesi";
const UMUR_MS = 30 * 24 * 60 * 60 * 1000;
const PROD = process.env.NODE_ENV === "production";

const password = () => (process.env.APP_PASSWORD ?? "").trim();
export const loginAktif = () => password().length > 0;
const modePin = () => /^\d+$/.test(password());
if (modePin() && password().length < 6) console.warn("APP_PASSWORD: PIN sebaiknya minimal 6 digit agar tidak mudah ditebak.");

const kunci = () => createHash("sha256").update(`kantor-piksel|${password()}`).digest();
const tanda = (exp: string) => createHmac("sha256", kunci()).update(exp).digest("base64url");
const sama = (a: string, b: string) => {
  const x = createHash("sha256").update(a).digest();
  const y = createHash("sha256").update(b).digest();
  return timingSafeEqual(x, y);
};

function bacaCookie(req: Request, nama: string) {
  for (const bagian of (req.headers.cookie ?? "").split(";")) {
    const i = bagian.indexOf("=");
    if (i > 0 && bagian.slice(0, i).trim() === nama) return decodeURIComponent(bagian.slice(i + 1).trim());
  }
  return "";
}

function sesiSah(req: Request) {
  const [exp, sig] = bacaCookie(req, COOKIE).split(".");
  if (!exp || !sig || !(Number(exp) > Date.now())) return false;
  return sama(sig, tanda(exp));
}

const dariServerSendiri = (req: Request) => {
  const a = req.socket.remoteAddress ?? "";
  return (a === "127.0.0.1" || a === "::1" || a === "::ffff:127.0.0.1") && !req.headers["x-forwarded-for"];
};

/* Batas percobaan dalam 15 menit: 5 kali salah per IP -> IP dikunci 15 menit;
   20 kali salah dari mana saja -> semua login dikunci 15 menit (menahan tebakan PIN dari banyak IP) */
const JENDELA = 15 * 60 * 1000;
const SEMUA = "*";
const gagal = new Map<string, { n: number; mulai: number; kunciSampai: number }>();
const ipDari = (req: Request) => req.ip ?? req.socket.remoteAddress ?? "-";
function sisaKunci(ip: string) {
  const c = gagal.get(ip);
  if (!c) return 0;
  const sekarang = Date.now();
  if (c.kunciSampai > sekarang) return Math.ceil((c.kunciSampai - sekarang) / 60000);
  if (sekarang - c.mulai > JENDELA) gagal.delete(ip);
  return 0;
}
function tambahGagal(k: string, batas: number) {
  const sekarang = Date.now();
  const lama = gagal.get(k);
  const c = lama && sekarang - lama.mulai <= JENDELA ? lama : { n: 0, mulai: sekarang, kunciSampai: lama?.kunciSampai ?? 0 };
  c.n += 1;
  if (c.n >= batas) { c.kunciSampai = sekarang + JENDELA; c.n = 0; c.mulai = sekarang; }
  gagal.set(k, c);
}
function catatGagal(ip: string) {
  tambahGagal(ip, 5);
  tambahGagal(SEMUA, 20);
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const HAPUS_SVG = `<svg viewBox="0 0 24 16" width="26" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 1h15v14H8L1 8z"/><path d="m12 5 6 6m0-6-6 6"/></svg>`;
const halamanLogin = (pesan = "") => {
  const pin = modePin();
  const n = password().length;
  const tombol = (d: string) => `<button type="button" data-k="${d}">${d}</button>`;
  // satu input asli (bisa diketik, ditempel, dibaca pembaca layar) di atas kotak-kotak yang hanya tampilan
  const isian = pin
    ? `<div class="pin">
    <input id="pin" type="password" name="password" inputmode="numeric" pattern="[0-9]*" maxlength="${n}"
      autocomplete="current-password" required autofocus aria-label="PIN ${n} digit"${pesan ? ' aria-describedby="galat"' : ""} />
    <div class="kotak" aria-hidden="true">${"<i></i>".repeat(n)}</div>
  </div>
  <p class="pesan" id="galat" role="alert">${esc(pesan)}</p>
  <div class="tombol" role="group" aria-label="Tombol angka">
    ${[..."123456789"].map(tombol).join("")}
    <button type="button" data-k="ulang" class="kecil">Ulang</button>${tombol("0")}<button type="button" data-k="hapus" class="kecil" aria-label="Hapus satu angka">${HAPUS_SVG}</button>
  </div>
  <noscript><button class="masuk">Masuk</button></noscript>`
    : `<label for="pin">Password</label>
  <input id="pin" class="teks" type="password" name="password" autocomplete="current-password" required autofocus />
  <p class="pesan" role="alert">${esc(pesan)}</p>
  <button class="masuk">Masuk</button>`;
  return `<!doctype html>
<html lang="id"><head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta name="robots" content="noindex" /><meta name="theme-color" content="#16131f" /><title>Masuk · DPO Studio</title>
<link rel="preconnect" href="https://fonts.googleapis.com" /><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="https://fonts.googleapis.com/css2?family=Pixelify+Sans:wght@400;600&family=IBM+Plex+Mono:wght@400;500&display=swap" rel="stylesheet" />
<style>
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:16px;background:#16131f;color:#f1ecdf;font:15px/1.5 "IBM Plex Mono",ui-monospace,monospace}
  form{width:100%;max-width:348px;text-align:center}
  h1{margin:0;font:600 32px/1.2 "Pixelify Sans",monospace;display:flex;align-items:center;justify-content:center;gap:14px}
  h1::before{content:"";width:22px;height:22px;background:#f2b33d;box-shadow:5px 5px 0 #a86f12}
  .ket{margin:8px 0 26px;color:#b5aec6}
  .pin{position:relative}
  .pin input{position:absolute;inset:0;width:100%;height:100%;opacity:0;border:0;padding:0;font-size:16px;cursor:pointer}
  .kotak{display:flex;gap:8px}
  .kotak i{flex:1;min-width:0;height:58px;display:grid;place-items:center;background:#1f1b2c;border:2px solid #6a6088}
  .kotak i.isi{border-color:#f1ecdf}
  .kotak i.isi::after{content:"";width:14px;height:14px;background:#f1ecdf}
  .pin input:focus~.kotak i.kini{border-color:#f2b33d;box-shadow:0 0 0 2px #f2b33d}
  .salah .kotak i{border-color:#ef6b6b}
  .salah .kotak{animation:geleng .32s steps(6)}
  @keyframes geleng{20%,60%{transform:translateX(-8px)}40%,80%{transform:translateX(8px)}}
  .pesan{margin:12px 0;min-height:46px;color:#ff9c9c;font-size:14px;display:grid;place-items:center}
  .tombol{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}
  button{font:500 25px/1 "IBM Plex Mono",ui-monospace,monospace;height:60px;color:#f1ecdf;background:#2b2540;border:2px solid #0f0d16;box-shadow:0 4px 0 #0f0d16;cursor:pointer;display:grid;place-items:center;
    touch-action:manipulation;user-select:none;-webkit-user-select:none;-webkit-tap-highlight-color:transparent}
  button:hover{background:#3a3350}
  button:active,button.tekan{transform:translateY(4px);box-shadow:none;background:#f2b33d;color:#16131f}
  button:focus-visible,.teks:focus{outline:2px solid #f2b33d;outline-offset:2px}
  .kecil{font:600 18px/1 "Pixelify Sans",monospace;color:#b5aec6;background:#1f1b2c}
  .masuk{width:100%;background:#f2b33d;color:#16131f;font:600 20px/1 "Pixelify Sans",monospace;margin-top:16px} .masuk:hover{background:#ffc75c}
  label{display:block;text-align:left;margin-bottom:6px}
  .teks{font:inherit;font-size:16px;width:100%;padding:13px;color:inherit;background:#1f1b2c;border:2px solid #6a6088}
  .kirim .tombol{opacity:.5;pointer-events:none}
  @media (max-height:600px){.kotak i{height:46px}button{height:46px}.ket{margin-bottom:12px}.pesan{margin:4px 0;min-height:42px}}
  @media (prefers-reduced-motion:reduce){.salah .kotak{animation:none}}
</style>
${pin ? `<noscript><style>.pin input{position:static;opacity:1;height:58px;font-size:26px;text-align:center;letter-spacing:.4em}.kotak,.tombol{display:none}</style></noscript>` : ""}
</head><body>
<form method="post" action="/masuk"${pesan ? ' class="salah"' : ""}>
  <h1>DPO Studio</h1>
  <p class="ket">${pin ? `Masukkan PIN ${n} digit` : "Masukkan password"}</p>
  ${isian}
</form>
${pin ? `<script>
  // otomatis masuk begitu PIN lengkap
  const N = ${n}, i = document.getElementById("pin"), f = i.form, kotak = [...document.querySelectorAll(".kotak i")];
  let kirim = false;
  // layar sentuh memakai tombol di halaman, jadi keyboard HP tidak perlu muncul
  if (matchMedia("(pointer: coarse)").matches) i.inputMode = "none";
  const gambar = () => kotak.forEach((k, x) => {
    k.classList.toggle("isi", x < i.value.length);
    k.classList.toggle("kini", x === Math.min(i.value.length, N - 1));
  });
  const ubah = (v) => {
    if (kirim) return;
    i.value = v.replace(/\\D/g, "").slice(0, N);
    if (i.value) { f.classList.remove("salah"); document.getElementById("galat").textContent = ""; }
    gambar();
    if (i.value.length === N) {
      kirim = true;
      i.readOnly = true;
      f.classList.add("kirim");
      setTimeout(() => f.submit(), 150); // kotak terakhir sempat terlihat terisi
    }
  };
  const tekan = (k) => ubah(k === "ulang" ? "" : k === "hapus" ? i.value.slice(0, -1) : i.value + k);
  i.addEventListener("input", () => ubah(i.value));
  document.querySelectorAll("[data-k]").forEach((b) => {
    b.addEventListener("pointerdown", (e) => e.preventDefault()); // fokus tetap di isian PIN
    b.addEventListener("click", () => tekan(b.dataset.k));
  });
  // tombol di layar ikut tertekan saat mengetik di keyboard
  const cari = (e) => document.querySelector('[data-k="' + (e.key === "Backspace" ? "hapus" : /^\\d$/.test(e.key) ? e.key : "-") + '"]');
  addEventListener("keydown", (e) => {
    const b = cari(e);
    if (!b || e.ctrlKey || e.metaKey || e.altKey) return;
    b.classList.add("tekan");
    if (document.activeElement !== i) { e.preventDefault(); tekan(b.dataset.k); }
  });
  addEventListener("keyup", (e) => cari(e)?.classList.remove("tekan"));
  // kembali lewat tombol Back: halaman lama jangan tertinggal dalam keadaan terkirim
  addEventListener("pageshow", (e) => { if (e.persisted) location.reload(); });
  i.value = "";
  gambar();
</script>` : ""}
</body></html>`;
};

/** Pasang rute /masuk, /keluar, /api/sesi dan penjaga login. Panggil sebelum rute lain. */
export function pasangLogin(app: express.Express) {
  app.get("/api/sesi", (req, res) => res.json({ wajib: loginAktif(), masuk: !loginAktif() || sesiSah(req) }));
  if (!loginAktif()) return;

  app.get("/masuk", (req, res) => (sesiSah(req) ? res.redirect("/") : res.type("html").send(halamanLogin())));
  app.post("/masuk", express.urlencoded({ extended: false, limit: "4kb" }), (req, res) => {
    const ip = ipDari(req);
    const terkunci = Math.max(sisaKunci(ip), sisaKunci(SEMUA));
    if (terkunci) return void res.status(429).type("html").send(halamanLogin(`Terlalu banyak percobaan salah. Coba lagi dalam ${terkunci} menit.`));
    if (!sama(String(req.body?.password ?? ""), password())) {
      catatGagal(ip);
      return void res.status(401).type("html").send(halamanLogin(modePin() ? "PIN salah." : "Password salah."));
    }
    gagal.delete(ip);
    const exp = String(Date.now() + UMUR_MS);
    res.cookie(COOKIE, `${exp}.${tanda(exp)}`, { httpOnly: true, sameSite: "lax", secure: PROD, maxAge: UMUR_MS, path: "/" });
    res.redirect("/");
  });
  app.post("/keluar", (_req, res) => {
    res.clearCookie(COOKIE, { path: "/" });
    res.redirect("/masuk");
  });

  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.path === "/api/health") return next();
    if (req.path.startsWith("/media/") && dariServerSendiri(req)) return next();
    if (sesiSah(req)) return next();
    if (req.path.startsWith("/api/") || req.path.startsWith("/media/")) return void res.status(401).json({ error: "Silakan masuk dulu." });
    res.redirect("/masuk");
  });
}
