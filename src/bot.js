// bot.js
import "dotenv/config";
import { Telegraf } from "telegraf";
import crypto from "crypto";
import {
  addTarget,
  listTargets,
  deactivateTarget,
  allActiveTargets,
  updateLastSeen,
} from "./db.js";
import { searchBuildingsByCompany, mapBuildings } from "./itandiApi.js";

const bot = new Telegraf(process.env.TELEGRAM_BOT_TOKEN);
const CHAT_FALLBACK = process.env.TELEGRAM_CHAT_ID;
const INTERVAL = +process.env.CHECK_INTERVAL_MS || 180000;

const COMPANY_NAME_TO_ID = {
  株式会社ミタカ: 21619,
};

const reply = (ctx, text) =>
  ctx.reply(text, { disable_web_page_preview: true });

bot.command("watch", async (ctx) => {
  const raw = ctx.message.text.trim();
  const m = raw.match(/^\/watch\s+("[^"]+"|\S+)\s+([\s\S]+)$/);
  if (!m) {
    return reply(
      ctx,
      'Cách dùng: /watch <tên_công_ty| "tên có khoảng trắng"> <từ_khoá|địa_chỉ|roomId>'
    );
  }
  const company = m[1].replace(/^"|"$/g, ""); // bỏ ngoặc nếu có
  const query = m[2].trim();

  const id = await addTarget(ctx.chat.id, company, query);
  await reply(
    ctx,
    `✅ Đã tạo theo dõi\nID: ${id}\n会社: ${company}\n条件: ${query}`
  );
});

bot.command("list", async (ctx) => {
  const rows = await listTargets(ctx.chat.id);
  if (!rows.length)
    return reply(ctx, "Chưa có target nào. Dùng /watch để thêm.");
  const lines = rows.map(
    (r) => `• ${r._id} | 会社:${r.company} | 条件:${r.query}`
  );
  await reply(ctx, lines.join("\n"));
});

bot.command("off", async (ctx) => {
  const id = (ctx.message.text.split(" ")[1] || "").trim();
  if (!id) return reply(ctx, "Cách dùng: /off <ObjectId>");
  await deactivateTarget(ctx.chat.id, id);
  await reply(ctx, `📴 Đã tắt theo dõi ${id}`);
});

async function tick() {
  try {
    const now = new Date();
    const hour = now.getHours();
    if (hour < 9 || hour >= 18) return; // giới hạn giờ

    const targets = await allActiveTargets();
    for (const t of targets) {
      try {
        const companyId =
          COMPANY_NAME_TO_ID[t.company] || Number(t.company) || null;
        if (!companyId) {
          await bot.telegram.sendMessage(
            CHAT_FALLBACK || t.chat_id,
            `❗️Không có company_id cho "${t.company}" — thêm ID vào mapping trước đã.`
          );
          continue;
        }

        // gọi API
        const raw = await searchBuildingsByCompany([companyId], {
          page: { limit: 20, page: 1 },
        });
        const items = mapBuildings(raw) || [];

        // match theo query
        const hit = items.find((it) =>
          [it.title, it.address, it.link]
            .filter(Boolean)
            .some((s) => s.toLowerCase().includes(t.query.toLowerCase()))
        );

        // hash danh sách ID để chống spam
        const idList = items
          .map((x) => x.buildingId)
          .filter(Boolean)
          .join(",");
        const pageHash = crypto
          .createHash("sha256")
          .update(idList)
          .digest("hex");

        if (hit && pageHash !== t.last_seen_hash) {
          await updateLastSeen(t._id.toString(), pageHash);
          await bot.telegram.sendMessage(
            CHAT_FALLBACK || t.chat_id,
            `🏠 Tìm thấy tòa phù hợp\n会社: ${t.company}\n条件: ${
              t.query
            }\nTiêu đề: ${hit.title}\nĐịa chỉ: ${hit.address}\nLink: ${
              hit.link || "N/A"
            }`
          );
        }
      } catch (e) {
        await bot.telegram.sendMessage(
          CHAT_FALLBACK || t.chat_id,
          `⚠️ Lỗi API cho target ${t._id}: ${e.message}`
        );
      }
    }
  } catch (e) {
    // log cho toàn bộ tick; không để crash interval
    console.error("tick error:", e);
  }
}

bot.launch().then(() => {
  console.log("Telegram bot started (Mongo backend)");
  setInterval(tick, INTERVAL);
  tick();
});

process.once("SIGINT", () => bot.stop("SIGINT"));
process.once("SIGTERM", () => bot.stop("SIGTERM"));
