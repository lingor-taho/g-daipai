import { Link, Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { Alert, Button, Layout, Menu, Space, Typography, message } from 'antd';
import { CloseOutlined, MenuFoldOutlined, MenuUnfoldOutlined } from '@ant-design/icons';
import { fetchAdminJson, isAdminLoggedIn } from '../utils/auth';
import { getProductItemUrl } from '../utils/productUrl';
import YahooAccountAlerts from '../YahooAccountAlerts';
import YahooAccountStatusLights from '../YahooAccountStatusLights';
import ManualVerificationAlert from '../ManualVerificationAlert';

const { Header, Content, Sider } = Layout;

const menuItemsConfig = [
  { key: '/reports', fullLabel: '报表', shortLabel: '报', mobileLabel: '报表' },
  { key: '/tasks', fullLabel: '任务报表', shortLabel: '任', mobileLabel: '任务' },
  { key: '/orders', fullLabel: '订单管理', shortLabel: '订', mobileLabel: '订单' },
  { key: '/multi-bid-settings', fullLabel: '系统配置', shortLabel: '系', mobileLabel: '配置' },
  { key: '/data-cleanup', fullLabel: '清理数据', shortLabel: '清', mobileLabel: '清理' },
  { key: '/data-batch', fullLabel: '数据批处理', shortLabel: '批', mobileLabel: '批量' },
  { key: '/manual-order-import', fullLabel: '导入订单', shortLabel: '导', mobileLabel: '导入' },
  { key: '/special-user-settings', fullLabel: '特殊用户设置', shortLabel: '特', mobileLabel: '特殊' },
  { key: '/accounts', fullLabel: '账号管理', shortLabel: '账', mobileLabel: '账号' }
];

menuItemsConfig.push({ key: '/online-users', fullLabel: '在线用户', shortLabel: '在', mobileLabel: '在线' });
menuItemsConfig.push({ key: '/message-read', fullLabel: '查询订单', shortLabel: '查', mobileLabel: '查询' });


menuItemsConfig.push({ key: '/shipping', fullLabel: '发货管理', shortLabel: '发', mobileLabel: '发货' });

const orderedMenuItemsConfig = [
  ...menuItemsConfig.filter(item => item.key !== '/reports'),
  ...menuItemsConfig.filter(item => item.key === '/reports')
];

function renderPaymentAlertMessage(messageText: string, productTypes: Record<string, string>) {
  const text = String(messageText || '');
  const pattern = /([a-zA-Z]?\d{8,10})/g;
  const parts: any[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const productId = match[1];
    parts.push(
      <a
        key={`${productId}-${match.index}`}
        href={getProductItemUrl({product_id:productId,product_type:productTypes[productId.toLowerCase()]}) || undefined}
        target="_blank"
        rel="noreferrer"
        style={{ color: '#1677ff' }}
      >
        {productId}
      </a>
    );
    lastIndex = match.index + productId.length;
  }
  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts.length ? parts : text;
}

export default function AdminLayout() {
  const role = localStorage.getItem('role');
  if (role === 'printer' || role === 'warehouse') return <ShippingStaff role={role} />;
  return <FullAdminLayout />;
}

// Keep the admin alerts and their polling effects unmounted for restricted accounts.
function ShippingStaff({ role }: { role: string }) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const entries = orderedMenuItemsConfig.filter(item => item.key === '/shipping' ||
    (role === 'warehouse' && item.key === '/message-read'));
  if (!entries.some(item => item.key === pathname)) return <Navigate replace to="/shipping" />;
  return <Layout style={{ minHeight: '100vh' }}>
    <Header style={{display:'flex',alignItems:'center',gap:16,padding:'0 16px',color:'white'}}>
      <b>{role==='warehouse'?'仓管':'打单管理'}</b>
      {entries.map(item => <Link style={{color:pathname===item.key?'#69c0ff':'white'}} key={item.key} to={item.key}>{item.fullLabel}</Link>)}
      <Button style={{marginLeft:'auto'}} onClick={() => {
        for (const key of ['token','username','role']) localStorage.removeItem(key);
        navigate('/login');
      }}>退出</Button>
    </Header>
    <Content style={{padding:16}}><Outlet /></Content>
  </Layout>;
}

