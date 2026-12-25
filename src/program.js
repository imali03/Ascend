// The rotation advances on a completed workout or a manual rest-day advance.
export const ROTATION_SEQUENCE = ['day-1', 'day-2', 'rest', 'day-3', 'rest', 'day-4', 'rest'];
export const WORKOUT_IDS = ROTATION_SEQUENCE.filter(id => id !== 'rest');

function exercise(name, sets, reps, bodyweight = false) {
  const setTargets = Array.isArray(reps) ? reps : Array(sets).fill(reps);
  return { name, sets, setTargets, bodyweight, reps: Array.isArray(reps) ? reps.join('–') : reps };
}

function day(number, primary, secondary, groups) {
  const id = `day-${number}`;
  let index = 0;
  const sections = Object.entries(groups).map(([title, exercises]) => ({
    title,
    exercises: exercises.map(ex => ({
      ...ex, id: `${id}-${++index}`, muscleGroups: [title],
    })),
  }));
  return { id, name: `Day ${number}`, focus: { primary, secondary }, sections };
}

export const PROGRAM = {
  'day-1': day(1, 'Back & traps', 'Lower back & obliques', {
    'Back': [
      exercise('پلاور کراس V', 3, 15),
      exercise('اچ ایستاده عکس', 5, [12, 10, 8, 6, 4]),
      exercise('لت وزنه آزاد عکس', 4, [12, 10, 8, 6]),
      exercise('دمبل خم مچ عکس تک‌تک', 3, 9),
      exercise('دمبل خم جفت روی میز بالاسینه', 4, 10),
    ],
    'Traps': [
      exercise('کول سیم‌کش', 4, 15),
    ],
    'Lower back': [
      exercise('فیله کمر', 7, 20, true),
    ],
    'Obliques': [
      exercise('پهلو دمبل', 5, 50),
    ],
  }),
  'day-2': day(2, 'Legs', 'Abs', {
    'Hamstrings': [
      exercise('پشت پا خوابیده', 4, 15),
      exercise('پشت پا نشسته', 5, 20),
    ],
    'Quads & glutes': [
      exercise('پرس پا پا باز', 4, [15, 12, 10, 8]),
      exercise('لانگ', 3, 20),
      exercise('اسکات اسمیت', 4, [15, 12, 10, 8]),
    ],
    'Calves': [
      exercise('ساق', 3, 20),
    ],
    'Abs': [
      exercise('زیر شکم پارالل', 5, 20, true),
      exercise('زیر شکم بارفیکس', 5, 'تا حد توان', true),
    ],
  }),
  'day-3': day(3, 'Chest', 'Biceps & forearms', {
    'Chest': [
      exercise('بالاسینه دستگاه جمع', 3, 15),
      exercise('بالاسینه اسمیت دستگاه جمع', 3, 15),
      exercise('بالاسینه هالتر', 3, 10),
      exercise('قفسه بالاسینه دمبل چکشی', 3, 10),
      exercise('زیرسینه دستگاه جمع', 3, 12),
      exercise('اور کراس', 3, 10),
    ],
    'Biceps': [
      exercise('جلو بازو لاری دست باز نشسته', 3, 10),
      exercise('جلو بازو دمبل چکشی تک‌تک', 3, 8),
    ],
    'Forearms': [
      exercise('ساعد هالتر', 3, 20),
    ],
  }),
  'day-4': day(4, 'Shoulders', 'Triceps & abs', {
    'Shoulders': [
      exercise('سرشانه دستگاه موازی', 4, [12, 10, 8, 9]),
      exercise('نشر از جلو صفحه', 4, 9),
      exercise('نشر از جانب دستگاه', 4, 12),
      exercise('نشر خم سر روی میز بالاسینه', 4, 12),
      exercise('فلای بک چکشی', 3, 15),
    ],
    'Triceps': [
      exercise('پشت بازو سیم‌کش دست باز', 4, 15),
      exercise('پشت بازو دیپ دستگاه', 4, 15),
      exercise('پشت بازو طنابی', 4, 15),
    ],
    'Abs': [
      exercise('شکم سیم‌کش', 4, 20),
      exercise('زیر شکم پرسی', 5, 15, true),
    ],
  }),
  rest: { id: 'rest', name: 'Rest', isRest: true },
};

export function getProgramWeeklyVolume() {
  const totals = {};
  for (const id of WORKOUT_IDS) {
    for (const { title, exercises } of PROGRAM[id].sections) {
      const sets = exercises.reduce((sum, ex) => sum + ex.sets, 0);
      totals[title] = (totals[title] || 0) + sets;
    }
  }
  return Object.entries(totals).sort((a, b) => b[1] - a[1]);
}
