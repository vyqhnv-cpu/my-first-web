const express = require('express');
const { queryAsync, runAsync, getAsync } = require('../lib/db');

const ATTACHMENT_ITEMS = [
  { id: 1, dim: 'A', rev: false, text: 'Tôi hay lo rằng người thân thiết không quan tâm đến mình nhiều như mình quan tâm họ.' },
  { id: 2, dim: 'V', rev: false, text: 'Tôi thấy không thoải mái khi phải chia sẻ cảm xúc sâu sắc với người thân thiết.' },
  { id: 3, dim: 'A', rev: false, text: 'Khi người ấy lâu không phản hồi tin nhắn, tôi bất an và hay nghĩ đến điều tệ nhất.' },
  { id: 4, dim: 'V', rev: true, text: 'Tôi dễ dàng thể hiện tình cảm với người thân thiết.' },
  { id: 5, dim: 'A', rev: false, text: 'Tôi sợ bị bỏ rơi khi mối quan hệ trở nên gắn bó hơn.' },
  { id: 6, dim: 'V', rev: false, text: 'Khi người ấy muốn gần gũi hơn, tôi có xu hướng lùi lại.' },
  { id: 7, dim: 'A', rev: true, text: 'Tôi hiếm khi lo lắng về việc bị người thân thiết rời bỏ.' },
  { id: 8, dim: 'V', rev: false, text: 'Tôi thích tự giải quyết vấn đề hơn là nhờ người ấy giúp.' },
  { id: 9, dim: 'A', rev: false, text: 'Tôi thường nghĩ mình chưa đủ tốt để người khác ở lại lâu dài.' },
  { id: 10, dim: 'V', rev: true, text: 'Tôi thoải mái dựa vào người thân thiết những lúc khó khăn.' },
  { id: 11, dim: 'A', rev: false, text: 'Tôi cần được người ấy trấn an thường xuyên rằng họ vẫn coi trọng tôi.' },
  { id: 12, dim: 'V', rev: false, text: 'Tôi thấy việc dựa dẫm vào người khác là một dạng yếu đuối.' },
  { id: 13, dim: 'A', rev: false, text: 'Tôi dễ ghen tị hoặc nhạy cảm khi người ấy dành nhiều thời gian cho người khác.' },
  { id: 14, dim: 'V', rev: false, text: 'Khi ai đó đòi hỏi quá nhiều sự gần gũi, tôi thấy ngột ngạt.' },
  { id: 15, dim: 'A', rev: true, text: 'Tôi tin người ấy vẫn ở bên mình dù hai người có lúc bất đồng.' },
  { id: 16, dim: 'V', rev: false, text: 'Tôi giữ một khoảng cách nhất định để không phụ thuộc vào ai.' },
  { id: 17, dim: 'A', rev: false, text: 'Tôi thấy rất khó chịu khi người ấy có vẻ xa cách, dù chỉ trong thời gian ngắn.' },
  { id: 18, dim: 'V', rev: true, text: 'Tôi dễ dàng chia sẻ suy nghĩ và cảm xúc thật của mình.' },
  { id: 19, dim: 'A', rev: false, text: 'Tôi hay nghĩ nhiều về khả năng mối quan hệ của mình sẽ kết thúc.' },
  { id: 20, dim: 'V', rev: false, text: 'Tôi khó mở lòng nói về những điều riêng tư.' },
  { id: 21, dim: 'A', rev: false, text: 'Tôi mong muốn hòa làm một với người ấy, và điều này đôi khi khiến họ e ngại.' },
  { id: 22, dim: 'V', rev: true, text: 'Tôi thấy thoải mái khi gần gũi về mặt cảm xúc.' },
  { id: 23, dim: 'A', rev: false, text: 'Sau khi cãi vã, tôi lo lắng kéo dài cho đến khi hai người làm lành.' },
  { id: 24, dim: 'V', rev: false, text: 'Khi xung đột nổi lên, tôi thường rút lui thay vì nói chuyện thẳng.' }
];

