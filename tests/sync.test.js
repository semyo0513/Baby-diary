import test from 'node:test';
import assert from 'node:assert/strict';

import {
  normalizeOutboxQueue,
  isTokenExpired,
  classifyServerError
} from '../js/api.js';
import {
  store,
  COMMERCIAL_INGREDIENT_ID,
  isCommercialMeal,
  getCommercialMemo,
  formatCommercialMealName,
  findUnsyncedLocalChanges
} from '../js/store.js';

function makeFakeJwt(payloadObj) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
  return `${header}.${body}.fakesig`;
}

test('api.js - 중첩된 sync.batch outbox 큐 평탄화 및 중복 제거', () => {
  const corrupted = [
    {
      action: 'sync.batch',
      opId: 'batch-1',
      payload: {
        ops: [
          { action: 'day.save', opId: 'op-1', payload: { date: '2026-12-01' } },
          {
            action: 'sync.batch',
            opId: 'batch-0',
            payload: {
              ops: [
                { action: 'cube.made', opId: 'op-2', payload: { qty: 12 } },
                { action: 'day.save', opId: 'op-1', payload: { date: '2026-12-01' } }
              ]
            }
          }
        ]
      }
    },
    { action: 'settings.save', opId: 'op-3', payload: { baby_name: '이은' } }
  ];

  const { queue, changed } = normalizeOutboxQueue(corrupted);
  assert.equal(changed, true);
  assert.equal(queue.length, 3);
  assert.deepEqual(
    queue.map(q => q.opId),
    ['op-1', 'op-2', 'op-3']
  );
  assert.ok(queue.every(q => q.action !== 'sync.batch'));
});

test('api.js - JWT 만료 판별 및 인증 오류 분류', () => {
  const validToken = makeFakeJwt({ role: 'editor', exp: Date.now() + 60_000 });
  const expiredToken = makeFakeJwt({ role: 'editor', exp: Date.now() - 60_000 });

  assert.equal(isTokenExpired(validToken), false);
  assert.equal(isTokenExpired(expiredToken), true);
  assert.equal(isTokenExpired(''), true);

  assert.equal(classifyServerError('인증 세션이 만료되었습니다. 다시 로그인해 주세요.'), 'auth');
  assert.equal(classifyServerError('인증 토큰이 누락되었습니다. 로그인해 주세요.'), 'auth');
  assert.equal(classifyServerError('조회 전용(viewer) 권한으로는 데이터를 수정할 수 없습니다.'), 'permission');
  assert.equal(classifyServerError('그램(g)은 0 이상 500 이하이어야 합니다'), 'server');
});

test('store.js - 시판 이유식 포맷 및 메모 파싱', () => {
  const nameWithMemo = formatCommercialMealName('베베쿡 한우아욱죽');
  assert.equal(nameWithMemo, '시판: 베베쿡 한우아욱죽');

  const meal = {
    id: 'm1',
    ingredient_id: COMMERCIAL_INGREDIENT_ID,
    name: nameWithMemo,
    grams: 100,
    use_cube: 'FALSE'
  };
  assert.equal(isCommercialMeal(meal), true);
  assert.equal(getCommercialMemo(meal), '베베쿡 한우아욱죽');

  const mealNoMemo = {
    id: 'm2',
    ingredient_id: COMMERCIAL_INGREDIENT_ID,
    name: formatCommercialMealName(''),
    grams: 80,
    use_cube: 'FALSE'
  };
  assert.equal(isCommercialMeal(mealNoMemo), true);
  assert.equal(getCommercialMemo(mealNoMemo), '');
});

