const fs = require('fs');
const path = require('path');

const DATA_FILE_PATH = path.join(__dirname, 'data', 'communication-test.json');

class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
    this.statusCode = 400;
  }
}

function loadTestData() {
  const raw = fs.readFileSync(DATA_FILE_PATH, 'utf8');
  return JSON.parse(raw);
}

/**
 * Tạo payload công khai gửi về trình duyệt (ẩn hoàn toàn trường type và quy tắc chấm điểm)
 */
function getPublicTestPayload(testData = loadTestData()) {
  return {
    test_id: testData.test_id,
    test_version: testData.test_version,
    title: testData.title,
    subtitle: testData.subtitle,
    seo: testData.seo,
    intro: testData.intro,
    instructions: testData.instructions,
    contexts: testData.contexts.map((c) => ({
      id: c.id,
      label: c.label
    })),
    questions: testData.questions.map((q) => ({
      id: q.id,
      number: q.number,
      context_id: q.context_id,
      context_label: q.context_label,
      prompt: q.prompt,
      options: q.options.map((opt) => ({
        id: opt.id,
        text: opt.text
      }))
    }))
  };
}

/**
 * Chuẩn hóa và kiểm tra hợp lệ 20 câu trả lời gửi lên
 * Hỗ trợ dạng object { q1: "q1_1", ... } hoặc mảng [{ question_id: "q1", option_id: "q1_1" }, ...]
 */
function normalizeAnswers(rawAnswers, testData) {
  if (!rawAnswers || typeof rawAnswers !== 'object') {
    throw new ValidationError('Dữ liệu câu trả lời không hợp lệ.');
  }

  const answerMap = new Map();

  if (Array.isArray(rawAnswers)) {
    for (const item of rawAnswers) {
      if (!item || typeof item !== 'object') {
        throw new ValidationError('Định dạng phần tử câu trả lời không hợp lệ.');
      }
      const qId = String(item.question_id || '').trim();
      const optId = String(item.option_id || '').trim();
      if (!qId || !optId) {
        throw new ValidationError('Thiếu mã câu hỏi hoặc mã lựa chọn.');
      }
      if (answerMap.has(qId)) {
        throw new ValidationError(`Câu hỏi "${qId}" bị gửi trùng lặp.`);
      }
      answerMap.set(qId, optId);
    }
  } else {
    const keys = Object.keys(rawAnswers);
    for (const k of keys) {
      const qId = String(k).trim();
      const val = rawAnswers[k];
      if (typeof val !== 'string' || !val.trim()) {
        throw new ValidationError(`Lựa chọn của câu "${qId}" không hợp lệ.`);
      }
      answerMap.set(qId, val.trim());
    }
  }

  const expectedCount = testData.questions.length;
  if (answerMap.size !== expectedCount) {
    throw new ValidationError(`Cần trả lời đủ ${expectedCount} câu hỏi (nhận được ${answerMap.size} câu).`);
  }

  const detailedAnswers = [];

  for (const question of testData.questions) {
    if (!answerMap.has(question.id)) {
      throw new ValidationError(`Thiếu câu trả lời cho câu ${question.number} (${question.id}).`);
    }
    const selectedOptionId = answerMap.get(question.id);
    const matchedOption = question.options.find((opt) => opt.id === selectedOptionId);
    if (!matchedOption) {
      throw new ValidationError(`Lựa chọn "${selectedOptionId}" không hợp lệ cho câu ${question.number}.`);
    }

    detailedAnswers.push({
      question_id: question.id,
      question_number: question.number,
      context_id: question.context_id,
      option_id: matchedOption.id,
      type: matchedOption.type
    });
  }

  return detailedAnswers;
}

/**
 * Hàm tính điểm thuần túy (pure function) theo đúng Mục 5 của tài liệu bài test
 */
