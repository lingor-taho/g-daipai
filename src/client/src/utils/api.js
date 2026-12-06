import axios from 'axios';

export const REQUEST_TIMEOUT_MS = 10000;

export const api = axios.create({
  baseURL: '/api',
  timeout: REQUEST_TIMEOUT_MS
});

export function getApiErrorMessage(error, fallback = '操作失败') {
  if (error?.code === 'ECONNABORTED' || /timeout/i.test(error?.message || '')) {
    return '网络请求超时，请稍后重试';
  }
  if (!error?.response && error?.request) {
    return '网络连接异常，请稍后重试';
  }
  return error?.response?.data?.error || fallback;
}

export function isRecoverableNetworkError(error) {
  if (error?.response) return false;
  return error?.code === 'ECONNABORTED' ||
    error?.code === 'ERR_NETWORK' ||
    /timeout|network/i.test(error?.message || '') ||
    Boolean(error?.request);
}

export function shouldRetryRequest(config = {}, error) {
  if (!isRecoverableNetworkError(error)) return false;
  if (config.__retryCount >= 1) return false;
  const method = String(config.method || 'get').toLowerCase();
  return ['get', 'head', 'options'].includes(method) || config.__allowRetry === true;
}

export function createClientRequestId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

api.interceptors.request.use(cfg => {
  const token = cfg.__batchContext ? cfg.__batchContext.token : localStorage.getItem('token');
  if (token) cfg.headers.Authorization = `Bearer ${token}`;
  const actingUserId = cfg.__batchContext ? cfg.__batchContext.actingUserId : localStorage.getItem('actingUserId');
  if (actingUserId) cfg.headers['X-Acting-User-Id'] = actingUserId;
  return cfg;
});

api.interceptors.response.use(
  res => res,
  async err => {
    if (err.response?.status === 401) {
      localStorage.removeItem('token');
      window.location.href = '/login';
    }
    if (shouldRetryRequest(err.config, err)) {
      const nextConfig = {
        ...err.config,
        __retryCount: (err.config.__retryCount || 0) + 1,
        headers: { ...(err.config.headers || {}) }
      };
      await new Promise(resolve => setTimeout(resolve, 300));
      return api(nextConfig);
    }
    return Promise.reject(err);
  }
);

export const login = (username, password) => api.post('/auth/login', { username, password });
export const getActingUsers = () => api.get('/auth/acting-users');
export const getAgentProductPolicy = context => api.get('/auth/agent-product-policy', { __batchContext: context });
export const saveAgentProductPolicy = (policy, context) => api.put('/auth/agent-product-policy', { policy }, { __batchContext: context });
export const checkAgentProducts = (productIds, context) => api.post('/auth/agent-product-policy/check', { productIds }, { __batchContext: context });
export const checkFleamarketSubmitLock = () => api.get('/task/fleamarket-submit-lock');
export const submitTask = (data) => api.post('/task/submit', {
  ...data,
  client_request_id: data?.client_request_id || createClientRequestId()
}, { __allowRetry: true });
export const enqueueBatchTasks = (data, context) => api.post('/task/batch-submit', data, {
  __allowRetry: true,
  __batchContext: context
});
export const getBatchTaskResults = (context) => api.get('/task/batch-results', { __batchContext: context });
export const dismissBatchTaskResult = (id, context) => api.post(`/task/batch-results/${id}/dismiss`, {}, {
  __allowRetry: true, __batchContext: context
});
export const getTaskList = (params) => api.get('/task/list', { params });
export const getActiveBiddingTaskList = (params) => api.get('/task/bidding', { params });
export const getWonTaskList = (params) => api.get('/task/won', { params });
export const deleteWonOrder = (orderId, context) => api.delete(`/task/won/${orderId}`, {
  __batchContext: context, __allowRetry: true
});
export const restoreWonOrder = (orderId, context) => api.post(`/task/won/${orderId}/restore`, {}, {
  __batchContext: context
});
export const resumeWonOrder = (orderId) => api.post(`/task/won/${orderId}/resume`);
export const saveWonItemRemark = (orderId, remark) => api.put(`/task/won/${orderId}/remark`, { remark });
export const deleteWonItemRemark = (orderId) => api.delete(`/task/won/${orderId}/remark`);
export const getWonStats = (params) => api.get('/task/won-stats', { params });
export const getBiddingFailureAnalysis = (params) => api.get('/task/bidding-analysis', { params });
export const getTaskDetail = (id) => api.get(`/task/${id}`);
export const cancelTask = (id) => api.patch(`/task/${id}/cancel`);
export const getTaskStats = () => api.get('/task/stats');
export const getManualVerificationAlert = () => api.get('/task/manual-verification-alert');
export const getWebsiteRate = () => api.get('/task/website-rate');
export const getClientSiteConfig = () => api.get('/task/site-config');
export const getClientBidConfig = () => api.get('/task/bid-config');

export function createGetProductInfo({ apiClient = api } = {}) {
  return async function getProductInfo(input, productType, {resolveStoredType = false, signal} = {}) {
    const value = String(input || '').trim();
    const match = value.match(/[a-zA-Z]?\d{8,10}/);
    if (match) return apiClient.get('/proxy/fetch', { params: { url: value, ...(productType ? {productType} : {}),
      ...(productType || resolveStoredType ? {resolveStoredType:'1'} : {}) }, ...(signal ? {signal} : {}) });
    return apiClient.get('/proxy/fetch', { params: { keyword: value }, ...(signal ? {signal} : {}) });
  };
}

// Product details are resolved by the server so user browsers do not need Yahoo access.
export const getProductInfo = createGetProductInfo();
export const getFleamarketNegotiation = (id, signal) =>
  api.get(`/proxy/fleamarket-negotiation/${encodeURIComponent(id)}`, { signal });
export const submitFleamarketNegotiation = (id, price) =>
  api.post(`/proxy/fleamarket-negotiation/${encodeURIComponent(id)}`, { price }, { timeout: 45000 });
export const requestFleamarketPriceCheck = (id, signal) =>
  api.post(`/proxy/fleamarket-price-check/${encodeURIComponent(id)}`, {}, { signal });
export const getFleamarketPriceCheck = (id, requestId, signal) =>
  api.get(`/proxy/fleamarket-price-check/${encodeURIComponent(id)}/${encodeURIComponent(requestId)}`, { signal });
export function createGetProductSearchResults({ apiClient = api } = {}) {
  return (keyword, page = 1) => apiClient.get('/proxy/search', {
    params: { keyword: String(keyword || '').trim(), page }
  });
}
export const getProductSearchResults = createGetProductSearchResults();

