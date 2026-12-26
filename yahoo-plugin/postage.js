// Runs in the isolated extension world on the task's own Japan Post tab.
// Return null while waiting. After a click the worker advances to a different
// check, so a slow navigation cannot repeat a registration.
async function postagePage(action, job, param) {
  if (!/^https:\/\/(www\.)?int-mypage\.post\.japanpost\.jp\/mypage\//.test(location.href))
    return { error: '邮政页面地址异常' };
  if (!document.body || document.readyState === 'loading') return null;
  const clean = (x) =>
    String(x || '')
      .normalize('NFKC')
      .replace(/\s/g, '');
  const text = (e) => clean(e?.innerText || e?.alt || e?.value || e?.title || e?.getAttribute('aria-label'));
  const visible = (e) => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden';
  const nodes = (selector, root = document) => Array.from(root.querySelectorAll(selector)).filter(visible);
  const controls =
    'button,input[type=button],input[type=image],input[type=submit],a,[role=button],img[alt],[onclick]';
  function button(label, root = document) {
    const matches = nodes(controls, root).filter(
      (e) =>
        !e.disabled &&
        e.getAttribute('aria-disabled') !== 'true' &&
        (label instanceof RegExp ? label.test(text(e)) : text(e) === clean(label))
    );
    const unique = matches.filter((m) => !matches.some((n) => n !== m && m.contains(n)));
    return unique.length === 1 ? unique[0] : null;
  }
  function click(el) {
    if (!el || el.disabled) return null;
    el.click();
    return 'ok';
  }
  const body = text(document.body);
  const rows = nodes('tr');
  const rowFor = (re) => rows.find((r) => r.cells.length > 1 && re.test(text(r.cells[0])));
  const valueOf = (re) => text(rowFor(re)?.cells[1]);
  const fields = (root = document) =>
    nodes(
      'input:not([type]),input[type=text],input[type=tel],input[type=number],input[type=search],textarea',
      root
    );
  const set = (e, value) => {
    if (!e || e.disabled) throw new Error('缺少可填写字段');
    e.value = String(value ?? '');
    for (const name of ['input', 'change', 'blur']) e.dispatchEvent(new Event(name, { bubbles: true }));
  };
  const select = (e, match) => {
    if (!e || e.disabled) return false;
    const choices = Array.from(e.options).filter((o) => !o.disabled && match(clean(o.text), o.value));
    if (choices.length !== 1) return false;
    if (e.value !== choices[0].value) set(e, choices[0].value);
    return e.value === choices[0].value;
  };
  function radio(re, choice) {
    const row = rowFor(re);
    if (!row) return false;
    const target = nodes('input[type=radio]', row).find((el) => {
      if (clean(el.labels?.[0]?.innerText) === choice) return true;
      let sibling = el.nextSibling;
      while (sibling && !clean(sibling.textContent)) sibling = sibling.nextSibling;
      return clean(sibling?.textContent) === choice || clean(el.parentElement.innerText) === choice;
    });
    if (!target || target.disabled) return false;
    if (!target.checked) target.click();
    return target.checked;
  }
  const a = job.address;
  const fail = (error) => ({ error });
  const recipient = button('お届け先住所を追加');
  const redir = button('ログインページへ戻る');
  function next() {
    // Selection pages also have a 次へ pagination link above the actual form button.
    const advance = button('次へ');
    if (advance) return click(advance);
    const matches = nodes(controls).filter((e) => text(e) === '次へ' && !e.disabled);
    const formButton = matches.filter(
      (e) => !matches.some((n) => n !== e && e.contains(n)) && !/前へ|\d+件/.test(text(e.closest('tr')))
    );
    if (formButton.length !== 1) return fail('下一步按钮不唯一');
    return click(formButton[0]);
  }
  const countryCodes = {
    中国: ['CN', 'CHINA', '中国', '中華人民共和国'],
    香港: ['HK', 'HONGKONG', '香港'],
    台湾: ['TW', 'TAIWAN', '台湾'],
    澳门: ['MO', 'MACAO', 'MACAU', 'マカオ'],
    澳大利亚: ['AU', 'AUSTRALIA', 'オーストラリア'],
    加拿大: ['CA', 'CANADA', 'カナダ'],
    英国: ['GB', 'UNITEDKINGDOM', 'GREATBRITAIN', '英国', 'イギリス'],
    美国: ['US', 'USA', 'UNITEDSTATES', 'UNITEDSTATESOFAMERICA', '米国', 'アメリカ合衆国']
  };
  if (action === 'menu') {
    if (redir) return 'busy';
    if (button('新しく作成する')) return 'fresh';
    if (nodes('input[type=password]').length && button('ログイン')) return 'login';
    if (button('送り状作成')) return 'ready';
    return null;
  }
  if (action === 'click') return click(button(param));
  if (action === 'sender') {
    if (!body.includes('ご依頼主を選択') || recipient) return null;
    const selected = nodes('input[type=radio]:checked');
    if (selected.length !== 1 || !text(selected[0].closest('tr')).includes('既定')) return fail('未确认默认寄件人');
    return next();
  }
  if (action === 'search') {
    if (!recipient) return null;
    const search = button('検索');
    const row = search?.closest('table');
    if (!row) return null;
    const cat = nodes('select', row).find((s) => Array.from(s.options).some((o) => clean(o.text) === '氏名'));
    const inputs = fields(row);
    if (!select(cat, (t) => t === '氏名') || inputs.length !== 1) return fail('无法识别姓名搜索栏');
    set(inputs[0], a.name);
    return click(search);
  }
  if (action === 'results') {
    if (!recipient) return null;
    const search = button('検索');
    if (!search || !fields(search.closest('table')).some((e) => e.value.trim() === a.name)) return null;
    const records = rows.filter((r) => r.cells.length >= 3 && r.cells[0].querySelector('input[type=radio]'));
    const exact = records.filter((r) => r.cells[1].innerText.trim() === a.name);
    const range = body.match(/(\d+)[-~〜](\d+)\/(\d+)件/);
    if (!records.length && !/(?:^|[^0-9])0件|該当.*ありません|見つかりません|該当.*なし/.test(body)) return null;
    if (range && Number(range[2]) - Number(range[1]) + 1 !== records.length && records.length) return null;
    const more = range && +range[2] < +range[3];
    if (param === 'choose') {
      if (exact.length !== 1 || more) return fail('新增收件人未能唯一匹配');
      const row = exact[0];
      const address = text(row.cells[2]);
      if (![a.line1, a.line2, a.line3].filter(Boolean).every((v) => address.includes(clean(v))))
        return fail('收件人地址与本单不符');
      const input = row.cells[0].querySelector('input[type=radio]');
      input.click();
      if (!input.checked) return fail('收件人选择失败');
      const result = next();
      return result === 'ok' ? 'chosen' : result;
    }
    if (exact.length) {
      const del = button('削除', exact[0]);
      if (!del) return fail('无法识别同名记录删除按钮');
      click(del);
      return 'deleted';
    }
    if (more) {
      const page = button(String(Math.floor(+range[2] / records.length) + 1));
      if (!page) return fail('地址搜索结果有多页，未能安全翻页');
      click(page);
      return 'page';
    }
    click(recipient);
    return 'add';
  }
  if (action === 'deleteDialog') {
    const dialog = nodes('[role=dialog],.ui-dialog,.modal').find((d) => /削除/.test(text(d)));
    if (dialog) return click(button(/^(OK|はい|削除する)$/, dialog));
    if (!recipient && /削除.*(ますか|よろしい)/.test(body)) return click(button(/^(はい|削除する|OK)$/));
    return recipient ? 'list' : null;
  }
  if (action === 'address') {
    if (recipient || !rowFor(/^お名前/)) return null;
    const map = [
      [/^お名前/, a.name],
      [/^住所1/, a.line1],
      [/^住所2/, a.line2],
      [/^住所3/, a.line3],
      [/^(ご連絡先)?電話番号/, a.phone],
      [/^(ご連絡先)?FAX番号/i, job.box ?? '']
    ];
    const countries = rowFor(/^国名・地域/);
    const codes = countryCodes[a.country];
    if (
      !countries ||
      !select(
        nodes('select', countries)[0],
        (t, v) =>
          codes.includes(v) || codes.some((c) => t.toUpperCase() === c || t.toUpperCase().startsWith(c + '('))
      )
    ) {
      return fail('国家或地区未匹配');
    }
    for (const [re, value] of map) {
      const row = rowFor(re);
      if (!row || fields(row).length !== 1) return fail('邮政收件资料字段未匹配');
      set(fields(row)[0], value);
    }
    return next();
  }
  if (action === 'addressConfirm') {
    if (recipient) return 'list';
    if (!body.includes(clean(a.name)) || !body.includes(clean(a.line2)) || !body.includes(clean(a.line3)))
      return null;
    return click(button(/^(登録する|登録|追加|追加する|確定|お届け先を登録する)$/));
  }
  if (action === 'type') {
    if (!body.includes('発送種別の選択')) return null;
    const kind = job.method === 'EMS' ? /^EMS\(物品\)/ : '国際小包';
    return click(button(kind));
  }
  if (action === 'transport') return click(button(job.method === '航空' ? '航空便' : '船便'));
  const added = rows.filter((r) => button('編集', r) && button('削除', r) && r.cells.length > 1);
  if (action === 'item') {
    const ok = button('確定');
    if (!ok || added.length !== param) return null;
    const controls = fields(ok.closest('tr'));
    const field = (pattern) => controls.find((e) => pattern.test(clean(e.placeholder || e.title)));
    const currency = nodes('select', ok.closest('tr')).find((s) =>
      Array.from(s.options).some((o) => /JPY/.test(o.text))
    );
    if (!currency || !select(currency, (t) => /JPY/.test(t))) return fail('未确认日元币种');
    const item = job.items[param];
    set(field(/内容品名/), item.name);
    set(field(/単価/), item.price);
    set(field(/個数/), item.qty);
    return click(ok);
  }
  if (action === 'itemSaved') {
    if (/内容品帳に登録可能な件数を超えました/.test(body) && button('OK')) {
      click(button('OK'));
      return null;
    }
    if (added.length !== param + 1) return null;
    if (!text(added[param]).includes(clean(job.items[param].name))) return fail('新增物品名称不符');
    return 'ok';
  }
  if (action === 'declaration') {
    const type = rowFor(/^内容品種別/);
    if (!type || added.length !== job.items.length) return null;
    if (!select(nodes('select', type)[0], (t) => t === job.category)) return fail('申报种别未匹配');
    const boxes = nodes('input[type=checkbox]').filter(
      (e) =>
        /危険物/.test(text(e.closest('label') || e.parentElement)) ||
        /危険物/.test(text(e.parentElement.parentElement))
    );
    if (boxes.length !== 1) return fail('未确认危险品声明栏');
    if (!boxes[0].checked) boxes[0].click();
    return boxes[0].checked && next();
  }
  if (action === 'date') {
    const row = rowFor(/^発送予定日/);
    if (!row || !nodes('select', row).length) return null;
    if (
      !select(
        nodes('select', row)[0],
        (t) =>
          t
            .split(/[\/年月日]/)
            .slice(0, 3)
            .map(Number)
            .join('/') === param
      )
    )
      return fail('未找到日本时间明天的发货日期');
    if (job.method !== 'EMS' && !radio(/^取扱方法/, '返送')) return null;
    return 'ok';
  }
  if (action === 'returnRoute') return radio(/^輸送種別/, '最も経済的な線路') ? 'ok' : null;
  if (action === 'dispatch') {
    if (!radio(/^有償\/無償/, job.paid ? '有償' : '無償')) return null;
    return next();
  }
  if (action === 'verify' || action === 'register') {
    const register = button('送り状を登録する');
    if (!register) return null;
    const destination = nodes('td,div,section,article')
      .filter((e) => text(e).includes('お届け先') && text(e).includes(clean(a.name)))
      .sort((x, y) => text(x).length - text(y).length)[0];
    const simple = (s) => clean(s).replace(/[()\-+]/g, '');
    if (
      !destination ||
      !countryCodes[a.country].slice(1).some((code) => text(destination).toUpperCase().includes(code)) ||
      ![a.name, a.line1, a.line2, a.line3, a.phone]
        .filter(Boolean)
        .every((v) => simple(text(destination)).includes(simple(v)))
    )
      return fail('确认页收件信息不符');
    const expected =
      job.method === 'EMS'
        ? ['EMS(物品)']
        : ['国際小包', job.method === '航空' ? '航空便' : '船便', '返送', '最も経済的な線路'];
    if (
      !expected.every((v) => body.includes(v)) ||
      !body.includes(job.category) ||
      valueOf(/^有償\/無償/) !== (job.paid ? '有償' : '無償')
    )
      return fail('确认页运输方式或申报种别不符');
    const date = valueOf(/^発送予定日/).match(/(\d{4})\/(\d+)\/(\d+)/);
    if (!date || date.slice(1).map(Number).join('/') !== param) return fail('确认页日期不符');
    const goods = rows.filter((r) => r.cells.length >= 3 && /^[0-9,]+JPY$/.test(text(r.cells[r.cells.length - 2])));
    const total = job.items.reduce((n, i) => n + i.price * i.qty, 0);
    if (
      goods.length !== job.items.length ||
      !goods.every((r, index) => {
        const item = job.items[index];
        return (
          text(r.cells[0]) === clean(item.name) &&
          text(r.cells[r.cells.length - 2]).replace(/,|JPY/g, '') === String(item.price) &&
          text(r.cells[r.cells.length - 1]) === String(item.qty)
        );
      }) ||
      !body.replace(/,/g, '').includes('内容品総額' + total + '円')
    )
      return fail('确认页物品明细或总额不一致');
    return action === 'verify' ? 'ok' : click(register);
  }
  if (action === 'registered') return body.includes('送り状の登録が完了しました') ? 'ok' : null;
  if (action === 'number') {
    if (!body.includes('お問い合わせ番号') || !button('印刷終了')) return null;
    const numbers = [
      ...new Set(
        nodes('td,th')
          .map(text)
          .filter((t) => /^[A-Z]{2}\d{9}JP$/.test(t))
      )
    ];
    return numbers.length === 1 ? numbers[0] : null;
  }
  if (action === 'pdf') {
    const elements = nodes('iframe[src],object[data],embed[src]');
    const urls = [
      ...new Set(
        elements
          .map((e) => e.data || e.src)
          .filter((s) => s && new URL(s, location.href).origin === location.origin)
      )
    ];
    if (urls.length !== 1) return null;
    // A print endpoint may reuse its URL for a different label in the same session.
    const response = await fetch(urls[0], { credentials: 'same-origin', cache: 'no-store', redirect: 'error' });
    const blob = await response.blob();
    if (!response.ok || blob.size > 20 * 1024 * 1024 || (await blob.slice(0, 5).text()) !== '%PDF-')
      return fail('未取得完整 PDF');
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(',')[1]);
      reader.onerror = () => resolve(fail('读取 PDF 失败'));
      reader.readAsDataURL(blob);
    });
  }
  return fail('未知制单操作');
}

