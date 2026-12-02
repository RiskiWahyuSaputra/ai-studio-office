"""
Hapus latar belakang foto produk afiliasi (rembg, model isnet-general-use, jalan lokal di CPU),
supaya produk asli bisa ditempel ke ilustrasi 2D dan dianimasikan tanpa digambar ulang oleh AI.

Masukan: argumen berupa pasangan  <foto_asal> <png_tujuan> ...
Keluaran: baris JSON {selesai: true, hasil: {foto_asal: png_tujuan | null}}.
Hasil yang sudah ada dan lebih baru dari fotonya tidak dibuat ulang.
"""

import json
import os
import sys


def kirim(**data):
    print(json.dumps(data, ensure_ascii=False), flush=True)


def main():
    pasangan = list(zip(sys.argv[1::2], sys.argv[2::2]))
    perlu = [(a, t) for a, t in pasangan if not (os.path.exists(t) and os.path.getmtime(t) >= os.path.getmtime(a))]
    hasil = {a: t for a, t in pasangan if (a, t) not in perlu}
    if perlu:
        from PIL import Image
        from rembg import new_session, remove

        sesi = new_session("isnet-general-use")
        for asal, tujuan in perlu:
            try:
                gambar = Image.open(asal).convert("RGBA")
                potong = remove(gambar, session=sesi, post_process_mask=True)
                kotak = potong.getchannel("A").point(lambda v: 255 if v > 24 else 0).getbbox()
                # latar tidak terdeteksi / produk hampir hilang: lebih aman pakai foto utuh
                if not kotak or (kotak[2] - kotak[0]) * (kotak[3] - kotak[1]) < 0.04 * gambar.width * gambar.height:
                    hasil[asal] = None
                    continue
                pad = int(max(gambar.width, gambar.height) * 0.02)
                kotak = (max(0, kotak[0] - pad), max(0, kotak[1] - pad), min(gambar.width, kotak[2] + pad), min(gambar.height, kotak[3] + pad))
                potong.crop(kotak).save(tujuan + ".part.png")
                os.replace(tujuan + ".part.png", tujuan)
                hasil[asal] = tujuan
            except Exception as e:  # satu foto gagal tidak menggagalkan yang lain
                kirim(peringatan=f"{os.path.basename(asal)}: {type(e).__name__}: {e}")
                hasil[asal] = None
    kirim(selesai=True, hasil=hasil)


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # laporkan ke Node sebagai JSON
        kirim(galat=f"{type(e).__name__}: {e}")
        sys.exit(1)
