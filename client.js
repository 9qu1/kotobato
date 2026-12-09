// コトバト client
/* global KbNet */
(() => {
  const $ = (id) => document.getElementById(id);

  // 通信は public/net.js（Cloudflare の部屋に WebSocket でつなぐ。Render の Socket.IO と同じ使い方）
  const socket = KbNet.create();

  // ---- 端末ごとのID（タブ単位。リロード・回線切れに耐える） ----
  const pid = (() => {
    let v = sessionStorage.getItem('kb-pid');
    if (!v) {
      v = Math.random().toString(36).slice(2) + Date.now().toString(36);
      sessionStorage.setItem('kb-pid', v);
    }
    return v;
  })();

  let S = null;            // 最新のサーバー状態
  let lastPhase = null;
  let lastRound = 0;
  let joinedCode = sessionStorage.getItem('kb-room') || null;

  // ローカルUI状態
  const sel = { kijun: -1, word: -1, pick: -1 };
  let kijunKey = '', wordKey = '', pickKey = '';
  let goFinalArmed = false;
  let endgameArmed = false;
  let cooldownEnd = 0;
  let finalEnd = 0;
  let investEnd = 0;
  let lastResultId = 0;
  let flashTimer = null;
  let toastTimer = null;

  const SCREENS = ['scr-home', 'scr-lobby', 'scr-kijun', 'scr-battle', 'scr-final', 'scr-pick', 'scr-result', 'scr-gameover'];
  const PHASE_LABEL = { kijun: 'キジュン選び', investigate: '調査フェイズ', final: '決戦フェイズ', pick: '決戦フェイズ', result: 'リザルト' };

  function show(id) {
    SCREENS.forEach(s => $(s).classList.toggle('hide', s !== id));
  }
  function toast(msg) {
    if (!msg) return;
    const t = $('toast');
    t.textContent = msg;
    t.classList.remove('hide');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hide'), 2200);
  }
  function clearEl(el) { while (el.firstChild) el.removeChild(el.firstChild); }
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function saveSession(code) {
    joinedCode = code;
    sessionStorage.setItem('kb-room', code);
  }
  function clearSession() {
    joinedCode = null;
    sessionStorage.removeItem('kb-room');
  }

  // ---- 起動 ----
  $('in-name').value = localStorage.getItem('kb-name') || '';

  // 招待リンク（?r=コード）で開いたら、コードを自動入力
  const urlRoom = (new URLSearchParams(location.search).get('r') || '').replace(/\D/g, '').slice(0, 4);
  if (urlRoom.length === 4 && !joinedCode) {
    $('in-code').value = urlRoom;
    toast(`ルーム ${urlRoom} に参加できるよ。名前を入れてね！`);
  }

  if (joinedCode) socket.open(joinedCode);

  socket.on('connect', () => {
    if (!joinedCode) return;
    socket.emit('rejoin', { pid, code: joinedCode }, (res) => {
      if (res && res.ok) return;
      // ロビー中のリロードなどで席が消えていたら、ふつうのjoinで入り直す
      const name = localStorage.getItem('kb-name');
      if (name) {
        socket.emit('join', { pid, name, code: joinedCode }, (r2) => {
          if (!r2 || !r2.ok) { socket.close(); clearSession(); S = null; show('scr-home'); }
        });
      } else {
        socket.close(); clearSession(); S = null; show('scr-home');
      }
    });
  });

  socket.on('state', (st) => {
    if (S && S.phase === 'lobby' && st.phase !== 'lobby') window.kazoe?.('play'); // 遊ばれた回数
    S = st;
    render();
  });

  // ルームが消えていた（サーバー再起動など）
  socket.on('roomGone', () => {
    clearSession();
    S = null;
    show('scr-home');
    $('hud').classList.add('hide');
    $('judge-dc-bar').classList.add('hide');
    toast('ルームが見つからなかったよ。もう一度つくってね');
  });

  // スマホのロック解除・タブ復帰時の取りなおし・生存確認は net.js がする
  //   （画面に戻ったら resync・12秒ごとの ping は部屋を起こさずに返る）

  // ---- 通信の帯（切断が1.5秒続いたら出す）・席を取られたとき ----
  const band = $('net-band');
  const bandText = $('net-band-text');
  const bandBtn = $('net-band-btn');
  let bandTimer = null;
  function setBand(text, kind, withBtn) {
    clearTimeout(bandTimer);
    bandText.textContent = text;
    band.className = kind;
    bandBtn.classList.toggle('hide', !withBtn);
  }
  socket.on('status', (st) => {
    if (st === 'down') setBand('📡 通信が切れました。つなぎ直し中…', 'down', false);
    else if (st === 'back') {
      setBand('✅ つながりました！', 'up', false);
      bandTimer = setTimeout(() => band.classList.add('hide'), 1500);
    } else band.classList.add('hide');
  });
  socket.on('kicked', () => setBand('別の画面でこの席が使われています', 'down', true));
  bandBtn.addEventListener('click', () => {
    band.classList.add('hide');
    socket.resume();
  });
  socket.on('offline', (msg) => toast(msg));

  // ---- home ----
  function myName() {
    const name = $('in-name').value.trim().slice(0, 10);
    if (!name) { toast('ニックネームを入力してね'); return null; }
    localStorage.setItem('kb-name', name);
    return name;
  }
  let creating = false;
  $('btn-create').addEventListener('click', () => {
    const name = myName();
    if (!name) return;
    if (creating) return;
    creating = true;
    socket.createRoom({ pid, name }).then((res) => {
      creating = false;
      if (!res || !res.ok) { toast(res && res.err); return; }
      saveSession(res.code);
      socket.open(res.code); // つながったら 'connect' で rejoin する
    });
  });
  $('btn-join').addEventListener('click', () => {
    const name = myName();
    if (!name) return;
    const code = $('in-code').value.trim();
    if (!/^\d{4}$/.test(code)) { toast('4桁のコードを入力してね'); return; }
    socket.open(code);
    const doJoin = () => socket.emit('join', { pid, name, code }, (res) => {
      if (res && res.ok) { saveSession(res.code); return; }
      if (!joinedCode) socket.close();
      toast(res && res.err);
    });
    if (socket.connected) doJoin();
    else socket.once('connect', doJoin);
  });

  // ---- lobby ----
  const canNativeShare = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) && !!navigator.share;
  function inviteUrl() {
    return S ? `${socket.pageUrl}?r=${S.code}` : socket.pageUrl;
  }
  $('btn-share').textContent = canNativeShare ? '🔗 招待リンクを送る' : '🔗 招待リンクをコピー';
  $('btn-share').addEventListener('click', async () => {
    const url = inviteUrl();
    if (canNativeShare) {
      try { await navigator.share({ title: 'コトバト', text: 'コトバトで遊ぼう！🥊', url }); } catch (e) { /* キャンセルは無視 */ }
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      toast('招待リンクをコピーしたよ！');
    } catch (e) {
      toast('コピーできなかった…下のURLを長押ししてね');
    }
  });

  $('btn-start').addEventListener('click', () => socket.emit('start'));
  $('btn-leave').addEventListener('click', () => {
    socket.leave();
    clearSession();
    S = null;
    show('scr-home');
    $('hud').classList.add('hide');
    $('judge-dc-bar').classList.add('hide');
  });

  // ---- kijun select ----
  $('btn-reroll-kijun').addEventListener('click', () => socket.emit('reroll', { what: 'kijun' }));
  $('btn-reroll-word').addEventListener('click', () => socket.emit('reroll', { what: 'word' }));
  $('in-kijun-custom').addEventListener('input', () => { updateSetupBtn(); renderKijunSel(); });
  $('btn-setup').addEventListener('click', () => {
    if (!S) return;
    const custom = $('in-kijun-custom').value.trim();
    const kijun = custom || (sel.kijun >= 0 ? S.kijunChoices[sel.kijun] : '');
    const word = sel.word >= 0 ? S.wordChoices[sel.word] : '';
    socket.emit('setup', { kijun, word }, (res) => {
      if (res && !res.ok) toast(res.err);
    });
  });

  function updateSetupBtn() {
    const custom = $('in-kijun-custom').value.trim();
    const ok = (custom || sel.kijun >= 0) && sel.word >= 0;
    $('btn-setup').disabled = !ok;
  }
  function renderKijunSel() {
    const custom = $('in-kijun-custom').value.trim();
    [...$('kijun-choices').children].forEach((b, i) =>
      b.classList.toggle('sel', !custom && i === sel.kijun));
    [...$('word-choices').children].forEach((b, i) =>
      b.classList.toggle('sel', i === sel.word));
  }

  // ---- battle ----
  $('btn-word').addEventListener('click', submitWord);
  $('in-word').addEventListener('keydown', (e) => { if (e.key === 'Enter') submitWord(); });
  function submitWord() {
    const word = $('in-word').value.trim();
    if (!word) return;
    socket.emit('submitWord', { word }, (res) => {
      if (res && res.ok) $('in-word').value = '';
      else if (res && res.err) toast(res.err);
    });
  }
  $('btn-win-champ').addEventListener('click', () => socket.emit('judge', { win: 'champ' }));
  $('btn-win-chal').addEventListener('click', () => socket.emit('judge', { win: 'challenger' }));
  $('btn-gofinal').addEventListener('click', () => {
    if (!goFinalArmed) {
      goFinalArmed = true;
      $('btn-gofinal').textContent = '⚠️ ほんとに？もう一度タップで決戦！';
      setTimeout(() => {
        goFinalArmed = false;
        if (S && S.phase === 'investigate') $('btn-gofinal').textContent = '🔔 打ち切って決戦へ！';
      }, 3000);
      return;
    }
    goFinalArmed = false;
    socket.emit('goFinal');
  });

  // ---- final ----
  $('btn-final').addEventListener('click', submitFinal);
  $('in-final').addEventListener('keydown', (e) => { if (e.key === 'Enter') submitFinal(); });
  function submitFinal() {
    const word = $('in-final').value.trim();
    if (!word) return;
    socket.emit('submitFinal', { word }, (res) => {
      if (res && !res.ok && res.err) toast(res.err);
    });
  }

  // ---- pick ----
  $('btn-pick-confirm').addEventListener('click', () => {
    if (sel.pick >= 0) socket.emit('pick', { idx: sel.pick });
  });

  // ---- result / gameover ----
  $('btn-claim').addEventListener('click', () => socket.emit('claimJudge'));
  $('btn-endgame').addEventListener('click', () => {
    if (!endgameArmed) {
      endgameArmed = true;
      $('btn-endgame').textContent = '⚠️ ほんとにおわる？もう一度タップ';
      setTimeout(() => {
        endgameArmed = false;
        if (S && S.phase === 'result') $('btn-endgame').textContent = '🏁 ゲームをおわって最終結果へ';
      }, 3000);
      return;
    }
    endgameArmed = false;
    socket.emit('endGame');
  });
  $('btn-skipjudge').addEventListener('click', () => socket.emit('skipJudge'));
  $('btn-again').addEventListener('click', () => socket.emit('again'));

  // ---- へやのルール設定（ロビー用・リザルト用の2セット） ----
  const RULE_SETS = [
    ['sel-cap', 'sel-words', 'sel-time'],
    ['sel-cap2', 'sel-words2', 'sel-time2'],
  ];
  RULE_SETS.forEach(([c, w, t]) => {
    [c, w, t].forEach(id => {
      $(id).addEventListener('change', () => {
        socket.emit('setRules', {
          dethroneCap: $(c).value,
          maxWords: $(w).value,
          maxTime: $(t).value,
        });
      });
    });
  });
  function renderRules() {
    if (!S) return;
    const r = S.rules || { dethroneCap: 0, maxWords: 0, maxTime: 0 };
    RULE_SETS.forEach(([c, w, t]) => {
      $(c).value = String(r.dethroneCap);
      $(w).value = String(r.maxWords);
      $(t).value = String(r.maxTime);
      [c, w, t].forEach(id => { $(id).disabled = !S.you.isHost; });
    });
  }
  $('btn-home').addEventListener('click', () => {
    socket.leave();
    clearSession();
    S = null;
    show('scr-home');
    $('hud').classList.add('hide');
    $('judge-dc-bar').classList.add('hide');
  });

  // ---- render ----
  function render() {
    if (!S) { show('scr-home'); return; }
    const phaseChanged = S.phase !== lastPhase || S.round !== lastRound;

    // HUD
    const inGame = ['kijun', 'investigate', 'final', 'pick', 'result'].includes(S.phase);
    $('hud').classList.toggle('hide', !inGame);
    if (inGame) {
      $('hud-round').textContent = S.round > 0 ? `ラウンド ${S.round}` : 'ラウンド −';
      $('hud-phase').textContent = S.phase === 'result'
        ? (S.result ? 'リザルト' : '親きめ')
        : (PHASE_LABEL[S.phase] || '');
      $('hud-judge').textContent = S.judgeName ? `親: ${S.judgeName}` : '親: まだいない';
    }
    $('judge-dc-bar').classList.toggle('hide',
      !(inGame && S.phase !== 'result' && !S.judgeConnected && S.you.isHost));

    if (phaseChanged) {
      goFinalArmed = false;
      endgameArmed = false;
      if (S.phase === 'result') $('btn-endgame').textContent = '🏁 ゲームをおわって最終結果へ';
      sel.pick = -1;
      pickKey = '';
      if (S.phase === 'kijun') { sel.kijun = -1; sel.word = -1; kijunKey = ''; wordKey = ''; $('in-kijun-custom').value = ''; }
      if (S.phase === 'investigate' && lastPhase !== 'investigate') $('in-word').value = '';
      if (S.phase === 'final' && lastPhase !== 'final') $('in-final').value = '';
      if (S.phase === 'investigate') $('btn-gofinal').textContent = '🔔 打ち切って決戦へ！';
    }
    lastPhase = S.phase;
    lastRound = S.round;

    cooldownEnd = Date.now() + (S.you.cooldownMs || 0);
    if (S.phase === 'final') finalEnd = Date.now() + (S.finalRemainMs || 0);
    if (S.phase === 'investigate') investEnd = Date.now() + (S.investigateRemainMs || 0);

    switch (S.phase) {
      case 'lobby': renderLobby(); show('scr-lobby'); break;
      case 'kijun': renderKijun(); show('scr-kijun'); break;
      case 'investigate': renderBattle(); show('scr-battle'); break;
      case 'final': renderFinal(); show('scr-final'); break;
      case 'pick': renderPick(); show('scr-pick'); break;
      case 'result': renderResult(); show('scr-result'); break;
      case 'gameover': renderGameover(); show('scr-gameover'); break;
      default: show('scr-home');
    }
    maybeFlash();
  }

  function renderLobby() {
    $('lobby-code').textContent = S.code;
    $('lobby-link').textContent = inviteUrl();
    $('lobby-count').textContent = `${S.players.length}/16`;
    const wrap = $('lobby-players');
    clearEl(wrap);
    S.players.forEach(p => {
      const c = el('span', 'p-chip' + (p.you ? ' you' : '') + (p.connected ? '' : ' dc'));
      if (p.isHost) c.appendChild(el('span', 'host-mark', '★ホスト'));
      c.appendChild(el('span', '', p.name + (p.you ? '（あなた）' : '')));
      wrap.appendChild(c);
    });
    const n = S.players.filter(p => p.connected).length;
    $('lobby-time').textContent = n >= 2
      ? `⏱ いま${n}人・1ラウンド約5分。親は毎回立候補制で、好きなだけ遊べるよ`
      : '';
    renderRules();
    $('btn-start').classList.toggle('hide', !S.you.isHost);
    if (S.you.isHost) {
      $('btn-start').disabled = n < 3;
      $('lobby-hint').textContent = n < 3 ? `あと${3 - n}人集まったら開始できるよ（3〜8人）` : '';
    } else {
      $('lobby-hint').textContent = 'ホストの開始を待っています…';
    }
  }

  function renderKijun() {
    $('kijun-judge').classList.toggle('hide', !S.you.isJudge);
    $('kijun-wait').classList.toggle('hide', S.you.isJudge);
    if (!S.you.isJudge) {
      $('kijun-wait-text').textContent = `「${S.judgeName}」がヒミツのキジュンを選んでいます…`;
      return;
    }
    const kk = S.kijunChoices.join('|');
    if (kk !== kijunKey) {
      kijunKey = kk;
      sel.kijun = -1;
      const wrap = $('kijun-choices');
      clearEl(wrap);
      S.kijunChoices.forEach((k, i) => {
        const b = el('button', 'choice', k);
        b.addEventListener('click', () => { sel.kijun = i; $('in-kijun-custom').value = ''; renderKijunSel(); updateSetupBtn(); });
        wrap.appendChild(b);
      });
    }
    const wk = S.wordChoices.join('|');
    if (wk !== wordKey) {
      wordKey = wk;
      sel.word = -1;
      const wrap = $('word-choices');
      clearEl(wrap);
      S.wordChoices.forEach((w, i) => {
        const b = el('button', 'choice', w);
        b.addEventListener('click', () => { sel.word = i; renderKijunSel(); updateSetupBtn(); });
        wrap.appendChild(b);
      });
    }
    renderKijunSel();
    updateSetupBtn();
  }

  function renderBattle() {
    // 親のキジュンバナー
    $('judge-kijun-banner').classList.toggle('hide', !S.you.isJudge);
    if (S.you.isJudge) $('judge-kijun-text').textContent = S.kijun || '';

    // チャンピオン
    if (S.champion) {
      $('champ-word').textContent = S.champion.word;
      $('champ-streak').textContent = S.champion.streak > 0 ? `${S.champion.streak}連勝` : 'はじめの王者';
      $('champ-owner').textContent = S.champion.ownerName ? `by ${S.champion.ownerName}` : '';
    }

    // 挑戦者
    const hasBattle = !!S.currentBattle;
    $('vs-filled').classList.toggle('hide', !hasBattle);
    $('vs-empty').classList.toggle('hide', hasBattle);
    if (hasBattle) {
      $('chal-word').textContent = S.currentBattle.word;
      $('chal-owner').textContent = `by ${S.currentBattle.ownerName}`;
    }
    $('queue-info').textContent = S.queueCount > 0 ? `ジャッジ待ち：あと${S.queueCount}ワード` : '';
    updateInvestLine();

    // 親コントロール
    $('judge-controls').classList.toggle('hide', !S.you.isJudge);
    if (S.you.isJudge) {
      $('btn-win-champ').disabled = !hasBattle;
      $('btn-win-chal').disabled = !hasBattle;
      if (hasBattle) {
        $('btn-win-champ').textContent = `👑 「${S.champion.word}」の勝ち`;
        $('btn-win-chal').textContent = `⚡ 「${S.currentBattle.word}」の勝ち`;
      } else {
        $('btn-win-champ').textContent = '👑 王者の勝ち';
        $('btn-win-chal').textContent = '⚡ 挑戦者の勝ち';
      }
    }

    // 子コントロール
    $('child-controls').classList.toggle('hide', S.you.isJudge);
    if (!S.you.isJudge) {
      const chips = $('seed-chips');
      clearEl(chips);
      (S.you.seedWords || []).forEach(w => {
        const c = el('button', 'seed-chip', '🌱 ' + w);
        c.addEventListener('click', () => { $('in-word').value = w; });
        chips.appendChild(c);
      });
      if ((S.you.seedWords || []).length > 0) {
        const r = el('button', 'seed-chip reroll', '🔁 タネを交換');
        r.addEventListener('click', () => socket.emit('rerollSeeds'));
        chips.appendChild(r);
      }
      $('pending-info').textContent = S.you.pending ? '⏳ あなたのワードはジャッジ待ち…' : '';
      updateWordBtn();
    }

    // たおれたワード
    $('defeated-count').textContent = S.defeated.length ? `（${S.defeated.length}）` : '';
    const dl = $('defeated-list');
    clearEl(dl);
    [...S.defeated].reverse().forEach(d => {
      const c = el('span', 'defeated-chip');
      c.appendChild(el('b', '', d.word));
      if (d.ownerName) c.appendChild(el('span', 'by', ' ' + d.ownerName));
      dl.appendChild(c);
    });
    if (S.defeated.length === 0) dl.appendChild(el('span', 'small', 'まだだれもたおれていない'));
  }

  function updateInvestLine() {
    if (!S || S.phase !== 'investigate') return;
    const line = $('invest-limit');
    line.classList.toggle('closing', !!S.investigateClosed);
    if (S.investigateClosed) {
      line.textContent = S.currentBattle
        ? '🔔 このバトルがラスト！ジャッジを待とう'
        : '⚔️ 決戦へ…！';
      return;
    }
    const parts = [];
    if (S.rules && S.rules.maxWords > 0) parts.push(`📝 ワード ${S.battleCount}/${S.rules.maxWords}`);
    if (S.rules && S.rules.maxTime > 0) {
      const tot = Math.max(0, Math.ceil((investEnd - Date.now()) / 1000));
      parts.push(`⏱ のこり ${Math.floor(tot / 60)}:${String(tot % 60).padStart(2, '0')}`);
    }
    line.textContent = parts.join('　');
  }

  function updateWordBtn() {
    if (!S || S.phase !== 'investigate' || S.you.isJudge) return;
    const remain = cooldownEnd - Date.now();
    const btn = $('btn-word');
    if (S.you.pending) {
      btn.disabled = true;
      btn.textContent = '待機中…';
    } else if (remain > 0) {
      btn.disabled = true;
      btn.textContent = `あと${Math.ceil(remain / 1000)}秒`;
    } else {
      btn.disabled = false;
      btn.textContent = '挑戦！';
    }
  }

  function renderFinal() {
    $('final-child').classList.toggle('hide', S.you.isJudge);
    $('final-judge').classList.toggle('hide', !S.you.isJudge);
    $('final-champ-note').textContent = S.champion
      ? `最後の王者は「${S.champion.word}」（${S.champion.streak}連勝）だった…`
      : '';
    if (!S.you.isJudge) {
      $('final-state').textContent = '';
      if (S.you.finalWord) {
        $('final-state').textContent = `✅ 「${S.you.finalWord}」を提出したよ（時間内なら変更OK）`;
        $('btn-final').textContent = '変更する';
      } else {
        $('btn-final').textContent = '提出！';
      }
    }
    $('final-progress').textContent = `提出 ${S.finalSubmittedCount}/${S.childCount}人`;
    updateFinalCount();
  }

  function updateFinalCount() {
    if (!S || S.phase !== 'final') return;
    const remain = Math.max(0, finalEnd - Date.now());
    const sec = Math.ceil(remain / 1000);
    const elc = $('final-count');
    elc.textContent = String(sec);
    elc.classList.toggle('hurry', sec <= 10);
  }

  function renderPick() {
    const key = S.finalCards.map(c => c.word).join('|');
    if (key !== pickKey) {
      pickKey = key;
      sel.pick = -1;
      const wrap = $('pick-cards');
      clearEl(wrap);
      S.finalCards.forEach(c => {
        const b = el('button', 'pick-card', c.word);
        if (S.you.isJudge) {
          b.addEventListener('click', () => {
            sel.pick = c.idx;
            [...wrap.children].forEach((x, i) => x.classList.toggle('sel', S.finalCards[i].idx === sel.pick));
            $('btn-pick-confirm').disabled = false;
          });
        } else {
          b.disabled = true;
          b.style.opacity = '1';
          b.style.pointerEvents = 'none';
        }
        wrap.appendChild(b);
      });
    }
    $('pick-note').textContent = S.you.isJudge
      ? 'キジュンにいちばん合うワードをタップ！（だれのワードかはヒミツ）'
      : `「${S.judgeName}」が優勝ワードを選んでいる…`;
    $('btn-pick-confirm').classList.toggle('hide', !S.you.isJudge);
    if (S.you.isJudge && sel.pick < 0) $('btn-pick-confirm').disabled = true;
  }

  function renderResult() {
    const r = S.result;
    // r がない = ラウンド前の「親きめ」画面
    $('standby-box').classList.toggle('hide', !!r);
    $('res-data').classList.toggle('hide', !r);
    $('btn-claim').textContent = S.round === 0 ? '👑 さいしょの親になる！' : '👑 つぎの親になる！';
    $('claim-note').textContent = 'だれでも立候補OK！押した人が親になってラウンドが始まるよ';
    $('host-rules').classList.toggle('hide', !S.you.isHost);
    $('btn-endgame').classList.toggle('hide', !(S.you.isHost && S.round > 0));
    renderRules();
    renderStandings($('res-standings'));
    if (!r) return;

    $('res-kijun').textContent = `「${r.kijun}」`;
    $('res-winner-word').textContent = r.winnerWord ? r.winnerWord : '優勝なし…';
    $('res-winner-name').textContent = r.winnerName ? `by ${r.winnerName}（+2pt）` : '';

    // 決戦に出そろったワード（だれのワードかも公開）
    const fwWrap = $('res-finalwords');
    clearEl(fwWrap);
    const fws = r.finalWords || [];
    $('finalwords-panel').classList.toggle('hide', fws.length === 0);
    fws.forEach(x => {
      const row = el('div', 'fw-row' + (x.win ? ' win' : ''));
      row.appendChild(el('span', 'fw-word', (x.win ? '🏆 ' : '') + x.word));
      row.appendChild(el('span', 'fw-by', `by ${x.ownerName}`));
      fwWrap.appendChild(row);
    });

    const g = $('res-gains');
    clearEl(g);
    if (r.gains.length === 0) g.appendChild(el('div', 'small', 'ポイント獲得なし'));
    r.gains.forEach(x => {
      const row = el('div', 'gain-row');
      row.appendChild(el('span', '', x.name));
      row.appendChild(el('span', 'gain-pts', `+${x.pts}pt`));
      g.appendChild(row);
    });

    const log = $('res-log');
    clearEl(log);
    if (r.log.length === 0) log.appendChild(el('div', 'small', 'バトルなし'));
    r.log.forEach(b => {
      const row = el('div', 'log-row');
      const champWin = b.winner === 'champ';
      const winWord = champWin ? b.champ : b.challenger;
      const loseWord = champWin ? b.challenger : b.champ;
      row.appendChild(el('span', 'log-win ' + (champWin ? 'r' : 'b'), winWord));
      row.appendChild(el('span', '', ' が '));
      row.appendChild(el('span', 'log-lose', loseWord));
      row.appendChild(el('span', '', ' に勝利 '));
      row.appendChild(el('span', 'log-by', `（挑戦: ${b.by}）`));
      log.appendChild(row);
    });

  }

  function renderStandings(wrap) {
    clearEl(wrap);
    const sorted = [...S.players].sort((a, b) => b.score - a.score);
    sorted.forEach((p, i) => {
      const row = el('div', 'stand-row' + (p.you ? ' you-row' : ''));
      const left = el('span');
      left.appendChild(el('span', 'stand-rank', `${i + 1}位`));
      left.appendChild(el('span', '', p.name + (p.you ? '（あなた）' : '')));
      row.appendChild(left);
      row.appendChild(el('span', 'pts', `${p.score}pt`));
      wrap.appendChild(row);
    });
  }

  function renderGameover() {
    const wrap = $('go-standings');
    clearEl(wrap);
    const sorted = [...S.players].sort((a, b) => b.score - a.score);
    const medals = ['🥇', '🥈', '🥉'];
    sorted.forEach((p, i) => {
      const row = el('div', 'go-row' + (i === 0 ? ' first' : ''));
      row.appendChild(el('span', 'go-rank', medals[i] || `${i + 1}位`));
      row.appendChild(el('span', 'go-name', p.name + (p.you ? '（あなた）' : '')));
      row.appendChild(el('span', 'go-pts', `${p.score}pt`));
      wrap.appendChild(row);
    });
    $('btn-again').classList.toggle('hide', !S.you.isHost);
  }

  // ---- 勝敗フラッシュ演出 ----
  function maybeFlash() {
    if (!S || !S.lastResult) return;
    if (S.lastResult.id === lastResultId) return;
    lastResultId = S.lastResult.id;
    if (S.phase !== 'investigate') return;
    const r = S.lastResult;
    const inner = $('flash-inner');
    clearEl(inner);
    if (r.dethroned) {
      inner.appendChild(el('span', 'w', `「${r.winnerWord}」`));
      inner.appendChild(el('span', '', ' が王者をたおした！'));
      inner.appendChild(el('span', 'sub', r.awarded === false
        ? `${r.byName} は上限のためptなし ／ 敗者: ${r.loserWord}`
        : `${r.byName} +1pt ／ 敗者: ${r.loserWord}`));
    } else {
      inner.appendChild(el('span', '', '王者 '));
      inner.appendChild(el('span', 'w', `「${r.winnerWord}」`));
      inner.appendChild(el('span', '', ' がまもりきった！'));
      inner.appendChild(el('span', 'sub', `敗者: ${r.loserWord}（${r.byName}）`));
    }
    $('flash').classList.remove('hide');
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => $('flash').classList.add('hide'), 1700);
  }
  $('flash').addEventListener('click', () => $('flash').classList.add('hide'));

  // ---- 定期更新（カウントダウン系） ----
  setInterval(() => {
    if (!S) return;
    if (S.phase === 'investigate') { updateWordBtn(); updateInvestLine(); }
    if (S.phase === 'final') updateFinalCount();
  }, 250);

  show('scr-home');
})();