function scoreCommunicationTest(rawAnswers, testData = loadTestData()) {
  const detailedAnswers = normalizeAnswers(rawAnswers, testData);
  const config = testData.scoring_config;
  const typeOrder = config.type_order || ['T', 'Q', 'H', 'G'];

  const scores = {};
  for (const code of typeOrder) {
    scores[code] = 0;
  }

  const answerByQuestionId = new Map();
  for (const ans of detailedAnswers) {
    if (scores[ans.type] === undefined) {
      throw new ValidationError(`Mã type không xác định: ${ans.type}`);
    }
    scores[ans.type] += 1;
    answerByQuestionId.set(ans.question_id, ans);
  }

  const totalScore = Object.values(scores).reduce((sum, v) => sum + v, 0);
  const maxScore = Math.max(...typeOrder.map((code) => scores[code]));
  const primaryTypes = typeOrder.filter((code) => scores[code] === maxScore);

  const isDualResult = primaryTypes.length > 1;
  const primaryType = primaryTypes.join('+');

  let secondaryTypes = [];
  let secondaryType = null;
  let secondaryText = null;

  if (!isDualResult) {
    const remainingTypes = typeOrder.filter((code) => code !== primaryTypes[0] && scores[code] > 0);
    if (remainingTypes.length > 0) {
      const secondMax = Math.max(...remainingTypes.map((code) => scores[code]));
      const gap = maxScore - secondMax;
      const maxGap = typeof config.secondary_max_gap === 'number' ? config.secondary_max_gap : 2;

      if (gap <= maxGap) {
        secondaryTypes = remainingTypes.filter((code) => scores[code] === secondMax);
        secondaryType = secondaryTypes.join('+');

        const primaryLabel = `${testData.types[primaryTypes[0]].persona_name} (${testData.types[primaryTypes[0]].short_name})`;
        const secondaryLabel = secondaryTypes
          .map((code) => `${testData.types[code].persona_name} (${testData.types[code].short_name})`)
          .join(' và ');

        secondaryText = (config.secondary_template || 'Bạn thiên về {primary}, nhưng cũng có xu hướng {secondary}.')
          .replace('{primary}', primaryLabel)
          .replace('{secondary}', secondaryLabel);
      }
    }
  }

  // Khung nhắc thiên kiến "chọn đáp án văn minh": Quyết đoán cao nhất nhưng H + G >= ngưỡng (mặc định 7)
  const hgSum = (scores.H || 0) + (scores.G || 0);
  const hgThreshold = typeof config.bias_notice_hg_threshold === 'number' ? config.bias_notice_hg_threshold : 7;
  const showBiasNotice = primaryTypes.includes('Q') && hgSum >= hgThreshold;
  const biasNoticeText = showBiasNotice ? config.bias_notice_text : null;

  // Hồ sơ theo 5 bối cảnh (4 câu mỗi bối cảnh)
  const contextBreakdown = testData.contexts.map((ctx) => {
    const ctxScores = { T: 0, Q: 0, H: 0, G: 0 };
    for (const qId of ctx.question_ids) {
      const ans = answerByQuestionId.get(qId);
      if (ans) {
        ctxScores[ans.type] += 1;
      }
    }
    const ctxMax = Math.max(...typeOrder.map((code) => ctxScores[code]));
    const dominantTypes = typeOrder.filter((code) => ctxScores[code] === ctxMax && ctxMax > 0);

    const nonQTypes = ['T', 'H', 'G'];
    const nonQMax = Math.max(...nonQTypes.map((code) => ctxScores[code]));
    const dominantNonQTypes = nonQMax > 0
      ? nonQTypes.filter((code) => ctxScores[code] === nonQMax)
      : [];

    const clearCount = ctxScores.Q;
    const deviationCount = ctx.question_ids.length - clearCount;

    return {
      context_id: ctx.id,
      context_label: ctx.label,
      total_questions: ctx.question_ids.length,
      scores: ctxScores,
      clear_count: clearCount,
      deviation_count: deviationCount,
      dominant_types: dominantTypes,
      dominant_non_q_types: dominantNonQTypes
    };
  });

  const maxDeviation = Math.max(...contextBreakdown.map((c) => c.deviation_count));
  const leastClearContexts = maxDeviation > 0
    ? contextBreakdown
        .filter((c) => c.deviation_count === maxDeviation)
        .map((c) => ({
          context_id: c.context_id,
          context_label: c.context_label,
          deviation_count: c.deviation_count,
          total_questions: c.total_questions,
          dominant_non_q_types: c.dominant_non_q_types,
          dominant_non_q_labels: c.dominant_non_q_types.map((code) => testData.types[code].short_name)
        }))
    : [];

  const resultCards = primaryTypes.map((code) => testData.types[code]);
  const secondaryCards = secondaryTypes.map((code) => testData.types[code]);

  return {
    test_version: testData.test_version,
    total_score: totalScore,
    scores,
    primary_type: primaryType,
    primary_types: primaryTypes,
    secondary_type: secondaryType,
    secondary_types: secondaryTypes,
    secondary_text: secondaryText,
    is_dual_result: isDualResult,
    show_bias_notice: showBiasNotice,
    bias_notice_text: biasNoticeText,
    hg_sum: hgSum,
    context_profile: {
      heading: config.context_deviation_heading,
      contexts: contextBreakdown,
      least_clear_contexts: leastClearContexts
    },
    result_cards: resultCards,
    secondary_cards: secondaryCards,
    result_common: testData.result_common,
    types_meta: Object.fromEntries(
      typeOrder.map((code) => [
        code,
        {
          code,
          short_name: testData.types[code].short_name,
          persona_name: testData.types[code].persona_name,
          emoji: testData.types[code].emoji,
          display_title: testData.types[code].display_title
        }
      ])
    ),
    detailed_answers: detailedAnswers
  };
}

function deriveAgeGroup(age) {
  if (age === null || age === undefined || age === '') return null;
  const n = Number(age);
  if (!Number.isInteger(n) || n < 18) return null;
  if (n <= 22) return '18–22';
  if (n <= 26) return '23–26';
  if (n <= 30) return '27–30';
  return 'Trên 30';
}

module.exports = {
  ValidationError,
  loadTestData,
  getPublicTestPayload,
  normalizeAnswers,
  scoreCommunicationTest,
  deriveAgeGroup
};
