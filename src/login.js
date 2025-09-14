// src/login.js
import "dotenv/config";
import { chromium } from "playwright";

const {
  ITANDI_LOGIN_URL = "https://itandi-accounts.com/login/",
  ITANDI_USER,
  ITANDI_PASS,
  STORAGE_STATE = "./storageState.json",
} = process.env;

if (!ITANDI_USER || !ITANDI_PASS) {
  console.error("Thiếu ITANDI_USER/ITANDI_PASS trong .env");
  process.exit(1);
}

const CANDIDATE_LOGIN_PATHS = [
  "/", // vào trang chủ rồi bấm "ログイン"
  "/users/sign_in", // thường gặp (Devise)
  "/login", // fallback phổ biến
];

const SEL = {
  loginButton:
    'text=ログイン, :text("ログイン"), a[href*="login"], a[href*="sign_in"]',
  email: 'input[id="email"]',
  pass: 'input[id="password"]',
  submit:
    'button[type="submit"], button:has-text("ログイン"), input[type="submit"]',
  logout: 'text=ログアウト, :text("ログアウト"), a[href*="logout"]',
  avatar: 'img[alt*="avatar"], .avatar, [data-test="avatar"]',
};

function now() {
  return new Date().toLocaleTimeString();
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0 Safari/537.36",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(45000);

  // helper: điều hướng tới trang có form login
  async function navigateToLogin() {
    for (const p of CANDIDATE_LOGIN_PATHS) {
      const url = new URL(p, ITANDI_LOGIN_URL).toString();
      console.log(`[${now()}] goto ${url}`);
      await page.goto(url, { waitUntil: "domcontentloaded" }).catch(() => {});
      // nếu trang chủ, thử bấm nút “ログイン”
      const hasLoginBtn = await page
        .locator(SEL.loginButton)
        .first()
        .isVisible()
        .catch(() => false);
      if (hasLoginBtn) {
        await page
          .locator(SEL.loginButton)
          .first()
          .click()
          .catch(() => {});
        // nếu click làm mở trang login thì sẽ có input
      }
      const hasEmail = await page
        .locator(SEL.email)
        .first()
        .isVisible()
        .catch(() => false);
      const hasPass = await page
        .locator(SEL.pass)
        .first()
        .isVisible()
        .catch(() => false);
      if (hasEmail && hasPass) return true;
    }
    return false;
  }

  // 1) tìm tới form login
  const ok = await navigateToLogin();
  if (!ok) {
    console.error(
      "Không tìm thấy form login. Cần chỉnh selector SEL.email/SEL.pass/SEL.loginButton."
    );
    await browser.close();
    process.exit(1);
  }

  // 2) điền tài khoản
  console.log(`[${now()}] Điền tài khoản…`);
  await page.fill(SEL.email, ITANDI_USER);
  await page.fill(SEL.pass, ITANDI_PASS);

  // Một số site yêu cầu tick captcha/checkbox → tự xử lý thêm ở đây nếu có
  // await page.check('input[name="agree"]').catch(()=>{});

  // 3) bấm submit và đợi "đã đăng nhập"
  console.log(`[${now()}] Submit…`);
  // KHÔNG dùng waitForNavigation cứng — thay vào đó đợi 1 trong 3 tín hiệu: URL đổi, có nút Logout, hoặc có avatar
  await Promise.race([
    (async () => {
      await page.click(SEL.submit);
    })(),
    // fallback: Enter
    (async () => {
      await page.keyboard.press("Enter").catch(() => {});
    })(),
  ]);

  // đợi tín hiệu sau submit (SPA/XHR friendly)
  const loginSucceeded = await Promise.race([
    page
      .waitForURL(
        (url) => /rent_rooms|dashboard|mypage|home/.test(url.pathname),
        { timeout: 20000 }
      )
      .then(() => true)
      .catch(() => false),
    page
      .locator(SEL.logout)
      .waitFor({ timeout: 20000 })
      .then(() => true)
      .catch(() => false),
    page
      .locator(SEL.avatar)
      .waitFor({ timeout: 20000 })
      .then(() => true)
      .catch(() => false),
  ]);

  if (!loginSucceeded) {
    // thử refresh và kiểm tra lại
    await page.waitForLoadState("networkidle").catch(() => {});
    const stillLoginPage = await page
      .locator(SEL.email)
      .isVisible()
      .catch(() => false);
    if (stillLoginPage) {
      console.error(
        "Đăng nhập thất bại hoặc site yêu cầu bước bổ sung (OTP/CAPTCHA)."
      );
      await browser.close();
      process.exit(1);
    }
  }

  // 4) lưu session state
  await context.storageState({ path: STORAGE_STATE });
  console.log(`[${now()}] ✅ Đăng nhập OK. Saved -> ${STORAGE_STATE}`);

  await browser.close();
})();
