const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('./config/db');

const router = express.Router();

function fail(status, message) {
  const err = new Error(message);  
  err.status = status;
  throw err;
}

function parseText(value, maxLength) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > maxLength) {
    fail(400, 'Invalid text field');
  }
  return value.trim();
}

function parseId(value) {
  if (!/^[1-9]\d*$/.test(String(value))) {
    fail(400, 'Invalid ID');
  }
  return Number(value);
}

function parseAmount(value) {
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(String(value)) || Number(value) <= 0) {
    fail(400, 'Invalid amount');
  }
  return String(value);
}

function parseDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    fail(400, 'Invalid date');
  }
  return value;
}

function parseDescription(value) {
  if (value == null || value === '') return null;
  return parseText(value, 10000);
}

function parsePassword(value) {
  if (typeof value !== 'string' || value.length < 8) {
    fail(400, 'Password must be at least 8 characters and at most 72 bytes');
  }
  return value;
}

function parseEmail(value) {
  const normalized = parseText(value, 255).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
    fail(400, 'Invalid email');
  }
  return normalized;
}

async function query(sql, params = [], conn = db) {
  const [result] = await conn.execute(sql, params);
  return result;
}

async function withTransaction(fn) {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}


function getJwtSecret() {
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    fail(500, 'Authentication not configured');
  }
  return process.env.JWT_SECRET;
}

function signToken(user) {
  return jwt.sign({ sub: String(user.user_id) }, getJwtSecret(), {
    algorithm: 'HS256',
    expiresIn: '2h',
  });
}

function requireAuth(req, res, next) {
  const key = getJwtSecret();
  try {
    const match = /^Bearer (\S+)$/.exec(req.headers.authorization || '');
    if (!match) throw new Error();
    const claims = jwt.verify(match[1], key, { algorithms: ['HS256'] });
    req.userId = parseId(claims.sub);
  } catch {
    return res.status(401).json({ message: 'Invalid or missing token' });
  }
  next();
}


router.post('/auth/signup', async (req, res) => {
  getJwtSecret();
  const body = req.body || {};
  const name = parseText(body.name, 100);
  const email = parseEmail(body.email);
  const passwordHash = await bcrypt.hash(parsePassword(body.password), 12);

  const user = await withTransaction(async (conn) => {
    const accountResult = await query(
      `INSERT INTO Account (type, name, number) VALUES (?, ?, ?)`,
      ['Other', 'Personal account', 'Not provided'],
      conn
    );

    const userResult = await query(
      `INSERT INTO User (name, email, password, account_id) VALUES (?, ?, ?, ?)`,
      [name, email, passwordHash, accountResult.insertId],
      conn
    );

    return {
      user_id: userResult.insertId,
      name,
      email,
      account_id: accountResult.insertId,
    };
  });

  res.status(201).json({ user, token: signToken(user) });
});

router.post('/auth/login', async (req, res) => {
  getJwtSecret();
  const body = req.body || {};
  const email = parseEmail(body.email);

  if (typeof body.password !== 'string' || Buffer.byteLength(body.password) > 72) {
    fail(401, 'Invalid credentials');
  }

  const [user] = await query(
    `SELECT user_id, name, email, password, account_id FROM User WHERE email = ?`,
    [email]
  );

  const validHash = user && /^\$2[aby]\$/.test(user.password);
  if (!validHash || !(await bcrypt.compare(body.password, user.password))) {
    fail(401, 'Invalid credentials');
  }

  delete user.password;
  res.json({ user, token: signToken(user) });
});

router.get('/auth/me', requireAuth, async (req, res) => {
  const [user] = await query(
    `SELECT user_id, name, email, account_id FROM User WHERE user_id = ?`,
    [req.userId]
  );
  if (!user) fail(404, 'User not found');
  res.json(user);
});


// List all spending categories alphabetically.
router.get('/categories', async (req, res) => {
  const categories = await query(
    `SELECT category_id, name FROM Category ORDER BY name`
  );
  res.json(categories);
});

