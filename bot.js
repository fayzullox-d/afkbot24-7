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
  count: 1,
  prefix: "keltka",

  reconnectDelayMs: 25000,
  maxReconnectMs: 120000,

  autoStrongPassword: true,
  basePassword: "sulhrob11",
  passwordSecret: "harvest-salt-2026",

  // Xohlasangiz Render Environment Variables -> BOT_PASSWORD orqali ham berishingiz mumkin
  envPassword: process.env.BOT_PASSWORD || "",

  authFallbackDelayMs: 2500,
  authRetryDelayMs: 4500,
  maxAuthAttempts: 4,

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

function makeStrongPassword(username) {
  if (CONFIG.envPassword && CONFIG.envPassword.trim().length > 0) {
    return CONFIG.envPassword.trim();
  }
  if (!CONFIG.autoStrongPassword) {
    const tail = crypto
      .createHmac("sha256", CONFIG.passwordSecret)
      .update(username)
      .digest("hex")
      .slice(0, 6);
    return `${CONFIG.basePassword}!${tail[0].toUpperCase()}${tail.slice(1)}#9`;
  }
  const hash = crypto
    .createHmac("sha256", CONFIG.passwordSecret)
    .update(`${CONFIG.host}:${username}`)
    .digest("base64url");
  return `Hv_${hash.slice(0, 10)}!a9Q`;
}

function loadState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      return JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    }
  } catch {}
  return { registered: false };
}

function saveState(data) {
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify(data, null, 2));
  } catch {}
}

const username = `${CONFIG.prefix}001`;
const password = makeStrongPassword(username);
const stateData = loadState();

let bot = null;
let status = "offline"; // offline | connecting | online | authed
let authMode = stateData.registered ? "login" : "register";
let authAttempts = 0;
let lastAuthSentAt = 0;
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
    if (isStopping || !bot || status === "offline" || status === "authed") {
      return;
    }
    if (authAttempts < CONFIG.maxAuthAttempts) {
      sendAuth(authMode, true);
    }
  }, CONFIG.authRetryDelayMs);
}

function sendAuth(mode, force = false) {
  if (!bot || status === "offline" || status === "authed") return;

  const now = Date.now();
  if (!force && authAttempts > 0 && now - lastAuthSentAt < 2500) return;
  if (authAttempts >= CONFIG.maxAuthAttempts && !force) return;

  authMode = mode === "login" ? "login" : "register";
  authAttempts++;
  lastAuthSentAt = now;

  if (authMode === "login") {
    bot.chat(`/login ${password}`);
    console.log(
      `${C.gold}🔑 [${username}] /login yuborildi (#${authAttempts}).${C.reset}`,
    );
  } else {
    bot.chat(`/register ${password} ${password}`);
    console.log(
      `${C.cyan}🔐 [${username}] /register yuborildi (#${authAttempts}).${C.reset}`,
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
  authAttempts = 0;
  lastAuthSentAt = 0;
  authMode = stateData.registered ? "login" : "register";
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

    authTimer = setTimeout(() => {
      if (status === "online" && authAttempts === 0) {
        sendAuth(authMode, true);
      }
    }, CONFIG.authFallbackDelayMs);
  });

  bot.on("message", (message) => {
    const text = message.toString().trim();
    if (!text) return;
    if (CONFIG.logMessages)
      console.log(`${C.gray}[${username}] ${text}${C.reset}`);

    const lower = text.toLowerCase();

    // Server allaqachon ro'yxatdan o'tgan desa -> darhol /login ga o'tish
    if (
      lower.includes("allaqachon ro'yxatdan") ||
      lower.includes("already registered") ||
      lower.includes("already taken")
    ) {
      stateData.registered = true;
      saveState(stateData);
      authMode = "login";
      if (authTimer) {
        clearTimeout(authTimer);
        authTimer = null;
      }
      setTimeout(() => sendAuth("login", true), 800);
      return;
    }

    // Noto'g'ri parol kelsa (cheklangan urinish bilan qayta urinmaslik uchun)
    if (
      lower.includes("noto'g'ri parol") ||
      lower.includes("wrong password") ||
      lower.includes("invalid password")
    ) {
      console.log(
        `${C.red}⚠️ [${username}] Parol mos kelmadi. Parolni tekshiring!${C.reset}`,
      );
      if (authRetryTimer) {
        clearTimeout(authRetryTimer);
        authRetryTimer = null;
      }
      return;
    }

    if (
      status !== "authed" &&
      (lower.includes("/login") || lower.includes("login"))
    ) {
      authMode = "login";
      if (authAttempts === 0 || Date.now() - lastAuthSentAt > 4000) {
        sendAuth("login", true);
      }
    } else if (
      status !== "authed" &&
      (lower.includes("/register") || lower.includes("register"))
    ) {
      if (!stateData.registered) {
        authMode = "register";
        if (authAttempts === 0 || Date.now() - lastAuthSentAt > 4000) {
          sendAuth("register", true);
        }
      } else {
        sendAuth("login", true);
      }
    } else if (
      lower.includes("muvaffaqiyat") ||
      lower.includes("kirdingiz") ||
      lower.includes("logged in") ||
      lower.includes("registered") ||
      lower.includes("successful") ||
      lower.includes("successfully")
    ) {
      if (status !== "authed") {
        status = "authed";
        stateData.registered = true;
        saveState(stateData);
        if (authRetryTimer) {
          clearTimeout(authRetryTimer);
          authRetryTimer = null;
        }
        console.log(
          `${C.green}🔓 [${username}] avtorizatsiya yakunlandi, AFK harakat boshlandi.${C.reset}`,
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
    `Bot: ${username} | Buyruqlar: status, say <matn>, move <on|off>, password, restart, stop`,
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
          authAttempts,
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
      `Bot: ${username} | Holat: ${status} | Rejim: ${authMode} | Urinish: ${authAttempts}`,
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
