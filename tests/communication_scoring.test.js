const test = require('node:test');
const assert = require('node:assert/strict');

const {
  ValidationError,
  loadTestData,
  getPublicTestPayload,
  scoreCommunicationTest,
  deriveAgeGroup
} = require('../lib/communication_scoring');

const testData = loadTestData();

/**
 * Helper tạo bộ 20 câu trả lời theo danh sách mã type mong muốn cho từng câu (mảng 20 phần tử 'T'|'Q'|'H'|'G')
 */
function buildAnswersByTypes(desiredTypes, data = testData) {
  assert.equal(desiredTypes.length, data.questions.length);
  const answers = {};
  data.questions.forEach((q, idx) => {
    const wantedType = desiredTypes[idx];
    const opt = q.options.find((o) => o.type === wantedType);
    assert.ok(opt, `Không tìm thấy lựa chọn type ${wantedType} ở câu ${q.id}`);
    answers[q.id] = opt.id;
  });
  return answers;
}

test('Dữ liệu bài test: đủ 20 câu, 5 bối cảnh và cân bằng vị trí A-D (mỗi type 5 lần mỗi vị trí)', () => {
  assert.equal(testData.questions.length, 20);
  assert.equal(testData.contexts.length, 5);

  const posCounts = [
    { T: 0, Q: 0, H: 0, G: 0 },
    { T: 0, Q: 0, H: 0, G: 0 },
    { T: 0, Q: 0, H: 0, G: 0 },
    { T: 0, Q: 0, H: 0, G: 0 }
  ];

  for (const q of testData.questions) {
    assert.equal(q.options.length, 4);
    const seenTypes = new Set();
    q.options.forEach((opt, idx) => {
      seenTypes.add(opt.type);
      posCounts[idx][opt.type] += 1;
    });
    assert.equal(seenTypes.size, 4, `Câu ${q.id} phải có đủ 4 type khác nhau`);
  }

  for (let pos = 0; pos < 4; pos++) {
    assert.deepEqual(posCounts[pos], { T: 5, Q: 5, H: 5, G: 5 });
  }
});

test('Payload công khai ẩn hoàn toàn mã type và cấu hình chấm điểm', () => {
  const pub = getPublicTestPayload(testData);
  assert.equal(pub.questions.length, 20);
  assert.equal(pub.scoring_config, undefined);
  for (const q of pub.questions) {
    for (const opt of q.options) {
      assert.equal(opt.type, undefined);
      assert.ok(opt.id);
      assert.ok(opt.text);
    }
  }
});

test('Ca 1: Toàn bộ 20 câu chọn cùng một type (T, Q, H, G)', () => {
  for (const targetType of ['T', 'Q', 'H', 'G']) {
    const answers = buildAnswersByTypes(Array(20).fill(targetType));
    const res = scoreCommunicationTest(answers, testData);

    assert.equal(res.total_score, 20);
    assert.equal(res.scores[targetType], 20);
    assert.equal(res.primary_type, targetType);
    assert.deepEqual(res.primary_types, [targetType]);
    assert.equal(res.secondary_type, null);
    assert.equal(res.is_dual_result, false);
    assert.equal(res.show_bias_notice, false);
    assert.equal(res.result_cards.length, 1);
    assert.equal(res.result_cards[0].code, targetType);
  }
});

test('Ca 2: Hòa ở vị trí cao nhất -> kết quả kép và trả về phần mô tả của cả hai type', () => {
  // 9 câu T, 9 câu Q, 1 câu H, 1 câu G => T và Q hòa ở 9 điểm
  const types = [
    ...Array(9).fill('T'),
    ...Array(9).fill('Q'),
    'H',
    'G'
  ];
  const res = scoreCommunicationTest(buildAnswersByTypes(types), testData);

  assert.equal(res.scores.T, 9);
  assert.equal(res.scores.Q, 9);
  assert.equal(res.is_dual_result, true);
  assert.equal(res.primary_type, 'T+Q');
  assert.deepEqual(res.primary_types, ['T', 'Q']);
  assert.equal(res.secondary_type, null);
  assert.equal(res.result_cards.length, 2);
  assert.equal(res.result_cards[0].code, 'T');
  assert.equal(res.result_cards[1].code, 'Q');
});

