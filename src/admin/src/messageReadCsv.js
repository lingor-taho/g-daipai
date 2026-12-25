const { getProductItemUrl } = require('../../shared/adminProductUrl.cjs');

function csvEscape(value) {
  const text = String(value ?? '');
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function buildProductUrl(row) {
  return getProductItemUrl(row);
}

function buildMessageReadCsv(rows = [], formatDateTime = value => String(value || '')) {
  const headers = ['用户名', '商品id', '商品url', '商品名称', '箱号', '应付款', '落札时间', '追踪号'];
  const lines = rows.map(row => [
    row?.username || '',
    row?.product_id || '',
    buildProductUrl(row),
    row?.product_title || '',
    row?.box_number ?? '',
    row?.payable_cny == null || row.payable_cny === '' ? '' : Number(row.payable_cny).toFixed(2),
    row?.won_at ? formatDateTime(row.won_at) : '',
    row?.tracking_number || ''
  ].map(csvEscape).join(','));
  return `${headers.join(',')}\r\n${lines.join('\r\n')}`;
}

module.exports = {
  buildMessageReadCsv,
  buildProductUrl,
  csvEscape
};
