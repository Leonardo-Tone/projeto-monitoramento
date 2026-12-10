import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { launchProfile } from './profiles.mjs';
import { readAcrossNavigation } from './purchase-navigation.mjs';
import { readPurchaseHtml } from './purchase-dom.mjs';
import { amazonOrigin, copyPix, createAmazonCheckoutParser, validateAmazonReview } from './amazon-checkout.mjs';
import { captureAmazonPix, installAmazonPixCopy, validateAmazonPix } from './amazon-pix-copy.mjs';
import { saveAmazonFailureHtml } from './amazon-diagnostics.mjs';
import { checkoutOrderReferences } from './account-verification.mjs';
import { continueAmazonShopping, gotoAmazonPage, isAmazonShoppingWall } from './amazon-navigation.mjs';
import { runAmazonPurchase } from './amazon-purchase.mjs';

const AMAZON_ORDER_ID_RE = /\b70\d-\d{7}-\d{7}\b/;
const CHECKOUT_PID_URL_RE = /\/checkout\/p\/(p-[\d-]+)/;
const CHECKOUT_PID_HTML_RE = /\/checkout\/p\/(p-\d{3}-\d{7}-\d{7})/;
const PRIME_INTERSTITIAL_RE = /CheckoutPrimeInterstitial|WLPAction_CheckoutInterstitialDecline|id=["']prime-decline-button["']/;
const THANK_YOU_URL_RE = /\/(?:checkout(?:\/p\/[^/]+)?\/thankyou|gp\/buy\/thankyou|cpe\/(?:executions|redirections))/i;

export class AmazonTransientPurchaseError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'AmazonTransientPurchaseError';
    this.code = code;
    this.transient = true;
    Object.assign(this, extra);
  }
}

export class AmazonFallbackEligibleError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'AmazonFallbackEligibleError';
    this.code = code;
    this.fallbackEligible = true;
  }
}

function cheerioLoader(projectRoot) {
  return createRequire(join(projectRoot, 'Amazon', 'amazon-monitor-core', 'package.json'))('cheerio').load;
}

function extractCsrf($) {
  return $('form#spc-form input[name="anti-csrftoken-a2z"]').val()
    || $('meta[name="anti-csrftoken-a2z"]').attr('content')
    || $('input[name="anti-csrftoken-a2z"]').val()
    || '';
}

function extractPid(url, html) {
  return (String(url ?? '').match(CHECKOUT_PID_URL_RE)
    || String(html ?? '').match(CHECKOUT_PID_HTML_RE)
    || [])[1] || null;
}

function formToParams($, form, submitterName = null) {
  const params = new URLSearchParams();
  form.find('input[name], select[name], textarea[name], button[name]').each((_, el) => {
    const node = $(el);
    const name = node.attr('name');
    if (!name) return;
    const tag = (el.tagName || '').toLowerCase();
    const type = (node.attr('type') || '').toLowerCase();
    if (submitterName && name === submitterName) {
      params.append(name, node.attr('value') || 'Enviar');
      return;
    }
    if (tag === 'button' || ['submit', 'button', 'image', 'reset', 'file'].includes(type)) return;
    if ((type === 'radio' || type === 'checkbox') && !node.is(':checked') && node.attr('checked') === undefined) return;
    params.append(name, node.val() ?? node.attr('value') ?? '');
  });
  return params;
}

function parsePanelsHtml($load, text) {
  const trimmed = String(text ?? '').trim();
  if (trimmed.startsWith('{')) {
    let json;
    try { json = JSON.parse(trimmed); } catch {
      throw new AmazonFallbackEligibleError('AJAX_SCHEMA_CHANGED', 'Resposta AJAX de pagamento da Amazon fora do formato esperado.');
    }
    const combined = (json.panels || []).map(p => `<div data-panel="${p.id ?? ''}">${p.content ?? ''}</div>`).join('');
    if (!combined) {
      throw new AmazonFallbackEligibleError('AJAX_SCHEMA_CHANGED', 'Resposta AJAX de pagamento da Amazon veio sem painéis.');
    }
    return { $: $load(combined), html: combined };
  }
  return { $: $load(trimmed), html: trimmed };
}

function ajaxHeaders(csrf) {
  return {
    'anti-csrftoken-a2z': csrf,
    'x-amz-checkout-type': 'spp',
    'x-amz-checkout-transition': 'ajax',
    'x-requested-with': 'XMLHttpRequest',
    accept: 'text/plain, */*; q=0.01',
  };
}

