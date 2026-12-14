/* ============================================================
   ZenyTrade, chart
   Canvas price chart: one-minute candles (or a tick line), zoom and
   pan, a crosshair readout, and a countdown on the forming bar.
   Redraws on requestAnimationFrame and only while visible.

   Bars are time, not ticks. Every bar is at least one minute of the
   series; the timeframe row offers 1m, 5m and 15m. Bar width is a
   fixed number of pixels (10 by default, wheel or pinch to zoom),
   so a bar looks the same size on a phone and on a desktop. The
   phone simply shows fewer of them.
   ============================================================ */
(function () {
  "use strict";

  function css(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  var SPACING_MIN = 4, SPACING_MAX = 40;
  /* Empty bars kept clear to the right of the live one, so the
     forming bar never sits under the price tag. */
  var RIGHT_PAD = 4;

  function Chart(canvas, opts) {
    this.cv = canvas;
    this.ctx = canvas.getContext('2d');
    this.symbol = opts.symbol;
    /* The site picks its chart in config.js (NEX_CHART). */
    var cfg = window.NEX_CHART || {};
    this.type = cfg.type || 'line';      /* line | candle */
    this.minutes = cfg.minutes || 1;     /* minutes per candle, never under 1 */
    this.spacing = cfg.spacing || 15;    /* px per candle */
    this.count = cfg.count || 120;       /* visible points, line mode */
    window.NexChartLive = this;
    this.offset = 0;           /* bars (or points) scrolled back from the live edge */
    this.markers = [];
    this.cross = null;
    this.dirty = true;
    this.padR = 64;
    this.padB = 22;
    this.padT = 12;

    this._bind();
    this._loop = this._loop.bind(this);
    requestAnimationFrame(this._loop);
    /* The countdown moves every second even when no tick lands. */
    var self = this;
    this._clock = setInterval(function () { if (self.type === 'candle') self.dirty = true; }, 1000);
  }

  Chart.prototype._bind = function () {
    var self = this, cv = this.cv;

    this._onResize = function () { self.resize(); };
    window.addEventListener('resize', this._onResize);

    cv.addEventListener('pointermove', function (e) {
      var r = cv.getBoundingClientRect();
      self.cross = { x: e.clientX - r.left, y: e.clientY - r.top };
      if (self.drag) {
        var dx = self.cross.x - self.drag.x;
        var per = self.type === 'candle' ? self.spacing : (r.width - self.padR) / self.count;
        var shift = Math.round(dx / per);
        if (shift) {
          var maxOff = Math.max(0, self.length() - self.span());
          self.offset = Math.max(0, Math.min(maxOff, self.drag.offset + shift));
        }
      }
      self.dirty = true;
    });
    cv.addEventListener('pointerleave', function () { self.cross = null; self.dirty = true; });
    cv.addEventListener('pointerdown', function (e) {
      var r = cv.getBoundingClientRect();
      self.drag = { x: e.clientX - r.left, offset: self.offset };
      cv.setPointerCapture(e.pointerId);
    });
    cv.addEventListener('pointerup', function (e) {
      self.drag = null;
      try { cv.releasePointerCapture(e.pointerId); } catch (err) {}
    });
    cv.addEventListener('wheel', function (e) {
      e.preventDefault();
      self.zoom(e.deltaY > 0 ? 1.12 : 0.89);
    }, { passive: false });
  };

  Chart.prototype.data = function () {
    return window.NexAPI.feed.history(this.symbol);
  };
  Chart.prototype.bars = function () {
    return window.NexAPI.feed.candles(this.symbol, this.minutes);
  };
  /* How much there is to scroll through, and how much fits. */
  Chart.prototype.length = function () {
    return this.type === 'candle' ? this.bars().length : this.data().length;
  };
  Chart.prototype.span = function () {
    if (this.type !== 'candle') return this.count;
    return Math.max(2, Math.floor(((this.w || 300) - this.padR) / this.spacing) - RIGHT_PAD);
  };

  /* How many places this series is quoted to. */
  Chart.prototype.dp = function () {
    var meta = window.NexAPI.symbol(this.symbol);
    return meta && meta.digits != null ? meta.digits : 2;
  };

  Chart.prototype.setSymbol = function (s) { this.symbol = s; this.offset = 0; this.dirty = true; };
  Chart.prototype.setType = function (t) { this.type = t; this.offset = 0; this.dirty = true; };
  Chart.prototype.setMinutes = function (m) { this.minutes = Math.max(1, m | 0); this.offset = 0; this.dirty = true; };
  /* Kept for callers that still speak in ticks: any size is now minutes. */
  Chart.prototype.setAgg = function (n) { this.setMinutes(n); };
  Chart.prototype.setMarkers = function (list) { this.markers = list || []; this.dirty = true; };
  Chart.prototype.zoom = function (factor) {
    if (this.type === 'candle') {
      /* Zooming in widens the bars, as on any trading chart. */
      this.spacing = Math.max(SPACING_MIN, Math.min(SPACING_MAX, this.spacing / factor));
    } else {
      var max = Math.min(this.data().length, 400);
      this.count = Math.max(30, Math.min(max, Math.round(this.count * factor)));
    }
    this.offset = Math.max(0, Math.min(Math.max(0, this.length() - this.span()), this.offset));
    this.dirty = true;
  };
  Chart.prototype.reset = function () {
    var cfg = window.NEX_CHART || {};
    this.count = cfg.count || 120;
    this.spacing = cfg.spacing || 15;
    this.offset = 0; this.dirty = true;
  };

  Chart.prototype.resize = function () {
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var r = this.cv.getBoundingClientRect();
    if (!r.width || !r.height) return;
    this.w = r.width; this.h = r.height;
    this.cv.width = Math.round(r.width * dpr);
    this.cv.height = Math.round(r.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.dirty = true;
  };

  Chart.prototype._loop = function () {
    if (this.dead) return;
    requestAnimationFrame(this._loop);
    if (document.hidden || !this.dirty) return;
    if (!this.w) this.resize();
    if (!this.w) return;
    this.dirty = false;
    if (this.type === 'candle') this.drawBars(); else this.draw();
  };

  Chart.prototype.visible = function () {
    var d = this.data();
    var end = d.length - this.offset;
    return d.slice(Math.max(0, end - this.count), end);
  };

  /* grid lines and the price axis, shared by both modes */
  Chart.prototype._grid = function (min, max, w, h) {
    var ctx = this.ctx, span = max - min;
    /* The price scale's own border: one line down the right side,
       separating the bars from the figures. */
    ctx.strokeStyle = css('--chart-scale') || css('--line'); ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(w) + 0.5, 0); ctx.lineTo(Math.round(w) + 0.5, this.h - this.padB);
    ctx.stroke();
    for (var g = 0; g <= 4; g++) {
      var gy = this.padT + h * g / 4;
      ctx.strokeStyle = css('--chart-grid'); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(0, Math.round(gy) + 0.5); ctx.lineTo(w, Math.round(gy) + 0.5); ctx.stroke();
      ctx.fillStyle = css('--chart-axis');
      ctx.fillText((max - span * g / 4).toFixed(this.dp()), w + 9, gy);
    }
  };

  /* ---------- candles ---------- */
  Chart.prototype.drawBars = function () {
    var ctx = this.ctx, W = this.w, H = this.h;
    var all = this.bars();
    if (all.length < 1) return;
    var n = this.span();
    var end = all.length - this.offset;
    var bars = all.slice(Math.max(0, end - n), end);
    var live = this.offset === 0;
    var sp = this.spacing;

    var min = Infinity, max = -Infinity, i;
    for (i = 0; i < bars.length; i++) { min = Math.min(min, bars[i].l); max = Math.max(max, bars[i].h); }
    var range = (max - min) || 1;
    min -= range * 0.1; max += range * 0.1; range = max - min;

    var w = W - this.padR, h = H - this.padB - this.padT;
    var self = this;
    /* Bars sit right-aligned, RIGHT_PAD empty slots in from the axis. */
    function X(i) { return w - (bars.length - i + RIGHT_PAD - 0.5) * sp; }
    function Y(v) { return self.padT + (max - v) / range * h; }

    ctx.clearRect(0, 0, W, H);
    ctx.font = '11px "JetBrains Mono", monospace';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    this._grid(min, max, w, h);

    /* time axis: a label every ~90px, on the bars' own minutes */
    var fmt = window.NexFmt;
    var every = Math.max(1, Math.round(90 / sp));
    ctx.textAlign = 'center';
    ctx.fillStyle = css('--chart-axis');
    for (i = bars.length - 1; i >= 0; i -= every) {
      var tx = X(i);
      if (tx < 22 || tx > w - 22) continue;
      ctx.fillText(fmt.clock(bars[i].t), tx, H - this.padB / 2 - 1);
    }
    ctx.textAlign = 'left';

    /* the bars: body four fifths of the slot, wick 1px */
    var bw = Math.max(1, Math.round(sp * 0.8));
    var up = css('--candle-up') || css('--pos'), dn = css('--candle-down') || css('--neg');
    for (i = 0; i < bars.length; i++) {
      var c = bars[i], cx = Math.round(X(i));
      var col = c.c >= c.o ? up : dn;
      ctx.fillStyle = col;
      ctx.fillRect(cx, Math.round(Y(c.h)), 1, Math.max(1, Math.round(Y(c.l) - Y(c.h))));
      var top = Y(Math.max(c.o, c.c)), bot = Y(Math.min(c.o, c.c));
      ctx.fillRect(cx - Math.floor(bw / 2), Math.round(top), bw, Math.max(1, Math.round(bot - top)));
    }

    /* live price line, tag and the time left on the forming bar */
    var last = bars[bars.length - 1];
    var ly = Y(last.c);
    ctx.setLineDash([3, 4]);
    ctx.strokeStyle = last.c >= last.o ? up : dn; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(0, Math.round(ly) + 0.5); ctx.lineTo(w, Math.round(ly) + 0.5); ctx.stroke();
    ctx.setLineDash([]);
    this._tag(last.c.toFixed(this.dp()), ly, last.c >= last.o ? up : dn, '#fff', last.c >= last.o ? up : dn);
    if (live) {
      var periodMs = this.minutes * window.NexAPI.feed.candleMs;
      var left = Math.max(0, Math.ceil((last.t + periodMs - Date.now()) / 1000));
      var mm = Math.floor(left / 60), ss = left % 60;
      var cd = mm + ':' + (ss < 10 ? '0' : '') + ss;
      var cy = Math.min(this.h - this.padB - 10, ly + 22);
      ctx.fillStyle = css('--surface-3');
      ctx.fillRect(w + 4, cy - 9, this.padR - 8, 18);
      ctx.fillStyle = css('--text-2');
      ctx.fillText(cd, w + 11, cy);
    }

    /* crosshair, snapped to a bar, with its OHLC across the top */
    if (this.cross && this.cross.x < w && !this.drag) {
      var idx = Math.round(bars.length - RIGHT_PAD - 0.5 - (w - this.cross.x) / sp);
      idx = Math.max(0, Math.min(bars.length - 1, idx));
      var b = bars[idx], px = Math.round(X(idx)) + 0.5, py = this.cross.y;
      ctx.setLineDash([2, 3]);
      ctx.strokeStyle = css('--muted'); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(px, this.padT); ctx.lineTo(px, H - this.padB); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, Math.round(py) + 0.5); ctx.lineTo(w, Math.round(py) + 0.5); ctx.stroke();
      ctx.setLineDash([]);
      var pv = max - (py - this.padT) / h * range;
      this._tag(pv.toFixed(this.dp()), py, css('--surface-3'), css('--text'), css('--line'));

      var d = this.dp();
      var ohlc = 'O ' + b.o.toFixed(d) + '  H ' + b.h.toFixed(d) + '  L ' + b.l.toFixed(d) + '  C ' + b.c.toFixed(d);
      ctx.fillStyle = b.c >= b.o ? up : dn;
      ctx.fillText(ohlc, 8, this.padT + 6);

      var tl = fmt.clock(b.t);
      var tw = ctx.measureText(tl).width + 14;
      var tx2 = Math.min(Math.max(px - tw / 2, 0), w - tw);
      ctx.fillStyle = css('--surface-3');
      ctx.fillRect(tx2, H - this.padB, tw, this.padB - 2);
      ctx.fillStyle = css('--text');
      ctx.textAlign = 'center';
      ctx.fillText(tl, tx2 + tw / 2, H - this.padB / 2 - 1);
      ctx.textAlign = 'left';
    }
  };

  /* ---------- tick line ---------- */
  Chart.prototype.draw = function () {
    var ctx = this.ctx, W = this.w, H = this.h;
    var points = this.visible();
    if (points.length < 2) return;

    var min = Infinity, max = -Infinity, i;
    for (i = 0; i < points.length; i++) { min = Math.min(min, points[i].price); max = Math.max(max, points[i].price); }
    var span = (max - min) || 1;
    min -= span * 0.14; max += span * 0.14; span = max - min;

    var w = W - this.padR, h = H - this.padB - this.padT;
    var self = this;
    function X(i) { return (i / (points.length - 1)) * w; }
    function Y(v) { return self.padT + (max - v) / span * h; }

    /* left transparent on purpose: the card behind paints the ground */
    ctx.clearRect(0, 0, W, H);
    ctx.font = '11px "JetBrains Mono", monospace';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    this._grid(min, max, w, h);

    var fmt = window.NexFmt;
    ctx.textAlign = 'center';
    for (var k = 0; k <= 3; k++) {
      var idx = Math.round((points.length - 1) * k / 3);
      var tx = X(idx);
      ctx.fillStyle = css('--chart-axis');
      ctx.fillText(fmt.time(points[idx].t), Math.min(Math.max(tx, 26), w - 26), H - this.padB / 2 - 1);
    }
    ctx.textAlign = 'left';

    ctx.beginPath();
    ctx.moveTo(X(0), Y(points[0].price));
    for (i = 1; i < points.length; i++) ctx.lineTo(X(i), Y(points[i].price));
    ctx.strokeStyle = css('--chart-line');
    ctx.lineWidth = 1.3; ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.lineTo(X(points.length - 1), H - this.padB);
    ctx.lineTo(X(0), H - this.padB);
    ctx.closePath();
    ctx.fillStyle = css('--chart-fill');
    ctx.fill();

    var lastPt = points[points.length - 1];
    var ly = Y(lastPt.price);
    ctx.setLineDash([3, 4]);
    ctx.strokeStyle = css('--chart-axis'); ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(0, Math.round(ly) + 0.5); ctx.lineTo(w, Math.round(ly) + 0.5); ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath(); ctx.arc(X(points.length - 1), ly, 2.8, 0, Math.PI * 2);
    ctx.fillStyle = css('--chart-line'); ctx.fill();
    this._tag(lastPt.price.toFixed(this.dp()), ly, css('--accent-fill'), '#fff', css('--accent-fill'));

    if (this.cross && this.cross.x < w && !this.drag) {
      var idx2 = Math.round((this.cross.x / w) * (points.length - 1));
      idx2 = Math.max(0, Math.min(points.length - 1, idx2));
      var p = points[idx2], px = X(idx2), py = Y(p.price);

      ctx.setLineDash([2, 3]);
      ctx.strokeStyle = css('--muted'); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(Math.round(px) + 0.5, this.padT); ctx.lineTo(Math.round(px) + 0.5, H - this.padB); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, Math.round(py) + 0.5); ctx.lineTo(w, Math.round(py) + 0.5); ctx.stroke();
      ctx.setLineDash([]);

      ctx.beginPath(); ctx.arc(px, py, 3, 0, Math.PI * 2);
      ctx.fillStyle = css('--accent'); ctx.fill();
      this._tag(p.price.toFixed(this.dp()), py, css('--accent'), '#fff', css('--accent'));

      var tl = fmt.time(p.t);
      var tw = ctx.measureText(tl).width + 14;
      var tx2 = Math.min(Math.max(px - tw / 2, 0), w - tw);
      ctx.fillStyle = css('--surface-3');
      ctx.fillRect(tx2, H - this.padB, tw, this.padB - 2);
      ctx.fillStyle = css('--text');
      ctx.textAlign = 'center';
      ctx.fillText(tl, tx2 + tw / 2, H - this.padB / 2 - 1);
      ctx.textAlign = 'left';
    }
  };

  Chart.prototype._tag = function (text, y, bg, fg, border) {
    var ctx = this.ctx, w = this.w - this.padR;
    var tw = Math.min(ctx.measureText(text).width + 14, this.padR - 6);
    var x = w + 4, ty = Math.max(2, Math.min(this.h - 24, y - 11));
    ctx.fillStyle = bg;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, ty, tw, 22, 5); else ctx.rect(x, ty, tw, 22);
    ctx.fill();
    ctx.strokeStyle = border; ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = fg;
    ctx.fillText(text, x + 7, ty + 11);
  };

  Chart.prototype.destroy = function () {
    window.removeEventListener('resize', this._onResize);
    clearInterval(this._clock);
    this.dead = true;
  };

  /* ---------- the timeframe row, on a bars site ----------
     Minutes per bar. Nothing under one minute: a bar is never shorter. */
  function timeframes() {
    var cfg = window.NEX_CHART;
    if (!cfg || cfg.type !== 'candle') return;
    var canvas = document.getElementById('chart');
    var card = canvas && canvas.closest('.chart-card');
    var head = card && card.querySelector('.chart-head');
    if (!head || document.getElementById('tfRow')) return;
    /* In units of one base bar (30 seconds): 30s, 1m, 5m, 15m. */
    var sizes = [1, 2, 10, 30];
    function tfLabel(n) { return n === 1 ? '30s' : (n / 2) + 'm'; }
    var row = document.createElement('div');
    row.className = 'tf'; row.id = 'tfRow';
    row.setAttribute('role', 'group'); row.setAttribute('aria-label', 'Candle timeframe');
    row.innerHTML = sizes.map(function (n) {
      return '<button type="button" data-min="' + n + '"' + (n === (cfg.minutes || 1) ? ' class="active"' : '') + '>' + tfLabel(n) + '</button>';
    }).join('');
    head.parentNode.insertBefore(row, head.nextSibling);
    row.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-min]');
      if (!b) return;
      cfg.minutes = +b.getAttribute('data-min');
      [].forEach.call(row.children, function (x) { x.classList.toggle('active', x === b); });
      var c = window.NexChartLive;
      if (c) c.setMinutes(cfg.minutes);
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', timeframes);
  else timeframes();

  window.NexChart = {
    create: function (canvas, opts) { return new Chart(canvas, opts || {}); }
  };
})();
