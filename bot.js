/** @format */

const mineflayer = require("mineflayer");
const crypto = require("crypto");
const readline = require("readline");
const fs = require("fs");
const path = require("path");
const http = require("http");

const STATE_FILE = path.join(__dirname, "bot-state.json");

// ==================== SOZLAMALAR ====================
const CONFIG = {
  host: "articraft-uz.play.hosting",
  port: 25565,
  version: "1.21.11",
  username: process.env.BOT_USERNAME || "GGyoutube5s",

  // Render'da Environment Variables -> BOT_PASSWORD qo'ysangiz shuni ishlatadi
  password: process.env.BOT_PASSWORD || "",
  passwordSecret: process.env.PASSWORD_SECRET || "harvest-salt-2026",

  reconnectDelayMs: 25000,
  maxReconnectMs: 120000,

  authFallbackDelayMs: 2500,
  authRetryDelayMs: 5000,
  maxRegisterAttempts: 2,
  maxLoginAttempts: 3,

  autoMove: true,
  moveIntervalMinMs: 5000,
  moveIntervalMaxMs: 12000,
  chatCooldownMs: 6000,
  logMessages: true,
};

const C = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  cyan: "\x1b[36m",
  gold: "\x1b[33m",
  green: "\x1b[32m",
  red: "\x1b[31m",
  gray: "\x1b[90m",
};

const randInt = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;

function formatReason(reason) {
  if (!reason) return "noma’lum sabab";
  if (typeof reason === "string") return reason;
  try {
    return JSON.stringify(reason);
  } catch {
    return String(reason);
  }
}

function getPassword(username) {
  if (CONFIG.password && CONFIG.password.trim().length >= 6) {
    return CONFIG.password.trim();
  }
  const hash = crypto
    .createHmac("sha256", CONFIG.passwordSecret)
    .update(`${CONFIG.host}:${username.toLowerCase()}`)
    .digest("base64url")
    .replace(/[^A-Za-z0-9]/g, "");
  return `Gg_${hash.slice(0, 10)}9a`;
}

function loadState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
      if (parsed && typeof parsed === "object") return parsed;
    }
  } catch {}
  return { users: {} };
}

function saveState(data) {
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify(data, null, 2));
  } catch {}
}

const username = CONFIG.username;
const password = getPassword(username);
const stateData = loadState();
if (!stateData.users) stateData.users = {};

const userKey = username.toLowerCase();
const userState = stateData.users[userKey] || {
  registered: false,
  wrongPassword: false,
};
stateData.users[userKey] = userState;
saveState(stateData);

let bot = null;
let status = "offline"; // offline | connecting | online | authed
let authMode = userState.registered ? "login" : "register";
let registerAttempts = 0;
let loginAttempts = 0;
let wrongPasswordLocked = Boolean(userState.wrongPassword);
let reconnectAttempts = 0;
let isStopping = false;

let moveTimer = null;
let walkStopTimer = null;
let reconnectTimer = null;
let authTimer = null;
let authRetryTimer = null;
let lastChatAt = 0;

function clearTimers() {
  for (const t of [
    moveTimer,
    walkStopTimer,
    reconnectTimer,
    authTimer,
    authRetryTimer,
  ]) {
    if (t) clearTimeout(t);
  }
  moveTimer =
    walkStopTimer =
    reconnectTimer =
    authTimer =
    authRetryTimer =
      null;
}

function scheduleWalk() {
  if (moveTimer) clearTimeout(moveTimer);
  const tick = () => {
    if (isStopping || !CONFIG.autoMove) return;
    if (!bot || !bot.entity || status !== "authed") {
      moveTimer = setTimeout(tick, 5000);
      return;
    }
    const dirs = ["forward", "back", "left", "right"];
    const dir = dirs[randInt(0, dirs.length - 1)];
    const duration = randInt(400, 1100);

    const yaw = bot.entity.yaw + (Math.random() - 0.5) * 1.2;
    const pitch = (Math.random() - 0.5) * 0.3;
    bot.look(yaw, pitch, false).catch(() => {});

    bot.setControlState(dir, true);
    const jumped = Math.random() < 0.25;
    if (jumped) bot.setControlState("jump", true);

    walkStopTimer = setTimeout(() => {
      if (!bot) return;
      bot.setControlState(dir, false);
      if (jumped) bot.setControlState("jump", false);
    }, duration);

    moveTimer = setTimeout(
      tick,
      randInt(CONFIG.moveIntervalMinMs, CONFIG.moveIntervalMaxMs),
    );
  };
  moveTimer = setTimeout(tick, 3000);
}

