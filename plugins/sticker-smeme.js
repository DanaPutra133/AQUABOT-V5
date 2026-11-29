import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import axios from 'axios';
import FormData from 'form-data';
import { proto } from '../lib/simple.js';
import { addExif } from '../lib/sticker.js';

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const MAX_SECONDS = 20;
const MAX_UPLOAD_BYTES = 100 * 1024 * 1024; // Batas API 100 MB
const WEBP_LIMIT = 980 * 1024; // Batas aman WhatsApp (< 1 MB)
const SCRATCH_DIR = path.join(process.cwd(), 'tmp', 'smeme-vid');
const OPUS_MIME = 'audio/ogg; codecs=opus';
const WEBP_MIME = 'image/webp';

const OPUS_ARGS = [
  '-vn',
  '-map_metadata', '-1',
  '-c:a', 'libopus',
  '-b:a', '64k',
  '-ar', '48000',
  '-ac', '1',
  '-f', 'ogg'
];

const WEBP_PROFILES = [
  { size: 512, fps: 10, quality: 50 },
  { size: 384, fps: 8, quality: 38 },
  { size: 300, fps: 7, quality: 28 }
];

function varint(value) {
  const bytes = [];
  let rest = value;
  do {
    const chunk = rest & 0x7f;
    rest = Math.floor(rest / 128);
    bytes.push(rest ? chunk | 0x80 : chunk);
  } while (rest);
  return bytes;
}

function lengthDelimited(id, payload) {
  return Uint8Array.from([...varint((id << 3) | 2), ...varint(payload.length), ...payload]);
}

function transcode(source, recipe, extension, timeout = 60000) {
  fs.mkdirSync(SCRATCH_DIR, { recursive: true });
  const tag = randomUUID();
  const inFile = path.join(SCRATCH_DIR, `${tag}.src`);
  const outFile = path.join(SCRATCH_DIR, `${tag}.${extension}`);
  fs.writeFileSync(inFile, source);

  return new Promise((resolve, reject) => {
    const worker = spawn(FFMPEG, [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
      '-threads', '1',
      '-i', inFile,
      ...recipe,
      outFile
    ]);

    let log = '';
    let settled = false;

    const settle = (error, output) => {
      if (settled) return;
      settled = true;
      clearTimeout(guard);
      for (const file of [inFile, outFile]) {
        try { fs.unlinkSync(file); } catch {}
      }
      if (error) reject(error);
      else resolve(output);
    };

    const guard = setTimeout(() => {
      try { worker.kill('SIGKILL'); } catch {}
    }, timeout);

    worker.stderr?.on('data', (chunk) => { log += chunk.toString(); });
    worker.once('error', (error) => settle(error));
    worker.once('close', (code) => {
      if (code !== 0) {
        const tail = log.trim().slice(-180);
        return settle(new Error(`ffmpeg exit ${code}${tail ? ': ' + tail : ''}`));
      }
      try {
        if (!fs.existsSync(outFile)) return settle(new Error('ffmpeg tidak menghasilkan berkas'));
        settle(null, fs.readFileSync(outFile));
      } catch (error) {
        settle(error);
      }
    });
  });
}

function toMotion(source, { size, fps, quality }) {
  const padFilter = `scale=${size}:${size}:force_original_aspect_ratio=decrease,pad=${size}:${size}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`;
  return transcode(source, [
    '-t', String(MAX_SECONDS),
    '-an',
    '-vf', `fps=${fps},${padFilter},format=yuva420p`,
    '-c:v', 'libwebp',
    '-lossless', '0',
    '-q:v', String(quality),
    '-loop', '0',
    '-f', 'webp'
  ], 'webp', 60000);
}

async function siftAudio(source) {
  try {
    const output = await transcode(source, ['-t', String(MAX_SECONDS), ...OPUS_ARGS], 'ogg', 45000);
    return output?.length ? output : null;
  } catch {
    return null;
  }
}

function looksWebp(buffer) {
  return Buffer.isBuffer(buffer) &&
    buffer.length > 29 &&
    buffer.toString('latin1', 0, 4) === 'RIFF' &&
    buffer.toString('latin1', 8, 12) === 'WEBP';
}