test('store.js - 오프라인 브라우저 전용 기록 구출 및 타 기기 삭제 존중', () => {
  const localState = {
    settings: { baby_name: '이은' },
    settingsDirty: false,
    ingredients: [
      { id: 'ing_rice', name: '쌀미음' },
      { id: 'ing_beef', name: '소고기' } // 오프라인에서 새로 추가한 재료
    ],
    meals: [
      // 이미 서버에도 있는 식단
      { id: 'meal_synced_1', date: '2026-11-30', meal_no: 1, ingredient_id: 'ing_rice', name: '쌀미음', grams: 30, use_cube: 'TRUE', deleted: 'FALSE' },
      // 과거 동기화 됐으나 타 기기에서 삭제된 식단 (knownSyncedMealIds에 있음)
      { id: 'meal_deleted_remotely', date: '2026-11-29', meal_no: 1, ingredient_id: 'ing_rice', name: '쌀미음', grams: 30, use_cube: 'TRUE', deleted: 'FALSE' },
      // 오프라인에서 브라우저에만 저장된 시판 이유식 및 큐브 식단
      { id: 'meal_offline_1', date: '2026-12-01', meal_no: 1, ingredient_id: 'ing_rice', name: '쌀미음', grams: 30, use_cube: 'TRUE', deleted: 'FALSE' },
      { id: 'meal_offline_2', date: '2026-12-01', meal_no: 2, ingredient_id: 'commercial', name: '시판: 베베쿡 한우아욱죽', grams: 120, use_cube: 'FALSE', deleted: 'FALSE' }
    ],
    dayLogs: {
      '2026-12-01': { date: '2026-12-01', appetite: '😋', tags: '알레르기 없음', memo: '시판 이유식 잘 먹음', updated_at: '2026-12-01T12:00:00.000Z' }
    },
    madeEvents: [
      { date: '2026-10-08', ingredient_id: 'ing_rice', delta: 12, memo: '초기 쌀미음 제작' },
      { date: '2026-12-01', ingredient_id: 'ing_beef', delta: 12, memo: '한우 안심' }
    ],
    dirtyDates: [],
    dirtyIngredientIds: [],
    dirtyMadeKeys: [],
    knownSyncedMealIds: ['meal_synced_1', 'meal_deleted_remotely'],
    knownSyncedIngredientIds: ['ing_rice'],
    knownSyncedMadeKeys: []
  };

  const serverData = {
    ingredients: [{ id: 'ing_rice', name: '쌀미음' }],
    items: [
      { id: 'meal_synced_1', date: '2026-11-30', meal_no: 1, ingredient_id: 'ing_rice', name: '쌀미음', grams: 30, use_cube: 'TRUE', deleted: 'FALSE' }
    ],
    dayLogs: {},
    madeEvents: []
  };

  const unsynced = findUnsyncedLocalChanges(localState, serverData);

  // 1) 오프라인 새 재료 '소고기' 구출
  assert.equal(unsynced.ingredientsToUpload.length, 1);
  assert.equal(unsynced.ingredientsToUpload[0].id, 'ing_beef');

  // 2) 오프라인 큐브 제작 이벤트 구출 (기본 초기 더미 이벤트는 제외)
  assert.equal(unsynced.madeEventsToUpload.length, 1);
  assert.equal(unsynced.madeEventsToUpload[0].ingredient_id, 'ing_beef');

  // 3) 타 기기에서 삭제된 11/29 식단은 재업로드하지 않고, 오프라인 12/01 식단+시판이유식+메모만 구출
  assert.equal(unsynced.datesToUpload.length, 1);
  assert.equal(unsynced.datesToUpload[0].date, '2026-12-01');
  assert.equal(unsynced.datesToUpload[0].rawMeals.length, 2);
  assert.equal(unsynced.datesToUpload[0].dayLog.memo, '시판 이유식 잘 먹음');
});

test('store.js - 동일 이름 다른 그램(g) 큐브 구분 표기 검증', () => {
  const prevIngredients = store.state.ingredients;
  try {
    store.state.ingredients = [
      { id: 'ing_rice', name: '쌀미음', cube_g: 30, active: 'TRUE' },
      { id: 'ing_cuc_10', name: '오이', cube_g: 10, active: 'TRUE' },
      { id: 'ing_cuc_15', name: '오이', cube_g: 15, active: 'TRUE' }
    ];

    assert.equal(store.formatIngredientLabel(store.state.ingredients[0]), '쌀미음');
    assert.equal(store.formatIngredientLabel(store.state.ingredients[1]), '오이 (10g)');
    assert.equal(store.formatIngredientLabel(store.state.ingredients[2]), '오이 (15g)');
  } finally {
    store.state.ingredients = prevIngredients;
  }
});