function postageTomorrow(now = Date.now()) {
  const date = new Date(now + 33 * 3600000);
  return [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()].join('/');
}

// Capture the original response before Chrome hands the embedded file to its PDF viewer.
async function watchPostageTab(tabId) {
  const target = { tabId };
  const state = { pdf: null, allowDelete: false };
  const ids = new Set();
  const send = (cmd, args = {}) => chrome.debugger.sendCommand(target, cmd, args);
  const listener = async (source, method, data) => {
    if (source.tabId !== tabId) return;
    try {
      if (
        method === 'Page.javascriptDialogOpening' &&
        state.allowDelete &&
        data.type === 'confirm' &&
        /削除/.test(data.message) &&
        /^https:\/\/(www\.)?int-mypage\.post\.japanpost\.jp\//.test(data.url)
      ) {
        state.allowDelete = false;
        await send('Page.handleJavaScriptDialog', { accept: true });
      }
      if (
        method === 'Network.responseReceived' &&
        state.printing &&
        !data.response.fromDiskCache &&
        data.response.mimeType === 'application/pdf' &&
        /^https:\/\/(www\.)?int-mypage\.post\.japanpost\.jp\//.test(data.response.url)
      )
        ids.add(data.requestId);
      if (method === 'Network.loadingFinished' && ids.delete(data.requestId)) {
        const result = await send('Network.getResponseBody', { requestId: data.requestId });
        if (result.base64Encoded && result.body.startsWith('JVBERi0')) state.pdf = result.body;
      }
    } catch {
      /* A viewer may consume the response. The page reader handles that case. */
    }
  };
  state.close = async () => {};
  try {
    await chrome.debugger.attach(target, '1.3');
    state.close = async () => {
      chrome.debugger.onEvent.removeListener(listener);
      await chrome.debugger.detach(target).catch(() => {});
    };
    chrome.debugger.onEvent.addListener(listener);
    await send('Page.enable');
    await send('Network.enable', { maxResourceBufferSize: 22000000, maxTotalBufferSize: 30000000 });
    await send('Network.setCacheDisabled', { cacheDisabled: true });
  } catch {
    await state.close();
    state.close = async () => {};
  }
  return state;
}