function findCheckoutOrderForm($) {
  const spc = $('form#spc-form[action*="place-order"]').first();
  if (!spc.length) return null;
  const action = spc.attr('action');
  const csrf = spc.find('input[name="anti-csrftoken-a2z"]').val() || extractCsrf($);
  const consistencyToken = spc.find('input[name="consistencyToken"]').val() || '';
  if (!action || !csrf) return null;
  return { action, csrf, consistencyToken };
}

function buildPaymentSelectionBody($, pform, { payment, cardLastFour }) {
  const radios = pform.find('input[name="ppw-instrumentRowSelection"]').toArray();
  let chosen = null;
  let matchingBox = null;
  for (const el of radios) {
    const val = String($(el).attr('value') ?? '');
    const params = new URLSearchParams(val);
    const method = params.get('paymentMethod') ?? '';
    if (params.get('isExpired') === 'true') continue;
    if (payment === 'pix') {
      if (/^Pix$/i.test(method) || /paymentMethod=Pix(&|$)/i.test(val)) {
        chosen = val;
        matchingBox = $(el).closest('.pmts-instrument-box');
        break;
      }
    } else if (/^CC$/i.test(method)) {
      const box = $(el).closest('.pmts-instrument-box');
      const boxText = (box.text() || $(el).closest('label').text() || '').replace(/\s+/g, ' ').trim();
      if (new RegExp(`terminando em\\s+${cardLastFour}\\b`, 'i').test(boxText)) {
        chosen = val;
        matchingBox = box;
        break;
      }
    }
  }
  if (!chosen) {
    throw new Error(payment === 'pix'
      ? 'Pix não disponível para este pedido na Amazon.'
      : `Cartão de crédito terminando em ${cardLastFour} não encontrado no checkout da Amazon.`);
  }
  const body = formToParams($, pform);
  body.set('ppw-instrumentRowSelection', chosen);
  if (payment === 'credit_card' && matchingBox?.length) {
    const instSelect = matchingBox.find('select[name*="installmentsSelection"]').first();
    if (instSelect.length && instSelect.attr('name')) {
      const options = instSelect.find('option').toArray();
      const cashOpt = options.find(opt => {
        const v = String($(opt).attr('value') ?? '');
        const txt = $(opt).text().replace(/\s+/g, ' ').trim();
        return v === '' || /^Pre[çc]o\s+[àa]\s+vista$/i.test(txt) || /^Em\s+1x\b.*sem juros/i.test(txt);
      });
      if (!cashOpt) {
        throw new Error('Opção Preço à vista não encontrada no seletor de parcelamento do cartão.');
      }
      body.set(instSelect.attr('name'), String($(cashOpt).attr('value') ?? ''));
    }
  }
  body.set('hasWorkingJavascript', '1');
  body.set('ppw-jsEnabled', 'true');
  body.set('ppw-widgetEvent:SetPaymentPlanSelectContinueEvent', '');
  body.set('isAsync', '1');
  body.set('isClientTimeBased', '1');
  body.set('pipelineType', 'Chewbacca');
  body.set('isBuyNow', '1');
  body.set('referrer', 'pay');
  return body;
}

function buildHotBuyNowParams({ asin, qty, csrf, offerId, sessionId }) {
  const p = new URLSearchParams();
  p.set('anti-csrftoken-a2z', csrf);
  p.set('items[0.base][asin]', asin);
  p.set('items[0.base][quantity]', String(qty));
  p.set('clientName', 'OffersX_OfferDisplay_DetailPage');
  p.set('ASIN', asin);
  if (offerId) {
    p.set('offerListingID', offerId);
    p.set('items[0.base][offerListingId]', offerId);
  }
  p.set('isMerchantExclusive', '0');
  p.set('isAddon', '0');
  p.set('viewID', 'glance');
  if (sessionId) {
    p.set('session-id', sessionId);
    p.set('rsid', sessionId);
  }
  p.set('ctaDeviceType', 'desktop');
  p.set('ctaPageType', 'detail');
  p.set('usePrimeHandler', '0');
  p.set('smokeTestEnabled', 'false');
  p.set('submit.buy-now', 'Enviar');
  p.set('pipelineType', 'Chewbacca');
  p.set('referrer', 'detail');
  p.set('isBuyNow', '1');
  p.set('isEligibilityLogicDisabled', '1');
  p.set('ref_', 'dp_start-bbf_1_glance_chw');
  p.set('quantity', String(qty));
  return p;
}

