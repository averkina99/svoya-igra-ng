import mqtt from "https://esm.sh/mqtt@5.10.4";
import QRCode from "https://esm.sh/qrcode@1.5.4";
import { bidRange, createEngine, createRoom, ensureSettings, hostState, makeCode, makeId, playerState, publicState } from "./game.js?v=26";

const app = document.querySelector("#app");
const zoom = document.querySelector("#zoom");
const params = new URLSearchParams(location.search);
const BROKERS = ["wss://broker.emqx.io:8084/mqtt", "wss://broker.hivemq.com:8884/mqtt"];

const store = {
  client: null,
  clients: [],
  connected: false,
  lastStateAt: 0,
  lastReconnectAt: 0,
  listenStartedAt: 0,
  toast: "",
  toastTimer: null,
  error: "",
  role: localStorage.getItem("si-role") || null,
  roomCode: params.get("room") || localStorage.getItem("si-room") || "",
  hostToken: localStorage.getItem("si-host") || "",
  clientId: localStorage.getItem("si-client") || makeId(),
  playerId: localStorage.getItem("si-player") || "",
  playerName: localStorage.getItem("si-name") || "",
  room: null,
  engine: null,
  publicRoom: null,
  state: null,
  pingTimer: null,
  tickTimer: null,
  hostScreen: "play",
  burstTimers: [],
  lastCueSeq: 0,
  cuePrimed: false,
  audioReady: false,
  audioCtx: null,
  boardQr: "",
  boardQrCode: "",
  viewSignature: "",
  rooms: {},
  appClickBound: false,
  pressing: false,
  renderQueued: false,
  lastPointerActionAt: 0,
  pointerHandled: false,
  pendingCmd: null,
  pendingAction: "",
  pressTimer: null,
  cmdTimer: null,
  readSyncAt: 0,
};

const BUILD = 26;

localStorage.setItem("si-client", store.clientId);

function topic(kind) {
  return `svoya-ng/${store.roomCode}/${kind}`;
}

function joinUrl(code) {
  const url = new URL(location.href);
  url.search = "";
  url.hash = "";
  url.searchParams.set("room", code);
  return url.toString();
}

function boardUrl(code) {
  const url = new URL(joinUrl(code));
  url.searchParams.set("board", "1");
  return url.toString();
}

function persistHost() {
  if (store.role !== "host" || !store.room) return;
  localStorage.setItem("si-role", "host");
  localStorage.setItem("si-room", store.room.code);
  localStorage.setItem("si-host", store.room.hostToken);
  localStorage.setItem("si-room-state", JSON.stringify(store.room));
}

function publish(kind, payload, retain = false) {
  const body = JSON.stringify(payload);
  let sent = false;
  for (const client of store.clients) {
    if (!client?.connected) continue;
    client.publish(topic(kind), body, { qos: 1, retain });
    sent = true;
  }
  return sent;
}

function rememberPlayerCommand(payload) {
  store.pendingCmd = { payload, tries: 0, at: Date.now() };
  store.pendingAction = payload.type;
  startCommandRetry();
}

function startCommandRetry() {
  if (store.cmdTimer) return;
  store.cmdTimer = setInterval(() => {
    retryPlayerCommand();
    if (!store.pendingCmd) {
      clearInterval(store.cmdTimer);
      store.cmdTimer = null;
    }
  }, 250);
}

function retryPlayerCommand() {
  const pending = store.pendingCmd;
  if (!pending || store.role !== "player") return;
  if (Date.now() - pending.at > 8000) {
    store.pendingCmd = null;
    store.pendingAction = "";
    store.error = "Нажатие не дошло. Нажмите ещё раз.";
    render();
    return;
  }
  pending.tries += 1;
  publish("cmd", pending.payload);
  requestFreshState();
}

function clearPlayerCommand() {
  store.pendingCmd = null;
  store.pendingAction = "";
}

async function checkBuild() {
  try {
    const response = await fetch(`./version.json?_=${Date.now()}`, { cache: "no-store" });
    const data = await response.json();
    if (Number(data.v) > BUILD) location.reload();
  } catch {
    // A missing version file must not stop the game.
  }
}

function showToast(message) {
  store.toast = message;
  clearTimeout(store.toastTimer);
  store.toastTimer = setTimeout(() => {
    store.toast = "";
    render();
  }, 2500);
  render();
}

function readSettingsInputs() {
  return {
    readSeconds: app.querySelector("#readSeconds")?.value,
    buzzSeconds: app.querySelector("#buzzSeconds")?.value,
    answerSeconds: app.querySelector("#answerSeconds")?.value,
    soundTarget: app.querySelector("#soundTarget")?.value,
  };
}

function applyVisibleSettings() {
  if (!app.querySelector("#readSeconds")) return;
  store.engine.host({ type: "host:settings", ...readSettingsInputs() });
}

function publishRoomCard(closed = false) {
  if (!store.room?.code) return;
  const topicName = `svoya-ng/rooms/${store.room.code}`;
  const body = closed
    ? ""
    : JSON.stringify({
        code: store.room.code,
        phase: store.room.closed ? "closed" : store.room.phase,
        players: Object.keys(store.room.players || {}).length,
        updatedAt: Date.now(),
      });
  for (const client of store.clients) {
    if (!client?.connected) continue;
    client.publish(topicName, body, { qos: 1, retain: true });
  }
}

function publishHostState() {
  if (!store.room) return;
  store.room.rev = (store.room.rev || 0) + 1;
  store.room.updatedAt = Date.now();
  publish("state", publicState(store.room), true);
  publishRoomCard(Boolean(store.room.closed));
}

function burstHostState() {
  publishHostState();
  store.burstTimers.forEach((timer) => clearTimeout(timer));
  store.burstTimers = [120, 280, 500].map((delay) => setTimeout(publishHostState, delay));
}

function refreshHostView() {
  if (!store.room) return;
  store.state = hostState(store.room);
  persistHost();
  burstHostState();
  render();
}

function questionFallback(room) {
  const current = room?.current || {};
  const prompt = current.prompt || "Вопрос открывается…";
  return `<section class="panel">
    <div class="brand">Вопрос</div>
    <p class="prompt">${escapeHtml(prompt)}</p>
  </section>`;
}

function refreshPlayerView() {
  if (!store.publicRoom) return;
  try {
    store.state = playerState(store.publicRoom, store.clientId);
  } catch {
    store.state = {
      type: "state",
      role: "player",
      you: null,
      room: { code: store.roomCode, phase: store.publicRoom.phase || "lobby", players: [], current: store.publicRoom.current || null },
    };
  }
  const notice = store.publicRoom.notices?.[store.clientId];
  store.error = notice || "";
  if (store.state.you) {
    store.playerId = store.state.you.id;
    localStorage.setItem("si-player", store.playerId);
    localStorage.setItem("si-role", "player");
    localStorage.setItem("si-room", store.publicRoom.code);
    localStorage.setItem("si-name", store.state.you.name);
    const pending = store.pendingCmd?.payload;
    const you = store.state.you;
    const room = store.state.room;
    if (pending?.type === "player:bid" && room.current?.bids?.[you.id]) clearPlayerCommand();
    if (pending?.type === "player:buzz" && (room.current?.winnerId === you.id || room.phase === "answering" || room.phase === "reveal")) clearPlayerCommand();
    if (pending?.type === "player:select" && room.phase !== "board") clearPlayerCommand();
    if (pending?.type === "player:wager" && room.final?.yourWager != null) clearPlayerCommand();
    if (pending?.type === "player:finalAnswer" && room.final?.yourAnswer) clearPlayerCommand();
    if (notice) clearPlayerCommand();
  }
  try {
    sessionStorage.setItem(`si-live-${store.publicRoom.code}`, JSON.stringify(store.publicRoom));
  } catch {
    // A full phone storage must not hide the question.
  }
  try {
    render();
  } catch {
    const phase = store.publicRoom.phase || "";
    if (["open", "buzz", "answering", "reveal"].includes(phase)) {
      app.innerHTML = `<button class="back" data-action="leave">Выйти</button>${questionFallback(store.publicRoom)}`;
      bind();
    }
  }
  try {
    maybePlayCue(store.publicRoom);
  } catch {
    // Sound must never block the question screen.
  }
}

