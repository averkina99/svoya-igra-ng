import { createRandomPack } from "./questions.js?v=26";

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function makeCode() {
  let code = "";
  for (let i = 0; i < 4; i += 1) code += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  return code;
}

export function makeId() {
  return Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6);
}

export const DEFAULT_SETTINGS = {
  readSeconds: 5,
  buzzSeconds: 15,
  answerSeconds: 10,
  soundTarget: "players",
};

export function clampSeconds(value, fallback) {
  const number = Math.floor(Number(value));
  if (!Number.isFinite(number)) return fallback;
  return Math.max(0, Math.min(60, number));
}

export function bidRange(player, face) {
  const score = Number(player?.score) || 0;
  const nominal = Number(face) || 0;
  const max = Math.max(score, nominal);
  const min = score > 0 && score < nominal ? score : nominal;
  return { min, max };
}

export function ensureSettings(room) {
  room.settings = {
    readSeconds: clampSeconds(room.settings?.readSeconds, DEFAULT_SETTINGS.readSeconds),
    buzzSeconds: clampSeconds(room.settings?.buzzSeconds, DEFAULT_SETTINGS.buzzSeconds),
    answerSeconds: clampSeconds(room.settings?.answerSeconds, DEFAULT_SETTINGS.answerSeconds),
    soundTarget: room.settings?.soundTarget === "board" ? "board" : "players",
  };
  return room.settings;
}

function pushCue(room, type) {
  room.cueSeq = (room.cueSeq || 0) + 1;
  room.cue = { seq: room.cueSeq, type };
}

export function createRoom(code) {
  return {
    code,
    hostToken: makeId(),
    phase: "lobby",
    pack: createRandomPack(),
    players: {},
    current: null,
    lastResult: null,
    final: null,
    notices: {},
    settings: { ...DEFAULT_SETTINGS },
    cue: null,
    cueSeq: 0,
    rev: 0,
    updatedAt: 0,
    joinUrl: "",
    qr: "",
    chooserId: null,
    closed: false,
  };
}

export function lowestScoreChooser(room) {
  const players = Object.values(room.players || {});
  if (!players.length) return null;
  return players.reduce((best, player) => (player.score < best.score ? player : best)).id;
}

function playersList(room) {
  return Object.values(room.players).map((player) => ({
    id: player.id,
    clientId: player.clientId,
    name: player.name,
    score: player.score,
    connected: Date.now() - player.lastSeen < 12000,
  }));
}

function cellPublic(cell) {
  return { topic: cell.topic, value: cell.value, played: Boolean(cell.played) };
}

function allPlayed(room) {
  return room.pack.cells.every((row) => row.every((cell) => cell.played));
}

function closeCell(room) {
  if (!room.current) return;
  room.pack.cells[room.current.topicIndex][room.current.valueIndex].played = true;
  room.current = null;
  room.phase = "board";
}

function findPlayerByClient(room, clientId) {
  return Object.values(room.players).find((player) => player.clientId === clientId) || null;
}

export function publicState(room) {
  const current = room.current;
  const opened = Boolean(current?.opened);
  const showFinal = ["final_open", "final_judge", "done"].includes(room.phase);

  return {
    code: room.code,
    rev: room.rev || 0,
    updatedAt: room.updatedAt || 0,
    phase: room.phase,
    topics: room.pack.topics,
    values: room.pack.values,
    cells: room.pack.cells.map((row) => row.map(cellPublic)),
    players: playersList(room),
    notices: room.notices,
    settings: ensureSettings(room),
    cue: room.cue || null,
    chooserId: room.chooserId || null,
    closed: Boolean(room.closed),
    current: opened
      ? {
          topic: current.topic,
          value: current.value,
          prompt: current.prompt,
          handout: current.handout,
          answer: room.phase === "reveal" ? current.answer : null,
          opened: true,
          buzzersEnabled: current.buzzersEnabled,
          winnerId: current.winnerId,
          wrongIds: current.wrongIds,
          deadline: current.deadline || null,
          kind: current.kind || "normal",
          stake: current.stake || current.value,
          soloId: current.soloId || null,
          bids: current.bids || {},
        }
      : current
        ? {
            topic: current.topic,
            value: current.value,
            kind: current.kind || "normal",
            opened: false,
            bids: room.phase === "auction" ? current.bids || {} : {},
          }
        : null,
    final: room.final
      ? {
          prompt: showFinal ? room.final.prompt : null,
          handout: showFinal ? room.final.handout : null,
          answer: room.phase === "done" ? room.final.answer : null,
          wagers: room.final.wagers,
          answers: room.phase === "done" ? room.final.answers : {},
          judged: room.final.judged,
          answered: Object.fromEntries(Object.keys(room.final.answers).map((id) => [id, true])),
        }
      : null,
  };
}