function inspectWebp(buffer) {
  if (!looksWebp(buffer)) throw new Error('Hasil konversi bukan WebP yang valid.');
  switch (buffer.toString('latin1', 12, 16)) {
    case 'VP8 ':
      return { width: buffer.readUInt16LE(26) & 0x3fff, height: buffer.readUInt16LE(28) & 0x3fff, animated: false };
    case 'VP8L':
      return {
        width: 1 + (buffer[21] | ((buffer[22] & 0x3f) << 8)),
        height: 1 + ((buffer[22] >> 6) | (buffer[23] << 2) | ((buffer[24] & 0x0f) << 10)),
        animated: false
      };
    case 'VP8X':
      return {
        width: 1 + buffer.readUIntLE(24, 3),
        height: 1 + buffer.readUIntLE(27, 3),
        animated: (buffer[20] & 2) !== 0
      };
    default:
      throw new Error('Chunk WebP tidak dikenali.');
  }
}

async function stampExif(buffer, wmPack, wmAuthor) {
  try {
    if (!looksWebp(buffer)) return buffer;
    const stamped = await addExif(buffer, wmPack, wmAuthor);
    return looksWebp(stamped) ? stamped : buffer;
  } catch {
    return buffer;
  }
}

async function buildMotionSticker(source, wmPack, wmAuthor) {
  const raw = Buffer.from(source);
  let bestBytes = null;

  for (const profile of WEBP_PROFILES) {
    const encoded = await toMotion(raw, profile);
    const stamped = await stampExif(encoded, wmPack, wmAuthor);
    bestBytes = stamped.length <= WEBP_LIMIT ? stamped : encoded;
    if (bestBytes.length <= WEBP_LIMIT) break;
  }

  return { bytes: bestBytes, meta: inspectWebp(bestBytes) };
}

async function deliverStickerAudio(conn, chat, origin, sticker) {
  if (!sticker.track?.length) {
    await conn.sendMessage(chat, { sticker: sticker.bytes, mimetype: WEBP_MIME }, { quoted: origin });
    return false;
  }

  const bridge = conn._client;
  const [sound, visual] = await Promise.all([
    bridge.message.upload(sticker.track, { type: 'audio' }),
    bridge.message.upload(sticker.bytes, { type: 'image' })
  ]);

  const soundMessage = proto.Message.AudioMessage.encode({
    ...sound,
    mimetype: OPUS_MIME,
    ptt: true
  }).finish();

  await conn.sendMessage(chat, {
    stickerMessage: {
      ...visual,
      mimetype: WEBP_MIME,
      width: sticker.meta.width,
      height: sticker.meta.height,
      isAnimated: sticker.meta.animated,
      $unknowns: [lengthDelimited(26, soundMessage)]
    }
  }, { quoted: origin });

  return true;
}

async function postSmemeMedia({ endpoint, fieldName, filename, mime, mediaBuffer, text, apiKey }) {
  const [top, middle, bottom] = text.split('|').map((v) => v.trim());
  const params = { apikey: apiKey };
  if (top) params.top = top;
  if (middle) params.middle = middle;
  if (bottom) params.bottom = bottom;

  const queryString = new URLSearchParams(params).toString();
  const apiUrl = `https://api.danafxc.my.id${endpoint}?${queryString}`;

  const form = new FormData();
  form.append(fieldName, mediaBuffer, {
    filename,
    contentType: mime
  });

  const getLength = promisify(form.getLength).bind(form);
  const contentLength = await getLength();

  const response = await axios.post(apiUrl, form, {
    headers: {
      ...form.getHeaders(),
      'Content-Length': contentLength,
    },
    responseType: 'arraybuffer',
    maxContentLength: Infinity,
    maxBodyLength: Infinity,
    timeout: 90000,
  });

  const resultBuf = Buffer.from(response.data);
  const resType = String(response.headers?.['content-type'] || '').toLowerCase();

  if (resType.includes('application/json') || resType.includes('text/')) {
    let errMsg = `API gagal memproses media (HTTP ${response.status}).`;
    try {
      const parsed = JSON.parse(resultBuf.toString('utf-8'));
      if (parsed?.message || parsed?.error) errMsg = parsed.message || parsed.error;
    } catch {}
    throw new Error(errMsg);
  }

  return resultBuf;
}

