import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { launchProfile, releaseProfile } from './profiles.mjs';
import { isAmazonShoppingWall } from './amazon-navigation.mjs';

export function isCaptchaError(error) {
  if (!error) return false;
  const code = String(error?.code ?? '');
  if (code === 'SESSION_REQUIRED') return false;
  if (code === 'CAPTCHA') return true;
  const msg = String(error?.message ?? error?.error ?? error ?? '');
  if (/não foi possível confirmar a sessão/i.test(msg)) return false;
  return /captcha|robot check|captchacharacters|validateCaptcha|desafio de acesso|valida[çc][aã]o contra rob[ôo]s|verifica[çc][aã]o de acesso no ml/i.test(msg);
}

export function isCaptchaPage(url = '', html = '') {
  const parsed = String(url ?? '');
  const body = String(html ?? '');
  return isAmazonShoppingWall(parsed, body) ||
    /captcha|challenge|account-verification|\/errors\/validateCaptcha/i.test(parsed) ||
    /<title[^>]*>[^<]*(?:captcha|robot check|verifica|challenge)/i.test(body) ||
    /id=["']captchacharacters["']/i.test(body) ||
    /<(?:iframe|div)\b[^>]*(?:g-recaptcha|h-captcha|src=["'][^"']*(?:recaptcha|hcaptcha))/i.test(body);
}

function focusWindowsPid(pid) {
  if (process.platform !== 'win32' || !Number.isInteger(pid) || pid <= 0) return Promise.resolve(false);
  const script = [
    '$sig = \'[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd); [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);\';',
    '$u = Add-Type -MemberDefinition $sig -Name WinFocus -Namespace Vigia -PassThru;',
    `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue;`,
    'if ($p -and $p.MainWindowHandle -ne [IntPtr]::Zero) {',
    '  $u::ShowWindowAsync($p.MainWindowHandle, 9) | Out-Null;',
    '  $u::SetForegroundWindow($p.MainWindowHandle) | Out-Null;',
    '} else {',
    '  $ws = New-Object -ComObject WScript.Shell;',
    `  $ws.AppActivate(${pid}) | Out-Null;`,
    '}',
  ].join(' ');
  return new Promise(resolve => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 2500, windowsHide: true }, err => resolve(!err));
  });
}

export async function revealCaptchaPage(page, browser = null) {
  let client, restored = false, focused = false;
  try {
    client = await page.target().createCDPSession();
    const { windowId } = await client.send('Browser.getWindowForTarget');
    if (windowId != null) {
      await client.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
      await client.send('Browser.setWindowBounds', { windowId, bounds: { left: 40, top: 40, width: 1100, height: 760 } });
      restored = true;
    }
  } catch {} finally {
    if (client) await client.detach().catch(() => {});
  }
  try { await page.bringToFront(); focused = true; } catch {}
  try { await page.evaluate(() => { window.focus(); }); } catch {}
  const pid = browser?.process?.()?.pid;
  if (pid) {
    const osFocused = await focusWindowsPid(pid).catch(() => false);
    if (osFocused) focused = true;
  }
  return { restored, focused };
}

export function isValidStoreResolvedUrl(rawUrl, store) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    const domainOk = store === 'amazon'
      ? host === 'amazon.com.br' || host.endsWith('.amazon.com.br')
      : host === 'mercadolivre.com.br' || host.endsWith('.mercadolivre.com.br');
    if (!domainOk) return false;
    if (/\/(?:ap|auth|login|identification)(?:\/|$)/i.test(parsed.pathname)) return false;
    return true;
  } catch {
    return false;
  }
}

