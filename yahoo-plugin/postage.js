// The MAIN world checks the site's scripts and clicks its original link.
// Credentials are never passed as arguments to MAIN or to the shipping API.
function submitPostageLogin(prepareOnly = false) {
  if (!/^https:\/\/(www\.)?int-mypage\.post\.japanpost\.jp\/mypage\//.test(location.href))
    return { error: '邮政页面地址异常' };
  const form = document.querySelector('form#M010000');
  if (document.readyState !== 'complete') return null;
  // A person may finish logging in while the worker waits for autofill.
  // The menu loop still has to verify the actual shipping menu.
  if (!form?.elements.namedItem('loginBean.pw') && document.querySelector('img[alt="送り状作成"]'))
    return 'menuLoaded';
  if (!form || form.dataset.postageSwitching) return null;
  if (form.dataset.postageLogin) return { error: '邮政登录已提交，已停止重复提交' };
  const locale = form.elements.namedItem('localeSel');
  if (form !== document.forms[0] || locale?.value !== 'ja') return null;
  const links = Array.from(form.querySelectorAll('a[href]')).filter(link => {
    const href = link.getAttribute('href');
    return /^\s*javascript:/i.test(href) && /\bsubmitCommand\(\s*['"]login['"]\s*\)\s*;?\s*$/.test(href);
  });
  if (!links.length) return null;
  if (links.length !== 1) return { error: '检测到多个邮政登录按钮，已停止提交，请核对登录页面' };
  if (typeof window.setValue !== 'function' || typeof window.mailSave !== 'function' ||
      typeof window.submitCommand !== 'function') return null;

  const email = form.elements.namedItem('loginBean.id');
  const password = form.elements.namedItem('loginBean.pw');
  if (!(email instanceof HTMLInputElement) || !(password instanceof HTMLInputElement) ||
      password.type !== 'password' || email.matches(':disabled') || password.matches(':disabled')) return null;
  if (prepareOnly) return 'readyToFill';
  // Only test the current DOM values locally. A saved-password preview alone
  // does not mean the form will send a password.
  const hasEmail = email.value.trim() !== '';
  const hasPassword = password.value !== '';
  if (!hasEmail || !hasPassword) return hasEmail ? 'missingPassword' : hasPassword ? 'missingEmail' : 'missingBoth';
  form.dataset.postageLogin = 'submitted';
  try {
    links[0].click();
    return 'ok';
  } catch {
    return { error: '点击邮政登录链接失败，请检查页面提示' };
  }
}

// Run only in the isolated world of the exact document checked above.
function fillPostageLogin(login) {
  const refused = { error: '邮政登录页或表单不匹配，已停止填写' };
  if (window.top !== window || location.origin !== 'https://www.int-mypage.post.japanpost.jp' ||
      location.pathname !== '/mypage/M010000.do') return refused;
  const form = document.querySelector('form#M010000');
  if (!form || form !== document.forms[0] || form.method !== 'post' || form.dataset.postageLogin ||
      form.dataset.postageSwitching || form.elements.namedItem('localeSel')?.value !== 'ja') return refused;
  const dest = new URL(form.action);
  if (dest.origin !== location.origin || dest.pathname !== location.pathname) return refused;
  const email = form.elements.namedItem('loginBean.id');
  const password = form.elements.namedItem('loginBean.pw');
  if (email?.id !== 'M010000_loginBean_id' || password?.id !== 'M010000_loginBean_pw' ||
      !['text', 'email'].includes(email.type) || password.type !== 'password' ||
      [email, password].some(el => el.matches(':disabled') || el.readOnly || !form.contains(el))) return refused;
  if (!login.email || !login.password ||
      (email.maxLength >= 0 && login.email.length > email.maxLength) ||
      (password.maxLength >= 0 && login.password.length > password.maxLength))
    return { error: '请核对本机邮政登录设置' };
  email.value = login.email;
  password.value = login.password;
  if (email.value !== login.email || password.value !== login.password)
    return { error: '邮政登录信息填写失败，未提交' };
  return 'filled';
}

async function runPostageLogin(tabId, cancelled, attempt) {
  const execute = (target, world, func, args) => chrome.scripting.executeScript({ target, world, func, args });
  if (attempt.chromeOnly) return execute({ tabId }, 'MAIN', submitPostageLogin, []);
  const ready = await execute({ tabId }, 'MAIN', submitPostageLogin, [true]);
  if (ready[0]?.result !== 'readyToFill') return ready;
  const documentId = ready[0].documentId;
  if (!documentId) throw Error('无法确认邮政登录页，请更新 Chrome');
  const target = { tabId, documentIds: [documentId] };
  const setup = '无法读取本机邮政登录设置，请在服务器运行 setup-postage-login.bat 并核对插件 ID';
  let login;
  try {
    login = await chrome.runtime.sendNativeMessage('com.gdaipai.postage', { action: 'postage-login' });
    if (typeof login?.email !== 'string' || !login.email || typeof login.password !== 'string' || !login.password)
      throw Error(setup);
  } catch (err) {
    // Keep existing Chrome-only installations working until the host is installed.
    if (!/specified native messaging host not found/i.test(err.message)) throw Error(setup);
    if (cancelled()) throw Error('邮政登录已停止');
    attempt.chromeOnly = true;
    return execute(target, 'MAIN', submitPostageLogin, []);
  }
  if (cancelled()) throw Error('邮政登录已停止');
  const filled = await execute(target, 'ISOLATED', fillPostageLogin, [login])
    .catch(() => { throw Error('邮政登录页面已变化，未提交'); });
  if (filled[0]?.result?.error) return filled;
  if (filled[0]?.result !== 'filled' || cancelled()) throw Error('邮政登录已停止');
  return execute(target, 'MAIN', submitPostageLogin, []);
}

// Run only known site commands in MAIN, without the shipment or claim token.
function openPostageSender() {
  if (!/^https:\/\/(www\.)?int-mypage\.post\.japanpost\.jp\/mypage\//.test(location.href))
    return { error: '邮政页面地址异常' };
  const links = Array.from(document.querySelectorAll('table.servicetable_spc a')).filter((link) => {
    const img = link.querySelector('img[alt="送り状作成"]');
    return img?.getClientRects().length && getComputedStyle(img).visibility === 'visible';
  });
  if (links.length !== 1) return { error: '未找到唯一的「送り状作成」菜单链接' };
  const link = links[0];
  const command = /^\s*submitCommand\(\s*(['"])onlineS\1\s*\)\s*;?\s*$/;
  const handler = link.getAttribute('onclick');
  const href = (link.getAttribute('href') || '').trim();
  const script = href.match(/^javascript:([\s\S]+)$/i)?.[1];
  // An onclick and an active href could submit the form twice.
  if (!command.test(handler || script) || (handler && href && href !== '#'))
    return { error: '「送り状作成」菜单指令不匹配，已停止' };
  if (typeof window.submitCommand !== 'function') return { error: '邮政菜单脚本未加载，请刷新后重试' };
  try {
    if (handler) link.click();
    else window.submitCommand('onlineS');
    return 'ok';
  } catch {
    return { error: '邮政页面执行「送り状作成」指令失败' };
  }
}

// Both the pager and the address form have a 次へ button. Only the latter
// calls selAddr(). Recheck the selection after the radio's change event.
function advancePostageRecipient(selectedId) {
  if (!/^https:\/\/(www\.)?int-mypage\.post\.japanpost\.jp\/mypage\//.test(location.href))
    return { error: '邮政页面地址异常' };
  const selected = document.querySelectorAll('input[type=radio][name=sel]:checked');
  if (!selectedId || selected.length !== 1 || selected[0].value !== selectedId || selected[0].disabled)
    return { error: '邮政收件地址选中状态已变化，已停止' };
  const buttons = Array.from(document.querySelectorAll('input[type=button][onclick]')).filter((el) =>
    el.value.trim() === '次へ' && /^\s*selAddr\(\s*\)\s*;?\s*$/.test(el.getAttribute('onclick')) &&
    el.getClientRects().length && getComputedStyle(el).visibility === 'visible'
  );
  if (buttons.length !== 1 || buttons[0].disabled || buttons[0].form !== selected[0].form)
    return { error: '未找到唯一可用的收件地址「次へ」按钮' };
  if (typeof window.selAddr !== 'function') return { error: '邮政收件地址脚本 selAddr 未加载' };
  try {
    window.selAddr();
    return 'ok';
  } catch {
    return { error: '邮政执行收件地址「次へ」时出错，请检查页面提示' };
  }
}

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
    if (nodes('form#M010000 input[type=password][name="loginBean.pw"]').length) {
      if (param === 'login' && !document.querySelector('form#M010000[data-postage-login="submitted"]'))
        return fail('邮政登录后返回了登录页，请检查页面上的登录提示');
      return 'login';
    }
    if (button('送り状作成')) return 'ready';
    return null;
  }
  if (action === 'loginLanguage' || action === 'loginJapanese') {
    const form = document.querySelector('form#M010000');
    if (!form || !nodes('input[type=password][name="loginBean.pw"]', form).length) return null;
    // onchange sets request_locale immediately. Wait for the replacement form
    // before trusting the selected language or clicking the login link.
    if (form.dataset.postageSwitching) return null;
    const locale = form.querySelector('select[name="localeSel"]');
    if (locale && locale.value !== 'ja') {
      if (action !== 'loginLanguage') return null;
      if (locale.disabled || !locale.querySelector('option[value="ja"]:not(:disabled)'))
        return fail('邮政登录页无法选择日语，请检查语言选项');
      form.dataset.postageSwitching = '1';
      locale.value = 'ja';
      locale.dispatchEvent(new Event('change', { bubbles: true }));
      return 'switching';
    }
    if (action === 'loginJapanese') return locale?.value === 'ja' ? 'ja' : null;
    return 'ja';
  }
  if (action === 'click') return click(button(param));
  if (action === 'senderReady' || action === 'sender') {
    if (redir) return fail('邮政网站繁忙，未进入寄件人页面');
    if (nodes('form#M010000 input[type=password]').length) return fail('邮政已返回登录页，请检查登录状态');
    if (recipient || (!body.includes('ご依頼主を選択') && !nodes('img[alt*="ご依頼主を選択"]').length)) return null;
    if (action === 'senderReady') return 'ok';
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
    const searchTable = button('検索')?.closest('table');
    if (!searchTable) return null;
    const keyword = searchTable.querySelector('input[name="addrSearchBean.keyWord"]');
    // The input value changes before navigation. The server echoes the submitted
    // keyword in the value attribute on the results page.
    if (keyword) {
      const category = searchTable.querySelector('select[name="addrSearchBean.findCat"]');
      if (category?.value !== 'NAME' || keyword.value.trim() !== a.name || keyword.defaultValue.trim() !== a.name)
        return null;
    } else if (!fields(searchTable).some((e) => e.value.trim() === a.name)) return null;
    const records = rows.filter((r) => r.cells.length >= 3 && r.cells[0].querySelector('input[type=radio]'));
    if (
      param?.afterDelete &&
      records.some((r) => r.cells[0].querySelector('input[type=radio]').value === param.afterDelete)
    )
      return fail('删除后原记录仍在邮政地址簿，请核对');
    const exact = records.filter((r) => r.cells[1].textContent.trim() === a.name);
    // Pagination belongs to the unfiltered address book. Only act on this name search.
    if (!records.length) {
      // M060400 omits the count and message entirely for an empty address book search.
      const emptyTable = keyword && nodes('table.border').some((table) => {
        if (table.rows.length !== 1) return false;
        const cells = table.rows[0].cells;
        return ['選択', '氏名', '住所'].every((label, i) =>
          cells[i]?.tagName === 'TH' && text(cells[i]) === label
        );
      });
      if (!emptyTable && !/(?:^|[^0-9])0件|該当.*ありません|見つかりません|該当.*なし/.test(body)) return null;
      if (param === 'choose') return fail('新增后未搜索到收件人，请核对邮政地址簿');
      return click(recipient) === 'ok' ? 'add' : null;
    }
    if (param === 'choose') {
      if (exact.length !== 1) return fail('新增收件人未能唯一匹配');
      // Japan Post truncates the address column. Only the full name identifies the row.
      const input = exact[0].cells[0].querySelector('input[type=radio][name=sel]');
      if (!input || input.disabled || !input.getAttribute('value')) return fail('收件地址选项不可用');
      if (!input.checked) input.click();
      if (!input.checked) return fail('收件人选择失败');
      return { selectedId: input.value };
    }
    for (const row of exact) {
      const del = button('削除', row);
      if (!del) continue;
      const id = row.cells[0].querySelector('input[type=radio][name=sel]')?.value || '';
      click(del);
      return { deleting: id };
    }
    return click(recipient) === 'ok' ? 'add' : null;
  }
  if (action === 'deleteDialog') {
    // M060400 shows a separate confirmation page before returning to the list.
    const confirmation = /お届け先の削除|以下のお届け先を削除します/.test(body) ||
      nodes('img[alt*="お届け先の削除"]').length;
    if (!recipient && confirmation) {
      const names = rows.filter((r) => r.cells.length > 1 && text(r.cells[0]) === 'お名前');
      if (names.length !== 1 || names[0].cells[1].textContent.trim() !== a.name)
        return fail('邮政删除确认页姓名与本单不符，已停止删除');
      // The list uses del. The detail page uses update for deletion and back for cancellation.
      const box = names[0].closest('.boxMain');
      const confirm = box && button('削除', box);
      if (!confirm) return fail('未找到唯一的邮政删除确认按钮');
      if (!/^\s*submitCommand\(\s*(['"])update\1\s*\)\s*;?\s*$/.test(confirm.getAttribute('onclick')))
        return fail('邮政删除确认按钮指令不符，已停止删除');
      return click(confirm);
    }
    const dialog = nodes('[role=dialog],.ui-dialog,.modal').find((d) => /削除/.test(text(d)));
    if (dialog) return click(button(/^(OK|はい|削除する)$/, dialog));
    if (!recipient && /削除.*(ますか|よろしい)/.test(body)) return click(button(/^(はい|削除する|OK)$/));
    // A slow transition may still show the row we just clicked.
    if (recipient && param && nodes('input[type=radio][name=sel]').some((el) => el.value === param)) return null;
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
  if (action === 'typeReady' || action === 'type') {
    if (redir) return fail('邮政网站繁忙，未进入物流方式页面');
    if (nodes('form#M010000 input[type=password]').length) return fail('邮政已返回登录页，请检查登录状态');
    const error = nodes('.errorMessage').find((el) => text(el));
    if (error) return fail('邮政收件地址错误：' + error.innerText.trim().slice(0, 140));
    if (recipient || !body.includes('発送種別の選択')) return null;
    if (action === 'typeReady') return 'ok';
    const kind = job.method === 'EMS' ? /^EMS\(物品\)/ : '国際小包';
    return click(button(kind));
  }
  if (action === 'transport') return click(button(job.method === '航空' ? '航空便' : '船便'));
  // Each itemAdd2 can reload the form and clear the declaration. Ignore the
  // hidden __checkbox_ShippingBean.danger field and unrelated checkboxes.
  function confirmDanger() {
    const boxes = nodes('input[type=checkbox][name="ShippingBean.danger"]');
    if (boxes.length !== 1 || boxes[0].matches(':disabled')) return false;
    const box = boxes[0];
    if (!box.checked) box.click();
    return box.isConnected && box.checked && !box.matches(':disabled');
  }
  if (['item', 'itemSaved', 'declaration', 'date'].includes(action)) {
    const error = nodes('.errorMessage').find((el) => text(el));
    if (error) {
      const item = Number.isInteger(param) && job.items[param];
      if (item && /より具体的な品名/.test(text(error)))
        return fail('第' + (param + 1) + '件「' + item.name + '」需要更具体的英文品名，请按实际物品修改');
      return fail('邮政填写错误：' + error.innerText.trim().slice(0, 140));
    }
  }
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
    if (!confirmDanger()) return fail('危险品确认框未勾选，已停止提交物品');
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
    if (added.length !== job.items.length) return null;
    if (!confirmDanger()) return fail('危险品确认框未勾选，已停止进入下一步');
    return next();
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
      return fail('邮政页面无法选择发货日期 ' + param + '，请核对');
    if (job.method !== 'EMS' && !radio(/^取扱方法/, '返送')) return null;
    return 'ok';
  }
  if (action === 'returnRoute') return radio(/^輸送種別/, '最も経済的な線路') ? 'ok' : null;
  if (action === 'dispatch') {
    if (!rowFor(/^発送予定日/)) return null;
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
    if (!expected.every((v) => body.includes(v))) return fail('确认页运输方式不符');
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

function postageDispatchDate(selected, now = Date.now()) {
  if (selected == null) return postageTomorrow(now);
  const today = new Date(now + 9 * 3600000).toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(selected) || selected < today)
    throw Error('指定发货日期 ' + selected + ' 已过期或无效，请核对后重新建单');
  return selected.split('-').map(Number).join('/');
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
      // selAddr() blocks on a native EMS coverage notice for some destinations.
      if (
        method === 'Page.javascriptDialogOpening' &&
        state.advancingRecipient &&
        (data.type === 'alert' || data.type === 'confirm') &&
        /^https:\/\/(www\.)?int-mypage\.post\.japanpost\.jp\/mypage\/M060[048]00\.do(?:[?#]|$)/.test(data.url) &&
        /^選択された国・地域は[、,]?EMSの取扱地域が限られますので[、,]?事前にご確認ください[。.]?(?:取扱地域:?.*)?$/.test(
          data.message.normalize('NFKC').replace(/\s/g, '')
        )
      ) {
        await send('Page.handleJavaScriptDialog', { accept: true });
        return;
      }
      // Dismiss only the known validation alert so the field-level message can be read.
      if (
        method === 'Page.javascriptDialogOpening' &&
        state.enteringItems &&
        data.type === 'alert' &&
        /^内容にエラーがあります[。！!]?$/.test(data.message.trim()) &&
        /^https:\/\/(www\.)?int-mypage\.post\.japanpost\.jp\/mypage\/M060[48]00\.do(?:[?#]|$)/.test(data.url)
      ) {
        state.itemInputError = true;
        await send('Page.handleJavaScriptDialog', { accept: true });
        return;
      }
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
  } catch {
    await state.close();
    state.close = async () => {};
    return state;
  }
  try {
    await send('Network.enable', { maxResourceBufferSize: 22000000, maxTotalBufferSize: 30000000 });
    await send('Network.setCacheDisabled', { cacheDisabled: true });
  } catch {
    // PDF capture is optional. Keep the session for postal dialogs.
  }
  return state;
}

// Only a tab created by this worker is recorded here. Never look up tabs by URL.
async function closeIdlePostageTab() {
  const { shippingTab: id } = await chrome.storage.session.get('shippingTab');
  if (!Number.isInteger(id)) return;
  const tab = await chrome.tabs.get(id).catch(() => null);
  const postal = /^https:\/\/(www\.)?int-mypage\.post\.japanpost\.jp\/mypage\//;
  if (tab && postal.test(tab.url) && (!tab.pendingUrl || postal.test(tab.pendingUrl))) {
    await chrome.tabs.remove(id);
  }
  await chrome.storage.session.remove('shippingTab');
}

async function executePostage(job, api, serviceYahooQueue) {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const { shipmentId, claimToken, ...form } = job;
  let tab,
    watch,
    heartbeat,
    loginPending = false,
    previousTab,
    invalid = false,
    registrationStarted = false,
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
    let missingFields;
    let emptyChecks = 0;
    const loginAttempt = {};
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
      let script = { func: postagePage, args: [action, form, param] };
      if (action === 'openSender') script = { world: 'MAIN', func: openPostageSender, args: [] };
      if (action === 'advanceRecipient')
        script = { world: 'MAIN', func: advancePostageRecipient, args: [param] };
      let timer;
      const result = await Promise.race([
        action === 'submitLogin'
          ? runPostageLogin(tab.id, () => invalid || Date.now() >= deadline, loginAttempt)
          : chrome.scripting.executeScript({ target: { tabId: tab.id }, ...script }),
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
      if (watch?.itemInputError && (action === 'itemSaved' || action === 'date'))
        throw Error('邮政提示申报内容有误，请检查物品页面的红字提示');
      missingFields = action === 'submitLogin' &&
        ({ missingPassword: '密码', missingEmail: '邮箱', missingBoth: '邮箱和密码' })[value];
      if (missingFields && ++emptyChecks === 4 && !state.active) {
        // Give Chrome a visible tab once if background autofill hasn't completed.
        // Don't focus the OS window or send synthetic input.
        const [active] = await chrome.tabs.query({ windowId: state.windowId, active: true });
        if (active && active.id !== tab.id) {
          previousTab = active;
          await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
        }
      }
      if (value && !missingFields && !(action === 'menu' && value === param)) {
        if (action !== 'pdf' && action !== 'submitLogin') await wait(360);
        return value;
      }
      await wait(450);
    }
    if (action === 'loginJapanese') throw Error('切换日语后未等到日文登录页，请检查邮政页面');
    if (missingFields) throw Error('邮政表单的' + missingFields + '仍为空，未点击登录。请运行 setup-postage-login.bat 设置邮政账号');
    if (action === 'submitLogin') throw Error('邮政日文登录表单或登录脚本未就绪，请核对页面');
    if (action === 'senderReady') throw Error('执行「送り状作成」后未检测到寄件人选择页，请检查邮政页面提示');
    if (action === 'typeReady') throw Error('执行收件地址「次へ」后未进入物流方式页，请检查邮政页面提示');
    if (action === 'menu' && param === 'login')
      throw Error('提交登录后未进入邮政菜单，请检查网络、登录提示及浏览器弹窗');
    throw Error('页面等待超时，请核对 ' + step + ' (' + action + ')');
  }
  async function menu() {
    let previous = null;
    let loginSubmitted = false;
    for (let i = 0; i < 6; i++) {
      const state = await page('menu', previous, previous === 'login' ? 75000 : 45000);
      if (state === 'ready') {
        loginPending = false;
        if (previousTab) {
          const current = await chrome.tabs.get(tab.id);
          const prior = await chrome.tabs.get(previousTab.id).catch(() => null);
          if (current.active && prior && prior.windowId === current.windowId)
            await chrome.tabs.update(prior.id, { active: true }).catch(() => {});
          previousTab = null;
        }
        return;
      }
      if (state === 'login') {
        loginPending = true;
        if (loginSubmitted) throw Error('邮政再次要求登录，请核对账号及页面提示');
        if (await page('loginLanguage') === 'switching') await page('loginJapanese', null, 60000);
        await page('submitLogin', null, 30000);
        loginSubmitted = true;
      } else {
        if (state === 'busy') await wait(10000);
        await page('click', state === 'busy' ? 'ログインページへ戻る' : '新しく作成する');
      }
      previous = state;
      await wait(800);
    }
    throw Error('邮政网站繁忙，请稍后重试');
  }
  try {
    // Reject an expired date before touching the postal address book.
    if (job.dispatchDate != null) postageDispatchDate(job.dispatchDate);
    await progress(step);
    heartbeat = setInterval(
      () =>
        status('heartbeat').catch(() => {
          invalid = true;
        }),
      18000
    );
    const { shippingTab, shippingLoginTab } = await chrome.storage.session.get(['shippingTab', 'shippingLoginTab']);
    const prior = shippingLoginTab || shippingTab;
    const last = prior && (await chrome.tabs.get(prior).catch(() => null));
    if (shippingLoginTab) await chrome.storage.session.remove('shippingLoginTab');
    const menuPage = /^https:\/\/(www\.)?int-mypage\.post\.japanpost\.jp\/mypage\/M010100\.do(?:[?#]|$)/;
    const loginPage = /^https:\/\/(www\.)?int-mypage\.post\.japanpost\.jp\/mypage\/M010000\.do(?:[?#]|$)/;
    if (last && !last.pendingUrl && (menuPage.test(last.url) || (shippingLoginTab && loginPage.test(last.url)))) {
      tab = last;
      loginPending = !!shippingLoginTab;
      if (shippingTab) await chrome.storage.session.remove('shippingTab');
    } else {
      if (shippingTab) await closeIdlePostageTab();
      tab = await chrome.tabs.create({
        url: 'https://www.int-mypage.post.japanpost.jp/mypage/M010000.do?request_locale=ja',
        active: false
      });
    }
    await menu();
    // Only the shipping workflow needs the dialog and PDF listeners.
    watch = await watchPostageTab(tab.id);
    await progress('打开送り状作成');
    await page('openSender');
    await page('senderReady');
    await progress('默认寄件人');
    await page('sender');
    await progress('核对邮政地址簿');
    await page('search');
    let afterDelete = '';
    for (let i = 0; ; i++) {
      if (i >= 100) throw Error('请人工核对重名地址');
      await status('heartbeat');
      watch.allowDelete = true;
      try {
        const result = await page('results', afterDelete ? { afterDelete } : 'clean');
        if (result === 'add') break;
        if (typeof result.deleting !== 'string') throw Error('邮政地址簿返回结果异常');
        afterDelete = result.deleting;
        await progress('确认删除同名地址');
        await page('deleteDialog', afterDelete);
      } finally {
        watch.allowDelete = false;
      }
      await progress('核对邮政地址簿');
    }
    await progress('新增收货地址');
    await page('address');
    await page('addressConfirm');
    await progress('确认收件地址');
    await page('search');
    watch.advancingRecipient = true;
    try {
      const { selectedId } = await page('results', 'choose');
      await page('advanceRecipient', selectedId);
      await page('typeReady');
    } finally {
      watch.advancingRecipient = false;
    }
    await progress('选择物流方式');
    await page('type');
    if (job.method !== 'EMS') await page('transport');
    watch.enteringItems = true;
    for (let i = 0; i < job.items.length; i++) {
      await progress('申报物品 ' + (i + 1) + '/' + job.items.length);
      await page('item', i);
      await page('itemSaved', i);
    }
    await page('declaration');
    await progress('填写发货日期');
    const date = postageDispatchDate(job.dispatchDate);
    await page('date', date);
    watch.enteringItems = false;
    if (job.method !== 'EMS') await page('returnRoute');
    await page('dispatch');
    await progress('核对确认页');
    await page('verify', date);
    if (job.dispatchDate != null) postageDispatchDate(job.dispatchDate);
    step = '提交邮政登记';
    await status('submit');
    registrationStarted = true;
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
    await watch.close();
    watch = null;
    await page('click', '印刷終了');
    await menu();
  } catch (e) {
    if (!complete) await status('failed', { error: e.message }).catch(() => {});
    console.warn('[Shipping]', shipmentId, step, complete ? '面单已保存，需重新登录' : '已暂停，请在后台核对');
  } finally {
    clearInterval(heartbeat);
    if (watch) await watch.close();
    // An uncertain registration or an unsaved PDF may need manual recovery.
    if (tab && loginPending)
      await chrome.storage.session.set({ shippingLoginTab: tab.id });
    else if (tab && (complete || !registrationStarted))
      await chrome.storage.session.set({ shippingTab: tab.id });
  }
}
globalThis.executePostage = executePostage;
globalThis.closeIdlePostageTab = closeIdlePostageTab;
if (typeof module !== 'undefined')
  module.exports = { submitPostageLogin, fillPostageLogin, openPostageSender, advancePostageRecipient, postagePage, postageTomorrow, postageDispatchDate, executePostage };