function soundTargetOf(room) {
  return room?.settings?.soundTarget === "board" ? "board" : "players";
}

function shouldPlaySound(room) {
  const target = soundTargetOf(room);
  if (store.role === "board") return target === "board";
  if (store.role === "player") return target === "players";
  return false;
}

function unlockAudio() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return;
  if (!store.audioCtx) store.audioCtx = new Ctx();
  if (store.audioCtx.state === "suspended") store.audioCtx.resume();
  store.audioReady = true;
}

function tone(freq, start, duration, type = "sine", gain = 0.16) {
  const ctx = store.audioCtx;
  if (!ctx) return;
  const osc = ctx.createOscillator();
  const amp = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, ctx.currentTime + start);
  amp.gain.setValueAtTime(gain, ctx.currentTime + start);
  amp.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + start + duration);
  osc.connect(amp);
  amp.connect(ctx.destination);
  osc.start(ctx.currentTime + start);
  osc.stop(ctx.currentTime + start + duration);
}

function playCue(type) {
  if (!store.audioReady || !store.audioCtx) return;
  if (type === "start") {
    tone(392, 0, 0.18, "triangle", 0.14);
    tone(523, 0.16, 0.18, "triangle", 0.14);
    tone(659, 0.32, 0.28, "triangle", 0.16);
    return;
  }
  if (type === "open") {
    tone(440, 0, 0.12, "sine", 0.12);
    tone(554, 0.1, 0.18, "sine", 0.12);
    return;
  }
  if (type === "buzzers") {
    tone(784, 0, 0.1, "square", 0.08);
    tone(784, 0.14, 0.12, "square", 0.08);
    return;
  }
  if (type === "buzz") {
    tone(880, 0, 0.16, "square", 0.1);
    return;
  }
  if (type === "correct") {
    tone(523, 0, 0.12, "triangle", 0.14);
    tone(784, 0.12, 0.22, "triangle", 0.16);
    return;
  }
  if (type === "wrong" || type === "time") {
    tone(196, 0, 0.28, "sawtooth", 0.1);
    tone(147, 0.12, 0.28, "sawtooth", 0.1);
    return;
  }
  if (type === "cat") {
    tone(330, 0, 0.12, "triangle", 0.12);
    tone(247, 0.12, 0.18, "triangle", 0.12);
    return;
  }
  if (type === "auction") {
    tone(349, 0, 0.1, "square", 0.08);
    tone(440, 0.1, 0.1, "square", 0.08);
    tone(523, 0.2, 0.16, "square", 0.08);
  }
}

function maybePlayCue(room) {
  const seq = Number(room?.cue?.seq) || 0;
  if (!store.cuePrimed) {
    store.cuePrimed = true;
    store.lastCueSeq = seq;
    return;
  }
  if (!seq || seq === store.lastCueSeq) return;
  store.lastCueSeq = seq;
  if (!shouldPlaySound(room)) return;
  playCue(room.cue.type);
}

function soundUnlockHtml(room) {
  if (store.role === "board") return "";
  if (!shouldPlaySound(room) || store.audioReady) return "";
  return `<button class="gold wide" data-action="unlockSound" style="margin:12px 0">Включить звук</button>`;
}

function chooserName(room) {
  return room.players?.find((player) => player.id === room.chooserId)?.name || "";
}

function chooserBanner(room, you) {
  const name = chooserName(room);
  if (!name) return "";
  if (you && you.id === room.chooserId) return `<div class="banner">Вы выбираете вопрос</div>`;
  return `<div class="banner">Вопрос выбирает ${escapeHtml(name)}</div>`;
}

function closedScreen(code) {
  return `<section class="lobby-card"><div class="brand">Комната закрыта</div><p class="lead">Комната ${escapeHtml(code || "")} больше не открыта.</p></section>`;
}

async function ensureBoardQr(code) {
  const roomCode = String(code || "").trim().toUpperCase();
  if (!roomCode) return;
  if (store.boardQr && store.boardQrCode === roomCode) return;
  store.boardQrCode = roomCode;
  try {
    store.boardQr = await QRCode.toDataURL(joinUrl(roomCode), {
      margin: 1,
      width: 360,
      color: { dark: "#06145c", light: "#f7f1de" },
    });
  } catch {
    store.boardQr = "";
  }
  if (store.role === "board") render();
}

function boardJoinHtml(room, compact) {
  const code = escapeHtml(room?.code || store.roomCode || "");
  const qr = store.boardQr ? `<img class="qr" src="${store.boardQr}" alt="QR-код для входа в игру" />` : "";
  if (compact) {
    return `<aside class="board-join compact">
      ${qr}
      <div class="code">${code}</div>
    </aside>`;
  }
  return `<div class="board-join">
    <div class="code">${code}</div>
    ${qr}
  </div>`;
}

function refreshBoardView() {
  if (!store.publicRoom) return;
  store.state = { type: "state", role: "board", room: store.publicRoom };
  store.error = "";
  localStorage.setItem("si-role", "board");
  localStorage.setItem("si-room", store.publicRoom.code);
  try {
    render();
  } catch (error) {
    store.error = "Не удалось показать табло";
  }
  try {
    maybePlayCue(store.publicRoom);
  } catch {
    // Sound must never block the board screen.
  }
  ensureBoardQr(store.publicRoom.code || store.roomCode);
}

