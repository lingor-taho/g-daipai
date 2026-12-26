import { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Collapse,
  Empty,
  List,
  Modal,
  Select,
  Space,
  Typography,
  message
} from 'antd';
import { fetchAdminJson } from './utils/auth';

type User = { id: number; username: string };
type Mark = { number: number; markedAt: string };
type Boxes = { userId: number; available: number[]; manual: Mark[] };
const endpoint = '/api/admin/packing/manual-shipment';

export default function ManualBoxShipment() {
  const [users, setUsers] = useState<User[]>([]);
  const [userId, setUserId] = useState<number>();
  const [revision, refresh] = useState(0);
  const [data, setData] = useState<Boxes>();
  const [checked, setChecked] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setData(undefined);
    setChecked([]);
    setError('');
    if (!userId) {
      fetchAdminJson('/api/admin/shipping/users')
        .then((rows) => {
          if (active) setUsers(rows);
        })
        .catch((e) => {
          if (active) setError(e.message);
        });
    } else {
      fetchAdminJson(endpoint + '?userId=' + userId)
        .then((result) => {
          if (active && result.userId === userId) setData(result);
        })
        .catch((e) => {
          if (active) setError(e.message);
        });
    }
    return () => {
      active = false;
    };
  }, [userId, revision]);

  const user = users.find((u) => u.id === userId);
  function confirm(boxes: number[], undoAt?: string) {
    if (!user || busy || !boxes.length) return;
    setBusy(true);
    const action = undoAt ? '撤销手动发货' : '标记已发货';
    Modal.confirm({
      title: '确认' + action + '？',
      content: (
        <div style={{ overflowWrap: 'anywhere' }}>
          <p>
            {user.username} · 共 {boxes.length} 个箱子
          </p>
          <p style={{ maxHeight: 160, overflow: 'auto' }}>{boxes.map((n) => n + '号箱').join('、')}</p>
          {undoAt ? '撤销后该箱号可以重新选择。' : '确认后冻结所选箱号，仍可在成交商品中查询。'}
        </div>
      ),
      okText: '确认' + action,
      cancelText: '取消',
      onCancel: () => setBusy(false),
      onOk: async () => {
        try {
          const result = await fetchAdminJson(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ userId, boxes, undoAt })
          });
          setData(result);
          setChecked([]);
          message.success(user.username + ' · ' + boxes.length + ' 个箱子已' + (undoAt ? '撤销' : '冻结'));
        } catch (e: any) {
          message.error(e.message);
          refresh((n) => n + 1);
        } finally {
          setBusy(false);
        }
      }
    });
  }

  const numbers = data?.available || [];
  return (
    <Card title="手动箱子发货">
      <Space direction="vertical" size="large" style={{ width: '100%' }}>
        <Alert
          type="info"
          showIcon
          message="用于已寄出的历史箱子。仅冻结箱号，不创建发货单，不改动商品、订单或 Google 表格。"
        />
        <Space wrap>
          <Select
            showSearch
            allowClear
            aria-label="选择用户"
            placeholder="搜索并选择用户名"
            optionFilterProp="label"
            style={{ width: 240, maxWidth: '65vw' }}
            disabled={busy}
            value={userId}
            options={users.map((u) => ({ label: u.username, value: u.id }))}
            onChange={(id) => {
              setData(undefined);
              setChecked([]);
              setUserId(id);
            }}
          />
          <Button disabled={busy} onClick={() => refresh((n) => n + 1)}>
            刷新
          </Button>
        </Space>
        {error && <Alert type="error" message={error} />}
        {user && data?.userId === user.id && (
          <>
            <Space>
              <Typography.Text strong>可用箱号（{numbers.length}）</Typography.Text>
              {!!numbers.length && (
                <Checkbox
                  disabled={busy}
                  checked={checked.length === numbers.length}
                  indeterminate={checked.length > 0 && checked.length < numbers.length}
                  onChange={(e) => setChecked(e.target.checked ? numbers : [])}
                >
                  全选
                </Checkbox>
              )}
            </Space>
            {numbers.length ? (
              <Checkbox.Group
                disabled={busy}
                value={checked}
                onChange={(values) => setChecked(values.map(Number))}
                options={numbers.map((n) => ({ value: n, label: n + '号箱' }))}
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill,minmax(106px,1fr))',
                  gap: 12,
                  maxHeight: 340,
                  overflowY: 'auto'
                }}
              />
            ) : (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无可用箱号" />
            )}
            <Space>
              <Button type="primary" disabled={!checked.length || busy} onClick={() => confirm(checked)}>
                标记已发货
              </Button>
              <Typography.Text type="secondary">已选择 {checked.length} 个箱子</Typography.Text>
            </Space>
            {!!data.manual.length && (
              <Collapse
                items={[
                  {
                    key: 'history',
                    label: '已手动发货的箱号（' + data.manual.length + '）',
                    children: (
                      <List
                        dataSource={data.manual}
                        pagination={{ pageSize: 12, showSizeChanger: false }}
                        renderItem={(row) => (
                          <List.Item
                            actions={[
                              <Button
                                key="undo"
                                disabled={busy}
                                onClick={() => confirm([row.number], row.markedAt)}
                              >
                                撤销
                              </Button>
                            ]}
                          >
                            {row.number}号箱　{new Date(row.markedAt).toLocaleString('zh-CN', { hour12: false })}
                          </List.Item>
                        )}
                      />
                    )
                  }
                ]}
              />
            )}
          </>
        )}
      </Space>
    </Card>
  );
}
