import { launchProfile } from './profiles.mjs';
import { amazonOrigin } from './amazon-checkout.mjs';
import { gotoAmazonPage } from './amazon-navigation.mjs';
import { installAmazonPixCopy } from './amazon-pix-copy.mjs';

const DEFAULT_FALLBACK_ASIN = 'B0CMCQ6WMC';
const DEFAULT_CLEANUP_DELAY_MS = 180_000;
const DEFAULT_CSRF_TTL_MS = 25 * 60_000;

/**
 * Maintains a pre-warmed headless `purchase` profile context for Amazon,
 * caches the session-bound `anti-csrftoken-a2z` token, suspends cleanly when
 * manual login opens, and removes only Vigia-touched ASINs from the cart.
 */
export class AmazonWarmSession {
  constructor({
    projectRoot,
    dataDirectory,
    getSettings,
    getProducts,
    isAmazonRunning,
    isPurchaseProfileOpen,
    launcher = launchProfile,
    enabled = true,
    cartCleanupDelayMs = DEFAULT_CLEANUP_DELAY_MS,
    csrfTtlMs = DEFAULT_CSRF_TTL_MS,
  }) {
    Object.assign(this, {
      projectRoot,
      dataDirectory,
      getSettings,
      getProducts,
      isAmazonRunning,
      isPurchaseProfileOpen,
      launcher,
      enabled,
      cartCleanupDelayMs,
      csrfTtlMs,
    });
    this.browser = null;
    this.page = null;
    this.csrfCache = { token: null, sessionId: '', fetchedAt: 0 };
    this.dirtyAsins = new Set();
    this.cleanupTimer = null;
    this.opQueue = Promise.resolve();
    this.csrfPromise = null;
  }

  shouldBeWarm() {
    if (!this.enabled) return false;
    if (!this.isAmazonRunning?.()) return false;
    if (!this.getSettings?.()?.amazon?.purchase?.enabled) return false;
    const hasAutoAmazon = (this.getProducts?.() ?? []).some(p => p.store === 'amazon' && p.auto);
    if (!hasAutoAmazon) return false;
    if (this.isPurchaseProfileOpen?.()) return false;
    return true;
  }

  enqueue(fn) {
    const task = this.opQueue.then(fn);
    this.opQueue = task.catch(() => {});
    return task;
  }

  async sync() {
    return this.enqueue(async () => {
      if (this.shouldBeWarm()) {
        await this.ensureWarmInternal().catch(() => {});
      } else {
        await this.closeBrowserInternal();
      }
    });
  }

  async ensureWarmInternal({ signal } = {}) {
    signal?.throwIfAborted();
    if (this.isPurchaseProfileOpen?.()) {
      throw new Error('Encerre a preparação do perfil Compra antes de aquecer a sessão.');
    }
    if (this.browser && this.page && !this.page.isClosed?.()) {
      return this.page;
    }
    await this.closeBrowserInternal();
    const { browser } = await this.launcher({
      projectRoot: this.projectRoot,
      dataDirectory: this.dataDirectory,
      store: 'amazon',
      purpose: 'purchase',
      headless: true,
    });
    let page;
    try {
      page = await browser.newPage();
      await page.evaluateOnNewDocument?.(installAmazonPixCopy, amazonOrigin);
      await gotoAmazonPage(page, `${amazonOrigin}/`, { timeout: 20000, signal });
      browser.once?.('disconnected', () => {
        if (this.browser === browser) {
          this.browser = null;
          this.page = null;
          this.dropCsrfToken();
        }
      });
      this.browser = browser;
      this.page = page;
      await this.warmCsrfTokenInternal({ signal }).catch(() => {});
      return page;
    } catch (error) {
      await page?.close?.().catch(() => {});
      await browser?.close?.().catch(() => {});
      throw error;
    }
  }

