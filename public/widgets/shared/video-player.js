/* Advantage.Bid standard video player (shared component; no dependencies, no third-party code).

   Usage (include video-player.css and this script, then):
     a div carrying data-adv-video, data-src (the mp4), data-poster (the image) and data-label (the text under the
     play button, e.g. "Discover the Advantage"). See become-professional-seller.html for a working example.

   Behaviour: native controls (volume, seeking, fullscreen); no autoplay; preload="none" so nothing downloads until
   the visitor plays; a centred play button with a separate label beneath it; clicking the preview starts playback
   (not the native control bar); the overlay hides on play and returns on pause or end; a failed load removes the
   overlay and says so, so the player is never left unresponsive. Markup is built with DOM calls. */
(function () {
  'use strict';
  var CONTROLS_PX = 56; // height of the native control bar: clicks there belong to the browser

  function el(tag, cls, attrs) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (attrs) for (var k in attrs) if (Object.prototype.hasOwnProperty.call(attrs, k)) n.setAttribute(k, attrs[k]);
    return n;
  }

  function mount(host) {
    if (host.getAttribute('data-advvp-ready')) return;
    var src = host.getAttribute('data-src');
    if (!src) return;
    host.setAttribute('data-advvp-ready', '1');
    host.classList.add('advvp');

    var video = el('video', 'advvp-video', { controls: '', playsinline: '', preload: 'none' });
    var poster = host.getAttribute('data-poster');
    if (poster) video.setAttribute('poster', poster);
    var source = el('source', null, { src: src, type: 'video/mp4' });
    video.appendChild(source);
    video.appendChild(document.createTextNode('Your browser does not support video playback.'));

    var label = host.getAttribute('data-label') || 'Watch the video';
    var overlay = el('button', 'advvp-overlay', { type: 'button', 'aria-label': 'Play video: ' + label });
    overlay.appendChild(el('span', 'advvp-icon', { 'aria-hidden': 'true' }));
    var text = el('span', 'advvp-label'); text.textContent = label;
    overlay.appendChild(text);

    host.appendChild(video);
    host.appendChild(overlay);

    var err = null;
    function clearError() { if (err && err.parentNode) err.parentNode.removeChild(err); err = null; }
    function fail() {
      overlay.hidden = true;
      if (err) return;
      err = el('div', 'advvp-error', { role: 'alert' });
      err.textContent = 'This video could not be played right now. Please try again in a moment.';
      host.appendChild(err);
    }
    function start() {
      clearError();
      var p; try { p = video.play(); } catch (e) { fail(); return; }
      if (p && p.catch) p.catch(function (e) { if (e && e.name !== 'AbortError') fail(); });
    }

    overlay.addEventListener('click', start);
    video.addEventListener('play', function () { overlay.hidden = true; });
    video.addEventListener('pause', function () { if (!video.ended) overlay.hidden = false; });
    video.addEventListener('ended', function () { overlay.hidden = false; });
    video.addEventListener('click', function (ev) {
      if (!video.paused) return; // while playing, clicks belong to the native controls
      var r = video.getBoundingClientRect();
      if (ev.clientY && ev.clientY > r.bottom - CONTROLS_PX) return;
      start();
    });
    source.addEventListener('error', fail);
    video.addEventListener('error', fail);
  }

  function init(root) {
    var nodes = (root || document).querySelectorAll('[data-adv-video]');
    for (var i = 0; i < nodes.length; i++) mount(nodes[i]);
  }

  window.AdvVideoPlayer = { init: init, mount: mount };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { init(); });
  else init();
})();
