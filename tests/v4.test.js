// Version 4: the plan follows a different placement, time control setting.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setDays, expandPlan, totalDays, stepAt } from '../js/planner.js';
import { newSettings, newPlanState } from '../js/store.js';

test('a different placement changes the rest of the current step only', () => {
  const plan = [
    { bottom: 8, window: 1, days: 3 },
    { bottom: 2, window: 5, days: 4 },
    { bottom: 6, window: 3, days: 2 },
  ];
  const t = 4; // second day of step 2
  const { index, start } = stepAt(plan, t);
  const end = start + plan[index].days - 1;
  const next = setDays(plan, t, end, { bottom: 9, window: 4 });
  const days = expandPlan(next);
  assert.equal(totalDays(next), totalDays(plan));
  assert.deepEqual(days[3], { bottom: 2, window: 5 });
  for (let d = 4; d <= 6; d++) assert.deepEqual(days[d], { bottom: 9, window: 4 });
  assert.deepEqual(days[7], { bottom: 6, window: 3 });
});

test('time control is off by default and has no pretend day', () => {
  assert.equal(newSettings().timeControl, false);
  assert.equal(newPlanState().pretendDay, null);
});
