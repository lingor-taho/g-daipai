const assert = require('node:assert/strict');
const path = require('node:path');
const express = require('express');
const { chromium } = require('playwright');

(async () => {
  const app = express();
  app.use(express.static(path.resolve('src/admin/dist')));
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  try {
    for (const width of [1366, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      page.setDefaultTimeout(8000);
      await page.addInitScript(() => {
        localStorage.setItem('token', 'mock-admin');
        localStorage.setItem('role', 'admin');
      });
      const writes = [];
      await page.route('**/api/**', async route => {
        const req = route.request();
        if (!req.url().endsWith('/manual-shipment/run')) return route.fulfill({ json: {} });
        const body = req.postDataJSON();
        writes.push(body);
        if (writes.length === 2) {
          return route.fulfill({ status: 409, json: { error: '只有待发货订单可以手工发货' } });
        }
        return route.fulfill({ json: { ...body, success: true, sheet: { failed: writes.length === 3 } } });
      });
      const tab = width === 1366 ? 'normalBundleRepair' : 'manualShipment';
      await page.goto(`http://127.0.0.1:${server.address().port}/#/data-batch?tab=${tab}`);
      if (width === 1366) {
        const manual = page.getByRole('tab', { name: '手工发货' });
        await manual.waitFor();
        const box = await manual.boundingBox();
        const nav = await page.locator('.admin-data-batch-tabs .ant-tabs-nav-wrap').boundingBox();
        assert.ok(box.x + box.width <= nav.x + nav.width);
        await manual.click();
      }
      await page.getByRole('tab', { name: '手工发货', selected: true }).waitFor();
      const id = page.getByLabel('商品 ID', { exact: true });
      const company = page.getByLabel('物流', { exact: true });
      const number = page.getByLabel('单号', { exact: true });
      const submit = page.getByRole('button', { name: /提\s*交$/ });
      assert.equal(await company.inputValue(), '未填');
      assert.equal(await number.inputValue(), '未填');
      await submit.click();
      await page.getByText('请输入商品 ID', { exact: true }).waitFor();
      assert.equal(writes.length, 0);
      await id.fill('u1255181565');
      await company.fill('クロネコヤマト');
      await number.fill('508947118013');
      await submit.click();
      await page.getByText('u1255181565 已转为待收货').waitFor();
      assert.deepEqual(writes[0], { productId: 'u1255181565', shippingCompany: 'クロネコヤマト', trackingNumber: '508947118013' });
      assert.equal(await id.inputValue(), '');
      assert.equal(await number.inputValue(), '未填');
      await id.fill('z123456789');
      await company.fill('');
      await number.fill('   ');
      await submit.click();
      await page.getByText('只有待发货订单可以手工发货').waitFor();
      assert.equal(await id.inputValue(), 'z123456789');
      assert.deepEqual(writes[1], { productId: 'z123456789', shippingCompany: '未填', trackingNumber: '未填' });
      await id.fill('s123456789');
      await submit.click();
      await page.getByText('s123456789 已转为待收货').waitFor();
      await page.getByText(/Google 表格写入失败/).waitFor();
      assert.equal(writes.length, 3);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      await page.getByRole('link', { name: '待收货补表格' }).click();
      await page.getByRole('tab', { name: '待收货补表格', selected: true }).waitFor();
      await page.close();
      console.log(`Manual shipment form at ${width}px passed`);
    }
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