let handler = async (m, { conn, text, usedPrefix, command }) => {
  const q = m.quoted ? m.quoted : m;
  const payload = q.msg || q;
  const mime = payload.mimetype || '';
  const mtype = q.mtype || '';

  const isImage = /^image\/(jpe?g|png)/i.test(mime) || mtype === 'imageMessage';
  const isVideo = /^video\//i.test(mime) || mtype === 'videoMessage';

  if (!isImage && !isVideo) {
    throw (
      `Balas gambar atau video untuk dijadikan sticker meme!\n\n` +
      `*Contoh Penggunaan:*\n` +
      `${usedPrefix + command} teks atas|teks tengah|teks bawah`
    );
  }

  if (!text || !text.trim()) {
    throw (
      `Tambahkan teks untuk meme!\n\n` +
      `*Panduan Penggunaan Command:*\n` +
      `*${usedPrefix + command} <atas>|<tengah>|<bawah>*\n\n` +
      `*Contoh untuk mengisi bagian tertentu:*\n` +
      `*- Bawah saja:* \`||teks bawah\`\n` +
      `*- Atas & Bawah:* \`teks atas||teks bawah\`\n` +
      `*- Tengah saja:* \`|teks tengah|\`\n\n` +
      `Balas gambar atau video (maks. ${MAX_SECONDS} detik) sambil mengetik perintah di atas.`
    );
  }

  const apiKey = typeof dana !== 'undefined' ? dana : (global.dana || '');
  const wmPack = typeof packname !== 'undefined' ? packname : (global.packname || '');
  const wmAuthor = typeof author !== 'undefined' ? author : (global.author || '');

  if (isImage) {
    try {
      await m.reply('Sedang membuat stiker meme...');
      const img = await q.download();
      if (!img?.length) throw new Error('Gagal mengunduh gambar.');

      const memeImg = await postSmemeMedia({
        endpoint: '/api/proxy/maker/smeme',
        fieldName: 'image',
        filename: 'stickermeme.png',
        mime: mime || 'image/png',
        mediaBuffer: img,
        text,
        apiKey,
      });

      await conn.sendImageAsSticker(m.chat, memeImg, m, {
        packname: wmPack,
        author: wmAuthor,
      });
    } catch (e) {
      console.error('[SMEME IMAGE]', e);
      throw e;
    }
    return;
  }

  if (isVideo) {
    if (Number(payload.seconds || 0) > MAX_SECONDS) {
      return m.reply(`Maksimal durasi video untuk sticker meme adalah ${MAX_SECONDS} detik!`);
    }

    try {
      await m.reply('Sedang membuat stiker meme video...');
      const videoRaw = await q.download();
      if (!videoRaw?.length) throw new Error('Gagal mengunduh video.');
      if (videoRaw.length > MAX_UPLOAD_BYTES) {
        return m.reply('Ukuran video melebihi batas maksimal 100 MB!');
      }

      const memeVideo = await postSmemeMedia({
        endpoint: '/api/proxy/maker/smeme-video',
        fieldName: 'video',
        filename: 'stickermeme.mp4',
        mime: mime || 'video/mp4',
        mediaBuffer: videoRaw,
        text,
        apiKey,
      });

      const [sticker, track] = await Promise.all([
        buildMotionSticker(memeVideo, wmPack, wmAuthor),
        siftAudio(memeVideo),
      ]);

      const hasSound = await deliverStickerAudio(conn, m.chat, m, {
        bytes: sticker.bytes,
        meta: sticker.meta,
        track,
      });

      if (!hasSound) {
        await m.reply('Video ini tanpa suara, jadi dikirim sebagai stiker animasi biasa.');
      }
    } catch (e) {
      console.error('[SMEME VIDEO]', e);
      throw e;
    }
  }
};

handler.help = ['stickermeme <atas>|<tengah>|<bawah>'];
handler.tags = ['sticker'];
handler.command = /^(s(tic?ker)?me(me)?)$/i;
handler.limit = true;

export default handler;