export function hostState(room) {
  return {
    type: "state",
    role: "host",
    you: { id: "host", name: "Ведущий" },
    room: {
      code: room.code,
      phase: room.phase,
      joinUrl: room.joinUrl,
      qr: room.qr,
      boardUrl: room.boardUrl,
      boardQr: room.boardQr,
      topics: room.pack.topics,
      values: room.pack.values,
      cells: room.pack.cells.map((row) => row.map(cellPublic)),
      players: playersList(room),
      settings: ensureSettings(room),
      chooserId: room.chooserId || null,
      closed: Boolean(room.closed),
      current: room.current
        ? {
            topic: room.current.topic,
            value: room.current.value,
            prompt: room.current.opened ? room.current.prompt : null,
            handout: room.current.opened ? room.current.handout : null,
            answer: room.current.answer,
            opened: room.current.opened,
            buzzersEnabled: room.current.buzzersEnabled,
            winnerId: room.current.winnerId,
            wrongIds: room.current.wrongIds,
            deadline: room.current.deadline || null,
            kind: room.current.kind || "normal",
            stake: room.current.stake || room.current.value,
            soloId: room.current.soloId || null,
            bids: room.current.bids || {},
          }
        : null,
      final: room.final
        ? {
            prompt: room.final.prompt,
            handout: room.final.handout,
            answer: room.final.answer,
            wagers: room.final.wagers,
            answers: room.final.answers,
            judged: room.final.judged,
          }
        : null,
    },
  };
}

export function playerState(room, clientId) {
  const players = Array.isArray(room?.players) ? room.players : [];
  const you = players.find((player) => player.clientId === clientId) || null;
  return {
    type: "state",
    role: "player",
    you,
    room: {
      ...room,
      phase: room?.phase || "lobby",
      players,
      final: room.final
        ? {
            ...room.final,
            yourWager: you ? room.final.wagers[you.id] ?? null : null,
            yourAnswer: you ? room.final.answers?.[you.id] ?? null : null,
          }
        : null,
    },
  };
}

function applyJudge(room, correct, onChange) {
  const current = room.current;
  if (!current || !current.winnerId) return;
  const player = room.players[current.winnerId];
  if (!player) return;

  const stake = current.stake || current.value;
  if (correct) {
    player.score += stake;
    room.chooserId = player.id;
    pushCue(room, "correct");
    closeCell(room);
    onChange();
    return;
  }

  player.score -= stake;
  pushCue(room, "wrong");
  current.wrongIds.push(player.id);
  current.winnerId = null;
  const solo = Boolean(current.soloId);
  const canBuzz = !solo && Object.values(room.players).some((item) => !current.wrongIds.includes(item.id));
  if (canBuzz) {
    room.phase = "buzz";
    current.buzzersEnabled = true;
    current.deadline = Date.now() + ensureSettings(room).buzzSeconds * 1000;
  } else {
    room.phase = "reveal";
    current.buzzersEnabled = false;
    current.deadline = null;
  }
  onChange();
}

