import { getProductItemUrl } from './utils/productUrl';
import { useEffect, useRef, useState } from 'react';
import { Button, Card, DatePicker, Form, Input, Modal, Select, Space, Table, Tag, Typography, message } from 'antd';
import { fetchAdminJson } from './utils/auth';
import { buildMessageReadCsv } from './messageReadCsv';

const MESSAGE_PROCESSING_TIMEOUT_MS = 180000;
const MESSAGE_REFRESH_INTERVAL_MS = 2000;

const ORDER_STATUS_OPTIONS = [
  { value: 'paused', label: '暂停' },
  { value: 'pending_payment', label: '待支付' },
  { value: 'waiting_shipping', label: '等待运费' },
  { value: 'pending_bundle', label: '待同捆' },
  { value: 'bundle_completed', label: '同捆完了' },
  { value: 'pending_settlement', label: '待结算' },
  { value: 'pending_shipment', label: '待发货' },
  { value: 'pending_receipt', label: '待收货' },
  { value: 'completed', label: '完了' },
  { value: 'cancelled', label: '取消' }
];

function formatDateTime(value: string | null | undefined) {
  if (!value) return '-';
  const raw = String(value).trim();
  const date = new Date(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw) ? raw.replace(' ', 'T') + 'Z' : raw);
  if (Number.isNaN(date.getTime())) return raw;
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).formatToParts(date);
  const map = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${map.year}-${map.month}-${map.day} ${map.hour}:${map.minute}:${map.second}`;
}

function formatDateOnly(value: any) {
  if (!value) return '';
  if (typeof value.format === 'function') return value.format('YYYY-MM-DD');
  const text = String(value || '').trim();
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : '';
}

function isWonMoreThan45DaysAgo(value: string | null | undefined) {
  if (!value) return false;
  const raw = String(value).trim();
  const wonAt = new Date(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw) ? raw.replace(' ', 'T') + 'Z' : raw);
  if (Number.isNaN(wonAt.getTime())) return false;
  return Date.now() - wonAt.getTime() > 45 * 24 * 60 * 60 * 1000;
}

function canRequestMessageUpdate(row: any) {
  if (row.order_status === 'cancelled') return false;
  if (row.order_status === 'bundle_completed') return false;
  if (isWonMoreThan45DaysAgo(row.won_at)) return false;
  return true;
}

function isMessageFetchInProgress(row: any, updatingOrderId: number | null, nowMs = Date.now()) {
  if (updatingOrderId === row.order_id) return true;
  if (!['pending', 'processing'].includes(row.fetch_status)) return false;
  const raw = String((row.fetch_status === 'pending' ? row.fetch_requested_at : row.fetch_started_at) || '').trim();
  const startedAt = new Date(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw) ? raw.replace(' ', 'T') + 'Z' : raw);
  if (Number.isNaN(startedAt.getTime())) return false;
  return nowMs - startedAt.getTime() <= MESSAGE_PROCESSING_TIMEOUT_MS;
}

function shouldShowMessageFetchError(row: any) {
  if (row.fetch_status !== 'failed') return false;
  return Boolean(row.fetch_requested_at || row.fetch_started_at || row.message_updated_at);
}

function sanitizeTradeHtml(html: string) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/\son\w+="[^"]*"/gi, '')
    .replace(/\son\w+='[^']*'/gi, '')
    .replace(/\shref="javascript:[^"]*"/gi, ' href="#"');
}

function isTransactionInfoWithoutYahooMessageMarkup(html: string) {
  const raw = String(html || '');
  const text = raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const hasTransactionInfo = /取引情報|配送情報|購入日時|注文番号/.test(text);
  const hasYahooMessageMarkup = /id=["']messagelist["']|sc-c46fd2ce-0|sc-5ecc53ec|data-gdaipai-message-(?:empty|v2)/i.test(raw) ||
    /(?:あなた|ストア|出品者|落札者)[\s\S]*<dd\b/i.test(raw);
  return hasTransactionInfo && !hasYahooMessageMarkup;
}

function renderTradeHtml(html: string) {
  if (isTransactionInfoWithoutYahooMessageMarkup(html)) return '';
  const sanitized = sanitizeTradeHtml(html);
  if (typeof DOMParser === 'undefined') return sanitized;
  const parser = new DOMParser();
  const doc = parser.parseFromString(`<div>${sanitized}</div>`, 'text/html');
  doc.querySelectorAll('dl').forEach(dl => {
    const senderText = String(dl.querySelector('dt')?.textContent || '').replace(/\s+/g, '');
    if (senderText.includes('あなた')) {
      dl.classList.add('yahoo-own-message');
    } else {
      dl.classList.add('yahoo-partner-message');
    }
  });
  doc.querySelectorAll('.yahoo-message-v2 [class*="sc-dc9a42c0-0"]').forEach(messageBubble => {
    const entry = messageBubble.parentElement;
    if (!entry) return;
    const sender = Array.from(entry.children).find(child =>
      child.matches?.('p[class*="sc-dc9a42c0-2"]')
    );
    const senderText = String(sender?.textContent || '').replace(/\s+/g, '').trim();
    entry.classList.add('yahoo-message-v2-entry');
    entry.classList.add(senderText.includes('あなた') ? 'yahoo-own-message' : 'yahoo-partner-message');
  });
  return doc.body.firstElementChild?.innerHTML || sanitized;
}

function renderProductTypeTag(productType: string | null | undefined) {
  if (productType === 'fleamarket') return <Tag color="purple">P</Tag>;
  if (productType === 'store') return <Tag color="red">商</Tag>;
  return <Tag color="green">普</Tag>;
}

function renderOrderStatus(status: string | null | undefined) {
  if (status === 'paused') return <Tag color="red">暂停</Tag>;
  if (status === 'pending_settlement') return <Tag color="blue">待结算</Tag>;
  if (status === 'pending_payment') return <Tag color="gold">待支付</Tag>;
  if (status === 'pending_shipment') return <Tag color="lime">待发货</Tag>;
  if (status === 'pending_receipt') return <Tag color="geekblue">待收货</Tag>;
  if (status === 'cancelled') return <Tag color="red">取消</Tag>;
  if (status === 'waiting_shipping') return <Tag color="orange">等待运费</Tag>;
  if (status === 'pending_bundle') return <Tag color="purple">待同捆</Tag>;
  if (status === 'bundle_completed') return <Tag color="cyan">同捆完了</Tag>;
  if (status === 'completed') return <Tag color="success">完了</Tag>;
  return '-';
}

export default function MessageReadPage() {
  const [form] = Form.useForm();
  const filterUsername = Form.useWatch('username', form) || '';
  const filterBox = Form.useWatch('boxNumber', form);
  const [boxNumbers, setBoxNumbers] = useState<number[]>([]);
  const [boxRevision, setBoxRevision] = useState(0);
  const [boxEditor, setBoxEditor] = useState<{ row: any; numbers: number[]; nextNumber: number } | null>(null);
  const [boxChoice, setBoxChoice] = useState<number | 'new' | 'clear'>();
  const [savingBox, setSavingBox] = useState(false);
  const editorSequence = useRef(0);
  const [items, setItems] = useState<any[]>([]);
  const [pagination, setPagination] = useState({ current: 1, pageSize: 20, total: 0 });
  const [loading, setLoading] = useState(false);
  const [updatingOrderId, setUpdatingOrderId] = useState<number | null>(null);
  const [selected, setSelected] = useState<any>(null);
  const [sendText, setSendText] = useState('');
  const [sending, setSending] = useState(false);
  const [messageClock, setMessageClock] = useState(Date.now);
  const [selectedRowKeys, setSelectedRowKeys] = useState<(string | number)[]>([]);
  const [selectedRowsByKey, setSelectedRowsByKey] = useState<Record<string, any>>({});
  const activeQuery = useRef({ next: pagination, values: {} as any });
  const loadSequence = useRef(0);
  const loadController = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const data = await fetchAdminJson(`/api/admin/packing/boxes?username=${encodeURIComponent(filterUsername)}`,
          { signal: controller.signal });
        if (!controller.signal.aborted) setBoxNumbers(data.numbers);
      } catch (error: any) {
        if (!controller.signal.aborted) message.error(error.message || '箱号加载失败');
      }
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [filterUsername, boxRevision]);

  async function openBoxEditor(row: any) {
    const sequence = ++editorSequence.current;
    try {
      const data = await fetchAdminJson(`/api/admin/orders/${row.order_id}/box`);
      if (sequence !== editorSequence.current) return;
      if (data.user_id !== row.user_id || data.product_id !== row.product_id) {
        message.warning('订单归属已变化，请刷新');
        return;
      }
      setBoxChoice(data.numbers.includes(row.box_number) ? row.box_number : undefined);
      setBoxEditor({ row, numbers: data.numbers, nextNumber: data.nextNumber });
    } catch (error: any) {
      message.error(error.message || '箱号加载失败');
    }
  }

  async function saveBox() {
    if (!boxEditor || boxChoice === undefined || savingBox) return;
    const { row } = boxEditor;
    setSavingBox(true);
    try {
      const data = await fetchAdminJson(`/api/admin/orders/${row.order_id}/box`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: row.user_id, productId: row.product_id,
          boxNumber: boxChoice === 'clear' ? null : boxChoice })
      });
      message.success(data.boxNumber == null ? '已取消装箱' : `已放入 ${data.boxNumber}号箱`);
      setBoxEditor(null);
      setBoxRevision(value => value + 1);
      setSelectedRowsByKey(previous => previous[row.order_id] ? {
        ...previous, [row.order_id]: { ...previous[row.order_id], box_number: data.boxNumber }
      } : previous);
      const { next, values } = activeQuery.current;
      const moved = values.boxNumber && values.boxNumber !== data.boxNumber;
      await load(moved && items.length === 1 ? { ...next, current: Math.max(1, next.current - 1) } : next, values);
    } catch (error: any) {
      message.error(error.message || '箱号保存失败');
    } finally {
      setSavingBox(false);
    }
  }

  function clearSelection() {
    setSelectedRowKeys([]);
    setSelectedRowsByKey({});
  }

  async function load(next = pagination, values = form.getFieldsValue(), silent = false) {
    if (silent && loadController.current) return;
    loadController.current?.abort();
    const controller = new AbortController();
    loadController.current = controller;
    const sequence = ++loadSequence.current;
    const timeout = window.setTimeout(() => controller.abort(), 10000);
    if (!silent) {
      activeQuery.current = { next, values };
      setLoading(true);
    }
    try {
      const params = new URLSearchParams();
      params.set('current', String(next.current || 1));
      params.set('pageSize', String(next.pageSize || 20));
      const username = String(values.username || '').trim();
      const productId = String(values.productId || '').trim();
      const productTitle = String(values.productTitle || '').trim();
      const orderStatus = String(values.orderStatus || '').trim();
      const trackingNumber = String(values.trackingNumber || '').trim();
      const range = values.wonRange || [];
      if (username) params.set('username', username);
      if (values.boxNumber) params.set('boxNumber', String(values.boxNumber));
      if (productId) params.set('productId', productId);
      if (productTitle) params.set('productTitle', productTitle);
      if (range[0]) params.set('wonFrom', formatDateOnly(range[0]));
      if (range[1]) params.set('wonTo', formatDateOnly(range[1]));
      if (orderStatus) params.set('orderStatus', orderStatus);
      if (trackingNumber) params.set('trackingNumber', trackingNumber);
      const data = await fetchAdminJson(`/api/admin/messages?${params.toString()}`, { signal: controller.signal });
      if (sequence !== loadSequence.current) return;
      const nextItems = data.items || [];
      setItems(nextItems);
      setSelected((current: any) => current ? nextItems.find((row: any) => row.order_id === current.order_id) || current : null);
      setSelectedRowsByKey(previous => {
        const next = { ...previous };
        nextItems.forEach((row: any) => {
          const key = String(row?.order_id ?? '');
          if (key && Object.prototype.hasOwnProperty.call(next, key)) next[key] = row;
        });
        return next;
      });
      setPagination({
        current: Number(data.current || next.current || 1),
        pageSize: Number(data.pageSize || next.pageSize || 20),
        total: Number(data.total || 0)
      });
    } catch (error: any) {
      if (!silent && sequence === loadSequence.current) message.error(error.name === 'AbortError' ? '消息列表请求超时，请重试' : error.message || '消息列表加载失败');
    } finally {
      window.clearTimeout(timeout);
      if (sequence === loadSequence.current) {
        loadController.current = null;
        if (!silent) setLoading(false);
      }
    }
  }

  async function requestUpdate(row: any) {
    setUpdatingOrderId(row.order_id);
    try {
      await fetchAdminJson(`/api/admin/messages/${row.order_id}/update`, { method: 'POST' });
      message.success('已提交消息抓取任务');
      await load(activeQuery.current.next, activeQuery.current.values);
    } catch (error: any) {
      message.error(error.message || '消息抓取提交失败');
    } finally {
      setUpdatingOrderId(null);
    }
  }

  async function sendMessage() {
    const text = sendText.trim();
    if (!selected?.order_id || !text) {
      message.warning('请输入消息内容');
      return;
    }
    setSending(true);
    try {
      await fetchAdminJson(`/api/admin/messages/${selected.order_id}/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text })
      });
      setSendText('');
      message.success('已提交消息发送任务');
      await load(activeQuery.current.next, activeQuery.current.values);
    } catch (error: any) {
      message.error(error.message || '消息发送提交失败');
    } finally {
      setSending(false);
    }
  }

  function updateSelection(nextRowKeys: (string | number)[], nextRows: any[]) {
    const selectedKeySet = new Set(nextRowKeys.map(String));
    setSelectedRowKeys(nextRowKeys);
    setSelectedRowsByKey(previous => {
      const next = { ...previous };
      Object.keys(next).forEach(key => {
        if (!selectedKeySet.has(key)) delete next[key];
      });
      [...items, ...nextRows].forEach(row => {
        const key = String(row?.order_id ?? '');
        if (key && selectedKeySet.has(key)) next[key] = row;
      });
      return next;
    });
  }

  function exportSelectedCsv() {
    const rows = selectedRowKeys
      .map(key => selectedRowsByKey[String(key)])
      .filter(Boolean);
    if (rows.length !== selectedRowKeys.length || rows.length === 0) {
      message.warning('请选择要导出的订单');
      return;
    }
    const csv = `\ufeff${buildMessageReadCsv(rows, formatDateTime)}`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `order-query-${formatDateTime(new Date().toISOString()).slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  useEffect(() => {
    load({ current: 1, pageSize: 20, total: 0 }, {});
    return () => {
      loadSequence.current += 1;
      loadController.current?.abort();
      loadController.current = null;
    };
  }, []);

  const hasPendingMessages = items.some(row =>
    ['pending', 'processing'].includes(row.fetch_status) || ['pending', 'processing'].includes(row.send_status)
  );
  useEffect(() => {
    if (!hasPendingMessages) return;
    const timer = window.setInterval(() => {
      setMessageClock(Date.now());
      const query = activeQuery.current;
      load(query.next, query.values, true);
    }, MESSAGE_REFRESH_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [hasPendingMessages]);

  return (
    <Card title="查询订单">
      <Form
        form={form}
        layout="inline"
        initialValues={{ boxNumber: '' }}
        onValuesChange={changed => {
          if ('username' in changed) form.setFieldValue('boxNumber', '');
        }}
        onFinish={values => {
          clearSelection();
          load({ ...pagination, current: 1 }, values);
        }}
        style={{ marginBottom: 16, rowGap: 8 }}
      >
        <Form.Item name="username" label="用户名">
          <Input allowClear placeholder="用户名" style={{ width: 160 }} />
        </Form.Item>
        <Form.Item name="boxNumber" label="箱号">
          <Select style={{ width: 110 }} showSearch optionFilterProp="label"
            onDropdownVisibleChange={open => { if (open) setBoxRevision(value => value + 1); }}
            options={[{ value: '', label: 'All' }, ...[...new Set([...boxNumbers, filterBox].filter(Boolean))]
              .map(value => ({ value, label: `${value}号箱` }))]} />
        </Form.Item>
        <Form.Item name="productId" label="商品ID">
          <Input allowClear placeholder="m123..." style={{ width: 160 }} />
        </Form.Item>
        <Form.Item name="productTitle" label="商品名称">
          <Input allowClear placeholder="商品名称" style={{ width: 160 }} />
        </Form.Item>
        <Form.Item name="wonRange" label="落札时间">
          <DatePicker.RangePicker />
        </Form.Item>
        <Form.Item name="orderStatus" label="订单状态">
          <Select
            allowClear
            placeholder="全部"
            options={ORDER_STATUS_OPTIONS}
            style={{ width: 130 }}
          />
        </Form.Item>
        <Form.Item name="trackingNumber" label="追踪号">
          <Input
            allowClear
            placeholder="支持输入部分单号"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            style={{ width: 160 }}
          />
        </Form.Item>
        <Form.Item>
          <Space>
            <Button type="primary" htmlType="submit" loading={loading}>搜索</Button>
            <Button onClick={() => {
              form.resetFields();
              clearSelection();
              load({ current: 1, pageSize: pagination.pageSize, total: pagination.total }, {});
            }}>重置</Button>
            <Button onClick={exportSelectedCsv} disabled={selectedRowKeys.length === 0}>导出CSV</Button>
          </Space>
        </Form.Item>
      </Form>

      <Table
        rowKey="order_id"
        loading={loading}
        dataSource={items}
        rowSelection={{
          selectedRowKeys,
          preserveSelectedRowKeys: true,
          onChange: (keys, rows) => updateSelection(keys, rows)
        }}
        pagination={{
          current: pagination.current,
          pageSize: pagination.pageSize,
          total: pagination.total,
          showSizeChanger: true,
          showTotal: total => `共 ${total} 条`,
          onChange: (current, pageSize) => load({ current, pageSize, total: pagination.total })
        }}
        scroll={{ x: 1320 }}
        columns={[
          { title: '用户名', dataIndex: 'username', width: 150, render: value => value || '-' },
          {
            title: '商品ID',
            dataIndex: 'product_id',
            width: 170,
            render: (value, row: any) => (
              <Space size={4}>
                <a href={getProductItemUrl(row) || undefined} target="_blank" rel="noreferrer">{value}</a>
                {renderProductTypeTag(row.product_type)}
              </Space>
            )
          },
          { title: '商品名称', dataIndex: 'product_title', width: 260, ellipsis: true, render: value => value || '-' },
          { title: '落札时间', dataIndex: 'won_at', width: 180, render: value => formatDateTime(value) },
          { title: '订单状态', dataIndex: 'order_status', width: 120, render: renderOrderStatus },
          { title: '追踪号', dataIndex: 'tracking_number', width: 130, ellipsis: true, render: value => value || '-' },
          {
            title: '箱号', dataIndex: 'box_number', width: 90,
            onCell: (row: any) => ({
              title: '双击修改箱号', style: { cursor: 'pointer' },
              onDoubleClick: () => openBoxEditor(row)
            }),
            render: value => value == null ? '' : <Tag color="orange">{value}</Tag>
          },
          {
            title: '消息更新',
            width: 130,
            render: (_, row: any) => {
              if (!canRequestMessageUpdate(row)) return '-';
              const fetching = isMessageFetchInProgress(row, updatingOrderId, messageClock);
              return (
                <Button size="small" loading={fetching} onClick={() => requestUpdate(row)}>
                  {fetching ? (row.fetch_status === 'pending' ? '等待插件读取' : '消息抓取中') : '消息更新'}
                </Button>
              );
            }
          },
          {
            title: '时间',
            dataIndex: 'message_updated_at',
            width: 180,
            render: (value, row: any) => row.fetch_status === 'failed' ? (
              shouldShowMessageFetchError(row) ? (
              <Space direction="vertical" size={0}>
                <Typography.Text type="danger">{row.fetch_error || '抓取失败'}</Typography.Text>
              </Space>
              ) : '-'
            ) : value ? (
              <Button type="link" style={{ padding: 0 }} onClick={() => setSelected(row)}>{formatDateTime(value)}</Button>
            ) : row.fetch_status === 'failed' ? <Typography.Text type="danger">{row.fetch_error || '抓取失败'}</Typography.Text> : '-'
          }
        ]}
      />

      <Modal
        title="修改箱号" open={!!boxEditor} width={380}
        onCancel={() => { if (!savingBox) setBoxEditor(null); }}
        onOk={saveBox} confirmLoading={savingBox} okText="确定" cancelText="取消"
        okButtonProps={{ disabled: boxChoice === undefined || boxChoice === boxEditor?.row.box_number }}
      >
        {boxEditor && (
          <Space direction="vertical" size="middle" style={{ width: '100%' }}>
            <Typography.Text>{boxEditor.row.username} · {boxEditor.row.product_id}</Typography.Text>
            <Select aria-label="选择箱号" style={{ width: '100%' }} value={boxChoice}
              placeholder="请选择箱号" onChange={setBoxChoice} disabled={savingBox}
              options={[
                ...boxEditor.numbers.map(value => ({ value, label: `${value}号箱` })),
                { value: 'new', label: `＋ 新增${boxEditor.nextNumber}号箱` },
                ...(boxEditor.row.box_number == null ? [] : [{ value: 'clear', label: '取消装箱' }])
              ]} />
          </Space>
        )}
      </Modal>

      <Modal
        title={selected ? `聊天记录：${selected.product_id}` : '聊天记录'}
        open={!!selected}
        onCancel={() => setSelected(null)}
        footer={null}
        width={860}
      >
        <style>{`
          .yahoo-message-view {
            font-family: Arial, "Hiragino Kaku Gothic ProN", "Yu Gothic", Meiryo, sans-serif;
            color: #222;
            font-size: 14px;
            line-height: 1.45;
          }
          .yahoo-message-view a {
            color: #1d64b7;
            text-decoration: underline;
          }
          .yahoo-message-view ul.sc-c46fd2ce-0,
          .yahoo-message-view ul[class*="sc-c46fd2ce-0"] {
            list-style: none;
            padding: 0;
            margin: 0;
          }
          .yahoo-message-view ul.sc-c46fd2ce-0 dl,
          .yahoo-message-view ul[class*="sc-c46fd2ce-0"] dl {
            display: grid;
            grid-template-columns: 198px minmax(0, 1fr);
            gap: 10px;
            margin: 0 0 8px;
            background: transparent;
          }
          .yahoo-message-view ul.sc-c46fd2ce-0 dt,
          .yahoo-message-view ul[class*="sc-c46fd2ce-0"] dt {
            margin: 0;
            padding: 14px 10px;
            background: #fffdd1;
            text-align: center;
          }
          .yahoo-message-view ul.sc-c46fd2ce-0 dt span,
          .yahoo-message-view ul[class*="sc-c46fd2ce-0"] dt span {
            display: block;
            color: #d97300;
            font-weight: 600;
          }
          .yahoo-message-view ul.sc-c46fd2ce-0 dt img,
          .yahoo-message-view ul[class*="sc-c46fd2ce-0"] dt img {
            display: none;
          }
          .yahoo-message-view ul.sc-c46fd2ce-0 dl > div,
          .yahoo-message-view ul[class*="sc-c46fd2ce-0"] dl > div {
            min-width: 0;
            padding: 14px 12px;
            background: #fffdd1;
          }
          .yahoo-message-view ul.sc-c46fd2ce-0 dl.yahoo-own-message dt,
          .yahoo-message-view ul.sc-c46fd2ce-0 dl.yahoo-own-message > div,
          .yahoo-message-view ul[class*="sc-c46fd2ce-0"] dl.yahoo-own-message dt,
          .yahoo-message-view ul[class*="sc-c46fd2ce-0"] dl.yahoo-own-message > div {
            background: #f1f2ff;
          }
          .yahoo-message-view ul.sc-c46fd2ce-0 dd,
          .yahoo-message-view ul[class*="sc-c46fd2ce-0"] dd {
            margin: 0;
            white-space: pre-wrap;
            overflow-wrap: anywhere;
          }
          .yahoo-message-view ul.sc-c46fd2ce-0 time,
          .yahoo-message-view ul[class*="sc-c46fd2ce-0"] time {
            display: block;
            color: #888;
            margin-top: 6px;
          }
          .yahoo-message-view #messagelist {
            display: flex;
            flex-direction: column;
            gap: 8px;
          }
          .yahoo-message-view #messagelist dl {
            display: grid;
            grid-template-columns: 198px minmax(0, 1fr);
            gap: 10px;
            margin: 0;
          }
          .yahoo-message-view #messagelist dt,
          .yahoo-message-view #messagelist dd {
            margin: 0;
            padding: 14px 12px;
            background: #fffdd1;
          }
          .yahoo-message-view #messagelist dl.ptsOwn dt,
          .yahoo-message-view #messagelist dl.ptsOwn dd {
            background: #f1f2ff;
          }
          .yahoo-message-view #messagelist #buyerid,
          .yahoo-message-view #messagelist dt p {
            margin: 0 0 8px;
            text-align: center;
            font-weight: 600;
          }
          .yahoo-message-view #messagelist .decTime {
            display: block;
            color: #888;
            text-align: center;
          }
          .yahoo-message-view #messagelist dd#body,
          .yahoo-message-view #messagelist dd {
            white-space: pre-wrap;
            overflow-wrap: anywhere;
          }
          .yahoo-message-view .yahoo-message-v2 {
            display: flex;
            flex-direction: column;
            gap: 8px;
          }
          .yahoo-message-view .yahoo-message-v2-entry {
            width: min(76%, 620px);
            margin-right: auto;
          }
          .yahoo-message-view .yahoo-message-v2-entry.yahoo-own-message {
            margin-right: 0;
            margin-left: auto;
          }
          .yahoo-message-view .yahoo-message-v2-entry > [class*="sc-dc9a42c0-0"] {
            padding: 12px 14px;
            border-radius: 14px;
            background: #f2f2f2;
            overflow-wrap: anywhere;
          }
          .yahoo-message-view .yahoo-message-v2-entry.yahoo-own-message > [class*="sc-dc9a42c0-0"] {
            background: #f1f2ff;
          }
          .yahoo-message-view .yahoo-message-v2-entry [class*="sc-dc9a42c0-3"] {
            display: block;
            margin-top: 6px;
            color: #888;
            font-size: 12px;
          }
          .yahoo-message-view .yahoo-message-v2-entry > p[class*="sc-dc9a42c0-2"] {
            margin: 4px 8px 0;
            color: #666;
            font-size: 12px;
          }
        `}</style>
        <div
          className="yahoo-message-view"
          style={{ maxHeight: 520, overflow: 'auto', border: '1px solid #f0f0f0', padding: 12, background: '#fff' }}
          dangerouslySetInnerHTML={{ __html: renderTradeHtml(selected?.message_html || '') }}
        />
        <Space.Compact style={{ width: '100%', marginTop: 12 }}>
          <Input.TextArea
            value={sendText}
            onChange={event => setSendText(event.target.value)}
            placeholder="输入要发送到 Yahoo 取引連絡 的消息"
            autoSize={{ minRows: 2, maxRows: 5 }}
          />
          <Button type="primary" loading={sending || ['pending', 'processing'].includes(selected?.send_status)} onClick={sendMessage}>发送</Button>
        </Space.Compact>
        {selected?.send_status === 'failed' ? (
          <Typography.Text type="danger">{selected.send_error || '发送失败'}</Typography.Text>
        ) : null}
      </Modal>
    </Card>
  );
}
