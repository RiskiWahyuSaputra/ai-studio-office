/**
 * Unggah Reels ke Halaman Facebook (akun Facebook Profesional) lewat Reels Publishing API.
 * Butuh FACEBOOK_PAGE_ID dan FACEBOOK_PAGE_TOKEN: token akses Halaman (bukan token pengguna) dengan izin
 * pages_manage_posts, pages_read_engagement, pages_show_list. Bisa dari app Meta yang sama dengan Instagram.
 */
import fs from "node:fs/promises";
import { fetchUlang } from "../net.ts";

const ver = () => process.env.INSTAGRAM_API_VERSION || "v23.0";
const token = () => process.env.FACEBOOK_PAGE_TOKEN!;
const pageId = () => process.env.FACEBOOK_PAGE_ID!;

export const fbConfigured = () => Boolean(process.env.FACEBOOK_PAGE_ID && process.env.FACEBOOK_PAGE_TOKEN);

async function graph<T>(method: "GET" | "POST", p: string, params: Record<string, string> = {}): Promise<T> {
  const q = new URLSearchParams({ ...params, access_token: token() });
  const url = `https://graph.facebook.com/${ver()}/${p}`;
  const res = method === "GET" ? await fetchUlang(`${url}?${q}`) : await fetchUlang(url, { method, body: q });
  const j = (await res.json()) as T & { error?: { message: string } };
  if (!res.ok || j.error) throw new Error(`Facebook: ${j.error?.message ?? res.status}`);
  return j;
}

export async function fbUpload(file: string, caption: string): Promise<{ id: string; url?: string }> {
  // 1. mulai sesi unggah Reels
  const mulai = await graph<{ video_id: string; upload_url?: string }>("POST", `${pageId()}/video_reels`, { upload_phase: "start" });
  // 2. kirim file
  const data = await fs.readFile(file);
  const res = await fetchUlang(mulai.upload_url ?? `https://rupload.facebook.com/video-upload/${ver()}/${mulai.video_id}`, {
    method: "POST",
    headers: { authorization: `OAuth ${token()}`, offset: "0", file_size: String(data.length) },
    body: data,
  });
  if (!res.ok) throw new Error(`Unggah file Facebook gagal: ${(await res.text()).slice(0, 300)}`);
  // 3. terbitkan
  await graph("POST", `${pageId()}/video_reels`, {
    upload_phase: "finish",
    video_id: mulai.video_id,
    video_state: "PUBLISHED",
    description: caption.slice(0, 2200),
  });
  // 4. tunggu Facebook selesai memproses
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 5000));
    const st = await graph<{ status?: { video_status?: string; publishing_phase?: { status?: string }; processing_phase?: { status?: string; error?: { message?: string } } } }>(
      "GET",
      mulai.video_id,
      { fields: "status" },
    );
    const s = st.status;
    if (s?.video_status === "error" || s?.processing_phase?.status === "error") {
      throw new Error(`Facebook gagal memproses video: ${s.processing_phase?.error?.message ?? "tanpa alasan"}`);
    }
    if (s?.publishing_phase?.status === "complete" || s?.video_status === "ready") {
      return { id: mulai.video_id, url: `https://www.facebook.com/reel/${mulai.video_id}` };
    }
  }
  return { id: mulai.video_id, url: `https://www.facebook.com/reel/${mulai.video_id}` };
}