function pdpSellerMatches($, form, item) {
  const merchantInput = String(form.find('input#merchantID, input[name="merchantID"]').first().val() ?? '').trim();
  const tabularMerchant = $('#tabular-buybox [tabular-attribute-name="Vendido por"] .tabular-buybox-text, #merchant-info, #sellerProfileTriggerId').first();
  const sellerHref = tabularMerchant.find('a[href*="seller="]').first().attr('href')
    || (tabularMerchant.is('a[href*="seller="]') ? tabularMerchant.attr('href') : '')
    || '';
  let linkSellerId = '';
  if (sellerHref) {
    try {
      linkSellerId = new URL(sellerHref, amazonOrigin).searchParams.get('seller') ?? '';
    } catch {
      linkSellerId = '';
    }
  }
  const merchantText = tabularMerchant.text().replace(/\s+/g, ' ').trim().toLowerCase();
  if (!merchantInput && !linkSellerId && !merchantText) return true;

  if (item.sellerId === 'AMAZON_DIRECT') {
    if (linkSellerId) return false;
    if (merchantText) return /amazon\.com\.br/i.test(merchantText);
    return /amazon/i.test(merchantInput) || merchantInput === 'A1ZZFT5FULY4LN';
  }
  if (item.sellerId) {
    const actualId = linkSellerId || merchantInput;
    if (actualId && actualId !== item.sellerId) return false;
    if (item.seller && merchantText && !merchantText.includes(String(item.seller).replace(/\s+/g, ' ').trim().toLowerCase())) {
      return false;
    }
  }
  return true;
}

function extractPdpBuyNowForm($, item) {
  const form = $('form#addToCart').first();
  if (!form.length) return null;
  if (!pdpSellerMatches($, form, item)) return null;
  const buyBtn = form.find('input[name="submit.buy-now"], #buy-now-button').first();
  if (!buyBtn.length) return null;
  const params = formToParams($, form, buyBtn.attr('name') === 'submit.buy-now' ? 'submit.buy-now' : null);
  if (!params.has('submit.buy-now')) params.append('submit.buy-now', 'Enviar');
  const offerListing = params.get('offerListingID') || params.get('items[0.base][offerListingId]');
  if (!offerListing) return null;
  params.set('quantity', String(item.quantity));
  if (params.has('items[0.base][quantity]')) params.set('items[0.base][quantity]', String(item.quantity));
  return {
    params,
    csrf: params.get('anti-csrftoken-a2z') || extractCsrf($),
    offerId: offerListing,
  };
}

function createPageHttpClient(page) {
  return async ({ url, method = 'GET', headers = {}, body = null, timeoutMs = 12000 }) => {
    const targetUrl = new URL(url, amazonOrigin);
    if (targetUrl.origin !== amazonOrigin) {
      throw new Error('Origem Amazon inválida.');
    }
    return page.evaluate(async ({ targetHref, method, headers, body, timeoutMs }) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const res = await fetch(targetHref, {
          method,
          credentials: 'include',
          cache: 'no-store',
          redirect: 'follow',
          signal: ctrl.signal,
          headers,
          ...(body != null ? { body } : {}),
        });
        const html = await res.text();
        return { status: res.status, url: res.url || targetHref, html };
      } catch (err) {
        if (err && err.name === 'AbortError') {
          return { timedOut: true, url: targetHref, status: 0, html: '' };
        }
        throw err;
      } finally {
        clearTimeout(timer);
      }
    }, { targetHref: targetUrl.href, method, headers, body, timeoutMs });
  };
}