export function createEngine(room, onChange) {
  let timer = null;

  const clearTimer = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };

  const startAnswerTimer = () => {
    clearTimer();
    const wait = Math.max(0, (room.current?.deadline || Date.now()) - Date.now());
    timer = setTimeout(expireAnswer, wait);
  };

  const startSoloAnswer = () => {
    if (!room.current?.soloId) return;
    room.current.winnerId = room.current.soloId;
    room.current.buzzersEnabled = false;
    room.phase = "answering";
    room.current.deadline = Date.now() + ensureSettings(room).answerSeconds * 1000;
    pushCue(room, "buzz");
    startAnswerTimer();
    onChange();
  };

  const openBuzzers = () => {
    if (!room.current || room.phase !== "open") return;
    if (room.current.soloId) {
      startSoloAnswer();
      return;
    }
    room.current.buzzersEnabled = true;
    room.phase = "buzz";
    room.current.deadline = Date.now() + ensureSettings(room).buzzSeconds * 1000;
    pushCue(room, "buzzers");
    startBuzzTimer();
    onChange();
  };

  const startReadTimer = () => {
    clearTimer();
    const wait = Math.max(0, (room.current?.deadline || Date.now()) - Date.now());
    timer = setTimeout(openBuzzers, wait);
  };

  const beginQuestion = (settings) => {
    const solo = Boolean(room.current.soloId);
    room.notices = {};
    room.current.opened = true;
    room.current.winnerId = solo ? room.current.soloId : null;
    room.current.buzzersEnabled = !solo && settings.readSeconds === 0;
    if (solo && settings.readSeconds === 0) {
      startSoloAnswer();
      return;
    }
    room.current.deadline = Date.now() + (settings.readSeconds === 0 ? settings.buzzSeconds : settings.readSeconds) * 1000;
    room.phase = settings.readSeconds === 0 ? "buzz" : "open";
    pushCue(room, settings.readSeconds === 0 ? "buzzers" : "open");
    if (room.phase === "buzz") startBuzzTimer();
    else startReadTimer();
  };

  const expireBuzz = () => {
    if (room.phase !== "buzz" || !room.current) return;
    room.phase = "reveal";
    room.current.buzzersEnabled = false;
    room.current.deadline = null;
    pushCue(room, "time");
    onChange();
  };

  const expireAnswer = () => {
    if (room.phase !== "answering" || !room.current) return;
    applyJudge(room, false, () => {
      clearTimer();
      onChange();
    });
    if (room.phase === "buzz") startBuzzTimer();
  };

  const tickDeadlines = () => {
    if (!room.current?.deadline || Date.now() < room.current.deadline) return;
    if (room.phase === "open") openBuzzers();
    else if (room.phase === "buzz") expireBuzz();
    else if (room.phase === "answering") expireAnswer();
  };

  const startBuzzTimer = () => {
    clearTimer();
    const wait = Math.max(0, (room.current?.deadline || Date.now()) - Date.now());
    timer = setTimeout(expireBuzz, wait);
  };

  const resumeTimers = () => {
    if (!room.current) return;
    if (room.phase === "preview") {
      room.current.opened = true;
      room.phase = "open";
      room.current.deadline = Date.now() + ensureSettings(room).readSeconds * 1000;
    }
    if (room.phase === "open") startReadTimer();
    else if (room.phase === "buzz") startBuzzTimer();
    else if (room.phase === "answering") startAnswerTimer();
  };

  const notice = (clientId, message) => {
    if (!clientId) return;
    room.notices[clientId] = message;
    onChange();
  };

  const handle = (message) => {
    const clientId = message.clientId;
    if (message.type === "player:ping" || message.type === "player:sync") {
      const player = findPlayerByClient(room, clientId);
      if (player) player.lastSeen = Date.now();
      tickDeadlines();
      return;
    }

    if (message.type === "room:close") {
      clearTimer();
      room.closed = true;
      room.phase = "closed";
      room.current = null;
      onChange();
      return;
    }

    if (message.type === "player:join") {
      const name = String(message.name || "").trim().slice(0, 24);
      if (!name) return notice(clientId, "Введите имя");
      let player = message.playerId ? room.players[message.playerId] : null;
      if (!player) player = findPlayerByClient(room, clientId);
      if (player && player.clientId !== clientId && Date.now() - player.lastSeen < 12000) {
        return notice(clientId, "Этот игрок уже в комнате");
      }
      if (!player) {
        const taken = Object.values(room.players).some((item) => item.name.toLowerCase() === name.toLowerCase());
        if (taken) return notice(clientId, "Такое имя уже есть в комнате");
        player = { id: makeId(), clientId, name, score: 0, lastSeen: Date.now() };
        room.players[player.id] = player;
      } else {
        player.clientId = clientId;
        player.lastSeen = Date.now();
      }
      delete room.notices[clientId];
      onChange();
      return;
    }

    const player = findPlayerByClient(room, clientId);
    if (!player) return notice(clientId, "Сначала войдите в комнату");
    player.lastSeen = Date.now();

    if (message.type === "player:bid") {
      if (room.phase !== "auction" || !room.current) return;
      const { min, max } = bidRange(player, room.current.value);
      const amount = Math.floor(Number(message.amount) || 0);
      if (amount < min || amount > max) return notice(clientId, `Ставка от ${min} до ${max}`);
      room.current.bids[player.id] = { amount, at: Date.now() };
      delete room.notices[clientId];
      onChange();
      return;
    }

    if (message.type === "player:select") {
      if (room.phase !== "board") return;
      if (room.chooserId && room.chooserId !== player.id) return notice(clientId, "Сейчас выбирает другой игрок");
      try {
        host({ type: "host:select", topicIndex: message.topicIndex, valueIndex: message.valueIndex });
      } catch (error) {
        notice(clientId, error.message);
      }
      return;
    }

    if (message.type === "player:buzz") {
      tickDeadlines();
      if (room.phase === "open" && room.current && !room.current.soloId && room.current.deadline && Date.now() >= room.current.deadline - 250) {
        openBuzzers();
      }
      if (room.phase !== "buzz" || !room.current?.buzzersEnabled) return;
      if (room.current.soloId && room.current.soloId !== player.id) return;
      if (room.current.wrongIds.includes(player.id)) return;
      if (room.current.winnerId) return;
      room.current.winnerId = player.id;
      room.current.buzzersEnabled = false;
      room.phase = "answering";
      pushCue(room, "buzz");
      room.current.deadline = Date.now() + ensureSettings(room).answerSeconds * 1000;
      startAnswerTimer();
      delete room.notices[clientId];
      onChange();
      return;
    }

    if (message.type === "player:wager") {
      if (room.phase !== "final_wager" || !room.final) return notice(clientId, "Сейчас нельзя сделать ставку");
      const max = Math.max(player.score, 0);
      room.final.wagers[player.id] = Math.max(0, Math.min(max, Math.floor(Number(message.amount) || 0)));
      onChange();
      return;
    }

    if (message.type === "player:finalAnswer") {
      if (room.phase !== "final_open" || !room.final) return notice(clientId, "Финальный вопрос ещё закрыт");
      const text = String(message.text || "").trim().slice(0, 80);
      if (!text) return notice(clientId, "Введите ответ");
      room.final.answers[player.id] = text;
      onChange();
    }
  };

  const host = (message) => {
    if (message.type === "host:start") {
      if (!Object.keys(room.players).length) throw new Error("Нужен хотя бы один игрок");
      room.phase = "board";
      room.chooserId = lowestScoreChooser(room);
      pushCue(room, "start");
      onChange();
      return;
    }
    if (message.type === "host:restart") {
      clearTimer();
      room.pack = createRandomPack();
      room.phase = "lobby";
      room.current = null;
      room.lastResult = null;
      room.final = null;
      room.notices = {};
      room.chooserId = null;
      room.closed = false;
      for (const player of Object.values(room.players)) player.score = 0;
      onChange();
      return;
    }
    if (message.type === "host:settings") {
      room.settings = {
        readSeconds: clampSeconds(message.readSeconds, DEFAULT_SETTINGS.readSeconds),
        buzzSeconds: clampSeconds(message.buzzSeconds, DEFAULT_SETTINGS.buzzSeconds),
        answerSeconds: clampSeconds(message.answerSeconds, DEFAULT_SETTINGS.answerSeconds),
        soundTarget: message.soundTarget === "board" ? "board" : "players",
      };
      onChange();
      return;
    }
    if (message.type === "host:select") {
      if (room.closed || room.phase === "closed") throw new Error("Комната закрыта");
      if (room.phase !== "board") throw new Error("Сейчас нельзя выбрать клетку");
      room.notices = {};
      const topicIndex = Number(message.topicIndex);
      const valueIndex = Number(message.valueIndex);
      const cell = room.pack.cells[topicIndex]?.[valueIndex];
      if (!cell || cell.played) throw new Error("Эта клетка уже сыграна");
      const settings = ensureSettings(room);
      room.current = {
        topicIndex,
        valueIndex,
        topic: cell.topic,
        value: cell.value,
        stake: cell.value,
        kind: cell.kind || "normal",
        prompt: cell.prompt,
        answer: cell.answer,
        handout: cell.handout,
        opened: false,
        buzzersEnabled: false,
        winnerId: null,
        soloId: null,
        bids: {},
        wrongIds: [],
        deadline: null,
      };
      if (room.current.kind === "cat") {
        room.phase = "cat_assign";
        pushCue(room, "cat");
        onChange();
        return;
      }
      if (room.current.kind === "auction") {
        room.phase = "auction";
        pushCue(room, "auction");
        onChange();
        return;
      }
      beginQuestion(settings);
      onChange();
      return;
    }
    if (message.type === "host:assignCat") {
      if (room.phase !== "cat_assign" || !room.current) throw new Error("Сейчас нет кота в мешке");
      const player = room.players[message.playerId];
      if (!player) throw new Error("Игрок не найден");
      room.current.soloId = player.id;
      beginQuestion(ensureSettings(room));
      onChange();
      return;
    }
    if (message.type === "host:closeAuction") {
      if (room.phase !== "auction" || !room.current) throw new Error("Сейчас нет вопроса со ставкой");
      const bids = Object.entries(room.current.bids);
      if (!bids.length) throw new Error("Нужна хотя бы одна ставка");
      bids.sort((a, b) => b[1].amount - a[1].amount || a[1].at - b[1].at);
      room.current.soloId = bids[0][0];
      room.current.stake = bids[0][1].amount;
      beginQuestion(ensureSettings(room));
      onChange();
      return;
    }
    if (message.type === "host:nobody") {
      if (!room.current || !["open", "buzz", "reveal"].includes(room.phase)) throw new Error("Сейчас нет открытого вопроса");
      clearTimer();
      room.phase = "reveal";
      room.current.buzzersEnabled = false;
      room.current.deadline = null;
      pushCue(room, "time");
      onChange();
      return;
    }
    if (message.type === "host:judge") {
      if (room.phase !== "answering") throw new Error("Сейчас никто не отвечает");
      clearTimer();
      applyJudge(room, Boolean(message.correct), onChange);
      if (room.phase === "buzz") startBuzzTimer();
      return;
    }
    if (message.type === "host:toBoard") {
      clearTimer();
      if (room.phase === "reveal") closeCell(room);
      else throw new Error("Сейчас нельзя вернуться к табло");
      room.notices = {};
      onChange();
      return;
    }
    if (message.type === "host:adjust") {
      const player = room.players[message.playerId];
      if (!player) throw new Error("Игрок не найден");
      player.score += Number(message.delta) || 0;
      onChange();
      return;
    }
    if (message.type === "host:final") {
      if (!allPlayed(room)) throw new Error("Сначала сыграйте все клетки");
      room.phase = "final_wager";
      room.final = {
        prompt: room.pack.final.prompt,
        answer: room.pack.final.answer,
        handout: room.pack.final.handout,
        wagers: {},
        answers: {},
        judged: {},
      };
      for (const player of Object.values(room.players)) {
        if (player.score <= 0) room.final.wagers[player.id] = 0;
      }
      onChange();
      return;
    }
    if (message.type === "host:openFinal") {
      if (room.phase !== "final_wager") throw new Error("Сначала соберите ставки");
      const missing = Object.values(room.players).filter((player) => room.final.wagers[player.id] == null);
      if (missing.length) throw new Error("Ещё не все сделали ставку");
      room.phase = "final_open";
      onChange();
      return;
    }
    if (message.type === "host:judgeFinal") {
      if (!["final_open", "final_judge"].includes(room.phase)) throw new Error("Финал ещё не открыт");
      const player = room.players[message.playerId];
      if (!player) throw new Error("Игрок не найден");
      if (room.final.judged[player.id] != null) throw new Error("Этот ответ уже оценён");
      const wager = room.final.wagers[player.id] || 0;
      player.score += message.correct ? wager : -wager;
      room.final.judged[player.id] = Boolean(message.correct);
      room.phase = "final_judge";
      if (Object.keys(room.players).every((id) => room.final.judged[id] != null)) room.phase = "done";
      onChange();
    }
  };

  resumeTimers();
  setInterval(tickDeadlines, 100);
  return { handle, host };
}
