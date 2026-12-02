/**
 * entrySheet.js - 한 끼 다중 큐브 일괄 기록, 시판 이유식 기록 및 수정 바텀 시트
 * - 큐브/직접 조리 모드: 여러 개의 큐브(재료)를 장바구니처럼 담아 일괄 기록
 * - 시판 이유식 모드: 브랜드, 종류 메모 및 섭취량 기록 (큐브 재고 미차감, 디데이 반영)
 * - 수정 모드 완벽 지원 (editItem 전달 시 해당 항목 편집)
 */

import {
  store,
  COMMERCIAL_INGREDIENT_ID,
  isCommercialMeal,
  getCommercialMemo,
  formatCommercialMealName
} from '../store.js';
import { openSheet, closeSheet } from '../ui/sheet.js';
import { createIngredientChip } from '../ui/chip.js';
import { createStepper } from '../ui/stepper.js';
import { showToast } from '../ui/toast.js';
import { getTodayYMD, addDays } from '../dates.js';

export function openEntrySheet(initialDate = null, initialMealNo = 1, editItem = null, initialMode = null) {
  const isEdit = Boolean(editItem);
  const date = initialDate || (editItem ? editItem.date : null) || store.getState().selectedDate || getTodayYMD();
  const state = store.getState();
  const rawIngredients = state.ingredients.filter(i => String(i.active).toUpperCase() !== 'FALSE');
  // 같은 이름의 큐브(예: 오이 10g / 오이 15g)가 서로 옆에 그램수 순으로 정렬되도록 정리
  const firstNameIndex = new Map();
  rawIngredients.forEach((ing, idx) => {
    const key = String(ing.name || '').trim();
    if (!firstNameIndex.has(key)) firstNameIndex.set(key, idx);
  });
  const ingredients = [...rawIngredients].sort((a, b) => {
    const idxA = firstNameIndex.get(String(a.name || '').trim()) ?? 0;
    const idxB = firstNameIndex.get(String(b.name || '').trim()) ?? 0;
    if (idxA !== idxB) return idxA - idxB;
    return (parseFloat(a.cube_g) || 0) - (parseFloat(b.cube_g) || 0);
  });
  const ingMap = store.getIngredientsMap();

  let mealNo = editItem ? (editItem.meal_no || 1) : initialMealNo;
  let entryMode = isEdit
    ? (isCommercialMeal(editItem) ? 'commercial' : 'cube')
    : (initialMode === 'commercial' ? 'commercial' : 'cube');

  // 시판 이유식 상태
  let commercialMemo = (isEdit && isCommercialMeal(editItem)) ? getCommercialMemo(editItem) : '';
  let commercialGrams = (isEdit && isCommercialMeal(editItem))
    ? (parseFloat(editItem.grams) || 0)
    : 100;

  // 장바구니에 담긴 큐브 목록
  // [{ ingredient, cubesCount, cubeG, preparedGrams, actualGrams, useCube, id }]
  let selectedItems = [];

  if (editItem && !isCommercialMeal(editItem)) {
    const ing = ingMap[editItem.ingredient_id] || { id: editItem.ingredient_id, name: editItem.name, cube_g: 20, color: '#4DB6AC' };
    const cubeG = parseFloat(ing.cube_g) || 20;
    const cubesCount = editItem.cubes_used !== undefined ? parseFloat(editItem.cubes_used) : 1;
    const preparedGrams = editItem.prepared_grams !== undefined ? parseFloat(editItem.prepared_grams) : Math.round(cubesCount * cubeG);
    const actualGrams = editItem.grams !== undefined ? parseFloat(editItem.grams) : preparedGrams;
    const useCube = editItem.use_cube !== false && String(editItem.use_cube).toUpperCase() !== 'FALSE';

    selectedItems.push({
      id: editItem.id,
      ingredient: ing,
      cubesCount: cubesCount,
      cubeG: cubeG,
      preparedGrams: preparedGrams,
      actualGrams: actualGrams,
      useCube: useCube
    });
  } else if (!isEdit) {
    // 신규 입력일 때 기본으로 첫 번째 재료 하나 담기
    if (ingredients.length > 0) {
      const firstIng = ingredients[0];
      const cubeG = parseFloat(firstIng.cube_g) || 20;
      selectedItems.push({
        id: null,
        ingredient: firstIng,
        cubesCount: 1,
        cubeG: cubeG,
        preparedGrams: cubeG,
        actualGrams: cubeG,
        useCube: true
      });
    }
  }

  // DOM 래퍼 생성
  const wrap = document.createElement('div');
  wrap.className = 'entry-sheet-content';

  // 1. 상단 날짜 및 끼니 헤더
  const headerRow = document.createElement('div');
  headerRow.style.display = 'flex';
  headerRow.style.alignItems = 'center';
  headerRow.style.justifyContent = 'space-between';
  headerRow.style.marginBottom = '12px';

  const dateLabel = document.createElement('span');
  dateLabel.style.fontWeight = '700';
  dateLabel.style.fontSize = '1.05rem';
  dateLabel.textContent = `${date} ${isEdit ? '(수정 모드)' : ''}`;

  const mealNoGroup = document.createElement('div');
  mealNoGroup.style.display = 'flex';
  mealNoGroup.style.gap = '6px';

  [1, 2, 3].forEach(no => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `btn btn-sm ${no === mealNo ? 'btn-primary' : 'btn-outline'}`;
    btn.textContent = `${no}끼`;
    btn.onclick = () => {
      mealNo = no;
      Array.from(mealNoGroup.children).forEach((c, idx) => {
        c.className = `btn btn-sm ${idx + 1 === mealNo ? 'btn-primary' : 'btn-outline'}`;
      });
      renderSummary();
    };
    mealNoGroup.appendChild(btn);
  });

  headerRow.appendChild(dateLabel);
  headerRow.appendChild(mealNoGroup);
  wrap.appendChild(headerRow);

  // 1-2. 식단 유형 선택 토글 (큐브/직접 vs 시판 이유식)
  const modeBar = document.createElement('div');
  modeBar.className = 'entry-mode-tabs';
  if (isEdit) {
    modeBar.style.display = 'none';
  }

  const cubeModeBtn = document.createElement('button');
  cubeModeBtn.type = 'button';
  cubeModeBtn.className = `entry-mode-btn ${entryMode === 'cube' ? 'active' : ''}`;
  cubeModeBtn.textContent = '🧊 큐브 · 직접 조리';
  cubeModeBtn.onclick = () => {
    entryMode = 'cube';
    renderModeVisibility();
    renderAll();
  };

  const commercialModeBtn = document.createElement('button');
  commercialModeBtn.type = 'button';
  commercialModeBtn.className = `entry-mode-btn commercial ${entryMode === 'commercial' ? 'active' : ''}`;
  commercialModeBtn.textContent = '🏪 시판 이유식';
  commercialModeBtn.onclick = () => {
    entryMode = 'commercial';
    renderModeVisibility();
    renderAll();
  };

  modeBar.appendChild(cubeModeBtn);
  modeBar.appendChild(commercialModeBtn);
  wrap.appendChild(modeBar);

  // ===========================================================================
  // 큐브 / 직접 조리 섹션 컨테이너
  // ===========================================================================
  const cubeSectionWrap = document.createElement('div');
  wrap.appendChild(cubeSectionWrap);

  // 2. 어제와 같이 퀵 버튼 (신규 등록일 때만)
  if (!isEdit) {
    const yesterdayDate = addDays(date, -1);
    const yesterdayMeals = store.getMealsForDate(yesterdayDate).filter(m => !isCommercialMeal(m));
    if (yesterdayMeals.length > 0) {
      const copyYesterdayBtn = document.createElement('button');
      copyYesterdayBtn.type = 'button';
      copyYesterdayBtn.className = 'btn btn-outline btn-block btn-sm';
      copyYesterdayBtn.style.marginBottom = '14px';
      copyYesterdayBtn.style.color = 'var(--primary)';
      copyYesterdayBtn.textContent = `⚡ 어제(${yesterdayDate.slice(5)}) 식단 그대로 불러오기`;
      copyYesterdayBtn.onclick = () => {
        selectedItems = yesterdayMeals.map(m => {
          const ing = ingMap[m.ingredient_id] || { id: m.ingredient_id, name: m.name, cube_g: 20, color: '#4DB6AC' };
          const cubeG = parseFloat(ing.cube_g) || 20;
          const cubesCount = m.cubes_used !== undefined ? parseFloat(m.cubes_used) : 1;
          const preparedGrams = m.prepared_grams !== undefined ? parseFloat(m.prepared_grams) : Math.round(cubesCount * cubeG);
          const actualGrams = m.grams !== undefined ? parseFloat(m.grams) : preparedGrams;
          return {
            id: null,
            ingredient: ing,
            cubesCount: cubesCount,
            cubeG: cubeG,
            preparedGrams: preparedGrams,
            actualGrams: actualGrams,
            useCube: m.use_cube !== false && String(m.use_cube).toUpperCase() !== 'FALSE'
          };
        });
        renderAll();
        showToast('어제 식단 구성을 불러왔습니다.', 'info');
      };
      cubeSectionWrap.appendChild(copyYesterdayBtn);
    }
  }

  // 3. 재료 선택 섹션
  const ingSection = document.createElement('div');
  ingSection.style.marginBottom = '14px';

  const ingTitleRow = document.createElement('div');
  ingTitleRow.style.display = 'flex';
  ingTitleRow.style.justifyContent = 'space-between';
  ingTitleRow.style.alignItems = 'center';
  ingTitleRow.style.marginBottom = '6px';

  const ingLabel = document.createElement('div');
  ingLabel.className = 'form-label';
  ingLabel.style.margin = '0';
  ingLabel.textContent = '1. 이번 끼니에 사용할 큐브(재료) 터치하여 추가';

  const ingCountHint = document.createElement('span');
  ingCountHint.style.fontSize = '0.78rem';
  ingCountHint.style.color = 'var(--text-muted)';
  ingCountHint.textContent = `선택됨 ${selectedItems.length}개`;

  ingTitleRow.appendChild(ingLabel);
  ingTitleRow.appendChild(ingCountHint);
  ingSection.appendChild(ingTitleRow);

  const ingChipGroup = document.createElement('div');
  ingChipGroup.className = 'chip-group';
  ingSection.appendChild(ingChipGroup);
  cubeSectionWrap.appendChild(ingSection);

  // 4. 총 실제 섭취량 직접 입력 및 조절 카드
  const mixedBox = document.createElement('div');
  mixedBox.className = 'mixed-total-box';
  cubeSectionWrap.appendChild(mixedBox);

  // 5. 선택된 큐브 목록 컨테이너
  const basketSection = document.createElement('div');
  basketSection.style.marginBottom = '14px';

  const basketTitle = document.createElement('div');
  basketTitle.className = 'form-label';
  basketTitle.textContent = '2. 큐브별 분출량 및 세부 섭취량 확인';
  basketSection.appendChild(basketTitle);

  const basketList = document.createElement('div');
  basketList.className = 'multi-cube-list';
  basketSection.appendChild(basketList);
  cubeSectionWrap.appendChild(basketSection);

  // 6. 전체 끼니 요약 박스
  const summaryBox = document.createElement('div');
  summaryBox.className = 'multi-summary-box';
  cubeSectionWrap.appendChild(summaryBox);

  // ===========================================================================
  // 시판 이유식 섹션 컨테이너
  // ===========================================================================
  const commercialSectionWrap = document.createElement('div');
  commercialSectionWrap.className = 'commercial-entry-card';
  wrap.appendChild(commercialSectionWrap);

  const commTitle = document.createElement('div');
  commTitle.className = 'commercial-entry-title';
  commTitle.textContent = '🏪 시판 이유식 먹은 날 기록';
  commercialSectionWrap.appendChild(commTitle);

  const commSub = document.createElement('div');
  commSub.className = 'commercial-entry-desc';
  commSub.textContent = '시판 이유식 브랜드, 메뉴 종류, 특이사항 등을 메모하고 섭취량을 기록하세요. 큐브 재고는 차감되지 않습니다.';
  commercialSectionWrap.appendChild(commSub);

  const commMemoGroup = document.createElement('div');
  commMemoGroup.className = 'form-group';
  const commMemoLabel = document.createElement('label');
  commMemoLabel.className = 'form-label';
  commMemoLabel.textContent = '시판 이유식 브랜드 · 종류 메모';
  const commMemoInput = document.createElement('textarea');
  commMemoInput.className = 'form-input';
  commMemoInput.style.height = '76px';
  commMemoInput.style.padding = '10px 12px';
  commMemoInput.style.resize = 'none';
  commMemoInput.placeholder = '예: 베베쿡 한우아욱죽, 루솔 닭고기단호박죽 (1팩)';
  commMemoInput.value = commercialMemo;
  commMemoInput.oninput = () => {
    commercialMemo = commMemoInput.value;
    renderSummary();
  };
  commMemoGroup.appendChild(commMemoLabel);
  commMemoGroup.appendChild(commMemoInput);
  commercialSectionWrap.appendChild(commMemoGroup);

  const commGramsGroup = document.createElement('div');
  commGramsGroup.className = 'form-group';
  const commGramsLabel = document.createElement('label');
  commGramsLabel.className = 'form-label';
  commGramsLabel.textContent = '실제 섭취량 (g)';
  commGramsGroup.appendChild(commGramsLabel);

  const commStepper = createStepper({
    value: commercialGrams,
    min: 0,
    max: 500,
    step: 10,
    unit: 'g',
    onChange: (val) => {
      commercialGrams = val;
      renderCommercialQuickChips();
      renderSummary();
    }
  });
  commGramsGroup.appendChild(commStepper);

  const commQuickRow = document.createElement('div');
  commQuickRow.className = 'chip-group';
  function renderCommercialQuickChips() {
    while (commQuickRow.firstChild) commQuickRow.removeChild(commQuickRow.firstChild);
    [50, 80, 100, 120, 150, 180].forEach(g => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = `chip ${commercialGrams === g ? 'chip-selected' : ''}`;
      chip.textContent = `${g}g`;
      chip.onclick = () => {
        commercialGrams = g;
        commStepper.setValue(g);
        renderCommercialQuickChips();
        renderSummary();
      };
      commQuickRow.appendChild(chip);
    });
  }
  renderCommercialQuickChips();
  commGramsGroup.appendChild(commQuickRow);
  commercialSectionWrap.appendChild(commGramsGroup);

  // 7. 하단 저장 버튼
  const saveBtn = document.createElement('button');
  saveBtn.type = 'button';
  saveBtn.className = 'btn btn-primary btn-block';
  saveBtn.style.marginTop = '8px';
  wrap.appendChild(saveBtn);

  // 수정 모드일 때 삭제 버튼
  if (isEdit && editItem) {
    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'btn btn-outline btn-block btn-sm';
    deleteBtn.style.marginTop = '8px';
    deleteBtn.style.color = 'var(--urgent-red)';
    deleteBtn.textContent = isCommercialMeal(editItem)
      ? '이 시판 이유식 기록 삭제'
      : '이 식단 항목 삭제 (재고 자동 복구)';
    deleteBtn.onclick = async () => {
      const label = isCommercialMeal(editItem) ? '시판 이유식' : editItem.name;
      if (confirm(`${label} 기록을 삭제하시겠습니까?`)) {
        await store.deleteMealItem(date, editItem.id);
        showToast(`${label} 삭제 완료`, 'info');
        closeSheet();
      }
    };
    wrap.appendChild(deleteBtn);
  }

  function renderModeVisibility() {
    cubeModeBtn.className = `entry-mode-btn ${entryMode === 'cube' ? 'active' : ''}`;
    commercialModeBtn.className = `entry-mode-btn commercial ${entryMode === 'commercial' ? 'active' : ''}`;
    cubeSectionWrap.style.display = entryMode === 'cube' ? 'block' : 'none';
    commercialSectionWrap.style.display = entryMode === 'commercial' ? 'block' : 'none';
  }

  // ---------------------------------------------------------------------------
  // 핵심 로직: 총 실제 섭취량 임의 수정 시 각 큐브 비율대로 자동 배분
  // ---------------------------------------------------------------------------
  function applyTotalActual(newTotal) {
    newTotal = Math.max(0, parseInt(newTotal, 10) || 0);
    const totalPrep = selectedItems.reduce((acc, it) => acc + (it.useCube ? it.preparedGrams : it.actualGrams), 0);
    if (totalPrep <= 0 || selectedItems.length === 0) return;

    let assignedSum = 0;
    selectedItems.forEach(it => {
      const prep = it.useCube ? it.preparedGrams : it.actualGrams;
      const share = Math.round((prep / totalPrep) * newTotal);
      it.actualGrams = share;
      assignedSum += share;
    });

    const diff = newTotal - assignedSum;
    if (diff !== 0 && selectedItems.length > 0) {
      let maxItem = selectedItems[0];
      selectedItems.forEach(it => {
        if (it.preparedGrams > maxItem.preparedGrams) maxItem = it;
      });
      maxItem.actualGrams = Math.max(0, maxItem.actualGrams + diff);
    }

    renderBasket();
    renderSummary();
  }

  function renderIngChips() {
    while (ingChipGroup.firstChild) {
      ingChipGroup.removeChild(ingChipGroup.firstChild);
    }

    ingCountHint.textContent = `선택됨 ${selectedItems.length}개`;

    ingredients.forEach(ing => {
      const isSelected = selectedItems.some(it => it.ingredient.id === ing.id);
      const chip = createIngredientChip(ing, isSelected, (clickedIng) => {
        const foundIdx = selectedItems.findIndex(it => it.ingredient.id === clickedIng.id);
        if (foundIdx !== -1) {
          selectedItems.splice(foundIdx, 1);
        } else {
          const cubeG = parseFloat(clickedIng.cube_g) || 20;
          selectedItems.push({
            id: null,
            ingredient: clickedIng,
            cubesCount: 1,
            cubeG: cubeG,
            preparedGrams: cubeG,
            actualGrams: cubeG,
            useCube: true
          });
        }
        renderAll();
      });
      ingChipGroup.appendChild(chip);
    });
  }

  function renderMixedBox() {
    while (mixedBox.firstChild) {
      mixedBox.removeChild(mixedBox.firstChild);
    }

    if (selectedItems.length === 0) {
      mixedBox.style.display = 'none';
      return;
    }
    mixedBox.style.display = 'block';

    const totalPrepared = selectedItems.reduce((acc, it) => acc + (it.useCube ? it.preparedGrams : it.actualGrams), 0);
    const totalActual = selectedItems.reduce((acc, it) => acc + it.actualGrams, 0);

    const mHead = document.createElement('div');
    mHead.className = 'mixed-total-header';

    const mTitle = document.createElement('div');
    mTitle.className = 'mixed-total-title';
    mTitle.innerHTML = `🥣 총 실제 섭취량 <span style="font-size:0.8rem; font-weight:normal; color:var(--text-muted);">(직접 입력/수정)</span>`;

    const prepTag = document.createElement('span');
    prepTag.style.fontSize = '0.78rem';
    prepTag.style.color = 'var(--text-muted)';
    prepTag.textContent = `총 분출 ${totalPrepared}g`;

    mHead.appendChild(mTitle);
    mHead.appendChild(prepTag);
    mixedBox.appendChild(mHead);

    const mControls = document.createElement('div');
    mControls.className = 'mixed-total-controls';

    const minusBtn = document.createElement('button');
    minusBtn.type = 'button';
    minusBtn.className = 'btn btn-outline btn-sm';
    minusBtn.style.padding = '8px 12px';
    minusBtn.style.fontSize = '1.1rem';
    minusBtn.style.fontWeight = 'bold';
    minusBtn.textContent = '−5g';
    minusBtn.onclick = () => {
      applyTotalActual(Math.max(0, totalActual - 5));
      renderMixedBox();
    };

    const inputWrap = document.createElement('div');
    inputWrap.className = 'mixed-total-input-wrap';

    const totalInput = document.createElement('input');
    totalInput.type = 'number';
    totalInput.className = 'mixed-total-input';
    totalInput.min = '0';
    totalInput.max = '600';
    totalInput.step = '1';
    totalInput.value = totalActual;
    totalInput.onchange = () => {
      applyTotalActual(parseInt(totalInput.value, 10) || 0);
      renderMixedBox();
    };

    const unitSpan = document.createElement('span');
    unitSpan.className = 'mixed-total-unit';
    unitSpan.textContent = 'g';

    inputWrap.appendChild(totalInput);
    inputWrap.appendChild(unitSpan);

    const plusBtn = document.createElement('button');
    plusBtn.type = 'button';
    plusBtn.className = 'btn btn-outline btn-sm';
    plusBtn.style.padding = '8px 12px';
    plusBtn.style.fontSize = '1.1rem';
    plusBtn.style.fontWeight = 'bold';
    plusBtn.textContent = '+5g';
    plusBtn.onclick = () => {
      applyTotalActual(totalActual + 5);
      renderMixedBox();
    };

    mControls.appendChild(minusBtn);
    mControls.appendChild(inputWrap);
    mControls.appendChild(plusBtn);
    mixedBox.appendChild(mControls);

    const quickBar = document.createElement('div');
    quickBar.style.display = 'flex';
    quickBar.style.gap = '8px';
    quickBar.style.marginTop = '8px';

    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.className = `btn btn-sm ${totalActual === totalPrepared ? 'btn-primary' : 'btn-outline'}`;
    allBtn.style.flex = '1';
    allBtn.textContent = `✨ 전체 완밥 (${totalPrepared}g)`;
    allBtn.onclick = () => {
      applyTotalActual(totalPrepared);
      renderMixedBox();
      showToast('전체 완밥으로 맞췄습니다.', 'info', 1200);
    };

    const zeroBtn = document.createElement('button');
    zeroBtn.type = 'button';
    zeroBtn.className = `btn btn-outline btn-sm ${totalActual === 0 ? 'btn-primary' : ''}`;
    zeroBtn.style.color = totalActual === 0 ? '#FFFFFF' : 'var(--urgent-red)';
    zeroBtn.textContent = '0g (남김)';
    zeroBtn.onclick = () => {
      applyTotalActual(0);
      renderMixedBox();
    };

    quickBar.appendChild(allBtn);
    quickBar.appendChild(zeroBtn);
    mixedBox.appendChild(quickBar);

    const mHint = document.createElement('div');
    mHint.className = 'mixed-total-hint';
    mHint.innerHTML = `💡 <strong>섞어 먹일 때</strong> 총 먹은 양을 입력하시면 각 큐브 비율에 맞춰 실제 섭취량이 자동 배분됩니다.`;
    mixedBox.appendChild(mHint);
  }

  function renderBasket() {
    while (basketList.firstChild) {
      basketList.removeChild(basketList.firstChild);
    }

    if (selectedItems.length === 0) {
      const emptyMsg = document.createElement('div');
      emptyMsg.style.textAlign = 'center';
      emptyMsg.style.padding = '20px 0';
      emptyMsg.style.color = 'var(--text-muted)';
      emptyMsg.style.fontSize = '0.9rem';
      emptyMsg.textContent = '👆 위 목록에서 사용할 큐브를 터치해 주세요.';
      basketList.appendChild(emptyMsg);
      return;
    }

    selectedItems.forEach((item, idx) => {
      const card = document.createElement('div');
      card.className = 'multi-cube-card';

      const head = document.createElement('div');
      head.className = 'multi-cube-card-header';

      const title = document.createElement('div');
      title.className = 'multi-cube-card-title';

      const dot = document.createElement('span');
      dot.className = 'chip-dot';
      dot.style.backgroundColor = item.ingredient.color || '#4DB6AC';
      dot.style.width = '10px';
      dot.style.height = '10px';

      const nameSpan = document.createElement('span');
      nameSpan.textContent = item.ingredient.name;

      const cubeGText = document.createElement('span');
      cubeGText.style.fontSize = '0.75rem';
      cubeGText.style.color = 'var(--text-muted)';
      cubeGText.textContent = `(1개당 ${item.cubeG}g)`;

      title.appendChild(dot);
      title.appendChild(nameSpan);
      title.appendChild(cubeGText);

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'multi-cube-del-btn';
      delBtn.innerHTML = '&times;';
      delBtn.title = '제거';
      delBtn.onclick = () => {
        selectedItems.splice(idx, 1);
        renderAll();
      };

      head.appendChild(title);
      head.appendChild(delBtn);
      card.appendChild(head);

      const controls = document.createElement('div');
      controls.className = 'multi-cube-controls';

      const col1 = document.createElement('div');
      col1.className = 'multi-cube-control-col';

      const l1 = document.createElement('label');
      l1.textContent = `🧊 분출 (${item.preparedGrams}g)`;
      col1.appendChild(l1);

      const stepper1 = createStepper({
        value: item.cubesCount,
        min: 0.5,
        max: 10,
        step: 0.5,
        unit: '개',
        onChange: (val) => {
          item.cubesCount = val;
          item.preparedGrams = Math.round(val * item.cubeG);
          item.actualGrams = item.preparedGrams;
          renderBasket();
          renderSummary();
          renderMixedBox();
        }
      });
      col1.appendChild(stepper1);
      controls.appendChild(col1);

      const col2 = document.createElement('div');
      col2.className = 'multi-cube-control-col';

      const l2 = document.createElement('label');
      l2.style.display = 'flex';
      l2.style.justifyContent = 'space-between';
      l2.innerHTML = `<span>🍽️ 먹은 양</span> <strong style="color:var(--primary); font-size:0.92rem;">${item.actualGrams}g</strong>`;
      col2.appendChild(l2);

      const stepper2 = createStepper({
        value: item.actualGrams,
        min: 0,
        max: 300,
        step: 5,
        unit: 'g',
        onChange: (val) => {
          item.actualGrams = val;
          renderSummary();
          renderMixedBox();
        }
      });
      col2.appendChild(stepper2);
      controls.appendChild(col2);

      card.appendChild(controls);

      const subRow = document.createElement('div');
      subRow.style.display = 'flex';
      subRow.style.alignItems = 'center';
      subRow.style.justifyContent = 'space-between';
      subRow.style.marginTop = '8px';
      subRow.style.fontSize = '0.78rem';

      const cubeToggle = document.createElement('label');
      cubeToggle.style.display = 'flex';
      cubeToggle.style.alignItems = 'center';
      cubeToggle.style.gap = '4px';
      cubeToggle.style.cursor = 'pointer';

      const check = document.createElement('input');
      check.type = 'checkbox';
      check.checked = item.useCube;
      check.onchange = () => {
        item.useCube = check.checked;
        renderSummary();
        renderMixedBox();
      };
      cubeToggle.appendChild(check);
      cubeToggle.appendChild(document.createTextNode('재고 차감'));
      subRow.appendChild(cubeToggle);

      const quickAllBtn = document.createElement('button');
      quickAllBtn.type = 'button';
      quickAllBtn.className = `btn btn-xs ${item.actualGrams === item.preparedGrams ? 'btn-primary' : 'btn-outline'}`;
      quickAllBtn.style.padding = '2px 8px';
      quickAllBtn.textContent = item.actualGrams === item.preparedGrams ? '✓ 완밥' : `완밥 (${item.preparedGrams}g)`;
      quickAllBtn.onclick = () => {
        item.actualGrams = item.preparedGrams;
        renderBasket();
        renderSummary();
        renderMixedBox();
      };
      subRow.appendChild(quickAllBtn);

      card.appendChild(subRow);
      basketList.appendChild(card);
    });
  }

  function renderSummary() {
    if (entryMode === 'commercial') {
      saveBtn.disabled = false;
      const memoPreview = commercialMemo.trim() ? ` · ${commercialMemo.trim()}` : '';
      saveBtn.textContent = isEdit
        ? `${mealNo}끼 시판 이유식 수정 저장 (${commercialGrams}g)`
        : `${mealNo}끼 시판 이유식 저장 (${commercialGrams}g${memoPreview.slice(0, 14)})`;
      return;
    }

    while (summaryBox.firstChild) {
      summaryBox.removeChild(summaryBox.firstChild);
    }

    if (selectedItems.length === 0) {
      summaryBox.style.display = 'none';
      saveBtn.disabled = true;
      saveBtn.textContent = '재료를 1개 이상 선택해주세요';
      return;
    }

    summaryBox.style.display = 'block';
    saveBtn.disabled = false;

    const totalPrepared = selectedItems.reduce((acc, it) => acc + (it.useCube ? it.preparedGrams : it.actualGrams), 0);
    const totalActual = selectedItems.reduce((acc, it) => acc + it.actualGrams, 0);
    const totalCubes = selectedItems.reduce((acc, it) => acc + (it.useCube ? it.cubesCount : 0), 0);

    const row1 = document.createElement('div');
    row1.className = 'multi-summary-row';
    row1.innerHTML = `
      <span>🧊 총 준비량 (분출)</span>
      <strong>${totalPrepared}g (${totalCubes}개 큐브)</strong>
    `;

    const row2 = document.createElement('div');
    row2.className = 'multi-summary-row';
    row2.style.fontSize = '1.02rem';
    row2.innerHTML = `
      <span style="font-weight:700;">🍽️ 총 실제 섭취량</span>
      <strong style="color:var(--primary); font-size:1.15rem;">${totalActual}g</strong>
    `;

    const statusLine = document.createElement('div');
    statusLine.style.fontSize = '0.82rem';
    statusLine.style.fontWeight = '600';
    statusLine.style.marginTop = '4px';
    statusLine.style.paddingTop = '6px';
    statusLine.style.borderTop = '1px dashed var(--border-color)';

    if (totalActual === totalPrepared) {
      statusLine.style.color = '#2E7D32';
      statusLine.textContent = `😋 모든 큐브를 남김없이 완밥했습니다! (${totalActual}g)`;
    } else if (totalActual < totalPrepared) {
      statusLine.style.color = '#E65100';
      statusLine.textContent = `⚠️ 총 ${totalPrepared}g 중 ${totalActual}g 섭취 (${totalPrepared - totalActual}g 남김) · 큐브는 ${totalCubes}개 차감`;
    } else {
      statusLine.style.color = 'var(--primary)';
      statusLine.textContent = `💡 분출량(${totalPrepared}g)보다 많은 ${totalActual}g 섭취`;
    }

    summaryBox.appendChild(row1);
    summaryBox.appendChild(row2);
    summaryBox.appendChild(statusLine);

    saveBtn.textContent = isEdit
      ? `${mealNo}끼 수정사항 저장하기 (${totalActual}g)`
      : `${mealNo}끼 식단 ${selectedItems.length}개 일괄 저장하기 (실제 섭취 ${totalActual}g)`;
  }

  function renderAll() {
    renderModeVisibility();
    if (entryMode === 'cube') {
      renderIngChips();
      renderMixedBox();
      renderBasket();
    }
    renderSummary();
  }

  renderAll();

  // ---------------------------------------------------------------------------
  // 저장 액션 핸들러
  // ---------------------------------------------------------------------------
  saveBtn.onclick = async () => {
    if (entryMode === 'cube' && selectedItems.length === 0) {
      showToast('재료를 1개 이상 선택해주세요.', 'error');
      return;
    }

    saveBtn.disabled = true;
    saveBtn.textContent = '저장 중...';

    try {
      const currentDayMeals = store.getMealsForDate(date);
      const targetItemId = editItem ? editItem.id : null;
      const otherItems = targetItemId
        ? currentDayMeals.filter(m => m.id !== targetItemId)
        : currentDayMeals;

      let newSavedItems;
      if (entryMode === 'commercial') {
        newSavedItems = [{
          id: (editItem && editItem.id) || ('item_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7)),
          meal_no: mealNo,
          ingredient_id: COMMERCIAL_INGREDIENT_ID,
          name: formatCommercialMealName(commercialMemo),
          grams: commercialGrams,
          prepared_grams: commercialGrams,
          cubes_used: 0,
          use_cube: false
        }];
      } else {
        newSavedItems = selectedItems.map(it => ({
          id: it.id || ('item_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7)),
          meal_no: mealNo,
          ingredient_id: it.ingredient.id,
          name: it.ingredient.name,
          grams: it.actualGrams,
          prepared_grams: it.useCube ? it.preparedGrams : it.actualGrams,
          cubes_used: it.useCube ? it.cubesCount : 0,
          use_cube: it.useCube
        }));
      }

      const combined = [...otherItems, ...newSavedItems];

      const grouped = {};
      for (const it of combined) {
        const no = it.meal_no || 1;
        if (!grouped[no]) grouped[no] = [];
        grouped[no].push({
          id: it.id,
          ingredient_id: it.ingredient_id,
          name: it.name,
          grams: it.grams,
          prepared_grams: it.prepared_grams,
          cubes_used: it.cubes_used,
          use_cube: it.use_cube !== false && String(it.use_cube).toUpperCase() !== 'FALSE'
        });
      }

      const payloadMeals = Object.keys(grouped).map(no => ({
        meal_no: parseInt(no, 10),
        items: grouped[no]
      }));

      await store.saveDayMeals(date, payloadMeals, store.getDayLog(date));

      if (entryMode === 'commercial') {
        showToast(`${mealNo}끼 시판 이유식 (${commercialGrams}g) 기록 완료!`, 'success');
      } else {
        const totalActual = selectedItems.reduce((acc, it) => acc + it.actualGrams, 0);
        showToast(`${mealNo}끼 ${selectedItems.length}개 큐브(실제 섭취 ${totalActual}g) 기록 완료!`, 'success');
      }
      closeSheet();
    } catch (err) {
      showToast('저장 중 오류: ' + err.message, 'error');
    } finally {
      saveBtn.disabled = false;
      renderSummary();
    }
  };

  openSheet({
    title: isEdit ? (entryMode === 'commercial' ? '시판 이유식 수정' : '식단 기록 수정') : '식단 일괄 기록',
    content: wrap
  });
}
