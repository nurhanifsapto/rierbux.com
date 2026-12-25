/**
 * Admin RierBux baru memproses Robux Instan setelah dikabari di chat (dan sering meminta backup code).
 * Pesan dikirim setelah order dibayar. Antreannya di memori: kalau bot restart sebelum terkirim,
 * admin perlu dikabari manual lewat Chat RierBux.
 */
const crypto = require("crypto");

const MAKS_COBA_CHAT = 20;
let antreanChat = [];

/** Dipanggil setelah order dibayar: antrekan pesan ke admin RierBux. */
function antrekanChatAdmin(order, kode = []) {
  if (order?.type !== "robux-instant" || !order.publicId) return;
  const content = [
    "Halo kak, minta tolong proses pesanan Robux Instan ini ya 🙏",
    `No. pesanan: ${order.publicId}`,
    `Item: ${order.itemName}${order.quantity > 1 ? ` x${order.quantity}` : ""}`,
    `Username Roblox: ${order.roblox?.username || "-"}`,
    ...(kode.length ? [`Backup code: ${kode.join(", ")}`] : []),
  ].join("\n");
  // Nonce tetap per pesan: percobaan ulang setelah jawaban hilang tidak menggandakan pesan.
  antreanChat.push({ publicId: order.publicId, content, clientNonce: crypto.randomUUID(), coba: 0 });
}

/** Kirim pesan yang mengantre; yang gagal dicoba lagi pada panggilan berikutnya (tiap poll). */
async function kirimChatAdmin(bot) {
  const giliran = antreanChat;
  antreanChat = [];
  for (const p of giliran) {
    try {
      await bot.sendChatMessage({ content: p.content, clientNonce: p.clientNonce });
      console.log(`💬 [CHAT ADMIN] #${p.publicId} dikabarkan ke admin RierBux`);
    } catch (err) {
      p.coba += 1;
      if (p.coba < MAKS_COBA_CHAT) antreanChat.push(p);
      const lanjut = p.coba < MAKS_COBA_CHAT ? "dicoba lagi" : "BERHENTI dicoba, kabari admin manual lewat Chat RierBux";
      console.error(`⚠️  [CHAT ADMIN] #${p.publicId} gagal (${p.coba}/${MAKS_COBA_CHAT}): ${err.message} → ${lanjut}`);
    }
  }
}

module.exports = { antrekanChatAdmin, kirimChatAdmin };
