// phone-preview.mjs — interactive & scriptable Pixel 11 Pro browser preview.
// Mirrors the Pixel 11 Pro display (6.3", 1280×2856 px @ 480 dpi → DPR 3):
//   • default (Chrome with bars): 427 × 836 CSS px
//   • --fullscreen:               427 × 952 CSS px
//   • --landscape:                swaps width and height
//   • --url=<url>:                override target URL (default: http://localhost:<PORT>/ or PREVIEW_URL)
//   • --headless:                 run headless with SwiftShader (auto-enabled by --screenshot)
//   • --screenshot=<path>:        save PNG after the globe loads, print JSON summary, and exit
//
//   npm run phone:pixel11
//   npm run phone:pixel11 -- --landscape
//   npm run phone:pixel11 -- --headless --screenshot=pixel11.png
import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { chromium } from 'playwright-core';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const opt = (name) => {
  const prefix = `--${name}=`;
  const hit = args.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
};

const fullscreen = flag('fullscreen');
const landscape = flag('landscape');
const screenshotArg = opt('screenshot');
const headless = flag('headless') || Boolean(screenshotArg);
const port = process.env.PORT || '5173';
const url = opt('url') || process.env.PREVIEW_URL || `http://localhost:${port}/`;

const baseW = 427;
const baseH = fullscreen ? 952 : 836;
const width = landscape ? baseH : baseW;
const height = landscape ? baseW : baseH;
const dpr = 3;

const contextOptions = {
  viewport: { width, height },
  deviceScaleFactor: dpr,
  isMobile: true,
  hasTouch: true,
  userAgent:
    'Mozilla/5.0 (Linux; Android 17; Pixel 11 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Mobile Safari/537.36',
};

const launchOptions = headless
  ? {
      channel: 'chrome',
      headless: true,
      args: [
        '--enable-unsafe-swiftshader',
        '--no-sandbox',
        '--use-gl=angle',
        '--enable-gpu',
        '--disable-dev-shm-usage',
      ],
    }
  : {
      channel: 'chrome',
      headless: false,
      args: [`--window-size=${width + 24},${height + 110}`],
    };

let browser;

async function runHeadless() {
  const pageErrors = [];
  const consoleErrors = [];
  const screenshotPath = screenshotArg ? resolve(screenshotArg) : null;
  let fatal = null;

  try {
    browser = await chromium.launch(launchOptions);
    const ctx = await browser.newContext(contextOptions);
    const page = await ctx.newPage();

    page.on('pageerror', (e) => pageErrors.push(String(e).slice(0, 240)));
    page.on('console', (m) => {
      if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 240));
    });

    await page.goto(url, { waitUntil: 'load', timeout: 30000 });
    try {
      await page.waitForFunction(
        () => window.__orbital?.feedSettled && window.__orbital.catalog.length > 500,
        null,
        { timeout: 45000 },
      );
    } catch {
      // Fallback: still capture whatever rendered if feedSettled takes longer.
    }
    await sleep(1200);

    if (screenshotPath) {
      await mkdir(dirname(screenshotPath), { recursive: true });
      await page.screenshot({ path: screenshotPath });
    }
  } catch (e) {
    fatal = String(e).slice(0, 400);
  } finally {
    if (browser) await browser.close().catch(() => {});
  }

  const summary = {
    url,
    viewport: { width, height },
    dpr,
    screenshot: screenshotPath,
    pageErrors,
    consoleErrors: consoleErrors.slice(0, 8),
    ...(fatal ? { fatal } : {}),
  };
  console.log(JSON.stringify(summary, null, 2));
  process.exit(fatal || pageErrors.length ? 1 : 0);
}

async function runInteractive() {
  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    if (browser) await browser.close().catch(() => {});
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  browser = await chromium.launch(launchOptions);
  browser.on('disconnected', () => {
    if (!closing) process.exit(0);
  });

  const ctx = await browser.newContext(contextOptions);
  const page = await ctx.newPage();
  page.on('close', () => {
    void shutdown();
  });

  await page.goto(url, { waitUntil: 'load', timeout: 30000 }).catch((e) => {
    console.error(`Navigation warning: ${e.message}`);
  });

  const mode = [landscape ? 'landscape' : 'portrait', fullscreen ? 'fullscreen' : 'chrome-bars'].join(', ');
  console.log(
    `Pixel 11 Pro preview running (${mode}) — ${width}×${height} CSS px @ ${dpr}× DPR (${width * dpr}×${height * dpr} px) → ${url}`,
  );
  console.log('Close the browser window or press Ctrl+C to exit.');
}

if (headless) {
  await runHeadless();
} else {
  await runInteractive();
}