// List all merchants alphabetically.
router.get('/merchants', async (req, res) => {
  const merchants = await query(
    `SELECT merchant_id, name FROM Merchant ORDER BY name`
  );
  res.json(merchants);
});

// List all payment methods alphabetically.
router.get('/payment-methods', async (req, res) => {
  const methods = await query(
    `SELECT method_id, name FROM PaymentMethod ORDER BY name`
  );
  res.json(methods);
});

// All routes below require auth
router.use(requireAuth);


router.post('/merchants', async (req, res) => {
  const name = parseText(req.body?.name, 100);

  const merchant = await withTransaction(async (conn) => {
    const [existing] = await query(
      `SELECT merchant_id, name FROM Merchant WHERE LOWER(name) = LOWER(?) LIMIT 1`,
      [name],
      conn
    );
    if (existing) return { ...existing, created: false };

    const result = await query(
      `INSERT INTO Merchant (name) VALUES (?)`,
      [name],
      conn
    );
    return { merchant_id: result.insertId, name, created: true };
  });

  res
    .status(merchant.created ? 201 : 200)
    .json({ merchant_id: merchant.merchant_id, name: merchant.name });
});


const EXPENSE_SELECT = `
  SELECT
    e.expense_id,
    e.amount,
    e.date,
    e.description,
    e.user_id,
    e.category_id,
    e.method_id,
    e.merchant_id,
    c.name AS category,
    p.name AS payment_method,
    m.name AS merchant
  FROM Expense e
  JOIN Category c ON c.category_id = e.category_id
  JOIN PaymentMethod p ON p.method_id = e.method_id
  JOIN Merchant m ON m.merchant_id = e.merchant_id
`;

function buildExpenseFilters(queryParams, userId) {
  const conditions = ['e.user_id = ?'];
  const args = [userId];

  for (const col of ['category_id', 'method_id', 'merchant_id']) {
    if (queryParams[col] !== undefined) {
      conditions.push(`e.${col} = ?`);
      args.push(parseId(queryParams[col]));
    }
  }

  for (const [param, col] of [
    ['category', 'c.name'],
    ['method', 'p.name'],
    ['merchant', 'm.name'],
  ]) {
    if (queryParams[param] !== undefined) {
      conditions.push(`LOCATE(LOWER(?), LOWER(${col})) = 1`);
      args.push(parseText(queryParams[param], 100));
    }
  }

  if (queryParams.start_date !== undefined) {
    conditions.push('e.date >= ?');
    args.push(parseDate(queryParams.start_date));
  }
  if (queryParams.end_date !== undefined) {
    conditions.push('e.date <= ?');
    args.push(parseDate(queryParams.end_date));
  }
  if (queryParams.start_date && queryParams.end_date && queryParams.start_date > queryParams.end_date) {
    fail(400, 'Invalid date range');
  }

  if (queryParams.search !== undefined) {
    conditions.push('LOCATE(?, e.description) > 0');
    args.push(parseText(queryParams.search, 255));
  }

  if (queryParams.tag_id !== undefined) {
    conditions.push(
      `EXISTS ( SELECT 1 FROM ExpenseTag et JOIN Tag t ON t.tag_id = et.tag_id WHERE et.expense_id = e.expense_id AND t.user_id = e.user_id AND t.tag_id = ? )`
    );
    args.push(parseId(queryParams.tag_id));
  }

  return { where: conditions.join(' AND '), args };
}

function parseExpensePayload(body) {
  return [
    parseAmount(body.amount),
    parseDate(body.date),
    parseDescription(body.description),
    parseId(body.category_id),
    parseId(body.method_id),
    parseId(body.merchant_id),
  ];
}

router.get('/expenses', async (req, res) => {
  const { where, args } = buildExpenseFilters(req.query, req.userId);
  const expenses = await query(
    `${EXPENSE_SELECT} WHERE ${where} ORDER BY e.date DESC, e.expense_id DESC`,
    args
  );
  res.json(expenses);
});

router.get('/expenses/:id', async (req, res) => {
  const [expense] = await query(
    `${EXPENSE_SELECT} WHERE e.expense_id = ? AND e.user_id = ?`,
    [parseId(req.params.id), req.userId]
  );
  if (!expense) fail(404, 'Expense not found');
  res.json(expense);
});

