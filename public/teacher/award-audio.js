// Only the teacher plays the full ceremony. Keep a single media element across slides.
(function (root) {
  'use strict';
  const button = document.getElementById('awardsMusic');
  const volume = document.getElementById('awardsVolume');
  if (!button || !volume) return;
  const track = new Audio();
  let opened = false, wanted = true, current = '', generation = 0;
  function display(label) {
    button.textContent = label || (track.paused ? '播放頒獎樂' : '暫停頒獎樂');
    button.setAttribute('aria-pressed', String(!track.paused));
  }
  function pause() { generation++; track.pause(); display(); }
  function start() {
    if (!opened || document.hidden || !wanted || !current) return;
    const token = ++generation;
    track.volume = Number(volume.value) / 100;
    if (track.ended) track.currentTime = 0;
    display('載入頒獎樂');
    track.play().then(() => {
      if (token === generation) display();
    }).catch(() => { if (token === generation) display('點按播放頒獎樂'); });
  }
  button.addEventListener('click', () => {
    wanted = track.paused;
    if (wanted) start(); else pause();
  });
  volume.addEventListener('input', () => { track.volume = Number(volume.value) / 100; });
  track.addEventListener('ended', () => display('重播頒獎樂'));
  document.addEventListener('visibilitychange', () => {
    if (!opened) return;
    if (document.hidden) pause(); else if (!track.ended) start();
  });
  root.NAAwardAudio = {
    begin() {
      pause(); opened = true; current = ''; wanted = true;
      volume.value = String(root.NABackgroundMusic?.state().volume ?? 25);
      root.NABackgroundMusic?.awards(true);
    },
    slide(final) {
      const next = final ? 'finale' : 'parade';
      if (!opened || next === current) return;
      pause(); current = next;
      track.loop = !final;
      track.src = '/teacher/audio/' + next + '.mp3?v=0.15.7';
      start();
    },
    end() {
      if (!opened) return;
      opened = false; pause(); current = '';
      root.NABackgroundMusic?.awards(false);
    }
  };
  root.addEventListener('pagehide', pause);
})(window);
