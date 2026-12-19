import { useState } from 'react';
import { Alert, Button, Card, Form, Input, Typography } from 'antd';
import { Link } from 'react-router-dom';
import { fetchAdminJson } from './utils/auth';

type Shipment = { productId: string; shippingCompany: string; trackingNumber: string };
type Result = Shipment & {
  sheet: { failed?: boolean; skipped?: boolean; alreadyExists?: boolean; reason?: string; formatWarning?: string };
};

const defaults = { shippingCompany: '不明', trackingNumber: '不明' };

function ShipmentResult({ result }: { result: Result }) {
  const { productId, shippingCompany, trackingNumber, sheet } = result;
  const needsBackfill = sheet.failed || sheet.reason === 'google sheets not configured';
  const sheetMessage = sheet.failed ? 'Google 表格写入失败'
    : sheet.reason === 'google sheets not configured' ? '尚未配置 Google 表格'
    : sheet.skipped ? '没有需要追加的表格行'
    : sheet.alreadyExists ? 'Google 表格中已有记录，未重复追加'
    : '已写入 Google 表格';
  return (
    <Alert
      showIcon
      type={needsBackfill || sheet.formatWarning ? 'warning' : 'success'}
      message={`${productId} 已转为待收货`}
      description={<>
        <div>物流　{shippingCompany}　单号　{trackingNumber}</div>
        {sheetMessage}。{sheet.formatWarning}
        {needsBackfill && <>请检查后使用<Link to="/data-batch?tab=receiptSheetBackfill">待收货补表格</Link>。</>}
      </>}
    />
  );
}

export default function ManualShipmentPage() {
  const [form] = Form.useForm<Shipment>();
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<Result>();
  const [error, setError] = useState('');

  async function submit(values: Shipment) {
    if (loading) return;
    setLoading(true);
    setResult(undefined);
    setError('');
    try {
      const data = await fetchAdminJson('/api/admin/manual-shipment/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          productId: values.productId.trim(),
          shippingCompany: values.shippingCompany?.trim() || defaults.shippingCompany,
          trackingNumber: values.trackingNumber?.trim() || defaults.trackingNumber
        })
      });
      setResult(data);
      form.resetFields();
    } catch (err) {
      setError(err instanceof Error ? err.message : '提交异常，请核对订单状态');
    } finally {
      setLoading(false);
    }
  }

  return (
    <Card title="手工发货">
      <Form form={form} layout="vertical" style={{ maxWidth: 540 }} initialValues={defaults}
        disabled={loading} onFinish={submit} autoComplete="off">
        <Typography.Paragraph type="secondary">
          请先确认卖家已发货。提交后，订单将转为待收货，并写入 Google 表格。
        </Typography.Paragraph>
        <Form.Item name="productId" label="商品 ID" rules={[
          { required: true, whitespace: true, message: '请输入商品 ID' },
          { pattern: /^\s*[a-zA-Z]?\d{8,10}\s*$/, message: '请输入一个完整的商品 ID' }
        ]}>
          <Input placeholder="一次输入一个商品 ID" allowClear />
        </Form.Item>
        {(['shippingCompany', 'trackingNumber'] as const).map(field => (
          <Form.Item key={field} name={field} label={field === 'shippingCompany' ? '物流' : '单号'}>
            <Input allowClear maxLength={128} placeholder="留空按「不明」保存"
              onFocus={event => { if (event.target.value === defaults[field]) event.target.select(); }} />
          </Form.Item>
        ))}
        <Form.Item>
          <Button type="primary" htmlType="submit" loading={loading}>提交</Button>
        </Form.Item>
        {error && <Alert showIcon type="error" message={error} />}
        {result && <ShipmentResult result={result} />}
      </Form>
    </Card>
  );
}
