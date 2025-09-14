// src/itandiApi.js
import "dotenv/config";
import axios from "axios";
import { chromium } from "playwright";

const { STORAGE_STATE = "./storageState.json", CHECK_TIMEOUT_MS = 45000 } =
  process.env;

/**
 * Lấy session Cookie + CSRF token từ trang gốc (đã login bằng storageState).
 * Trả về { cookieHeader, csrfToken } để dùng cho axios.
 */
export async function getSessionHeaders() {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ storageState: STORAGE_STATE });
  const page = await context.newPage();

  // vào trang root để chắc chắn set cookie + có meta csrf
  await page.goto("https://itandibb.com/", {
    waitUntil: "domcontentloaded",
    timeout: +CHECK_TIMEOUT_MS,
  });

  // CSRF token thường ở <meta name="csrf-token" content="...">
  const csrfToken = await page
    .locator('meta[name="csrf-token"]')
    .getAttribute("content")
    .catch(() => null);

  // gom cookie cho domain .itandibb.com và api.itandibb.com
  const cookies = await context.cookies([
    "https://itandibb.com/",
    "https://api.itandibb.com/",
  ]);
  const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join("; ");

  await context.close();
  await browser.close();
  return { cookieHeader, csrfToken };
}

/**
 * Gọi API buildings search.
 * @param {number[]} companyIds - Mảng management_company_id (ví dụ [21619])
 * @param {object} opts - Tuỳ chọn filter thêm (page/limit/sort…)
 */
export async function searchBuildingsByCompany(companyIds, opts = {}) {
  const { cookieHeader, csrfToken } = await getSessionHeaders();

  const payload = {
    aggregation: {
      bucket_size: 5,
      field: "building_id",
      next_bucket_existance_check: true,
    },
    filter: { "management_company_id:in": companyIds },
    page: { limit: 20, page: 1 },
    sort: [{ last_status_opened_at: "desc" }],
    ...opts, // cho phép override page/limit/sort/filter nếu muốn
  };

  const res = await axios.post(
    "https://api.itandibb.com/api/internal/v4/rent_room_buildings/search",
    payload,
    {
      timeout: +CHECK_TIMEOUT_MS,
      headers: {
        accept: "application/json, text/plain, */*",
        "content-type": "application/json",
        origin: "https://itandibb.com",
        referer: "https://itandibb.com/",
        "user-agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
        "x-csrf-token": csrfToken || "",
        cookie: cookieHeader,
      },
      // Nếu server yêu cầu CORS theo Origin/Referer là itandibb.com thì hai header trên là đủ khi chạy server-side
      validateStatus: (s) => s < 500, // để đọc lỗi 401/403
    }
  );

  if (res.status === 401 || res.status === 419 || res.status === 403) {
    throw new Error(
      `Unauthorized/CSRF lỗi: HTTP ${res.status}. Hãy chạy lại login hoặc lấy CSRF mới.`
    );
  }
  return res.data; // dữ liệu JSON từ API
}

/**
 * Tiện ích: rút gọn list kết quả về {buildingId, title, address, link, lastOpenedAt}
 * Tùy schema thực tế của API (mở DevTools → Response để map đúng field).
 */
export function mapBuildings(apiJson) {
  const rows = Array.isArray(apiJson?.data)
    ? apiJson.data
    : apiJson?.results || [];
  return rows.map((r) => ({
    buildingId: r.building_id ?? r.id ?? null,
    title: r.building_name ?? r.title ?? "",
    address: r.address ?? r.full_address ?? "",
    lastOpenedAt: r.last_status_opened_at ?? null,
    // Nếu API có slug/path:
    link: r.path ? `https://itandibb.com${r.path}` : r.url || "",
  }));
}