async function executePostage(job, api, serviceYahooQueue) {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const { shipmentId, claimToken, ...form } = job;
  let tab,
    watch,
    heartbeat,
    invalid = false,
    complete = false,
    step = '登录邮政';
  const status = (action, extra = {}) =>
    api('/api/plugin/shipping/status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ shipmentId, claimToken, action, step, ...extra })
    });
  const progress = async (label) => {
    step = label;
    await status('heartbeat');
  };
  let nextPoll = Date.now() + 4000;
  async function page(action, param = null, timeout = 45000) {
    let deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (invalid) throw Error('任务已撤销或连接中断');
      if (serviceYahooQueue && Date.now() >= nextPoll && action !== 'register' && action !== 'deleteDialog') {
        const pausedAt = Date.now();
        await serviceYahooQueue();
        // The periodic heartbeat continues while this worker handles a Yahoo task.
        if (invalid) throw Error('任务已撤销或连接中断');
        if (!complete && Date.now() - pausedAt > 1000) await status('heartbeat');
        deadline += Date.now() - pausedAt;
        nextPoll = Date.now() + 4000;
      }
      if (action === 'pdf' && watch?.pdf) return watch.pdf;
      const state = await chrome.tabs.get(tab.id);
      if (state.pendingUrl || state.status !== 'complete') {
        await wait(350);
        continue;
      }
      if (!/^https:\/\/(www\.)?int-mypage\.post\.japanpost\.jp\/mypage\//.test(state.url))
        throw Error('邮政页面已离开');
      if (['results', 'address', 'register'].includes(action)) await status('heartbeat');
      let timer;
      const result = await Promise.race([
        chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: postagePage,
          args: [action, form, param]
        }),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(Error('邮政网页无响应，请检查浏览器弹窗')),
            Math.max(1000, deadline - Date.now())
          );
        })
      ]).finally(() => clearTimeout(timer));
      if (result[0]?.result === undefined) throw Error('页面执行中断，请核对 ' + step);
      const value = result[0]?.result;
      if (value?.error) throw Error(value.error);
      if (value) {
        if (action !== 'pdf') await wait(360);
        return value;
      }
      await wait(450);
    }
    throw Error('页面等待超时，请核对 ' + step + ' (' + action + ')');
  }
  async function menu() {
    const handled = new Set();
    for (let i = 0; i < 6; i++) {
      const state = await page('menu');
      if (state === 'ready') return;
      if (state === 'busy') await wait(10000);
      else if (handled.has(state)) throw Error('请检查登录状态及浏览器提示');
      handled.add(state);
      await page('click', { busy: 'ログインページへ戻る', login: 'ログイン', fresh: '新しく作成する' }[state]);
      await wait(800);
    }
    throw Error('邮政网站繁忙，请稍后重试');
  }
  try {
    await progress(step);
    heartbeat = setInterval(
      () =>
        status('heartbeat').catch(() => {
          invalid = true;
        }),
      18000
    );
    const prior = (await chrome.storage.session.get('shippingTab')).shippingTab;
    const last = prior && (await chrome.tabs.get(prior).catch(() => null));
    if (last && /^https:\/\/(www\.)?int-mypage\.post\.japanpost\.jp\/mypage\/M010100\.do/.test(last.url))
      tab = last;
    else
      tab = await chrome.tabs.create({
        url: 'https://www.int-mypage.post.japanpost.jp/mypage/M010000.do',
        active: false
      });
    await chrome.storage.session.remove('shippingTab');
    watch = await watchPostageTab(tab.id);
    await menu();
    await page('click', '送り状作成');
    await progress('默认寄件人');
    await page('sender');
    await progress('核对邮政地址簿');
    await page('search');
    for (let i = 0; ; i++) {
      if (i >= 100) throw Error('请人工核对重名地址');
      await status('heartbeat');
      watch.allowDelete = true;
      const result = await page('results', 'clean');
      if (result === 'deleted') {
        await page('deleteDialog');
        watch.allowDelete = false;
        await page('search');
      } else {
        watch.allowDelete = false;
        if (result === 'add') break;
      }
    }
    await progress('新增收货地址');
    await page('address');
    await page('addressConfirm');
    await page('search');
    await page('results', 'choose');
    await progress('选择物流方式');
    await page('type');
    if (job.method !== 'EMS') await page('transport');
    for (let i = 0; i < job.items.length; i++) {
      await progress('申报物品 ' + (i + 1) + '/' + job.items.length);
      await page('item', i);
      await page('itemSaved', i);
    }
    await page('declaration');
    await progress('填写发货日期');
    const date = postageTomorrow();
    await page('date', date);
    if (job.method !== 'EMS') await page('returnRoute');
    await page('dispatch');
    await progress('核对确认页');
    await page('verify', date);
    step = '提交邮政登记';
    await status('submit');
    await page('register', date);
    await page('registered', null, 90000);
    step = '准备打印';
    await status('registered');
    watch.printing = true;
    await page('click', '注意事項に同意して送り状を印刷');
    const tracking = await page('number', null, 90000);
    step = '保存 PDF';
    await status('tracking', { tracking });
    await wait(1200);
    const base64 =
      watch.pdf ||
      (await page('pdf', null, 60000).catch((err) => {
        if (watch.pdf) return watch.pdf;
        throw err;
      }));
    const pdf = Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0));
    for (let n = 0; ; n++) {
      try {
        await api('/api/plugin/shipping/' + shipmentId + '/pdf?tracking=' + tracking, {
          method: 'POST',
          headers: { 'Content-Type': 'application/pdf', 'X-Yahoo-Claim': claimToken },
          body: pdf
        });
        break;
      } catch (e) {
        if (n >= 2 || e.status < 500 || invalid) throw e;
        await wait(2000);
      }
    }
    complete = true;
    clearInterval(heartbeat);
    await page('click', '印刷終了');
    await menu();
    await chrome.storage.session.set({ shippingTab: tab.id });
  } catch (e) {
    if (!complete) await status('failed', { error: e.message }).catch(() => {});
    console.warn('[Shipping]', shipmentId, step, complete ? '面单已保存，需重新登录' : '已暂停，请在后台核对');
  } finally {
    clearInterval(heartbeat);
    if (watch) await watch.close();
  }
}
globalThis.executePostage = executePostage;
if (typeof module !== 'undefined') module.exports = { postagePage, postageTomorrow, executePostage };
