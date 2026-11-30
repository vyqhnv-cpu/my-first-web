const express = require('express');
const crypto = require('crypto');
const { queryAsync, runAsync, getAsync } = require('../lib/db');
const {
  ValidationError,
  loadTestData,
  getPublicTestPayload,
  scoreCommunicationTest,
  deriveAgeGroup
} = require('../lib/communication_scoring');

// Khóa ngẫu nhiên tạm thời trong RAM để băm ẩn danh cho rate-limit (tuyệt đối không lưu IP thô)
const RATE_LIMIT_SECRET = crypto.randomBytes(32);
const rateLimitBucket = new Map();
const RATE_WINDOW_MS = 10 * 60 * 1000; // 10 phút
const RATE_MAX_SUBMITS = 20; // Tối đa 20 lượt gửi / 10 phút trên một nguồn kết nối

function checkRateLimit(req) {
  const rawIp = String(req.ip || req.socket?.remoteAddress || 'unknown');
  const anonKey = crypto.createHmac('sha256', RATE_LIMIT_SECRET).update(rawIp).digest('hex');
  const now = Date.now();

  // Dọn các mục hết hạn khi map lớn
  if (rateLimitBucket.size > 2000) {
    for (const [k, v] of rateLimitBucket.entries()) {
      if (now - v.windowStart > RATE_WINDOW_MS) {
        rateLimitBucket.delete(k);
      }
    }
  }

  let entry = rateLimitBucket.get(anonKey);
  if (!entry || now - entry.windowStart > RATE_WINDOW_MS) {
    entry = { count: 0, windowStart: now };
  }

  entry.count += 1;
  rateLimitBucket.set(anonKey, entry);

  return entry.count <= RATE_MAX_SUBMITS;
}

function sanitizeCleanText(input, maxLen = 100) {
  if (input === null || input === undefined) return null;
  const cleaned = String(input)
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return null;
  if (cleaned.length > maxLen) {
    throw new ValidationError(`Trường văn bản vượt quá độ dài cho phép (${maxLen} ký tự).`);
  }
  return cleaned;
}

function validateAndParseAge(rawAge) {
  if (rawAge === null || rawAge === undefined || String(rawAge).trim() === '') {
    return null;
  }
  const str = String(rawAge).trim();
  if (!/^-?\d+$/.test(str)) {
    throw new ValidationError('Tuổi phải là một số nguyên hợp lệ.');
  }
  const age = Number(str);
  if (!Number.isInteger(age) || age < 18) {
    throw new ValidationError('Người tham gia cần từ 18 tuổi trở lên. Hệ thống không nhận thông tin dưới 18 tuổi.');
  }
  if (age > 120) {
    throw new ValidationError('Số tuổi nhập vào không hợp lệ.');
  }
  return age;
}

function validateSubmissionToken(rawToken) {
  if (rawToken === null || rawToken === undefined || String(rawToken).trim() === '') {
    return null;
  }
  const token = String(rawToken).trim();
  if (!/^[a-zA-Z0-9_-]{8,80}$/.test(token)) {
    throw new ValidationError('Mã phiên làm bài không hợp lệ.');
  }
  return token;
}

