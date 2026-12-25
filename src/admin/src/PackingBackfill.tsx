import { useState } from 'react';
import { Alert, Button, Card, Space, Typography, message } from 'antd';
import { fetchAdminJson } from './utils/auth';

type Result = { checked: number; added: number; conflicts: string[] };

export default function PackingBackfill() {
  const [result, setResult] = useState<Result | null>(null);
  const [loading, setLoading] = useState(false);

  async function run() {
    setLoading(true);
    setResult(null);
    try {
      setResult(await fetchAdminJson('/api/admin/packing/backfill', { method: 'POST' }));
    } catch (error: any) {
      message.error(error.message || '补录失败');
    } finally {
      setLoading(false);
    }
  }

  return (
    <Card title="补录装箱信息">
      <Space direction="vertical" size="middle" style={{ width: '100%' }}>
        <Typography.Text>
          只检查已完了且从未装箱的商品。按 Google 表格 C 列商品 ID 匹配，将 K 列的纯数字正整数备注作为箱号，无需指定行颜色。
          已装箱、手工取消和箱号冲突的商品会跳过。此操作只读表格，不改变订单状态。
        </Typography.Text>
        <Button type="primary" onClick={run} loading={loading}>开始补录</Button>
        {result && (
          <Alert showIcon type={result.conflicts.length ? 'warning' : 'success'}
            message={`检查 ${result.checked} 件，补录 ${result.added} 件，跳过 ${result.checked - result.added} 件`}
            description={result.conflicts.length ? `以下商品对应多个箱号，请核对表格或手工选择箱号。 ${result.conflicts.join('、')}` : null}
          />
        )}
      </Space>
    </Card>
  );
}