function scheduleAuthRetry() {
  if (authRetryTimer) clearTimeout(authRetryTimer);
  authRetryTimer = setTimeout(() => {
    if (
      isStopping ||
      !bot ||
      status === "offline" ||
      status === "authed" ||
      wrongPasswordLocked
    ) {
      return;
    }
    if (authMode === "login" && loginAttempts < CONFIG.maxLoginAttempts) {
      sendAuth("login");
    } else if (
      authMode === "register" &&
      registerAttempts < CONFIG.maxRegisterAttempts
    ) {
      sendAuth("register");
    }
  }, CONFIG.authRetryDelayMs);
}

function sendAuth(mode) {
  if (
    !bot ||
    status === "offline" ||
    status === "authed" ||
    wrongPasswordLocked
  )
    return;

  if (mode === "login") {
    if (loginAttempts >= CONFIG.maxLoginAttempts) return;
    authMode = "login";
    loginAttempts++;
    bot.chat(`/login ${password}`);
    console.log(
      `${C.gold}🔑 [${username}] /login yuborildi (#${loginAttempts}).${C.reset}`,
    );
  } else {
    if (registerAttempts >= CONFIG.maxRegisterAttempts) return;
    authMode = "register";
    registerAttempts++;
    bot.chat(`/register ${password} ${password}`);
    console.log(
      `${C.cyan}🔐 [${username}] /register yuborildi (#${registerAttempts}).${C.reset}`,
    );
  }

  scheduleAuthRetry();
}

function scheduleReconnect(reasonTag) {
  if (isStopping) return;
  clearTimers();
  status = "offline";
  bot = null;

  reconnectAttempts++;
  const waitMs = Math.min(
    CONFIG.reconnectDelayMs * Math.min(reconnectAttempts, 4),
    CONFIG.maxReconnectMs,
  );

  console.log(
    `${C.red}❌ [${username}] ${reasonTag}. ${Math.round(waitMs / 1000)}s da qayta ulanadi.${C.reset}`,
  );
  reconnectTimer = setTimeout(connectBot, waitMs);
}

function connectBot() {
  if (isStopping) return;
  clearTimers();

  status = "connecting";
  registerAttempts = 0;
  loginAttempts = 0;
  wrongPasswordLocked = Boolean(userState.wrongPassword);
  authMode = userState.registered ? "login" : "register";
  let disconnected = false;

  const onDisconnect = (tag) => {
    if (disconnected) return;
    disconnected = true;
    scheduleReconnect(tag);
  };

  bot = mineflayer.createBot({
    host: CONFIG.host,
    port: CONFIG.port,
    username,
    version: CONFIG.version,
    hideErrors: false,
  });

  bot.once("spawn", () => {
    status = "online";
    reconnectAttempts = 0;
    console.log(`${C.green}✅ [${username}] serverga kirdi.${C.reset}`);

    if (wrongPasswordLocked) {
      console.log(
        `${C.red}⚠️ [${username}] Avvalgi parol xato bo'lgan. BOT_PASSWORD ni yangilang yoki nikni o'zgartiring.${C.reset}`,
      );
      return;
    }

    authTimer = setTimeout(() => {
      if (
        status === "online" &&
        registerAttempts === 0 &&
        loginAttempts === 0
      ) {
        sendAuth(authMode);
      }
    }, CONFIG.authFallbackDelayMs);
  });

  bot.on("message", (message) => {
    const text = message.toString().trim();
    if (!text) return;
    if (CONFIG.logMessages)
      console.log(`${C.gray}[${username}] ${text}${C.reset}`);

    const lower = text.toLowerCase();

    if (
      lower.includes("xato parol") ||
      lower.includes("wrong password") ||
      lower.includes("invalid password")
    ) {
      wrongPasswordLocked = true;
      userState.wrongPassword = true;
      saveState(stateData);
      if (authRetryTimer) clearTimeout(authRetryTimer);
      console.log(
        `${C.red}🛑 [${username}] Xato parol! Qayta urunish to'xtatildi.${C.reset}`,
      );
      return;
    }

    if (
      lower.includes("allaqachon ro'yxatdan") ||
      lower.includes("already registered") ||
      lower.includes("already taken")
    ) {
      userState.registered = true;
      userState.wrongPassword = false;
      wrongPasswordLocked = false;
      saveState(stateData);
      authMode = "login";
      if (authTimer) clearTimeout(authTimer);
      setTimeout(() => sendAuth("login"), 900);
      return;
    }

    if (status !== "authed" && !wrongPasswordLocked) {
      if (lower.includes("/login") || lower.includes("login")) {
        authMode = "login";
        if (loginAttempts === 0) sendAuth("login");
      } else if (lower.includes("/register") || lower.includes("register")) {
        if (
          !userState.registered &&
          registerAttempts < CONFIG.maxRegisterAttempts
        ) {
          authMode = "register";
          if (registerAttempts === 0) sendAuth("register");
        } else {
          authMode = "login";
          if (loginAttempts === 0) sendAuth("login");
        }
      }
    }

    if (
      lower.includes("muvaffaqiyat") ||
      lower.includes("kirdingiz") ||
      lower.includes("ro'yxatdan o'tdingiz") ||
      lower.includes("logged in") ||
      lower.includes("registered") ||
      lower.includes("successful") ||
      lower.includes("successfully")
    ) {
      if (status !== "authed") {
        status = "authed";
        userState.registered = true;
        userState.wrongPassword = false;
        wrongPasswordLocked = false;
        saveState(stateData);
        if (authRetryTimer) clearTimeout(authRetryTimer);
        console.log(
          `${C.green}🔓 [${username}] avtorizatsiya muvaffaqiyatli! AFK yurish boshlandi.${C.reset}`,
        );
        scheduleWalk();
      }
    }
  });

  bot.on("kicked", (reason) =>
    onDisconnect(`kick: ${formatReason(reason).slice(0, 140)}`),
  );
  bot.on("end", () => onDisconnect("uzildi"));
  bot.on("error", (err) =>
    console.log(
      `${C.red}[${username}] Error: ${err?.message || err}${C.reset}`,
    ),
  );
}