function connectBroker(url) {
  const client = mqtt.connect(url, {
    clientId: `si-${store.clientId}-${Math.random().toString(16).slice(2, 6)}`,
    reconnectPeriod: 2000,
    connectTimeout: 8000,
  });
  client.brokerUrl = url;
  store.clients.push(client);
  store.client = client;
  client.on("connect", () => {
    store.connected = store.clients.some((item) => item.connected);
    store.error = "";
    if (store.role === "host") {
      client.subscribe(topic("cmd"), { qos: 1 });
      publishHostState();
    } else if (store.role === "player") {
      client.subscribe(topic("state"), { qos: 1 });
      publish("cmd", {
        type: "player:join",
        clientId: store.clientId,
        playerId: store.playerId || undefined,
        name: store.playerName,
      });
    } else if (store.role === "board") {
      client.subscribe(topic("state"), { qos: 1 });
    } else if (store.role === "rooms") {
      client.subscribe("svoya-ng/rooms/+", { qos: 1 });
    }
    flushPlayerQueue();
    render();
  });
  client.on("message", (name, raw) => {
    if (store.role === "rooms" && name.startsWith("svoya-ng/rooms/")) {
      const code = name.slice("svoya-ng/rooms/".length);
      if (!raw || !String(raw)) {
        delete store.rooms[code];
      } else {
        try {
          store.rooms[code] = JSON.parse(String(raw));
        } catch {
          delete store.rooms[code];
        }
      }
      render();
      return;
    }
    let message;
    try {
      message = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (store.role === "host" && name === topic("cmd")) {
      store.engine.handle(message);
      if (message.type === "player:ping" || message.type === "player:sync") publishHostState();
    }
    if ((store.role === "player" || store.role === "board") && name === topic("state")) {
      if (!acceptIncomingState(message)) return;
      store.publicRoom = message;
      store.lastStateAt = Date.now();
      if (store.role === "board") refreshBoardView();
      else refreshPlayerView();
    }
  });
  client.on("close", () => {
    store.connected = store.clients.some((item) => item.connected);
  });
}

function connectAll() {
  store.clients.forEach((client) => {
    try {
      client.end(true);
    } catch {
      // Ignore a broker that is already closed.
    }
  });
  store.clients = [];
  store.client = null;
  store.connected = false;
  store.listenStartedAt = Date.now();
  store.lastReconnectAt = Date.now();
  BROKERS.forEach((url) => connectBroker(url));
  setTimeout(() => {
    if (!store.connected && store.role) {
      store.error = "Нет связи. Проверьте интернет на телефонах.";
      render();
    }
  }, 9000);
}

function ensureBrokers() {
  store.clients = store.clients.filter((client) => client && !client.disconnecting);
  for (const url of BROKERS) {
    const alive = store.clients.some((client) => client.connected && client.brokerUrl === url);
    const pending = store.clients.some((client) => !client.connected && client.brokerUrl === url);
    if (!alive && !pending) connectBroker(url);
  }
  store.connected = store.clients.some((client) => client.connected);
}

function flushPlayerQueue() {
  if (store.role !== "player" || !store.pendingCmd) return;
  publish("cmd", store.pendingCmd.payload);
}

function acceptIncomingState(message) {
  if (!message || message.code !== store.roomCode || !message.phase) return false;
  const incomingAt = Number(message.updatedAt) || 0;
  const currentAt = Number(store.publicRoom?.updatedAt) || 0;
  if (!incomingAt && currentAt) return false;
  if (incomingAt && currentAt && incomingAt < currentAt) return false;
  return true;
}

function cachedPublicRoom(code) {
  try {
    const room = JSON.parse(sessionStorage.getItem(`si-live-${code}`) || "null");
    if (room?.code === code && room.phase) return room;
  } catch {
    // Ignore a broken cached room.
  }
  return null;
}

function requestFreshState() {
  if (store.role === "player") {
    publish("cmd", {
      type: store.state?.you ? "player:sync" : "player:join",
      clientId: store.clientId,
      playerId: store.playerId || undefined,
      name: store.playerName,
    });
  }
  if (store.role === "board") publish("cmd", { type: "player:sync", clientId: store.clientId });
}

function ensureLive() {
  if (store.role === "host") {
    if (!store.clients.some((client) => client.connected)) ensureBrokers();
    return;
  }
  if (store.role !== "player" && store.role !== "board") return;
  const stale = store.lastStateAt && Date.now() - store.lastStateAt > 2000;
  const silent = !store.lastStateAt && store.listenStartedAt && Date.now() - store.listenStartedAt > 2000;
  const offline = !store.clients.some((client) => client.connected);
  if (offline || silent) {
    if (Date.now() - store.lastReconnectAt < 1500) return;
    store.lastReconnectAt = Date.now();
    ensureBrokers();
    return;
  }
  if (stale) requestFreshState();
}

function wakeRoom() {
  keepAwake();
  if (!store.role) return;
  if (!store.clients.some((client) => client.connected)) {
    ensureLive();
    return;
  }
  requestFreshState();
  if (store.role === "host" && store.room) refreshHostView();
  if (store.role === "board" && store.publicRoom?.settings?.soundTarget === "board") unlockAudio();
}

function watchConnection() {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") wakeRoom();
  });
  window.addEventListener("pageshow", wakeRoom);
  window.addEventListener("focus", wakeRoom);
}

function startPing() {
  clearInterval(store.pingTimer);
  store.pingTimer = setInterval(() => {
    if ((store.role === "player" || store.role === "board") && store.connected) requestFreshState();
    retryPlayerCommand();
    ensureLive();
    if (store.role === "host" && store.room) publishHostState();
  }, 700);
}

async function keepAwake() {
  try {
    await navigator.wakeLock?.request("screen");
  } catch {
    // Screen wake lock is optional.
  }
}

function remainingSeconds(deadline) {
  if (!deadline) return 0;
  return Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
}

function timerHtml(deadline, label) {
  if (!deadline) return "";
  return `<div class="timer" data-deadline="${deadline}" data-label="${escapeHtml(label)}">${escapeHtml(label)}: ${remainingSeconds(deadline)} сек</div>`;
}

function armPressWatch() {
  store.pressing = true;
  clearTimeout(store.pressTimer);
  store.pressTimer = setTimeout(() => {
    store.pressing = false;
    flushQueuedRender();
  }, 900);
}

function releasePress() {
  store.pressing = false;
  clearTimeout(store.pressTimer);
  flushQueuedRender();
}

function deferReleasePress() {
  clearTimeout(store.pressTimer);
  store.pressTimer = setTimeout(() => {
    store.pressing = false;
    flushQueuedRender();
  }, 450);
}

function eventElement(event) {
  const target = event.target;
  if (target instanceof Element) return target;
  return target?.parentElement || null;
}

function startTicker() {
  clearInterval(store.tickTimer);
  store.tickTimer = setInterval(() => {
    document.querySelectorAll("[data-deadline]").forEach((node) => {
      const deadline = Number(node.dataset.deadline);
      const left = remainingSeconds(deadline);
      node.textContent = `${node.dataset.label}: ${left} сек`;
      if (store.role !== "player" || left > 0) return;
      const room = store.state?.room;
      if (room?.phase !== "open" || room.current?.soloId) return;
      const btn = document.querySelector('[data-action="buzz"]');
      if (btn?.disabled) {
        btn.disabled = false;
        btn.textContent = "Отвечаю";
      }
      if (Date.now() - store.readSyncAt > 250) {
        store.readSyncAt = Date.now();
        requestFreshState();
      }
    });
  }, 100);
}

function leaveRoom() {
  clearInterval(store.pingTimer);
  store.pingTimer = null;
  clearInterval(store.tickTimer);
  store.tickTimer = null;
  store.burstTimers.forEach((timer) => clearTimeout(timer));
  store.burstTimers = [];
  store.hostScreen = "play";
  if (store.role === "host") publishRoomCard(true);
  store.clients.forEach((client) => {
    try {
      client.end(true);
    } catch {
      // Ignore a broker that is already closed.
    }
  });
  store.clients = [];
  store.client = null;
  ["si-role", "si-room", "si-host", "si-player", "si-room-state"].forEach((key) => localStorage.removeItem(key));
  document.body.classList.remove("board-mode", "board-started");
  store.boardQr = "";
  store.boardQrCode = "";
  store.viewSignature = "";
  store.rooms = {};
  store.connected = false;
  store.error = "";
  store.role = null;
  store.roomCode = "";
  store.hostToken = "";
  store.playerId = "";
  store.room = null;
  store.engine = null;
  store.publicRoom = null;
  store.state = null;
  store.lastCueSeq = 0;
  store.cuePrimed = false;
  history.replaceState({}, "", location.pathname);
  render();
}

