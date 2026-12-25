import { useState, useEffect, useMemo } from 'react';
import { Home, Dumbbell, History, TrendingUp, Plus, Check, X, Flame, Trophy, Calendar, Clock, ChevronRight, ChevronDown, Search, Loader2, RotateCcw, Link2, Filter, Moon } from 'lucide-react';
import { PROGRAM, ROTATION_SEQUENCE, WORKOUT_IDS, getProgramWeeklyVolume } from './program.js';
// Storage shim — replaces Claude's window.storage with browser localStorage
if (typeof window !== 'undefined' && !window.storage) {
  window.storage = {
    get: async (key) => {
      const v = localStorage.getItem(key);
      return v !== null ? { value: v } : null;
    },
    set: async (key, value) => {
      localStorage.setItem(key, value);
      return { value };
    },
    delete: async (key) => {
      localStorage.removeItem(key);
      return { deleted: true };
    },
  };
}
// ============================================================================
// STORAGE KEYS
// ============================================================================
const STORAGE_KEY_HISTORY = 'ascend:history:v2';
// Start at Day 1 without disturbing existing history or an unfinished session.
const STORAGE_KEY_ROTATION_INDEX = 'ascend:rotation_index:four-day:v1';
const STORAGE_KEY_ACTIVE_WORKOUT = 'ascend:active_workout:v2';

// ============================================================================
// HELPERS
// ============================================================================
const formatDate = (iso) => {
  const d = new Date(iso);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};

const formatTimer = (s) => {
  const m = Math.floor(s / 60).toString().padStart(2, '0');
  const sec = (s % 60).toString().padStart(2, '0');
  return `${m}:${sec}`;
};

// Get all exercises for a workout (flattened from sections)
const getAllExercises = (workout) => {
  if (!workout || !workout.sections) return [];
  const out = [];
  workout.sections.forEach((sec) => {
    sec.exercises.forEach((ex) => {
      out.push({ ...ex, sectionTitle: sec.title, supersetGroup: sec.supersetGroup });
    });
  });
  return out;
};

// The reps always come from the same lift as the winning weight.
const beatsPR = (lift, best) => !best || lift.w > best.w || (lift.w === best.w && lift.r > best.r);

const completedLift = (set) => {
  if (!set.done || set.w === '' || set.r === '' || set.w == null || set.r == null) return null;
  const w = Number(set.w);
  const r = Number(set.r);
  return Number.isFinite(w) && w >= 0 && Number.isInteger(r) && r > 0 ? { w, r } : null;
};
const getPRs = (history) => {
  const prs = {};
  history.forEach((wk) => {
    if (!wk.exercises) return;
    wk.exercises.forEach((ex) => {
      ex.sets.forEach((s) => {
        if (!s.done) return;
        const cur = prs[ex.name];
        if (beatsPR(s, cur)) {
          prs[ex.name] = { w: s.w, r: s.r, date: wk.date, muscleGroups: ex.muscleGroups || [] };
        }
      });
    });
  });
  return prs;
};

