import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { MAX_AMAZON_PRIORITY_PRODUCTS } from './model.mjs';
import { amazonOrigin, cents, createAmazonCheckoutParser } from './amazon-checkout.mjs';
import { isAmazonShoppingWall } from './amazon-navigation.mjs';
import {
  buildHotBuyNowParams,
  extractCsrf,
  extractPid,
  extractPdpBuyNowForm,
  findCheckoutOrderForm,
  createPageHttpClient,
  PRIME_INTERSTITIAL_RE,
} from './amazon-fast-purchase.mjs';

export const DEFAULT_PRIORITY_INTERVAL_MS = 500;
export const DEFAULT_PRIORITY_BUYNOW_TIMEOUT_MS = 8000;
const DEFAULT_HTTP_503_BACKOFF_MS = 45_000;
const CAPTCHA_PATTERN = /<title[^>]*>\s*robot check|id=["']captchacharacters["']|\/errors\/validateCaptcha/i;
const SESSION_URL_PATTERN = /\/ap\/(?:signin|cvf)|account-verification/i;
const DELIVERY_UNAVAILABLE_PATTERN = /NoDeliveryOptionAvailableForLineItemMessage|n[aã]o est[aá] dispon[ií]vel no seu endere[cç]o|cannot be shipped to your selected delivery location/i;

function cheerioLoader(projectRoot) {
  return createRequire(join(projectRoot, 'Amazon', 'amazon-monitor-core', 'package.json'))('cheerio').load;
}

export function findEligibleAodOffer(product, amazonSettings) {
  const limitCents = Math.round(Number(product?.target) * 100);
  const qty = Number(product?.quantity) || 1;
  if (!Number.isSafeInteger(limitCents) || limitCents <= 0) return null;
  const onlyAmazon = Boolean(amazonSettings?.onlyAmazon);
  const offers = (product?.amazonOffers ?? []).filter(o =>
    o?.offerId &&
    (!onlyAmazon || o.categoria === 'AMAZON_DIRETA') &&
    Number.isSafeInteger(o.precoNormalCentavos) &&
    o.precoNormalCentavos > 0 &&
    o.precoNormalCentavos <= limitCents &&
    (o.minQty == null || qty >= o.minQty) &&
    (o.maxQty == null || qty <= o.maxQty)
  );
  offers.sort((a, b) => a.precoNormalCentavos - b.precoNormalCentavos);
  return offers[0] ?? null;
}

export function extractPdpPriceCents($) {
  const selectors = [
    '#corePrice_feature_div .a-offscreen',
    '#corePriceDisplay_desktop_feature_div .a-offscreen',
    '.apexPriceToPay .a-offscreen',
    '#priceblock_ourprice',
    '#priceblock_dealprice',
  ];
  for (const sel of selectors) {
    const raw = $(sel).first().text();
    if (raw && raw.trim()) {
      const parsed = cents(raw);
      if (parsed !== null) return parsed;
    }
  }
  return null;
}

export function extractEligibleAodAjaxOffer($, { onlyAmazon, limitCents }) {
  const blocks = $('#aod-pinned-offer, #aod-offer').toArray();
  const eligible = [];
  for (const el of blocks) {
    const block = $(el);
    const offerId = block.find('input[name="items[0.base][offerListingId]"]').first().attr('value');
    if (!offerId) continue;
    const soldBy = block.find('[id="aod-offer-soldBy"]').first();
    const sellerText = (soldBy.find('a[href*="seller="]').first().text() ||
      soldBy.find('.a-col-right > span').first().text() ||
      soldBy.find('.a-col-right').first().text() ||
      soldBy.text() || '').replace(/\s+/g, ' ').trim();
    const isAmazon = /^amazon\.com\.br$/i.test(sellerText) || /vendido por\s*amazon\.com\.br/i.test(sellerText);
    if (onlyAmazon && !isAmazon) continue;
    const priceRaw = block.find('#aod-price-0 .a-offscreen, .a-price .a-offscreen').first().text();
    const priceCents = cents(priceRaw);
    if (!Number.isSafeInteger(priceCents) || priceCents <= 0 || priceCents > limitCents) continue;
    eligible.push({
      offerId,
      precoNormalCentavos: priceCents,
      vendedor: isAmazon ? 'Amazon.com.br' : (sellerText || 'Amazon'),
      sellerId: isAmazon ? 'AMAZON_DIRECT' : 'ANY',
      enviadoPor: isAmazon ? 'Amazon.com.br' : 'Amazon',
    });
  }
  eligible.sort((a, b) => a.precoNormalCentavos - b.precoNormalCentavos);
  return eligible[0] ?? null;
}

/**
 * Polls up to `MAX_AMAZON_PRIORITY_PRODUCTS` flagged Amazon products directly via
 * `POST /checkout/entry/buynow`, bypassing AOD cache lag and handing opened checkouts
 * straight to `PurchaseManager` without re-posting Buy Now.
 */
export class AmazonPriorityWatcher {
  constructor({
    projectRoot,
    warmSession = null,
    getSettings,
    getProducts,
    getOrders = () => [],
    isAmazonRunning,
    isPurchaseBusy,
    isPurchaseProfileOpen,
    isMonitorPaused = () => false,
    onCheckoutOpened,
    onCaptcha = null,
    onProbe = null,
    httpClient = null,
    enabled = true,
    intervalMs = DEFAULT_PRIORITY_INTERVAL_MS,
    buyNowTimeoutMs = DEFAULT_PRIORITY_BUYNOW_TIMEOUT_MS,
    pdpRefreshEvery = 15,
    http503BackoffMs = DEFAULT_HTTP_503_BACKOFF_MS,
    sleep = null,
    random = Math.random,
  }) {
    Object.assign(this, {
      projectRoot,
      warmSession,
      getSettings,
      getProducts,
      getOrders,
      isAmazonRunning,
      isPurchaseBusy,
      isPurchaseProfileOpen,
      isMonitorPaused,
      onCheckoutOpened,
      onCaptcha,
      onProbe,
      httpClient,
      enabled,
      intervalMs,
      buyNowTimeoutMs,
      pdpRefreshEvery,
      http503BackoffMs,
      sleep,
      random,
    });
    this._parser = null;
    this._$load = null;
    this.probesByAsin = new Map();
    this.lastProbeByAsin = new Map();
    this.recentProbes = [];
    this.ineligibleBuyBoxByAsin = new Map();
    this.controller = null;
    this.loopPromise = null;
    this.cursor = 0;
    this.fallbackCsrf = '';
  }

  state() {
    return {
      running: Boolean(this.loopPromise),
      activeAsins: this.eligiblePriorityProducts().map(p => p.code),
      byAsin: Object.fromEntries(this.lastProbeByAsin),
      recent: this.recentProbes.slice(-20),
    };
  }

  getParser() {
    if (!this._parser) this._parser = createAmazonCheckoutParser(this.projectRoot);
    return this._parser;
  }

  getCheerio() {
    if (!this._$load) this._$load = cheerioLoader(this.projectRoot);
    return this._$load;
  }

  eligiblePriorityProducts() {
    const orders = (this.getOrders?.() ?? []).filter(o => !['CANCELLED', 'CLOSED'].includes(o.status));
    const blockedProductIds = new Set(orders.flatMap(o => (o.items ?? []).map(i => i.productId)));
    const blockedAsins = new Set(
      orders.filter(o => o.store === 'amazon').flatMap(o => (o.items ?? []).map(i => i.itemId))
    );
    return (this.getProducts?.() ?? [])
      .filter(p =>
        p?.store === 'amazon' &&
        p.priority === true &&
        p.auto === true &&
        /^[A-Z0-9]{10}$/.test(p.code ?? '') &&
        Number.isFinite(p.target) &&
        p.target > 0 &&
        !blockedProductIds.has(p.id) &&
        !blockedAsins.has(p.code)
      )
      .slice(0, MAX_AMAZON_PRIORITY_PRODUCTS);
  }

  shouldRun() {
    if (!this.enabled) return false;
    if (!this.isAmazonRunning?.()) return false;
    if (!this.getSettings?.()?.amazon?.purchase?.enabled) return false;
    if (this.isPurchaseProfileOpen?.()) return false;
    return this.eligiblePriorityProducts().length > 0;
  }

  sync() {
    if (!this.shouldRun()) {
      this.controller?.abort();
      return;
    }
    if (this.loopPromise) return;
    const ctrl = new AbortController();
    this.controller = ctrl;
    this.loopPromise = this.loop(ctrl.signal).catch(() => {}).finally(() => {
      if (this.controller === ctrl) this.controller = null;
      this.loopPromise = null;
    });
  }

  async stop() {
    this.controller?.abort();
    if (this.loopPromise) {
      await this.loopPromise.catch(() => {});
    }
  }

  async waitMs(ms, signal) {
    if (signal?.aborted || ms <= 0) return;
    if (typeof this.sleep === 'function') {
      await this.sleep(ms, signal);
      return;
    }
    await delay(ms, undefined, { signal }).catch(() => {});
  }

  jitteredDelayMs() {
    const base = Math.max(400, Number(this.intervalMs) || DEFAULT_PRIORITY_INTERVAL_MS);
    const factor = 0.85 + (this.random() * 0.3);
    return Math.round(base * factor);
  }

  async loop(signal) {
    while (!signal.aborted && this.shouldRun()) {
      if (this.isPurchaseBusy?.() || this.isMonitorPaused?.() || this.isPurchaseProfileOpen?.()) {
        await this.waitMs(500, signal);
        continue;
      }
      const list = this.eligiblePriorityProducts();
      if (!list.length) break;
      const product = list[this.cursor++ % list.length];
      let outcome = 'out_of_stock';
      const startedAt = Date.now();
      let probeMeta = null;
      try {
        const res = await this.probeOnce(product, { signal });
        outcome = res?.outcome ?? 'out_of_stock';
        probeMeta = {
          asin: product.code,
          productId: product.id,
          at: new Date().toISOString(),
          outcome,
          method: res?.method ?? null,
          httpStatus: res?.httpStatus ?? null,
          responseUrl: res?.responseUrl ?? null,
          htmlBytes: res?.htmlBytes ?? null,
          durationMs: Date.now() - startedAt,
          count: this.probesByAsin.get(product.code) ?? 0,
        };
      } catch (err) {
        if (signal.aborted || err?.name === 'AbortError') break;
        if (err?.code === 'CAPTCHA') outcome = 'captcha';
        else if (err?.code === 'SESSION_REQUIRED') outcome = 'session_required';
        else outcome = 'error';
        probeMeta = {
          asin: product.code,
          productId: product.id,
          at: new Date().toISOString(),
          outcome,
          method: null,
          httpStatus: null,
          responseUrl: null,
          htmlBytes: null,
          durationMs: Date.now() - startedAt,
          count: this.probesByAsin.get(product.code) ?? 0,
          error: err?.message ?? String(err),
        };
      }
      if (probeMeta) {
        this.lastProbeByAsin.set(product.code, probeMeta);
        this.recentProbes.push(probeMeta);
        if (this.recentProbes.length > 50) this.recentProbes.splice(0, this.recentProbes.length - 50);
        try { this.onProbe?.(probeMeta); } catch {}
      }
      if (signal.aborted) break;
      if (outcome === 'http_503') {
        await this.waitMs(this.http503BackoffMs, signal);
      } else if (outcome === 'captcha') {
        void Promise.resolve(this.onCaptcha?.(product)).catch(() => {});
        await this.waitMs(10_000, signal);
      } else if (outcome === 'session_required') {
        await this.waitMs(15_000, signal);
      } else {
        await this.waitMs(this.jitteredDelayMs(), signal);
      }
    }
  }

  async probeOnce(product, { signal } = {}) {
    signal?.throwIfAborted?.();
    const settings = this.getSettings?.() ?? {};
    const $load = this.getCheerio();
    const parser = this.getParser();
    const asin = product.code;
    const quantity = Number.isInteger(product.quantity) && product.quantity > 0 ? product.quantity : 1;
    const limitCents = Math.round(Number(product.target) * 100);
    const onlyAmazon = Boolean(settings.amazon?.onlyAmazon);

    const sessionHandle = this.warmSession ? await this.warmSession.acquirePage({ signal }) : null;
    const transport = this.httpClient ?? (sessionHandle?.page ? createPageHttpClient(sessionHandle.page) : null);
    if (!transport) return { outcome: 'no_transport' };

    const readSessionId = async () => {
      if (!sessionHandle?.page?.evaluate) return '';
      return sessionHandle.page.evaluate(() => {
        const m = document.cookie.match(/(?:^|; )session-id=([^;]*)/);
        return m ? decodeURIComponent(m[1]) : '';
      }).catch(() => '');
    };

    const classifyResponse = (res) => {
      const resUrl = String(res?.url ?? '');
      const html = String(res?.html ?? '');
      if (SESSION_URL_PATTERN.test(resUrl)) return 'session_required';
      if (res?.status === 503) return 'http_503';
      if (isAmazonShoppingWall(resUrl, html) || /\/errors\/validateCaptcha/i.test(resUrl) || CAPTCHA_PATTERN.test(html)) {
        return 'captcha';
      }
      return null;
    };

    const sendBuyNow = async (body) => {
      let res;
      try {
        res = await transport({
          url: '/checkout/entry/buynow',
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body,
          timeoutMs: this.buyNowTimeoutMs,
        });
      } catch (err) {
        if (err?.name === 'AbortError' || /abort|timed? ?out/i.test(err?.message ?? '')) {
          return { outcome: 'timeout', method: 'buynow', httpStatus: null, responseUrl: null, htmlBytes: 0 };
        }
        throw err;
      }
      if (res?.timedOut) return { outcome: 'timeout', method: 'buynow', httpStatus: null, responseUrl: null, htmlBytes: 0 };
      const html = String(res.html ?? '');
      const resUrl = String(res.url ?? '');
      const meta = { method: 'buynow', httpStatus: res?.status ?? null, responseUrl: resUrl, htmlBytes: html.length };
      const problem = classifyResponse(res);
      if (problem) return { outcome: problem, ...meta };
      if (res.status === 400 || res.status === 403) {
        sessionHandle?.dropCsrfToken?.();
        this.fallbackCsrf = '';
        return { outcome: 'token_invalid', ...meta };
      }
      const pid = extractPid(resUrl, html);
      if (pid) {
        const $ = $load(html);
        if (PRIME_INTERSTITIAL_RE.test(html) || findCheckoutOrderForm($) || $('form.pmts-select-payment-instrument-form').length > 0) {
          return { outcome: 'checkout_opened', opened: { pid, html, url: resUrl, $ }, ...meta };
        }
      }
      if (DELIVERY_UNAVAILABLE_PATTERN.test(html)) {
        return { outcome: 'delivery_unavailable', ...meta };
      }
      return { outcome: 'out_of_stock', ...meta };
    };

    const probeCount = (this.probesByAsin.get(asin) ?? 0) + 1;
    this.probesByAsin.set(asin, probeCount);

    const knownEligibleOffer = findEligibleAodOffer(product, settings.amazon);
    const hasIneligibleAodOffers = !knownEligibleOffer &&
      Array.isArray(product.amazonOffers) &&
      product.amazonOffers.length > 0 &&
      product.eligible === false;
    const mustProbePdpFirst = !knownEligibleOffer && (
      this.ineligibleBuyBoxByAsin.get(asin) === true ||
      hasIneligibleAodOffers ||
      (this.pdpRefreshEvery > 0 && probeCount % this.pdpRefreshEvery === 0)
    );

    const sid = await readSessionId();
    let buyResult;
    let activeOffer = knownEligibleOffer;

    const getWarmCsrf = async () => {
      if (sessionHandle?.getCsrfToken) {
        return sessionHandle.getCsrfToken({ force: false, signal, fallbackAsin: asin });
      }
      if (this.fallbackCsrf) return this.fallbackCsrf;
      const pdpRes = await transport({ url: `/dp/${asin}?_=${Date.now()}`, method: 'GET', timeoutMs: 10000 });
      const problem = classifyResponse(pdpRes);
      if (problem) return { problem };
      const tok = extractCsrf($load(String(pdpRes.html ?? '')));
      if (tok) this.fallbackCsrf = tok;
      return tok;
    };

    const probeViaPdp = this.pdpRefreshEvery > 0 && probeCount % this.pdpRefreshEvery === 0;
    const useFastAodProbe = mustProbePdpFirst && !probeViaPdp && (probeCount % 3 !== 2);

    if (useFastAodProbe) {
      let aodRes;
      try {
        aodRes = await transport({
          url: `/gp/product/ajax/ref=dp_aod_ALL_mbc?asin=${asin}&pc=dp&experienceId=aodAjaxMain&_=${Date.now()}`,
          method: 'GET',
          headers: { 'x-requested-with': 'XMLHttpRequest', accept: 'text/html,*/*' },
          timeoutMs: 6000,
        });
      } catch (err) {
        if (err?.name === 'AbortError' || /abort|timed? ?out/i.test(err?.message ?? '')) {
          return { outcome: 'timeout', method: 'aod', httpStatus: null, responseUrl: null, htmlBytes: 0 };
        }
        throw err;
      }
      if (aodRes?.timedOut) return { outcome: 'timeout', method: 'aod', httpStatus: null, responseUrl: null, htmlBytes: 0 };
      const aodMeta = { method: 'aod', httpStatus: aodRes?.status ?? null, responseUrl: String(aodRes?.url ?? ''), htmlBytes: String(aodRes?.html ?? '').length };
      const problem = classifyResponse(aodRes);
      if (problem) return { outcome: problem, ...aodMeta };
      const $aod = $load(String(aodRes.html ?? ''));
      const aodOffer = extractEligibleAodAjaxOffer($aod, { onlyAmazon, limitCents });
      if (!aodOffer) {
        return { outcome: 'out_of_stock', ...aodMeta };
      }
      activeOffer = aodOffer;
      const token = await getWarmCsrf();
      if (token && typeof token === 'object' && token.problem) return { outcome: token.problem, ...aodMeta };
      const buyParams = buildHotBuyNowParams({
        asin,
        qty: quantity,
        csrf: token || '',
        offerId: aodOffer.offerId,
        sessionId: sid,
      });
      buyResult = await sendBuyNow(buyParams.toString());
    } else if (mustProbePdpFirst) {
      let pdpRes;
      try {
        pdpRes = await transport({
          url: `/dp/${asin}?${onlyAmazon ? 'm=A1ZZFT5FULY4LN&' : ''}th=1&psc=1&_=${Date.now()}`,
          method: 'GET',
          timeoutMs: 10000,
        });
      } catch (err) {
        if (err?.name === 'AbortError' || /abort|timed? ?out/i.test(err?.message ?? '')) {
          return { outcome: 'timeout', method: 'pdp', httpStatus: null, responseUrl: null, htmlBytes: 0 };
        }
        throw err;
      }
      if (pdpRes?.timedOut) return { outcome: 'timeout', method: 'pdp', httpStatus: null, responseUrl: null, htmlBytes: 0 };
      const pdpMeta = { method: 'pdp', httpStatus: pdpRes?.status ?? null, responseUrl: String(pdpRes?.url ?? ''), htmlBytes: String(pdpRes?.html ?? '').length };
      const problem = classifyResponse(pdpRes);
      if (problem) return { outcome: problem, ...pdpMeta };
      const $pdp = $load(String(pdpRes.html ?? ''));
      const freshTok = extractCsrf($pdp);
      if (freshTok) {
        this.fallbackCsrf = freshTok;
        await sessionHandle?.setCsrfToken?.(freshTok);
      }
      const hasBuyBtn = $pdp('form#addToCart').first().find('input[name="submit.buy-now"], #buy-now-button').length > 0;
      if (!hasBuyBtn) {
        if (!hasIneligibleAodOffers) this.ineligibleBuyBoxByAsin.set(asin, false);
        return { outcome: 'out_of_stock', ...pdpMeta };
      }
      const pdpForm = extractPdpBuyNowForm($pdp, { quantity, sellerId: onlyAmazon ? 'AMAZON_DIRECT' : null });
      const pdpPriceCents = extractPdpPriceCents($pdp);
      if (!pdpForm || (pdpPriceCents !== null && pdpPriceCents > limitCents)) {
        this.ineligibleBuyBoxByAsin.set(asin, true);
        return { outcome: 'ineligible_buybox', ...pdpMeta };
      }
      this.ineligibleBuyBoxByAsin.set(asin, false);
      buyResult = await sendBuyNow(pdpForm.params.toString());
    } else {
      const token = await getWarmCsrf();
      if (token && typeof token === 'object' && token.problem) return { outcome: token.problem };
      const buyParams = buildHotBuyNowParams({
        asin,
        qty: quantity,
        csrf: token || '',
        offerId: activeOffer?.offerId ?? null,
        sessionId: sid,
      });
      buyResult = await sendBuyNow(buyParams.toString());
    }

    if (buyResult.outcome !== 'checkout_opened') {
      return buyResult;
    }

    let opened = buyResult.opened;
    if (PRIME_INTERSTITIAL_RE.test(opened.html)) {
      const cleanPid = opened.pid.replace(/^p-/, '');
      try {
        await transport({
          url: `/hp/wlp/pipeline/signups?actionFlowId=WLPAction_CheckoutInterstitialDecline&locationId=UPDP&purchaseId=${encodeURIComponent(cleanPid)}&subscriptionPlanID=None&session-id=${encodeURIComponent(sid)}`,
          method: 'GET',
          headers: { accept: '*/*' },
          timeoutMs: 10000,
        });
        const declined = await transport({
          url: `/checkout/p/${opened.pid}/prime/handler?action=decline&locationId=UPDP&referrer=pip&pipelineType=Chewbacca&CLTCXEnabled=1&delayEnabled=1`,
          method: 'GET',
          timeoutMs: 10000,
        });
        const problem = classifyResponse(declined);
        if (problem) {
          this.warmSession?.scheduleSurgicalCartCleanup?.(asin);
          return { outcome: problem };
        }
        const declinedHtml = String(declined.html ?? '');
        if (PRIME_INTERSTITIAL_RE.test(declinedHtml)) {
          this.warmSession?.scheduleSurgicalCartCleanup?.(asin);
          return { outcome: 'out_of_stock' };
        }
        opened = { pid: opened.pid, html: declinedHtml, url: String(declined.url ?? opened.url) };
      } catch {
        this.warmSession?.scheduleSurgicalCartCleanup?.(asin);
        return { outcome: 'out_of_stock' };
      }
    }

    const buyMeta = {
      method: buyResult.method ?? 'buynow',
      httpStatus: buyResult.httpStatus ?? null,
      responseUrl: buyResult.responseUrl ?? null,
      htmlBytes: buyResult.htmlBytes ?? null,
    };

    const review = parser.review(opened.html);
    if (review.deliveryBlocker) {
      this.warmSession?.scheduleSurgicalCartCleanup?.(asin);
      return { outcome: 'delivery_unavailable', ...buyMeta };
    }
    if (review.lineCount === 1) {
      const wrongSeller = onlyAmazon && review.seller && !/^amazon\.com\.br$/i.test(review.seller);
      const overLimit = Number.isSafeInteger(review.subtotalCents) && review.subtotalCents > limitCents * quantity;
      if (wrongSeller || overLimit) {
        this.ineligibleBuyBoxByAsin.set(asin, true);
        this.warmSession?.scheduleSurgicalCartCleanup?.(asin);
        return { outcome: 'ineligible_buybox', ...buyMeta };
      }
    }

    if (this.isPurchaseBusy?.()) {
      this.warmSession?.scheduleSurgicalCartCleanup?.(asin);
      return { outcome: 'busy', ...buyMeta };
    }

    const derivedUnitCents = Number.isSafeInteger(review.subtotalCents) && review.subtotalCents > 0 && review.subtotalCents % quantity === 0
      ? review.subtotalCents / quantity
      : (activeOffer?.precoNormalCentavos ?? null);

    const priorityItem = {
      productId: product.id,
      itemId: asin,
      name: product.title || product.name || asin,
      offerId: activeOffer?.offerId ?? null,
      sellerId: onlyAmazon ? 'AMAZON_DIRECT' : (activeOffer?.sellerId ?? review.sellerId ?? 'ANY'),
      seller: onlyAmazon ? 'Amazon.com.br' : (review.seller || activeOffer?.vendedor || 'Amazon'),
      shippedBy: onlyAmazon ? 'Amazon.com.br' : (activeOffer?.enviadoPor || 'Amazon'),
      quantity,
      requestedQuantity: quantity,
      limitCents,
      unitCents: derivedUnitCents,
    };

    await this.onCheckoutOpened?.({
      product,
      item: priorityItem,
      preOpenedCheckout: { pid: opened.pid, html: opened.html, url: opened.url },
    });

    return { outcome: 'handoff', item: priorityItem, ...buyMeta };
  }
}
