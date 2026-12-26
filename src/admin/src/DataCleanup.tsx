import { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Col,
  DatePicker,
  Descriptions,
  Form,
  InputNumber,
  Modal,
  Row,
  Space,
  Switch,
  Table,
  Tabs,
  Typography,
  message
} from 'antd';
import type { Dayjs } from 'dayjs';
import { authHeaders, fetchAdminJson, getAdminHttpErrorMessage } from './utils/auth';
import DatabaseBackupPage from './DatabaseBackup';

function ShippingCleanup() {
  const [date, setDate] = useState('');
  const [allInfo, setAllInfo] = useState(false);
  const [summary, setSummary] = useState('');
  const [busy, setBusy] = useState(false);
  const target = allInfo ? '份发货单及其 PDF' : '份 PDF';
  async function run(execute: boolean) {
    setBusy(true);
    try {
      const result = await fetchAdminJson('/api/admin/shipping/cleanup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date, execute, allInfo })
      });
      const info = `${result.count} ${target}，${(result.bytes / 1048576).toFixed(2)} MB，文件缺失 ${result.missing}，失败 ${result.failed}`;
      setSummary((execute ? '清理完成 · ' : '预览 · ') + info);
      if (!execute) return result.count;
      setAllInfo(false);
    } catch (e: any) {
      message.error(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function confirmCleanup() {
    const n = await run(false);
    if (!n) return;
    Modal.confirm({
      title: `清理 ${date} 之前已发货的 ${n} ${target}？`,
      content: allInfo
        ? '发货单、收件信息副本、申报明细、任务、物流单号和 PDF 将永久删除。已发货箱号仍然冻结。'
        : 'PDF 删除后不可恢复。发货记录、物流单号及箱号占用均保留。',
      okText: '确认清理',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: () => run(true)
    });
  }
  return (
    <Card title="发货单 PDF 清理">
      <Space direction="vertical" size="large">
        <Alert type={allInfo ? 'error' : 'warning'} showIcon message={allInfo
          ? '清理所选日期零点以前已发货的全部发货单及 PDF，包括已清过 PDF 的发货单。已发货箱号仍然冻结。'
          : '只清理所选日期零点以前已发货的 PDF。保留发货记录、单号及箱号占用。'} />
        <Space wrap>
          <DatePicker placeholder="选择截止日期" disabled={busy} onChange={d => {
            setSummary('');
            setDate(d?.format('YYYY-MM-DD') || '');
          }} />
          <Checkbox checked={allInfo} disabled={busy} onChange={e => {
            setSummary('');
            setAllInfo(e.target.checked);
          }}>清除发货单所有信息（含 PDF）</Checkbox>
        </Space>
        <Space>
          <Button disabled={!date || busy} onClick={() => run(false)}>预览数量</Button>
          <Button danger disabled={!date || busy} onClick={confirmCleanup}>确认清理</Button>
        </Space>
        {summary}
      </Space>
    </Card>
  );
}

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

async function previewWonDateCleanup(cleanupDate: string) {
  const res = await fetch('/api/admin/data-cleanup/won-date/preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ cleanupDate })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(getAdminHttpErrorMessage(res.status, data, '预览失败'));
  return data;
}

async function runWonDateCleanup(cleanupDate: string) {
  const res = await fetch('/api/admin/data-cleanup/won-date/run', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ cleanupDate, confirm: true })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(getAdminHttpErrorMessage(res.status, data, '执行失败'));
  return data;
}

function countText(value: unknown) {
  return `${Number(value || 0)} 条`;
}

function ForceCleanupSummary({ summary }: { summary: any }) {
  if (!summary) return null;
  return (
    <Descriptions size="small" bordered column={2}>
      <Descriptions.Item label="截止落札日期">{summary.cutoffDate}</Descriptions.Item>
      <Descriptions.Item label="合计">{countText(summary.totalCount)}</Descriptions.Item>
      <Descriptions.Item label="商品信息">{countText(summary.productCount)}</Descriptions.Item>
      <Descriptions.Item label="任务">{countText(summary.taskCount)}</Descriptions.Item>
      <Descriptions.Item label="落札订单">{countText(summary.orderCount)}</Descriptions.Item>
      <Descriptions.Item label="出价日志">{countText(summary.bidLogCount)}</Descriptions.Item>
      <Descriptions.Item label="订单状态日志">{countText(summary.orderStatusLogCount)}</Descriptions.Item>
      <Descriptions.Item label="入札缓存">{countText(summary.biddingItemCount)}</Descriptions.Item>
      <Descriptions.Item label="商品账号归属">{countText(summary.assignmentCount)}</Descriptions.Item>
      <Descriptions.Item label="其他关联记录">{countText(['messageCount', 'diagnosticCount', 'workClaimCount', 'transferCount', 'manualImportItemCount', 'batchItemCount'].reduce((sum, key) => sum + Number(summary[key] || 0), 0))}</Descriptions.Item>
    </Descriptions>
  );
}

function CleanupSettingsCard({ scope, onComplete }: { scope: 'data' | 'cache'; onComplete: () => Promise<void> }) {
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const isCache = scope === 'cache';
  const endpoint = isCache ? '/api/admin/data-cleanup/cache' : '/api/admin/data-cleanup';
  const defaults = { enabled: false, cleanupHour: 3, retentionDays: isCache ? 1 : 30 };

  useEffect(() => {
    fetchAdminJson(`${endpoint}/config`)
      .then(data => form.setFieldsValue(data))
      .catch((error: Error) => message.error(error.message || '清理配置加载失败'));
  }, [endpoint, form]);

  async function handleAction(action: 'save' | 'run') {
    const values = await form.validateFields().catch(() => null);
    if (!values) return;
    const isSave = action === 'save';
    const setBusy = isSave ? setSaving : setRunning;
    setBusy(true);
    try {
      const result = await fetchAdminJson(`${endpoint}/${isSave ? 'config' : 'run'}`, {
        method: isSave ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(isSave ? values : { retentionDays: values.retentionDays })
      });
      if (isSave) {
        message.success('清理配置已保存');
      } else {
        const totalCount = Number(result.totalCount || 0);
        if (totalCount > 0) {
          message.success(`清理完成，共清理 ${totalCount} 条${isCache ? '砍价缓存' : '关联数据'}`);
        } else {
          message.info('清理完成：没有符合条件的数据');
        }
        await onComplete();
      }
    } catch (error: any) {
      message.error(error.message || (isSave ? '保存失败' : '执行失败'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Form name={`${scope}-cleanup`} form={form} layout="vertical" initialValues={defaults}>
      <Card title={isCache ? '清理缓存' : '清理数据'}>
        <Form.Item name="enabled" label="自动清理" valuePropName="checked">
          <Switch checkedChildren="开启" unCheckedChildren="关闭" />
        </Form.Item>
        <Form.Item name="cleanupHour" label="每天执行时间" rules={[{ required: true, message: '请输入执行时间' }]}>
          <InputNumber min={0} max={23} step={1} precision={0} addonAfter="点" style={{ width: '100%' }} />
        </Form.Item>
        <Form.Item name="retentionDays" label={isCache ? '清理多少天以前的缓存' : '清理多少天以前的数据'}
          rules={[{ required: true, message: '请输入保留天数' }]}>
          <InputNumber min={1} step={1} precision={0} addonAfter="天" style={{ width: '100%' }} />
        </Form.Item>
        <Typography.Text type="secondary">
          {isCache
            ? '清理范围：按砍价成功时间清理已满保留天数的 P 商品砍价记录。清理后可重新提交砍价。'
            : '清理范围：超过保留天数的失败、中止、已出价任务，并删除对应出价日志、订单和入札缓存；成功订单不会清理。'}
        </Typography.Text>
        <div style={{ marginTop: 16 }}>
          <Space>
            <Button type="primary" onClick={() => handleAction('save')} loading={saving}>保存配置</Button>
            <Button danger onClick={() => handleAction('run')} loading={running}>手动执行</Button>
          </Space>
        </div>
      </Card>
    </Form>
  );
}

export default function DataCleanupPage() {
  const [forceForm] = Form.useForm();
  const [clearingLogs, setClearingLogs] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [forceRunning, setForceRunning] = useState(false);
  const [forcePreview, setForcePreview] = useState<any>(null);
  const [logs, setLogs] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loadingLogs, setLoadingLogs] = useState(false);

  async function fetchLogs(nextPage = page) {
    setLoadingLogs(true);
    try {
      const data = await fetchAdminJson(`/api/admin/data-cleanup/logs?current=${nextPage}&pageSize=10`);
      setLogs(data.items || []);
      setTotal(data.total || 0);
      setPage(nextPage);
    } catch (e: any) {
      message.error(e.message || '日志加载失败');
    } finally {
      setLoadingLogs(false);
    }
  }

  useEffect(() => {
    fetchLogs(1);
  }, []);

  function handleClearLogs() {
    Modal.confirm({
      title: '清空清理日志？',
      content: '将删除日常数据清理和缓存清理的全部日志。',
      okText: '清空',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        setClearingLogs(true);
        try {
          await fetchAdminJson('/api/admin/data-cleanup/logs', { method: 'DELETE' });
          message.success('清理日志已清空');
          await fetchLogs(1);
        } catch (error: any) {
          message.error(error.message || '清空日志失败');
        } finally {
          setClearingLogs(false);
        }
      }
    });
  }

  async function handleForcePreview() {
    const values = await forceForm.validateFields();
    const cleanupDate = (values.cleanupDate as Dayjs).format('YYYY-MM-DD');
    setPreviewing(true);
    try {
      const result = await previewWonDateCleanup(cleanupDate);
      setForcePreview(result);
      if (Number(result.totalCount || 0) === 0) {
        message.info('没有符合条件的数据');
      }
    } catch (e: any) {
      message.error(e.message || '预览失败');
    } finally {
      setPreviewing(false);
    }
  }

  async function executeForceCleanup(cleanupDate: string) {
    setForceRunning(true);
    try {
      const result = await runWonDateCleanup(cleanupDate);
      setForcePreview(result);
      if (Number(result.totalCount || 0) > 0) {
        message.success(`强制清理完成，共清理 ${result.totalCount} 条关联数据`);
      } else {
        message.info('强制清理完成：没有符合条件的数据');
      }
      await fetchLogs(1);
    } catch (e: any) {
      message.error(e.message || '执行失败');
    } finally {
      setForceRunning(false);
    }
  }

  async function handleForceRun() {
    const values = await forceForm.validateFields();
    const cleanupDate = (values.cleanupDate as Dayjs).format('YYYY-MM-DD');
    const preview = forcePreview?.cutoffDate === cleanupDate ? forcePreview : await previewWonDateCleanup(cleanupDate);
    setForcePreview(preview);
    Modal.confirm({
      title: '确认按成交日期强制清理？',
      content: `将按 ${cleanupDate} 及之前的成交时间选中商品（含 P 商品），删除这些商品在所有用户、所有 Yahoo 账号下的全部任务、订单、快照、账号归属和关联记录，共 ${Number(preview.totalCount || 0)} 条关联数据。执行前请确认已经备份数据库。`,
      okText: '确认清理',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: () => executeForceCleanup(cleanupDate)
    });
  }

  const columns = [
    { title: '操作时间', dataIndex: 'created_at', render: (_: any, row: any) => formatDateTime(row.created_at) },
    { title: '清理范围', dataIndex: 'cleanup_scope', render: (scope: string) => scope === 'cache' ? '缓存' : '数据' },
    { title: '类型', dataIndex: 'run_type', render: (_: any, row: any) => row.run_type === 'auto' ? '自动' : '手动' },
    { title: '保留天数', dataIndex: 'retention_days' },
    { title: '任务', dataIndex: 'task_count' },
    { title: '出价日志', dataIndex: 'bid_log_count' },
    { title: '订单', dataIndex: 'order_count' },
    { title: '入札缓存', dataIndex: 'bidding_item_count' },
    { title: '砍价缓存', dataIndex: 'cache_count', render: (count: number) => count ?? 0 },
    {
      title: '合计',
      render: (_: any, row: any) => Number(row.task_count || 0) +
        Number(row.bid_log_count || 0) +
        Number(row.order_count || 0) +
        Number(row.bidding_item_count || 0) +
        Number(row.cache_count || 0)
    }
  ];

  const regularCleanup = (
    <Space direction="vertical" size={16} style={{ width: '100%' }}>
      <Row gutter={[16, 16]} style={{ maxWidth: 1136 }}>
        <Col xs={24} lg={12}><CleanupSettingsCard scope="data" onComplete={() => fetchLogs(1)} /></Col>
        <Col xs={24} lg={12}><CleanupSettingsCard scope="cache" onComplete={() => fetchLogs(1)} /></Col>
      </Row>

      <Card title={<Space size={16}>清理日志<Button size="small" danger disabled={loadingLogs || !total}
        loading={clearingLogs} onClick={handleClearLogs}>清空</Button></Space>}>
        <Table
          rowKey="id"
          columns={columns}
          dataSource={logs}
          loading={loadingLogs}
          pagination={{
            current: page,
            pageSize: 10,
            total,
            showSizeChanger: false,
            onChange: fetchLogs
          }}
        />
      </Card>
    </Space>
  );

  const forceCleanup = (
    <Space direction="vertical" size={16} style={{ width: '100%' }}>
      <Alert
        type="warning"
        showIcon
        message="按日期强制清理会删除成交订单及同商品全部关联数据"
        description="按成交日期 won_at 选择这一天及之前的商品，包含 P 商品。选中商品的所有用户、所有 Yahoo 账号的任务、订单、商品快照、账号归属及关联数据都会一起清理，不只删除日期前的单条订单；其他商品保留。预览包含账号归属等关联记录，执行失败整体回滚。执行前请先备份 SQLite 数据库。"
      />
      <Card title="按日期强制清理">
        <Form form={forceForm} layout="vertical" style={{ maxWidth: 560 }}>
          <Form.Item
            name="cleanupDate"
            label="清理到哪个落札日期"
            rules={[{ required: true, message: '请选择落札日期' }]}
          >
            <DatePicker style={{ width: '100%' }} />
          </Form.Item>
          <Space>
            <Button onClick={handleForcePreview} loading={previewing}>预览数量</Button>
            <Button danger type="primary" onClick={handleForceRun} loading={forceRunning}>确认清理</Button>
          </Space>
        </Form>
      </Card>
      {forcePreview && (
        <Card title="预览结果">
          <ForceCleanupSummary summary={forcePreview} />
        </Card>
      )}
    </Space>
  );

  return (
    <Tabs
      items={[
        { key: 'regular', label: '日常清理', children: regularCleanup },
        { key: 'force-date', label: '按日期强制清理', children: forceCleanup },
        { key: 'shipping', label: '发货单 PDF 清理', children: <ShippingCleanup /> },
        { key: 'db-backup', label: '服务器DB下载', children: <DatabaseBackupPage /> }
      ]}
    />
  );
}
