import fetch from "node-fetch";
import uploadImage from "../lib/uploadImage.js";

const public2Url = "https://bot.aniqu.biz.id/api/public-tickets/public2";

let handler = async (m, { conn, text, usedPrefix, command }) => {
    const template = `*CARA MEMBUAT LAPORAN PUBLIC2*\n\n` +
        `Kirim atau reply gambar bukti dengan format:\n` +
        `\`${usedPrefix}${command} Nama Fitur | Deskripsi Kendala | Email (opsional)\`\n\n` +
        `Contoh:\n` +
        `\`${usedPrefix}${command} Menu | Bot tidak merespons perintah tertentu | nama@email.com\`\n\n` +
        `Laporan ini dapat digunakan untuk bot yang belum terdaftar di sistem ANIQU.`;
    const quoted = m.quoted || m;
    const mime = (quoted.msg || quoted).mimetype || quoted.mediaType || "";

    if (!text || text.trim().length < 5) return m.reply(template);
    if (!/^image/.test(mime) || /webp/.test(mime)) {
        return m.reply(`Sertakan atau reply gambar bukti.\n\n${template}`);
    }

    const [featureName, description, rawEmail] = text.split("|").map((value) => value?.trim());
    if (
        !featureName ||
        featureName.length < 2 ||
        featureName.length > 120 ||
        !description ||
        description.length < 10
    ) {
        return m.reply(
            `Format tidak lengkap. Nama fitur harus 2-120 karakter dan deskripsi minimal 10 karakter. Pisahkan dengan tanda |.\n\n${template}`,
        );
    }
    if (description.length > 200) {
        return m.reply("Deskripsi terlalu panjang. Maksimal 200 karakter.");
    }

    const reporterEmail = rawEmail || "";
    if (reporterEmail && (
        reporterEmail.length > 254 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(reporterEmail)
    )) {
        return m.reply("Format email tidak valid. Kosongkan bagian email jika tidak ingin menerima update.");
    }

    const ownerNumber = String(global.numberowner || "").replace(/\D/g, "");
    if (ownerNumber.length < 8 || ownerNumber.length > 32) {
        return m.reply("Nomor Owner belum dikonfigurasi dengan benar pada config bot.");
    }

    try {
        await m.reply("Mengunggah bukti dan mengirim laporan Public2...");
        const imageBuffer = await quoted.download();
        if (!imageBuffer?.length) throw new Error("Gambar bukti tidak dapat dibaca.");
        if (imageBuffer.length > 5 * 1024 * 1024) {
            throw new Error("Ukuran gambar maksimal 5 MB.");
        }

        const imageUrl = await uploadImage(imageBuffer);
        if (!imageUrl) throw new Error("Gagal mengunggah gambar bukti.");

        const candidate = [
            conn.user?.phone,
            conn.user?.number,
            conn.user?.jid,
            typeof conn.user?.id === "string" ? conn.user.id : conn.user?.id?.user,
            global.nomorBot,
        ].find((value) => value && !String(value).includes("@lid"));
        let botNumber = String(candidate || "")
            .split("@")[0]
            .split(":")[0]
            .replace(/\D/g, "");
        if (botNumber.startsWith("62")) botNumber = `0${botNumber.slice(2)}`;
        if (botNumber.length < 8 || botNumber.length > 32) {
            throw new Error("Nomor bot tidak dapat dideteksi.");
        }

        const response = await fetch(
            `${public2Url}?ownerNumber=${encodeURIComponent(ownerNumber)}`,
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    botNumber,
                    featureName,
                    description,
                    images: imageUrl,
                    ...(reporterEmail ? { reporterEmail } : {}),
                }),
                timeout: 20_000,
            },
        );
        const result = await response.json();
        if (!response.ok || !result?.success || !result.data?.ticketLink) {
            throw new Error(result?.message || "Laporan Public2 gagal dikirim.");
        }

        if (global.groupLapor) {
            const caption = `LAPORAN PUBLIC2\n\n` +
                `Nomor bot: ${botNumber}\n` +
                `Nomor Owner: ${ownerNumber}\n` +
                `Pelapor: @${m.sender.split("@")[0]}\n` +
                `Fitur: ${featureName}\n` +
                `Deskripsi: ${description}\n` +
                `Email: ${reporterEmail || "-"}\n` +
                `Tiket: ${result.data.ticketLink}`;
            await conn.sendMessage(global.groupLapor, {
                image: imageBuffer,
                caption,
                mentions: [m.sender],
            }).catch((error) => {
                console.error("[LAPOR PUBLIC2] Gagal mengirim salinan ke grup laporan:", error?.message);
            });
        }

        const warnings = result.data.notificationWarnings || [];
        return m.reply(
            `Laporan Public2 berhasil dikirim.\n\n` +
            `Nomor bot: ${botNumber}\n` +
            `Fitur: ${featureName}\n` +
            `Status: ${result.data.ticket?.status || "processing"}\n` +
            `Tiket: ${result.data.ticketLink}` +
            (warnings.length ? `\n\nCatatan: ${warnings.join(" ")}` : ""),
        );
    } catch (error) {
        console.error("[LAPOR PUBLIC2] Gagal mengirim laporan:", error instanceof Error ? error.message : error);
        return m.reply(
            error instanceof Error ? error.message : "Laporan Public2 gagal dikirim.",
        );
    }
};

handler.help = ["laporpublic2 <fitur | deskripsi | email opsional>"];
handler.tags = ["main"];
handler.command = /^laporpublic2$/i;
handler.group = true;

export default handler;
