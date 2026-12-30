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

	/*--- Main Wheel Controller ---*/
	function createController(els) {
		var canvas = els.canvas;
		var ctx = canvas.getContext('2d');
		var sound = createSoundEngine();

		var pool = [];
		var queue = [];
		var stepIndex = 0;
		var drawnRecords = [];
		var rotation = 0;
		var status = 'idle'; // 'idle' | 'spinning' | 'revealed' | 'done'
		var highlightIndex = -1;
		var pendingRemovalStep = null;

		var rafId = null;
		var removeTimerId = null;
		var resizeTimerId = null;
		var onCompleteCb = null;
		var onBackCb = null;
		var logicalSize = 360;

		function cancelTimers() {
			if (rafId !== null) {
				cancelAnimationFrame(rafId);
				rafId = null;
			}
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
				ctx.fillText('名單已全部抽出', cx, cy);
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

				// Draw text labels when count <= DENSE_TEXT_THRESHOLD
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

		function updateDenseNotice() {
			if (!els.denseNotice) return;
			if (pool.length > DENSE_TEXT_THRESHOLD) {
				els.denseNotice.textContent =
					'目前轉盤上有 ' + pool.length + ' 人，因人數較多已隱藏格內文字並於停止後大字揭曉；若想一次查看全部結果，可按下方「略過動畫」或切回快速列表模式。';
				els.denseNotice.style.display = 'block';
			} else {
				els.denseNotice.style.display = 'none';
				els.denseNotice.textContent = '';
			}
		}

		function updateStatusUI() {
			var step = queue[stepIndex] || queue[queue.length - 1];
			if (step && els.prizeBadge) {
				els.prizeBadge.textContent = step.prizeName;
			}
			if (step && els.slotProgress) {
				els.slotProgress.textContent =
					'第 ' + step.slotIndex + ' / ' + step.prizeTotal + ' 位（總進度 ' +
					Math.min(stepIndex + 1, queue.length) + ' / ' + queue.length + '）';
			}
			if (els.remainingCount) {
				els.remainingCount.textContent = '轉盤剩餘 ' + pool.length + ' 人';
			}
			updateDenseNotice();
		}

		function renderDrawnHistory() {
			if (!els.historyWrap || !els.historyList) return;
			if (drawnRecords.length === 0) {
				els.historyWrap.style.display = 'none';
				return;
			}
			els.historyWrap.style.display = 'block';
			els.historyList.textContent = '';
			for (var i = 0; i < drawnRecords.length; i++) {
				var rec = drawnRecords[i];
				var pill = document.createElement('span');
				pill.className = 'wheel-history-pill';

				var tag = document.createElement('span');
				tag.className = 'wheel-history-tag';
				tag.textContent = rec.prizeName + ' #' + rec.slotIndex;

				var nameNode = document.createTextNode(' ' + rec.winnerName);
				pill.appendChild(tag);
				pill.appendChild(nameNode);
				els.historyList.appendChild(pill);
			}
		}

		function updateButtons() {
			var hasMore = stepIndex < queue.length - 1;
			if (els.nextBtn) {
				if (status === 'spinning') {
					els.nextBtn.disabled = true;
					els.nextBtn.textContent = '旋轉抽籤中…';
				} else if (status === 'revealed') {
					els.nextBtn.disabled = false;
					els.nextBtn.textContent = hasMore ? '下一位（旋轉）' : '查看完整結果與匯出';
				} else {
					els.nextBtn.disabled = false;
					els.nextBtn.textContent = '開始旋轉';
				}
			}
			if (els.skipBtn) {
				els.skipBtn.disabled = false;
				els.skipBtn.style.display = (status === 'revealed' && !hasMore) ? 'none' : '';
			}
		}

		function applyPendingRemoval() {
			if (removeTimerId !== null) {
				clearTimeout(removeTimerId);
				removeTimerId = null;
			}
			if (!pendingRemovalStep) return;
			var step = pendingRemovalStep;
			pendingRemovalStep = null;

			if (step.remainingSamePrizeOccurrences > 0) {
				// Remove only ONE copy so the remaining duplicate won in the same prize stays on the wheel
				var idx = (highlightIndex >= 0 && pool[highlightIndex] === step.winnerName)
					? highlightIndex
					: pool.indexOf(step.winnerName);
				if (idx !== -1) {
					pool.splice(idx, 1);
				}
			} else {
				// Matches original list-mode grep removal: remove ALL occurrences of this winner
				pool = pool.filter(function (name) {
					return name !== step.winnerName;
				});
			}

			highlightIndex = -1;
			updateStatusUI();
			drawWheel();
		}

		function showReveal(step) {
			status = 'revealed';
			drawnRecords.push({
				prizeName: step.prizeName,
				slotIndex: step.slotIndex,
				winnerName: step.winnerName
			});
			renderDrawnHistory();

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
				var hasMore = stepIndex < queue.length - 1;
				els.revealHint.textContent = hasMore
					? '稍後將自動移出已中籤者並更新轉盤，可直接按「下一位」繼續'
					: '所有名額已抽出完成，請點擊下方按鈕查看完整結果與匯出 CSV';
			}

			sound.playWin();
			updateButtons();

			// Pause briefly so the audience clearly sees the pointer on the winner before removal
			pendingRemovalStep = step;
			var delay = prefersReducedMotion() ? REDUCED_REMOVE_DELAY_MS : REVEAL_REMOVE_DELAY_MS;
			removeTimerId = setTimeout(function () {
				removeTimerId = null;
				applyPendingRemoval();
				if (els.revealHint && status === 'revealed' && stepIndex < queue.length - 1) {
					els.revealHint.textContent = '已移出中籤者並更新轉盤，點擊「下一位（旋轉）」繼續下一輪';
				}
			}, delay);
		}

		function hideReveal() {
			if (els.revealBox) {
				els.revealBox.classList.remove('is-visible');
			}
		}

		function findTargetIndex(winnerName) {
			var matches = [];
			for (var i = 0; i < pool.length; i++) {
				if (pool[i] === winnerName) matches.push(i);
			}
			if (matches.length === 0) return -1;
			return matches[Math.floor(Math.random() * matches.length)];
		}

		function spinCurrentStep() {
			cancelTimers();
			applyPendingRemoval();

			var step = queue[stepIndex];
			if (!step) {
				finishAll();
				return;
			}

			status = 'spinning';
			highlightIndex = -1;
			hideReveal();
			updateStatusUI();
			updateButtons();

			var count = pool.length;
			var targetIdx = findTargetIndex(step.winnerName);

			// Defensive fallback if target somehow missing
			if (count === 0 || targetIdx === -1) {
				drawWheel();
				showReveal(step);
				return;
			}

			var sliceAngle = TWO_PI / count;
			// Land cleanly inside the middle 64% of the winning slice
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

			function frame(ts) {
				if (startTime === null) startTime = ts;
				var elapsed = ts - startTime;
				var t = Math.min(1, elapsed / durationMs);
				// Smooth deceleration (easeOutQuart-ish)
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
					rafId = null;
					rotation = targetRot;
					highlightIndex = targetIdx;
					drawWheel();
					showReveal(step);
				}
			}

			rafId = requestAnimationFrame(frame);
		}

		function finishAll() {
			cancelTimers();
			pendingRemovalStep = null;
			status = 'done';
			if (typeof onCompleteCb === 'function') {
				onCompleteCb();
			}
		}

		function handleNextClick() {
			sound.unlock();
			if (status === 'spinning') return;
			if (status === 'revealed') {
				if (stepIndex < queue.length - 1) {
					applyPendingRemoval();
					stepIndex += 1;
					spinCurrentStep();
				} else {
					finishAll();
				}
			} else if (status === 'idle') {
				spinCurrentStep();
			}
		}

		function handleSkipClick() {
			finishAll();
		}

		function handleBackClick() {
			cancelTimers();
			pendingRemovalStep = null;
			status = 'idle';
			if (typeof onBackCb === 'function') {
				onBackCb();
			}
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

		// Wire event listeners once
		if (els.nextBtn) els.nextBtn.addEventListener('click', handleNextClick);
		if (els.skipBtn) els.skipBtn.addEventListener('click', handleSkipClick);
		if (els.backBtn) els.backBtn.addEventListener('click', handleBackClick);
		if (els.muteBtn) els.muteBtn.addEventListener('click', handleMuteClick);
		if (canvas) {
			canvas.addEventListener('click', function () {
				if (status === 'revealed' || status === 'idle') {
					handleNextClick();
				}
			});
		}
		global.addEventListener('resize', handleResize);
		updateMuteUI();

		return {
			start: function (options) {
				cancelTimers();
				sound.unlock();
				pool = (options.initialCandidates || []).slice();
				queue = (options.drawQueue || []).slice();
				stepIndex = 0;
				drawnRecords = [];
				rotation = 0;
				highlightIndex = -1;
				pendingRemovalStep = null;
				status = 'idle';
				onCompleteCb = options.onComplete || null;
				onBackCb = options.onBack || null;

				if (els.candidatesInfo) {
					els.candidatesInfo.textContent = options.candidatesSummaryText || '';
				}
				if (els.candidatesWarn) {
					els.candidatesWarn.textContent = options.warningText || '';
					els.candidatesWarn.style.display = options.warningText ? 'inline' : 'none';
				}

				hideReveal();
				renderDrawnHistory();
				updateStatusUI();
				updateButtons();
				resizeCanvas();
				spinCurrentStep();
			},
			stop: function () {
				cancelTimers();
				pendingRemovalStep = null;
				status = 'idle';
			},
			// Exposed helpers for verification / inspection
			getState: function () {
				var curIdx = getSliceIndexAtPointer(rotation, pool.length);
				return {
					status: status,
					stepIndex: stepIndex,
					totalSteps: queue.length,
					poolLength: pool.length,
					pointerIndex: curIdx,
					pointerName: curIdx >= 0 ? pool[curIdx] : null,
					denseMode: pool.length > DENSE_TEXT_THRESHOLD,
					muted: sound.isMuted(),
					logicalSize: logicalSize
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