function buildFilterQuery(query) {
  const whereClauses = [];
  const params = [];

  if (query.search && String(query.search).trim()) {
    const keyword = `%${String(query.search).trim()}%`;
    whereClauses.push('(nickname LIKE ?)');
    params.push(keyword);
  }

  if (query.primary_type && String(query.primary_type).trim()) {
    const pt = String(query.primary_type).trim();
    if (pt === 'DUAL') {
      whereClauses.push('is_dual_result = 1');
    } else if (['T', 'Q', 'H', 'G'].includes(pt)) {
      // Khớp đúng mã đơn hoặc nằm trong kết quả kép (ví dụ T+Q)
      whereClauses.push('(primary_type = ? OR primary_type LIKE ? OR primary_type LIKE ?)');
      params.push(pt, `${pt}+%`, `%+${pt}`);
    } else {
      whereClauses.push('primary_type = ?');
      params.push(pt);
    }
  }

  if (query.date_from && /^\d{4}-\d{2}-\d{2}$/.test(String(query.date_from).trim())) {
    whereClauses.push('created_at >= ?');
    params.push(`${String(query.date_from).trim()}T00:00:00.000Z`);
  }

  if (query.date_to && /^\d{4}-\d{2}-\d{2}$/.test(String(query.date_to).trim())) {
    whereClauses.push('created_at <= ?');
    params.push(`${String(query.date_to).trim()}T23:59:59.999Z`);
  }

  if (query.has_info === 'yes') {
    whereClauses.push("(nickname IS NOT NULL AND nickname != '')");
  } else if (query.has_info === 'no') {
    whereClauses.push("(nickname IS NULL OR nickname = '')");
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
  const sortDir = String(query.sort || 'desc').toLowerCase() === 'asc' ? 'ASC' : 'DESC';

  return { whereSql, params, sortDir };
}

function escapeCsvCell(value) {
  if (value === null || value === undefined) return '';
  let str = String(value);
  // Chống CSV Formula Injection khi mở bằng Excel
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  str = str.replace(/"/g, '""');
  if (/[",\n\r]/.test(str)) {
    return `"${str}"`;
  }
  return str;
}

function createPublicRouter() {
  const router = express.Router();

  // GET /api/communication-test/questions
  router.get('/questions', (req, res) => {
    try {
      const testData = loadTestData();
      const payload = getPublicTestPayload(testData);
      res.setHeader('Cache-Control', 'no-cache');
      return res.json(payload);
    } catch (err) {
      console.error('[CommTest] Lỗi đọc dữ liệu câu hỏi:', err);
      return res.status(500).json({ error: 'Không thể tải dữ liệu bài test.' });
    }
  });

  // POST /api/communication-test/submit
  router.post('/submit', async (req, res) => {
    try {
      if (!checkRateLimit(req)) {
        return res.status(429).json({
          error: 'Bạn thao tác quá nhanh. Vui lòng đợi ít phút rồi thử lại.'
        });
      }

      const body = req.body || {};

      // Trường honeypot chống bot tự động
      if (body.website_url && String(body.website_url).trim() !== '') {
        return res.status(400).json({ error: 'Yêu cầu không hợp lệ.' });
      }

      const testData = loadTestData();
      const scored = scoreCommunicationTest(body.answers, testData);

      const nickname = sanitizeCleanText(body.nickname, 100);
      const age = validateAndParseAge(body.age);
      const ageGroup = deriveAgeGroup(age);
      const submissionToken = validateSubmissionToken(body.submission_token);

      let durationSeconds = parseInt(body.duration_seconds, 10);
      if (Number.isNaN(durationSeconds) || durationSeconds < 0) durationSeconds = 0;
      if (durationSeconds > 86400) durationSeconds = 86400;

      const consentGiven = body.consent_given === true;
      let saved = false;
      let duplicate = false;

      if (consentGiven) {
        if (submissionToken) {
          const existing = await getAsync(
            'SELECT id FROM communication_test_responses WHERE submission_token = ?',
            [submissionToken]
          );
          if (existing) {
            saved = true;
            duplicate = true;
          }
        }

        if (!duplicate) {
          const nowIso = new Date().toISOString();
          const recordId = crypto.randomUUID();
          const compactAnswers = scored.detailed_answers.map((a) => ({
            question_id: a.question_id,
            option_id: a.option_id,
            type: a.type
          }));

          await runAsync(
            `INSERT INTO communication_test_responses (
              id, submission_token, created_at, test_version, answers_json,
              score_t, score_q, score_h, score_g,
              primary_type, secondary_type, is_dual_result, show_bias_notice,
              context_scores_json, duration_seconds,
              age, age_group, nickname,
              consent_given, consented_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              recordId,
              submissionToken,
              nowIso,
              scored.test_version,
              JSON.stringify(compactAnswers),
              scored.scores.T,
              scored.scores.Q,
              scored.scores.H,
              scored.scores.G,
              scored.primary_type,
              scored.secondary_type,
              scored.is_dual_result ? 1 : 0,
              scored.show_bias_notice ? 1 : 0,
              JSON.stringify(scored.context_profile.contexts),
              durationSeconds,
              age,
              ageGroup,
              nickname,
              1,
              nowIso
            ]
          );
          saved = true;
        }
      }

      // Trả kết quả cho trang hiển thị (không kèm mảng detailed_answers nội bộ)
      const { detailed_answers, ...clientResult } = scored;

      return res.json({
        success: true,
        saved,
        duplicate,
        result: clientResult
      });
    } catch (err) {
      if (err instanceof ValidationError) {
        return res.status(err.statusCode || 400).json({ error: err.message });
      }
      console.error('[CommTest] Lỗi xử lý nộp bài:', err);
      return res.status(500).json({ error: 'Đã xảy ra lỗi phía máy chủ. Vui lòng thử lại.' });
    }
  });

  return router;
}

function createAdminRouter() {
  const router = express.Router();

  // Đảm bảo mọi API admin đều gắn noindex và không lưu cache
  router.use((req, res, next) => {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    next();
  });

  // GET /admin/api/communication-test/stats
  router.get('/stats', async (req, res) => {
    try {
      const testData = loadTestData();
      const totalRow = await getAsync('SELECT COUNT(*) AS total FROM communication_test_responses');
      const total = totalRow ? totalRow.total : 0;

      const dualRow = await getAsync(
        'SELECT COUNT(*) AS cnt FROM communication_test_responses WHERE is_dual_result = 1'
      );
      const biasRow = await getAsync(
        'SELECT COUNT(*) AS cnt FROM communication_test_responses WHERE show_bias_notice = 1'
      );

      const typeRows = await queryAsync(
        'SELECT primary_type, COUNT(*) AS count FROM communication_test_responses GROUP BY primary_type ORDER BY count DESC'
      );

      const ageRows = await queryAsync(
        `SELECT COALESCE(age_group, 'Không để lại') AS age_group, COUNT(*) AS count
         FROM communication_test_responses
         GROUP BY COALESCE(age_group, 'Không để lại')`
      );

      const dayRows = await queryAsync(
        `SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS count
         FROM communication_test_responses
         GROUP BY substr(created_at, 1, 10)
         ORDER BY day DESC
         LIMIT 30`
      );

      return res.json({
        total,
        dual_count: dualRow ? dualRow.cnt : 0,
        bias_notice_count: biasRow ? biasRow.cnt : 0,
        types_meta: Object.fromEntries(
          Object.entries(testData.types).map(([k, v]) => [
            k,
            { code: k, short_name: v.short_name, persona_name: v.persona_name, emoji: v.emoji }
          ])
        ),
        by_primary_type: typeRows || [],
        by_age_group: ageRows || [],
        by_day: (dayRows || []).reverse()
      });
    } catch (err) {
      console.error('[CommTest Admin] Lỗi thống kê:', err);
      return res.status(500).json({ error: 'Không thể tải thống kê.' });
    }
  });

  // GET /admin/api/communication-test/responses
  router.get('/responses', async (req, res) => {
    try {
      const page = Math.max(1, parseInt(req.query.page, 10) || 1);
      const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
      const offset = (page - 1) * limit;

      const { whereSql, params, sortDir } = buildFilterQuery(req.query);

      const countRow = await getAsync(
        `SELECT COUNT(*) AS total FROM communication_test_responses ${whereSql}`,
        params
      );
      const total = countRow ? countRow.total : 0;

      const rows = await queryAsync(
        `SELECT
          id, created_at, test_version,
          score_t, score_q, score_h, score_g,
          primary_type, secondary_type, is_dual_result, show_bias_notice,
          duration_seconds, age, age_group, nickname,
          consent_given, consented_at
         FROM communication_test_responses
         ${whereSql}
         ORDER BY created_at ${sortDir}
         LIMIT ? OFFSET ?`,
        [...params, limit, offset]
      );

      return res.json({
        total,
        page,
        limit,
        total_pages: Math.max(1, Math.ceil(total / limit)),
        items: rows || []
      });
    } catch (err) {
      console.error('[CommTest Admin] Lỗi truy vấn danh sách:', err);
      return res.status(500).json({ error: 'Không thể tải danh sách bản ghi.' });
    }
  });

  // GET /admin/api/communication-test/responses/:id
  router.get('/responses/:id', async (req, res) => {
    try {
      const row = await getAsync(
        'SELECT * FROM communication_test_responses WHERE id = ?',
        [req.params.id]
      );
      if (!row) {
        return res.status(404).json({ error: 'Không tìm thấy bản ghi.' });
      }

      const testData = loadTestData();
      let parsedAnswers = [];
      let parsedContexts = [];
      try {
        parsedAnswers = JSON.parse(row.answers_json || '[]');
      } catch (e) {}
      try {
        parsedContexts = JSON.parse(row.context_scores_json || '[]');
      } catch (e) {}

      const ansMap = new Map(parsedAnswers.map((a) => [a.question_id, a]));
      const letters = ['A', 'B', 'C', 'D'];

      const detailedQuestions = testData.questions.map((q) => {
        const chosen = ansMap.get(q.id);
        const optIndex = chosen ? q.options.findIndex((o) => o.id === chosen.option_id) : -1;
        const matchedOpt = optIndex >= 0 ? q.options[optIndex] : null;
        const typeCode = (chosen && chosen.type) || (matchedOpt && matchedOpt.type) || null;
        const typeInfo = typeCode && testData.types[typeCode] ? testData.types[typeCode] : null;

        return {
          question_id: q.id,
          question_number: q.number,
          context_label: q.context_label,
          prompt: q.prompt,
          option_id: chosen ? chosen.option_id : null,
          option_letter: optIndex >= 0 ? letters[optIndex] : '?',
          option_text: matchedOpt ? matchedOpt.text : '(Không xác định)',
          type_code: typeCode,
          type_name: typeInfo ? `${typeInfo.emoji} ${typeInfo.short_name}` : typeCode
        };
      });

      return res.json({
        record: {
          id: row.id,
          created_at: row.created_at,
          test_version: row.test_version,
          score_t: row.score_t,
          score_q: row.score_q,
          score_h: row.score_h,
          score_g: row.score_g,
          primary_type: row.primary_type,
          secondary_type: row.secondary_type,
          is_dual_result: row.is_dual_result,
          show_bias_notice: row.show_bias_notice,
          duration_seconds: row.duration_seconds,
          age: row.age,
          age_group: row.age_group,
          nickname: row.nickname,
          consent_given: row.consent_given,
          consented_at: row.consented_at
        },
        context_scores: parsedContexts,
        questions: detailedQuestions
      });
    } catch (err) {
      console.error('[CommTest Admin] Lỗi xem chi tiết:', err);
      return res.status(500).json({ error: 'Không thể tải chi tiết bản ghi.' });
    }
  });

  // GET /admin/api/communication-test/export
  router.get('/export', async (req, res) => {
    try {
      const testData = loadTestData();
      const { whereSql, params, sortDir } = buildFilterQuery(req.query);

      const rows = await queryAsync(
        `SELECT * FROM communication_test_responses ${whereSql} ORDER BY created_at ${sortDir}`,
        params
      );

      const questionOptionLetterMap = new Map();
      const letters = ['A', 'B', 'C', 'D'];
      for (const q of testData.questions) {
        const optMap = new Map();
        q.options.forEach((opt, idx) => {
          optMap.set(opt.id, { letter: letters[idx] || '', type: opt.type });
        });
        questionOptionLetterMap.set(q.id, optMap);
      }

      const headers = [
        'id',
        'created_at',
        'test_version',
        'primary_type',
        'secondary_type',
        'is_dual_result',
        'show_bias_notice',
        'score_T_thu_dong',
        'score_Q_quyet_doan',
        'score_H_hung_hang',
        'score_G_gian_tiep',
        'boi_canh_cong_viec',
        'boi_canh_ban_be',
        'boi_canh_gia_dinh',
        'boi_canh_nguoi_yeu',
        'boi_canh_mang_xa_hoi',
        'duration_seconds',
        'age',
        'age_group',
        'ten',
        'consent_given',
        'consented_at',
        ...Array.from({ length: 20 }, (_, i) => `q${i + 1}`)
      ];

      const csvLines = [headers.join(',')];

      for (const row of rows || []) {
        let parsedAnswers = [];
        let parsedContexts = [];
        try {
          parsedAnswers = JSON.parse(row.answers_json || '[]');
        } catch (e) {}
        try {
          parsedContexts = JSON.parse(row.context_scores_json || '[]');
        } catch (e) {}

        const ansByQ = new Map(parsedAnswers.map((a) => [a.question_id, a]));
        const ctxById = new Map(parsedContexts.map((c) => [c.context_id, c]));

        const formatCtx = (ctxId) => {
          const c = ctxById.get(ctxId);
          if (!c || !c.scores) return '';
          return `T:${c.scores.T}|Q:${c.scores.Q}|H:${c.scores.H}|G:${c.scores.G}`;
        };

        const qCells = [];
        for (let i = 1; i <= 20; i++) {
          const qId = `q${i}`;
          const ans = ansByQ.get(qId);
          if (!ans) {
            qCells.push('');
          } else {
            const meta = questionOptionLetterMap.get(qId)?.get(ans.option_id);
            const letter = meta ? meta.letter : ans.option_id;
            const tCode = ans.type || (meta ? meta.type : '');
            qCells.push(`${letter} (${tCode})`);
          }
        }

        const lineValues = [
          row.id,
          row.created_at,
          row.test_version,
          row.primary_type,
          row.secondary_type || '',
          row.is_dual_result,
          row.show_bias_notice,
          row.score_t,
          row.score_q,
          row.score_h,
          row.score_g,
          formatCtx('cong_viec'),
          formatCtx('ban_be'),
          formatCtx('gia_dinh'),
          formatCtx('nguoi_yeu'),
          formatCtx('mang_xa_hoi'),
          row.duration_seconds,
          row.age !== null && row.age !== undefined ? row.age : '',
          row.age_group || '',
          row.nickname || '',
          row.consent_given,
          row.consented_at,
          ...qCells
        ].map(escapeCsvCell);

        csvLines.push(lineValues.join(','));
      }

      const today = new Date().toISOString().slice(0, 10);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="type_giao_tiep_${today}.csv"`
      );
      // Ghi UTF-8 BOM để Microsoft Excel hiển thị chuẩn tiếng Việt
      res.write('\ufeff');
      return res.end(csvLines.join('\r\n'));
    } catch (err) {
      console.error('[CommTest Admin] Lỗi xuất CSV:', err);
      return res.status(500).send('Lỗi xuất dữ liệu CSV.');
    }
  });

  // DELETE /admin/api/communication-test/responses/:id
  router.delete('/responses/:id', async (req, res) => {
    try {
      const result = await runAsync(
        'DELETE FROM communication_test_responses WHERE id = ?',
        [req.params.id]
      );
      if (!result || result.changes === 0) {
        return res.status(404).json({ error: 'Không tìm thấy bản ghi để xóa.' });
      }
      return res.json({ success: true });
    } catch (err) {
      console.error('[CommTest Admin] Lỗi xóa bản ghi:', err);
      return res.status(500).json({ error: 'Không thể xóa bản ghi.' });
    }
  });

  return router;
}

module.exports = {
  createPublicRouter,
  createAdminRouter
};