router.post('/expenses', async (req, res) => {
  const result = await query(
    `INSERT INTO Expense (amount, date, description, category_id, method_id, merchant_id, user_id) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [...parseExpensePayload(req.body || {}), req.userId]
  );
  res.status(201).json({ expense_id: result.insertId });
});


router.put('/expenses/:id', async (req, res) => {
  const expenseId = parseId(req.params.id);
  const result = await query(
    `UPDATE Expense SET amount = ?, date = ?, description = ?, category_id = ?, method_id = ?, merchant_id = ? WHERE expense_id = ? AND user_id = ?`,
    [...parseExpensePayload(req.body || {}), expenseId, req.userId]
  );
  if (!result.affectedRows) fail(404, 'Expense not found');
  res.json({ expense_id: expenseId });
});


router.delete('/expenses/:id', async (req, res) => {
  const expenseId = parseId(req.params.id);
  await withTransaction(async (conn) => {
    const [existing] = await query(
      `SELECT expense_id FROM Expense WHERE expense_id = ? AND user_id = ? FOR UPDATE`,
      [expenseId, req.userId],
      conn
    );
    if (!existing) fail(404, 'Expense not found');


    await query(
      `DELETE FROM ExpenseTag WHERE expense_id = ?`,
      [expenseId],
      conn
    );

    await query(
      `DELETE FROM Expense WHERE expense_id = ? AND user_id = ?`,
      [expenseId, req.userId],
      conn
    );
  });
  res.sendStatus(204);
});



router.get('/summary', async (req, res) => {
  const { where, args } = buildExpenseFilters(req.query, req.userId);

  const [total] = await query(
    `SELECT COALESCE(SUM(amount), 0) AS total_spending, COUNT(*) AS transaction_count FROM Expense WHERE user_id = ?`,
    [req.userId]
  );

  const [month] = await query(
    `SELECT COALESCE(SUM(amount), 0) AS monthly_spending FROM Expense WHERE user_id = ? AND date >= DATE_FORMAT(CURRENT_DATE(), '%Y-%m-01') AND date < DATE_ADD(LAST_DAY(CURRENT_DATE()), INTERVAL 1 DAY)`,
    [req.userId]
  );

  const [filtered] = await query(
    `SELECT COALESCE(SUM(e.amount), 0) AS filtered_spending, COUNT(*) AS filtered_count FROM Expense e JOIN Category c ON c.category_id = e.category_id JOIN PaymentMethod p ON p.method_id = e.method_id JOIN Merchant m ON m.merchant_id = e.merchant_id WHERE ${where}`,
    args
  );

  const byCategory = await query(
    `SELECT c.category_id, c.name, SUM(e.amount) AS total FROM Expense e JOIN Category c ON c.category_id = e.category_id JOIN PaymentMethod p ON p.method_id = e.method_id JOIN Merchant m ON m.merchant_id = e.merchant_id WHERE ${where} GROUP BY c.category_id, c.name ORDER BY total DESC`,
    args
  );

  res.json({ ...total, ...month, ...filtered, by_category: byCategory });
});


function parseBudgetPayload(body) {
  const startDate = parseDate(body.start_date);
  const endDate = parseDate(body.end_date);
  if (startDate > endDate) fail(400, 'Invalid budget range');
  return [startDate, endDate, parseAmount(body.amount)];
}

router.get('/budgets', async (req, res) => {
  const budgets = await query(
    `SELECT budget_id, start_date, end_date, amount, user_id FROM Budget WHERE user_id = ? ORDER BY budget_id`,
    [req.userId]
  );
  res.json(budgets);
});

router.get('/budgets/:id', async (req, res) => {
  const [budget] = await query(
    `SELECT budget_id, start_date, end_date, amount, user_id FROM Budget WHERE budget_id = ? AND user_id = ?`,
    [parseId(req.params.id), req.userId]
  );
  if (!budget) fail(404, 'Record not found');
  res.json(budget);
});

router.post('/budgets', async (req, res) => {
  const result = await query(
    `INSERT INTO Budget (start_date, end_date, amount, user_id) VALUES (?, ?, ?, ?)`,
    [...parseBudgetPayload(req.body || {}), req.userId]
  );
  res.status(201).json({ budget_id: result.insertId });
});

router.put('/budgets/:id', async (req, res) => {
  const budgetId = parseId(req.params.id);
  const result = await query(
    `UPDATE Budget SET start_date = ?, end_date = ?, amount = ? WHERE budget_id = ? AND user_id = ?`,
    [...parseBudgetPayload(req.body || {}), budgetId, req.userId]
  );
  if (!result.affectedRows) fail(404, 'Record not found');
  res.json({ budget_id: budgetId });
});

router.delete('/budgets/:id', async (req, res) => {
  const budgetId = parseId(req.params.id);
  const result = await query(
    `DELETE FROM Budget WHERE budget_id = ? AND user_id = ?`,
    [budgetId, req.userId]
  );
  if (!result.affectedRows) fail(404, 'Record not found');
  res.sendStatus(204);
});


function parseRecurringPayload(body) {
  return [
    parseAmount(body.amount),
    parseDate(body.next_date),
    parseDescription(body.description),
    parseText(body.frequency, 50),
  ];
}

router.get('/recurring-expenses', async (req, res) => {
  const items = await query(
    `SELECT recur_expense_id, amount, next_date, description, frequency, user_id FROM RecurringExpense WHERE user_id = ? ORDER BY recur_expense_id`,
    [req.userId]
  );
  res.json(items);
});

router.get('/recurring-expenses/:id', async (req, res) => {
  const [item] = await query(
    `SELECT recur_expense_id, amount, next_date, description, frequency, user_id FROM RecurringExpense WHERE recur_expense_id = ? AND user_id = ?`,
    [parseId(req.params.id), req.userId]
  );
  if (!item) fail(404, 'Record not found');
  res.json(item);
});

router.post('/recurring-expenses', async (req, res) => {
  const result = await query(
    `INSERT INTO RecurringExpense (amount, next_date, description, frequency, user_id) VALUES (?, ?, ?, ?, ?)`,
    [...parseRecurringPayload(req.body || {}), req.userId]
  );
  res.status(201).json({ recur_expense_id: result.insertId });
});

router.put('/recurring-expenses/:id', async (req, res) => {
  const recurId = parseId(req.params.id);
  const result = await query(
    `UPDATE RecurringExpense SET amount = ?, next_date = ?, description = ?, frequency = ? WHERE recur_expense_id = ? AND user_id = ?`,
    [...parseRecurringPayload(req.body || {}), recurId, req.userId]
  );
  if (!result.affectedRows) fail(404, 'Record not found');
  res.json({ recur_expense_id: recurId });
});

router.delete('/recurring-expenses/:id', async (req, res) => {
  const recurId = parseId(req.params.id);
  const result = await query(
    `DELETE FROM RecurringExpense WHERE recur_expense_id = ? AND user_id = ?`,
    [recurId, req.userId]
  );
  if (!result.affectedRows) fail(404, 'Record not found');
  res.sendStatus(204);
});


router.get('/tags', async (req, res) => {
  const tags = await query(
    `SELECT tag_id, name, user_id FROM Tag WHERE user_id = ? ORDER BY tag_id`,
    [req.userId]
  );
  res.json(tags);
});

router.get('/tags/:id', async (req, res) => {
  const [tag] = await query(
    `SELECT tag_id, name, user_id FROM Tag WHERE tag_id = ? AND user_id = ?`,
    [parseId(req.params.id), req.userId]
  );
  if (!tag) fail(404, 'Record not found');
  res.json(tag);
});

router.post('/tags', async (req, res) => {
  const name = parseText(req.body?.name, 100);
  const result = await query(
    `INSERT INTO Tag (name, user_id) VALUES (?, ?)`,
    [name, req.userId]
  );
  res.status(201).json({ tag_id: result.insertId });
});

router.put('/tags/:id', async (req, res) => {
  const tagId = parseId(req.params.id);
  const name = parseText(req.body?.name, 100);
  const result = await query(
    `UPDATE Tag SET name = ? WHERE tag_id = ? AND user_id = ?`,
    [name, tagId, req.userId]
  );
  if (!result.affectedRows) fail(404, 'Record not found');
  res.json({ tag_id: tagId });
});

router.delete('/tags/:id', async (req, res) => {
  const tagId = parseId(req.params.id);
  await withTransaction(async (conn) => {
    const [existing] = await query(
      `SELECT tag_id FROM Tag WHERE tag_id = ? AND user_id = ? FOR UPDATE`,
      [tagId, req.userId],
      conn
    );
    if (!existing) fail(404, 'Record not found');


    await query(
      `DELETE FROM ExpenseTag WHERE tag_id = ?`,
      [tagId],
      conn
    );

    await query(
      `DELETE FROM Tag WHERE tag_id = ? AND user_id = ?`,
      [tagId, req.userId],
      conn
    );
  });
  res.sendStatus(204);
});


router.get('/expenses/:id/tags', async (req, res) => {
  const expenseId = parseId(req.params.id);
  const [expense] = await query(
    `SELECT expense_id FROM Expense WHERE expense_id = ? AND user_id = ?`,
    [expenseId, req.userId]
  );
  if (!expense) fail(404, 'Expense not found');

  const tags = await query(
    `SELECT t.tag_id, t.name FROM Tag t JOIN ExpenseTag et ON t.tag_id = et.tag_id WHERE et.expense_id = ? AND t.user_id = ?`,
    [expenseId, req.userId]
  );
  res.json(tags);
});


router.post('/expenses/:id/tags', async (req, res) => {
  const expenseId = parseId(req.params.id);
  const tagId = parseId(req.body?.tag_id);

  await withTransaction(async (conn) => {
    const [expense] = await query(
      `SELECT expense_id FROM Expense WHERE expense_id = ? AND user_id = ? FOR UPDATE`,
      [expenseId, req.userId],
      conn
    );
    const [tag] = await query(
      `SELECT tag_id FROM Tag WHERE tag_id = ? AND user_id = ? FOR UPDATE`,
      [tagId, req.userId],
      conn
    );
    if (!expense || !tag) fail(404, 'Expense or tag not found');

    await query(
      `INSERT INTO ExpenseTag (expense_id, tag_id) VALUES (?, ?)`,
      [expenseId, tagId],
      conn
    );
  });

  res.status(201).json({ expense_id: expenseId, tag_id: tagId });
});


router.delete('/expenses/:id/tags/:tagId', async (req, res) => {
  const result = await query(
    `DELETE et FROM ExpenseTag et JOIN Expense e ON e.expense_id = et.expense_id JOIN Tag t ON t.tag_id = et.tag_id WHERE et.expense_id = ? AND et.tag_id = ? AND e.user_id = ? AND t.user_id = ?`,
    [parseId(req.params.id), parseId(req.params.tagId), req.userId, req.userId]
  );
  if (!result.affectedRows) fail(404, 'Tag association not found');
  res.sendStatus(204);
});


router.get('/account', async (req, res) => {
  const [account] = await query(
    `SELECT a.account_id, a.type, a.name FROM Account a JOIN User u ON u.account_id = a.account_id WHERE u.user_id = ?`,
    [req.userId]
  );
  if (!account) fail(404, 'Account not found');
  res.json(account);
});


router.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err.status && err.status < 500) {
    return res.status(err.status).json({ message: err.message });
  }
  if (err.code === 'ER_DUP_ENTRY') {
    return res.status(409).json({ message: 'Record already exists' });
  }
  if (err.code === 'ER_NO_REFERENCED_ROW_2' || err.code === 'ER_ROW_IS_REFERENCED_2') {
    return res.status(400).json({ message: 'Invalid related record' });
  }
  console.error('API error:', err.code || err.message);
  res.status(500).json({ message: 'Internal server error' });
});

module.exports = router;
