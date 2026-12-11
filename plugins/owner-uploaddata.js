import { uploadBotStatusNow } from "../lib/botStatusReporter.js";

let handler = async (m, { isOwner }) => {
    const configuredOwner = String(process.env.ANIQU_OWNERBOT_NUMBER || "").replace(/\D/g, "");
    const senderNumber = String(m.sender || "")
        .split("@")[0]
        .split(":")[0]
        .replace(/\D/g, "");

    if (!isOwner && (!configuredOwner || senderNumber !== configuredOwner)) {
        return m.reply("Perintah ini hanya dapat digunakan oleh owner bot yang terdaftar.");
    }

    await m.reply("Mengirim data terbaru bot ke CMS...");
    const result = await uploadBotStatusNow();
    if (result.success) {
        return m.reply("Data terbaru bot berhasil dikirim ke CMS.");
    }

    const messages = {
        busy: "Pengiriman data sedang berlangsung. Tunggu hingga selesai sebelum mencoba lagi.",
        configuration: "Konfigurasi integrasi CMS belum lengkap. Periksa ANIQU_BOT_API_KEY, ANIQU_OWNERBOT_NUMBER, dan ANIQU_BOT_NUMBER di .env.",
        "not-connected": "Bot belum terhubung ke WhatsApp, jadi data belum dapat dikirim.",
        "bot-number-mismatch": "Nomor sesi WhatsApp tidak cocok dengan ANIQU_BOT_NUMBER di .env.",
        "request-failed": "Data gagal dikirim ke CMS. Periksa koneksi dan log bot untuk detailnya.",
    };
    return m.reply(messages[result.reason] || "Data gagal dikirim ke CMS.");
};

handler.help = ["uploaddata"];
handler.tags = ["owner"];
handler.command = /^uploaddata$/i;
handler.owner = true;

export default handler;
