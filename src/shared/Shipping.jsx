import React, { useEffect, useRef, useState } from 'react';
import './shipping.css';

const blankItem = { name: '', price: '', qty: '' };
const format = (n) => Number(n).toLocaleString('zh-CN');
const describe = (a) => [a.country, a.line1, a.line2, a.line3].filter(Boolean).join(' ');
const stages = {
  queued: '排队中',
  working: '制单中',
  submitting: '提交中',
  registered: '已注册',
  tracking: '保存面单',
  failed: '制单中断',
  review: '请核对邮政登记'
};
const lines = {
  label: '地址名称（选填）',
  name: '姓名',
  country: '国家／地区',
  line1: '地址 1（选填）',
  line2: '地址 2',
  line3: '地址 3',
  phone: '电话'
};

function AddressBook({ options, request, run, refresh, choose }) {
  const [draft, setDraft] = useState(null);
  async function save(data) {
    const result = await request('/addresses' + (data.id ? '/' + data.id : ''), data.id ? 'PUT' : 'POST', data);
    setDraft(null);
    await refresh(result.id);
  }
  if (draft)
    return (
      <form
        className="ship-panel"
        onSubmit={(e) => {
          e.preventDefault();
          run(() => save(draft));
        }}
      >
        <h3>{draft.id ? '修改' : '新增'}收货地址</h3>
        <div className="ship-grid ship-address-fields">
          {Object.entries(lines).map(([k, label]) => {
            const props = { value: draft[k] || '', onChange: (e) => setDraft({ ...draft, [k]: e.target.value }) };
            return (
              <label key={k}>
                {label}
                {k === 'country' ? (
                  <select {...props}>
                    {options.countries.map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </select>
                ) : (
                  <input
                    {...props}
                    maxLength={250}
                    type={k === 'phone' ? 'tel' : 'text'}
                    required={!['label', 'line1'].includes(k)}
                  />
                )}
              </label>
            );
          })}
        </div>
        <label>
          <input
            type="checkbox"
            checked={!!draft.preferred}
            onChange={(e) => setDraft({ ...draft, preferred: e.target.checked })}
          />{' '}
          设为默认地址
        </label>
        <div className="ship-bar">
          <button type="button" onClick={() => setDraft(null)}>
            取消
          </button>
          <button className="main">保存地址</button>
        </div>
      </form>
    );
  return (
    <div>
      <div className="ship-bar">
        <strong>收货地址 · {options.addresses.length}</strong>
        <button
          className="main"
          onClick={() => setDraft({ country: '中国', preferred: !options.addresses.length })}
        >
          ＋ 新增地址
        </button>
      </div>
      {options.addresses.map((a) => (
        <div className="ship-panel" key={a.id}>
          <strong>
            {a.label && a.label + ' · '}
            {a.name}　{a.phone}
          </strong>{' '}
          {a.preferred && <em>默认</em>}
          <p>{describe(a)}</p>
          <div className="ship-bar">
            {choose && (
              <button className="main" onClick={() => choose(a.id)}>
                使用此地址
              </button>
            )}
            {!a.preferred && <button onClick={() => run(() => save({ ...a, preferred: true }))}>设为默认</button>}
            <button onClick={() => setDraft(a)}>编辑</button>
            <button
              className="danger"
              onClick={() =>
                window.confirm('删除该收货地址？已创建的发货单不受影响。') &&
                run(async () => {
                  await request('/addresses/' + a.id, 'DELETE');
                  await refresh();
                })
              }
            >
              删除
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

function Composer({ owner, staff, request, run, done, bookOnly }) {
  const [options, setOptions] = useState();
  const [book, setBook] = useState(bookOnly);
  const [aid, setAid] = useState(0);
  const [method, setMethod] = useState('EMS');
  const [box, setBox] = useState('');
  const [remark, setRemark] = useState('');
  const [dispatchDate, setDispatchDate] = useState('');
  const [items, setItems] = useState([]);
  const [input, setInput] = useState(blankItem);
  const [editing, setEditing] = useState(-1);
  const [requestKey] = useState(
    () => globalThis.crypto?.randomUUID?.() || Date.now() + '-' + Math.random().toString(16).slice(2)
  );
  const name = useRef();
  async function refresh(preferred) {
    const next = await request('/options');
    setOptions(next);
    if (staff && next.dispatchDates) {
      setDispatchDate((date) => next.dispatchDates.includes(date) ? date : next.dispatchDates[1]);
    }
    setAid(preferred || next.addresses.find((a) => a.id === aid)?.id || next.addresses[0]?.id || 0);
    if (!next.addresses.length) setBook(true);
  }
  useEffect(() => {
    run(() => refresh());
  }, [owner]);
  if (!options) return <p>正在读取收货资料…</p>;
  const address = options.addresses.find((a) => a.id === aid);
  function confirmItem(e) {
    e.preventDefault();
    const row = { name: input.name.trim(), price: Number(input.price), qty: Number(input.qty) };
    if (!row.name || ![row.price, row.qty].every((n) => Number.isSafeInteger(n) && n > 0))
      return window.alert('请填写物品名称、正整数单价和数量');
    setItems(editing < 0 ? [...items, row] : items.map((i, n) => (n === editing ? row : i)));
    setInput(blankItem);
    setEditing(-1);
    name.current.focus();
  }
  if (book)
    return (
      <>
        {!bookOnly && <button onClick={() => setBook(false)}>返回制单</button>}
        <AddressBook
          {...{ options, request, run, refresh }}
          choose={
            !bookOnly
              ? (key) => {
                  setAid(key);
                  setBook(false);
                }
              : null
          }
        />
      </>
    );
  const total = items.reduce((sum, i) => sum + i.price * i.qty, 0);
  const count = items.reduce((sum, i) => sum + i.qty, 0);
  async function submit() {
    if (!address) throw Error('请先选择地址');
    if (editing >= 0 || Object.values(input).some(Boolean)) throw Error('请先确认或清空正在输入的物品');
    if (!items.length) throw Error('请添加申报物品');
    if (
      !window.confirm(
        '提交后将按本单资料生成邮政面单。\n' +
          address.name +
          ' · ' +
          method +
          (staff && dispatchDate ? ' · 发货日期 ' + dispatchDate + '（日本时间）' : '') +
          ' · ' +
          count +
          ' 件 · ' +
          format(total) +
          ' 円'
      )
    )
      return;
    try {
      await request('/orders', 'POST', {
        requestKey,
        addressId: aid,
        address,
        method,
        box: box ? Number(box) : null,
        remark,
        ...(staff && dispatchDate ? { dispatchDate } : {}),
        items
      });
    } catch (e) {
      if (/已占用|地址已变更|发货日期须/.test(e.message)) {
        await refresh();
        setBox('');
      }
      throw e;
    }
    done();
  }
  return (
    <div className="ship-panel">
      <div className="ship-bar">
        <b>收货地址</b>
        <button onClick={() => setBook(true)}>管理地址</button>
      </div>
      <select aria-label="收货地址" value={aid} onChange={(e) => setAid(Number(e.target.value))}>
        {options.addresses.map((a) => (
          <option key={a.id} value={a.id}>
            {a.preferred ? '默认 · ' : ''}
            {a.label && a.label + ' · '}
            {a.name} · {describe(a)}
          </option>
        ))}
      </select>
      {address && (
        <p>
          {address.name}　{address.phone}
          <br />
          {describe(address)}
        </p>
      )}
      <div className={staff ? 'ship-grid ship-dispatch' : 'ship-grid'}>
        <label>
          物流方式
          <select value={method} onChange={(e) => setMethod(e.target.value)}>
            {options.methods.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
        </label>
        <label>
          箱号
          <select value={box} onChange={(e) => setBox(e.target.value)}>
            <option value="">不选</option>
            {options.boxes.map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        {staff && options.dispatchDates && (
          <label>
            发货日期（日本时间）
            <select value={dispatchDate} onChange={(e) => setDispatchDate(e.target.value)}>
              {options.dispatchDates.map((date, i) => (
                <option key={date} value={date}>
                  {date}{i === 0 ? '（今天）' : i === 1 ? '（明天）' : ''}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <label>
        备注
        <input
          placeholder="选填，仅在发货单列表显示"
          maxLength={250}
          value={remark}
          onChange={(e) => setRemark(e.target.value)}
        />
      </label>
      <h3>申报物品</h3>
      {items.map((i, n) => (
        <div key={n} className="ship-bar item">
          <b>{i.name}</b>
          <span>
            {format(i.price)} 円 × {i.qty}
          </span>
          <button
            onClick={() => {
              setInput(i);
              setEditing(n);
              name.current.focus();
            }}
          >
            编辑
          </button>
          <button
            className="danger"
            disabled={editing >= 0}
            onClick={() => {
              setItems(items.filter((_, k) => k !== n));
            }}
          >
            删除
          </button>
        </div>
      ))}
      <form className="ship-entry" onSubmit={confirmItem}>
        {['name', 'price', 'qty'].map((k, n) => (
          <label key={k}>
            {['物品名称', '单价 (円)', '数量'][n]}
            <input
              required
              ref={n === 0 ? name : null}
              inputMode={n ? 'numeric' : 'text'}
              value={input[k]}
              maxLength={n ? 10 : 250}
              onChange={(e) => setInput({ ...input, [k]: e.target.value })}
            />
          </label>
        ))}
        <button className="main">{editing >= 0 ? '更新' : '确认'}</button>
      </form>
      <div className="ship-bar">
        <strong>
          共 {count} 件　合计 {format(total)} 円
        </strong>
        <button
          onClick={() => {
            setInput(blankItem);
            setEditing(-1);
          }}
        >
          清空输入
        </button>
      </div>
      {options.recent.length > 0 && (
        <>
          <small>最近使用 · 点选填入</small>
          <div className="ship-recent">
            {options.recent.map((i) => (
              <button
                key={i.name}
                onClick={() => {
                  setInput(i);
                  name.current.focus();
                }}
              >
                {i.name} · {format(i.price)} 円 × {i.qty}
              </button>
            ))}
          </div>
        </>
      )}
      <div className="ship-bar">
        <button className="main" onClick={() => run(submit)}>
          确认创建
        </button>
      </div>
    </div>
  );
}

function PdfButton({ request, row, run }) {
  return (
    <button
      title="打开或下载 PDF"
      aria-label="打开 PDF"
      onClick={() =>
        run(async () => {
          const tab = window.open('about:blank', '_blank');
          try {
            const file = await request('/orders/' + row.id + '/pdf');
            const url = URL.createObjectURL(file);
            if (tab) {
              tab.opener = null;
              tab.location.replace(url);
            } else {
              const a = document.createElement('a');
              a.href = url;
              a.download = row.tracking + '.pdf';
              a.click();
            }
            setTimeout(() => URL.revokeObjectURL(url), 120000);
          } catch (e) {
            tab?.close();
            throw e;
          }
        })
      }
    >
      <svg width="18" height="21" viewBox="0 0 18 21" fill="none" style={{ verticalAlign: 'middle' }}>
        <path d="M2 1H11L16 6V20H2Z M11 1V6H16" stroke="#cf3b34" strokeWidth="1.5" />
        <text x="3" y="15" fontSize="7" fontWeight="bold" fill="#cf3b34">
          PDF
        </text>
      </svg>
    </button>
  );
}

export default function ShippingPage({ staff = false, owner = '', back, UserPicker, BatchPrint }) {
  const [screen, setScreen] = useState('list');
  const [uid, setUid] = useState(owner);
  const [users, setUsers] = useState([]);
  const [filters, setFilters] = useState({});
  const [query, setQuery] = useState({});
  const [page, setPage] = useState(1);
  const [data, setData] = useState({ rows: [], states: [], total: 0 });
  const [chosen, setChosen] = useState([]);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false),
    serial = useRef(0);
  const token = useRef(localStorage.getItem('token')).current;
  async function request(path, method = 'GET', body) {
    if (localStorage.getItem('token') !== token || (!staff && owner !== localStorage.getItem('actingUserId')))
      throw Error('账号已切换，请刷新');
    const url = new URL('/api/' + (staff ? 'admin' : 'task') + '/shipping' + path, window.location.origin);
    if (uid) url.searchParams.set(staff ? 'user' : 'acting_user_id', uid);
    const binary = body instanceof Blob;
    const response = await fetch(url, {
      method,
      headers: {
        Authorization: 'Bearer ' + token,
        ...(body ? { 'Content-Type': binary ? 'application/pdf' : 'application/json' } : {})
      },
      body: binary ? body : JSON.stringify(body)
    });
    if (!response.ok) throw Error((await response.json().catch(() => null))?.error || '请求失败，请刷新重试');
    return path.endsWith('/pdf') ? response.blob() : response.json();
  }
  async function run(fn) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setNotice('');
    try {
      await fn();
    } catch (e) {
      setNotice(e.message);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function load() {
    const seq = ++serial.current;
    const next = await request('/orders?' + new URLSearchParams({ ...query, page }));
    if (seq === serial.current) {
      if (page > 1 && !next.rows.length) {
        setPage(Math.max(1, Math.ceil(next.total / 30)));
        setChosen([]);
      } else {
        setData({ ...next, page, query });
        setChosen((ids) => ids.filter((id) => next.rows.some((r) => r.id === id)));
      }
    }
  }
  useEffect(() => {
    if (screen !== 'list') return;
    load().catch((e) => setNotice(e.message));
    const timer = setInterval(() => {
      if (!document.hidden && !lock.current) load().catch(() => {});
    }, 15000);
    return () => {
      clearInterval(timer);
      serial.current++;
    };
  }, [screen, page, query]);
  useEffect(() => {
    if (staff)
      request('/users')
        .then((list) => setUsers(list.filter((user) => Number(user.user_level || 1) < 3)))
        .catch((e) => setNotice(e.message));
  }, []);
  function go(next) {
    setScreen(next);
    setChosen([]);
    setNotice('');
    if (staff) setUid('');
  }
  function done() {
    go('list');
    setPage(1);
    setFilters({});
    setQuery({});
  }
  function toggle(id) {
    setChosen(chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id]);
  }
  function mark(status) {
    if (window.confirm('将选中的 ' + chosen.length + ' 张发货单标记为' + data.states[status] + '？'))
      run(async () => {
        await request('/advance', 'POST', { ids: chosen, status });
        setChosen([]);
        await load();
      });
  }
  async function remove(row) {
    if (
      !window.confirm(
        '删除 #' +
          row.id +
          ' ' +
          row.address.name +
          ' 的发货单及文件并释放箱号？\n已登记的邮政面单无法通过此操作撤销，纸质面单请作废。'
      )
    )
      return;
    const result = await request('/orders/' + row.id, 'DELETE');
    if (result.pending) setNotice('已删单，文件正在等待清理');
    setChosen([]);
    await load();
  }
  function recover(row, file) {
    const tracking = window.prompt('请先核对邮政原面单，输入对应物流单号', row.tracking || '');
    if (tracking && file)
      run(async () => {
        await request('/' + row.id + '/recover?tracking=' + encodeURIComponent(tracking.trim()), 'POST', file);
        await load();
      });
  }
  const all = data.rows.map((r) => r.id);
  const allChosen = all.length > 0 && all.every((id) => chosen.includes(id));
  const checkable = (s) =>
    chosen.length > 0 && chosen.every((key) => data.rows.some((r) => r.id === key && r.status === s));
  return (
    <section className="shipping-ui">
      <fieldset disabled={busy}>
        <div className="ship-tabs">
          <button className={screen !== 'addresses' ? 'selected' : ''} onClick={() => go('list')}>
            发货单管理
          </button>
          <button className={screen === 'addresses' ? 'selected' : ''} onClick={() => go('addresses')}>
            地址管理
          </button>
          {back && <button onClick={back}>返回</button>}
        </div>
        {notice && (
          <div role="alert" className="ship-error" ref={(node) => node?.scrollIntoView({ block: 'nearest' })}>
            {notice}
          </div>
        )}
        {screen !== 'list' ? (
          <>
            <div className="ship-bar">
              <h3>{screen === 'new' ? '创建发货单' : '地址管理'}</h3>
              <button onClick={() => go('list')}>返回列表</button>
            </div>
            {staff && (
              <UserPicker
                key={screen}
                users={users}
                value={uid}
                disabled={busy}
                onChange={(id) => {
                  setUid(id);
                  setNotice('');
                }}
              />
            )}
            {uid && (
              <Composer
                key={uid + screen}
                owner={uid}
                staff={staff}
                request={request}
                run={run}
                done={done}
                bookOnly={screen === 'addresses'}
              />
            )}
          </>
        ) : (
          <>
            {staff && (
              <form
                className="ship-bar filter"
                onSubmit={(e) => {
                  e.preventDefault();
                  setPage(1);
                  setQuery({ ...filters });
                  setChosen([]);
                }}
              >
                {['username', 'box', 'tracking'].map((k, n) => (
                  <input
                    key={k}
                    placeholder={['用户名', '箱号', '物流单号'][n]}
                    value={filters[k] || ''}
                    onChange={(e) => setFilters({ ...filters, [k]: e.target.value })}
                  />
                ))}
                <select
                  aria-label="状态"
                  value={filters.status || ''}
                  onChange={(e) => setFilters({ ...filters, status: e.target.value })}
                >
                  <option value="">全部状态</option>
                  {data.states.map((s, i) => (
                    <option key={s} value={i}>
                      {s}
                    </option>
                  ))}
                </select>
                <button>查询</button>
                <button type="button" onClick={done}>
                  重置
                </button>
              </form>
            )}
            <div className="ship-bar">
              <button className="main" onClick={() => go('new')}>
                ＋ 创建发货单
              </button>
              {staff && (
                <>
                  <button disabled={!checkable(1)} onClick={() => mark(2)}>
                    标记已打印
                  </button>
                  <button disabled={!checkable(2)} onClick={() => mark(3)}>
                    标记已发货
                  </button>
                </>
              )}
              <button onClick={() => run(load)}>刷新</button>
              {staff && BatchPrint && (
                <BatchPrint rows={data.rows.filter((row) => chosen.includes(row.id))} request={request} run={run} />
              )}
              {staff && (
                <div className="ship-mobile-selection">
                  <button
                    type="button"
                    disabled={!all.length || allChosen || data.page !== page || data.query !== query}
                    onClick={() => setChosen(all)}
                  >
                    全选当前页
                  </button>
                  <button type="button" disabled={!chosen.length} onClick={() => setChosen([])}>
                    取消全选
                  </button>
                </div>
              )}
            </div>
            {data.rows.length > 0 ? (
              <table>
                <thead>
                  <tr>
                    {staff && (
                      <>
                        <th>
                          <input
                            type="checkbox"
                            aria-label="全选当前页"
                            checked={allChosen}
                            onChange={(e) => setChosen(e.target.checked ? all : [])}
                          />
                        </th>
                        <th>用户名</th>
                      </>
                    )}
                    {['收货人', '物流方式', '箱号', '备注', '商品信息', '物流单号', '状态', '更新时间', 'PDF', '操作'].map(
                      (s) => (
                        <th key={s}>{s}</th>
                      )
                    )}
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((r) => (
                    <tr key={r.id}>
                      {staff && (
                        <>
                          <td>
                            <input
                              type="checkbox"
                              aria-label={'选择 #' + r.id}
                              checked={chosen.includes(r.id)}
                              onChange={() => toggle(r.id)}
                            />
                          </td>
                          <td>{r.username}</td>
                        </>
                      )}
                      <td>
                        <details>
                          <summary>{r.address.name}</summary>
                          {describe(r.address)}
                          <br />
                          {r.address.phone}
                        </details>
                      </td>
                      <td>
                        {r.method}
                        {staff && r.dispatch_date && <small>发货日期 {r.dispatch_date}</small>}
                      </td>
                      <td>{r.box && r.box + ' 号箱'}</td>
                      <td className="ship-remark">{r.remark}</td>
                      <td className="goods">
                        {r.items.map((i, n) => (
                          <div key={n}>
                            {i.name} · {format(i.price)} 円 × {i.qty}
                          </div>
                        ))}
                      </td>
                      <td>
                        {r.tracking && (
                          <a
                            className="ship-tracking-link"
                            href={'https://www.post.japanpost.jp/receive/tracking/result.php?' + new URLSearchParams({
                              reqCodeNo1: r.tracking,
                              searchKind: 'S002',
                              locale: 'ja'
                            })}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            {r.tracking}
                          </a>
                        )}
                      </td>
                      <td>
                        <em className={'s' + r.status}>{data.states[r.status]}</em>
                        {staff && r.stage && (
                          <small>{[stages[r.stage], r.step, r.error].filter(Boolean).join(' · ')}</small>
                        )}
                      </td>
                      <td>{new Date(r.updated_at).toLocaleString('zh-CN', { hour12: false })}</td>
                      <td>{r.pdf && <PdfButton {...{ request, row: r, run }} />}</td>
                      <td>
                        {staff && r.stage === 'failed' && (
                          <button
                            onClick={() =>
                              run(async () => {
                                await request('/' + r.id + '/retry', 'POST');
                                await load();
                              })
                            }
                          >
                            重新排队
                          </button>
                        )}
                        {staff && r.stage === 'review' && (
                          <label className="recover">
                            补传原件
                            <input
                              type="file"
                              hidden
                              accept="application/pdf"
                              onChange={(e) => {
                                recover(r, e.target.files[0]);
                                e.target.value = '';
                              }}
                            />
                          </label>
                        )}
                        {r.status < (staff ? 3 : 2) && (
                          <button className="danger" onClick={() => run(() => remove(r))}>
                            删除
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="ship-panel">暂无发货单</p>
            )}
            <div className="ship-bar">
              <small>
                共 {data.total} 单 · 第 {page} 页
              </small>
              <button
                disabled={page === 1}
                onClick={() => {
                  setChosen([]);
                  setPage(page - 1);
                }}
              >
                上一页
              </button>
              <button
                disabled={page * 30 >= data.total}
                onClick={() => {
                  setChosen([]);
                  setPage(page + 1);
                }}
              >
                下一页
              </button>
            </div>
          </>
        )}
      </fieldset>
    </section>
  );
}
