import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  parseYMD,
  utcMidnight,
  diffDays,
  addDays,
  getDayOfWeek,
  getBabyDays,
  getSolidDays,
  getSolidDDayProgress,
  formatDaySummary,
  formatCellSubtext,
  getAnniversaries
} from '../js/dates.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const vectors = JSON.parse(fs.readFileSync(path.join(__dirname, 'vectors.json'), 'utf8'));

test('dates.js - 기본 날짜 파싱 및 연산', () => {
  assert.deepEqual(parseYMD('2026-10-15'), { year: 2026, month: 10, day: 15 });
  assert.equal(diffDays('2026-10-09', '2026-10-15'), 6);
  assert.equal(addDays('2026-10-15', 3), '2026-10-18');
  assert.equal(addDays('2026-10-15', -7), '2026-10-08');
  assert.equal(getDayOfWeek('2026-10-15'), '목');
});

test('dates.js - T1: 이유식 7일차, 생후 175일차 검증', () => {
  const { birth_date, solid_start_date, target_date, count_inclusive, expected_baby_day, expected_solid_day } = vectors.T1;

  const babyDays = getBabyDays(target_date, birth_date, count_inclusive);
  const solidDays = getSolidDays(target_date, solid_start_date, count_inclusive);

  assert.equal(babyDays, expected_baby_day, '생후 일차가 175일차여야 합니다.');
  assert.equal(solidDays, expected_solid_day, '이유식 일차가 7일차여야 합니다.');

  const summary = formatDaySummary(target_date, '이은', birth_date, solid_start_date, count_inclusive);
  assert.equal(summary, '10/15(목) 이은175일차, 이유식7일차');

  const subtext = formatCellSubtext(target_date, birth_date, solid_start_date, count_inclusive);
  assert.equal(subtext, '175·이7');
});

test('dates.js - T2: 이유식 시작일 이전 날짜 미표시 검증', () => {
  const { solid_start_date, target_date, expected_solid_day } = vectors.T2;

  const solidDays = getSolidDays(target_date, solid_start_date, true);
  assert.equal(solidDays, expected_solid_day, '이유식 시작일 전은 null이어야 합니다.');

  const subtext = formatCellSubtext(target_date, '2026-04-24', solid_start_date, true);
  assert.equal(subtext, '168·이-');
});

test('dates.js - 기념일(100일, 200일, 첫돌) 계산', () => {
  const birthDate = '2026-04-24';
  const anniversaries = getAnniversaries(birthDate, true);

  // 4/24 출생 -> 100일차는 4/24 + 99일 = 2026-08-01
  assert.equal(anniversaries['2026-08-01'], '100일 🎉');
  assert.equal(anniversaries['2027-04-24'], '첫돌 🎉');
});

test('dates.js - 식단 미입력 날 제외 이유식 디데이 계산 검증', () => {
  const birthDate = '2026-04-24';
  const solidStart = '2026-10-09';
  // 10/09, 10/10 먹고 10/11은 사정상 건너뜀, 10/12 다시 먹음
  const recordedDates = new Set(['2026-10-09', '2026-10-10', '2026-10-12']);

  assert.equal(getSolidDays('2026-10-09', solidStart, true, recordedDates), 1);
  assert.equal(getSolidDays('2026-10-10', solidStart, true, recordedDates), 2);
  // 미입력 날(10/11)은 디데이 계산하지 않음
  assert.equal(getSolidDays('2026-10-11', solidStart, true, recordedDates), null);
  assert.equal(formatCellSubtext('2026-10-11', birthDate, solidStart, true, recordedDates), '171·이-');
  assert.equal(formatDaySummary('2026-10-11', '이은', birthDate, solidStart, true, recordedDates), '10/11(일) 이은171일차');

  // 10/12는 건너뛴 날 제외하고 3일차
  assert.equal(getSolidDays('2026-10-12', solidStart, true, recordedDates), 3);
  assert.equal(formatCellSubtext('2026-10-12', birthDate, solidStart, true, recordedDates), '172·이3');
  assert.equal(formatDaySummary('2026-10-12', '이은', birthDate, solidStart, true, recordedDates), '10/12(월) 이은172일차, 이유식3일차');

  // 오늘(10/13) 식단 입력 전 진행 상태: 누적 3일, 오늘 미입력
  const beforeInput = getSolidDDayProgress('2026-10-13', solidStart, recordedDates);
  assert.equal(beforeInput.totalDays, 3);
  assert.equal(beforeInput.isRecordedOnTarget, false);

  // 오늘(10/12) 식단 입력 후 진행 상태: 누적 3일, 오늘 반영
  const afterInput = getSolidDDayProgress('2026-10-12', solidStart, recordedDates);
  assert.equal(afterInput.totalDays, 3);
  assert.equal(afterInput.isRecordedOnTarget, true);
});
