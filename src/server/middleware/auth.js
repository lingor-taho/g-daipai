const jwt = require('jsonwebtoken');
const config = require('../../config');
const db = require('../models');
const { syncClientSession } = require('../services/onlineUsers');

async function authMiddleware(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: '未登录' });
  }
  const token = authHeader.slice(7);
  try {
    const payload = jwt.verify(token, config.jwtSecret);
    const user = await db.getOne('SELECT id,role FROM users WHERE id=?', [payload.id]);
    if (!user) return res.status(401).json({ error: '账号已删除，请重新登录' });
    if ((user.role || 'user') !== (payload.role || 'user')) return res.status(401).json({error:'账号权限已变更，请重新登录'});
    if (['warehouse','printer'].includes(user.role) && req.baseUrl !== '/api/admin') {
      return res.status(403).json({error:'仅允许后台操作'});
    }
    req.user = payload;
    syncClientSession(db, {
      user: payload,
      tokenId: payload.jti,
      token,
      expiresAt: payload.exp ? new Date(payload.exp * 1000).toISOString() : undefined,
      userAgent: req.headers['user-agent'] || ''
    }).catch(() => null);
    next();
  } catch {
    return res.status(401).json({ error: 'token 无效' });
  }
}

module.exports = authMiddleware;
