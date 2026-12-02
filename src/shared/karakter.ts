/**
 * Lembar karakter: deskripsi tokoh yang ditempel PERSIS SAMA ke setiap prompt,
 * supaya Veo tidak mengarang wajah/pakaian baru di tiap klip.
 * Prompt mentah memakai penanda {{Nama}}; penanda diganti dengan deskripsi tokoh.
 */
import { GAYA, type Adegan, type Gaya, type Gender, type Karakter, type Project } from "./types.ts";

const PENANDA = /\{\{\s*([^}]+?)\s*\}\}/g;
const POLA_WANITA = /\b(wanita|perempuan|ibu|mbak|kakak perempuan|gadis|berhijab|hijab|jilbab|kerudung|rok|gaun|blus|blouse|dress|kebaya|daster|woman|female|lady|mother|mom)\b/gi;
const POLA_PRIA = /\b(pria|laki[- ]laki|lelaki|bapak|pak|mas|abang|berkumis|kumis|berjenggot|jenggot|peci|sarung|man|male|father|dad|gentleman)\b/gi;

/** Deteksi jenis kelamin dari deskripsi karakter (bahasa Indonesia / Inggris). */
export function deteksiGenderTeks(teks: string): Gender | null {
  if (!teks) return null;
  const w = teks.match(POLA_WANITA)?.length ?? 0;
  const p = teks.match(POLA_PRIA)?.length ?? 0;
  if (w === 0 && p === 0) return null;
  if (w > p) return "wanita";
  if (p > w) return "pria";
  // seri: lihat mana yang disebut lebih dulu (biasanya "Seorang wanita..." / "Seorang pria...")
  const iw = teks.search(POLA_WANITA);
  const ip = teks.search(POLA_PRIA);
  if (iw >= 0 && (ip < 0 || iw < ip)) return "wanita";
  if (ip >= 0) return "pria";
  return null;
}

/** Jenis kelamin karakter utama proyek: dari field gender, deskripsi karakter, atau adegan awal. */
export function deteksiGenderProyek(p: Pick<Project, "karakter" | "adegan">): Gender | null {
  const utama = p.karakter?.[0];
  if (utama?.gender === "pria" || utama?.gender === "wanita") return utama.gender;
  if (utama) {
    const g = deteksiGenderTeks(`${utama.deskripsi} ${utama.nama}`);
    if (g) return g;
  }
  const teksAdegan = (p.adegan ?? [])
    .slice(0, 4)
    .map((a) => `${a.visual} ${a.prompt}`)
    .join(" ");
  return deteksiGenderTeks(teksAdegan);
}

export function kembangkan(promptMentah: string, karakter: Karakter[]): string {
  // deskripsi lengkap hanya di sebutan pertama, dalam kurung, supaya kalimat prompt tetap utuh dan terbaca;
  // sebutan berikutnya cukup namanya
  const sudah = new Set<string>();
  return promptMentah.replace(PENANDA, (_, nama: string) => {
    const k = karakter.find((x) => x.nama.toLowerCase() === nama.toLowerCase());
    if (!k) return nama;
    if (sudah.has(k.nama)) return k.nama;
    sudah.add(k.nama);
    return `${k.nama} (${k.deskripsi.trim().replace(/[.\s]+$/, "")})`;
  });
}

export function terapkanKarakter(adegan: Adegan[], karakter: Karakter[]): Adegan[] {
  return adegan.map((a) => (a.promptMentah ? { ...a, prompt: kembangkan(a.promptMentah, karakter) } : a));
}

/** Prompt untuk membuat gambar referensi karakter di Flow / aplikasi Gemini. */
export function promptGambar(k: Karakter, gaya: Gaya = "sinematik"): string {
  const g = GAYA[gaya];
  return (
    `Lembar referensi karakter, ${g.prompt}. ${k.deskripsi}. ` +
    `Tampilkan karakter yang sama dari depan, samping, dan belakang, seluruh badan terlihat, ekspresi netral, ` +
    `latar putih polos, pencahayaan rata. Tanpa teks, tanpa tulisan, tanpa watermark.`
  );
}
