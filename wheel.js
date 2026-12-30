(function (global) {
	'use strict';

	var TWO_PI = Math.PI * 2;
	var POINTER_ANGLE = -Math.PI / 2; // 12 o'clock
	var DENSE_TEXT_THRESHOLD = 28;
	var MIN_TICK_INTERVAL_MS = 45;
	var REVEAL_REMOVE_DELAY_MS = 900;
	var REDUCED_REMOVE_DELAY_MS = 250;
	var MUTE_STORAGE_KEY = 'ld-wheel-muted';

	// Harmonious palette aligned with LuckyDraw's Sky / Teal / Amber theme
	var SLICE_COLORS = [
		{ bg: '#0ea5e9', text: '#ffffff' }, // Sky 500
		{ bg: '#14b8a6', text: '#ffffff' }, // Teal 500
		{ bg: '#f59e0b', text: '#ffffff' }, // Amber 500
		{ bg: '#6366f1', text: '#ffffff' }, // Indigo 500
		{ bg: '#ec4899', text: '#ffffff' }, // Pink 500
		{ bg: '#10b981', text: '#ffffff' }, // Emerald 500
		{ bg: '#f97316', text: '#ffffff' }, // Orange 500
		{ bg: '#8b5cf6', text: '#ffffff' }, // Violet 500
		{ bg: '#06b6d4', text: '#ffffff' }, // Cyan 500
		{ bg: '#ef4444', text: '#ffffff' }  // Red 500
	];

	function normalizeAngle(rad) {
		var r = rad % TWO_PI;
		return r < 0 ? r + TWO_PI : r;
	}

	function getSliceIndexAtPointer(rotation, count) {
		if (count <= 0) return -1;
		if (count === 1) return 0;
		var sliceAngle = TWO_PI / count;
		var localAngle = normalizeAngle(POINTER_ANGLE - rotation);
		return Math.floor(localAngle / sliceAngle) % count;
	}

	function getSliceColor(index, total) {
		var paletteLen = SLICE_COLORS.length;
		var colorIdx = index % paletteLen;
		// Prevent the last slice from sharing the same color as slice 0
		if (total > 1 && index === total - 1 && colorIdx === 0) {
			colorIdx = 1;
		}
		return SLICE_COLORS[colorIdx];
	}

	function prefersReducedMotion() {
		try {
			return !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);
		} catch (e) {
			return false;
		}
	}

	function safeLocalGet(key) {
		try { return global.localStorage.getItem(key); } catch (e) { return null; }
	}

	function safeLocalSet(key, val) {
		try { global.localStorage.setItem(key, val); } catch (e) { /* ignore */ }
	}

	/*--- Web Audio API synthesized sound effects (zero external assets) ---*/
	function createSoundEngine() {
		var audioCtx = null;
		var muted = safeLocalGet(MUTE_STORAGE_KEY) === '1';
		var lastTickAt = 0;

		function ensureContext() {
			if (muted) return null;
			try {
				var Ctx = global.AudioContext || global.webkitAudioContext;
				if (!Ctx) return null;
				if (!audioCtx) {
					audioCtx = new Ctx();
				}
				if (audioCtx.state === 'suspended' && typeof audioCtx.resume === 'function') {
					var p = audioCtx.resume();
					if (p && typeof p.catch === 'function') p.catch(function () {});
				}
				return audioCtx;
			} catch (e) {
				return null;
			}
		}

		function playTick() {
			if (muted) return;
			var nowMs = (global.performance && typeof global.performance.now === 'function')
				? global.performance.now()
				: Date.now();
			if (nowMs - lastTickAt < MIN_TICK_INTERVAL_MS) return;
			lastTickAt = nowMs;

			var ctx = ensureContext();
			if (!ctx) return;
			try {
				var t = ctx.currentTime;
				var osc = ctx.createOscillator();
				var gain = ctx.createGain();
				osc.type = 'triangle';
				osc.frequency.setValueAtTime(920, t);
				osc.frequency.exponentialRampToValueAtTime(320, t + 0.025);

				gain.gain.setValueAtTime(0.0001, t);
				gain.gain.linearRampToValueAtTime(0.11, t + 0.003);
				gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.028);

				osc.connect(gain);
				gain.connect(ctx.destination);
				osc.start(t);
				osc.stop(t + 0.032);
			} catch (e) { /* ignore audio errors */ }
		}

		function playWin() {
			if (muted) return;
			var ctx = ensureContext();
			if (!ctx) return;
			try {
				var baseTime = ctx.currentTime;
				var notes = [523.25, 659.25, 783.99, 1046.5]; // C5, E5, G5, C6
				for (var i = 0; i < notes.length; i++) {
					var start = baseTime + i * 0.09;
					var dur = (i === notes.length - 1) ? 0.35 : 0.16;
					var osc = ctx.createOscillator();
					var gain = ctx.createGain();
					osc.type = 'sine';
					osc.frequency.setValueAtTime(notes[i], start);

					gain.gain.setValueAtTime(0.0001, start);
					gain.gain.linearRampToValueAtTime(0.13, start + 0.015);
					gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);

					osc.connect(gain);
					gain.connect(ctx.destination);
					osc.start(start);
					osc.stop(start + dur + 0.02);
				}
			} catch (e) { /* ignore audio errors */ }
		}

		return {
			unlock: function () { ensureContext(); },
			isMuted: function () { return muted; },
			setMuted: function (flag) {
				muted = !!flag;
				safeLocalSet(MUTE_STORAGE_KEY, muted ? '1' : '0');
				if (!muted) ensureContext();
			},
			playTick: playTick,
			playWin: playWin
		};
	}

	function truncateText(ctx, text, maxWidth) {
		if (ctx.measureText(text).width <= maxWidth) return text;
		var ellipsis = '…';
		var ellipsisW = ctx.measureText(ellipsis).width;
		if (maxWidth <= ellipsisW) return '';
		var low = 0;
		var high = text.length;
		while (low < high) {
			var mid = Math.ceil((low + high) / 2);
			if (ctx.measureText(text.slice(0, mid)).width + ellipsisW <= maxWidth) {
				low = mid;
			} else {
				high = mid - 1;
			}
		}
		return text.slice(0, low) + ellipsis;
	}

	/*--- Interactive Wheel Renderer & Animator ---*/
	function createController(els) {
		var canvas = els.canvas;
		var ctx = canvas.getContext('2d');
		var sound = createSoundEngine();

		var pool = [];
		var rotation = 0;
		var status = 'idle'; // 'idle' | 'spinning' | 'revealed'
		var highlightIndex = -1;
		var pendingRemovalCb = null;
		var pendingPoolAfterSpin = null;

		var rafId = null;
		var removeTimerId = null;
		var resizeTimerId = null;
		var logicalSize = 360;

		function cancelRaf() {
			if (rafId !== null) {
				cancelAnimationFrame(rafId);
				rafId = null;
			}
		}

		function cancelRemoveTimer() {
			if (removeTimerId !== null) {
				clearTimeout(removeTimerId);
				removeTimerId = null;
			}
		}

		function updateMuteUI() {
			if (!els.muteBtn) return;
			var isMuted = sound.isMuted();
			els.muteBtn.setAttribute('aria-pressed', isMuted ? 'true' : 'false');
			els.muteBtn.textContent = isMuted ? '🔇 音效：關' : '🔊 音效：開';
		}

		function updateDenseNotice() {
			if (!els.denseNotice) return;
			if (pool.length > DENSE_TEXT_THRESHOLD) {
				els.denseNotice.textContent =
					'目前轉盤上有 ' + pool.length + ' 人，因人數較多已隱藏格內文字並於停止後大字揭曉；若想一次查看全部結果，可按「剩餘全部一次抽完」或切回快速列表模式。';
				els.denseNotice.style.display = 'block';
			} else {
				els.denseNotice.style.display = 'none';
				els.denseNotice.textContent = '';
			}
		}

		function resizeCanvas() {
			if (!canvas || !els.canvasWrap) return;
			var vwLimit = Math.floor(global.innerWidth * 0.9);
			var wrapWidth = els.canvasWrap.clientWidth || vwLimit;
			var size = Math.min(420, vwLimit, wrapWidth);
			if (size < 220) size = Math.max(180, wrapWidth);
			logicalSize = Math.floor(size);

			var dpr = Math.max(1, Math.min(global.devicePixelRatio || 1, 3));
			canvas.width = Math.round(logicalSize * dpr);
			canvas.height = Math.round(logicalSize * dpr);
			canvas.style.width = logicalSize + 'px';
			canvas.style.height = logicalSize + 'px';
			ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
			drawWheel();
		}

		function drawWheel() {
			if (!ctx) return;
			var size = logicalSize;
			var cx = size / 2;
			var cy = size / 2;
			var outerPad = 8;
			var radius = Math.max(40, (size / 2) - outerPad);
			var count = pool.length;

			ctx.clearRect(0, 0, size, size);

			// Subtle outer ring shadow
			ctx.save();
			ctx.beginPath();
			ctx.arc(cx, cy, radius + 3, 0, TWO_PI);
			ctx.fillStyle = '#e2e8f0';
			ctx.fill();
			ctx.restore();

			if (count === 0) {
				ctx.save();
				ctx.beginPath();
				ctx.arc(cx, cy, radius, 0, TWO_PI);
				ctx.fillStyle = '#f1f5f9';
				ctx.fill();
				ctx.lineWidth = 2;
				ctx.strokeStyle = '#cbd5e1';
				ctx.stroke();

				ctx.fillStyle = '#64748b';
				ctx.font = '600 16px Outfit, "Segoe UI", sans-serif';
				ctx.textAlign = 'center';
				ctx.textBaseline = 'middle';
				ctx.fillText('目前沒有可抽名單', cx, cy);
				ctx.restore();
				return;
			}

			var sliceAngle = TWO_PI / count;
			var hideLabels = count > DENSE_TEXT_THRESHOLD;
			var strokeWidth = count > 80 ? 0.5 : (count > 30 ? 1 : 2);

			// Draw slices
			for (var i = 0; i < count; i++) {
				var startAngle = rotation + i * sliceAngle;
				var endAngle = startAngle + sliceAngle;
				var palette = getSliceColor(i, count);

				ctx.save();
				ctx.beginPath();
				if (count === 1) {
					ctx.arc(cx, cy, radius, 0, TWO_PI);
				} else {
					ctx.moveTo(cx, cy);
					ctx.arc(cx, cy, radius, startAngle, endAngle);
					ctx.closePath();
				}
				ctx.fillStyle = palette.bg;
				ctx.fill();

				if (count > 1) {
					ctx.lineWidth = strokeWidth;
					ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
					ctx.stroke();
				}
				ctx.restore();

				// Draw pure-text labels when count <= DENSE_TEXT_THRESHOLD
				if (!hideLabels) {
					ctx.save();
					if (count === 1) {
						ctx.fillStyle = palette.text;
						ctx.font = '700 ' + (size < 300 ? 18 : 20) + 'px Outfit, "Segoe UI", sans-serif';
						ctx.textAlign = 'center';
						ctx.textBaseline = 'middle';
						ctx.shadowColor = 'rgba(15, 23, 42, 0.28)';
						ctx.shadowBlur = 2;
						var singleLabel = truncateText(ctx, String(pool[0]), radius * 1.4);
						ctx.fillText(singleLabel, cx, cy - radius * 0.5);
					} else {
						ctx.translate(cx, cy);
						var midAngle = startAngle + sliceAngle / 2;
						ctx.rotate(midAngle);

						var fontSize = count <= 6 ? 16 : (count <= 12 ? 14 : (count <= 20 ? 12 : 10.5));
						if (size < 300) fontSize = Math.max(9.5, fontSize - 1.5);
						ctx.font = '600 ' + fontSize + 'px Outfit, "Segoe UI", sans-serif';
						ctx.fillStyle = palette.text;
						ctx.textAlign = 'right';
						ctx.textBaseline = 'middle';

						var outerTextR = radius * 0.88;
						var innerTextR = radius * 0.26;
						var maxTextW = Math.max(24, outerTextR - innerTextR);
						var label = truncateText(ctx, String(pool[i]), maxTextW);

						ctx.shadowColor = 'rgba(15, 23, 42, 0.28)';
						ctx.shadowBlur = 2;
						ctx.fillText(label, outerTextR, 0);
					}
					ctx.restore();
				}
			}

			// Highlight winning slice on top of all slices so both edges stay crisp
			if (highlightIndex >= 0 && highlightIndex < count) {
				var hlStart = rotation + highlightIndex * sliceAngle;
				var hlEnd = hlStart + sliceAngle;
				ctx.save();
				ctx.beginPath();
				if (count === 1) {
					ctx.arc(cx, cy, radius, 0, TWO_PI);
				} else {
					ctx.moveTo(cx, cy);
					ctx.arc(cx, cy, radius, hlStart, hlEnd);
					ctx.closePath();
				}
				ctx.fillStyle = 'rgba(255, 255, 255, 0.18)';
				ctx.fill();
				ctx.lineWidth = Math.max(3, strokeWidth + 2);
				ctx.strokeStyle = '#fef08a';
				ctx.stroke();
				ctx.restore();
			}

			// Outer crisp border
			ctx.save();
			ctx.beginPath();
			ctx.arc(cx, cy, radius, 0, TWO_PI);
			ctx.lineWidth = 4;
			ctx.strokeStyle = '#ffffff';
			ctx.stroke();
			ctx.restore();

			// Center hub circle
			var hubR = Math.max(22, Math.min(34, radius * 0.17));
			ctx.save();
			ctx.beginPath();
			ctx.arc(cx, cy, hubR, 0, TWO_PI);
			ctx.fillStyle = '#ffffff';
			ctx.shadowColor = 'rgba(15, 23, 42, 0.2)';
			ctx.shadowBlur = 8;
			ctx.fill();
			ctx.lineWidth = 3;
			ctx.strokeStyle = '#0ea5e9';
			ctx.stroke();

			ctx.shadowBlur = 0;
			ctx.fillStyle = '#0284c7';
			ctx.font = '700 ' + Math.round(hubR * 0.44) + 'px Outfit, "Segoe UI", sans-serif';
			ctx.textAlign = 'center';
			ctx.textBaseline = 'middle';
			ctx.fillText('GO', cx, cy + 1);
			ctx.restore();
		}

		function showReveal(step, hintText) {
			if (els.revealBox) {
				els.revealBox.classList.add('is-visible');
			}
			if (els.revealMeta) {
				els.revealMeta.textContent = step.prizeName + ' · 第 ' + step.slotIndex + ' 位中籤者';
			}
			if (els.revealWinner) {
				els.revealWinner.textContent = step.winnerName;
			}
			if (els.revealHint) {
				els.revealHint.textContent = hintText || '稍後將自動移出已中籤者並更新轉盤，可隨時切換項目繼續抽籤';
			}
		}

		function hideReveal() {
			if (els.revealBox) {
				els.revealBox.classList.remove('is-visible');
			}
		}

		function flushPendingRemoval() {
			cancelRemoveTimer();
			if (typeof pendingRemovalCb === 'function') {
				var cb = pendingRemovalCb;
				pendingRemovalCb = null;
				highlightIndex = -1;
				cb();
			}
		}

		function syncPool(nextPool) {
			var copy = (nextPool || []).slice();
			if (status === 'spinning') {
				pendingPoolAfterSpin = copy;
				return;
			}
			pool = copy;
			if (highlightIndex >= pool.length) {
				highlightIndex = -1;
			}
			updateDenseNotice();
			drawWheel();
		}

		function findTargetIndex(winnerName) {
			var matches = [];
			for (var i = 0; i < pool.length; i++) {
				if (pool[i] === winnerName) matches.push(i);
			}
			if (matches.length === 0) return -1;
			return matches[Math.floor(Math.random() * matches.length)];
		}

		function spinToWinner(step, callbacks) {
			if (status === 'spinning') return false;
			callbacks = callbacks || {};

			sound.unlock();
			flushPendingRemoval();
			cancelRaf();
			pendingPoolAfterSpin = null;

			var count = pool.length;
			var targetIdx = findTargetIndex(step.winnerName);
			if (count === 0 || targetIdx === -1) {
				return false;
			}

			status = 'spinning';
			highlightIndex = -1;
			hideReveal();
			if (typeof callbacks.onSpinStart === 'function') {
				callbacks.onSpinStart(step);
			}

			var sliceAngle = TWO_PI / count;
			var offsetRatio = 0.18 + Math.random() * 0.64;
			var desiredMod = normalizeAngle(POINTER_ANGLE - (targetIdx + offsetRatio) * sliceAngle);
			var startRot = rotation;
			var currentMod = normalizeAngle(startRot);
			var delta = normalizeAngle(desiredMod - currentMod);

			var reduced = prefersReducedMotion();
			var extraSpins = reduced ? 0 : (5 + Math.floor(Math.random() * 3));
			var targetRot = startRot + extraSpins * TWO_PI + delta;
			var durationMs = reduced ? 220 : (3600 + Math.floor(Math.random() * 600));

			var startTime = null;
			var lastSliceIdx = getSliceIndexAtPointer(startRot, count);

			function finishSpin() {
				rafId = null;
				rotation = targetRot;
				highlightIndex = targetIdx;
				status = 'revealed';
				drawWheel();
				sound.playWin();

				var hintText = (typeof callbacks.onRevealed === 'function')
					? callbacks.onRevealed(step)
					: null;
				showReveal(step, hintText);

				pendingRemovalCb = function () {
					if (typeof callbacks.onPostPauseRemove === 'function') {
						callbacks.onPostPauseRemove(step);
					}
					if (pendingPoolAfterSpin !== null) {
						pool = pendingPoolAfterSpin;
						pendingPoolAfterSpin = null;
						updateDenseNotice();
						drawWheel();
					}
				};

				var delay = reduced ? REDUCED_REMOVE_DELAY_MS : REVEAL_REMOVE_DELAY_MS;
				removeTimerId = setTimeout(function () {
					removeTimerId = null;
					flushPendingRemoval();
					if (els.revealHint && status === 'revealed' && typeof callbacks.onAfterRemoveHint === 'function') {
						var afterHint = callbacks.onAfterRemoveHint(step);
						if (afterHint) els.revealHint.textContent = afterHint;
					}
				}, delay);
			}

			function frame(ts) {
				if (startTime === null) startTime = ts;
				var elapsed = ts - startTime;
				var t = Math.min(1, elapsed / durationMs);
				var eased = 1 - Math.pow(1 - t, 4.2);
				rotation = startRot + (targetRot - startRot) * eased;

				var curIdx = getSliceIndexAtPointer(rotation, count);
				if (curIdx !== lastSliceIdx) {
					lastSliceIdx = curIdx;
					sound.playTick();
				}

				drawWheel();

				if (t < 1) {
					rafId = requestAnimationFrame(frame);
				} else {
					finishSpin();
				}
			}

			rafId = requestAnimationFrame(frame);
			return true;
		}

		function stop(resetReveal) {
			cancelRaf();
			cancelRemoveTimer();
			pendingRemovalCb = null;
			pendingPoolAfterSpin = null;
			highlightIndex = -1;
			status = 'idle';
			if (resetReveal) {
				hideReveal();
			}
			drawWheel();
		}

		function handleMuteClick() {
			sound.setMuted(!sound.isMuted());
			updateMuteUI();
		}

		function handleResize() {
			if (resizeTimerId !== null) clearTimeout(resizeTimerId);
			resizeTimerId = setTimeout(function () {
				resizeTimerId = null;
				if (els.stage && els.stage.style.display !== 'none') {
					resizeCanvas();
				}
			}, 100);
		}

		if (els.muteBtn) els.muteBtn.addEventListener('click', handleMuteClick);
		if (canvas && typeof els.onCanvasClick === 'function') {
			canvas.addEventListener('click', function () {
				els.onCanvasClick();
			});
		}
		global.addEventListener('resize', handleResize);
		updateMuteUI();

		return {
			syncPool: syncPool,
			spinToWinner: spinToWinner,
			flushPendingRemoval: flushPendingRemoval,
			stop: stop,
			hideReveal: hideReveal,
			resize: resizeCanvas,
			isSpinning: function () { return status === 'spinning'; },
			getState: function () {
				var curIdx = getSliceIndexAtPointer(rotation, pool.length);
				return {
					status: status,
					poolLength: pool.length,
					pointerIndex: curIdx,
					pointerName: curIdx >= 0 ? pool[curIdx] : null,
					denseMode: pool.length > DENSE_TEXT_THRESHOLD,
					muted: sound.isMuted(),
					logicalSize: logicalSize,
					highlightIndex: highlightIndex
				};
			},
			getSliceIndexAtPointer: getSliceIndexAtPointer
		};
	}

	global.LuckyWheel = {
		create: createController,
		DENSE_TEXT_THRESHOLD: DENSE_TEXT_THRESHOLD,
		getSliceIndexAtPointer: getSliceIndexAtPointer
	};
})(window);