  async readSessionId(page) {
    if (!page || page.isClosed?.()) return '';
    try {
      const sid = await page.evaluate(() => {
        const m = document.cookie.match(/(?:^|; )session-id=([^;]*)/);
        return m ? decodeURIComponent(m[1]) : '';
      });
      return String(sid ?? '');
    } catch {
      return '';
    }
  }

  async warmCsrfTokenInternal({ signal, fallbackAsin } = {}) {
    const page = this.page;
    if (!page || page.isClosed?.()) return null;
    const targetAsin = fallbackAsin ||
      (this.getProducts?.() ?? []).find(p => p.store === 'amazon' && /^[A-Z0-9]{10}$/.test(p.code))?.code ||
      DEFAULT_FALLBACK_ASIN;
    return this.fetchCsrfTokenOnPage(page, { force: false, signal, fallbackAsin: targetAsin });
  }

  async fetchCsrfTokenOnPage(page, { force = false, signal, fallbackAsin = DEFAULT_FALLBACK_ASIN } = {}) {
    signal?.throwIfAborted();
    const sid = await this.readSessionId(page);
    const fresh = this.csrfCache.token && this.csrfCache.sessionId === sid && (Date.now() - this.csrfCache.fetchedAt) < this.csrfTtlMs;
    if (!force && fresh) {
      return this.csrfCache.token;
    }
    if (this.csrfPromise && !force) return this.csrfPromise;
    const work = (async () => {
      const res = await page.evaluate(async ({ url }) => {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 12000);
        try {
          const response = await fetch(url, {
            credentials: 'include',
            cache: 'no-store',
            signal: ctrl.signal,
            headers: { Accept: 'text/html, */*' },
          });
          return { status: response.status, url: response.url, html: await response.text() };
        } finally {
          clearTimeout(timer);
        }
      }, { url: `/dp/${fallbackAsin}?_=${Date.now()}` });
      signal?.throwIfAborted();
      if (/\/ap\/signin/i.test(res.url ?? '')) {
        throw Object.assign(new Error('A Amazon exige login ou verificação no perfil Compra.'), { code: 'SESSION_REQUIRED' });
      }
      if (res.status === 503 || /validateCaptcha/i.test(res.url ?? '') || /\/errors\/validateCaptcha|captchacharacters/i.test(res.html ?? '')) {
        throw Object.assign(new Error('A Amazon pediu verificação de acesso no perfil Compra.'), { code: 'CAPTCHA' });
      }
      const token = (res.html?.match(/<meta[^>]+name=["']anti-csrftoken-a2z["'][^>]+content=["']([^"']+)["']/i)
        || res.html?.match(/<input[^>]+name=["']anti-csrftoken-a2z["'][^>]+value=["']([^"']+)["']/i)
        || [])[1] || '';
      if (!token) throw new Error('Não foi possível obter o token CSRF da Amazon.');
      const currentSid = await this.readSessionId(page);
      this.setCsrfToken(token, currentSid || sid);
      return token;
    })().finally(() => {
      if (this.csrfPromise === work) this.csrfPromise = null;
    });
    this.csrfPromise = work;
    return work;
  }

  setCsrfToken(token, sessionId = '') {
    if (!token) return;
    this.csrfCache = { token: String(token), sessionId: String(sessionId ?? ''), fetchedAt: Date.now() };
  }

  dropCsrfToken() {
    this.csrfCache = { token: null, sessionId: '', fetchedAt: 0 };
  }

  clearCleanupTimer() {
    if (this.cleanupTimer) {
      clearTimeout(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }

  async acquirePage({ signal } = {}) {
    this.clearCleanupTimer();
    const page = await this.enqueue(() => this.ensureWarmInternal({ signal }));
    return {
      page,
      getCsrfToken: (opts = {}) => this.fetchCsrfTokenOnPage(page, { signal, ...opts }),
      setCsrfToken: async (token) => {
        const sid = await this.readSessionId(page);
        this.setCsrfToken(token, sid);
      },
      dropCsrfToken: () => this.dropCsrfToken(),
      resetPage: async () => {
        await this.enqueue(() => this.closeBrowserInternal());
      },
    };
  }

  scheduleSurgicalCartCleanup(asin) {
    if (!/^[A-Z0-9]{10}$/.test(asin ?? '')) return;
    this.dirtyAsins.add(asin);
    this.clearCleanupTimer();
    this.cleanupTimer = setTimeout(() => {
      this.cleanupTimer = null;
      void this.runSurgicalCartCleanup().catch(() => {});
    }, this.cartCleanupDelayMs);
    this.cleanupTimer.unref?.();
  }

  async runSurgicalCartCleanup(explicitAsins = null) {
    const targets = new Set(explicitAsins ? explicitAsins : [...this.dirtyAsins]);
    if (!targets.size) return { removed: 0 };
    return this.enqueue(async () => {
      if (this.isPurchaseProfileOpen?.()) return { removed: 0 };
      const page = this.page && !this.page.isClosed?.() ? this.page : null;
      if (!page) return { removed: 0 };
      const asins = [...targets];
      const result = await page.evaluate(async ({ targetAsins }) => {
        const wanted = new Set(targetAsins);
        let removed = 0;
        for (let round = 0; round < 4; round++) {
          const res = await fetch(`/cart/ewc/compact?_=${Date.now()}`, {
            credentials: 'include',
            cache: 'no-store',
            headers: { 'x-requested-with': 'XMLHttpRequest', accept: 'text/html,*/*' },
          });
          if (!res.ok) break;
          const html = await res.text();
          const matches = [...html.matchAll(/<div\b[^>]*data-asin="([A-Z0-9]{10})"[^>]*>/gi)]
            .map(m => ({
              asin: m[1].toUpperCase(),
              id: (m[0].match(/data-itemid="([A-Za-z0-9-]+)"/i) || [])[1] || '',
              qty: (m[0].match(/data-quantity="(\d+)"/i) || [])[1] || '1',
            }))
            .filter(item => item.id && wanted.has(item.asin));
          if (!matches.length) break;
          const csrf = (html.match(/<meta[^>]+name=["']anti-csrftoken-a2z["'][^>]+content=["']([^"']+)["']/i)
            || html.match(/id=["']ewc-sp-csrf["'][^>]+content=["']([^"']+)["']/i)
            || [])[1];
          if (!csrf) break;
          for (const item of matches) {
            const body = new URLSearchParams({
              actionItemID: item.id,
              actionType: 'update-quantity',
              cartType: 'Retail',
              activeItems: `${item.id}|${item.qty}`,
              quantity: '0',
            });
            const upd = await fetch(`/cart/ewc/update?ref_=ewc_qty_update_undefined|${item.qty}|0`, {
              method: 'POST',
              credentials: 'include',
              body,
              headers: {
                'anti-csrftoken-a2z': csrf,
                'x-requested-with': 'XMLHttpRequest',
                'content-type': 'application/x-www-form-urlencoded',
                accept: 'application/json, text/javascript, */*; q=0.01',
              },
            }).catch(() => null);
            if (upd?.ok) removed++;
          }
        }
        return { removed };
      }, { targetAsins: asins });
      for (const asin of asins) this.dirtyAsins.delete(asin);
      return result;
    });
  }

  async closeBrowserInternal() {
    this.dropCsrfToken();
    const page = this.page;
    const browser = this.browser;
    this.page = null;
    this.browser = null;
    await page?.close?.().catch(() => {});
    await browser?.close?.().catch(() => {});
  }

  async suspend() {
    this.clearCleanupTimer();
    return this.enqueue(() => this.closeBrowserInternal());
  }

  async close() {
    this.clearCleanupTimer();
    this.dirtyAsins.clear();
    return this.enqueue(() => this.closeBrowserInternal());
  }
}
