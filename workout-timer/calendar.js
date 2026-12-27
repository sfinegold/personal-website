// The Calendar tab: logged workouts by month and as a list.
// Uses WorkoutStore, DB_KEY, getWorkoutLog and escapeHtml from index.html.
const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const DAYS = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];

const RECENT_ROWS = 10;
let showAll = false;
let viewYear = new Date().getFullYear();
let viewMonth = new Date().getMonth();

function deleteEntry(id) {
  if (!confirm('Delete this workout?')) return;
  const log = getWorkoutLog().filter(e => e.id !== id);
  WorkoutStore.setItem(DB_KEY, JSON.stringify(log));
  renderCalendarView();
}

function formatDuration(seconds) {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  if (m === 0) return `${s}s`;
  return s > 0 ? `${m}m ${s}s` : `${m}m`;
}

function formatDay(iso) {
  const d = new Date(iso);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: sameYear ? undefined : 'numeric' });
}

function workoutName(entry, work) {
  return entry.name || (work[0]?.name || 'Workout') + (work.length > 1 ? ` +${work.length - 1}` : '');
}

// Get Monday-based ISO week key: "YYYY-WW"
function getWeekKey(date) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  // Adjust to Monday as start of week (ISO)
  const day = d.getDay() || 7; // Sunday = 7
  d.setDate(d.getDate() + 4 - day); // Thursday of the week
  const yearStart = new Date(d.getFullYear(), 0, 1);
  const weekNum = Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
  return `${d.getFullYear()}-${weekNum.toString().padStart(2, '0')}`;
}

// Get the Monday-based week key offset by N weeks from now
function getWeekKeyOffset(weeksAgo) {
  const d = new Date();
  d.setDate(d.getDate() - weeksAgo * 7);
  return getWeekKey(d);
}

function calcStreak(log) {
  if (log.length === 0) return 0;

  // Count completed workouts per week
  const weekCounts = {};
  log.filter(e => e.completed).forEach(e => {
    const wk = getWeekKey(new Date(e.date));
    weekCounts[wk] = (weekCounts[wk] || 0) + 1;
  });

  // A qualifying week has 2+ completed workouts
  const thisWeek = getWeekKeyOffset(0);
  const lastWeek = getWeekKeyOffset(1);

  // Streak must include this week or last week
  const startOffset = (weekCounts[thisWeek] || 0) >= 2 ? 0
    : (weekCounts[lastWeek] || 0) >= 2 ? 1
    : -1;

  if (startOffset === -1) return 0;

  let streak = 0;
  for (let i = startOffset; ; i++) {
    const wk = getWeekKeyOffset(i);
    if ((weekCounts[wk] || 0) >= 2) streak++;
    else break;
  }
  return streak;
}

function renderCalendar(log) {
  const cal = document.getElementById('calendar-days');
  document.getElementById('month-label').textContent = `${MONTHS[viewMonth]} ${viewYear}`;

  const firstDay = new Date(viewYear, viewMonth, 1).getDay();
  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
  const today = new Date();

  // Build set of workout days for this month
  const workoutDays = {};
  log.forEach(entry => {
    const d = new Date(entry.date);
    if (d.getMonth() === viewMonth && d.getFullYear() === viewYear) {
      const day = d.getDate();
      if (!workoutDays[day]) workoutDays[day] = { complete: false, partial: false };
      if (entry.completed) workoutDays[day].complete = true;
      else workoutDays[day].partial = true;
    }
  });

  let html = DAYS.map(d => `<div class="cal-header">${d}</div>`).join('');

  // Empty cells before first day
  for (let i = 0; i < firstDay; i++) {
    html += '<div class="cal-day empty"></div>';
  }

  for (let day = 1; day <= daysInMonth; day++) {
    const isToday = viewYear === today.getFullYear() && viewMonth === today.getMonth() && day === today.getDate();
    const isFuture = new Date(viewYear, viewMonth, day) > today;
    const workout = workoutDays[day];

    let cls = 'cal-day';
    if (isToday) cls += ' today';
    if (isFuture) cls += ' future';
    if (workout?.complete) cls += ' has-workout';
    else if (workout?.partial) cls += ' has-workout partial';

    html += `<div class="${cls}">${day}</div>`;
  }

  cal.innerHTML = html;
}

function renderLog(log) {
  const list = document.getElementById('log-list');
  const sorted = [...log].sort((a, b) => new Date(b.date) - new Date(a.date));

  if (sorted.length === 0) {
    list.innerHTML = `
      <div class="empty-state">
        <p>No workouts logged yet.</p>
      </div>`;
    return;
  }

  // A sync draws the list again, so keep open rows open.
  const open = new Set([...list.querySelectorAll('details[open]')].map(row => row.dataset.id));
  const shown = showAll ? sorted : sorted.slice(0, RECENT_ROWS);
  list.innerHTML = shown.map(entry => {
    const work = (entry.exercises || []).filter(ex => ex.kind !== 'rest');
    const time = new Date(entry.date).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    return `
    <details class="log-entry" data-id="${entry.id}" ${open.has(String(entry.id)) ? 'open' : ''}>
      <summary>
        <span class="log-date">${formatDay(entry.date)}</span>
        <span class="log-name">${escapeHtml(workoutName(entry, work))}</span>
        <span class="log-time">${entry.completed ? Math.max(1, Math.round(entry.totalDuration / 60)) + 'm' : 'Stopped'}</span>
      </summary>
      <div class="log-details">
        <div>${time} · ${formatDuration(entry.totalDuration)}</div>
        <ul>${work.map(ex => `<li><span>${escapeHtml(ex.name || 'Exercise')}</span><span>${ex.sets} × ${ex.work} s</span></li>`).join('')}</ul>
        <button class="delete-btn" onclick="deleteEntry(${entry.id})">Delete</button>
      </div>
    </details>`;
  }).join('') + (shown.length < sorted.length ? `<button class="show-all" onclick="showAll = true; renderCalendarView()">Show all ${sorted.length}</button>` : '');
}

function renderStats(log) {
  document.getElementById('total-count').textContent = log.filter(e => e.completed).length;
  const thisMonth = log.filter(e => {
    const d = new Date(e.date);
    const now = new Date();
    return e.completed && d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
  }).length;
  document.getElementById('this-month').textContent = thisMonth;
  document.getElementById('streak').textContent = calcStreak(log);
}

function prevMonth() {
  viewMonth--;
  if (viewMonth < 0) { viewMonth = 11; viewYear--; }
  renderCalendarView();
}

function nextMonth() {
  viewMonth++;
  if (viewMonth > 11) { viewMonth = 0; viewYear++; }
  renderCalendarView();
}

function renderCalendarView() {
  const log = getWorkoutLog();
  renderStats(log);
  renderCalendar(log);
  renderLog(log);
}

window.addEventListener('workout-data-changed', renderCalendarView);
