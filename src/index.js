// server.js
import "dotenv/config";
import express from "express";
import nodeCron from "node-cron";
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

const {
  TELEGRAM_BOT_TOKEN,
  TELEGRAM_CHAT_ID: CHAT_FALLBACK,
  CHECK_CRON = "*/5 9-17 * * 1-7", // mỗi 5', 9h–17h, cả tuần
  TZ = "Asia/Tokyo",
  PUBLIC_URL,
  WEBHOOK_PATH = "/telegram/webhook",
} = process.env;

const app = express();
app.use(express.json());

// --- Telegram bot
const bot = new Telegraf(TELEGRAM_BOT_TOKEN);

bot.command("check", async (ctx) => {
  await ctx.reply("⏳ Đang kiểm tra ngay...");
  try {
    await tick(); // chạy 1 vòng
    await ctx.reply("✅ Đã kiểm tra xong.");
  } catch (e) {
    await ctx.reply(`❌ Lỗi: ${e.message}`);
  }
});

// /watch "company with space" keyword...
bot.command("watch", async (ctx) => {
  const raw = ctx.message.text.trim();
  const m = raw.match(/^\/watch\s+("[^"]+"|\S+)\s+([\s\S]+)$/);
  if (!m)
    return ctx.reply(
      'Cách dùng: /watch <tên_công_ty| "có khoảng trắng"> <từ_khoá|địa_chỉ|roomId>'
    );
  const company = m[1].replace(/^"|"$/g, "");
  const query = m[2].trim();
  const id = await addTarget(ctx.chat.id, company, query);
  await ctx.reply(
    `✅ Đã tạo theo dõi\nID: ${id}\n会社: ${company}\n条件: ${query}`
  );
});

bot.command("list", async (ctx) => {
  const rows = await listTargets(ctx.chat.id);
  if (!rows.length)
    return ctx.reply("Chưa có target nào. Dùng /watch để thêm.");
  const lines = rows.map(
    (r) => `• ${r._id} | 会社:${r.company} | 条件:${r.query}`
  );
  await ctx.reply(lines.join("\n"));
});

bot.command("off", async (ctx) => {
  const id = (ctx.message.text.split(" ")[1] || "").trim();
  if (!id) return ctx.reply("Cách dùng: /off <ObjectId>");
  await deactivateTarget(ctx.chat.id, id);
  await ctx.reply(`📴 Đã tắt theo dõi ${id}`);
});

// --- Map tên -> ID (tạm). Có thể chuyển qua dùng company_id luôn.
const COMPANY_NAME_TO_ID = {
  株式会社ミタカ: 21619,
};

// --- Worker tick
async function tick() {
  try {
    const targets = await allActiveTargets();
    for (const t of targets) {
      try {
        const companyId =
          COMPANY_NAME_TO_ID[t.company] || Number(t.company) || null;
        if (!companyId) {
          await bot.telegram.sendMessage(
            CHAT_FALLBACK || t.chat_id,
            `❗️Không có company_id cho "${t.company}"`
          );
          continue;
        }

        const raw = await searchBuildingsByCompany([companyId], {
          page: { limit: 20, page: 1 },
        });
        const items = mapBuildings(raw) || [];

        const hit = items.find((it) =>
          [it.title, it.address, it.link]
            .filter(Boolean)
            .some((s) => s.toLowerCase().includes(t.query.toLowerCase()))
        );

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
    console.error("tick error:", e);
  }
}

// --- Cron schedule (chạy theo CHECK_CRON và TZ)
nodeCron.schedule(CHECK_CRON, tick, { timezone: TZ });

// --- REST API
app.get("/health", (req, res) => res.json({ ok: true }));

app.post("/api/watch", async (req, res) => {
  const { company, query, chat_id } = req.body || {};
  if (!company || !query)
    return res.status(400).json({ error: "company, query required" });
  const id = await addTarget(chat_id || CHAT_FALLBACK || "", company, query);
  res.json({ ok: true, id });
});

app.get("/api/list", async (req, res) => {
  const { chat_id } = req.query;
  const rows = await listTargets(chat_id || CHAT_FALLBACK || "");
  res.json({ ok: true, rows });
});

app.post("/api/off", async (req, res) => {
  const { id, chat_id } = req.body || {};
  if (!id) return res.status(400).json({ error: "id required" });
  await deactivateTarget(chat_id || CHAT_FALLBACK || "", id);
  res.json({ ok: true });
});

// --- Telegram webhook (prod) hoặc polling (local)
if (PUBLIC_URL) {
  const path = WEBHOOK_PATH || "/telegram/webhook";
  app.use(path, bot.webhookCallback(path));
  bot.telegram.setWebhook(`${PUBLIC_URL}${path}`).then(() => {
    console.log("Telegram webhook set:", `${PUBLIC_URL}${path}`);
  });
} else {
  // local polling
  bot.launch().then(() => console.log("Telegram bot polling started"));
}

// --- start server
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`HTTP server on :${PORT} | cron "${CHECK_CRON}" TZ=${TZ}`);
  // tick ngay 1 lần khi khởi động
  tick();
});

// graceful
process.once("SIGINT", () => bot.stop("SIGINT"));
process.once("SIGTERM", () => bot.stop("SIGTERM"));
