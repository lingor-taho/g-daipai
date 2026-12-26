function adminAuthMiddleware(req, res, next) {
  const role = req.user?.role;
  if (role === 'warehouse' || role === 'printer') {
    const path = req.method + ' ' + req.path;
    if (/^(GET|POST|PUT|DELETE) \/shipping\//.test(path)) return next();
    if (role === 'warehouse' && /^(GET \/(messages|packing\/boxes|messages\/\d+\/send-status)|(GET|PUT) \/orders\/\d+\/box|POST \/messages\/\d+\/(send|update))$/.test(path)) return next();
  }
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'admin account required' });
  }
  next();
}

module.exports = adminAuthMiddleware;
