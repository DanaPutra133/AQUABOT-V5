const DEFAULT_WIDTH = 800 
const MAX_BG_SIZE = 5 * 1024 * 1024 
const REQUEST_TIMEOUT = 30000

const ALLOWED_MIMES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp'])
const MIME_EXT = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp'
}

function normalizeMime(mime) {
  const clean = String(mime || '').toLowerCase().split(';')[0].trim()
  if (clean === 'image/jpg') return 'image/jpeg'
  return clean
}

function detectImageMime(buffer) {
  if (!buffer || buffer.length < 12) return ''
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return 'image/png'
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg'
  }
  if (
    buffer.toString('latin1', 0, 4) === 'RIFF' &&
    buffer.toString('latin1', 8, 12) === 'WEBP'
  ) {
    return 'image/webp'
  }
  return ''
}

function isSupportedImageMessage(msg) {
  if (!msg) return false
  const payload = msg.msg || msg
  const mime = normalizeMime(payload.mimetype)
  const mtype = msg.mtype || ''

  if (ALLOWED_MIMES.has(mime)) {
    return mtype === 'imageMessage' || mtype === 'documentMessage' || mtype === 'stickerMessage' || !mtype
  }
  return mtype === 'imageMessage' && !mime
}

function parseQrArgs(rawText) {
  const parts = String(rawText || '').split('|').map(s => s.trim())
  const targetUrl = parts[0] || ''
  const part1 = parts[1] || ''
  const part2 = parts[2] || ''

  if (!targetUrl) return { error: 'empty' }
  if (targetUrl.length > 2048) {
    return { error: 'Teks atau URL maksimal 2048 karakter.' }
  }

  let ecl = null
  let blur = null

  if (part1) {
    if (/^[lmqh]$/i.test(part1)) {
      ecl = part1.toUpperCase()
    } else if (!part2 && /^-?\d+(\.\d+)?$/.test(part1)) {
      const val = Number(part1)
      if (!Number.isFinite(val) || val < 0 || val > 20) {
        return { error: 'Nilai *blur* harus angka antara *0* sampai *20*.' }
      }
      blur = Math.round(val)
    } else {
      return { error: 'Nilai *ECL* tidak valid. Pilih salah satu: *L*, *M*, *Q*, atau *H*.' }
    }
  }

  if (part2) {
    if (!/^-?\d+(\.\d+)?$/.test(part2)) {
      return { error: 'Nilai *blur* harus angka antara *0* sampai *20*.' }
    }
    const val = Number(part2)
    if (!Number.isFinite(val) || val < 0 || val > 20) {
      return { error: 'Nilai *blur* harus angka antara *0* sampai *20*.' }
    }
    blur = Math.round(val)
  }

  return { targetUrl, ecl, blur }
}

function buildUsage(prefix, cmd) {
  return (
    `*Cara Pakai QR Code Maker*\n` +
    `Format:\n` +
    `• \`${prefix + cmd} <url/teks> | [ecl] | [blur]\`\n\n` +
    `*Penjelasan Parameter:*\n` +
    `• *url/teks* : wajib (maks. 2048 karakter)\n` +
    `• *ecl* : opsional (default: *M*) — tingkat ketahanan QR\n` +
    `  └ *L* (~7%), *M* (~15%), *Q* (~25%), *H* (~30%)\n` +
    `  └ _Boleh dikosongkan / di-skip. Disarankan *H* jika pakai background._\n` +
    `• *blur* : opsional (*0–20*, default: *0*)\n` +
    `  └ _Hanya aktif jika kirim/reply gambar background (PNG/JPG/WebP, maks. 5 MB)._\n\n` +
    `*Contoh Mudah:*\n` +
    `1. QR biasa:\n` +
    `   \`${prefix + cmd} https://aniqu.site\`\n` +
    `2. QR biasa + atur ECL:\n` +
    `   \`${prefix + cmd} https://aniqu.site | H\`\n` +
    `3. QR dengan background (kirim gambar pakai caption / reply gambar):\n` +
    `   \`${prefix + cmd} https://aniqu.site\`\n` +
    `4. QR background + ECL + blur:\n` +
    `   \`${prefix + cmd} https://aniqu.site | H | 6\`\n` +
    `5. QR background + blur langsung (skip ECL):\n` +
    `   \`${prefix + cmd} https://aniqu.site | 6\`\n` +
    `   _(atau \`${prefix + cmd} https://aniqu.site | | 6\` juga bisa)_`
  )
}