export async function runAmazonHybridPurchase({
  order,
  settings,
  projectRoot,
  dataDirectory,
  signal,
  stage,
  warmSession = null,
  launcher = launchProfile,
  fallbackRunner = runAmazonPurchase,
  reviewOnly = false,
  headlessMode = process.env.VIGIA_AMAZON_TESTE_HEADLESS,
  httpClient = null,
  preOpenedCheckout = null,
  attempt = 1,
  hotHammer = 3,
  hotWindowMs = 1500,
  hotGapMs = 150,
  hotTimeoutMs = 5000,
}) {
  const stopAtReview = headlessMode === '1';
  const parser = createAmazonCheckoutParser(projectRoot);
  const $load = cheerioLoader(projectRoot);
  const item = order.items[0];
  const rules = settings.amazon.purchase;
  const isCard = order.payment === 'credit_card';
  const reviewRules = { ...rules, paymentMethod: order.payment };
  const validPayment = order.payment === 'pix' || (isCard && /^\d{4}$/.test(rules?.cardLastFour ?? ''));
  if (order.items.length !== 1 || !/^[A-Z0-9]{10}$/.test(item?.itemId ?? '') ||
      !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 100 || !validPayment) {
    throw new Error('Tentativa de compra Amazon inválida.');
  }

  let checkpoint = 'Preparando sessão rápida da Amazon.';
  let leasedBrowser = null;
  let page = null;
  let sessionHandle = null;
  let finalizationStarted = false;
  let checkoutOpened = false;
  let purchaseCompleted = false;
  let pageNavigated = false;
  const snapshots = new Map();

  const setStage = async (status, message, details) => {
    checkpoint = message;
    await stage(status, message, details);
  };

  try {
    if (warmSession) {
      sessionHandle = await warmSession.acquirePage({ signal });
      page = sessionHandle.page;
    } else if (!httpClient) {
      ({ browser: leasedBrowser } = await launcher({
        projectRoot, dataDirectory, store: 'amazon', purpose: 'purchase', headless: headlessMode !== '0',
      }));
      page = await leasedBrowser.newPage();
      await page.evaluateOnNewDocument?.(installAmazonPixCopy, amazonOrigin);
      await gotoAmazonPage(page, `${amazonOrigin}/`, { timeout: 20000, signal, readHtml: readPurchaseHtml });
    }

    const transport = httpClient ?? createPageHttpClient(page);

    const request = async (url, { method = 'GET', headers = {}, body = null, timeoutMs = 12000, allowErrorStatus = false } = {}) => {
      signal?.throwIfAborted();
      let res;
      try {
        res = await transport({ url, method, headers, body, timeoutMs });
      } catch (error) {
        if (error?.name === 'AbortError' || /abort|timed? ?out/i.test(error?.message ?? '')) {
          throw new AmazonTransientPurchaseError('NETWORK_TIMEOUT', 'Tempo limite na comunicação com a Amazon.');
        }
        throw error;
      }
      if (res?.timedOut) {
        throw new AmazonTransientPurchaseError('NETWORK_TIMEOUT', 'A Amazon demorou demais para responder.');
      }
      const resUrl = String(res?.url ?? url);
      const html = String(res?.html ?? '');
      if (page) snapshots.set(page, { html, url: resUrl, status: res.status });
      if (/\/ap\/(?:signin|cvf)|account-verification/i.test(resUrl)) {
        throw Object.assign(new Error('A Amazon exige login ou verificação no perfil Compra.'), { code: 'SESSION_REQUIRED' });
      }
      if (res.status === 503) {
        throw new AmazonTransientPurchaseError('HTTP_503', 'A Amazon retornou HTTP 503.', { status: 503 });
      }
      if (isAmazonShoppingWall(resUrl, html)) {
        if (page) {
          await gotoAmazonPage(page, new URL(resUrl, amazonOrigin).href, { timeout: 15000, signal, readHtml: readPurchaseHtml });
          const retried = await transport({ url, method, headers, body, timeoutMs });
          if (!isAmazonShoppingWall(retried.url, retried.html)) return retried;
        }
        throw Object.assign(new Error('A Amazon exibiu verificação “Continuar comprando” e exige intervenção manual.'), { code: 'CAPTCHA' });
      }
      if (/\/errors\/validateCaptcha/i.test(resUrl) || /<title[^>]*>\s*robot check|id=["']captchacharacters["']|\/errors\/validateCaptcha/i.test(html)) {
        throw Object.assign(new Error('A Amazon pediu CAPTCHA no perfil Compra.'), { code: 'CAPTCHA' });
      }
      if (!allowErrorStatus && res.status >= 400) {
        throw new Error(`A Amazon retornou HTTP ${res.status}.`);
      }
      return { status: res.status, url: resUrl, html };
    };

    const readSessionId = async () => {
      if (sessionHandle?.page) {
        return sessionHandle.page.evaluate(() => {
          const m = document.cookie.match(/(?:^|; )session-id=([^;]*)/);
          return m ? decodeURIComponent(m[1]) : '';
        }).catch(() => '');
      }
      if (page?.evaluate) {
        return page.evaluate(() => {
          const m = document.cookie.match(/(?:^|; )session-id=([^;]*)/);
          return m ? decodeURIComponent(m[1]) : '';
        }).catch(() => '');
      }
      return '';
    };

    let cachedCsrf = null;
    const ensureCsrf = async (force = false) => {
      if (sessionHandle?.getCsrfToken) {
        return sessionHandle.getCsrfToken({ force, signal, fallbackAsin: item.itemId });
      }
      if (!force && cachedCsrf) return cachedCsrf;
      const pdp = await request(`/dp/${item.itemId}?th=1&psc=1&_=${Date.now()}`);
      const tok = extractCsrf($load(pdp.html));
      if (!tok) throw new Error('Não foi possível obter o token CSRF da Amazon.');
      cachedCsrf = tok;
      return tok;
    };

    const isCheckoutOpenedHtml = (url, html) => {
      const pid = extractPid(url, html);
      if (!pid) return null;
      const $ = $load(html);
      if (PRIME_INTERSTITIAL_RE.test(html) || findCheckoutOrderForm($) || $('form.pmts-select-payment-instrument-form').length > 0) {
        return { pid, $, html, url };
      }
      return null;
    };

    const hammerBuyNow = async paramsBody => {
      const deadline = Date.now() + hotWindowMs;
      for (let hit = 0; hit < hotHammer; hit++) {
        signal?.throwIfAborted();
        let res;
        try {
          res = await request('/checkout/entry/buynow', {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: paramsBody,
            timeoutMs: hotTimeoutMs,
            allowErrorStatus: true,
          });
        } catch (err) {
          if (err instanceof AmazonTransientPurchaseError && err.code === 'NETWORK_TIMEOUT') {
            if (Date.now() >= deadline || hit + 1 >= hotHammer) break;
            await delay(hotGapMs, undefined, { signal });
            continue;
          }
          throw err;
        }
        if (res.status === 400 || res.status === 403) return { tokenInvalid: true };
        const opened = isCheckoutOpenedHtml(res.url, res.html);
        if (opened) return opened;
        if (Date.now() >= deadline || hit + 1 >= hotHammer) break;
        await delay(hotGapMs, undefined, { signal });
      }
      return null;
    };

    // Estágio 1: Buy Now direto com offerId + HOT_HAMMER (ou reutiliza checkout já aberto pelo modo Prioridade)
    const sid = await readSessionId();
    let token = '';
    let opened = null;
    if (preOpenedCheckout?.pid && preOpenedCheckout?.html) {
      await setStage('CHECKOUT', 'Validando checkout aberto pelo modo Prioridade.');
      const $pre = $load(preOpenedCheckout.html);
      const preUrl = String(preOpenedCheckout.url || '');
      if (page) snapshots.set(page, { html: preOpenedCheckout.html, url: preUrl, status: 200 });
      opened = { pid: preOpenedCheckout.pid, $: $pre, html: preOpenedCheckout.html, url: preUrl };
      token = extractCsrf($pre) || await ensureCsrf(false).catch(() => '');
    } else {
      await setStage('CHECKOUT', 'Abrindo checkout rápido da Amazon.');
      token = await ensureCsrf(false);
      let buyParams = buildHotBuyNowParams({
        asin: item.itemId,
        qty: item.quantity,
        csrf: token,
        offerId: item.offerId ?? null,
        sessionId: sid,
      });
      opened = await hammerBuyNow(buyParams.toString());

      // Se o token caiu (400/403), não tinha offerId, ou na tentativa 1/3/6/9, faz 1 leitura da PDP filtrada
      const shouldProbePdp = Boolean(opened?.tokenInvalid) || !item.offerId || attempt === 1 || attempt % 3 === 0;
      if ((!opened || opened.tokenInvalid) && shouldProbePdp) {
        const prevToken = token;
        const wasTokenInvalid = Boolean(opened?.tokenInvalid);
        if (wasTokenInvalid) {
          sessionHandle?.dropCsrfToken?.();
          cachedCsrf = null;
        }
        const merchantParam = item.sellerId === 'AMAZON_DIRECT' ? 'm=A1ZZFT5FULY4LN&' : '';
        const pdp = await request(`/dp/${item.itemId}?${merchantParam}th=1&psc=1&_=${Date.now()}`);
        const $pdp = $load(pdp.html);
        const pdpForm = extractPdpBuyNowForm($pdp, item);
        const freshToken = pdpForm?.csrf || extractCsrf($pdp);
        if (freshToken) {
          token = freshToken;
          cachedCsrf = freshToken;
          await sessionHandle?.setCsrfToken?.(freshToken);
        }
        if (item.offerId && freshToken && (wasTokenInvalid || freshToken !== prevToken)) {
          buyParams = buildHotBuyNowParams({
            asin: item.itemId,
            qty: item.quantity,
            csrf: freshToken,
            offerId: item.offerId,
            sessionId: sid,
          });
          opened = await hammerBuyNow(buyParams.toString());
        }
        if ((!opened || opened.tokenInvalid) && pdpForm?.params) {
          opened = await hammerBuyNow(pdpForm.params.toString());
        }
      }
    }

    if (!opened || opened.tokenInvalid) {
      throw new AmazonTransientPurchaseError('OUT_OF_STOCK', 'Produto sem estoque disponível no Buy Now da Amazon.');
    }

    checkoutOpened = true;
    let { pid, html: currentHtml, url: currentUrl } = opened;
    let currentCsrf = extractCsrf(opened.$) || token;

    // Estágio 2: Bypass HTTP do Prime Interstitial
    const declinedPids = new Set();
    const declinePrimeHttp = async htmlText => {
      if (!PRIME_INTERSTITIAL_RE.test(htmlText)) return htmlText;
      if (declinedPids.has(pid)) {
        throw new Error('A oferta do Prime voltou mesmo após recusa no checkout.');
      }
      declinedPids.add(pid);
      await setStage('CHECKOUT', 'Recusando oferta Prime no checkout rápido da Amazon.');
      const cleanPid = pid.replace(/^p-/, '');
      await request(
        `/hp/wlp/pipeline/signups?actionFlowId=WLPAction_CheckoutInterstitialDecline&locationId=UPDP&purchaseId=${encodeURIComponent(cleanPid)}&subscriptionPlanID=None&session-id=${encodeURIComponent(sid)}`,
        { headers: { accept: '*/*' }, allowErrorStatus: true }
      );
      const declined = await request(
        `/checkout/p/${pid}/prime/handler?action=decline&locationId=UPDP&referrer=pip&pipelineType=Chewbacca&CLTCXEnabled=1&delayEnabled=1`
      );
      currentUrl = declined.url;
      currentHtml = declined.html;
      currentCsrf = extractCsrf($load(currentHtml)) || currentCsrf;
      return currentHtml;
    };

    currentHtml = await declinePrimeHttp(currentHtml);

    // Estágio 3: Seleção Determinística de Pagamento via AJAX
    const satisfiesTargetPayment = review => isCard
      ? review.cardLastFour === rules.cardLastFour && review.installmentsOk === true
      : review.pix === true;

    let currentReview = parser.review(currentHtml);
    if (currentReview.deliveryBlocker) {
      throw new AmazonTransientPurchaseError('NO_DELIVERY_OPTION', currentReview.deliveryBlocker);
    }
    let orderForm = findCheckoutOrderForm($load(currentHtml));

    if (!satisfiesTargetPayment(currentReview) || !orderForm) {
      await setStage('CHECKOUT', isCard
        ? 'Selecionando cartão configurado no checkout rápido da Amazon.'
        : 'Selecionando Pix no checkout rápido da Amazon.');

      const loadPayForm = async () => {
        const payRes = await request(
          `/checkout/p/${pid}/pay?pipelineType=Chewbacca&isBuyNow=1&referrer=spc&ref_=chk_spc_chg_payselect&_=${Date.now()}`,
          { headers: ajaxHeaders(currentCsrf) }
        );
        if (PRIME_INTERSTITIAL_RE.test(payRes.html)) {
          await declinePrimeHttp(payRes.html);
          return loadPayForm();
        }
        const { $ } = parsePanelsHtml($load, payRes.html);
        const pform = $('form.pmts-select-payment-instrument-form').first();
        if (!pform.length) {
          throw new AmazonFallbackEligibleError('AJAX_SCHEMA_CHANGED', 'Formulário de pagamento AJAX não encontrado.');
        }
        return { $, pform };
      };

      let { $, pform } = await loadPayForm();
      let selectedOk = false;
      for (let round = 1; round <= 4; round++) {
        const body = buildPaymentSelectionBody($, pform, {
          payment: order.payment,
          cardLastFour: rules.cardLastFour,
        });
        const contRes = await request(`/checkout/p/${pid}/pay/continue?referrer=pay`, {
          method: 'POST',
          headers: {
            ...ajaxHeaders(currentCsrf),
            'x-amzn-tiertwo': 'yes',
            'content-type': 'application/x-www-form-urlencoded; charset=UTF-8;',
          },
          body: body.toString(),
        });
        if (PRIME_INTERSTITIAL_RE.test(contRes.html)) {
          currentHtml = await declinePrimeHttp(contRes.html);
          currentReview = parser.review(currentHtml);
          if (currentReview.deliveryBlocker) {
            throw new AmazonTransientPurchaseError('NO_DELIVERY_OPTION', currentReview.deliveryBlocker);
          }
          orderForm = findCheckoutOrderForm($load(currentHtml));
          if (satisfiesTargetPayment(currentReview) && orderForm) {
            selectedOk = true;
            break;
          }
          ({ $, pform } = await loadPayForm());
          continue;
        }
        const parsedCont = parsePanelsHtml($load, contRes.html);
        currentHtml = parsedCont.html;
        currentReview = parser.review(currentHtml);
        if (currentReview.deliveryBlocker) {
          throw new AmazonTransientPurchaseError('NO_DELIVERY_OPTION', currentReview.deliveryBlocker);
        }
        orderForm = findCheckoutOrderForm(parsedCont.$);
        if (satisfiesTargetPayment(currentReview) && orderForm) {
          selectedOk = true;
          break;
        }
        const nextForm = parsedCont.$('form.pmts-select-payment-instrument-form').first();
        if (!nextForm.length) break;
        $ = parsedCont.$;
        pform = nextForm;
      }
      if (!selectedOk || !orderForm) {
        throw new AmazonFallbackEligibleError('AJAX_SCHEMA_CHANGED', 'Não foi possível confirmar o método de pagamento via AJAX.');
      }
    }

    // Estágio 4: Barreira Contábil Inviolável Vigia
    const economics = validateAmazonReview(currentReview, item, reviewRules);
    const resolvedItem = {
      ...item,
      unitCents: Number.isSafeInteger(item.unitCents) ? item.unitCents : Math.round(economics.subtotalCents / item.quantity),
      seller: item.seller || currentReview.seller || 'Amazon.com.br',
    };
    if (stopAtReview) {
      const msg = isCard
        ? 'Teste headless concluído: revisão rápida com cartão validada. Pedido não confirmado.'
        : 'Teste headless concluído: revisão rápida Pix validada. Pedido não confirmado.';
      await setStage('CHECKOUT', msg);
      throw new Error(msg);
    }
    if (reviewOnly) {
      return { ...economics, reviewOnly: true };
    }

    // Estágio 5: FINALIZING Idempotente + POST place-order
    finalizationStarted = true;
    await setStage(
      'FINALIZING',
      isCard ? 'Confirmando o pedido com cartão da Amazon uma única vez.' : 'Confirmando o pedido Pix da Amazon uma única vez.',
      { ...economics, items: [resolvedItem] }
    );

    const placeBody = new URLSearchParams({ 'anti-csrftoken-a2z': orderForm.csrf });
    if (orderForm.consistencyToken) placeBody.set('consistencyToken', orderForm.consistencyToken);
    placeBody.set('hasWorkingJavascript', '1');
    placeBody.set('placeYourOrder1', '1');

    const placeUrl = new URL(orderForm.action, amazonOrigin);
    if (!placeUrl.searchParams.has('isBuyNow')) placeUrl.searchParams.set('isBuyNow', '1');

    const placeRes = await request(placeUrl.href, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: placeBody.toString(),
    });

    if (isCard) {
      let thankYou = parser.thankYou(placeRes.html, placeRes.url);
      if (thankYou.error) {
        throw new Error('A Amazon informou erro ou recusa no pagamento com cartão.');
      }
      let finalUrl = placeRes.url;
      if (!thankYou.ready && page && THANK_YOU_URL_RE.test(placeRes.url)) {
        pageNavigated = true;
        await gotoAmazonPage(page, placeRes.url, { timeout: 20000, signal, readHtml: readPurchaseHtml });
        const deadline = Date.now() + 25000;
        while (Date.now() < deadline) {
          signal?.throwIfAborted();
          const liveHtml = await readAcrossNavigation(page, () => readPurchaseHtml(page), { signal });
          thankYou = parser.thankYou(liveHtml, page.url());
          if (thankYou.error) throw new Error('A Amazon informou erro ou recusa no pagamento com cartão.');
          if (thankYou.ready) {
            finalUrl = page.url();
            break;
          }
          await delay(200, undefined, { signal });
        }
      }
      if (!thankYou.ready) {
        throw new Error('A Amazon não confirmou a conclusão do pedido com cartão.');
      }
      purchaseCompleted = true;
      const pidRef = pid.replace(/^p-/, '');
      const urlRefs = checkoutOrderReferences({ store: 'amazon', urls: [finalUrl, placeRes.url, currentUrl].filter(Boolean) });
      const refs = [...new Set([...urlRefs, ...(thankYou.orderIds ?? []), ...(/^\d{3}-\d{7}-\d{7}$/.test(pidRef) ? [pidRef] : [])])];
      return {
        ...economics,
        items: [resolvedItem],
        payment: 'credit_card',
        paid: true,
        orderReferences: refs,
      };
    }

    // Pix: abre URL gerada para capturar & validar o código EMV Copia e Cola
    let pix;
    let finalPixUrl = placeRes.url;
    if (page) {
      pageNavigated = true;
      await gotoAmazonPage(page, placeRes.url, { timeout: 20000, signal, readHtml: readPurchaseHtml });
      const deadline = Date.now() + 25000;
      while (Date.now() < deadline) {
        signal?.throwIfAborted();
        const liveHtml = await readAcrossNavigation(page, () => readPurchaseHtml(page), { signal });
        const payment = parser.pix(liveHtml);
        if (payment.ready) {
          if (payment.totalCents !== economics.totalCents) {
            throw new Error('O valor exibido no Pix diverge da revisão da Amazon.');
          }
          const button = await page.$(copyPix);
          if (button) {
            try {
              const code = await captureAmazonPix(page, button, { signal });
              if (code) {
                pix = validateAmazonPix(code, economics.totalCents, payment.totalCents);
                finalPixUrl = page.url();
                break;
              }
            } finally {
              await button.dispose?.().catch(() => {});
            }
          }
        }
        await delay(200, undefined, { signal });
      }
    }
    if (!pix) {
      throw new Error('A Amazon não entregou um Pix Copia e Cola verificável após confirmar o pedido.');
    }
    purchaseCompleted = true;
    const pidRef = pid.replace(/^p-/, '');
    const urlRefs = checkoutOrderReferences({ store: 'amazon', urls: [finalPixUrl, placeRes.url, currentUrl].filter(Boolean) });
    return {
      ...pix,
      ...economics,
      items: [resolvedItem],
      payment: 'pix',
      paid: false,
      orderReferences: [...new Set([...urlRefs, ...(/^\d{3}-\d{7}-\d{7}$/.test(pidRef) ? [pidRef] : [])])],
    };
  } catch (error) {
    if (!finalizationStarted && error instanceof AmazonFallbackEligibleError && typeof fallbackRunner === 'function') {
      await setStage('CHECKOUT', 'Checkout rápido mudou de formato; alternando para fallback visual Puppeteer.');
      return fallbackRunner({
        order, settings, projectRoot, dataDirectory, signal, stage, launcher, reviewOnly, headlessMode,
      });
    }
    error.purchaseStep = checkpoint;
    try {
      if (page && dataDirectory) {
        error.diagnosticFile = await saveAmazonFailureHtml({
          dataDirectory, projectRoot, page, popup: null, snapshots, checkpoint, preferSnapshot: !pageNavigated,
        });
      }
    } catch {
      error.diagnosticWarning = 'Não foi possível salvar a captura HTML da Amazon.';
    }
    throw error;
  } finally {
    if (checkoutOpened && !purchaseCompleted && warmSession?.scheduleSurgicalCartCleanup) {
      warmSession.scheduleSurgicalCartCleanup(item.itemId);
    }
    if (leasedBrowser) {
      await leasedBrowser.close().catch(() => {});
    }
  }
}

export {
  buildHotBuyNowParams,
  extractCsrf,
  extractPid,
  extractPdpBuyNowForm,
  findCheckoutOrderForm,
  createPageHttpClient,
  PRIME_INTERSTITIAL_RE,
};
