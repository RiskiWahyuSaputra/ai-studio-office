/**
 * Potongan produk tanpa latar (tools/voxcpm/potong_produk.py, rembg) untuk dianimasikan di video afiliasi.
 * Hasil disimpan di samping fotonya: <foto>.potong.png. Kalau rembg belum terpasang, foto biasa yang dipakai.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./paths.ts";

const DIR = path.join(ROOT, "tools", "voxcpm");
const PYTHON = path.join(DIR, ".venv", "bin", "python");
const SKRIP = path.join(DIR, "potong_produk.py");

export const potonganDari = (foto: string) => `${foto}.potong.png`;

/** foto (path absolut) → path potongan, atau null kalau gagal / bukan gambar. Tidak pernah melempar galat. */
export async function potongProduk(foto: string[]): Promise<Record<string, string | null>> {
  const gambar = foto.filter((f) => /\.(png|jpe?g|webp)$/i.test(f));
  const kosong = Object.fromEntries(foto.map((f) => [f, null]));
  if (!gambar.length || !fs.existsSync(PYTHON)) return kosong;
  return new Promise((ok) => {
    const ps = spawn(PYTHON, [SKRIP, ...gambar.flatMap((f) => [f, potonganDari(f)])], { cwd: DIR, env: { ...process.env, PYTHONUNBUFFERED: "1" } });
    let out = "";
    const batas = setTimeout(() => ps.kill("SIGKILL"), 10 * 60_000);
    ps.stdout.on("data", (d) => (out += d));
    ps.on("error", () => ok(kosong));
    ps.on("close", () => {
      clearTimeout(batas);
      for (const b of out.trim().split("\n").reverse()) {
        try {
          const j = JSON.parse(b);
          if (j.selesai) return ok({ ...kosong, ...j.hasil });
          if (j.galat) {
            // biasanya rembg belum terpasang: video tetap dibuat dengan foto utuh
            console.warn(`[potong produk] ${j.galat}`);
            return ok(kosong);
          }
        } catch {
          /* bukan JSON */
        }
      }
      ok(kosong);
    });
  });
}
