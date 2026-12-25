import test from 'node:test';
import assert from 'node:assert/strict';
import { PROGRAM, ROTATION_SEQUENCE, WORKOUT_IDS, getProgramWeeklyVolume } from '../src/program.js';

const days = WORKOUT_IDS.map(id => PROGRAM[id].sections.flatMap(section => section.exercises));

test('four sessions in a seven-day rotation with a single target for every set', () => {
  assert.deepEqual(ROTATION_SEQUENCE, ['day-1', 'day-2', 'rest', 'day-3', 'rest', 'day-4', 'rest']);
  assert.deepEqual(days.map(day => day.length), [8, 8, 9, 10]);
  assert.deepEqual(days.map(day => day.reduce((sum, ex) => sum + ex.sets, 0)), [35, 33, 27, 40]);
  assert.equal(getProgramWeeklyVolume().reduce((sum, [, count]) => sum + count, 0), 135);
  assert.equal(new Set(days.flat().map(ex => ex.id)).size, 35);
  for (const ex of days.flat()) {
    assert.match(ex.name, /\p{Script=Arabic}/u);
    assert.equal(ex.setTargets.length, ex.sets);
  }
});

test('preserves the corrected Farsi labels, variable reps and open-ended targets', () => {
  assert.equal(days[0].filter(ex => ex.name.includes('عکس')).length, 3);
  assert.deepEqual(days[0][1].setTargets, [12, 10, 8, 6, 4]);
  assert.deepEqual(days[0][2].setTargets, [12, 10, 8, 6]);
  for (const index of [2, 4]) assert.deepEqual(days[1][index].setTargets, [15, 12, 10, 8]);
  assert.deepEqual(days[1].at(-1).setTargets, Array(5).fill('تا حد توان'));
  assert.deepEqual(days[3][0].setTargets, [12, 10, 8, 9]);
  assert.equal(days[3].at(-1).name, 'زیر شکم پرسی');
  assert.deepEqual(days[3].at(-1).setTargets, Array(5).fill(15));
});
