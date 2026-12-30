// F1 returns to the selected Chinese lesson once, including in non-Chinese UIs.
// Keep this separate from saved quiz progress and scoped to the live app window.
const practice = new WeakMap();

export function startPractice(state, lesson, labRoute, library) {
  practice.set(state, lesson.id);
  if (labRoute) return '#/' + labRoute;
  if (lesson.audioTab && library) {
    library.prefs.tab = lesson.audioTab;
    library.browse('audio');
  } else if (lesson.route.startsWith('music?')) {
    library?.browse('midi');
  }
  if (lesson.id === 'library') state.sidebarOpen = true;
  if (lesson.id === 'library' || lesson.id === 'play') state.playerbarOpen = true;
  if (lesson.id === 'appearance') state.ui.appearanceOpen = true;
  if (lesson.id === 'update') {
    state.ui.settingsTab = 'update';
    state.ui.settingsOpen = true;
  }
  return '#/' + lesson.route;
}

export function hasPractice(state, lessonId) {
  return lessonId === undefined ? practice.has(state) : practice.get(state) === lessonId;
}

export function takePractice(state) {
  const id = practice.get(state);
  practice.delete(state);
  return id;
}