async function becomeHost() {
  const saved = localStorage.getItem("si-room-state");
  store.room = saved && store.hostToken ? JSON.parse(saved) : createRoom(makeCode());
  if (store.hostToken && store.room.hostToken !== store.hostToken) store.room = createRoom(makeCode());
  ensureSettings(store.room);
  store.role = "host";
  store.hostScreen = "play";
  store.roomCode = store.room.code;
  store.room.joinUrl = joinUrl(store.room.code);
  store.room.boardUrl = boardUrl(store.room.code);
  store.room.qr = await QRCode.toDataURL(store.room.joinUrl, {
    margin: 1,
    width: 360,
    color: { dark: "#06145c", light: "#f7f1de" },
  });
  store.room.boardQr = await QRCode.toDataURL(store.room.boardUrl, {
    margin: 1,
    width: 360,
    color: { dark: "#06145c", light: "#f7f1de" },
  });
  store.engine = createEngine(store.room, refreshHostView);
  persistHost();
  store.state = hostState(store.room);
  connectAll();
  startPing();
  startTicker();
  keepAwake();
  render();
}

function becomePlayer(roomCode, name) {
  store.role = "player";
  store.roomCode = String(roomCode || "").trim().toUpperCase();
  store.playerName = String(name || "").trim();
  if (!store.roomCode) {
    store.error = "Введите код комнаты";
    render();
    return;
  }
  if (!store.playerName) {
    store.error = "Введите имя";
    render();
    return;
  }
  localStorage.setItem("si-name", store.playerName);
  const cached = cachedPublicRoom(store.roomCode);
  store.publicRoom = cached;
  try {
    store.state = cached
      ? playerState(cached, store.clientId)
      : {
          type: "state",
          role: "player",
          you: null,
          room: { code: store.roomCode, phase: "lobby", players: [] },
        };
  } catch {
    store.state = {
      type: "state",
      role: "player",
      you: null,
      room: { code: store.roomCode, phase: "lobby", players: [] },
    };
  }
  connectAll();
  startPing();
  startTicker();
  keepAwake();
  render();
}

function becomeRooms() {
  store.role = "rooms";
  store.roomCode = "";
  store.state = { type: "state", role: "rooms" };
  store.rooms = {};
  connectAll();
  startTicker();
  render();
}

function becomeBoard(roomCode) {
  store.role = "board";
  store.roomCode = String(roomCode || "").trim().toUpperCase();
  if (!store.roomCode) {
    store.error = "Введите код комнаты";
    render();
    return;
  }
  store.state = { type: "state", role: "board", room: { code: store.roomCode, phase: "lobby", players: [], topics: [], values: [], cells: [] } };
  localStorage.setItem("si-role", "board");
  localStorage.setItem("si-room", store.roomCode);
  document.body.classList.add("board-mode");
  connectAll();
  startPing();
  startTicker();
  keepAwake();
  unlockAudio();
  render();
  ensureBoardQr(store.roomCode);
}

function send(type, payload = {}) {
  store.error = "";
  if (type === "host:create") {
    becomeHost();
    return;
  }
  if (type === "player:join") {
    becomePlayer(payload.roomCode, payload.name);
    return;
  }
  if (type === "board:open") {
    becomeBoard(payload.roomCode);
    return;
  }
  if (type === "rooms:open") {
    becomeRooms();
    return;
  }
  if (type === "room:close") {
    const code = String(payload.code || "").trim().toUpperCase();
    if (!code) return;
    for (const client of store.clients) {
      if (!client?.connected) continue;
      client.publish(`svoya-ng/${code}/cmd`, JSON.stringify({ type: "room:close" }), { qos: 1 });
      client.publish(`svoya-ng/rooms/${code}`, "", { qos: 1, retain: true });
    }
    delete store.rooms[code];
    render();
    return;
  }
  if (store.role === "host") {
    try {
      store.engine.host({ type, ...payload });
    } catch (error) {
      store.error = error.message;
      render();
    }
    return;
  }
  if (store.role === "player") {
    const command = { type, clientId: store.clientId, playerId: store.playerId, ...payload };
    const sent = publish("cmd", command);
    if (["player:bid", "player:buzz", "player:select", "player:wager", "player:finalAnswer"].includes(type)) {
      rememberPlayerCommand(command);
      store.error = "";
      render();
      requestFreshState();
      return;
    }
    if (!sent) {
      store.error = "Связь ещё поднимается. Нажатие отправится само.";
      store.pendingCmd = { payload: command, tries: 0, at: Date.now() };
      startCommandRetry();
      render();
    }
  }
}

