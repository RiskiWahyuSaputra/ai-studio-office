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
const halamanLogin = (pesan = "") => {
  const pin = modePin();
  const n = password().length;
  const isian = pin
    ? `<label for="pin">PIN</label>
  <input id="pin" class="pin" type="password" name="password" inputmode="numeric" pattern="[0-9]*" maxlength="${n}"
    autocomplete="current-password" required autofocus aria-describedby="ket" />`
    : `<label for="pin">Password</label>
  <input id="pin" type="password" name="password" autocomplete="current-password" required autofocus aria-describedby="ket" />`;
  return `<!doctype html>
<html lang="id"><head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta name="robots" content="noindex" /><title>Masuk · Kantor PovQ</title>
<style>
  *{box-sizing:border-box} body{margin:0;min-height:100vh;display:grid;place-items:center;background:#1b1d2a;color:#eef0f7;
  font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;padding:20px}
  form{width:100%;max-width:340px;background:#262a3b;border:1px solid #363b52;border-radius:14px;padding:28px;display:grid;gap:12px;text-align:center}
  h1{margin:0;font-size:1.35rem} p{margin:0 0 6px;color:#aab0c8;font-size:.92rem}
  label{font-size:.9rem;color:#cfd3e4;text-align:left}
  input{font:inherit;width:100%;padding:11px 12px;border-radius:9px;border:1px solid #4a5070;background:#1b1d2a;color:inherit}
  input.pin{font-size:1.8rem;letter-spacing:.6em;text-align:center;padding:10px 0 10px .6em;font-variant-numeric:tabular-nums}
  input:focus{outline:2px solid #8b9cff;outline-offset:1px;border-color:#8b9cff}
  button{font:inherit;font-weight:600;padding:11px;border:0;border-radius:9px;background:#6d7dff;color:#fff;cursor:pointer}
  button:hover{background:#5a6bf0} button:focus-visible{outline:2px solid #fff;outline-offset:2px}
  .galat{color:#ffb4b4;background:#4a2430;border-radius:8px;padding:9px 11px;font-size:.9rem}
</style></head><body>
<form method="post" action="/masuk">
  <h1>Kantor PovQ</h1>
  <p id="ket">${pin ? `Masukkan PIN ${n} digit untuk membuka kantor.` : "Masukkan password untuk membuka kantor."}</p>
  ${pesan ? `<div class="galat" role="alert">${esc(pesan)}</div>` : ""}
  ${isian}
  <button type="submit">Masuk</button>
</form>
${pin ? `<script>
  // hanya angka; otomatis masuk begitu PIN lengkap
  const i = document.getElementById("pin");
  i.addEventListener("input", () => {
    i.value = i.value.replace(/\\D/g, "").slice(0, ${n});
    if (i.value.length === ${n}) i.form.requestSubmit();
  });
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
