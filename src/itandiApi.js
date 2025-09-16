// itandiApi.js
import "dotenv/config";
import axios from "axios";
import { chromium } from "playwright";

const {
  ITANDI_LOGIN_URL = "https://itandibb.com/",
  ITANDI_USER,
  ITANDI_PASS,
  STORAGE_STATE = "./storageState.json",
  CHECK_TIMEOUT_MS = 45000,
} = process.env;

// ====== selectors login (đã test flow trên itandi-accounts) ======
const SEL = {
  loginButton:
    'text=ログイン, :text("ログイン"), a[href*="login"], a[href*="sign_in"]',
  email: 'input[type="email"], input[name*="email"], input[name*="login"]',
  pass: 'input[type="password"], input[name*="password"]',
  submit:
    'button[type="submit"], button:has-text("ログイン"), input[type="submit"]',
};

// ====== cache session headers trong RAM để giảm mở browser ======
let _cached = { cookieHeader: null, csrfToken: null, ts: 0 };
const SESSION_TTL_MS = 10 * 60 * 1000; // 10 phút

function isFresh() {
  return (
    Date.now() - _cached.ts < SESSION_TTL_MS &&
    _cached.cookieHeader &&
    _cached.csrfToken
  );
}

// Đăng nhập headless & lưu STORAGE_STATE
async function performLogin() {
  if (!ITANDI_USER || !ITANDI_PASS) {
    throw new Error("Thiếu ITANDI_USER/ITANDI_PASS trong .env để auto-login.");
  }
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();

  // vào trang gốc, tìm/nảy sang trang login
  await page
    .goto(ITANDI_LOGIN_URL, {
      waitUntil: "domcontentloaded",
      timeout: +CHECK_TIMEOUT_MS,
    })
    .catch(() => {});
  const hasBtn = await page
    .locator(SEL.loginButton)
    .first()
    .isVisible()
    .catch(() => false);
  if (hasBtn) {
    await page
      .locator(SEL.loginButton)
      .first()
      .click()
      .catch(() => {});
  }
  // thử một số path phổ biến
  if (
    !(await page
      .locator(SEL.email)
      .first()
      .isVisible()
      .catch(() => false))
  ) {
    await page
      .goto(new URL("/users/sign_in", ITANDI_LOGIN_URL).toString(), {
        waitUntil: "domcontentloaded",
      })
      .catch(() => {});
  }
  if (
    !(await page
      .locator(SEL.email)
      .first()
      .isVisible()
      .catch(() => false))
  ) {
    await page
      .goto(new URL("/login", ITANDI_LOGIN_URL).toString(), {
        waitUntil: "domcontentloaded",
      })
      .catch(() => {});
  }

  // điền và submit
  await page.fill(SEL.email, ITANDI_USER);
  await page.fill(SEL.pass, ITANDI_PASS);
  await page.click(SEL.submit).catch(async () => {
    await page.keyboard.press("Enter");
  });

  // chờ vào trang app (không cần đổi URL, chỉ cần có csrf meta)
  await page
    .waitForLoadState("domcontentloaded", { timeout: 20000 })
    .catch(() => {});
  await context.storageState({ path: STORAGE_STATE });
  await browser.close();
}

// Lấy cookie + CSRF từ session đã login
async function getSessionHeaders(force = false) {
  if (!force && isFresh()) return _cached;

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ storageState: STORAGE_STATE });
  const page = await context.newPage();
  await page.goto("https://itandibb.com/", {
    waitUntil: "domcontentloaded",
    timeout: +CHECK_TIMEOUT_MS,
  });

  const csrfToken = await page
    .locator('meta[name="csrf-token"]')
    .getAttribute("content")
    .catch(() => null);
  const cookies = await context.cookies([
    "https://itandibb.com/",
    "https://api.itandibb.com/",
  ]);
  const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join("; ");

  await context.close();
  await browser.close();

  _cached = { cookieHeader, csrfToken, ts: Date.now() };
  return _cached;
}

// Gọi API với auto-refresh 1 lần nếu cần
async function callItandiApi(path, payload, opts = {}) {
  // lần 1: dùng session hiện tại (lấy/cached)
  let { cookieHeader, csrfToken } = await getSessionHeaders();

  const doRequest = async () =>
    axios.post(`https://api.itandibb.com${path}`, payload, {
      timeout: +CHECK_TIMEOUT_MS,
      validateStatus: (s) => s < 500,
      headers: {
        accept: "application/json, text/plain, */*",
        "content-type": "application/json",
        origin: "https://itandibb.com",
        referer: "https://itandibb.com/",
        "x-csrf-token": csrfToken || "",
        cookie: cookieHeader,
        "user-agent": "Mozilla/5.0",
        ...(opts.headers || {}),
      },
    });

  let res = await doRequest();

  // nếu unauthorized/csrf → auto-login & retry 1 lần
  if ([401, 403, 419].includes(res.status)) {
    await performLogin();
    ({ cookieHeader, csrfToken } = await getSessionHeaders(true)); // force refresh
    res = await doRequest();
  }
  if (res.status >= 400) {
    throw new Error(
      `HTTP ${res.status}: ${res.data?.message || "request failed"}`
    );
  }
  return res.data;
}

// ====== PUBLIC APIS ======
export async function searchBuildingsByCompany(companyIds, opts = {}) {
  const payload = {
    aggregation: {
      bucket_size: 5,
      field: "building_id",
      next_bucket_existance_check: true,
    },
    filter: { "management_company_id:in": companyIds },
    page: { limit: 20, page: 1 },
    sort: [{ last_status_opened_at: "desc" }],
    ...opts,
  };
  return callItandiApi("/api/internal/v4/rent_room_buildings/search", payload);
}

export function mapBuildings(apiJson) {
  const rows = Array.isArray(apiJson?.data)
    ? apiJson.data
    : apiJson?.results || [];
  return rows.map((r) => ({
    buildingId: r.building_id ?? r.id ?? null,
    title: r.building_name ?? r.title ?? "",
    address: r.address ?? r.full_address ?? "",
    lastOpenedAt: r.last_status_opened_at ?? null,
    link: r.path ? `https://itandibb.com${r.path}` : r.url || "",
  }));
}
