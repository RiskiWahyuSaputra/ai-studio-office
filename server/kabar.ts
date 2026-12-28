/**
 * Kabar keluar untuk pemilik kanal (mis. bot Telegram): video siap dicek, sudah tayang, atau gagal.
 * Modul pengirim mendaftar lewat dengarKabar; tanpa pendengar, kabar diabaikan.
 */
export interface Kabar {
  teks: string;
  /** path absolut video yang ikut dikirim */
  video?: string;
  proyekId?: string;
}

const pendengar: ((k: Kabar) => Promise<void> | void)[] = [];
export const dengarKabar = (fn: (k: Kabar) => Promise<void> | void) => void pendengar.push(fn);

export function kabarkan(k: Kabar) {
  for (const fn of pendengar) {
    Promise.resolve()
      .then(() => fn(k))
      .catch((e) => console.warn(`[kabar] ${(e as Error).message}`));
  }
}
