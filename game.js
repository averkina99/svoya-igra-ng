import { createRandomPack } from "./questions.js";

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function makeCode() {
  let code = "";
  for (let i = 0; i < 4; i += 1) code += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  return code;
}

export function makeId() {
  return Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6);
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
    joinUrl: "",
    qr: "",
  };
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
    phase: room.phase,
    topics: room.pack.topics,
    values: room.pack.values,
    cells: room.pack.cells.map((row) => row.map(cellPublic)),
    players: playersList(room),
    notices: room.notices,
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
      topics: room.pack.topics,
      values: room.pack.values,
      cells: room.pack.cells.map((row) => row.map(cellPublic)),
      players: playersList(room),
      current: room.current
        ? {
            topic: room.current.topic,
            value: room.current.value,
            prompt: room.current.prompt,
            handout: room.current.handout,
            answer: room.current.answer,
            opened: room.current.opened,
            buzzersEnabled: room.current.buzzersEnabled,
            winnerId: room.current.winnerId,
            wrongIds: room.current.wrongIds,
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
  const you = room.players.find((player) => player.clientId === clientId) || null;
  return {
    type: "state",
    role: "player",
    you,
    room: {
      ...room,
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

  if (correct) {
    player.score += current.value;
    closeCell(room);
    onChange();
    return;
  }

  player.score -= current.value;
  current.wrongIds.push(player.id);
  current.winnerId = null;
  const canBuzz = Object.values(room.players).some((item) => !current.wrongIds.includes(item.id));
  if (canBuzz) {
    room.phase = "buzz";
    current.buzzersEnabled = true;
  } else {
    room.phase = "reveal";
    current.buzzersEnabled = false;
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
    timer = setTimeout(() => {
      if (room.phase !== "answering" || !room.current) return;
      applyJudge(room, false, () => {
        clearTimer();
        onChange();
      });
    }, 10000);
  };

  const notice = (clientId, message) => {
    if (!clientId) return;
    room.notices[clientId] = message;
    onChange();
  };

  const handle = (message) => {
    const clientId = message.clientId;
    if (message.type === "player:ping") {
      const player = findPlayerByClient(room, clientId);
      if (player) {
        player.lastSeen = Date.now();
        onChange();
      }
      return;
    }

    if (message.type === "player:join") {
      const name = String(message.name || "").trim().slice(0, 24);
      if (!name) return notice(clientId, "Введите имя");
      let player = message.playerId ? room.players[message.playerId] : null;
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

    if (message.type === "player:buzz") {
      if (room.phase !== "buzz" || !room.current?.buzzersEnabled) return notice(clientId, "Кнопка ещё закрыта");
      if (room.current.wrongIds.includes(player.id)) return notice(clientId, "Вы уже отвечали на этот вопрос");
      if (room.current.winnerId) return;
      room.current.winnerId = player.id;
      room.current.buzzersEnabled = false;
      room.phase = "answering";
      startAnswerTimer();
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
      onChange();
      return;
    }
    if (message.type === "host:select") {
      if (room.phase !== "board") throw new Error("Сейчас нельзя выбрать клетку");
      const topicIndex = Number(message.topicIndex);
      const valueIndex = Number(message.valueIndex);
      const cell = room.pack.cells[topicIndex]?.[valueIndex];
      if (!cell || cell.played) throw new Error("Эта клетка уже сыграна");
      room.current = {
        topicIndex,
        valueIndex,
        topic: cell.topic,
        value: cell.value,
        prompt: cell.prompt,
        answer: cell.answer,
        handout: cell.handout,
        opened: false,
        buzzersEnabled: false,
        winnerId: null,
        wrongIds: [],
      };
      room.phase = "preview";
      onChange();
      return;
    }
    if (message.type === "host:open") {
      if (room.phase !== "preview" || !room.current) throw new Error("Сначала выберите вопрос");
      room.current.opened = true;
      room.phase = "open";
      onChange();
      return;
    }
    if (message.type === "host:buzzers") {
      if (room.phase !== "open" || !room.current) throw new Error("Сначала откройте вопрос");
      room.current.buzzersEnabled = true;
      room.phase = "buzz";
      onChange();
      return;
    }
    if (message.type === "host:nobody") {
      if (!room.current || !["open", "buzz", "reveal"].includes(room.phase)) throw new Error("Сейчас нет открытого вопроса");
      clearTimer();
      room.phase = "reveal";
      room.current.buzzersEnabled = false;
      onChange();
      return;
    }
    if (message.type === "host:judge") {
      if (room.phase !== "answering") throw new Error("Сейчас никто не отвечает");
      clearTimer();
      applyJudge(room, Boolean(message.correct), onChange);
      return;
    }
    if (message.type === "host:toBoard") {
      if (room.phase === "reveal") closeCell(room);
      else if (room.phase === "preview") {
        room.current = null;
        room.phase = "board";
      } else throw new Error("Сейчас нельзя вернуться к табло");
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

  return { handle, host };
}