test('Ca 3: Chênh lệch <= 2 điểm có type phụ; chênh lệch >= 3 điểm không có type phụ', () => {
  // Q = 9, T = 7 (chênh 2 điểm), H = 2, G = 2 -> có type phụ T
  const diff2 = [
    ...Array(9).fill('Q'),
    ...Array(7).fill('T'),
    'H', 'H',
    'G', 'G'
  ];
  const resDiff2 = scoreCommunicationTest(buildAnswersByTypes(diff2), testData);
  assert.equal(resDiff2.primary_type, 'Q');
  assert.equal(resDiff2.secondary_type, 'T');
  assert.equal(resDiff2.is_dual_result, false);
  assert.match(resDiff2.secondary_text, /Bạn thiên về .*Quyết đoán.*, nhưng cũng có xu hướng .*Thụ động\)\./);

  // Q = 10, T = 7 (chênh 3 điểm), H = 2, G = 1 -> KHÔNG có type phụ
  const diff3 = [
    ...Array(10).fill('Q'),
    ...Array(7).fill('T'),
    'H', 'H',
    'G'
  ];
  const resDiff3 = scoreCommunicationTest(buildAnswersByTypes(diff3), testData);
  assert.equal(resDiff3.primary_type, 'Q');
  assert.equal(resDiff3.secondary_type, null);
  assert.equal(resDiff3.secondary_text, null);
});

test('Ca 4: Quyết đoán cao nhất nhưng H + G >= 7 -> hiển thị khung nhắc thiên kiến', () => {
  // Q = 10, H = 4, G = 3 (H+G = 7), T = 3 -> hiện khung nhắc
  const withBias = [
    ...Array(10).fill('Q'),
    ...Array(4).fill('H'),
    ...Array(3).fill('G'),
    ...Array(3).fill('T')
  ];
  const resBias = scoreCommunicationTest(buildAnswersByTypes(withBias), testData);
  assert.equal(resBias.primary_type, 'Q');
  assert.equal(resBias.hg_sum, 7);
  assert.equal(resBias.show_bias_notice, true);
  assert.equal(
    resBias.bias_notice_text,
    'Bạn rõ ràng ở nhiều tình huống, nhưng vẫn có những bối cảnh bạn phản ứng khác. Xem hồ sơ theo bối cảnh bên dưới.'
  );

  // Q = 10, H = 3, G = 3 (H+G = 6), T = 4 -> KHÔNG hiện khung nhắc
  const withoutBias = [
    ...Array(10).fill('Q'),
    ...Array(3).fill('H'),
    ...Array(3).fill('G'),
    ...Array(4).fill('T')
  ];
  const resNoBias = scoreCommunicationTest(buildAnswersByTypes(withoutBias), testData);
  assert.equal(resNoBias.primary_type, 'Q');
  assert.equal(resNoBias.hg_sum, 6);
  assert.equal(resNoBias.show_bias_notice, false);
  assert.equal(resNoBias.bias_notice_text, null);
});

test('Ca 5: Hồ sơ theo bối cảnh xác định đúng bối cảnh dễ lệch khỏi sự rõ ràng nhất & không phụ thuộc thứ tự A/B/C/D', () => {
  // Quyết đoán ở mọi bối cảnh trừ Gia đình (câu 3, 8, 13, 18 chọn T)
  const answers = {};
  for (const q of testData.questions) {
    const wanted = q.context_id === 'gia_dinh' ? 'T' : 'Q';
    answers[q.id] = q.options.find((o) => o.type === wanted).id;
  }

  // Xáo trộn thứ tự các lựa chọn trong bản sao dữ liệu để chứng minh không chấm theo chữ cái A/B/C/D
  const clonedData = JSON.parse(JSON.stringify(testData));
  for (const q of clonedData.questions) {
    q.options.reverse();
  }

  const res = scoreCommunicationTest(answers, clonedData);
  assert.equal(res.scores.Q, 16);
  assert.equal(res.scores.T, 4);
  assert.equal(res.context_profile.least_clear_contexts.length, 1);
  assert.equal(res.context_profile.least_clear_contexts[0].context_id, 'gia_dinh');
  assert.equal(res.context_profile.least_clear_contexts[0].context_label, 'Gia đình');
  assert.equal(res.context_profile.least_clear_contexts[0].deviation_count, 4);
  assert.deepEqual(res.context_profile.least_clear_contexts[0].dominant_non_q_labels, ['Thụ động']);
});

test('Ca 6: Kiểm tra chặn dữ liệu lỗi và phân nhóm tuổi (>= 18)', () => {
  assert.throws(() => scoreCommunicationTest({}, testData), ValidationError);

  const invalidAnswers = buildAnswersByTypes(Array(20).fill('Q'));
  invalidAnswers.q5 = 'lua_chon_gia_mao';
  assert.throws(() => scoreCommunicationTest(invalidAnswers, testData), ValidationError);

  assert.equal(deriveAgeGroup(17), null);
  assert.equal(deriveAgeGroup(18), '18–22');
  assert.equal(deriveAgeGroup(24), '23–26');
  assert.equal(deriveAgeGroup(29), '27–30');
  assert.equal(deriveAgeGroup(35), 'Trên 30');
});
