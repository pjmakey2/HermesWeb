import { test, expect } from '@playwright/test';
import { startServer, login } from './helpers.js';

const PORT = 7791;
let srv;

test.beforeAll(async () => {
  srv = startServer(PORT);
  for (const n of ['uno', 'dos']) srv.tmux('new-session', '-d', '-s', n, '-c', process.cwd(), '-x', '120', '-y', '40', 'bash --norc');
  srv.tmux('new-session', '-d', '-s', 'tres', '-x', '120', '-y', '40', `bash --norc -c 'printf "Do you want to proceed?\\n❯ 1. Yes\\n  2. No\\n"; exec cat'`);
});
test.afterAll(() => srv?.stop());

test.beforeEach(async ({ page, context, isMobile }) => {
  const cookie = (await login(srv.url, srv.password)).split('=');
  await context.addCookies([{ name: cookie[0], value: cookie.slice(1).join('='), url: srv.url }]);
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('init')) {
      sessionStorage.setItem('init', '1');
      localStorage.setItem('hermes.layout', JSON.stringify({ layout: 'tri', panes: ['uno', 'dos', 'tres'], focused: 0 }));
    }
  });
  page.on('pageerror', e => { throw e; });
  await page.goto(srv.url + '/');
  await expect(page.locator('#grid .pane')).toHaveCount(isMobile ? 1 : 3);
  await expect(page.locator('#conn')).toHaveText('conectado');
});

const box = loc => loc.boundingBox();

test('distribución de tres: dos arriba y una abajo a todo el ancho', async ({ page }) => {
  const [a, b, c] = await Promise.all([0, 1, 2].map(i => box(page.locator('#grid .pane').nth(i))));
  expect(Math.abs(a.y - b.y)).toBeLessThan(2);
  expect(c.y).toBeGreaterThan(a.y + a.height - 1);
  expect(c.width).toBeGreaterThan(a.width * 1.9);
  await page.keyboard.press('Alt+Shift+5');
  await expect(page.locator('#grid .pane')).toHaveCount(4);
  await page.keyboard.press('Alt+Shift+4');
  await expect(page.locator('#grid .pane')).toHaveCount(3);
});

test('arrastrar el divisor cambia el tamaño y se recuerda', async ({ page }) => {
  const sp = page.locator('.splitter.h');
  const s = await box(sp);
  const top0 = await box(page.locator('#grid .pane').nth(0));
  await page.mouse.move(s.x + 200, s.y + s.height / 2);
  await page.mouse.down();
  await page.mouse.move(s.x + 200, s.y - 150, { steps: 8 });
  await page.mouse.up();
  const top1 = await box(page.locator('#grid .pane').nth(0));
  expect(top1.height).toBeLessThan(top0.height - 100);
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('hermes.split')).tri.r);
  expect(saved).toBeLessThan(0.45);
  await page.reload();
  const top2 = await box(page.locator('#grid .pane').nth(0));
  expect(Math.abs(top2.height - top1.height)).toBeLessThan(4);
  await page.locator('.splitter.h').dblclick();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('hermes.split')).tri.r)).toBe(0.5);
});

test('la barra de teclas aparece sola cuando Claude pide permiso y envía la respuesta', async ({ page }) => {
  await page.locator('#grid .pane').nth(2).click();
  const bar = page.locator('#quickbar');
  await expect(bar).toBeVisible();
  await expect(bar).toHaveClass(/asking/);
  await expect(page.locator('#qb-target')).toContainText('pide permiso');
  await bar.locator('button[data-send="1"]').click();
  await expect.poll(() => srv.tmux('capture-pane', '-p', '-t', 'tres')).toMatch(/^1$/m);
  // en una sesión que no pide nada, la barra se muestra solo si se activa
  await page.locator('#grid .pane').nth(0).click();
  await expect(bar).toBeHidden();
  await page.keyboard.press('Alt+Shift+K');
  await expect(bar).toBeVisible();
  await bar.locator('button[data-send="/compact"]').click();
  await expect.poll(() => srv.tmux('capture-pane', '-p', '-t', 'uno')).toContain('/compact');
});

test('cambios, uso y ajustes', async ({ page }) => {
  await page.locator('#grid .pane').nth(0).click();
  await page.keyboard.press('Alt+Shift+D');
  await expect(page.locator('#dlg-diff')).toBeVisible();
  await expect(page.locator('#df-body .df-meta')).toContainText('⎇');
  await page.keyboard.press('Escape');

  await page.locator('#btn-usage').click();
  await expect(page.locator('#us-body .us-card').first()).toContainText('$3.55');   // 1.25 + la sesión larga retomada (2.30)
  await expect(page.locator('#us-body .us-table')).toContainText('Sesión de prueba');
  await page.keyboard.press('Escape');

  // el login de Claude de prueba vence en 2 días: cartel arriba y detalle en Ajustes
  await expect(page.locator('#login-warn')).toBeVisible();
  await expect(page.locator('#login-warn')).toContainText('vence en 2 días');
  await page.locator('#btn-settings').click();
  await expect(page.locator('#st-body')).toContainText('Respaldos');
  await expect(page.locator('#st-body')).toContainText('se borran solos a los 30 días');
  await page.locator('#st-backup').click();
  await expect(page.locator('#toast')).toContainText('Respaldo creado');
});