function startCLI() {
  if (!process.stdin.isTTY) return;

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: `${C.cyan}bot-24x7>${C.reset} `,
  });

  console.log(
    `Bot: ${username} | Buyruqlar: status, say <matn>, move <on|off>, password, unlock, restart, stop`,
  );
  rl.prompt();

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return rl.prompt();
    const [cmd, ...rest] = trimmed.split(/\s+/);
    const arg = rest.join(" ");

    switch (cmd.toLowerCase()) {
      case "status":
        console.log({
          username,
          status,
          authMode,
          registerAttempts,
          loginAttempts,
          wrongPasswordLocked,
          reconnectAttempts,
          autoMove: CONFIG.autoMove,
        });
        break;
      case "say":
        if (!bot || status !== "authed") console.log("Bot hali auth emas.");
        else if (Date.now() - lastChatAt < CONFIG.chatCooldownMs)
          console.log("Cooldown.");
        else {
          lastChatAt = Date.now();
          bot.chat(arg);
          console.log("Yuborildi.");
        }
        break;
      case "move":
        if (arg === "on" || arg === "off") {
          CONFIG.autoMove = arg === "on";
          console.log(`autoMove: ${CONFIG.autoMove}`);
        }
        break;
      case "password":
        console.log(`${username} -> ${password}`);
        break;
      case "unlock":
        userState.wrongPassword = false;
        wrongPasswordLocked = false;
        saveState(stateData);
        loginAttempts = 0;
        registerAttempts = 0;
        sendAuth(authMode);
        break;
      case "restart":
        bot?.end();
        break;
      case "stop":
        isStopping = true;
        clearTimers();
        bot?.end();
        rl.close();
        process.exit(0);
      default:
        console.log("Noma’lum buyruq.");
    }
    rl.prompt();
  });
}

const PORT = process.env.PORT || 3000;
http
  .createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
    res.end(
      `Bot: ${username} | Holat: ${status} | Rejim: ${authMode} | Reg: ${registerAttempts} | Login: ${loginAttempts} | Lock: ${wrongPasswordLocked}`,
    );
  })
  .listen(PORT, () => {
    console.log(`HTTP server ${PORT}-portda yondi.`);
  });

process.on("uncaughtException", (err) =>
  console.error("[uncaughtException]", err?.message || err),
);
process.on("unhandledRejection", (err) =>
  console.error("[unhandledRejection]", err?.message || err),
);

connectBot();
startCLI();
