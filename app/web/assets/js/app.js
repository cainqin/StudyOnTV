(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var all = function (selector) { return Array.prototype.slice.call(document.querySelectorAll(selector)); };
  var state = { screen: '', round: null, config: {}, learning: {}, busy: false, selected: [], version: 0, awaiting: false, reviewed: false, review: null, draft: null, flow: '', tier: 0, challenge: null, result: null, retry: null, unlock: { minutes: 30, mode: 'unlock' } };
  var toastTimer, nextTimer, taps = 0, lastTap = 0, upTaps = 0, lastUpTap = 0;
  function nativeCall(name, args) {
    var bridge = window.SOTVNative;
    try { if (bridge && typeof bridge[name] === 'function') return bridge[name].apply(bridge, args || []); } catch (e) {}
    return null;
  }
  function request(path, body, callback) {
    var xhr = new XMLHttpRequest(), finished = false;
    function done(error, value) { if (finished) return; finished = true; callback(error, value); }
    xhr.open(body ? 'POST' : 'GET', path, true);
    xhr.timeout = 8000;
    xhr.setRequestHeader('Content-Type', 'application/json');
    xhr.setRequestHeader('X-Device-Token', nativeCall('apiToken') || '');
    xhr.onreadystatechange = function () {
      if (xhr.readyState !== 4) return;
      var data;
      try { data = JSON.parse(xhr.responseText); } catch (e) { return done('连接设备失败'); }
      if (xhr.status < 200 || xhr.status >= 300 || data.error) return done(data.message || '请求失败，请重试');
      done(null, data);
    };
    xhr.onerror = function () { done('连接设备失败'); };
    xhr.ontimeout = function () { done('连接超时，请重试'); };
    xhr.send(body ? JSON.stringify(body) : null);
  }
  function toast(value) {
    var box = $('toast');
    if (!box) { box = document.createElement('div'); box.id = 'toast'; document.body.appendChild(box); }
    box.textContent = value; box.className = 'toast show';
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () { box.className = 'toast'; }, 3000);
  }
  function show(screen) {
    all('.screen').forEach(function (el) { el.className = 'screen'; });
    $('screen-' + screen).className = 'screen active';
    state.screen = screen;
    if (screen !== 'lock') state.watchScreen = false;
    document.body.className = 'on-' + screen;
  }
  function pill() {
    var c = state.config, st = state.learning;
    var left = Math.max(0, (c.roundsPerDay || 3) - (st.roundsDoneToday || 0));
    if (st.override && st.override.mode === 'unlock') { $('topPill').textContent = '家长已解锁 · ' + left2(st.override.remainingSeconds); return; }
    if (st.override && st.override.mode === 'indefinite') { $('topPill').textContent = '管控已关闭'; return; }
    if (st.free) { $('topPill').textContent = '自由时段'; return; }
    if (c.challengeFlowEnabled && st.challenge) {
      var ch = st.challenge, remSecC = st.remainingSeconds || 0;
      var remC = remSecC > 0 ? '剩 ' + clockText(remSecC) : '';
      var parts = [];
      if (remC) parts.push(remC);
      parts.push('今日挑战 ' + (ch.attemptsToday || 0) + '/' + (ch.maxAttempts || 3));
      if (ch.wrongRemaining > 0) parts.push('错题 ' + ch.wrongRemaining);
      $('topPill').textContent = parts.join(' · ');
      return;
    }
    var remSec = st.remainingSeconds || 0;
    var remStr = remSec > 0 ? '剩 ' + clockText(remSec) + ' · ' : '';
    $('topPill').textContent = remStr + '还剩 ' + left + ' 组' + (st.extraPool > 0 ? ' · 加练池 ' + st.extraPool + ' 题' : '');
  }
  function clockText(value) {
    var total = Math.max(0, Math.floor(value || 0));
    var hours = Math.floor(total / 3600);
    var minutes = Math.floor((total % 3600) / 60);
    var seconds = total % 60;
    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
    return hours > 0
      ? hours + '小时' + minutes + '分' + pad(seconds) + '秒'
      : minutes + '分' + pad(seconds) + '秒';
  }
  function left2(seconds) {
    return '还剩 ' + clockText(seconds);
  }
  function loadState(callback) {
    request('/api/state', null, function (error, result) {
      if (!error) { state.config = result.config; state.learning = result.learning; state.challenge = (result.learning && result.learning.challenge) || null; pill(); applyTheme(result.config.theme); }
      if (callback) callback(error, result);
    });
  }
  function start() {
    if (state.busy) return;
    state.busy = true;
    request('/api/quiz/start', {}, function (error, result) {
      state.busy = false;
      state.watchScreen = false;
      if (error) {
        show('quiz'); $('qText').textContent = error;
        $('qOptions').innerHTML = '<button class="btn btn-primary focusable" data-action="retry">重试</button>';
        return;
      }
      state.learning = result.status || state.learning;
      state.challenge = (state.learning && state.learning.challenge) || state.challenge;
      pill();
      if (result.home) { home(); return; }
        if (result.cleared) { showReward(result.rewardMinutes, '错题已清完', result); return; }
      if (result.failed) { showRetryFailed(result); return; }
      if (result.flow === 'learn' || result.flow === 'challenge' || result.flow === 'retry' || result.phase === 'retry') { handleFlowStart(result); return; }
      if (result.pending) return pending(result.reviewId);
      if (result.reviewed) return reviewed(result);
      state.awaiting = false; state.reviewed = false;
      if (result.blocked) return lock(result.blocked);
      if (result.free) { showFree(); return; }
      if (result.watching) {
        state.lockReason = '';
        state.watchScreen = true;
        state.watchLeft = Math.max(0, Math.floor(state.learning.remainingSeconds || 0));
        state.watchAt = Date.now();
        show('lock'); $('lockTitle').textContent = '已解锁使用时间';
        $('lockDesc').textContent = '还可以使用 ' + clockText(state.watchLeft);
        icon($('lockIcon'), 'check'); $('lockNote').textContent = '';
        $('lockActions').innerHTML = '<button class="btn btn-primary focusable" data-action="home">返回桌面</button>';
        focusDefault(); return;
      }
      state.round = result; state.flow = '';
      show('quiz'); renderQuestion();
    });
  }
  function flowEnabled() { return !!(state.config && state.config.challengeFlowEnabled); }
  function challengeInfo() { return state.challenge || (state.learning && state.learning.challenge) || {}; }
  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function joined(list, type) {
    var values = (list || []).map(function (v) { return String(v == null ? '' : v).trim(); }).filter(function (v) { return v; });
    return values.join(type === 'text' ? ' / ' : '、');
  }
  function retryRoundOf(result) {
    return {
      id: result.roundId, nonce: result.nonce, question: result.question,
      flow: 'retry', phase: 'retry', retryRound: result.retryRound,
      remaining: result.remaining, tierMinutes: result.tierMinutes
    };
  }
  function handleFlowStart(result) {
    state.learning = result.status || state.learning;
    state.challenge = (state.learning && state.learning.challenge) || state.challenge;
    pill();
    if (result.flow === 'retry' || result.phase === 'retry') {
      state.flow = 'retry'; state.round = retryRoundOf(result); state.retry = result;
      show('quiz'); renderQuestion(); return;
    }
    if (result.flow === 'learn') {
      state.flow = 'learn'; state.round = result; state.tier = result.tierMinutes || state.tier;
      show('quiz'); renderQuestion(); return;
    }
    if (result.flow === 'challenge') {
      state.flow = 'challenge'; state.round = result; state.tier = result.tierMinutes || state.tier;
      show('quiz'); renderQuestion(); return;
    }
    if (result.home) home(); else if (result.blocked) lock(result.blocked);
  }
  function startFlow(flow, tier, useLearnSet) {
    if (state.busy) return;
    state.busy = true;
    request('/api/quiz/start', { flow: flow, tierMinutes: tier, useLearnSet: !!useLearnSet }, function (error, result) {
      state.busy = false;
      if (error) { toast(error); return; }
      state.learning = result.status || state.learning;
      state.challenge = (state.learning && state.learning.challenge) || state.challenge;
      pill();
      if (result.blocked) {
        if (result.blocked === 'challenge_attempts') lock('challenge_attempts');
        else if (result.blocked === 'tier_attempts') { toast(result.message || '本档位今日挑战次数已用完，请选择其他档位'); home(); }
        else toast(result.message || '当前不可开始挑战');
        if (result.blocked === 'tier_unavailable' || result.blocked === 'learning_required') home();
        return;
      }
      if (result.free || result.watching || result.home) { start(); return; }
      handleFlowStart(result);
    });
  }
  function home() {
    state.round = null; state.flow = ''; state.busy = false; state.result = null;
    show('home'); window.scrollTo(0, 0);
    var ch = challengeInfo();
    var tiers = ch.tiers || [];
    var attemptsOver = (ch.attemptsToday || 0) >= (ch.maxAttempts || 3);
    if (!tiers.some(function (t) { return t.minutes === state.tier && (t.learnAvailable || t.available); })) {
      var first = tiers.filter(function (t) { return t.learnAvailable || t.available; })[0];
      state.tier = first ? first.minutes : 0;
    }
    var anyLearn = tiers.some(function (t) { return t.learnAvailable; });
    var anyAvailable = tiers.some(function (t) { return t.available; });
    $('homeTitle').textContent = anyLearn ? (attemptsOver ? '今日挑战次数已用完' : anyAvailable ? '选择挑战档位' : '今日可挑战档位已用完') : '题库不足，暂不可挑战';
    $('homeDesc').textContent = anyLearn
      ? (attemptsOver ? '还可以先学习或看错题，奖励挑战明天再来。' : anyAvailable ? '先选奖励时间，再决定是否先学习；全部答对才能解锁。' : '每个档位今日次数已用完，仍可学习或看错题。')
      : '当前答题范围没有足够题目，请在家长面板调整题库或答题范围。';
    var grid = $('tierGrid'); grid.innerHTML = '';
    tiers.forEach(function (t) {
      var enabled = !!t.learnAvailable;
      var button = document.createElement('button');
      button.className = 'tier-card' + (enabled ? ' focusable' : '') + (state.tier === t.minutes ? ' selected' : '');
      button.setAttribute('data-action', 'tier');
      button.setAttribute('data-tier', String(t.minutes));
      if (!enabled) button.setAttribute('aria-disabled', 'true');
      var reason = t.reason === 'questions' ? '题库不足' : t.reason === 'tier_attempts' ? '本档今日次数用完，仍可学习' : (t.reason === 'attempts' ? '挑战次数用完，仍可学习' : '');
      button.innerHTML = '<span class="tier-minutes">' + t.minutes + ' 分钟</span>' +
        '<span class="tier-questions">' + t.questions + ' 题 · 全部答对</span>' +
        '<span class="tier-attempts">本档 ' + (t.attemptsToday || 0) + '/' + (t.maxAttempts || 2) + ' 次</span>' +
        (reason ? '<span class="tier-reason">' + reason + '</span>' : '');
      grid.appendChild(button);
    });
    var actions = $('homeActions'); actions.innerHTML = '';
    var selected = tiers.filter(function (t) { return t.minutes === state.tier && t.learnAvailable; })[0];
    if (selected && selected.learnAvailable) {
      var learn = document.createElement('button');
      learn.className = 'btn btn-ghost focusable'; learn.setAttribute('data-action', 'learn');
      learn.textContent = '先学习 ' + selected.questions + ' 题';
      actions.appendChild(learn);
      if (selected.available) {
        var direct = document.createElement('button');
        direct.className = 'btn btn-primary focusable'; direct.setAttribute('data-action', 'challenge');
        direct.textContent = '直接挑战';
        actions.appendChild(direct);
        if (ch.learnSet && ch.learnSet.tierMinutes === selected.minutes && ch.learnSet.count === selected.questions) {
          var resume = document.createElement('button');
          resume.className = 'btn btn-ghost focusable'; resume.setAttribute('data-action', 'challenge-learn');
          resume.textContent = '挑战已学题组';
          actions.appendChild(resume);
        }
      }
    }
    if ((ch.wrongRemaining || 0) > 0) {
      var wrong = document.createElement('button');
      wrong.className = 'btn btn-ghost focusable'; wrong.setAttribute('data-action', 'wrong-list');
      wrong.textContent = '错题挑战 / 练习（' + ch.wrongRemaining + '）';
      actions.appendChild(wrong);
    }
    var english = document.createElement('button');
    english.className = 'btn btn-ghost focusable'; english.setAttribute('data-action', 'english');
    english.textContent = '英语背诵';
    actions.appendChild(english);
    if (!isTv()) {
      var unlock = document.createElement('button');
      unlock.className = 'btn btn-ghost focusable'; unlock.setAttribute('data-action', 'unlock-open');
      unlock.textContent = '家长临时解锁';
      actions.appendChild(unlock);
    }
    if ((state.learning.remainingSeconds || 0) > 0) {
      var use = document.createElement('button');
      use.className = 'btn btn-primary focusable'; use.setAttribute('data-action', 'home');
      use.textContent = '去使用（' + clockText(state.learning.remainingSeconds) + '）';
      actions.appendChild(use);
    }
    var note = '今日已挑战 ' + (ch.attemptsToday || 0) + ' / ' + (ch.maxAttempts || 3) + ' 次';
    if ((ch.todayUsedMs || 0) > 0) note += ' · 累计 ' + clockText((ch.todayUsedMs || 0) / 1000);
    if ((ch.todayAvgMs || 0) > 0) note += ' · 平均 ' + clockText((ch.todayAvgMs || 0) / 1000);
    if (state.learning.remainingSeconds > 0) note += ' · 可用 ' + clockText(state.learning.remainingSeconds);
    if (ch.learnSet) note += ' · 已同步 ' + ch.learnSet.count + ' 题学习组';
    if ((ch.wrongRemaining || 0) > 0) note += ' · 有 ' + ch.wrongRemaining + ' 道错题，可点「错题挑战 / 练习」';
    $('homeNote').textContent = note;
    focusDefault();
  }
  function correctOf(item) {
    if (item.correctTexts && item.correctTexts.length) return joined(item.correctTexts, item.type);
    if (item.type === 'text') return joined(item.answers, 'text');
    if (item.type === 'boolean') return item.k === 0 ? '正确' : '错误';
    var indices = item.type === 'multiple' ? (item.correctIndices || []) : [item.k];
    return joined(indices.map(function (i) { return (item.a || [])[i]; }), 'single');
  }
  function userOf(item) {
    if (item.userTexts && item.userTexts.length) return joined(item.userTexts, item.type);
    if (item.userText) return item.userText;
    if (item.lastAnswer) {
      try {
        var saved = JSON.parse(item.lastAnswer);
        if (saved.text) return saved.text;
        if (saved.selections) return joined(saved.selections.map(function (i) { return (item.a || [])[i]; }), 'single');
      } catch (e) {}
    }
    return '未记录';
  }
  function wrongCards(items) {
    if (!items || !items.length) return '<p class="home-desc">没有待练习的错题。</p>';
    return items.map(function (item) {
      return '<div class="wrong-card">' +
        '<div class="wrong-q">' + escapeHtml(item.q) + '</div>' +
        '<div class="wrong-row bad"><b>你的答案：</b>' + escapeHtml(userOf(item)) + '</div>' +
        '<div class="wrong-row ok"><b>正确答案：</b>' + escapeHtml(correctOf(item)) + '</div>' +
        (item.tip ? '<div class="wrong-tip">解析：' + escapeHtml(item.tip) + '</div>' : '') +
        '</div>';
    }).join('');
  }
  function showChallengeResult(result) {
    state.learning = result.status || state.learning;
    state.challenge = (state.learning && state.learning.challenge) || state.challenge;
    state.round = null; state.flow = ''; state.busy = false; pill();
    if (result.allCorrect) { showReward(result.rewardMinutes, '挑战完成', result); return; }
    var summary = result.summary || {};
    show('result'); window.scrollTo(0, 0);
    $('resultEyebrow').textContent = '挑战结果';
    $('resultTitle').textContent = '答对 ' + (summary.correct || 0) + ' / ' + (summary.total || 0) + ' 题';
    $('resultDesc').textContent = '全部答对才能解锁。点上方「错题挑战」清完错题，或重新挑战。' +
      (result.mainDurationMs || result.durationMs ? ' 本轮答题用时 ' + clockText((result.mainDurationMs || result.durationMs) / 1000) + '。' : '');
    $('wrongList').innerHTML = wrongCards(summary.wrong);
    $('resultActions').innerHTML = '<button class="btn btn-primary focusable" data-action="retry-start">错题挑战</button>' +
      '<button class="btn btn-ghost focusable" data-action="restart">重新挑战</button>';
    if (window.SOTV_MATH) window.SOTV_MATH($('wrongList'));
    focusDefault();
  }
  function showRetryFailed(result) {
    state.learning = result.status || state.learning;
    state.challenge = (state.learning && state.learning.challenge) || state.challenge;
    state.round = null; state.flow = ''; state.busy = false; pill();
    show('result'); window.scrollTo(0, 0);
    $('resultEyebrow').textContent = '挑战失败';
    $('resultTitle').textContent = '5 轮内没有清完错题';
    $('resultDesc').textContent = '本轮奖励作废。可以先看错题，再重新挑战。' +
      (result.durationMs ? ' 本次挑战总用时 ' + clockText(result.durationMs / 1000) + '。' : '');
    $('wrongList').innerHTML = wrongCards(result.wrong);
    $('resultActions').innerHTML = '<button class="btn btn-primary focusable" data-action="wrong-list">错题练习</button>' +
      '<button class="btn btn-ghost focusable" data-action="restart">重新挑战</button>';
    if (window.SOTV_MATH) window.SOTV_MATH($('wrongList'));
    focusDefault();
  }
  function showLearningDone(result) {
    var summary = result.summary || {};
    state.learning = result.status || state.learning;
    state.challenge = (state.learning && state.learning.challenge) || state.challenge;
    state.round = null; state.flow = ''; state.busy = false; pill();
    show('result'); window.scrollTo(0, 0);
    $('resultEyebrow').textContent = '学习完成';
    $('resultTitle').textContent = '已学习 ' + (summary.studied || summary.total || 0) + ' 题';
    $('resultDesc').textContent = '本题组已同步，去挑战时就是这 ' + (summary.total || summary.studied || 0) + ' 题（顺序会打乱）。';
    $('wrongList').innerHTML = '';
    var tier = summary.tierMinutes || state.tier;
    var ch = challengeInfo();
    var tierInfo = (ch.tiers || []).filter(function (t) { return t.minutes === tier; })[0];
    var canChallenge = (ch.attemptsToday || 0) < (ch.maxAttempts || 3) && (!tierInfo || tierInfo.available);
    $('resultActions').innerHTML = (canChallenge
      ? '<button class="btn btn-primary focusable" data-action="challenge-learn" data-tier="' + tier + '">去挑战这组题</button>'
      : '') + '<button class="btn btn-ghost focusable" data-action="back-home">返回任务中心</button>';
    focusDefault();
  }
  function showReward(minutes, title, time) {
    state.round = null; state.flow = ''; state.busy = false; state.watchScreen = false;
    show('lock'); icon($('lockIcon'), 'check');
    $('lockTitle').textContent = title || '已解锁使用时间';
    $('lockDesc').textContent = '还可以使用 ' + clockText((minutes || 0) * 60);
    var note = '';
    if (time && time.durationMs) {
      note = '本次挑战用时 ' + clockText(time.durationMs / 1000);
      if (time.retryDurationMs > 0) note += '（主答题 ' + clockText(time.mainDurationMs / 1000) + ' + 错题 ' + clockText(time.retryDurationMs / 1000) + '）';
    }
    $('lockNote').textContent = note;
    $('lockActions').innerHTML = '<button class="btn btn-primary focusable" data-action="back-home">继续挑战</button>' +
      '<button class="btn btn-ghost focusable" data-action="home">返回桌面</button>';
    focusDefault();
    if (!flowEnabled()) {
      window.setTimeout(function () { if (state.screen === 'lock') nativeCall('resumePrevious'); }, 2500);
    }
  }
  function exitLearning() {
    var isLearn = state.flow === 'learn';
    var isRetry = state.flow === 'retry';
    if (state.busy || (!isLearn && !isRetry)) return;
    var message = isLearn
      ? '退出学习？本题组的学习进度会清除，下次需要重新学习。'
      : '退出错题挑战？本轮奖励将作废，错题会保留，之后可以重新挑战。';
    if (!window.confirm(message)) return;
    state.busy = true;
    request('/api/quiz/abandon', {}, function (error, result) {
      state.busy = false;
      if (error) { toast(error); return; }
      state.learning = result.status || state.learning;
      state.challenge = (state.learning && state.learning.challenge) || state.challenge;
      state.round = null; state.flow = ''; state.selected = []; state.draft = null;
      hideFeedback(); pill();
      toast(isLearn ? '已退出学习' : '已退出错题挑战');
      home();
    });
  }
  function nextLearning() {
    if (state.busy || state.flow !== 'learn') return;
    state.busy = true;
    request('/api/quiz/learn/next', {}, function (error, result) {
      state.busy = false;
      if (error) { toast(error); return; }
      state.learning = result.status || state.learning;
      state.challenge = (state.learning && state.learning.challenge) || state.challenge;
      pill();
      if (result.finished) { showLearningDone(result); return; }
      state.round = result; state.selected = []; state.draft = null;
      renderQuestion();
    });
  }
  function retryStart() {    if (state.busy) return;
    state.busy = true;
    request('/api/quiz/retry/start', {}, function (error, result) {
      state.busy = false;
      if (error) { toast(error); return; }
      if (result.cleared) { state.learning = result.status || state.learning; showReward(result.rewardMinutes, '错题已清完', result); return; }
      if (result.failed) { showRetryFailed(result); return; }
      handleFlowStart(result);
    });
  }
  function wrongPractice() {
    if (state.busy) return;
    state.busy = true;
    request('/api/quiz/wrong?limit=200', null, function (error, result) {
      state.busy = false;
      if (error) { toast(error); return; }
      state.round = null; state.flow = '';
      show('wrong'); window.scrollTo(0, 0);
      $('wrongItems').innerHTML = wrongCards(result.items);
      $('wrongActions').innerHTML = '<button class="btn btn-primary focusable" data-action="back-home">返回任务中心</button>';
      if (window.SOTV_MATH) window.SOTV_MATH($('wrongItems'));
      focusDefault();
    });
  }
  function renderQuestion() {
    var round = state.round, item = round.question;
    if (window._pendingInput) { state.draft = { nonce: round.nonce, text: window._pendingInput.text || '', drawing: window._pendingInput.drawing || '' }; window._pendingInput = null; }
    else if (!state.draft || state.draft.nonce !== round.nonce) state.draft = { nonce: round.nonce, text: '', drawing: '' };
    state.selected = [];
    $('studyPanel').className = 'study-panel';
    $('qText').textContent = item.q;
    var isLearn = state.flow === 'learn', isChallenge = state.flow === 'challenge', isRetry = state.flow === 'retry';
    var exit = $('learnExit');
    if (exit) {
      exit.style.display = (isLearn || isRetry) ? '' : 'none';
      exit.textContent = isLearn ? '退出学习' : '退出错题';
    }
    if (isLearn || isChallenge) {
      $('qIndex').textContent = isLearn ? (round.studied || round.index || 1) : Math.min((round.answered || 0) + 1, round.target || 0);
      $('qTotal').textContent = ' / ' + (round.target || 0);
      $('qMode').textContent = (isLearn ? '知识学习' : '挑战') + ' · ' + (round.tierMinutes || 0) + ' 分钟档 · ' + (round.target || 0) + ' 题';
      $('qPool').textContent = isChallenge ? '全部答对才能解锁' : '';
      $('qDots').textContent = '';
    } else if (isRetry) {
      $('qIndex').textContent = '第 ' + (round.retryRound || 1) + ' 轮';
      $('qTotal').textContent = ' · 剩余 ' + (round.remaining || 0) + ' 题';
      $('qMode').textContent = '错题继续挑战';
      var retryLimit = +(state.config.wrongRetryMaxRounds || 0);
      $('qPool').textContent = retryLimit > 0
        ? '答错会保留到下一轮，最多 ' + retryLimit + ' 轮'
        : '答错会保留到下一轮，不限次数，全部答对后发放奖励';
      $('qDots').textContent = '';
    } else {
      $('qIndex').textContent = round.mode === 'streak' ? round.streak : round.mode === 'practice' ? round.answered + 1 : Math.min(round.answered + 1, round.target);
      $('qTotal').textContent = round.mode === 'practice' ? ' 题' : ' / ' + round.target;
      $('qMode').textContent = (round.extra ? '加练任务' : round.mode === 'streak' ? '连续答对' : round.mode === 'practice' ? '自由练习' : '本组任务') + ' · ' + new Array((item.difficulty || 2) + 1).join('★');
      $('qPool').textContent = round.extraPool > 0 ? '加练池还剩 ' + round.extraPool + ' 题' : '';
      $('qDots').textContent = round.mode === 'streak' ? '连续答对 ' + round.streak + ' 题' : '';
    }
    var qLength = (item.q || '').length;
    $('qText').className = 'question' + (qLength > 120 ? ' longer' : qLength > 56 ? ' long' : '');
    try { if (isTv() && window.localStorage.getItem('sotv_tts') === '1') { nativeCall('readAloud', [item.q]); } } catch (e) {}
    if (isLearn) {
      var learnOptions = $('qOptions'); learnOptions.innerHTML = '';
      var learnLongest = 0;
      (item.a || []).forEach(function (value) { learnLongest = Math.max(learnLongest, String(value).length); });
      learnOptions.className = 'options' + ((item.a || []).length > 4 ? ' many' : '') + (learnLongest > 26 ? ' wordy' : '');
      (item.a || []).forEach(function (value, index) {
        var visible = document.createElement('div');
        visible.className = 'option answered no-letter' + (((item.correctIndices || []).indexOf(index) >= 0) ? ' right' : '');
        var label = document.createElement('span'); label.className = 'opt-text'; label.textContent = value;
        visible.appendChild(label); learnOptions.appendChild(visible);
      });
      $('studyPanel').className = 'study-panel show';
      $('studyAnswer').textContent = '正确答案：' + (joined(item.correctTexts, item.type) || correctOf(item));
      $('studyTip').textContent = item.tip ? '解析：' + item.tip : '';
      $('learnNext').textContent = (round.studied || 1) >= (round.target || 1) ? '完成学习' : '下一题';
      $('qPool').textContent = '看完答案后点「下一题」，不需要作答';
      if (window.SOTV_MATH) { window.SOTV_MATH($('qOptions')); window.SOTV_MATH($('studyAnswer')); window.SOTV_MATH($('studyTip')); }
      $('qFeedback').className = 'feedback';
      if (isTv()) {
        var focusList = focusables();
        for (var fi = 0; fi < focusList.length; fi++) if (focusList[fi] === $('learnNext')) { setFocus(fi); break; }
      } else if ($('learnNext')) $('learnNext').focus();
      return;
    }
    var options = $('qOptions'); options.innerHTML = '';
    var longest = 0;
    (item.a || []).forEach(function (value) { longest = Math.max(longest, String(value).length); });
    options.className = 'options' + ((item.a || []).length > 4 ? ' many' : '') + (longest > 26 ? ' wordy' : '');
    if (item.type === 'text' || item.type === 'subjective') {
      var input = document.createElement('textarea'); input.id = 'writtenAnswer'; input.className = 'written-answer';
      input.placeholder = item.type === 'subjective' ? '写下您的思路和答案…' : '请输入答案'; input.maxLength = 10000; input.autocomplete = 'off'; input.rows = 4;
      input.value = state.draft.text;
      input.oninput = function () { state.draft.text = input.value; };
      if (isTv()) {
        // 遥控器无法直接在网页输入框里打字：按 OK 打开原生输入框（可调出系统输入法 / 语音）
        input.readOnly = true; input.className += ' focusable'; input.setAttribute('data-action', 'type-answer');
        input.placeholder = '按 OK 键输入答案';
      }
      options.appendChild(input);
      var tools = document.createElement('div'); tools.className = 'input-tools';
      if (!isTv()) {
        tools.innerHTML = '<button class="btn btn-ghost focusable" data-action="voice">语音输入</button><button class="btn btn-ghost focusable" data-action="handwrite">手写作答</button>';
        options.appendChild(tools);
      }
      if (state.draft.drawing) {
        var image = document.createElement('img'); image.className = 'drawing-preview'; image.src = state.draft.drawing; options.appendChild(image);
        var clear = document.createElement('button'); clear.className = 'btn btn-ghost focusable'; clear.setAttribute('data-action', 'clear-drawing'); clear.textContent = '清除手写'; options.appendChild(clear);
      }
      if (isTv()) { var readBtn = document.createElement('button'); readBtn.className = 'btn btn-ghost focusable'; readBtn.setAttribute('data-action', 'read-aloud'); readBtn.textContent = '朗读题目'; options.appendChild(readBtn); }
    addSubmit(options, '提交答案');
    } else {
      item.a.forEach(function (value, index) {
        var button = document.createElement('button'); button.className = 'option focusable';
        button.setAttribute('data-opt', index);
        var letter = document.createElement('span'); letter.className = 'letter'; letter.textContent = String.fromCharCode(65 + index);
        var label = document.createElement('span'); label.className = 'opt-text'; label.textContent = value;
        button.appendChild(letter); button.appendChild(label); options.appendChild(button);
      });
      if (item.type === 'multiple') addSubmit(options, '确认所选答案');
    }
    window.SOTV_MATH($('qText')); window.SOTV_MATH(options);
    focusDefault();
  }
  function addSubmit(parent, value) {
    var button = document.createElement('button'); button.className = 'btn btn-primary focusable answer-submit';
    button.setAttribute('data-action', 'submit'); button.textContent = value; parent.appendChild(button);
  }
  function choose(index) {
    if (state.busy || !state.round) return;
    if (state.round.question.type === 'multiple') {
      var pos = state.selected.indexOf(index);
      if (pos < 0) state.selected.push(index); else state.selected.splice(pos, 1);
      all('#qOptions [data-opt]').forEach(function (el) {
        el.classList.toggle('selected', state.selected.indexOf(+el.getAttribute('data-opt')) >= 0);
      });
    } else { state.selected = [index]; submit(); }
  }
  function highlight(result) {
    all('#qOptions [data-opt]').forEach(function (el) {
      var i = +el.getAttribute('data-opt');
      if ((result.correctIndices || []).indexOf(i) >= 0) el.className += ' right';
      else if (state.selected.indexOf(i) >= 0) el.className += ' wrong';
    });
  }
  function submit() {
    if (state.busy || !state.round) return;
    var round = state.round, item = round.question, written = $('writtenAnswer');
    if (written ? (!written.value.trim() && !(state.draft && state.draft.drawing)) : !state.selected.length) { toast('请先填写或选择答案'); return; }
    state.busy = true;
    var body = { roundId: round.id, nonce: round.nonce, selections: state.selected, text: written ? written.value : '', drawing: state.draft ? state.draft.drawing : '' };
    if (state.flow === 'challenge') {
      request('/api/quiz/answer', body, function (error, result) {
        state.busy = false;
        if (error) { toast(error); return; }
        if (result.blocked) { lock(result.blocked); return; }
        state.learning = result.status || state.learning;
        state.challenge = (state.learning && state.learning.challenge) || state.challenge;
        pill();
        if (result.finished) {
          if (result.summary) showChallengeResult(result); else start();
          return;
        }
        if (result.next) { state.round = result.next; state.selected = []; state.draft = null; renderQuestion(); }
        else start();
      });
      return;
    }
    if (state.flow === 'retry') {
      request('/api/quiz/retry/answer', body, function (error, result) {
        state.busy = false;
        if (error) { toast(error); return; }
        state.learning = result.status || state.learning;
        state.challenge = (state.learning && state.learning.challenge) || state.challenge;
        pill();
      if (result.cleared) { showReward(result.rewardMinutes, '错题已清完', result); return; }
        if (result.failed) { showRetryFailed(result); return; }
        state.feedback = result;
        state.nextRound = result.question ? retryRoundOf(result) : null;
        highlight(result);
        showFeedback(result, item, written);
      });
      return;
    }
    request('/api/quiz/answer', body, function (error, result) {
      state.busy = false;
      if (error) { toast(error); return; }
      if (result.pending) { pending(result.reviewId); return; }
      if (result.blocked) { lock(result.blocked); return; }
      state.learning = result.status || state.learning;
      state.challenge = (state.learning && state.learning.challenge) || state.challenge;
      pill();
      highlight(result);
      state.feedback = result;
      showFeedback(result, item, written);
      var auto = +state.config.autoNextSeconds || 0;
      if (auto > 0 && state.flow !== 'learn') nextTimer = window.setTimeout(proceed, auto * 1000);
    });
  }
  var PRAISE = ['太棒了！', '答对啦！', '完全正确！', '真厉害！', '好样的，继续保持！', '漂亮！你越来越熟练了'];
  var ENCOURAGE = ['没关系，记住正确答案就好', '差一点点，下一题加油！', '错误也是学习的一部分', '别灰心，再接再厉！'];
  function phrase(list, fallback) {
    var pool = (list && list.length ? list : fallback).filter(function (v) { return v && String(v).trim(); });
    if (!pool.length) pool = fallback;
    return String(pool[Math.floor(Math.random() * pool.length)]);
  }
  // 答题结果显示在题目下方（参考多邻国），孩子看完后自己按“继续”进入下一题（Issue #3）
  function showFeedback(result, item, written) {
    var box = $('qFeedback'), c = state.config, right = !!result.correct;
    var title = right ? phrase(c.praisePhrases, PRAISE) : phrase(c.encouragePhrases, ENCOURAGE);
    if (right && state.round && state.round.mode !== 'practice' && result.next && result.next.streak >= 3) title = '连续答对 ' + result.next.streak + ' 题！' + title;
    var correct = joined(result.correctTexts, item.type);
    if (!correct) {
      if (result.answerTexts) correct = joined(result.answerTexts, item.type);
      else if (item.type === 'text' && result.answerText) correct = result.answerText;
      else if (result.correctIndices) correct = joined((result.correctIndices || []).map(function (i) { return (item.a || [])[i]; }), item.type);
    }
    var yours = joined(result.userTexts, item.type);
    if (!yours && result.userText) yours = result.userText;
    if (!yours && written) yours = written.value;
    var answer = '';
    if (!right) answer = '正确答案：' + (correct || '—') + (yours ? '　你的答案：' + yours : '');
    box.className = 'feedback show ' + (right ? 'is-right' : 'is-wrong');
    $('fbIcon').textContent = right ? '✓' : '!';
    $('fbTitle').textContent = title;
    $('fbAnswer').textContent = answer;
    $('fbTip').textContent = result.tip ? '解析：' + result.tip : '';
    var go = $('fbNext');
    go.textContent = (result.finished && state.flow === 'learn') ? '查看结果' : '继续';
    go.className = 'btn ' + (right ? 'btn-primary' : 'btn-danger') + ' focusable';
    if (window.SOTV_MATH) { window.SOTV_MATH($('fbAnswer')); window.SOTV_MATH($('fbTip')); }
    // 选项已经作答，焦点只留在“继续”上
    all('#qOptions .focusable').forEach(function (el) { el.classList.remove('focusable'); el.classList.add('answered'); });
    var list = focusables(); for (var i = 0; i < list.length; i++) if (list[i] === go) { setFocus(i); break; }
    if (!isTv()) go.focus();
  }
  function hideFeedback() { $('qFeedback').className = 'feedback'; state.feedback = null; }
  function proceed() {
    var result = state.feedback;
    if (!result) return;
    window.clearTimeout(nextTimer);
    hideFeedback();
    state.busy = false;
    if (state.flow === 'learn') {
      if (result.finished) { showLearningDone(result); return; }
      state.round = result.next; state.selected = []; state.draft = null; renderQuestion(); return;
    }
    if (state.flow === 'retry') {
      if (state.nextRound) { state.round = state.nextRound; state.nextRound = null; state.selected = []; state.draft = null; renderQuestion(); }
      return;
    }
    if (state.flow === 'challenge') return;
    if (state.screen !== 'quiz') return;
    if (result.finished) {
      state.round = null;
      if (result.passed) {
        if (result.status.reason) { lock(result.status.reason); toast('奖励已保存，达到可用时段后使用'); return; }
        show('lock'); $('lockTitle').textContent = '任务完成'; icon($('lockIcon'), 'check');
        $('lockDesc').textContent = '已解锁 ' + Math.round(result.rewardMinutes * 10) / 10 + ' 分钟'; $('lockNote').textContent = '';
        $('lockActions').innerHTML = '<button class="btn btn-primary focusable" data-action="resume">开始使用</button>';
        focusDefault();
        // 解锁后回到解题前正在看的应用，不要跳回桌面（#68 / #74）
        window.setTimeout(function () { if (state.screen === 'lock') nativeCall('resumePrevious'); }, 2500);
      } else { toast('本组未通过，再试一组'); start(); }
    } else { state.round = result.next; renderQuestion(); }
  }
  function reviewed(result) {
    state.awaiting = false; state.reviewed = true; state.review = result;
    show('lock'); icon($('lockIcon'), result.result.correct ? 'check' : 'pencil');
    $('lockTitle').textContent = '批改完成 · ' + result.score + ' 分';
    $('lockDesc').textContent = result.feedback || '已保存本次批改结果';
    $('lockNote').textContent = result.result.correct ? '本题通过' : '查看反馈后继续练习';
    $('lockActions').innerHTML = '<button class="btn btn-primary focusable" data-action="review-continue">' + (result.result.finished && result.result.passed ? '继续使用' : '继续答题') + '</button>';
    if (window.SOTV_MATH) window.SOTV_MATH($('lockDesc'));
    focusDefault();
  }
  function pending(id) {
    state.awaiting = true; state.reviewed = false;
    show('lock'); icon($('lockIcon'), 'check'); $('lockTitle').textContent = '答案已保存';
    $('lockDesc').textContent = '等待家长或 AI 批改，通过后继续任务';
    $('lockNote').textContent = '';
    $('lockActions').innerHTML = '<button class="btn btn-primary focusable" data-action="retry">查看批改结果</button><button class="btn btn-ghost focusable" data-action="skip-review">先跳过这题</button>';
    focusDefault();
  }
  function lock(reason) {
    state.lockReason = reason;
    state.watchScreen = false;
    show('lock'); state.round = null;
    if (reason === 'settings') {
      icon($('lockIcon'), 'hourglass');
      $('lockTitle').textContent = '管控期间暂不能打开系统设置';
      $('lockDesc').textContent = '家长验证后可临时进入，或返回学习页继续。';
      $('lockNote').textContent = '';
      $('lockActions').innerHTML = '<button class="btn btn-primary focusable" data-action="return-learning">返回学习页</button>';
      focusDefault(); return;
    }
    if (reason === 'locked') {
      var ov = state.learning.override || {};
      icon($('lockIcon'), 'lock');
      $('lockTitle').textContent = '家长已暂停使用';
      $('lockDesc').textContent = ov.remainingSeconds > 0 ? left2(ov.remainingSeconds) + '后自动恢复' : '需要使用时，请找家长解锁';
      $('lockNote').textContent = '';
      $('lockActions').innerHTML = unlockOpenButton();
      focusDefault(); return;
    }
    icon($('lockIcon'), reason === 'schedule' ? 'clock' : 'hourglass');
    $('lockTitle').textContent = reason === 'schedule' ? '还没到可用时间' : reason === 'rounds' ? '今天的任务已全部完成' : reason === 'challenge_attempts' ? '今日挑战次数已用完' : reason === 'quota' ? '今天的使用时间已用完' : '使用时间到了';
    var when = '';
    if (state.learning.nextAvailableAt) {
      var date = new Date(state.learning.nextAvailableAt);
      when = (date.getMonth() + 1) + ' 月 ' + date.getDate() + ' 日 ' + ('0' + date.getHours()).slice(-2) + ':' + ('0' + date.getMinutes()).slice(-2);
    }
    $('lockDesc').textContent = when ? '下次可用：' + when : reason === 'challenge_attempts' ? '今天已经挑战 ' + (challengeInfo().maxAttempts || 3) + ' 次，可以先去学习或看错题，明天再来。' : reason === 'timeup' ? '完成学习任务后才能使用设备' : '现在暂不可用';
    $('lockNote').textContent = state.config.allDay ? '' : '可用时段 ' + state.config.windowStart + ' — ' + state.config.windowEnd;
    if (reason === 'challenge_attempts' && flowEnabled()) {
      $('lockActions').innerHTML = '<button class="btn btn-primary focusable" data-action="back-home">返回任务中心</button>' + unlockOpenButton();
    } else {
      $('lockActions').innerHTML = (reason === 'timeup' ? '<button class="btn btn-primary focusable" data-action="retry">开始答题</button>' : '') + unlockOpenButton();
    }
    focusDefault();
  }
  function showFree() {
    // 自由时段 / 家长已临时解锁：显示锁屏页的“可用”状态（含取消临时解锁按钮）
    state.lockReason = '';
    var ov = state.learning.override;
    show('lock'); icon($('lockIcon'), 'check');
    $('lockTitle').textContent = ov && ov.mode === 'unlock' ? '家长已临时解锁' : '现在是自由时段';
    $('lockDesc').textContent = ov && ov.mode === 'unlock' ? left2(ov.remainingSeconds) + '，到时自动恢复学习规则' : '每天 ' + state.config.windowStart + ' — ' + state.config.windowEnd + ' 需要先完成学习任务，其余时间可以直接使用';
    $('lockNote').textContent = '';
    $('lockActions').innerHTML = '<button class="btn btn-primary focusable" data-action="home">返回桌面</button>' + unlockCancelButton();
    focusDefault();
  }
  /* ---------- 家长临时解锁（手机 / 平板，输入管理密码即时解锁，无需另一台电脑） ---------- */
  function unlockOpenButton() {
    if (isTv()) return '';
    return '<button class="btn btn-ghost focusable" data-action="unlock-open">家长临时解锁</button>';
  }
  function unlockCancelButton() {
    if (isTv()) return '';
    var ov = state.learning.override || {};
    if (ov.mode === 'unlock' || ov.mode === 'indefinite') {
      return '<button class="btn btn-ghost focusable" data-action="unlock-open" data-cancel="1">取消临时解锁</button>';
    }
    return '';
  }
  function openUnlock(cancel) {
    state.unlock.mode = cancel ? 'cancel' : 'unlock';
    state.unlock.minutes = 30;
    state.unlock.from = cancel ? 'free' : state.screen;   // 返回目标：free（取消解锁）/ lock / home
    state.unlock.fromReason = state.lockReason || '';
    $('unlockError').textContent = '';
    $('unlockPass').value = '';
    renderUnlock();
    show('unlock');
    try { $('unlockPass').focus(); } catch (e) {}
  }
  function renderUnlock() {
    var cancel = state.unlock.mode === 'cancel';
    $('unlockTitle').textContent = cancel ? '取消临时解锁' : '家长临时解锁';
    $('unlockDesc').textContent = cancel ? '输入管理密码，恢复学习规则。' : '输入管理密码，临时解锁设备使用时间，到点自动恢复学习规则。';
    $('unlockDurations').style.display = cancel ? 'none' : '';
    var minutes = state.unlock.minutes;
    $('unlockDurations').innerHTML = [15, 30, 60].map(function (m) {
      return '<button class="btn ' + (m === minutes ? 'btn-primary' : 'btn-ghost') + ' focusable" data-action="unlock-min" data-minutes="' + m + '">' + m + ' 分钟</button>';
    }).join('');
    $('unlockActions').innerHTML = '<button class="btn btn-ghost focusable" data-action="unlock-back">返回</button>' +
      '<button class="btn btn-primary focusable" data-action="unlock-submit">' + (cancel ? '确认取消' : '确认解锁') + '</button>';
  }
  function submitUnlock() {
    if (state.busy) return;
    var pass = ($('unlockPass').value || '').trim();
    if (pass.length < 6) { $('unlockError').textContent = '请输入 6–64 位管理密码'; return; }
    state.busy = true;
    $('unlockError').textContent = '';
    request('/api/unlock', { action: state.unlock.mode, passphrase: pass, minutes: state.unlock.minutes }, function (error, result) {
      state.busy = false;
      if (error) { $('unlockError').textContent = error; return; }
      state.learning = result.learning || state.learning;
      state.challenge = (state.learning && state.learning.challenge) || state.challenge;
      pill();
      toast(state.unlock.mode === 'cancel' ? '已恢复学习规则' : '已临时解锁 ' + state.unlock.minutes + ' 分钟');
      state.unlock.mode = 'unlock';
      start();
    });
  }
  function unlockBack() {
    $('unlockPass').value = '';
    $('unlockError').textContent = '';
    state.busy = false;
    if (state.unlock.from === 'home') { home(); return; }
    if (state.unlock.from === 'free') { showFree(); return; }
    lock(state.unlock.fromReason || 'timeup');
  }
  function pair() {
    var raw = nativeCall('lanInfo'), info;
    try { info = JSON.parse(raw); } catch (e) {}
    if (!info) { nativeCall('openParent'); return; }
    show('pair');
    if (!info.ip) { $('pairQr').textContent = '请先连接 WiFi'; $('pairUrl').textContent = '暂无局域网地址，学习功能可离线使用'; focusDefault(); return; }
    var url = 'http://' + info.ip + ':' + info.port + '/admin/';
    $('pairUrl').textContent = url;
    var qr = window.qrcode(0, 'M'); qr.addData(url); qr.make(); $('pairQr').innerHTML = qr.createImgTag(8, 8);
    focusDefault();
  }
  // 深色 / 浅色 / 跟随系统（电视系统的深色模式设置）
  function applyTheme(name) {
    if (name === 'light' || name === 'daylight') name = 'light';
    else if (name === 'system') { var info = {}; try { info = JSON.parse(nativeCall('deviceInfo') || '{}'); } catch (e) {} name = info.night === false ? 'light' : 'dark'; }
    else name = 'dark';
    if (document.documentElement.getAttribute('data-mode') === name) return;
    document.documentElement.setAttribute('data-mode', name);
    try { window.localStorage.setItem('sotv_mode', name); } catch (e) {}
  }
  // 用内联 SVG 代替 ⌛ 等字符：很多电视的字体里没有这些符号，会显示成空白
  var ICONS = {
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    hourglass: '<path d="M7 3h10M7 21h10M8 3c0 5 8 5 8 9s-8 4-8 9M16 3c0 5-8 5-8 9s8 4 8 9"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
    pencil: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>'
  };
  function icon(el, name) {
    el.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + ICONS[name] + '</svg>';
  }
  function isTv() { return document.documentElement.classList.contains('tv-device'); }
  function focusables() {
    var screen = document.querySelector('.screen.active');
    var list = screen ? Array.prototype.slice.call(screen.querySelectorAll('.focusable')) : [];
    // 右上角更新提示也要能用遥控器选中
    if ($('updateTip').className.indexOf('show') >= 0) list = list.concat(all('#updateTip .focusable'));
    return list.filter(function (el) { return el.offsetWidth > 0 || el.offsetHeight > 0; });
  }
  function reveal(el) {
    // 旧版电视 WebView 不支持 scrollIntoView({block}) 参数，手动滚动到可见
    var r = el.getBoundingClientRect(), h = window.innerHeight || document.documentElement.clientHeight;
    if (r.top < 0) window.scrollBy(0, r.top - 24); else if (r.bottom > h) window.scrollBy(0, r.bottom - h + 24);
  }
  function setFocus(index) {
    var list = focusables();
    all('.focused').forEach(function (el) { el.classList.remove('focused'); });
    if (list[index]) { list[index].classList.add('focused'); reveal(list[index]); state.focusKey = focusKey(list[index]); }
  }
  function focusKey(el) { return el.getAttribute('data-opt') !== null ? 'opt' + el.getAttribute('data-opt') : el.getAttribute('data-action') || el.id || ''; }
  function focusDefault() { if (isTv()) setFocus(0); }
  // 返回 true 表示焦点移动了；false 表示已到边缘（原生层据此判断“在最上方连按 ↑”打开家长入口）
  function move(dir) {
    var list = focusables(), index = -1, best = -1, score = 1e12;
    list.forEach(function (el, i) { if (el.classList.contains('focused')) index = i; });
    if (index < 0) { if (!list.length) return false; setFocus(0); return true; }
    var rect = list[index].getBoundingClientRect();
    list.forEach(function (el, i) {
      if (i === index) return;
      var r = el.getBoundingClientRect(), dx = r.left + r.width / 2 - rect.left - rect.width / 2, dy = r.top + r.height / 2 - rect.top - rect.height / 2;
      var primary = dir === 'left' ? -dx : dir === 'right' ? dx : dir === 'up' ? -dy : dy;
      var secondary = dir === 'left' || dir === 'right' ? Math.abs(dy) : Math.abs(dx);
      if (primary > 8 && primary + secondary * 1.8 < score) { score = primary + secondary * 1.8; best = i; }
    });
    if (best >= 0) { setFocus(best); return true; }
    return false;
  }
  function activate(el) {
    if (!el) el = document.querySelector('.screen.active .focused') || document.querySelector('.focused');
    if (!el) return;
    if (el.hasAttribute('data-opt')) return choose(+el.getAttribute('data-opt'));
    var action = el.getAttribute('data-action');
    if (action === 'submit') submit();
    if (action === 'next') proceed();
    if (action === 'tier') {
      if (el.getAttribute('aria-disabled') !== 'true') {
        state.tier = +el.getAttribute('data-tier') || 0;
        home();
      }
      return;
    }
    if (action === 'learn') { startFlow('learn', state.tier, false); return; }
    if (action === 'challenge') { startFlow('challenge', state.tier, false); return; }
    if (action === 'challenge-learn') { startFlow('challenge', +(el.getAttribute('data-tier') || state.tier), true); return; }
    if (action === 'retry-start') { retryStart(); return; }
    if (action === 'learn-exit') { exitLearning(); return; }
    if (action === 'learn-next') { nextLearning(); return; }
    if (action === 'restart') { home(); return; }
    if (action === 'wrong-list') { wrongPractice(); return; }
    if (action === 'back-home') { if (flowEnabled()) home(); else start(); return; }
    if (action === 'review-continue' && !state.busy) {
      state.busy = true;
      request('/api/quiz/review', { reviewId: state.review.reviewId }, function (error, result) {
        state.busy = false;
        if (error) { toast(error); return; }
        var finished = state.review.result.finished && state.review.result.passed;
        state.reviewed = false;
        if (finished && !result.status.reason && result.status.remainingSeconds > 0) nativeCall('resumePrevious');
        else start();
      });
    }
    if (action === 'voice' || action === 'handwrite') nativeCall('answerInput', [action === 'voice']);
    if (action === 'type-answer' && !state.busy) nativeCall('answerText', [state.draft ? state.draft.text : '', state.round ? state.round.question.q : '']);
    if (action === 'update-go') { var u = window.currentUpdate; if (u) nativeCall('installUpdate', [u.url, u.latest, u.notes || '']); }
    if (action === 'update-close') { $('updateTip').className = 'update-tip'; try { if (window.currentUpdate) window.localStorage.setItem('sotv_update_dismissed', window.currentUpdate.latest); } catch (e) {} if (el.classList.contains('focused')) focusDefault(); }
    if (action === 'permissions' || action === 'password') nativeCall(action === 'permissions' ? 'openPermissions' : 'changePassword');
    if (action === 'clear-drawing') { state.draft.drawing = ''; renderQuestion(); }
    if (action === 'read-aloud') { try { nativeCall('readAloud', [state.round ? state.round.question.q : '']); } catch(e) {} }
    if (action === 'retry') start();
    if (action === 'skip-review') { request('/api/quiz/skip', {}, function (error, result) { if (error) { toast(error); return; } state.awaiting = false; state.reviewed = false; state.busy = false; start(); }); }
    if (action === 'return-learning') nativeCall('backToQuiz');
    if (action === 'home') nativeCall('exitToLauncher');
    if (action === 'resume') nativeCall('resumePrevious');
    if (action === 'quiz') { if (state.screen === 'pair') nativeCall('backToQuiz'); else start(); }
    if (action === 'english') { showEnglishHome(); return; }
    if (action === 'english-back') { englishBack(); return; }
    if (action === 'english-open') { englishOpen(el.getAttribute('data-text')); return; }
    if (action === 'english-read') { englishStart('read'); return; }
    if (action === 'english-recite') { englishStart('recite'); return; }
    if (action === 'english-full') { englishStart('full'); return; }
    if (action === 'english-play') { nativeCall('speakEnglish', [state.english.sentence, 0.9]); return; }
    if (action === 'english-hint') { englishHint(); return; }
    if (action === 'english-record') { englishRecord(); return; }
    if (action === 'english-replay') { if (state.english.recordingId) nativeCall('playRecording', [state.english.recordingId]); return; }
    if (action === 'english-mark') { englishMark(); return; }
    if (action === 'english-next') { englishNext(); return; }
    if (action === 'unlock-open') { openUnlock(el.getAttribute('data-cancel') === '1'); return; }
    if (action === 'unlock-min') { state.unlock.minutes = +el.getAttribute('data-minutes') || 30; renderUnlock(); return; }
    if (action === 'unlock-back') { unlockBack(); return; }
    if (action === 'unlock-submit') { submitUnlock(); return; }
  }
  function route() {
    window.clearTimeout(nextTimer); state.busy = false; hideFeedback();
    var hash = location.hash || '#/home';
    state.settingsGate = hash.indexOf('reason=settings') >= 0;
    if (hash.indexOf('#/pair') === 0) return pair();
    loadState(function (error) {
      if (error) { show('quiz'); $('qText').textContent = error; return; }
      if (state.settingsGate) {
        if (state.config.blockSettingsDuringControl !== false && !state.learning.free) lock('settings');
        else { state.settingsGate = false; start(); }
      } else if (hash.indexOf('#/wrong') === 0) wrongPractice();
      else if (hash.indexOf('#/lock') === 0 && !state.learning.free) {
        if (flowEnabled() && (state.learning.reason === 'timeup' || hash.indexOf('timeup') >= 0)) home();
        else lock(state.learning.reason || 'timeup');
      } else start();
    });
  }
  function boot() {
    show('quiz');
    document.querySelector('.brand').addEventListener('click', function () {
      var now = Date.now(); taps = now - lastTap < 900 ? taps + 1 : 1; lastTap = now;
      if (taps >= 5) { taps = 0; nativeCall('openParent'); }
    });
    document.addEventListener('click', function (event) {
      var el = event.target;
      while (el && el !== document.body) {
        if (el.classList && el.classList.contains('focusable')) { activate(el); return; }
        el = el.parentNode;
      }
    });
    // 只有家长页 / 实体键盘会走到这里（学习页的遥控器按键由原生层转发给 window.TV）
    document.addEventListener('keydown', function (event) {
      if (event.target.tagName === 'INPUT' || (event.target.tagName === 'TEXTAREA' && !event.target.readOnly)) return;
      var dir = {37:'left',38:'up',39:'right',40:'down'}[event.keyCode];
      if (dir) {
        var moved = move(dir);
        if (dir === 'up' && !moved && !event.repeat && state.screen !== 'pair') {
          var now = Date.now(); upTaps = now - lastUpTap < 900 ? upTaps + 1 : 1; lastUpTap = now;
          if (upTaps >= 5) { upTaps = 0; nativeCall('openParent'); }
        } else if (!event.repeat) upTaps = 0;
      } else if (event.keyCode === 13) { if (!event.repeat) activate(); } else return;
      event.preventDefault();
    });
    $('unlockPass').addEventListener('keydown', function (event) {
      if (event.keyCode === 13) { event.preventDefault(); submitUnlock(); }
    });
    var info = nativeCall('deviceInfo');
    if (info && JSON.parse(info).platform === 'android-tv') document.documentElement.classList.add('tv-device');
    else if (info) { var analytics = document.createElement('script'); analytics.src = 'assets/js/analytics.js'; analytics.async = true; document.head.appendChild(analytics); }
    // 先用上次的主题，避免加载配置前闪一下默认配色
    try { applyTheme(window.localStorage.getItem('sotv_mode')); } catch (e) { applyTheme('dark'); }
    // 启动时显示已缓存的更新信息（原生层在页面加载前拿到结果时，回调会丢失）
    try { var cached = nativeCall('updateInfo'); if (cached) window.SOTV_UPDATE(JSON.parse(cached)); } catch (e) {}
    route();
    window.setInterval(function () {
      $('clock').textContent = new Date().toTimeString().slice(0, 5);
      if (state.watchScreen && state.screen === 'lock') {
        var watchLeft = Math.max(0, state.watchLeft - Math.floor((Date.now() - state.watchAt) / 1000));
        if (watchLeft <= 0) { state.watchScreen = false; start(); return; }
        $('lockDesc').textContent = '还可以使用 ' + clockText(watchLeft);
      }
      if ((state.busy && !state.feedback) || state.screen === 'pair') return;
      var version = state.config.version, wasFree = !!state.learning.free;
      loadState(function (error) {
        if (error) return;
        if (state.settingsGate) {
          if (!state.learning.free && state.config.blockSettingsDuringControl !== false) return;
          state.settingsGate = false; start(); return;
        }
        if (wasFree !== !!state.learning.free && state.config.playMode !== 'practice') {
          window.clearTimeout(nextTimer); state.busy = false; state.awaiting = false; state.reviewed = false;
          hideFeedback(); start(); return;
        }
        var ovKey = state.learning.override ? state.learning.override.mode + state.learning.override.at : '';
        if (ovKey !== (state.ovKey || '')) {
          state.ovKey = ovKey;
          window.clearTimeout(nextTimer); state.busy = false; state.awaiting = false; state.reviewed = false;
          hideFeedback(); start(); return;
        }
        if (state.reviewed || state.feedback) return;
        if (state.awaiting) { if (!state.learning.awaitingReview) start(); return; }
        if (state.screen === 'lock' && (state.lockReason !== state.learning.reason || state.wasFree !== !!state.learning.free)) {
          state.wasFree = !!state.learning.free;
          if (!state.learning.reason) start(); else lock(state.learning.reason);
          return;
        }
        if (state.screen === 'quiz' && state.learning.reason && ['quota','rounds','schedule','challenge_attempts'].indexOf(state.learning.reason) >= 0 && state.config.playMode !== 'practice') lock(state.learning.reason);
        else if (version !== state.config.version && state.screen === 'quiz') start();
      });
    }, 1000);
  }
  /* ---------- 英语背诵 ---------- */
  state.english = { texts: [], text: null, mode: '', scope: 'sentence', idx: 0, sentences: [], recordingId: null, recording: false, hintUsed: 0 };

  function englishSentences(text) {
    if (text.sentences && text.sentences.length) return text.sentences.map(function (s) { return typeof s === 'string' ? s : (s.en || s.text || ''); }).filter(Boolean);
    return (text.content || '').split(/[.!?]+[\s]*/).map(function (s) { return s.trim(); }).filter(Boolean);
  }

  function showEnglishHome() {
    state.round = null; state.flow = ''; state.busy = false;
    state.english.text = null; state.english.mode = ''; state.english.scope = 'sentence';
    state.english.recordingId = null; state.english.recording = false;
    show('english'); window.scrollTo(0, 0);
    $('englishTitle').textContent = '英语背诵';
    $('englishDesc').textContent = '先朗读，再背诵；录音只保存在本机。';
    $('englishActions').innerHTML = '<button class="btn btn-ghost focusable" data-action="english-back">返回挑战</button>';
    request('/api/english/texts?enabled=1', null, function (error, result) {
      if (error) { $('englishBody').innerHTML = '<p class="home-desc">' + escapeHtml(error) + '</p>'; return; }
      state.english.texts = result.items || [];
      var body = $('englishBody');
      if (!state.english.texts.length) { body.innerHTML = '<p class="home-desc">还没有英语课文，请在家长面板录入。</p>'; return; }
      body.innerHTML = state.english.texts.map(function (t) {
        return '<button class="btn btn-ghost focusable english-card" data-action="english-open" data-text="' + t.id + '">' +
          '<b>' + escapeHtml(t.title) + '</b>' +
          '<span class="english-card-sub">' + escapeHtml(t.grade || '') + (t.unit ? ' · ' + escapeHtml(t.unit) : '') + '</span></button>';
      }).join('');
      focusDefault();
    });
  }

  function englishBack() {
    // 在课文详情 / 朗读 / 背诵里返回课文列表；在列表里返回挑战页
    if (state.english.text) { showEnglishHome(); return; }
    home();
  }

  function englishOpen(id) {
    var text = state.english.texts.filter(function (t) { return t.id === id; })[0];
    if (!text) return;
    state.english.text = text;
    state.english.sentences = englishSentences(text);
    show('english'); window.scrollTo(0, 0);
    $('englishTitle').textContent = text.title;
    $('englishDesc').textContent = '共 ' + state.english.sentences.length + ' 句。朗读完成后才能背诵。';
    $('englishBody').innerHTML =
      '<div class="english-para">' + escapeHtml(text.content) + '</div>' +
      (text.translation ? '<div class="english-trans">' + escapeHtml(text.translation) + '</div>' : '');
    $('englishActions').innerHTML =
      '<button class="btn btn-ghost focusable" data-action="english-back">返回</button>' +
      '<button class="btn btn-primary focusable" data-action="english-read">朗读练习</button>' +
      '<button class="btn btn-ghost focusable" data-action="english-recite">逐句背诵</button>' +
      '<button class="btn btn-ghost focusable" data-action="english-full">全文背诵</button>';
    focusDefault();
  }

  function englishStart(mode) {
    var text = state.english.text; if (!text) return;
    state.english.mode = mode === 'read' ? 'read' : 'recite';
    state.english.scope = mode === 'full' ? 'full' : 'sentence';
    state.english.idx = mode === 'full' ? 0 : state.english.idx;
    state.english.recordingId = null;
    state.english.hintUsed = 0;
    englishRender();
  }

  function englishRender() {
    var e = state.english;
    show('english'); window.scrollTo(0, 0);
    if (e.scope === 'full') {
      $('englishTitle').textContent = e.text.title + ' · 全文背诵';
      $('englishDesc').textContent = '隐藏全文，整段录音后对照。';
      $('englishBody').innerHTML = '<p class="home-desc">请合上课本，朗读整篇课文。</p>';
      $('englishActions').innerHTML =
        '<button class="btn btn-ghost focusable" data-action="english-back">返回</button>' +
        '<button class="btn btn-primary focusable" data-action="english-record">开始录音</button>' +
        '<button class="btn btn-ghost focusable" data-action="english-replay">播放录音</button>' +
        '<button class="btn btn-ghost focusable" data-action="english-mark">完成全文</button>';
      focusDefault(); return;
    }
    var sentence = e.sentences[e.idx] || '';
    var visible = e.mode === 'read' ? sentence : englishMask(sentence);
    $('englishTitle').textContent = e.text.title + (e.mode === 'read' ? ' · 朗读' : ' · 背诵') + ' · 第 ' + (e.idx + 1) + ' / ' + e.sentences.length + ' 句';
    $('englishDesc').textContent = e.mode === 'read' ? '看着原文朗读并录音。' : '遮住原文，凭记忆背诵并录音。';
    $('englishBody').innerHTML = '<div class="english-sentence">' + escapeHtml(visible) + '</div>';
    var actions = '<button class="btn btn-ghost focusable" data-action="english-back">返回</button>';
    if (e.mode === 'read') actions += '<button class="btn btn-ghost focusable" data-action="english-play">播放示范</button>';
    if (e.mode === 'recite') actions += '<button class="btn btn-ghost focusable" data-action="english-hint">提示</button>';
    actions += '<button class="btn btn-primary focusable" data-action="english-record">开始录音</button>' +
      '<button class="btn btn-ghost focusable" data-action="english-replay">播放录音</button>' +
      '<button class="btn btn-ghost focusable" data-action="english-mark">我背会了</button>';
    $('englishActions').innerHTML = actions;
    focusDefault();
  }

  function englishMask(sentence) {
    var words = sentence.split(/\s+/);
    return words.map(function (w, i) {
      var clean = w.replace(/[^A-Za-z]/g, '');
      if (!clean) return w;
      var shown = i === 0 ? clean.slice(0, 1) + clean.slice(1).replace(/./g, '_') : clean.slice(0, 1);
      return shown + w.slice(clean.length);
    }).join(' ');
  }

  function englishHint() {
    state.english.hintUsed++;
    var sentence = state.english.sentences[state.english.idx] || '';
    $('englishDesc').textContent = '已使用 ' + state.english.hintUsed + ' 次提示。';
    $('englishBody').innerHTML = '<div class="english-sentence">' + escapeHtml(sentence) + '</div>';
  }

  function englishRecord() {
    var e = state.english;
    if (!e.recording) {
      var res = nativeCall('startRecording');
      var parsed = res ? JSON.parse(res) : null;
      if (parsed && parsed.ok) {
        e.recording = true;
        toast('录音中…');
        var btn = document.querySelector('[data-action="english-record"]');
        if (btn) btn.textContent = '停止录音';
      } else {
        toast(parsed && parsed.error === 'no_permission' ? '请先允许麦克风权限' : (parsed ? parsed.error : '无法录音'));
        nativeCall('requestRecordPermission');
      }
      return;
    }
    var out = nativeCall('stopRecording');
    var meta = out ? JSON.parse(out) : null;
    e.recording = false;
    var btn = document.querySelector('[data-action="english-record"]');
    if (btn) btn.textContent = '重新录音';
    if (!meta || !meta.ok) { toast('录音失败'); return; }
    request('/api/english/recordings', {
      textId: e.text.id, mode: e.mode, scope: e.scope, sentenceIndex: e.scope === 'full' ? -1 : e.idx,
      fileName: meta.fileName, durationMs: meta.durationMs, size: meta.size
    }, function (error, result) {
      if (error) { toast(error); return; }
      e.recordingId = result.id;
      toast('录音已保存');
    });
  }

  function englishMark() {
    var e = state.english;
    request('/api/english/progress', {
      textId: e.text.id, mode: e.mode, scope: e.scope, sentenceIndex: e.scope === 'full' ? -1 : e.idx,
      completed: true, attempts: 1
    }, function (error) {
      if (error) { toast(error); return; }
      if (e.scope === 'full') { toast('全文背诵完成'); showEnglishHome(); return; }
      if (e.idx + 1 < e.sentences.length) { e.idx++; e.recordingId = null; englishRender(); }
      else { toast(e.mode === 'read' ? '朗读完成' : '背诵完成'); showEnglishHome(); }
    });
  }

  function englishNext() { englishMark(); }

  window.SOTV_INPUT = function (result, token) {
    // 原生侧靠这个标记确认注入成功，失败会重试（部分电视 WebView 切回来时 JS 尚未就绪）
    if (token) window.__sotvAck = token;
    if (!state.round) { window._pendingInput = result; return; }
    state.draft = { nonce: state.round.nonce, text: result.text || '', drawing: result.drawing || '' };
    window._pendingInput = null;
    renderQuestion();
    // 遥控器输入完成后直接把焦点放到“提交答案”
    if (isTv() && state.draft.text) { var list = focusables(); for (var i = 0; i < list.length; i++) if (list[i].getAttribute('data-action') === 'submit') { setFocus(i); break; } }
  };
  window.SOTV_UPDATE = function (info) { if (!info || !info.latest) return; window.currentUpdate = info;
    try { if (!info.force && window.localStorage.getItem('sotv_update_dismissed') === info.latest) return; } catch (e) {} $('updateText').textContent = '发现新版本 v' + info.latest; $('updateTip').className = 'update-tip show'; };
  window.TV = { move: move, select: function () { activate(); }, back: function () { if (state.screen === 'unlock') { unlockBack(); return; } if (state.screen === 'english') { englishBack(); return; } if (state.screen === 'wrong' || state.screen === 'result') { home(); return; } if (!state.learning.reason && (state.learning.remainingSeconds > 0 || state.learning.free)) nativeCall('exitToLauncher'); else toast('现在暂不可用'); }, state: state };
  window.SOTV_RESUME = function () { if (document.readyState === 'complete' && !state.busy && state.screen !== 'pair') route(); };
  window.addEventListener('hashchange', route);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