function handoutHtml(handout) {
  if (!handout) return "";
  if (handout.type === "text") {
    return `<div class="handout"><div class="text-card">${escapeHtml(handout.text)}</div></div>`;
  }
  const src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(handout.svg)}`;
  return `<div class="handout">
    <img src="${src}" alt="${escapeHtml(handout.alt || "Раздатка")}" />
    <button class="zoom-btn" data-zoom="${src}" data-alt="${escapeHtml(handout.alt || "Раздатка")}">Увеличить</button>
  </div>`;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function playersHtml(players, hostTools = false) {
  return `<div class="players">${players
    .map(
      (player) => `<div class="player">
        <div>${escapeHtml(player.name)}<br /><small>${player.connected ? "в игре" : "нет связи"}</small></div>
        <div class="spread">
          <strong>${player.score}</strong>
          ${
            hostTools
              ? `<span class="adjust">
                  <button data-adjust="${player.id}" data-delta="-100">−</button>
                  <button data-adjust="${player.id}" data-delta="100">+</button>
                </span>`
              : ""
          }
        </div>
      </div>`
    )
    .join("")}</div>`;
}

function boardHtml(room, interactive) {
  const topics = room.topics.map((topicName) => `<div class="topic">${escapeHtml(topicName)}</div>`).join("");
  const rows = room.values
    .map((value, valueIndex) =>
      room.topics
        .map((_, topicIndex) => {
          const cell = room.cells[topicIndex][valueIndex];
          return `<button class="cell ${cell.played ? "played" : ""}" data-topic="${topicIndex}" data-value="${valueIndex}" ${
            !interactive || cell.played ? "disabled" : ""
          }>${cell.played ? "·" : value}</button>`;
        })
        .join("")
    )
    .join("");
  return `<div class="board ${interactive ? "" : "readonly"}">${topics}${rows}</div>`;
}

function kindLabel(kind) {
  if (kind === "cat") return "Кот в мешке";
  if (kind === "auction") return "Вопрос со ставкой";
  return "";
}

function currentQuestionHtml(current, { showAnswer = false } = {}) {
  if (!current) return "";
  const special = kindLabel(current.kind);
  const stake = current.stake && current.stake !== current.value ? ` · ставка ${current.stake}` : "";
  return `<section class="question">
    <div class="kicker">${escapeHtml(current.topic)} · ${current.value}${stake}${special ? ` · ${special}` : ""}</div>
    <p class="prompt">${escapeHtml(current.prompt || "")}</p>
    ${handoutHtml(current.handout)}
    ${showAnswer ? `<div class="answer-box">Ответ: ${escapeHtml(current.answer || "")}</div>` : ""}
  </section>`;
}

function bidsHtml(room, current, showAmount) {
  return `<div class="bid-list">${room.players
    .map((player) => {
      const bid = current.bids?.[player.id];
      const text = bid ? (showAmount ? String(bid.amount ?? bid) : "ставка сделана") : "ждём";
      return `<div class="bid-row"><span>${escapeHtml(player.name)}</span><strong>${text}</strong></div>`;
    })
    .join("")}</div>`;
}

function homeScreen() {
  const roomPrefill = escapeHtml(store.roomCode);
  return `<section class="hero">
    <h1>Своя игра</h1>
    <div class="stack">
      <button class="gold wide" data-action="host">Я ведущий</button>
      <input id="room" maxlength="4" placeholder="Код комнаты" value="${roomPrefill}" />
      <input id="name" maxlength="24" placeholder="Ваше имя" value="${escapeHtml(store.playerName)}" />
      <button class="wide" data-action="join">Я игрок</button>
      <button class="ghost wide" data-action="board">Открыть табло</button>
      <button class="ghost wide" data-action="rooms">Список комнат</button>
    </div>
    ${store.error ? `<p class="error">${escapeHtml(store.error)}</p>` : ""}
  </section>`;
}

function settingsHtml(settings) {
  return `<div class="settings">
    <label>Секунд на чтение вопроса
      <input id="readSeconds" type="number" min="0" max="60" value="${settings.readSeconds}" />
    </label>
    <label>Секунд на нажатие кнопки
      <input id="buzzSeconds" type="number" min="1" max="60" value="${settings.buzzSeconds}" />
    </label>
    <label>Секунд на ответ
      <input id="answerSeconds" type="number" min="1" max="60" value="${settings.answerSeconds}" />
    </label>
    <label>Куда выводить звук
      <select id="soundTarget">
        <option value="players" ${settings.soundTarget === "board" ? "" : "selected"}>Игрокам на телефоны</option>
        <option value="board" ${settings.soundTarget === "board" ? "selected" : ""}>На общее табло</option>
      </select>
    </label>
    <button class="gold wide" data-action="saveSettings">Сохранить настройки</button>
    ${store.toast ? `<p class="toast">${escapeHtml(store.toast)}</p>` : ""}
  </div>`;
}

function phaseLabel(phase) {
  return {
    lobby: "ожидание",
    board: "табло",
    cat_assign: "кот в мешке",
    auction: "ставка",
    open: "вопрос",
    buzz: "кнопка",
    answering: "ответ",
    reveal: "ответ",
    final_wager: "финал",
    final_open: "финал",
    final_judge: "финал",
    done: "конец",
    closed: "закрыта",
  }[phase] || "игра";
}

function roomsScreen() {
  const rooms = Object.values(store.rooms)
    .filter((room) => room?.code)
    .sort((a, b) => String(a.code).localeCompare(String(b.code)));
  return `<section class="lobby-card">
    <h2>Комнаты</h2>
    <div class="players">
      ${
        rooms.length
          ? rooms
              .map(
                (room) => `<div class="player">
                  <div><strong>${escapeHtml(room.code)}</strong><br /><small>${escapeHtml(phaseLabel(room.phase))} · ${Number(room.players) || 0}</small></div>
                  <button class="cranberry" data-close-room="${escapeHtml(room.code)}">Закрыть</button>
                </div>`
              )
              .join("")
          : `<p class="lead">Пока пусто</p>`
      }
    </div>
    ${store.error ? `<p class="error">${escapeHtml(store.error)}</p>` : ""}
  </section>`;
}

function hostCabinet(room) {
  const settings = room.settings || { readSeconds: 5, buzzSeconds: 15, answerSeconds: 10, soundTarget: "players" };
  return `<section class="lobby-card">
    <h2>Настройки</h2>
    ${settingsHtml(settings)}
    ${room.phase !== "lobby" ? `<button class="ghost wide" data-action="closeCabinet" style="margin-top:12px">Вернуться к игре</button>` : ""}
    <button class="cranberry wide" data-action="restart" style="margin-top:12px">Перезапустить игру</button>
    ${store.error ? `<p class="error">${escapeHtml(store.error)}</p>` : ""}
  </section>`;
}

function hostSettingsButton() {
  return `<button class="ghost wide" data-action="cabinet" style="margin:12px 0">Настройки</button>`;
}

function hostLobby(room) {
  const settings = room.settings || { readSeconds: 5, buzzSeconds: 15, answerSeconds: 10, soundTarget: "players" };
  return `<section class="lobby-card">
    <div class="code">${escapeHtml(room.code)}</div>
    <p class="muted" style="text-align:center">Не закрывайте эту страницу</p>
    ${room.qr ? `<img class="qr" src="${room.qr}" alt="QR-код комнаты" />` : ""}
    <p class="muted" style="text-align:center; word-break:break-all">${escapeHtml(room.joinUrl)}</p>
    <h3>Табло</h3>
    ${room.boardQr ? `<img class="qr" src="${room.boardQr}" alt="QR-код табло" />` : ""}
    <p class="muted" style="text-align:center; word-break:break-all">${escapeHtml(room.boardUrl || "")}</p>
    ${playersHtml(room.players)}
    <h3>Настройки</h3>
    ${settingsHtml(settings)}
    <button class="gold wide" data-action="start" style="margin-top:12px" ${room.players.length ? "" : "disabled"}>Начать игру</button>
    <button class="cranberry wide" data-action="restart" style="margin-top:12px">Перезапустить игру</button>
    ${store.error ? `<p class="error">${escapeHtml(store.error)}</p>` : ""}
  </section>`;
}

function playerLobby(room) {
  return `<section class="lobby-card">
    <div class="code">${escapeHtml(room.code)}</div>
    <p class="lead">Ждём ведущего</p>
    ${playersHtml(room.players)}
  </section>`;
}

function hostGame(state) {
  const { room } = state;
  const current = room.current;
  const winner = room.players.find((player) => player.id === current?.winnerId);

  if (room.closed || room.phase === "closed") return closedScreen(room.code);
  if (store.hostScreen === "cabinet" && room.phase !== "lobby") return hostCabinet(room);

  if (room.phase === "board") {
    const done = room.cells.every((col) => col.every((cell) => cell.played));
    return `<section class="panel">
      <h2>Табло</h2>
      ${hostSettingsButton()}
      ${chooserBanner(room)}
      ${boardHtml(room, true)}
      ${playersHtml(room.players, true)}
      ${done ? `<button class="gold wide" data-action="final">Открыть финал</button>` : ""}
      <button class="cranberry wide" data-action="restart" style="margin-top:12px">Перезапустить игру</button>
      ${store.error ? `<p class="error">${escapeHtml(store.error)}</p>` : ""}
    </section>`;
  }

  if (room.phase === "cat_assign" && current) {
    return `<section class="special">
      <h2>Кот в мешке</h2>
      ${hostSettingsButton()}
      <p class="lead">${escapeHtml(current.topic)} · ${current.value}</p>
      <div class="stack">
        ${room.players.map((player) => `<button class="gold wide" data-assign="${player.id}">${escapeHtml(player.name)} · ${player.score}</button>`).join("")}
      </div>
      ${store.error ? `<p class="error">${escapeHtml(store.error)}</p>` : ""}
    </section>`;
  }

  if (room.phase === "auction" && current) {
    const ready = Object.keys(current.bids || {}).length > 0;
    return `<section class="special">
      <h2>Вопрос со ставкой</h2>
      ${hostSettingsButton()}
      <p class="lead">${escapeHtml(current.topic)} · ${current.value}</p>
      ${bidsHtml(room, current, true)}
      <button class="gold wide" data-action="closeAuction" ${ready ? "" : "disabled"}>Принять ставки</button>
      ${store.error ? `<p class="error">${escapeHtml(store.error)}</p>` : ""}
    </section>`;
  }

  if (["preview", "open", "buzz", "answering", "reveal"].includes(room.phase) && current) {
    const solo = room.players.find((player) => player.id === current.soloId);
    return `<section>
      ${hostSettingsButton()}
      ${room.phase === "open" ? timerHtml(current.deadline, current.soloId ? "Чтение" : "Кнопка через") : ""}
      ${room.phase === "buzz" ? timerHtml(current.deadline, "На кнопку") : ""}
      ${room.phase === "answering" ? timerHtml(current.deadline, "На ответ") : ""}
      ${["open", "buzz"].includes(room.phase) ? `<button class="nobody wide" data-action="nobody">Никто не ответил</button>` : ""}
      ${currentQuestionHtml(current, { showAnswer: true })}
      ${solo ? `<div class="banner">Отвечает только ${escapeHtml(solo.name)}</div>` : ""}
      ${room.phase === "buzz" ? `<div class="banner">Ждём первое нажатие</div>` : ""}
      ${
        room.phase === "answering"
          ? `<div class="banner">Отвечает ${escapeHtml(winner?.name || "игрок")}</div>
             <div class="row"><button class="gold" data-action="correct">Верно</button><button class="cranberry" data-action="wrong">Неверно</button></div>`
          : ""
      }
      ${
        room.phase === "reveal"
          ? `<button class="gold wide" data-action="toBoard">К табло</button>`
          : ""
      }
      ${store.error ? `<p class="error">${escapeHtml(store.error)}</p>` : ""}
    </section>`;
  }

  if (room.phase.startsWith("final") || room.phase === "done") return hostFinal(room);
  return hostLobby(room);
}

function hostFinal(room) {
  const final = room.final;
  return `<section class="panel">
    <div class="brand">Финал</div>
    ${hostSettingsButton()}
    <h2>${room.phase === "done" ? "Итоги" : "Финальный вопрос"}</h2>
    ${room.phase !== "final_wager" ? `<p class="prompt">${escapeHtml(final.prompt)}</p>${handoutHtml(final.handout)}<div class="answer-box">Ответ: ${escapeHtml(final.answer)}</div>` : `<p class="lead">Ставки</p>`}
    <div class="players">
      ${room.players
        .map((player) => {
          const wager = final.wagers[player.id];
          const answer = final.answers[player.id];
          const judged = final.judged[player.id];
          return `<div class="player">
            <div>
              <strong>${escapeHtml(player.name)}</strong><br />
              <small>ставка: ${wager ?? "ждём"} ${answer ? `· ответ: ${escapeHtml(answer)}` : ""}</small>
            </div>
            <div>
              <div>${player.score}</div>
              ${
                room.phase !== "final_wager" && answer && judged == null
                  ? `<div class="adjust"><button data-final="${player.id}" data-correct="1">Верно</button><button data-final="${player.id}" data-correct="0">Нет</button></div>`
                  : judged == null
                    ? ""
                    : `<small>${judged ? "верно" : "неверно"}</small>`
              }
            </div>
          </div>`;
        })
        .join("")}
    </div>
    ${room.phase === "final_wager" ? `<button class="gold wide" data-action="openFinal">Открыть финальный вопрос</button>` : ""}
    <button class="cranberry wide" data-action="restart" style="margin-top:12px">Перезапустить игру</button>
    ${store.error ? `<p class="error">${escapeHtml(store.error)}</p>` : ""}
  </section>`;
}

function boardGame(state) {
  const room = state.room || {};
  const current = room.current;
  const winner = room.players?.find((player) => player.id === current?.winnerId);
  const solo = room.players?.find((player) => player.id === current?.soloId);
  if (room.closed || room.phase === "closed") return closedScreen(room.code);

  if (!room.topics?.length) {
    return `<section class="lobby-card board-screen">
      <div class="brand">Общее табло</div>
      ${boardJoinHtml(room, false)}
      <p class="lead">Подключаемся к игре…</p>
      ${store.error ? `<p class="error">${escapeHtml(store.error)}</p>` : ""}
    </section>`;
  }

  if (room.phase === "lobby") {
    return `<section class="lobby-card board-screen">
      <div class="brand">Общее табло</div>
      ${boardJoinHtml(room, false)}
      ${playersHtml(room.players || [])}
    </section>`;
  }

  if (room.phase === "board") {
    return `<section class="panel board-screen">
      <div class="brand">Общее табло</div>
      ${chooserBanner(room)}
      ${boardHtml(room, false)}
      ${playersHtml(room.players || [])}
    </section>`;
  }

  if (room.phase === "cat_assign" && current) {
    return `<section class="special board-screen">
      <div class="brand">Общее табло</div>
      <h2>Кот в мешке</h2>
      <p class="lead">${escapeHtml(current.topic)} · ${current.value}</p>
      ${playersHtml(room.players || [])}
    </section>`;
  }

  if (room.phase === "auction" && current) {
    return `<section class="special board-screen">
      <div class="brand">Общее табло</div>
      <h2>Вопрос со ставкой</h2>
      <p class="lead">${escapeHtml(current.topic)} · ${current.value}</p>
      ${bidsHtml(room, current, false)}
      ${playersHtml(room.players || [])}
    </section>`;
  }

  if (current && ["open", "buzz", "answering", "reveal"].includes(room.phase)) {
    return `<section class="board-screen">
      <div class="brand">Общее табло</div>
      ${room.phase === "open" ? timerHtml(current.deadline, current.soloId ? "Чтение" : "Кнопка через") : ""}
      ${room.phase === "buzz" ? timerHtml(current.deadline, "На кнопку") : ""}
      ${room.phase === "answering" ? timerHtml(current.deadline, "На ответ") : ""}
      ${currentQuestionHtml(current, { showAnswer: room.phase === "reveal" })}
      ${solo ? `<div class="banner">Отвечает только ${escapeHtml(solo.name)}</div>` : ""}
      ${room.phase === "buzz" ? `<div class="banner">Ждём первое нажатие</div>` : ""}
      ${room.phase === "answering" ? `<div class="banner">Отвечает ${escapeHtml(winner?.name || "игрок")}</div>` : ""}
      ${playersHtml(room.players || [])}
    </section>`;
  }

  if (room.phase.startsWith("final") || room.phase === "done") {
    const final = room.final || {};
    return `<section class="panel board-screen">
      <div class="brand">Общее табло</div>
      <h2>${room.phase === "done" ? "Итоги" : "Финальный вопрос"}</h2>
      ${room.phase === "final_wager" ? `<p class="lead">Игроки делают ставки.</p>` : `<p class="prompt">${escapeHtml(final.prompt || "")}</p>${handoutHtml(final.handout)}`}
      ${room.phase === "done" && final.answer ? `<div class="answer-box">Ответ: ${escapeHtml(final.answer)}</div>` : ""}
      ${playersHtml(room.players || [])}
    </section>`;
  }

  return `<section class="lobby-card board-screen"><div class="brand">Общее табло</div>${boardJoinHtml(room, false)}<p class="lead">Ждём ведущего.</p></section>`;
}

function playerGame(state) {
  if (state.room?.closed || state.room?.phase === "closed") return closedScreen(state.room?.code);
  if (!state.you) {
    return `<section class="lobby-card"><div class="brand">Вход</div><p class="lead">Подключаемся к комнате…</p>${
      store.error ? `<p class="error">${escapeHtml(store.error)}</p>` : ""
    }</section>`;
  }
  const { room, you } = state;
  const current = room.current;
  const winner = room.players.find((player) => player.id === current?.winnerId);
  const alreadyWrong = current?.wrongIds?.includes(you.id);

  let body = "";
  if (room.phase === "lobby") body = playerLobby(room);
  else if (room.phase === "board") {
    const canPick = !room.chooserId || room.chooserId === you.id;
    body = store.pendingAction === "player:select"
      ? `<section class="panel"><div class="brand">Вопрос</div><p class="lead">Открываю вопрос…</p></section>`
      : `<section class="panel">
      ${chooserBanner(room, you)}
      ${boardHtml(room, canPick)}
    </section>`;
  } else if (room.phase === "cat_assign") {
    body = `<section class="special">
      <h2>Кот в мешке</h2>
      <p class="lead">${escapeHtml(current?.topic || "")} · ${current?.value || ""}</p>
    </section>`;
  } else if (room.phase === "auction" && current) {
    const { min, max } = bidRange(you, current.value);
    const mine = current.bids?.[you.id];
    body = `<section class="special">
      <h2>Вопрос со ставкой</h2>
      <p class="lead">${escapeHtml(current.topic)} · ${current.value}</p>
      <input id="bid" type="number" min="${min}" max="${max}" value="${mine?.amount ?? min}" />
      <button class="gold wide" data-action="bid" style="margin-top:12px">${store.pendingAction === "player:bid" ? "Ставка отправляется…" : mine ? "Изменить ставку" : "Сделать ставку"}</button>
      ${bidsHtml(room, current, false)}
    </section>`;
  } else if (["open", "buzz", "answering", "reveal"].includes(room.phase)) {
    if (!current?.prompt) {
      body = `<section class="panel">
        <div class="brand">Вопрос</div>
        <p class="lead">Вопрос открывается…</p>
      </section>`;
    } else {
      const solo = Boolean(current.soloId);
      const soloBlocked = Boolean(current.soloId && current.soloId !== you.id);
      const readDone = room.phase === "open" && current.deadline && Date.now() >= current.deadline;
      const canBuzz = (room.phase === "buzz" || readDone) && !alreadyWrong && !soloBlocked && !solo;
      body = `<section>
        ${room.phase === "open" ? timerHtml(current.deadline, solo ? "Чтение" : "Кнопка через") : ""}
        ${room.phase === "buzz" ? timerHtml(current.deadline, "На кнопку") : ""}
        ${room.phase === "answering" ? timerHtml(current.deadline, "На ответ") : ""}
        ${currentQuestionHtml(current, { showAnswer: room.phase === "reveal" })}
        ${
          room.phase === "open" && solo && soloBlocked
            ? `<div class="banner">Сейчас отвечает другой игрок</div>`
            : ""
        }
        ${
          room.phase === "answering"
            ? `<div class="banner">${current.winnerId === you.id ? "Отвечайте вслух" : `Отвечает ${escapeHtml(winner?.name || "игрок")}`}</div>`
            : ""
        }
        ${
          ["open", "buzz"].includes(room.phase) && !solo
            ? `<button class="buzzer" data-action="buzz" ${canBuzz ? "" : "disabled"}>${
                soloBlocked ? "Сейчас отвечает другой игрок" : alreadyWrong ? "Вы уже отвечали" : store.pendingAction === "player:buzz" ? "Ждём ведущего…" : canBuzz ? "Отвечаю" : "Сначала прочитайте вопрос"
              }</button>`
            : ""
        }
      </section>`;
    }
  } else if (room.phase.startsWith("final") || room.phase === "done") {
    body = playerFinal(room, you);
  }

  if (!body) {
    body = `<section class="panel"><div class="brand">Комната ${escapeHtml(room.code || "")}</div><p class="lead">Ждём ведущего.</p></section>`;
  }

  const scorebar = room.phase === "lobby" ? "" : `<div class="scorebar"><span>${escapeHtml(you.name)}</span><strong>${you.score}</strong></div>`;
  return `${soundUnlockHtml(room)}${body}${scorebar}
    ${store.error ? `<p class="error">${escapeHtml(store.error)}</p>` : ""}`;
}

function playerFinal(room, you) {
  const final = room.final;
  if (room.phase === "final_wager") {
    return `<section class="panel">
      <div class="brand">Финал</div>
      <h2>Ваша ставка</h2>
      <p class="lead">Можно поставить от 0 до ${Math.max(you.score, 0)}</p>
      <input id="wager" type="number" min="0" max="${Math.max(you.score, 0)}" value="${final.yourWager ?? ""}" />
      <button class="gold wide" data-action="wager" style="margin-top:12px">Сохранить ставку</button>
    </section>`;
  }
  if (room.phase === "done") {
    return `<section class="panel"><div class="brand">Финал</div><h2>Игра окончена</h2>${playersHtml(room.players)}</section>`;
  }
  return `<section class="panel">
    <div class="brand">Финал</div>
    <p class="prompt">${escapeHtml(final.prompt || "")}</p>
    ${handoutHtml(final.handout)}
    <input id="finalAnswer" maxlength="80" placeholder="Ваш ответ" value="${escapeHtml(final.yourAnswer || "")}" />
    <button class="gold wide" data-action="finalAnswer" style="margin-top:12px">Отправить ответ</button>
  </section>`;
}

function captureDraft() {
  return [...app.querySelectorAll("input, textarea, select")].map((input) => ({
    id: input.id,
    value: input.value,
    focused: document.activeElement === input,
    start: input.selectionStart,
    end: input.selectionEnd,
  }));
}

function restoreDraft(drafts) {
  for (const draft of drafts || []) {
    if (!draft.id) continue;
    const input = document.getElementById(draft.id);
    if (!input) continue;
    input.value = draft.value;
    if (!draft.focused) continue;
    input.focus();
    try {
      input.setSelectionRange(draft.start, draft.end);
    } catch {
      // Number inputs do not support selection ranges.
    }
  }
}

function viewSignature() {
  const room = store.state?.room || store.publicRoom || {};
  return JSON.stringify({
    role: store.state?.role || store.role,
    hostScreen: store.hostScreen,
    error: store.error,
    toast: store.toast,
    pendingAction: store.pendingAction,
    audioReady: store.audioReady,
    boardQr: store.boardQr,
    phase: room.phase,
    closed: room.closed,
    chooserId: room.chooserId,
    current: room.current,
    cells: room.cells,
    players: room.players,
    settings: room.settings,
    final: room.final,
    you: store.state?.you?.id || null,
    rooms: store.role === "rooms" ? store.rooms : null,
  });
}

function flushQueuedRender() {
  if (!store.renderQueued || store.pressing) return;
  store.renderQueued = false;
  store.viewSignature = "";
  render();
}

function render() {
  if (store.pressing) {
    store.renderQueued = true;
    return;
  }
  const signature = viewSignature();
  if (signature === store.viewSignature && app.innerHTML) return;
  store.viewSignature = signature;
  const draft = captureDraft();
  if (!store.state) {
    document.body.classList.remove("board-started");
    app.innerHTML = homeScreen();
    bind();
    restoreDraft(draft);
    return;
  }
  if (store.state.role === "rooms") {
    app.innerHTML = `<button class="back" data-action="leave">Назад</button>${roomsScreen()}`;
    bind();
    restoreDraft(draft);
    return;
  }
  const screen = store.state.role === "host" ? hostGame(store.state) : store.state.role === "board" ? boardGame(store.state) : playerGame(store.state);
  const leaveLabel = store.state.role === "player" ? "Выйти" : store.state.role === "board" ? "Закрыть табло" : "Назад";
  const restart = store.state.role === "host" && !screen.includes('data-action="restart"')
    ? `<button class="cranberry wide" data-action="restart" style="margin-top:12px">Перезапустить игру</button>`
    : "";
  const toast = store.toast && !screen.includes("Настройки сохранены") ? `<p class="toast">${escapeHtml(store.toast)}</p>` : "";
  const boardStarted = store.state.role === "board" && store.state.room?.phase && store.state.room.phase !== "lobby";
  document.body.classList.toggle("board-started", Boolean(boardStarted));
  const boardJoin = boardStarted ? boardJoinHtml(store.state.room, true) : "";
  app.innerHTML = `<button class="back" data-action="leave">${leaveLabel}</button>${boardJoin}${screen}${restart}${toast}`;
  bind();
  restoreDraft(draft);
}

function onAppPointerDown() {
  armPressWatch();
}

function onAppPointerUp(event) {
  store.pointerHandled = false;
  if (event.pointerType && event.pointerType !== "mouse") {
    if (onAppAction(event)) {
      store.pointerHandled = true;
      store.lastPointerActionAt = Date.now();
    }
  }
  deferReleasePress();
}

function onAppPointerCancel() {
  store.pointerHandled = false;
  releasePress();
}

function onAppClick(event) {
  if (store.pointerHandled && Date.now() - store.lastPointerActionAt < 700) {
    store.pointerHandled = false;
    releasePress();
    return;
  }
  store.pointerHandled = false;
  onAppAction(event);
  releasePress();
}

function onAppAction(event) {
  const target = eventElement(event);
  if (!target) return false;
  const closeRoom = target.closest("[data-close-room]");
  if (closeRoom) {
    send("room:close", { code: closeRoom.dataset.closeRoom });
    return true;
  }
  const assign = target.closest("[data-assign]");
  if (assign) {
    send("host:assignCat", { playerId: assign.dataset.assign });
    return true;
  }
  const topicButton = target.closest("[data-topic]");
  if (topicButton && !topicButton.disabled) {
    const payload = { topicIndex: topicButton.dataset.topic, valueIndex: topicButton.dataset.value };
    if (store.role === "player") send("player:select", payload);
    else send("host:select", payload);
    return true;
  }
  const adjust = target.closest("[data-adjust]");
  if (adjust) {
    send("host:adjust", { playerId: adjust.dataset.adjust, delta: Number(adjust.dataset.delta) });
    return true;
  }
  const finalJudge = target.closest("[data-final]");
  if (finalJudge) {
    send("host:judgeFinal", { playerId: finalJudge.dataset.final, correct: finalJudge.dataset.correct === "1" });
    return true;
  }
  const zoomButton = target.closest("[data-zoom]");
  if (zoomButton) {
    zoom.hidden = false;
    zoom.classList.remove("hidden");
    zoom.innerHTML = `<img src="${zoomButton.dataset.zoom}" alt="${zoomButton.dataset.alt}" />`;
    return true;
  }
  const actionEl = target.closest("[data-action]");
  if (!actionEl) return false;
  const action = actionEl.dataset.action;
  if (actionEl.disabled) {
    const deadline = Number(document.querySelector("[data-deadline]")?.dataset.deadline || 0);
    const readOver = action === "buzz" && deadline && Date.now() >= deadline;
    if (!readOver) return false;
    actionEl.disabled = false;
  }
  if (action === "leave") leaveRoom();
  else if (action === "host") send("host:create");
  else if (action === "join") {
    unlockAudio();
    send("player:join", { roomCode: app.querySelector("#room").value.trim(), name: app.querySelector("#name").value.trim() });
  } else if (action === "board") {
    unlockAudio();
    send("board:open", { roomCode: app.querySelector("#room").value.trim() });
  } else if (action === "rooms") send("rooms:open");
  else if (action === "unlockSound") {
    unlockAudio();
    store.viewSignature = "";
    render();
  } else if (action === "start") {
    try {
      applyVisibleSettings();
      send("host:start");
    } catch (error) {
      store.error = error.message;
      render();
    }
  } else if (action === "restart") {
    if (!confirm("Перезапустить игру? Счёт обнулится, вопросы будут новые.")) return true;
    store.hostScreen = "play";
    send("host:restart");
  } else if (action === "cabinet") {
    store.hostScreen = "cabinet";
    store.viewSignature = "";
    render();
  } else if (action === "closeCabinet") {
    store.hostScreen = "play";
    store.viewSignature = "";
    render();
  } else if (action === "saveSettings") {
    send("host:settings", readSettingsInputs());
    if (!store.error) showToast("Настройки сохранены");
  } else if (action === "nobody") send("host:nobody");
  else if (action === "closeAuction") send("host:closeAuction");
  else if (action === "bid") {
    const amount = app.querySelector("#bid")?.value;
    app.querySelector("#bid")?.blur();
    send("player:bid", { amount });
  } else if (action === "correct") send("host:judge", { correct: true });
  else if (action === "wrong") send("host:judge", { correct: false });
  else if (action === "toBoard") send("host:toBoard");
  else if (action === "final") send("host:final");
  else if (action === "openFinal") send("host:openFinal");
  else if (action === "buzz") send("player:buzz");
  else if (action === "wager") send("player:wager", { amount: app.querySelector("#wager")?.value });
  else if (action === "finalAnswer") send("player:finalAnswer", { text: app.querySelector("#finalAnswer")?.value });
  else return false;
  return true;
}

function bind() {
  if (store.appClickBound) return;
  store.appClickBound = true;
  app.addEventListener("pointerdown", onAppPointerDown);
  app.addEventListener("pointerup", onAppPointerUp);
  app.addEventListener("pointercancel", onAppPointerCancel);
  app.addEventListener("click", onAppClick);
}

zoom.addEventListener("click", () => {
  zoom.hidden = true;
  zoom.classList.add("hidden");
  zoom.innerHTML = "";
});

watchConnection();
document.addEventListener("pointerdown", () => {
  armPressWatch();
  if (store.role === "player" || store.role === "board") unlockAudio();
}, { passive: true });
document.addEventListener("pointerup", () => {
  deferReleasePress();
}, { passive: true });
document.addEventListener("pointercancel", () => {
  releasePress();
}, { passive: true });
render();
checkBuild();
setInterval(checkBuild, 15000);

const roomFromLink = params.get("room");
const boardFromLink = params.get("board") === "1";
if (roomFromLink && boardFromLink) becomeBoard(roomFromLink);
else if (roomFromLink) {
  if (store.playerName) becomePlayer(roomFromLink, store.playerName);
} else if (store.role === "board" && store.roomCode) becomeBoard(store.roomCode);
else if (store.role === "host" && store.hostToken && localStorage.getItem("si-room-state")) becomeHost();
else if (store.role === "player" && store.roomCode && store.playerName) becomePlayer(store.roomCode, store.playerName);