export async function openProductCaptcha({
  projectRoot,
  dataDirectory,
  product,
  signal,
  launcher = launchProfile,
  releaser = () => releaseProfile(projectRoot, dataDirectory, product.store, 'monitor'),
  notify = async () => {},
  inspect = isCaptchaPage,
  bringToFront = revealCaptchaPage,
  pollIntervalMs = 1000,
  maxWaitMs = 10 * 60 * 1000,
  cookieFlushMs = 2000,
}) {
  if (signal?.aborted) return { resolved: false, hadChallenge: false, reason: 'aborted' };
  const sleepAbortable = ms => new Promise(resolve => {
    if (signal?.aborted || ms <= 0) return resolve();
    const finish = () => { clearTimeout(timer); signal?.removeEventListener('abort', finish); resolve(); };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener('abort', finish, { once: true });
  });

  // 1. Libera qualquer instância headless do perfil compartilhado de monitoramento
  await releaser().catch(() => {});
  if (signal?.aborted) return { resolved: false, hadChallenge: false, reason: 'aborted' };

  // 2. Abre o navegador headful (visível) no perfil da loja
  const { browser } = await launcher({
    projectRoot,
    dataDirectory,
    store: product.store,
    purpose: 'monitor',
    headless: false,
  });

  try {
    const existingPages = typeof browser.pages === 'function' ? await browser.pages().catch(() => []) : [];
    const page = existingPages.find(p => !p.isClosed?.()) ?? await browser.newPage();
    const targetUrl = product.url;

    // 3. Navega diretamente para o produto que gerou o captcha
    let navError = null;
    try {
      await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    } catch (err) {
      navError = err;
    }
    if (page.isClosed() || signal?.aborted) {
      return { resolved: false, hadChallenge: false, reason: 'aborted' };
    }

    // 4. Inspeciona a página ANTES de notificar o usuário
    const initialUrl = page.url();
    const initialHtml = await page.content().catch(() => '');
    const initialChallenge = inspect(initialUrl, initialHtml);

    if (!initialChallenge && (navError || /^chrome-error:|^about:blank$/i.test(initialUrl))) {
      return { resolved: false, hadChallenge: false, reason: 'navigation_error' };
    }

    if (!initialChallenge && isValidStoreResolvedUrl(initialUrl, product.store)) {
      await sleepAbortable(pollIntervalMs);
      if (page.isClosed() || signal?.aborted) {
        return { resolved: false, hadChallenge: false, reason: 'aborted' };
      }
      const confirmUrl = page.url();
      const confirmHtml = await page.content().catch(() => '');
      if (!inspect(confirmUrl, confirmHtml) && isValidStoreResolvedUrl(confirmUrl, product.store)) {
        return { resolved: true, hadChallenge: false, reason: 'no_challenge' };
      }
    }

    // 5. CAPTCHA confirmado na tela: traz a janela para frente e notifica o usuário
    await bringToFront(page, browser).catch(() => {});
    await notify({
      id: randomUUID(),
      title: 'Vigia · CAPTCHA detectado',
      message: `Resolva o CAPTCHA de ${product.name || product.code} na janela aberta para continuar o monitoramento.`
    }).catch(() => {});

    // 6. Aguarda o usuário resolver o captcha ou fechar o navegador (com timeout máximo)
    let cleanStreak = 0;
    const deadline = Date.now() + maxWaitMs;
    while (!signal?.aborted && Date.now() < deadline) {
      if (page.isClosed()) break;
      await sleepAbortable(pollIntervalMs);
      if (page.isClosed() || signal?.aborted || Date.now() >= deadline) break;

      try {
        const url = page.url();
        const html = await page.content().catch(() => '');
        const challenge = inspect(url, html);

        if (!challenge && isValidStoreResolvedUrl(url, product.store)) {
          cleanStreak++;
          if (cleanStreak >= 2) {
            // Captcha resolvido com sucesso!
            await notify({
              id: randomUUID(),
              title: 'Vigia · CAPTCHA resolvido',
              message: `Verificação concluída para ${product.name || product.code}. Retomando monitoramento.`
            }).catch(() => {});
            // Aguarda gravação dos cookies no disco
            await sleepAbortable(cookieFlushMs);
            return { resolved: true, hadChallenge: true, reason: 'solved' };
          }
        } else {
          cleanStreak = 0;
        }
      } catch {
        break;
      }
    }
    return {
      resolved: false,
      hadChallenge: true,
      reason: signal?.aborted ? 'aborted' : (page.isClosed() ? 'closed' : 'timeout'),
    };
  } finally {
    // 7. Encerra o navegador headful para liberar o perfil ao monitor
    await browser.close().catch(() => {});
  }
}