const SCALE_LABELS = {
  1: 'Hoàn toàn không đồng ý',
  2: 'Không đồng ý',
  3: 'Hơi không đồng ý',
  4: 'Trung lập',
  5: 'Hơi đồng ý',
  6: 'Đồng ý',
  7: 'Hoàn toàn đồng ý'
};

function escapeCsvCell(value) {
  if (value === null || value === undefined) return '';
  let str = String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  str = str.replace(/"/g, '""');
  if (/[",\n\r]/.test(str)) {
    return `"${str}"`;
  }
  return str;
}

function isFlatResponse(row) {
  const vals = [];
  for (let i = 1; i <= 24; i++) {
    const v = Number(row[`q${i}`]);
    if (!Number.isNaN(v)) vals.push(v);
  }
  if (vals.length === 0) return false;
  return vals.every((v) => v === vals[0]);
}

function buildFilterQuery(query) {
  const whereClauses = [];
  const params = [];

  if (query.style && String(query.style).trim()) {
    whereClauses.push('style = ?');
    params.push(String(query.style).trim());
  }

  if (query.gender && String(query.gender).trim()) {
    whereClauses.push('gender = ?');
    params.push(String(query.gender).trim());
  }

  if (query.relationship_status && String(query.relationship_status).trim()) {
    whereClauses.push('relationship_status = ?');
    params.push(String(query.relationship_status).trim());
  }

  if (query.search && String(query.search).trim()) {
    const kw = `%${String(query.search).trim()}%`;
    whereClauses.push('(district LIKE ? OR occupation LIKE ? OR relationship_status LIKE ? OR CAST(age AS TEXT) LIKE ?)');
    params.push(kw, kw, kw, kw);
  }

  if (query.quality === 'valid') {
    whereClauses.push('duration_seconds >= 90');
  } else if (query.quality === 'fast') {
    whereClauses.push('duration_seconds < 90');
  }

  if (query.date_from && /^\d{4}-\d{2}-\d{2}$/.test(String(query.date_from).trim())) {
    whereClauses.push('submitted_at >= ?');
    params.push(`${String(query.date_from).trim()}T00:00:00.000Z`);
  }

  if (query.date_to && /^\d{4}-\d{2}-\d{2}$/.test(String(query.date_to).trim())) {
    whereClauses.push('submitted_at <= ?');
    params.push(`${String(query.date_to).trim()}T23:59:59.999Z`);
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
  const sortDir = String(query.sort || 'desc').toLowerCase() === 'asc' ? 'ASC' : 'DESC';

  return { whereSql, params, sortDir };
}

function createAdminRouter() {
  const router = express.Router();

  router.use((req, res, next) => {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    next();
  });

  // GET /admin/api/attachment-test/stats
  router.get('/stats', async (req, res) => {
    try {
      const allRows = await queryAsync(
        `SELECT submitted_at, duration_seconds, age, gender, relationship_status,
                q1,q2,q3,q4,q5,q6,q7,q8,q9,q10,q11,q12,q13,q14,q15,q16,q17,q18,q19,q20,q21,q22,q23,q24,
                anxiety_score, avoidance_score, style
         FROM attachment_responses`
      );

      const rows = allRows || [];
      const total = rows.length;
      let sumAnx = 0;
      let sumAvd = 0;
      let qualityWarnCount = 0;

      const styleCounts = new Map();
      const genderCounts = new Map();
      const dayCounts = new Map();

      for (const r of rows) {
        sumAnx += Number(r.anxiety_score) || 0;
        sumAvd += Number(r.avoidance_score) || 0;

        if ((Number(r.duration_seconds) || 0) < 90 || isFlatResponse(r)) {
          qualityWarnCount += 1;
        }

        const st = r.style || 'Chưa phân loại';
        styleCounts.set(st, (styleCounts.get(st) || 0) + 1);

        const gd = r.gender && String(r.gender).trim() ? String(r.gender).trim() : 'Không nêu';
        genderCounts.set(gd, (genderCounts.get(gd) || 0) + 1);

        const day = r.submitted_at ? String(r.submitted_at).slice(0, 10) : 'Không rõ';
        dayCounts.set(day, (dayCounts.get(day) || 0) + 1);
      }

      const by_style = Array.from(styleCounts.entries())
        .map(([style, count]) => ({ style, count }))
        .sort((a, b) => b.count - a.count);

      const by_gender = Array.from(genderCounts.entries())
        .map(([gender, count]) => ({ gender, count }))
        .sort((a, b) => b.count - a.count);

      const by_day = Array.from(dayCounts.entries())
        .map(([day, count]) => ({ day, count }))
        .sort((a, b) => a.day.localeCompare(b.day))
        .slice(-30);

      return res.json({
        total,
        avg_anxiety: total > 0 ? Number((sumAnx / total).toFixed(2)) : 0,
        avg_avoidance: total > 0 ? Number((sumAvd / total).toFixed(2)) : 0,
        quality_warning_count: qualityWarnCount,
        by_style,
        by_gender,
        by_day
      });
    } catch (err) {
      console.error('[AttachmentAdmin] Lỗi thống kê:', err);
      return res.status(500).json({ error: 'Không thể tải thống kê bài test gắn bó.' });
    }
  });

  // GET /admin/api/attachment-test/responses
  router.get('/responses', async (req, res) => {
    try {
      const page = Math.max(1, parseInt(req.query.page, 10) || 1);
      const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
      const offset = (page - 1) * limit;

      const { whereSql, params, sortDir } = buildFilterQuery(req.query);

      const countRow = await getAsync(
        `SELECT COUNT(*) AS total FROM attachment_responses ${whereSql}`,
        params
      );
      const total = countRow ? countRow.total : 0;

      // Tuyệt đối KHÔNG chọn cột link_code để bảo vệ tính ẩn danh giữa 2 kho dữ liệu
      const rows = await queryAsync(
        `SELECT
          response_id, submitted_at, version, duration_seconds,
          age, gender, district, years_in_hcmc,
          occupation, living_with, relationship_status, num_relationships,
          q1,q2,q3,q4,q5,q6,q7,q8,q9,q10,q11,q12,q13,q14,q15,q16,q17,q18,q19,q20,q21,q22,q23,q24,
          anxiety_score, avoidance_score, style
         FROM attachment_responses
         ${whereSql}
         ORDER BY submitted_at ${sortDir}
         LIMIT ? OFFSET ?`,
        [...params, limit, offset]
      );

      const items = (rows || []).map((r) => {
        const flat = isFlatResponse(r);
        const fast = (Number(r.duration_seconds) || 0) < 90;
        const nearThreshold =
          Math.abs((Number(r.anxiety_score) || 0) - 4.0) <= 0.5 ||
          Math.abs((Number(r.avoidance_score) || 0) - 4.0) <= 0.5;

        return {
          response_id: r.response_id,
          submitted_at: r.submitted_at,
          version: r.version,
          duration_seconds: r.duration_seconds,
          age: r.age,
          gender: r.gender,
          district: r.district,
          years_in_hcmc: r.years_in_hcmc,
          occupation: r.occupation,
          living_with: r.living_with,
          relationship_status: r.relationship_status,
          num_relationships: r.num_relationships,
          anxiety_score: r.anxiety_score,
          avoidance_score: r.avoidance_score,
          style: r.style,
          near_threshold: nearThreshold,
          quality_fast: fast,
          quality_flat: flat
        };
      });

      return res.json({
        total,
        page,
        limit,
        total_pages: Math.max(1, Math.ceil(total / limit)),
        items
      });
    } catch (err) {
      console.error('[AttachmentAdmin] Lỗi truy vấn danh sách:', err);
      return res.status(500).json({ error: 'Không thể tải danh sách kết quả.' });
    }
  });

  // GET /admin/api/attachment-test/responses/:id
  router.get('/responses/:id', async (req, res) => {
    try {
      const row = await getAsync(
        `SELECT
          response_id, submitted_at, version, duration_seconds,
          age, gender, district, years_in_hcmc,
          occupation, living_with, relationship_status, num_relationships,
          q1,q2,q3,q4,q5,q6,q7,q8,q9,q10,q11,q12,q13,q14,q15,q16,q17,q18,q19,q20,q21,q22,q23,q24,
          anxiety_score, avoidance_score, style
         FROM attachment_responses
         WHERE response_id = ?`,
        [req.params.id]
      );

      if (!row) {
        return res.status(404).json({ error: 'Không tìm thấy bản ghi.' });
      }

      const questions = ATTACHMENT_ITEMS.map((item) => {
        const rawVal = Number(row[`q${item.id}`]);
        const validVal = !Number.isNaN(rawVal) && rawVal >= 1 && rawVal <= 7 ? rawVal : null;
        const effectiveScore = validVal !== null ? (item.rev ? 8 - validVal : validVal) : null;

        return {
          question_number: item.id,
          question_id: `q${item.id}`,
          dimension: item.dim,
          dimension_label: item.dim === 'A' ? 'Lo âu' : 'Né tránh',
          is_reversed: item.rev,
          prompt: item.text,
          raw_value: validVal,
          scale_label: validVal !== null ? SCALE_LABELS[validVal] : 'Không xác định',
          effective_score: effectiveScore
        };
      });

      const flat = isFlatResponse(row);
      const fast = (Number(row.duration_seconds) || 0) < 90;
      const nearThreshold =
        Math.abs((Number(row.anxiety_score) || 0) - 4.0) <= 0.5 ||
        Math.abs((Number(row.avoidance_score) || 0) - 4.0) <= 0.5;

      return res.json({
        record: {
          response_id: row.response_id,
          submitted_at: row.submitted_at,
          version: row.version,
          duration_seconds: row.duration_seconds,
          age: row.age,
          gender: row.gender,
          district: row.district,
          years_in_hcmc: row.years_in_hcmc,
          occupation: row.occupation,
          living_with: row.living_with,
          relationship_status: row.relationship_status,
          num_relationships: row.num_relationships,
          anxiety_score: row.anxiety_score,
          avoidance_score: row.avoidance_score,
          style: row.style,
          near_threshold: nearThreshold,
          quality_fast: fast,
          quality_flat: flat
        },
        questions
      });
    } catch (err) {
      console.error('[AttachmentAdmin] Lỗi xem chi tiết:', err);
      return res.status(500).json({ error: 'Không thể tải chi tiết bản ghi.' });
    }
  });

  // GET /admin/api/attachment-test/export
  router.get('/export', async (req, res) => {
    try {
      const format = String(req.query.format || 'readable').toLowerCase();
      const { whereSql, params, sortDir } = buildFilterQuery(req.query);

      const rows = await queryAsync(
        `SELECT
          response_id, submitted_at, version, duration_seconds,
          age, gender, district, years_in_hcmc,
          occupation, living_with, relationship_status, num_relationships,
          q1,q2,q3,q4,q5,q6,q7,q8,q9,q10,q11,q12,q13,q14,q15,q16,q17,q18,q19,q20,q21,q22,q23,q24,
          anxiety_score, avoidance_score, style
         FROM attachment_responses
         ${whereSql}
         ORDER BY submitted_at ${sortDir}`,
        params
      );

      const today = new Date().toISOString().slice(0, 10);

      if (format === 'raw') {
        const headers = [
          'response_id',
          'submitted_at',
          'version',
          'duration_seconds',
          'age',
          'gender',
          'district',
          'years_in_hcmc',
          'occupation',
          'living_with',
          'relationship_status',
          'num_relationships',
          ...ATTACHMENT_ITEMS.map((it) => `q${it.id}`),
          'anxiety_score',
          'avoidance_score',
          'style'
        ];

        const csvLines = [headers.join(',')];
        for (const r of rows || []) {
          const vals = headers.map((h) => escapeCsvCell(r[h]));
          csvLines.push(vals.join(','));
        }

        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="gan_bo_so_lieu_tho_${today}.csv"`);
        res.write('\ufeff');
        return res.end(csvLines.join('\r\n'));
      }

      // Mặc định: readable CSV (ghi rõ câu hỏi và mức độ đồng ý bằng tiếng Việt)
      const headers = [
        'Mã bản ghi',
        'Thời điểm nộp',
        'Phong cách gắn bó',
        'Điểm Lo âu (/7)',
        'Điểm Né tránh (/7)',
        'Thời gian làm (giây)',
        'Tuổi',
        'Giới tính',
        'Quận/Huyện',
        'Thời gian ở TP.HCM',
        'Công việc hiện tại',
        'Sống cùng',
        'Tình trạng mối quan hệ',
        'Số MQH nghiêm túc đã có',
        ...ATTACHMENT_ITEMS.map((it) => {
          const dimName = it.dim === 'A' ? 'Lo âu' : 'Né tránh';
          const revTag = it.rev ? ' - Câu đảo' : '';
          return `Câu ${it.id} [${dimName}${revTag}]: ${it.text}`;
        })
      ];

      const csvLines = [headers.map(escapeCsvCell).join(',')];

      for (const r of rows || []) {
        const qCells = ATTACHMENT_ITEMS.map((it) => {
          const rawVal = Number(r[`q${it.id}`]);
          if (Number.isNaN(rawVal) || rawVal < 1 || rawVal > 7) return '';
          const label = SCALE_LABELS[rawVal];
          const eff = it.rev ? 8 - rawVal : rawVal;
          const dimName = it.dim === 'A' ? 'Lo âu' : 'Né tránh';
          return it.rev
            ? `${rawVal} - ${label} (Đảo -> ${dimName}: ${eff}/7)`
            : `${rawVal} - ${label} (${dimName}: ${eff}/7)`;
        });

        const lineValues = [
          r.response_id,
          r.submitted_at,
          r.style,
          r.anxiety_score !== null && r.anxiety_score !== undefined ? Number(r.anxiety_score).toFixed(2) : '',
          r.avoidance_score !== null && r.avoidance_score !== undefined ? Number(r.avoidance_score).toFixed(2) : '',
          r.duration_seconds,
          r.age,
          r.gender,
          r.district,
          r.years_in_hcmc,
          r.occupation,
          r.living_with,
          r.relationship_status,
          r.num_relationships,
          ...qCells
        ].map(escapeCsvCell);

        csvLines.push(lineValues.join(','));
      }

      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="gan_bo_chi_tiet_${today}.csv"`);
      res.write('\ufeff');
      return res.end(csvLines.join('\r\n'));
    } catch (err) {
      console.error('[AttachmentAdmin] Lỗi xuất CSV:', err);
      return res.status(500).send('Lỗi xuất dữ liệu CSV.');
    }
  });

  // DELETE /admin/api/attachment-test/responses/:id
  router.delete('/responses/:id', async (req, res) => {
    try {
      const result = await runAsync(
        'DELETE FROM attachment_responses WHERE response_id = ?',
        [req.params.id]
      );
      if (!result || result.changes === 0) {
        return res.status(404).json({ error: 'Không tìm thấy bản ghi để xóa.' });
      }
      return res.json({ success: true });
    } catch (err) {
      console.error('[AttachmentAdmin] Lỗi xóa bản ghi:', err);
      return res.status(500).json({ error: 'Không thể xóa bản ghi.' });
    }
  });

  return router;
}

module.exports = {
  ATTACHMENT_ITEMS,
  SCALE_LABELS,
  createAdminRouter
};