async function fetchQrBuffer(params, bgInfo) {
  const endpoint = `https://api.aniqu.site/api/proxy/tools/qrcode?${params.toString()}`;
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT)

  try {
    const options = {
      method: 'POST',
      signal: controller.signal
    }

    if (bgInfo) {
      const formData = new FormData()
      const ext = MIME_EXT[bgInfo.mime] || 'png'
      formData.append(
        'background',
        new Blob([bgInfo.buffer], { type: bgInfo.mime }),
        `background.${ext}`
      )
      options.body = formData
    }

    const res = await fetch(endpoint, options)
    const contentType = normalizeMime(res.headers.get('content-type'))

    if (!res.ok) {
      let detail = `HTTP ${res.status}`
      try {
        const errText = await res.text()
        if (errText) {
          const parsed = JSON.parse(errText)
          detail = parsed.message || parsed.error || detail
        }
      } catch {}
      throw new Error(detail)
    }

    if (contentType === 'application/json') {
      const parsed = await res.json().catch(() => ({}))
      throw new Error(parsed.message || parsed.error || 'Respons API bukan gambar.')
    }

    const arrayBuf = await res.arrayBuffer()
    const buffer = Buffer.from(arrayBuf)
    if (!buffer.length) throw new Error('API mengembalikan gambar kosong.')

    return {
      buffer,
      mimetype: contentType.startsWith('image/') ? contentType : 'image/png'
    }
  } finally {
    clearTimeout(timer)
  }
}

let handler = async (m, { conn, text, usedPrefix, command }) => {
  const prefix = usedPrefix || '.'
  const cmd = command || 'qr'

  const parsed = parseQrArgs(text)
  if (parsed.error === 'empty') {
    return m.reply(buildUsage(prefix, cmd))
  }
  if (parsed.error) {
    return m.reply(`⚠️ ${parsed.error}\n\n${buildUsage(prefix, cmd)}`)
  }

  

  // Ambil gambar dari reply terlebih dahulu, jika tidak ada cek media yang dikirim dengan caption
  const bgMsg = isSupportedImageMessage(m.quoted)
    ? m.quoted
    : (isSupportedImageMessage(m) ? m : null)

  let bgInfo = null
  if (bgMsg) {
    const payload = bgMsg.msg || bgMsg
    const reportedSize = Number(payload.fileLength || 0)
    if (reportedSize > MAX_BG_SIZE) {
      return m.reply('⚠️ Ukuran gambar background melebihi batas maksimal *5 MB*.')
    }

    const rawBytes = await bgMsg.download()
    const buffer = rawBytes ? Buffer.from(rawBytes) : null
    if (!buffer || !buffer.length) {
      return m.reply('⚠️ Gambar background gagal diunduh.')
    }
    if (buffer.length > MAX_BG_SIZE) {
      return m.reply('⚠️ Ukuran gambar background melebihi batas maksimal *5 MB*.')
    }

    const detectedMime = detectImageMime(buffer)
    const fallbackMime = normalizeMime(payload.mimetype)
    const finalMime = ALLOWED_MIMES.has(detectedMime)
      ? detectedMime
      : (ALLOWED_MIMES.has(fallbackMime) ? fallbackMime : '')

    if (!finalMime) {
      return m.reply('⚠️ Format gambar background harus *PNG*, *JPG*, atau *WebP*.')
    }

    bgInfo = { buffer, mime: finalMime }
  }

  const params = new URLSearchParams()
  params.set('url', parsed.targetUrl)
  params.set('apikey', dana)
  params.set('width', String(DEFAULT_WIDTH))

  if (parsed.ecl) params.set('ecl', parsed.ecl)
  if (parsed.blur !== null && bgInfo) params.set('blur', String(parsed.blur))

  try {
    const result = await fetchQrBuffer(params, bgInfo)

    let caption = `✅ *QR Code Berhasil Dibuat*\n`
    caption += `• *ECL* : ${parsed.ecl || 'M (default)'}\n`
    caption += `• *Background* : ${bgInfo ? 'Ya' : 'Tidak'}`
    if (bgInfo && parsed.blur !== null) {
      caption += `\n• *Blur* : ${parsed.blur}`
    } else if (!bgInfo && parsed.blur !== null) {
      caption += `\n_Catatan: blur diabaikan karena tidak ada gambar background._`
    }

    await conn.sendMessage(
      m.chat,
      {
        image: result.buffer,
        mimetype: result.mimetype,
        caption
      },
      { quoted: m }
    )
  } catch (err) {
    const msg = err && err.name === 'AbortError'
      ? 'Request ke API QR timeout.'
      : (err && err.message ? err.message : String(err))
    console.error('[QRCODE API ERROR]', err)
    await m.reply(`❌ Gagal membuat QR code: ${msg}`)
  }
}

handler.help = ['qr <url|ecl|blur>', 'qrcode <url|ecl|blur>']
handler.tags = ['tools']
handler.command = /^qr(code)?$/i
handler.group = true

export default handler