// Streak: count consecutive days where a workout was logged (rest days allowed in gaps up to 1 day)
const getStreak = (history) => {
  if (!history.length) return 0;
  const dates = new Set(history.map((w) => w.date));
  const todayStr = new Date().toISOString().split('T')[0];
  const yesterday = new Date(); yesterday.setDate(yesterday.getDate() - 1);
  const yStr = yesterday.toISOString().split('T')[0];
  if (!dates.has(todayStr) && !dates.has(yStr)) return 0;
  let cursor = dates.has(todayStr) ? new Date() : yesterday;
  let streak = 0;
  let gap = 0;
  for (let i = 0; i < 60; i++) {
    const ds = cursor.toISOString().split('T')[0];
    if (dates.has(ds)) { streak++; gap = 0; }
    else { gap++; if (gap > 1) break; }
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
};

const getThisWeekCount = (history) => {
  const now = new Date();
  const monday = new Date(now);
  const day = monday.getDay();
  const diff = day === 0 ? 6 : day - 1;
  monday.setDate(monday.getDate() - diff);
  monday.setHours(0, 0, 0, 0);
  return history.filter((w) => new Date(w.date) >= monday).length;
};

// Old logs only stored completed sets in order. New logs retain their original positions.
const getSetPRs = (history, exerciseName) => {
  const records = [];
  for (const session of history) {
    const exercise = session.exercises?.find(ex => ex.name === exerciseName);
    exercise?.sets.forEach((set, index) => {
      const slot = set.setIndex ?? index;
      const lift = completedLift(set);
      if (lift && beatsPR(lift, records[slot])) records[slot] = lift;
    });
  }
  return records;
};

// Weekly volume by muscle group from history
const getWeeklyVolumeByMuscle = (history, days = 7) => {
  const cutoff = new Date(); cutoff.setDate(cutoff.getDate() - days);
  const groups = {};
  history.filter((w) => new Date(w.date) >= cutoff).forEach((wk) => {
    if (!wk.exercises) return;
    wk.exercises.forEach((ex) => {
      const mgs = ex.muscleGroups || [];
      const completedSets = ex.sets.filter((s) => s.done).length;
      mgs.forEach((mg) => { groups[mg] = (groups[mg] || 0) + completedSets; });
    });
  });
  return Object.entries(groups).sort((a, b) => b[1] - a[1]);
};

// Per-exercise trend: max weight per session
const getExerciseTrend = (history, exerciseName) => {
  const points = [];
  history.forEach((wk) => {
    if (!wk.exercises) return;
    wk.exercises.forEach((ex) => {
      if (ex.name === exerciseName) {
        const done = ex.sets.filter((s) => s.done);
        if (done.length === 0) return;
        const max = Math.max(...done.map((s) => s.w));
        if (Number.isFinite(max)) points.push({ date: wk.date, w: max, r: Math.max(...done.map((s) => s.r)) });
      }
    });
  });
  return points.sort((a, b) => new Date(a.date) - new Date(b.date));
};

// ============================================================================
// MAIN APP
// ============================================================================
export default function FitnessTracker() {
  const [tab, setTab] = useState('dashboard');
  const [history, setHistory] = useState([]);
  const [activeWorkout, setActiveWorkout] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saveError, setSaveError] = useState(null);
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [rotationIndex, setRotationIndex] = useState(0);

  // Load from storage on mount
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await window.storage.get(STORAGE_KEY_HISTORY);
        if (!cancelled && res && res.value) {
          const parsed = JSON.parse(res.value);
          if (!Array.isArray(parsed)) throw new Error('Invalid workout history');
          setHistory(parsed);
        }
      } catch {
        if (!cancelled) setSaveError('Unable to load saved history. Reload to retry. Your data has not been overwritten.');
        return;
      }
      try {
        const res = await window.storage.get(STORAGE_KEY_ROTATION_INDEX);
        if (!cancelled && res && res.value) {
          const n = parseInt(res.value);
          if (Number.isFinite(n) && n >= 0) setRotationIndex(n);
        }
      } catch { /* default 0 */ }
      try {
        const res = await window.storage.get(STORAGE_KEY_ACTIVE_WORKOUT);
        if (!cancelled && res && res.value) {
          const parsed = JSON.parse(res.value);
          if (!parsed?.workoutId || !parsed.startTime || !Array.isArray(parsed.exercises)) {
            throw new Error('Invalid saved workout');
          }
          setActiveWorkout(parsed);
          setTab('workout');
        }
      } catch {
        if (!cancelled) setSaveError('Unable to restore the current workout. Reload to retry. Your data has not been overwritten.');
        return;
      }
      if (!cancelled) setLoading(false);
    })();
    return () => { cancelled = true; };
  }, []);

  // Save history
  useEffect(() => {
    if (loading) return;
    (async () => {
      try {
        await window.storage.set(STORAGE_KEY_HISTORY, JSON.stringify(history));
        setSaveError(null);
      } catch { setSaveError('Could not save — your last session may not persist.'); }
    })();
  }, [history, loading]);

  // Save rotation index
  useEffect(() => {
    if (loading) return;
    (async () => {
      try { await window.storage.set(STORAGE_KEY_ROTATION_INDEX, String(rotationIndex)); } catch { setSaveError('Could not save your position in the rotation.'); }
    })();
  }, [rotationIndex, loading]);
  // Save active workout on every change (auto-resume mid-workout)
  useEffect(() => {
    if (loading) return;
    (async () => {
      try {
        if (activeWorkout) {
          await window.storage.set(STORAGE_KEY_ACTIVE_WORKOUT, JSON.stringify(activeWorkout));
        } else {
          await window.storage.delete(STORAGE_KEY_ACTIVE_WORKOUT);
        }
      } catch { setSaveError('Could not save the current session.'); }
    })();
  }, [activeWorkout, loading]);

  const currentRotationId = ROTATION_SEQUENCE[rotationIndex % ROTATION_SEQUENCE.length];
  const nextRotationId = ROTATION_SEQUENCE[(rotationIndex + 1) % ROTATION_SEQUENCE.length];

  const advanceRotation = () => setRotationIndex((i) => (i + 1) % ROTATION_SEQUENCE.length);

  const startWorkout = (workoutId) => {
    if (activeWorkout) return setTab('workout');
    if (workoutId === 'rest' || PROGRAM[workoutId]?.isRest) return;
    const w = PROGRAM[workoutId];
    const exercises = getAllExercises(w).map(createSessionExercise);
    setActiveWorkout({
      workoutId,
      name: w.name,
      focus: w.focus,
      startTime: Date.now(),
      exercises,
      sections: w.sections,
    });
    setTab('workout');
  };

  const finishWorkout = () => {
    if (!activeWorkout) return;
    const duration = Math.round((Date.now() - activeWorkout.startTime) / 60000);
    const completed = activeWorkout.exercises
      .map((ex) => ({
        name: ex.name,
        muscleGroups: ex.muscleGroups || [],
        supersetGroup: ex.supersetGroup,
        custom: !!ex.custom,
        sets: ex.sets.flatMap((set, setIndex) => {
          const lift = completedLift(set);
          return lift ? [{ ...lift, done: true, setIndex }] : [];
        }),
      }))
      .filter((ex) => ex.sets.length > 0);

    if (completed.length === 0) {
      setActiveWorkout(null);
      setTab('dashboard');
      return;
    }

    // Detect PRs against prior history
    const prevPRs = getPRs(history);
    completed.forEach((ex) => {
      const prev = prevPRs[ex.name];
      if (ex.sets.some(set => beatsPR(set, prev))) ex.pr = true;
    });

    const entry = {
      id: 'h' + Date.now(),
      date: new Date().toISOString().split('T')[0],
      workoutId: activeWorkout.workoutId,
      name: activeWorkout.name,
      duration,
      exercises: completed,
    };
    setHistory((h) => [...h, entry]);
    // A resumed legacy workout can finish without consuming the new Day 1.
    const position = ROTATION_SEQUENCE.indexOf(activeWorkout.workoutId);
    if (position >= 0) setRotationIndex((position + 1) % ROTATION_SEQUENCE.length);
    setActiveWorkout(null);
    setTab('history');
  };

  const discardWorkout = () => {
    setActiveWorkout(null);
    setTab('dashboard');
  };

  const skipRest = () => advanceRotation();

  const resetAllData = async () => {
    try { await window.storage.delete(STORAGE_KEY_HISTORY); } catch { setSaveError('Could not clear all saved data.'); }
    try { await window.storage.delete(STORAGE_KEY_ROTATION_INDEX); } catch { setSaveError('Could not clear all saved data.'); }
    try { await window.storage.delete(STORAGE_KEY_ACTIVE_WORKOUT); } catch { setSaveError('Could not clear all saved data.'); }
    setHistory([]);
    setRotationIndex(0);
    setActiveWorkout(null);
    setShowResetConfirm(false);
    setTab('dashboard');
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col items-center justify-center" style={{ fontFamily: "'Barlow Condensed', system-ui, sans-serif" }}>
        <style>{`@import url('https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@400;500;600;700;800;900&family=JetBrains+Mono:wght@400;500;700&display=swap');`}</style>
        {saveError ? <div role="alert" className="p-6 text-center">{saveError}</div> : (<>
        <Loader2 className="w-8 h-8 text-sky-400 animate-spin" />
        <div className="font-display font-bold text-xs uppercase tracking-[0.3em] text-zinc-500 mt-4">Loading Your Data</div>
        </>)}
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100" style={{ fontFamily: "'Barlow Condensed', system-ui, sans-serif" }}>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@400;500;600;700;800;900&family=JetBrains+Mono:wght@400;500;700&display=swap');
        .font-display { font-family: 'Barlow Condensed', sans-serif; letter-spacing: 0.01em; }
        .font-display [lang="fa"], [lang="fa"] { font-family: Tahoma, 'Geeza Pro', sans-serif; letter-spacing: normal; text-transform: none; line-height: 1.65; }
        .font-mono-stat { font-family: 'JetBrains Mono', monospace; font-feature-settings: 'tnum'; }
        .grain {
          background-image:
            radial-gradient(circle at 20% 0%, rgba(0, 153, 255, 0.08), transparent 50%),
            radial-gradient(circle at 80% 100%, rgba(0, 153, 255, 0.05), transparent 50%);
        }
        .pulse-dot { animation: pulse-dot 1.4s ease-in-out infinite; }
        @keyframes pulse-dot { 0%, 100% { opacity: 1; } 50% { opacity: 0.3; } }
        .slide-in { animation: slide-in 0.25s ease-out; }
        @keyframes slide-in { from { transform: translateY(6px); opacity: 0; } to { transform: translateY(0); opacity: 1; } }
        input::-webkit-outer-spin-button, input::-webkit-inner-spin-button { -webkit-appearance: none; margin: 0; }
        input[type=number] { -moz-appearance: textfield; }
      `}</style>

      {saveError && (
        <div className="fixed top-2 left-1/2 -translate-x-1/2 z-50 px-4 py-2 bg-red-500/90 text-white rounded-sm font-display text-xs uppercase tracking-wider">{saveError}</div>
      )}

      <div className="grain min-h-screen pb-24">
        {tab === 'dashboard' && (
          <Dashboard
            activeWorkout={activeWorkout}
            history={history}
            onStart={startWorkout}
            onReset={() => setShowResetConfirm(true)}
            currentRotationId={currentRotationId}
            nextRotationId={nextRotationId}
            rotationIndex={rotationIndex}
            onSkipRest={skipRest}
          />
        )}
        {tab === 'workout' && activeWorkout && (
          <WorkoutScreen
            workout={activeWorkout}
            setWorkout={setActiveWorkout}
            history={history}
            onFinish={finishWorkout}
            onDiscard={discardWorkout}
          />
        )}
        {tab === 'workout' && !activeWorkout && (
          <NoActiveWorkout onSelect={startWorkout} currentRotationId={currentRotationId} onSkipRest={skipRest} />
        )}
        {tab === 'history' && <HistoryScreen history={history} />}
        {tab === 'progress' && <ProgressScreen history={history} />}
      </div>

      {showResetConfirm && (
        <div className="fixed inset-0 z-[60] bg-zinc-950/90 flex items-center justify-center px-5">
          <div className="w-full max-w-sm bg-zinc-900 border border-zinc-800 rounded-sm p-5 slide-in">
            <div className="font-display font-black text-xl uppercase tracking-wide">Reset All Data?</div>
            <p className="text-sm text-zinc-400 font-display mt-2 leading-relaxed">This wipes every workout you've logged and resets the rotation. Cannot be undone.</p>
            <div className="grid grid-cols-2 gap-2 mt-5">
              <button onClick={() => setShowResetConfirm(false)} className="py-3 bg-zinc-950 border border-zinc-800 hover:border-zinc-600 rounded-sm font-display font-bold text-xs uppercase tracking-[0.15em] text-zinc-300">Cancel</button>
              <button onClick={resetAllData} className="py-3 bg-red-500 hover:bg-red-400 text-zinc-950 rounded-sm font-display font-black text-xs uppercase tracking-[0.15em]">Wipe Data</button>
            </div>
          </div>
        </div>
      )}

      <BottomNav tab={tab} setTab={setTab} hasActive={!!activeWorkout} />
    </div>
  );
}

// ============================================================================
// DASHBOARD
// ============================================================================
function Dashboard({ activeWorkout, history, onStart, onReset, currentRotationId, nextRotationId, rotationIndex, onSkipRest }) {
  const streak = getStreak(history);
  const thisWeek = getThisWeekCount(history);
  const total = history.length;
  const prs = getPRs(history);
  const topPRs = Object.entries(prs)
    .map(([name, data]) => ({ name, ...data }))
    .sort((a, b) => b.w * b.r - a.w * a.r)
    .slice(0, 3);

  const programVolume = getProgramWeeklyVolume();
  const maxProgVol = Math.max(...programVolume.map(([, v]) => v), 1);
  const isRestNow = !activeWorkout && currentRotationId === 'rest';
  const current = activeWorkout || PROGRAM[currentRotationId];
  const next = PROGRAM[nextRotationId];

  return (
    <div className="px-5 pt-8 pb-4">
      {/* HEADER */}
      <div className="flex items-start justify-between mb-2">
        <div>
          <div className="text-xs tracking-[0.3em] text-zinc-500 font-display font-medium uppercase">Athlete</div>
          <h1 className="font-display font-black text-4xl uppercase leading-none mt-1">Ascend Mode</h1>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-2 px-3 py-1.5 bg-zinc-900 border border-zinc-800 rounded-sm">
            <span className="w-2 h-2 bg-sky-400 rounded-full pulse-dot"></span>
            <span className="font-mono-stat text-[10px] tracking-wider text-zinc-400 uppercase">Active</span>
          </div>
          {total > 0 && (
            <button onClick={onReset} title="Reset all data" className="p-1.5 bg-zinc-900 border border-zinc-800 hover:border-red-500 hover:text-red-400 text-zinc-600 transition-colors rounded-sm">
              <RotateCcw className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {/* CURRENT POSITION BANNER */}
      <div className={`relative mt-5 p-5 rounded-sm overflow-hidden ${isRestNow ? 'bg-zinc-900 border border-zinc-800' : 'bg-gradient-to-br from-sky-500 to-sky-700'}`}>
        {!isRestNow && (
          <div className="absolute inset-0 opacity-20" style={{ backgroundImage: 'repeating-linear-gradient(45deg, transparent, transparent 8px, rgba(0,0,0,0.15) 8px, rgba(0,0,0,0.15) 9px)' }}></div>
        )}
        <div className="relative">
          <div className={`text-[10px] tracking-[0.3em] font-display font-semibold uppercase ${isRestNow ? 'text-zinc-500' : 'text-sky-100'}`}>{activeWorkout ? 'In progress' : 'Up Next'}</div>
          {isRestNow ? (
            <>
              <div className="flex items-center gap-3 mt-1">
                <Moon className="w-7 h-7 text-zinc-500" />
                <div className="font-display font-black text-3xl text-zinc-200 uppercase leading-none">Rest Day</div>
              </div>
              <div className="text-[11px] tracking-wider text-zinc-500 font-display mt-3 leading-snug max-w-md">Next workout: <span className="text-sky-400 font-bold">{next.name}</span></div>
              <button onClick={onSkipRest} className="mt-4 px-4 py-2 bg-zinc-950 border border-zinc-800 hover:border-sky-500 hover:text-sky-400 text-zinc-400 transition-colors rounded-sm font-display font-bold text-[10px] uppercase tracking-[0.15em]">
                Finish Rest →
              </button>
            </>
          ) : (
            <div className="flex items-end justify-between gap-3">
              <div>
                <div className="font-display font-black text-3xl text-white uppercase leading-none mt-1">{current.name}</div>
                <div className="text-[11px] tracking-wider text-sky-100 font-display mt-2 uppercase">Focus · {[current.focus.primary, current.focus.secondary].filter(Boolean).join(' · ')}</div>
              </div>
              <button onClick={() => onStart(currentRotationId)} className="shrink-0 bg-zinc-950 hover:bg-zinc-900 text-white px-5 py-3 rounded-sm font-display font-black text-xs uppercase tracking-[0.15em] flex items-center gap-2">
                {activeWorkout ? 'Resume' : 'Start'} <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>
      </div>

      {/* ROTATION STRIP */}
      <div className="mt-5">
        <div className="flex items-baseline justify-between mb-2">
          <div className="text-[10px] tracking-[0.3em] text-zinc-500 font-display font-semibold uppercase">Rotation</div>
          <div className="text-[10px] tracking-wider text-zinc-600 font-display uppercase">Position {(rotationIndex % ROTATION_SEQUENCE.length) + 1} / {ROTATION_SEQUENCE.length}</div>
        </div>
        <div className="grid grid-cols-7 gap-1 text-center">
          {ROTATION_SEQUENCE.map((wid, i) => {
            const isCurrent = i === rotationIndex % ROTATION_SEQUENCE.length;
            const isPast = i < rotationIndex % ROTATION_SEQUENCE.length;
            const w = PROGRAM[wid];
            const isRest = w.isRest;
            return (
              <div
                key={i}
                className={`min-w-0 py-2 border rounded-sm transition-all ${
                  isCurrent
                    ? 'bg-sky-400 border-sky-400 text-zinc-950 ring-2 ring-sky-400/30'
                    : isPast
                    ? 'bg-zinc-900 border-zinc-800 text-zinc-600'
                    : isRest
                    ? 'bg-zinc-950 border-zinc-800 text-zinc-600'
                    : 'bg-zinc-900 border-zinc-800 text-zinc-300'
                }`}
              >
                <div className="font-display font-black text-[9px] uppercase sm:tracking-wider">
                  {isRest ? 'Rest' : w.name}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* STAT BOXES */}
      <div className="grid grid-cols-3 gap-2 mt-5">
        <StatBox label="Streak" value={streak} unit="days" icon={<Flame className="w-4 h-4" />} accent />
        <StatBox label="This Week" value={thisWeek} unit="lifts" />
        <StatBox label="Total" value={total} unit="lifts" />
      </div>

      {/* QUICK LAUNCH */}
      {!activeWorkout && (
        <>
          <div className="mt-8 mb-3">
            <div className="text-[10px] tracking-[0.3em] text-zinc-500 font-display font-semibold uppercase">Workouts</div>
            <h2 className="font-display font-bold text-2xl uppercase leading-none mt-0.5">Quick Launch</h2>
          </div>
          <div className="space-y-2">
            {WORKOUT_IDS.map((wid) => {
              const w = PROGRAM[wid];
              const isCurrent = wid === currentRotationId;
              return (
                <button
                  key={wid}
                  onClick={() => onStart(wid)}
                  className={`w-full group flex items-center gap-4 p-4 border transition-all rounded-sm text-left ${
                    isCurrent ? 'bg-sky-500/10 border-sky-500' : 'bg-zinc-900 border-zinc-800 hover:border-sky-500'
                  }`}
                >
                  <div className={`flex-shrink-0 w-12 h-12 border flex items-center justify-center rounded-sm transition-colors ${
                    isCurrent ? 'bg-sky-400 border-sky-400 text-zinc-950' : 'bg-zinc-950 border-zinc-800 text-zinc-400 group-hover:border-sky-500 group-hover:bg-sky-500 group-hover:text-zinc-950'
                  }`}>
                    <Dumbbell className="w-5 h-5" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-baseline gap-2">
                      <span className="font-display font-bold text-lg uppercase tracking-wide">{w.name}</span>
                      {isCurrent && <span className="text-[9px] tracking-wider text-sky-400 font-display font-bold uppercase">· Up Next</span>}
                    </div>
                    <div className="text-[10px] tracking-wider text-zinc-500 font-display uppercase mt-0.5">
                      Focus · {[w.focus.primary, w.focus.secondary].filter(Boolean).join(' · ')}
                    </div>
                  </div>
                  <ChevronRight className="w-5 h-5 text-zinc-600 group-hover:text-sky-400 transition-colors" />
                </button>
              );
            })}
          </div>
        </>
      )}

      {/* PROGRAM VOLUME */}
      <div className="mt-8">
        <div className="flex items-center justify-between mb-3">
          <div>
            <div className="text-[10px] tracking-[0.3em] text-zinc-500 font-display font-semibold uppercase">Per Rotation</div>
            <h2 className="font-display font-bold text-2xl uppercase leading-none mt-0.5">Program Volume</h2>
          </div>
          <span className="text-[10px] tracking-wider text-zinc-500 font-display uppercase">Direct Sets</span>
        </div>
        <div className="p-4 bg-zinc-900 border border-zinc-800 rounded-sm space-y-2.5">
          {programVolume.map(([group, sets]) => (
            <div key={group}>
              <div className="flex items-baseline justify-between mb-1">
                <span className="font-display font-medium text-xs uppercase tracking-wider text-zinc-300">{group}</span>
                <span className="font-mono-stat text-xs text-zinc-400">{sets} sets</span>
              </div>
              <div className="h-1.5 bg-zinc-950 rounded-sm overflow-hidden">
                <div className="h-full bg-gradient-to-r from-sky-500 to-sky-400" style={{ width: `${(sets / maxProgVol) * 100}%` }}></div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* TOP PRS */}
      <div className="mt-8">
        <div className="flex items-center justify-between mb-3">
          <div>
            <div className="text-[10px] tracking-[0.3em] text-zinc-500 font-display font-semibold uppercase">Records</div>
            <h2 className="font-display font-bold text-2xl uppercase leading-none mt-0.5">Top 3 Lifts</h2>
          </div>
          <Trophy className="w-5 h-5 text-sky-400" />
        </div>
        {topPRs.length > 0 ? (
          <div className="space-y-2">
            {topPRs.map((pr, i) => (
              <div key={pr.name} className="flex items-center gap-3 p-4 bg-zinc-900 border border-zinc-800 rounded-sm">
                <div className="flex-shrink-0 w-10 text-center">
                  <span className="font-display font-black text-3xl text-sky-400 leading-none">{i + 1}</span>
                </div>
                <div className="flex-1 min-w-0">
                  <div className="font-display font-bold text-sm uppercase tracking-wide break-words"><ExerciseName name={pr.name} /></div>
                  <div className="text-[10px] tracking-wider text-zinc-500 font-display uppercase mt-0.5">{(pr.muscleGroups || []).join(' · ') || '—'} · {formatDate(pr.date)}</div>
                </div>
                <div className="text-right flex-shrink-0">
                  <div className="font-mono-stat text-2xl font-bold text-white leading-none">{pr.w}<span className="text-xs text-zinc-500 ml-0.5">kg</span></div>
                  <div className="font-mono-stat text-[10px] text-zinc-500 mt-1 tracking-wider">× {pr.r} REPS</div>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="p-6 bg-zinc-900 border border-dashed border-zinc-800 rounded-sm text-center">
            <Trophy className="w-6 h-6 text-zinc-700 mx-auto" />
            <div className="font-display font-bold text-sm uppercase tracking-wider text-zinc-500 mt-3">No PRs yet</div>
            <div className="text-[11px] text-zinc-600 font-display mt-1 leading-snug">Finish your first workout — every set you log is a record.</div>
          </div>
        )}
      </div>
    </div>
  );
}

function StatBox({ label, value, unit, icon, accent }) {
  return (
    <div className={`relative p-3 border rounded-sm ${accent ? 'bg-sky-500/10 border-sky-500/40' : 'bg-zinc-900 border-zinc-800'}`}>
      <div className="flex items-center justify-between">
        <div className="text-[9px] tracking-[0.2em] text-zinc-400 font-display font-semibold uppercase">{label}</div>
        {icon && <div className={accent ? 'text-sky-400' : 'text-zinc-600'}>{icon}</div>}
      </div>
      <div className="mt-2 flex items-baseline gap-1">
        <span className={`font-mono-stat text-3xl font-bold leading-none ${accent ? 'text-sky-300' : 'text-white'}`}>{value}</span>
        <span className="text-[10px] text-zinc-500 font-display uppercase tracking-wider">{unit}</span>
      </div>
    </div>
  );
}

// ============================================================================
// WORKOUT SCREEN
// ============================================================================
function WorkoutScreen({ workout, setWorkout, history, onFinish, onDiscard }) {
  const [elapsed, setElapsed] = useState(0);
  const [showAddSheet, setShowAddSheet] = useState(false);
  const [search, setSearch] = useState('');
  const [openNotes, setOpenNotes] = useState({}); // exerciseId → bool

  useEffect(() => {
    const t = setInterval(() => setElapsed(Math.floor((Date.now() - workout.startTime) / 1000)), 1000);
    return () => clearInterval(t);
  }, [workout.startTime]);


  const updateSet = (idx, setIdx, field, value) => {
    setWorkout((w) => {
      const exercises = [...w.exercises];
      const ex = { ...exercises[idx] };
      ex.sets = [...ex.sets];
      ex.sets[setIdx] = { ...ex.sets[setIdx], [field]: value };
      exercises[idx] = ex;
      return { ...w, exercises };
    });
  };

  const toggleDone = (idx, setIdx) => {
    setWorkout((w) => {
      const exercises = [...w.exercises];
      const ex = { ...exercises[idx] };
      ex.sets = [...ex.sets];
      ex.sets[setIdx] = { ...ex.sets[setIdx], done: !ex.sets[setIdx].done };
      exercises[idx] = ex;
      return { ...w, exercises };
    });
  };

  const addSet = (idx) => {
    setWorkout((w) => {
      const exercises = [...w.exercises];
      const ex = { ...exercises[idx] };
      const last = ex.sets[ex.sets.length - 1] || { w: '', r: '' };
      ex.sets = [...ex.sets, { w: last.w, r: last.r, done: false }];
      exercises[idx] = ex;
      return { ...w, exercises };
    });
  };

  const addCustomExercise = (ex) => {
    const extra = { ...createSessionExercise(ex), custom: true, sectionTitle: 'Custom' };
    setWorkout(w => ({ ...w, exercises: [...w.exercises, extra] }));
    setShowAddSheet(false);
    setSearch('');
  };

  const totalSets = workout.exercises.reduce((sum, ex) => sum + ex.sets.length, 0);
  const completedSets = workout.exercises.reduce((sum, ex) => sum + ex.sets.filter((s) => s.done).length, 0);
  const today = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

  // Build pool of available exercises for picker (all exercises across program, excluding ones already in workout)
  const allExercisePool = WORKOUT_IDS.flatMap((wid) =>
    getAllExercises(PROGRAM[wid])
  );
  const seen = new Set();
  const uniquePool = allExercisePool.filter((e) => {
    if (seen.has(e.name)) return false;
    seen.add(e.name);
    return true;
  });
  const inWorkout = new Set(workout.exercises.map((e) => e.name));
  const availableExercises = uniquePool.filter((e) =>
    !inWorkout.has(e.name) &&
    (search === '' || e.name.toLowerCase().includes(search.toLowerCase()) || (e.muscleGroups || []).some((m) => m.toLowerCase().includes(search.toLowerCase())))
  );

  // Group exercises by section for rendering, preserving order
  // First the program sections, then any custom exercises at end
  const renderQueue = [];
  // Saved sessions contain their own sections, including those from the previous plan.
  const sections = workout.sections ?? PROGRAM[workout.workoutId]?.sections ?? [];
  sections.forEach((sec) => {
    const exercisesInSection = workout.exercises.filter((ex) => ex.sectionTitle === sec.title);
    if (exercisesInSection.length > 0) renderQueue.push({ section: sec, exercises: exercisesInSection });
  });
  const customs = workout.exercises.filter((ex) => ex.custom);
  if (customs.length > 0) {
    renderQueue.push({ section: { title: 'Custom (Added by you)' }, exercises: customs });
  }

  const toggleNote = (id) => setOpenNotes((o) => ({ ...o, [id]: !o[id] }));

  return (
    <div className="px-5 pt-6 pb-4">
      {/* HEADER */}
      <div className="sticky top-0 -mx-5 px-5 pt-2 pb-3 bg-zinc-950 z-20 border-b border-zinc-900">
        <div className="flex items-start justify-between">
          <div>
            <div className="text-[10px] tracking-[0.3em] text-sky-400 font-display font-semibold uppercase">{today}</div>
            <h1 className="font-display font-black text-3xl uppercase leading-none mt-1">{workout.name}</h1>
            <div className="text-[10px] tracking-wider text-zinc-500 font-display uppercase mt-1">
              Focus · {workout.focus.primary}
              {workout.focus.secondary && <span className="text-zinc-700"> · </span>}
              {workout.focus.secondary && <span>{workout.focus.secondary}</span>}
            </div>
          </div>
          <div className="text-right">
            <div className="flex items-center gap-1.5 justify-end">
              <Clock className="w-3 h-3 text-sky-400" />
              <span className="font-mono-stat text-xl font-bold text-white leading-none">{formatTimer(elapsed)}</span>
            </div>
            <div className="font-mono-stat text-[10px] text-zinc-500 mt-1 tracking-wider">{completedSets}/{totalSets} SETS</div>
          </div>
        </div>
        <div className="mt-3 h-1 bg-zinc-900 rounded-full overflow-hidden">
          <div className="h-full bg-sky-400 transition-all" style={{ width: `${totalSets > 0 ? (completedSets / totalSets) * 100 : 0}%` }}></div>
        </div>
      </div>

      {/* SECTIONS */}
      {renderQueue.map(({ section, exercises }) => (
        <SectionRender
          key={section.title}
          section={section}
          exercises={exercises}
          allExercises={workout.exercises}
          history={history}
          onUpdate={updateSet}
          onToggle={toggleDone}
          onAddSet={addSet}
          openNotes={openNotes}
          toggleNote={toggleNote}
        />
      ))}

      {/* ADD EXERCISE */}
      {!showAddSheet ? (
        <button onClick={() => setShowAddSheet(true)} className="w-full mt-4 p-4 border-2 border-dashed border-zinc-800 hover:border-sky-500 hover:bg-zinc-900 rounded-sm flex items-center justify-center gap-2 text-zinc-500 hover:text-sky-400 transition-colors">
          <Plus className="w-4 h-4" />
          <span className="font-display font-bold text-sm uppercase tracking-wider">Add Custom Exercise</span>
        </button>
      ) : (
        <div className="mt-4 bg-zinc-900 border border-zinc-800 rounded-sm slide-in">
          <div className="flex items-center justify-between p-4 border-b border-zinc-800">
            <span className="font-display font-bold text-sm uppercase tracking-wider">Add Custom Exercise</span>
            <button onClick={() => { setShowAddSheet(false); setSearch(''); }} className="text-zinc-500 hover:text-white">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="p-3 border-b border-zinc-800">
            <div className="flex items-center gap-2 px-3 py-2 bg-zinc-950 border border-zinc-800 rounded-sm">
              <Search className="w-4 h-4 text-zinc-500" />
              <input
                dir="auto"
                type="text"
                placeholder="Search exercises or muscles…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="flex-1 bg-transparent outline-none text-sm font-display text-white placeholder:text-zinc-600"
                autoFocus
              />
            </div>
          </div>
          <div className="max-h-64 overflow-y-auto">
            {availableExercises.map((e) => (
              <button key={e.name} onClick={() => addCustomExercise(e)} className="w-full flex items-center justify-between px-4 py-3 hover:bg-zinc-800 border-b border-zinc-800 last:border-b-0 text-left">
                <div>
                  <div className="font-display font-medium text-sm"><ExerciseName name={e.name} /></div>
                  <div className="text-[10px] tracking-wider text-zinc-500 font-display uppercase mt-0.5">{(e.muscleGroups || []).join(' · ')}</div>
                </div>
                <Plus className="w-4 h-4 text-sky-400" />
              </button>
            ))}
            {availableExercises.length === 0 && (
              <div className="p-6 text-center text-xs text-zinc-500 font-display uppercase tracking-wider">No matches</div>
            )}
          </div>
        </div>
      )}

      {/* FINISH/DISCARD */}
      <div className="mt-6 grid grid-cols-3 gap-2">
        <button onClick={onDiscard} className="col-span-1 py-4 bg-zinc-900 border border-zinc-800 hover:border-red-500 hover:text-red-400 transition-colors rounded-sm font-display font-bold text-sm uppercase tracking-wider">Discard</button>
        <button onClick={onFinish} className="col-span-2 py-4 bg-sky-400 hover:bg-sky-300 text-zinc-950 transition-colors rounded-sm font-display font-black text-sm uppercase tracking-[0.15em]">Finish Workout</button>
      </div>
    </div>
  );
}

function ExerciseName({ name }) {
  const persian = /[\u0600-\u06ff]/.test(name);
  return <bdi dir={persian ? 'rtl' : 'auto'} lang={persian ? 'fa' : undefined}>{name}</bdi>;
}

function createSessionExercise(ex) {
  return {
    ...ex,
    sets: Array.from({ length: ex.sets }, () => ({ w: ex.bodyweight ? '0' : '', r: '', done: false })),
  };
}

// Render a section: groups superset exercises into a single visual card
function SectionRender({ section, exercises, allExercises, history, onUpdate, onToggle, onAddSet, openNotes, toggleNote }) {
  const isSuperset = !!section.supersetGroup;

  return (
    <div className="mt-6">
      <div className="flex items-baseline justify-between mb-2 px-1">
        <div className="flex items-center gap-2">
          {isSuperset && <Link2 className="w-3 h-3 text-sky-400" />}
          <h3 className="font-display font-bold text-[11px] tracking-[0.2em] uppercase text-sky-400">{section.title}</h3>
        </div>
        {isSuperset && <span className="text-[9px] tracking-wider text-zinc-600 font-display uppercase">{exercises.length} paired</span>}
      </div>

      {isSuperset && section.supersetInstructions && (
        <div className="mb-2 px-3 py-2 bg-sky-500/5 border border-sky-500/30 rounded-sm">
          <p className="text-[11px] text-sky-300 font-display leading-snug italic">{section.supersetInstructions}</p>
        </div>
      )}

      <div className={isSuperset ? 'border-l-2 border-sky-500/40 pl-2 space-y-2' : 'space-y-3'}>
        {exercises.map((ex) => {
          const idx = allExercises.findIndex((e) => e.id === ex.id);
          return (
            <ExerciseBlock
              key={ex.id}
              ex={ex}
              idx={idx}
              isSupersetItem={isSuperset}
              history={history}
              onUpdate={onUpdate}
              onToggle={onToggle}
              onAddSet={() => onAddSet(idx)}
              notesOpen={!!openNotes[ex.id]}
              onToggleNotes={() => toggleNote(ex.id)}
            />
          );
        })}
      </div>
    </div>
  );
}

function ExerciseBlock({ ex, idx, isSupersetItem, history, onUpdate, onToggle, onAddSet, notesOpen, onToggleNotes }) {
  const records = useMemo(() => getSetPRs(history, ex.name), [history, ex.name]);

  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-sm">
      <div className="px-4 py-3 border-b border-zinc-800">
        <div className="flex items-baseline justify-between gap-2">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              {isSupersetItem && ex.supersetPosition && (
                <span className="font-display font-black text-[10px] uppercase tracking-wider text-sky-400 bg-sky-500/10 px-1.5 py-0.5 rounded-sm border border-sky-500/30">
                  {ex.supersetPosition}
                </span>
              )}
              <span className="font-display font-bold text-base min-w-0 uppercase tracking-wide break-words"><ExerciseName name={ex.name} /></span>
              {ex.custom && <span className="text-[9px] tracking-wider text-amber-400 font-display font-bold uppercase border border-amber-400/40 px-1.5 py-0.5 rounded-sm">Custom</span>}
              {ex.alternatives && (
                <span className="text-[9px] tracking-wider text-zinc-500 font-display uppercase">+ alternatives</span>
              )}
            </div>
            <div className="flex items-center gap-2 mt-1 flex-wrap">
              <span className="text-[10px] tracking-wider text-zinc-500 font-display uppercase">{(ex.muscleGroups || []).join(' · ')}</span>
              <span className="text-zinc-700">·</span>
              <span className="text-xs text-sky-300 font-semibold">
                {ex.reps === 'تا حد توان' ? <bdi lang="fa" dir="rtl">{ex.reps}</bdi> : <>{ex.reps} reps</>}
              </span>
              {ex.rest && <span className="text-[10px] text-zinc-400 uppercase">Rest {ex.rest}</span>}
            </div>
          </div>
        </div>
        {ex.purpose && (
          <div className="mt-2 text-[11px] text-zinc-400 font-display italic leading-snug">→ {ex.purpose}</div>
        )}
        {(ex.executionNotes && ex.executionNotes.length > 0) || ex.failureRule || ex.addWeightWhen || ex.alternatives ? (
          <button onClick={onToggleNotes} className="mt-2 flex items-center gap-1 text-[10px] font-display font-bold uppercase tracking-wider text-zinc-500 hover:text-sky-400">
            <ChevronDown className={`w-3 h-3 transition-transform ${notesOpen ? 'rotate-180' : ''}`} />
            <span>{notesOpen ? 'Hide' : 'Show'} Notes</span>
          </button>
        ) : null}
        {notesOpen && (
          <div className="mt-3 space-y-3 slide-in">
            {ex.alternatives && (
              <div>
                <div className="text-[9px] tracking-[0.2em] font-display font-bold uppercase text-sky-400 mb-1">Alternatives</div>
                <p className="text-[11px] text-zinc-400 font-display leading-snug">{ex.alternatives}</p>
              </div>
            )}
            {ex.executionNotes && ex.executionNotes.length > 0 && (
              <div>
                <div className="text-[9px] tracking-[0.2em] font-display font-bold uppercase text-sky-400 mb-1">Execution</div>
                <ul className="space-y-1">
                  {ex.executionNotes.map((n, i) => (
                    <li key={i} className="flex gap-2 text-[11px] text-zinc-400 font-display leading-snug">
                      <span className="text-zinc-600 flex-shrink-0">·</span><span>{n}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {ex.setTargets && ex.setTargets.length > 0 && (
              <div>
                <div className="text-[9px] tracking-[0.2em] font-display font-bold uppercase text-sky-400 mb-1">Per-Set Targets</div>
                <div className="flex flex-wrap gap-1.5">
                  {ex.setTargets.map((t, i) => (
                    <span key={i} className="text-[10px] text-zinc-300 font-mono-stat bg-zinc-950 border border-zinc-800 px-2 py-0.5 rounded-sm">
                      Set {i + 1}: {t}
                    </span>
                  ))}
                </div>
              </div>
            )}
            {ex.failureRule && (
              <div>
                <div className="text-[9px] tracking-[0.2em] font-display font-bold uppercase text-sky-400 mb-1">Failure Rule</div>
                <p className="text-[11px] text-zinc-400 font-display leading-snug">{ex.failureRule}</p>
              </div>
            )}
            {ex.addWeightWhen && (
              <div>
                <div className="text-[9px] tracking-[0.2em] font-display font-bold uppercase text-sky-400 mb-1">Add Weight When</div>
                <p className="text-[11px] text-zinc-400 font-display leading-snug">{ex.addWeightWhen}</p>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="p-3">
        <div className="grid grid-cols-12 gap-2 items-center px-2 pb-2 border-b border-zinc-800">
          <div className="col-span-1 text-[9px] tracking-wider text-zinc-500 font-display font-bold uppercase">Set</div>
          <div className="col-span-4 text-[9px] tracking-wider text-zinc-500 font-display font-bold uppercase">PR</div>
          <div className="col-span-3 text-[9px] tracking-wider text-zinc-500 font-display font-bold uppercase">Weight</div>
          <div className="col-span-2 text-[9px] tracking-wider text-zinc-500 font-display font-bold uppercase">Reps</div>
          <div className="col-span-2"></div>
        </div>
        {ex.sets.map((s, setIdx) => {
          const lift = completedLift(s);
          const saved = records[setIdx];
          const record = lift && beatsPR(lift, saved) ? lift : saved;
          const target = ex.setTargets?.[setIdx];
          return (
            <div
              key={setIdx}
              className={`grid grid-cols-12 gap-2 items-center px-2 py-2 border-b border-zinc-800 last:border-b-0 transition-colors ${s.done ? 'bg-sky-500/10' : ''}`}
            >
              <div className="col-span-1">
                <span className={`font-mono-stat text-sm font-bold ${s.done ? 'text-sky-400' : 'text-zinc-400'}`}>{setIdx + 1}</span>
              </div>
              <div className="col-span-4 font-mono-stat text-xs text-sky-300" aria-live="polite">
                {record ? `${record.w} × ${record.r}` : '—'}
              </div>
              <div className="col-span-3">
                <input
                aria-label={`${ex.name} set ${setIdx + 1} weight`}
                  type="number"
                  step="0.5"
                  inputMode="decimal"
                  value={s.w}
                  onChange={(e) => onUpdate(idx, setIdx, 'w', e.target.value)}
                  placeholder="0"
                  className={`w-full px-2 py-1.5 bg-zinc-950 border rounded-sm text-sm font-mono-stat text-white outline-none focus:border-sky-500 ${s.done ? 'border-sky-500/50' : 'border-zinc-800'}`}
                />
              </div>
              <div className="col-span-2">
                <input
                aria-label={`${ex.name} set ${setIdx + 1} reps`}
                  type="number"
                  inputMode="numeric"
                  value={s.r}
                  onChange={(e) => onUpdate(idx, setIdx, 'r', e.target.value)}
                placeholder={String(target === 'تا حد توان' ? '–' : target ?? '0')}
                  className={`w-full px-2 py-1.5 bg-zinc-950 border rounded-sm text-sm font-mono-stat text-white outline-none focus:border-sky-500 ${s.done ? 'border-sky-500/50' : 'border-zinc-800'}`}
                />
              </div>
              <div className="col-span-2 flex justify-end">
                <button
                aria-label={`${ex.name} set ${setIdx + 1} complete`} aria-pressed={s.done}
                  onClick={() => onToggle(idx, setIdx)}
                  disabled={!s.w || !s.r}
                  className={`w-9 h-9 flex items-center justify-center border rounded-sm transition-all ${
                    s.done
                      ? 'bg-sky-400 border-sky-400 text-zinc-950'
                      : s.w && s.r
                      ? 'bg-zinc-900 border-zinc-700 hover:border-sky-500 hover:text-sky-400 text-zinc-500'
                      : 'bg-zinc-950 border-zinc-900 text-zinc-800 cursor-not-allowed'
                  }`}
                >
                  <Check className="w-4 h-4" strokeWidth={3} />
                </button>
              </div>
            </div>
          );
        })}
        <button onClick={onAddSet} className="w-full mt-2 py-2 text-[10px] tracking-[0.15em] text-zinc-500 hover:text-sky-400 font-display font-bold uppercase border border-dashed border-zinc-800 hover:border-sky-500 rounded-sm transition-colors">
          + Add Set
        </button>
      </div>
    </div>
  );
}

function NoActiveWorkout({ onSelect, currentRotationId, onSkipRest }) {
  const isRest = currentRotationId === 'rest';
  return (
    <div className="px-5 pt-8 pb-4">
      <div className="text-[10px] tracking-[0.3em] text-zinc-500 font-display font-semibold uppercase">Workout</div>
      <h1 className="font-display font-black text-4xl uppercase leading-none mt-1">Pick A Day</h1>
      {isRest && (
        <div className="mt-4 p-4 bg-zinc-900 border border-zinc-800 rounded-sm">
          <div className="flex items-center gap-2">
            <Moon className="w-4 h-4 text-zinc-500" />
            <span className="font-display font-bold text-xs uppercase tracking-wider text-zinc-300">Rotation says: Rest Day</span>
          </div>
          <p className="text-xs text-zinc-400 mt-2">Finish your rest day when you’re ready for the next workout.</p>
          <button onClick={onSkipRest} className="mt-3 px-3 py-2 bg-zinc-950 border border-zinc-800 hover:border-sky-500 hover:text-sky-400 text-zinc-400 transition-colors rounded-sm font-display font-bold text-[10px] uppercase tracking-[0.15em]">
            Finish Rest →
          </button>
        </div>
      )}
      <div className="mt-6 space-y-2">
        {WORKOUT_IDS.map((wid) => {
          const w = PROGRAM[wid];
          const isCurrent = wid === currentRotationId;
          return (
            <button
              key={wid}
              onClick={() => onSelect(wid)}
              className={`w-full group flex items-center gap-4 p-4 border transition-all rounded-sm text-left ${
                isCurrent ? 'bg-sky-500/10 border-sky-500' : 'bg-zinc-900 border-zinc-800 hover:border-sky-500'
              }`}
            >
              <div className={`flex-shrink-0 w-12 h-12 border flex items-center justify-center rounded-sm transition-colors ${
                isCurrent ? 'bg-sky-400 border-sky-400 text-zinc-950' : 'bg-zinc-950 border-zinc-800 text-zinc-400 group-hover:border-sky-500'
              }`}>
                <Dumbbell className="w-5 h-5" />
              </div>
              <div className="flex-1">
                <div className="font-display font-bold text-lg uppercase tracking-wide">{w.name}</div>
                <div className="font-display text-xs text-zinc-500 uppercase tracking-wider">Focus · {[w.focus.primary, w.focus.secondary].filter(Boolean).join(' · ')}</div>
              </div>
              <ChevronRight className="w-5 h-5 text-zinc-600 group-hover:text-sky-400" />
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ============================================================================
// HISTORY
// ============================================================================
function HistoryScreen({ history }) {
  const [filter, setFilter] = useState('all');
  const labels = new Map(WORKOUT_IDS.map(id => [id, PROGRAM[id].name]));
  for (const session of history) {
    if (session.workoutId && !labels.has(session.workoutId)) labels.set(session.workoutId, session.name);
  }
  const sorted = [...history].reverse().sort((a, b) => new Date(b.date) - new Date(a.date));
  const filtered = filter === 'all' ? sorted : sorted.filter((w) => w.workoutId === filter);

  return (
    <div className="px-5 pt-8 pb-4">
      <div className="text-[10px] tracking-[0.3em] text-zinc-500 font-display font-semibold uppercase">Log</div>
      <h1 className="font-display font-black text-4xl uppercase leading-none mt-1">History</h1>
      <p className="text-xs tracking-wider text-zinc-500 font-display uppercase mt-2">{filtered.length} {filtered.length === 1 ? 'session' : 'sessions'}{filter !== 'all' ? ` · ${labels.get(filter)}` : ''}</p>

      {sorted.length > 0 && (
        <div className="mt-4 flex items-center gap-1.5 overflow-x-auto pb-1">
          <Filter className="w-3 h-3 text-zinc-600 flex-shrink-0" />
          <button onClick={() => setFilter('all')} className={`flex-shrink-0 px-3 py-1.5 border rounded-sm font-display font-bold text-[10px] uppercase tracking-wider transition-colors ${filter === 'all' ? 'bg-sky-400 border-sky-400 text-zinc-950' : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:border-sky-500'}`}>All</button>
          {[...labels.keys()].map((wid) => (
            <button key={wid} onClick={() => setFilter(wid)} className={`flex-shrink-0 px-3 py-1.5 border rounded-sm font-display font-bold text-[10px] uppercase tracking-wider transition-colors ${filter === wid ? 'bg-sky-400 border-sky-400 text-zinc-950' : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:border-sky-500'}`}>
              {labels.get(wid)}
            </button>
          ))}
        </div>
      )}

      {filtered.length === 0 ? (
        <div className="mt-8 p-8 bg-zinc-900 border border-dashed border-zinc-800 rounded-sm text-center">
          <History className="w-8 h-8 text-zinc-700 mx-auto" />
          <div className="font-display font-bold text-base uppercase tracking-wider text-zinc-400 mt-4">{sorted.length === 0 ? 'No History Yet' : 'No Sessions Match'}</div>
          <div className="text-xs text-zinc-500 font-display mt-2 leading-relaxed max-w-xs mx-auto">{sorted.length === 0 ? 'Your logged workouts will appear here. Track every set — that\u2019s non-negotiable.' : 'Try a different filter.'}</div>
        </div>
      ) : (
        <div className="mt-4 space-y-3">
          {filtered.map((wk) => {
            const totalSets = wk.exercises.reduce((sum, e) => sum + e.sets.length, 0);
            const hasPR = wk.exercises.some((e) => e.pr);
            const muscleGroupSet = new Set();
            wk.exercises.forEach((e) => (e.muscleGroups || []).forEach((m) => muscleGroupSet.add(m)));
            const muscleGroups = Array.from(muscleGroupSet);
            const supersetGroups = new Set(wk.exercises.map((e) => e.supersetGroup).filter(Boolean));
            return (
              <div key={wk.id} className="p-4 bg-zinc-900 border border-zinc-800 rounded-sm">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-display font-bold text-lg uppercase tracking-wide">{wk.name}</span>
                      {hasPR && (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 bg-sky-400 text-zinc-950 rounded-sm">
                          <Trophy className="w-3 h-3" strokeWidth={2.5} />
                          <span className="font-display font-black text-[9px] tracking-wider uppercase">PR</span>
                        </span>
                      )}
                      {supersetGroups.size > 0 && (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 bg-zinc-950 border border-sky-500/40 rounded-sm">
                          <Link2 className="w-2.5 h-2.5 text-sky-400" />
                          <span className="font-display font-bold text-[9px] tracking-wider uppercase text-sky-400">{supersetGroups.size} Superset{supersetGroups.size > 1 ? 's' : ''}</span>
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-3 mt-1 text-[10px] tracking-wider text-zinc-500 font-display uppercase">
                      <div className="flex items-center gap-1"><Calendar className="w-3 h-3" />{formatDate(wk.date)}</div>
                      <div className="flex items-center gap-1"><Clock className="w-3 h-3" />{wk.duration}m</div>
                      <div className="font-mono-stat">{totalSets} SETS</div>
                    </div>
                  </div>
                </div>
                {muscleGroups.length > 0 && (
                  <div className="mt-2 text-[10px] tracking-wider text-sky-400 font-display uppercase">{muscleGroups.join(' · ')}</div>
                )}
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {wk.exercises.map((ex, i) => (
                    <span
                      key={i}
                      className={`inline-flex items-center gap-1 px-2 py-1 text-[10px] tracking-wide font-display font-medium uppercase rounded-sm ${
                        ex.pr ? 'bg-sky-400 text-zinc-950 font-bold' : 'bg-zinc-950 border border-zinc-800 text-zinc-400'
                      }`}
                    >
                      {ex.pr && <Trophy className="w-2.5 h-2.5" strokeWidth={3} />}
                      {ex.supersetGroup && <Link2 className="w-2.5 h-2.5 text-sky-400" />}
                      <ExerciseName name={ex.name} />
                    </span>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ============================================================================
// PROGRESS
// ============================================================================
const MUSCLE_GROUP_ORDER = [
  'Chest', 'Back', 'Shoulders', 'Rear Delts', 'Triceps', 'Biceps',
  'Quads', 'Hamstrings', 'Adductors', 'Abductors/Outer Glutes',
  'Calves', 'Forearms/Brachialis', 'Neck', 'Abs',
];

function ProgressScreen({ history }) {
  const volume = getWeeklyVolumeByMuscle(history, 7);
  const programVolume = getProgramWeeklyVolume();
  const maxVol = Math.max(...volume.map(([, v]) => v), ...programVolume.map(([, v]) => v), 1);

  // Keep logged exercises visible even after their program is retired.
  const allProgramExercises = WORKOUT_IDS.flatMap((wid) => getAllExercises(PROGRAM[wid]));
  const pastExercises = history.flatMap(session => session.exercises || []);
  const seenNames = new Set();
  const uniqueProgramExercises = [...allProgramExercises, ...pastExercises].filter((e) => {
    if (seenNames.has(e.name)) return false;
    seenNames.add(e.name);
    return true;
  });

  const prs = getPRs(history);

  // Group exercises by primary muscle group
  const byMuscleGroup = {};
  uniqueProgramExercises.forEach((ex) => {
    const primary = (ex.muscleGroups && ex.muscleGroups[0]) || 'Other';
    if (!byMuscleGroup[primary]) byMuscleGroup[primary] = [];
    byMuscleGroup[primary].push(ex);
  });

  const orderedGroups = MUSCLE_GROUP_ORDER.filter((g) => byMuscleGroup[g]);
  Object.keys(byMuscleGroup).forEach((g) => { if (!orderedGroups.includes(g)) orderedGroups.push(g); });

  if (history.length === 0) {
    return (
      <div className="px-5 pt-8 pb-4">
        <div className="text-[10px] tracking-[0.3em] text-zinc-500 font-display font-semibold uppercase">Analytics</div>
        <h1 className="font-display font-black text-4xl uppercase leading-none mt-1">Progress</h1>

        {/* Show program volume preview even with no history */}
        <div className="mt-6 p-5 bg-zinc-900 border border-zinc-800 rounded-sm">
          <div className="flex items-baseline justify-between mb-1">
            <span className="font-display font-bold text-base uppercase tracking-wide">Program Volume</span>
            <span className="text-[10px] tracking-wider text-zinc-500 font-display uppercase">Per rotation</span>
          </div>
          <div className="text-[10px] tracking-wider text-sky-400 font-display uppercase font-semibold">Direct Sets / Muscle Group</div>
          <div className="mt-5 space-y-3">
            {programVolume.map(([group, sets]) => (
              <div key={group}>
                <div className="flex items-baseline justify-between mb-1">
                  <span className="font-display font-medium text-xs uppercase tracking-wider text-zinc-300">{group}</span>
                  <span className="font-mono-stat text-xs text-zinc-400">{sets}</span>
                </div>
                <div className="h-2 bg-zinc-950 rounded-sm overflow-hidden">
                  <div className="h-full bg-gradient-to-r from-sky-500 to-sky-400" style={{ width: `${(sets / maxVol) * 100}%` }}></div>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="mt-6 p-8 bg-zinc-900 border border-dashed border-zinc-800 rounded-sm text-center">
          <TrendingUp className="w-8 h-8 text-zinc-700 mx-auto" />
          <div className="font-display font-bold text-base uppercase tracking-wider text-zinc-400 mt-4">No Workout Data Yet</div>
          <div className="text-xs text-zinc-500 font-display mt-2 leading-relaxed max-w-xs mx-auto">Per-exercise PRs and trends will appear once you log a few sessions.</div>
        </div>
      </div>
    );
  }

  return (
    <div className="px-5 pt-8 pb-4">
      <div className="text-[10px] tracking-[0.3em] text-zinc-500 font-display font-semibold uppercase">Analytics</div>
      <h1 className="font-display font-black text-4xl uppercase leading-none mt-1">Progress</h1>

      {/* WEEKLY VOLUME (last 7 days, actual completed) */}
      <div className="mt-6 p-5 bg-zinc-900 border border-zinc-800 rounded-sm">
        <div className="flex items-baseline justify-between mb-1">
          <span className="font-display font-bold text-base uppercase tracking-wide">Weekly Volume</span>
          <span className="text-[10px] tracking-wider text-zinc-500 font-display uppercase">Last 7 days</span>
        </div>
        <div className="text-[10px] tracking-wider text-sky-400 font-display uppercase font-semibold">Completed Sets / Muscle Group</div>
        <div className="mt-5 space-y-3">
          {volume.length > 0 ? volume.map(([group, sets]) => (
            <div key={group}>
              <div className="flex items-baseline justify-between mb-1">
                <span className="font-display font-medium text-xs uppercase tracking-wider text-zinc-300">{group}</span>
                <span className="font-mono-stat text-xs text-zinc-400">{sets}</span>
              </div>
              <div className="h-2 bg-zinc-950 rounded-sm overflow-hidden">
                <div className="h-full bg-gradient-to-r from-sky-500 to-sky-400" style={{ width: `${(sets / maxVol) * 100}%` }}></div>
              </div>
            </div>
          )) : (
            <div className="text-center text-xs text-zinc-500 font-display uppercase tracking-wider py-4">No volume tracked this week</div>
          )}
        </div>
      </div>

      {/* PROGRAM TARGET VOLUME */}
      <div className="mt-3 p-5 bg-zinc-900 border border-zinc-800 rounded-sm">
        <div className="flex items-baseline justify-between mb-1">
          <span className="font-display font-bold text-base uppercase tracking-wide">Program Target</span>
          <span className="text-[10px] tracking-wider text-zinc-500 font-display uppercase">Per rotation</span>
        </div>
        <div className="text-[10px] tracking-wider text-sky-400 font-display uppercase font-semibold">Planned Direct Sets</div>
        <div className="mt-5 space-y-3">
          {programVolume.map(([group, sets]) => (
            <div key={group}>
              <div className="flex items-baseline justify-between mb-1">
                <span className="font-display font-medium text-xs uppercase tracking-wider text-zinc-300">{group}</span>
                <span className="font-mono-stat text-xs text-zinc-400">{sets}</span>
              </div>
              <div className="h-2 bg-zinc-950 rounded-sm overflow-hidden">
                <div className="h-full bg-zinc-700" style={{ width: `${(sets / maxVol) * 100}%` }}></div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* PER-MUSCLE-GROUP CARDS */}
      <div className="mt-8">
        <div className="text-[10px] tracking-[0.3em] text-zinc-500 font-display font-semibold uppercase">Trends</div>
        <h2 className="font-display font-bold text-2xl uppercase leading-none mt-0.5">By Muscle Group</h2>
      </div>

      {orderedGroups.map((group) => {
        const exercises = byMuscleGroup[group];
        return (
          <div key={group} className="mt-5">
            <h3 className="font-display font-bold text-[11px] tracking-[0.2em] uppercase text-sky-400 mb-2 px-1">{group}</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {exercises.map((ex) => {
                const trend = getExerciseTrend(history, ex.name);
                const pr = prs[ex.name];
                return <ExerciseProgressCard key={ex.name} exercise={ex} trend={trend} pr={pr} />;
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function ExerciseProgressCard({ exercise, trend, pr }) {
  const hasData = trend.length > 0;
  const W = 200;
  const H = 36;

  let pathD = '', areaD = '', points = [];
  if (hasData && trend.length > 0) {
    const weights = trend.map((p) => p.w);
    const min = Math.min(...weights);
    const max = Math.max(...weights);
    const range = max - min || 1;
    points = trend.map((p, i) => {
      const x = trend.length === 1 ? W / 2 : (i / (trend.length - 1)) * W;
      const y = H - ((p.w - min) / range) * (H - 6) - 3;
      return [x, y];
    });
    pathD = points.map(([x, y], i) => (i === 0 ? `M ${x} ${y}` : `L ${x} ${y}`)).join(' ');
    areaD = `${pathD} L ${W} ${H} L 0 ${H} Z`;
  }

  const lastPerformed = trend.length > 0 ? trend[trend.length - 1].date : null;
  const bestWeight = pr ? pr.w : (trend.length > 0 ? Math.max(...trend.map((p) => p.w)) : null);
  const bestReps = pr ? pr.r : null;

  return (
    <div className="p-3 bg-zinc-900 border border-zinc-800 rounded-sm">
      <div className="font-display font-bold text-[12px] uppercase tracking-wide break-words"><ExerciseName name={exercise.name} /></div>
      <div className="flex items-baseline justify-between mt-2">
        <div>
          <div className="text-[9px] tracking-wider text-zinc-500 font-display uppercase">PR</div>
          <div className="flex items-baseline gap-1 mt-0.5">
            <span className="font-mono-stat text-xl font-bold text-sky-400 leading-none">{bestWeight !== null ? bestWeight : '—'}</span>
            {bestWeight !== null && <span className="text-[9px] text-zinc-500 font-display uppercase">kg{bestReps ? ` × ${bestReps}` : ''}</span>}
          </div>
        </div>
        <div className="text-right">
          <div className="text-[9px] tracking-wider text-zinc-500 font-display uppercase">Last</div>
          <div className="font-mono-stat text-[10px] text-zinc-400 mt-0.5">{lastPerformed ? formatDate(lastPerformed) : '—'}</div>
        </div>
      </div>
      {hasData ? (
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-9 mt-2" preserveAspectRatio="none">
          <defs>
            <linearGradient id={`grd-${exercise.name.replace(/\W/g, '-')}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.4" />
              <stop offset="100%" stopColor="#38bdf8" stopOpacity="0" />
            </linearGradient>
          </defs>
          <path d={areaD} fill={`url(#grd-${exercise.name.replace(/\W/g, '-')})`} />
          <path d={pathD} fill="none" stroke="#38bdf8" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
          {points.map(([x, y], i) => (
            <circle key={i} cx={x} cy={y} r={i === points.length - 1 ? 2.5 : 1.2} fill="#38bdf8" />
          ))}
        </svg>
      ) : (
        <div className="mt-2 h-9 flex items-center justify-center border border-dashed border-zinc-800 rounded-sm">
          <span className="text-[9px] tracking-wider text-zinc-700 font-display uppercase">No data yet</span>
        </div>
      )}
    </div>
  );
}

// ============================================================================
// BOTTOM NAV
// ============================================================================
function BottomNav({ tab, setTab, hasActive }) {
  const tabs = [
    { id: 'dashboard', label: 'Home', icon: Home },
    { id: 'workout', label: 'Train', icon: Dumbbell },
    { id: 'history', label: 'Log', icon: History },
    { id: 'progress', label: 'Stats', icon: TrendingUp },
  ];
  return (
    <div className="fixed bottom-0 left-0 right-0 bg-zinc-950 border-t border-zinc-900 z-50">
      <div className="grid grid-cols-4 max-w-2xl mx-auto">
        {tabs.map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          const showDot = t.id === 'workout' && hasActive;
          return (
            <button key={t.id} onClick={() => setTab(t.id)} className={`relative py-3 flex flex-col items-center gap-1 transition-colors ${active ? 'text-sky-400' : 'text-zinc-600 hover:text-zinc-400'}`}>
              <div className="relative">
                <Icon className="w-5 h-5" strokeWidth={active ? 2.5 : 2} />
                {showDot && <span className="absolute -top-0.5 -right-1 w-1.5 h-1.5 bg-sky-400 rounded-full pulse-dot"></span>}
              </div>
              <span className="font-display font-bold text-[9px] tracking-[0.2em] uppercase">{t.label}</span>
              {active && <span className="absolute top-0 left-1/2 -translate-x-1/2 w-8 h-0.5 bg-sky-400"></span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