test('ayuda de atajos incluye lo nuevo', async ({ page }) => {
  await page.keyboard.press('Alt+H');
  await expect(page.locator('#dlg-keys')).toContainText('Barra de teclas');
  await expect(page.locator('#dlg-keys')).toContainText('Arrastrar el borde');
});

test('Alt+Shift+H abre la búsqueda; Alt+F queda para la terminal', async ({ page }) => {
  await page.locator('#grid .pane').nth(0).click();
  await page.keyboard.press('Alt+F');
  await expect(page.locator('#dlg-search')).not.toBeVisible();
  await page.keyboard.press('Alt+Shift+H');
  await expect(page.locator('#dlg-search')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Alt+H');
  await expect(page.locator('#dlg-keys')).toBeVisible();
  await expect(page.locator('#dlg-search')).not.toBeVisible();
});

test('los atajos que alternan funcionan desde dentro de la terminal (una sola vez)', async ({ page }) => {
  await page.locator('#grid .pane').nth(0).click();
  await page.keyboard.press('Alt+Z');
  await expect(page.locator('#grid')).toHaveClass(/zoomed/);
  await page.keyboard.press('Alt+Z');
  await expect(page.locator('#grid')).not.toHaveClass(/zoomed/);
  await page.keyboard.press('Alt+S');
  await expect(page.locator('body')).toHaveClass(/sidebar-collapsed/);
  await page.keyboard.press('Alt+S');
  await expect(page.locator('body')).not.toHaveClass(/sidebar-collapsed/);
});

// ---------- teléfono ----------
test.describe('scroll en el teléfono', () => {
  test.use({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });
  const pos = () => Number(srv.tmux('display-message', '-p', '-t', '=largo:', '#{scroll_position}').toString().trim()) || 0;

  test('el dedo mueve el texto a la par y la barra no salta', async ({ page, context }) => {
    srv.tmux('new-session', '-d', '-s', 'largo', '-x', '50', '-y', '40', `bash --norc -c 'seq 1 5000; exec cat'`);
    await page.goto(srv.url + '/#largo');
    await page.reload();
    await expect(page.locator('#cur-name')).toHaveAttribute('title', /^largo/);
    await expect(page.locator('#mscroll .thumb')).toBeVisible();
    const cdp = await context.newCDPSession(page);
    const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    const drag = async (x, y0, y1, steps, hold) => {
      await touch('touchStart', x, y0);
      for (let i = 1; i <= steps; i++) { await touch('touchMove', x, y0 + (y1 - y0) * i / steps); await page.waitForTimeout(16); }
      if (hold) await page.waitForTimeout(150);
      await touch('touchEnd');
      await page.waitForTimeout(400);
    };
    const t = await box(page.locator('#grid .pane .term').first());
    const x = t.x + 100, y = t.y + 150;

    // 200 px de dedo = unas 200/alto-de-renglón líneas, no cientos
    const rows = Number(srv.tmux('display-message', '-p', '-t', '=largo:', '#{pane_height}').toString().trim());
    const cell = (await box(page.locator('.xterm-screen').first())).height / rows;
    await drag(x, y, y + 200, 20, true);
    const a = pos();
    expect(a).toBeGreaterThan(200 / cell * 0.7);
    expect(a).toBeLessThan(200 / cell * 1.1);
    // hacia arriba vuelve
    await drag(x, y + 200, y + 120, 10, true);
    expect(pos()).toBeLessThan(a);
    // ⤓ vuelve al final
    await page.locator('#mscroll .to-end').click();
    await expect.poll(pos).toBe(0);

    // un impulso rápido sigue un poco al soltar, sin dispararse
    await drag(x, y, y + 200, 6, false);
    await page.waitForTimeout(1200);
    const f = pos();
    expect(f).toBeGreaterThan(200 / cell);
    expect(f).toBeLessThan(200 / cell + 2 * 250 / cell * 1.2);
    await page.locator('#mscroll .to-end').click();
    await expect.poll(pos).toBe(0);

    // la barra: arrastrar 100 px despacio son pocas líneas (antes: ~700 de 5000)
    const m = await box(page.locator('#mscroll'));
    await drag(m.x + 13, m.y + m.height - 60, m.y + m.height - 160, 40, true);
    const c = pos();
    expect(c).toBeGreaterThan(5);
    expect(c).toBeLessThan(120);
    // un toque arriba: una pantalla más
    await touch('touchStart', m.x + 13, m.y + 50); await touch('touchEnd');
    await page.waitForTimeout(400);
    expect(pos() - c).toBe(rows - 2);
    await page.locator('#mscroll .to-end').click();
    await expect.poll(pos).toBe(0);

    // un programa a pantalla completa con mouse recibe la rueda (no se abre el historial de tmux)
    const screen = () => srv.tmux('capture-pane', '-p', '-t', '=largo:').toString();
    srv.tmux('respawn-pane', '-k', '-t', '=largo:', `bash --norc -c 'seq 1 5000 | less --mouse +2000'`);
    await expect.poll(screen).toContain('2000');
    const top = () => Number(screen().split('\n')[0]);
    const before = top();
    await drag(x, y, y + 200, 20, true);
    expect(top()).toBeLessThan(before);
    expect(pos()).toBe(0);
  });
});