function FullAdminLayout() {
  const location = useLocation();
  const navigate = useNavigate();
  const selectedKey = orderedMenuItemsConfig
    .filter(item => location.pathname === item.key || location.pathname.startsWith(`${item.key}/`))
    .sort((a, b) => b.key.length - a.key.length)[0]?.key || '/tasks';
  const username = localStorage.getItem('username') || 'admin';
  const [yahooAccounts,setYahooAccounts]=useState<any[]>([]);
  const [unshippedCount, setUnshippedCount] = useState(0);
  const [paymentAlert, setPaymentAlert] = useState('');
  const [productTypes, setProductTypes] = useState<Record<string,string>>({});
  const [confirmReceiptAlert, setConfirmReceiptAlert] = useState('');
  const [captchaChallenge, setCaptchaChallenge] = useState<any>(null);
  const [shipmentAlerts, setShipmentAlerts] = useState<any[]>([]);
  const [googleSheetAlerts, setGoogleSheetAlerts] = useState<any[]>([]);
  const [auctionHistoryAlerts, setAuctionHistoryAlerts] = useState<any[]>([]);
  const [fleamarketPinLock, setFleamarketPinLock] = useState<{ taskId: number; productId: string } | null>(null);
  const [reopeningFleamarket, setReopeningFleamarket] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [isMobile, setIsMobile] = useState(() => window.matchMedia('(max-width: 767px)').matches);

  // 根据折叠状态生成菜单项
  const menuItems = orderedMenuItemsConfig.map(item => ({
    key: item.key,
    label: <Link to={item.key}>{collapsed ? item.shortLabel : item.fullLabel}</Link>
  }));

  useEffect(() => {
    let active = true;

    async function fetchYahooLoginStatus() {
      if (!isAdminLoggedIn()) return;
      try {
        const flags = await fetchAdminJson('/api/admin/idle-flags');
        if (active) {
          setYahooAccounts(flags.accounts || []);
          setUnshippedCount(flags.unshippedCount ?? 0);
          const nextChallenge = flags.captchaChallenge || null;
          setPaymentAlert(flags.paymentAlertMessage || '');
          setProductTypes(flags.productTypes || {});
          setConfirmReceiptAlert(flags.confirmReceiptAlertMessage || '');
          setCaptchaChallenge(nextChallenge);
          setShipmentAlerts(Array.isArray(flags.shipmentAlerts) ? flags.shipmentAlerts : []);
          setGoogleSheetAlerts(Array.isArray(flags.googleSheetAlerts) ? flags.googleSheetAlerts : []);
          setAuctionHistoryAlerts(Array.isArray(flags.auctionHistoryAlerts) ? flags.auctionHistoryAlerts : []);
          setFleamarketPinLock(flags.fleamarketPinLock || null);
        }
      } catch {
        if (active) {
          setYahooAccounts([]);
          setUnshippedCount(0);
          setPaymentAlert('');
          setConfirmReceiptAlert('');
          setCaptchaChallenge(null);
          setShipmentAlerts([]);
          setGoogleSheetAlerts([]);
          setAuctionHistoryAlerts([]);
        }
      }
    }

    fetchYahooLoginStatus();
    const timer = window.setInterval(fetchYahooLoginStatus, 5000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    const media = window.matchMedia('(max-width: 767px)');
    function handleChange(event: MediaQueryListEvent | MediaQueryList) {
      setIsMobile(event.matches);
    }
    handleChange(media);
    media.addEventListener('change', handleChange);
    return () => media.removeEventListener('change', handleChange);
  }, []);

  function logout() {
    localStorage.removeItem('token');
    localStorage.removeItem('username');
    localStorage.removeItem('role');
    navigate('/login');
  }

  function primaryActionPath(path:string) {
    const id=yahooAccounts.find(a=>a.is_primary)?.account_id;
    return id ? `${path}?account_id=${id}` : path;
  }

  async function clearPaymentAlertAndContinue() {
    try {
      await fetchAdminJson(primaryActionPath('/api/admin/payment/continue'), { method: 'POST' });
      setPaymentAlert('');
      message.success('付款任务已继续');
    } catch (e: any) {
      message.error(e.message || '继续付款任务失败');
    }
  }

  async function reopenFleamarket(taskId: number) {
    setReopeningFleamarket(true);
    try {
      await fetchAdminJson(`/api/admin/fleamarket-pin-lock/${taskId}/reopen`, { method: 'POST' });
      setFleamarketPinLock(current => current?.taskId === taskId ? null : current);
    } catch (error: any) {
      message.error(error.message || 'P商品重开失败');
    } finally {
      setReopeningFleamarket(false);
    }
  }

  async function closeShipmentAlert(alertId: string) {
    try {
      await fetchAdminJson(primaryActionPath(`/api/admin/shipment-alerts/${encodeURIComponent(alertId)}/close`), { method: 'POST' });
      setShipmentAlerts(items => items.filter(item => item.id !== alertId));
    } catch (e: any) {
      message.error(e.message || '关闭待发货提醒失败');
    }
  }

  function goToReceiptSheetBackfill() {
    navigate('/data-batch?tab=receiptSheetBackfill');
  }

  async function closeAuctionHistoryAlert(alertId: string) {
    try {
      await fetchAdminJson(`/api/admin/auction-history-alerts/${encodeURIComponent(alertId)}/close`, { method: 'POST' });
      setAuctionHistoryAlerts(items => items.filter(item => item.id !== alertId));
    } catch (e: any) {
      message.error(e.message || '消除拍卖采集提醒失败');
    }
  }

  async function deleteGoogleSheetAlert(alertId: string) {
    try {
      await fetchAdminJson(primaryActionPath(`/api/admin/google-sheet-alerts/${encodeURIComponent(alertId)}`), { method: 'DELETE' });
      setGoogleSheetAlerts(items => items.filter(item => item.id !== alertId));
    } catch (e: any) {
      message.error(e.message || '删除Google表格写入提醒失败');
    }
  }

  return (
    <Layout className="admin-shell" style={{ minHeight: '100vh' }}>
      <Header className="admin-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingInline: 20 }}>
        <Space>
          {!isMobile ? (
            <Button
              type="text"
              icon={collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
              onClick={() => setCollapsed(!collapsed)}
              style={{ fontSize: 16, width: 40, height: 40, color: '#fff' }}
            />
          ) : null}
          <Typography.Text className="admin-header-title" style={{ color: '#fff', fontSize: 16, fontWeight: 600 }}>g-daipai 后台</Typography.Text>
        </Space>
        <Space className="admin-header-actions">
          {isMobile ? <YahooAccountStatusLights accounts={yahooAccounts} unshippedCount={unshippedCount} inHeader /> : null}
          <Typography.Text className="admin-header-username" style={{ color: '#fff' }} title={username}>{username}</Typography.Text>
          <Button size="small" onClick={logout}>退出</Button>
        </Space>
      </Header>
      <Layout>
        {!isMobile ? (
          <Sider
            width={210}
            collapsedWidth={50}
            theme="light"
            collapsible
            collapsed={collapsed}
            trigger={null}
            style={{
              overflow: 'hidden',
              height: '100vh',
              position: 'fixed',
              left: 0,
              top: 64,
              bottom: 0
            }}
          >
            {!collapsed && (
              <div style={{ padding: '10px 16px', borderBottom: '1px dashed #d9d9d9', maxHeight: '30vh', overflowY: 'auto' }}>
                <YahooAccountStatusLights accounts={yahooAccounts} unshippedCount={unshippedCount} />
              </div>
            )}
            <Menu
              mode="inline"
              selectedKeys={[selectedKey]}
              items={menuItems}
              style={{
                height: '100%',
                borderRight: 0,
                paddingLeft: collapsed ? 0 : undefined
              }}
              inlineCollapsed={collapsed}
            />
          </Sider>
        ) : null}
        <Layout className="admin-main" style={{ marginLeft: isMobile ? 0 : (collapsed ? 50 : 210), transition: 'margin-left 0.2s' }}>
          <Content className="admin-content" style={{ padding: 20, background: '#f5f5f5', minHeight: 'calc(100vh - 64px)' }}>
            {fleamarketPinLock && (
              <Alert type="error" showIcon style={{ marginBottom: 12 }} message={<Space wrap>
                <Typography.Text type="danger">{fleamarketPinLock.productId}商品，因为pin失败</Typography.Text>
                <Button size="small" loading={reopeningFleamarket} onClick={() => reopenFleamarket(fleamarketPinLock.taskId)}>P商品重开</Button>
              </Space>} />
            )}
            {yahooAccounts.filter(a=>!a.is_primary).map(a=><YahooAccountAlerts key={a.account_id} account={a} />)}
            {auctionHistoryAlerts.map(alert => (
              <Alert key={alert.id} type="error" showIcon style={{ marginBottom: 12 }}
                message={<Space wrap>
                  <Typography.Text>拍卖记录采集未完成：以下商品已失败 3 次</Typography.Text>
                  <Button size="small" onClick={() => closeAuctionHistoryAlert(alert.id)}>消除</Button>
                </Space>}
                description={<div>{(alert.items || []).map((item: any) => (
                  <div key={item.productId}>
                    商品 ID <a href={getProductItemUrl(item) || undefined} target="_blank" rel="noreferrer">{item.productId}</a>
                    {' '}，失败 {item.attempts} 次，原因：{item.error || '-'}
                  </div>
                ))}</div>}
              />
            ))}
            {googleSheetAlerts.map(alert => (
              <Alert
                key={alert.id}
                type="error"
                showIcon
                message={
                  <Space wrap>
                    <Typography.Text style={{ color: '#cf1322' }}>
                      Google表格写入失败：商品ID{' '}
                      <a
                        href={getProductItemUrl(alert) || undefined}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {alert.productId}
                      </a>
                      ，错误：{alert.error || '-'}
                    </Typography.Text>
                    <Button size="small" danger onClick={goToReceiptSheetBackfill}>跳转批处理</Button>
                    <Button
                      size="small"
                      type="text"
                      danger
                      aria-label="删除Google表格写入提醒"
                      icon={<CloseOutlined />}
                      onClick={() => deleteGoogleSheetAlert(alert.id)}
                    />
                  </Space>
                }
                style={{ marginBottom: 12 }}
              />
            ))}
            {paymentAlert ? (
              <Alert
                type="error"
                showIcon
                message={
                  <Space wrap>
                    <Typography.Text style={{ color: '#cf1322' }}>{renderPaymentAlertMessage(paymentAlert, productTypes)}</Typography.Text>
                    <Button size="small" danger onClick={clearPaymentAlertAndContinue}>清除并继续任务</Button>
                  </Space>
                }
                style={{ marginBottom: 12 }}
              />
            ) : null}
            {confirmReceiptAlert ? (
              <Alert
                type="error"
                showIcon
                message={<Typography.Text style={{ color: '#cf1322' }}>{renderPaymentAlertMessage(confirmReceiptAlert)}</Typography.Text>}
                style={{ marginBottom: 12 }}
              />
            ) : null}
            <ManualVerificationAlert
              key={yahooAccounts.find(a => a.is_primary)?.account_id || 'primary'}
              accountId={yahooAccounts.find(a => a.is_primary)?.account_id}
              challenge={captchaChallenge}
            />
            {shipmentAlerts.map(alert => (
              <Alert
                key={alert.id}
                type="warning"
                showIcon
                message={
                  <Space wrap>
                    <Typography.Text>
                      <a
                        href={getProductItemUrl(alert) || undefined}
                        target="_blank"
                        rel="noreferrer"
                        style={{ color: '#1677ff' }}
                      >
                        {alert.productId}
                      </a>
                      {alert.productTitle ? ` ${alert.productTitle}` : ' 商品'}，超过{alert.daysOverdue}天未发货！
                    </Typography.Text>
                    <Button size="small" onClick={() => closeShipmentAlert(alert.id)}>关闭</Button>
                  </Space>
                }
                style={{ marginBottom: 12 }}
              />
            ))}
            <Outlet />
          </Content>
        </Layout>
      </Layout>
      {isMobile ? (
        <nav className="admin-bottom-nav">
          {orderedMenuItemsConfig.map(item => {
            const active = item.key === selectedKey;
            return (
              <Link
                key={item.key}
                to={item.key}
                className={`admin-bottom-nav-link${active ? ' admin-bottom-nav-link-active' : ''}`}
              >
                <span className="admin-bottom-nav-full">{item.mobileLabel}</span>
              </Link>
            );
          })}
        </nav>
      ) : null}
    </Layout>
  );
}
