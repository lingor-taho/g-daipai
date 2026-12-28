import React, { useState } from 'react';
import { Button, Drawer, Empty, Input } from 'antd';
import { CheckOutlined, DownOutlined, SearchOutlined } from '@ant-design/icons';
import ShippingPage from '../../shared/Shipping';
import BatchPrint from './ShippingBatchPrint';

function ShippingUserPicker({ users, value, disabled, onChange }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const selected = users.find(user => String(user.id) === value);
  const keyword = search.trim().toLowerCase();
  const matches = keyword ? users.filter(user => user.username.toLowerCase().includes(keyword)) : users;
  return (
    <>
      <div>所属用户</div>
      <button
        type="button" aria-label="所属用户" aria-haspopup="dialog" aria-expanded={open}
        disabled={disabled}
        style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', color: 'var(--ink)' }}
        onClick={() => { setSearch(''); setOpen(true); }}
      >
        <span style={{ flex: 1, textAlign: 'left', overflowWrap: 'anywhere' }}>
          {selected?.username || '请选择用户名'}
        </span>
        <DownOutlined style={{ fontSize: 12 }} />
      </button>
      <Drawer
        open={open} onClose={() => setOpen(false)} placement="bottom" height="min(70vh, 560px)"
        styles={{
          wrapper: { maxWidth: 680, margin: '0 auto' },
          content: { borderRadius: '12px 12px 0 0' },
          header: { padding: 12 },
          body: { padding: '0 8px env(safe-area-inset-bottom)' }
        }}
        title={<Input prefix={<SearchOutlined />} allowClear placeholder="搜索用户" aria-label="搜索用户"
          value={search} onChange={e => setSearch(e.target.value)} style={{ fontSize: 16 }} />}
      >
        {matches.length === 0 && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="未找到用户" />}
        {matches.map(user => {
          const active = String(user.id) === value;
          return (
            <Button
              key={user.id} type="text" block disabled={disabled} aria-pressed={active}
              style={{ height: 'auto', minHeight: 46, padding: '10px 12px', textAlign: 'left',
                justifyContent: 'space-between', whiteSpace: 'normal', borderBottom: '1px solid #f0f0f0',
                color: active ? '#1677ff' : undefined }}
              onClick={() => { setOpen(false); onChange(String(user.id)); }}
            >
              <span style={{ overflowWrap: 'anywhere' }}>{user.username}</span>
              {active && <CheckOutlined aria-hidden />}
            </Button>
          );
        })}
      </Drawer>
    </>
  );
}

export default function Shipping() {
  return <ShippingPage staff UserPicker={ShippingUserPicker} BatchPrint={BatchPrint} />;
}
