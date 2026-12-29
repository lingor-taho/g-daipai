const express = require('express');
const fs = require('node:fs');
const { raw: db } = require('../models');
const shipping = require('../services/shipping');
const files = require('../services/shippingFiles');
const jobs = require('../services/shippingJobs');
const { id, check } = shipping;

const pdfBody = express.raw({ type: 'application/pdf', limit: '20mb' });
function endpoint(fn) {
  return async (req, res) => {
    try {
      res.set('Cache-Control', 'private, no-store');
      const data = await fn(req, res);
      if (data !== undefined) res.json(data);
    } catch (e) {
      if (!e.statusCode) console.error('[Shipping]', e.code || e.name);
      if (!res.headersSent)
        res.status(e.statusCode || 500).json({ error: e.statusCode ? e.message : '发货处理失败，请重试' });
    }
  };
}
function router(staff) {
  const r = express.Router();
  function owner(req, optional = false) {
    if (!staff) return req.actingUser.id;
    if (optional) return null;
    const uid = id(req.query.user);
    check(db.prepare("SELECT 1 FROM users WHERE id=? AND role='user'").get(uid), '用户不存在', 404);
    return uid;
  }
  const write = (fn) => endpoint((req) => db.transaction(() => fn(req)).immediate());
  if (staff) {
    r.get(
      '/users',
      endpoint(() => db.prepare("SELECT id,username,user_level FROM users WHERE role='user' ORDER BY username").all())
    );
    r.post(
      '/advance',
      write((req) => shipping.advance(db, req.body))
    );
    r.post(
      '/:id/retry',
      write((req) => jobs.retry(db, id(req.params.id)))
    );
    r.post(
      '/:id/recover',
      pdfBody,
      endpoint((req) => jobs.upload(db, null, id(req.params.id), null, req.query.tracking, req.body))
    );
    r.post(
      '/cleanup',
      endpoint((req) => {
        check(req.user.role === 'admin', '仅管理员可清理', 403);
        const { date, execute, allInfo = false } = req.body;
        check(typeof allInfo === 'boolean', '清理范围无效');
        return files.cleanup(db, date, execute === true, allInfo);
      })
    );
  }
  r.get(
    '/options',
    endpoint((req) => shipping.options(db, owner(req), staff))
  );
  r.post(
    '/addresses',
    write((req) => shipping.editAddress(db, owner(req), null, req.body))
  );
  r.put(
    '/addresses/:id',
    write((req) => shipping.editAddress(db, owner(req), id(req.params.id), req.body || {}))
  );
  r.delete(
    '/addresses/:id',
    write((req) => shipping.editAddress(db, owner(req), id(req.params.id), null))
  );
  r.post(
    '/orders',
    write((req) => shipping.create(db, owner(req), req.body, staff))
  );
  r.get(
    '/orders',
    endpoint((req) => {
      if (staff) jobs.expire(db, Date.now());
      const result = shipping.list(db, owner(req, true), req.query, staff);
      for (const row of result.rows) row.pdf = !!row.pdf && fs.existsSync(files.location(db, row.pdf));
      return result;
    })
  );
  r.delete(
    '/orders/:id',
    endpoint((req) => {
      const row = shipping.getShipment(db, owner(req, true), id(req.params.id));
      db.transaction(() => shipping.remove(db, owner(req, true), row.id)).immediate();
      const failed = files.drain(db);
      return { success: true, pending: failed.has(row.pdf) };
    })
  );
  r.get(
    '/orders/:id/pdf',
    endpoint((req, res) => {
      const row = shipping.getShipment(db, owner(req, true), id(req.params.id));
      check(row.pdf, '文件不可用', 404);
      const file = files.location(db, row.pdf);
      check(fs.existsSync(file), '文件已清理', 404);
      res.set('Content-Disposition', 'inline; filename="' + row.tracking + '.pdf"');
      res.sendFile(file);
    })
  );
  return r;
}
module.exports = { router, endpoint, pdfBody };
