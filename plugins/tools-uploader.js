import axios from "axios";
import FormData from "form-data";
import * as fileType from "file-type";
import { promisify } from "util";

const detectBuffer =
  fileType.fileTypeFromBuffer ||
  fileType.fromBuffer ||
  fileType.default?.fileTypeFromBuffer ||
  fileType.default?.fromBuffer;

function extFromMime(mime) {
  const sub = String(mime || "")
    .split("/")[1]
    ?.split(";")[0]
    ?.trim()
    .toLowerCase();
  if (!sub) return "bin";
  if (sub === "jpeg") return "jpg";
  if (sub === "mpeg") return "mp3";
  if (sub === "quicktime") return "mov";
  return sub.replace(/[^a-z0-9]/g, "") || "bin";
}

let handler = async (m, { conn, usedPrefix, command }) => {
  const q = m.quoted ? m.quoted : m;
  const mime = (q.msg || q).mimetype || "";
  if (!mime)
    throw `❌ Tidak ada media yang ditemukan. Balas media yang ingin diunggah dengan *${usedPrefix + command}*.`;

  try {
    const media = await q.download();
    if (!media?.length) throw "❌ Gagal mengunduh media.";

    const fileSizeLimit = 5 * 1024 * 1024;
    if (media.length > fileSizeLimit) {
      throw "⚠️ Ukuran media melebihi batas 5MB.";
    }

    const detected =
      typeof detectBuffer === "function"
        ? await detectBuffer(media).catch(() => null)
        : null;
    const ext = detected?.ext || extFromMime(mime);

    const form = new FormData();
    form.append("image", media, {
      filename: `upload.${ext}`,
      contentType: mime,
    });

    const getLength = promisify(form.getLength).bind(form);
    const contentLength = await getLength();
    const apiKey = typeof dana !== "undefined" ? dana : global.dana || "";

    const response = await axios.post(
      `https://api.danafxc.my.id/api/proxy/features/upload?apikey=${apiKey}`,
      form,
      {
        headers: {
          ...form.getHeaders(),
          "Content-Length": contentLength,
        },
        maxContentLength: Infinity,
        maxBodyLength: Infinity,
        timeout: 30000,
      },
    );

    const result = response.data;
    if (!result || !result.url) {
      throw "Gagal mengunggah file. Respons API tidak valid.";
    }

    await m.reply(result.url);
  } catch (e) {
    console.error("[UPLOADER ERROR]", e);
    const errMsg =
      e?.response?.data?.message ||
      (typeof e === "string" ? e : e?.message) ||
      "Terjadi kesalahan saat mengunggah.";
    throw errMsg;
  }
};

handler.help = ["tourl <reply media>"];
handler.tags = ["tools"];
handler.command = /^(upload|tourl)$/i;

export default handler;
z