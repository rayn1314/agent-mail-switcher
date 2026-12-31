#!/usr/bin/env node
/**
 * slotmail — agent 邮箱多账号切换器（命令行：am）
 *
 * 解决同一台电脑、同一个 agent 工具下只能保留一个 agent 邮箱登录的问题：
 * 凭据槽交换，切换零授权。
 *
 * 原理（对 agently-cli@1.0.x 的实测行为）：
 * agently-cli 在 Windows 上把登录凭据 DPAPI 加密后存在注册表：
 *   HKCU\Software\AgentlyCli\keychain\agently-cli -> bootstrap_token（REG_SZ, base64 密文）
 * 这是一个“全局单槽位”。am 的做法：
 *   1. 每个 profile 保存一块从注册表导出的 cred.reg（凭据快照）
 *   2. am use <名称> 时：把当前活的凭据收进旧 profile，再导入目标 profile 的快照
 * 于是本机任何时候“在线”的都是选中的那个邮箱，裸 agently-cli / skill 也自动跟随。
 *
 * 非官方工具，与 agently-cli 官方无隶属关系；依赖其未公开的内部存储行为，
 * 官方改版可能失效——排查时先看 am version 打印的凭据槽位。
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const readline = require("node:readline/promises");

const SLOTMAIL_VERSION = "0.3.0";
const HOME = os.homedir();
const ROOT = process.env.SLOTMAIL_HOME || path.join(HOME, ".slotmail");
const PROFILES = path.join(ROOT, "profiles");
const CURRENT_FILE = path.join(ROOT, "current");
const BIN_CACHE = path.join(ROOT, "bin.json");
const DEFAULT_STATE = path.join(HOME, ".agently-cli");

const REG_KEY = "HKCU\\Software\\AgentlyCli\\keychain\\agently-cli";
const NAME_RE = /^[A-Za-z0-9._-]+$/;

// ---------- 基础工具 ----------

function ensureDirs() {
  fs.mkdirSync(PROFILES, { recursive: true });
}

function exists(p) {
  try {
    fs.accessSync(p);
    return true;
  } catch {
    return false;
  }
}

function readJson(p) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

function writeJson(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(obj, null, 2));
}

function fail(msg, code = 1) {
  console.error(msg);
  process.exit(code);
}

function parseLooseJson(text) {
  if (!text) return null;
  const start = text.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
    } else if (c === '"') {
      inStr = true;
    } else if (c === "{") {
      depth++;
    } else if (c === "}") {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

// ---------- agently-cli 可执行文件 ----------

function platformPkgName() {
  return `agently-cli-${process.platform}-${process.arch}`;
}

function resolveCli(force = false) {
  if (process.env.AGENTLY_CLI_BIN) return process.env.AGENTLY_CLI_BIN;
  if (!force) {
    const cached = readJson(BIN_CACHE);
    if (cached && cached.path && exists(cached.path)) return cached.path;
  }

  const isWin = process.platform === "win32";
  const exeName = isWin ? "agently-cli.exe" : "agently-cli";
  const platPkg = platformPkgName();

  const binDirs = new Set();
  try {
    const r = isWin
      ? spawnSync("where.exe", ["agently-cli"], { encoding: "utf8", windowsHide: true })
      : spawnSync("sh", ["-c", "command -v agently-cli"], { encoding: "utf8" });
    for (const line of String(r.stdout || "").split(/\r?\n/)) {
      const t = line.trim();
      if (t) binDirs.add(path.dirname(t));
    }
  } catch {}

  const candidates = [];
  for (const binDir of binDirs) {
    const pkgDir = path.join(binDir, "node_modules", "@tencent-qqmail", "agently-cli");
    candidates.push(
      path.join(pkgDir, "node_modules", "@tencent-qqmail", platPkg, "bin", exeName),
      path.join(binDir, "node_modules", "@tencent-qqmail", platPkg, "bin", exeName)
    );
    try {
      const pkgJson = require.resolve(`@tencent-qqmail/${platPkg}/package.json`, {
        paths: [path.join(binDir, "node_modules"), pkgDir, path.join(pkgDir, "node_modules")],
      });
      candidates.push(path.join(path.dirname(pkgJson), "bin", exeName));
    } catch {}
  }

  for (const c of candidates) {
    if (exists(c)) {
      writeJson(BIN_CACHE, { path: c, resolved_at: new Date().toISOString() });
      return c;
    }
  }
  fail("找不到 agently-cli 可执行文件。请先 npm i -g @tencent-qqmail/agently-cli，或用 AGENTLY_CLI_BIN 指定。");
}

function runCli(args, dir, opts = {}) {
  const bin = resolveCli();
  const env = { ...process.env };
  if (dir) {
    env.AGENTLY_CLI_CONFIG_DIR = dir;
    env.AGENTLY_CLI_NO_UPDATE_NOTIFIER = "1";
  }
  return spawnSync(bin, args, {
    stdio: opts.stdio || "inherit",
    encoding: opts.encoding || "utf8",
    env,
    windowsHide: false,
  });
}

function captureCli(args, dir) {
  const r = runCli(args, dir, { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });
  const combined = `${r.stdout || ""}\n${r.stderr || ""}`;
  return { rc: r.status, json: parseLooseJson(combined), output: combined };
}

function fetchAccount(dir) {
  const { json } = captureCli(["+me"], dir);
  const aliases = json && json.data && Array.isArray(json.data.aliases) ? json.data.aliases : null;
  const primary = aliases ? aliases.find((a) => a.is_primary) || aliases[0] : null;
  return {
    email: primary ? primary.email : null,
    aliasId: primary ? primary.alias_id : null,
    raw: json,
  };
}

// ---------- 注册表凭据槽 ----------

function reg(args) {
  return spawnSync("reg.exe", args, { encoding: "utf8", windowsHide: true });
}

function slotExists() {
  return reg(["query", REG_KEY]).status === 0;
}

function deleteSlot() {
  reg(["delete", REG_KEY, "/f"]);
}

function exportLive(destDir) {
  if (!slotExists()) return false;
  fs.mkdirSync(destDir, { recursive: true });
  const dest = path.join(destDir, "cred.reg");
  const tmp = `${dest}.tmp`;
  try {
    fs.rmSync(tmp, { force: true });
  } catch {}
  const r = reg(["export", REG_KEY, tmp, "/y"]);
  if (r.status !== 0 || !exists(tmp)) return false;
  fs.renameSync(tmp, dest);
  return true;
}

function importCred(credPath) {
  if (!exists(credPath)) return false;
  return reg(["import", credPath]).status === 0;
}

function liveAccount() {
  if (!slotExists()) return null;
  return fetchAccount(null);
}

// ---------- profile 管理 ----------

function listProfileNames() {
  ensureDirs();
  return fs
    .readdirSync(PROFILES, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .filter((n) => !n.startsWith("."))
    .sort();
}

function getCurrent() {
  try {
    return fs.readFileSync(CURRENT_FILE, "utf8").trim() || null;
  } catch {
    return null;
  }
}

function setCurrent(name) {
  fs.mkdirSync(ROOT, { recursive: true });
  fs.writeFileSync(CURRENT_FILE, name);
}

function clearCurrent() {
  try {
    fs.unlinkSync(CURRENT_FILE);
  } catch {}
}

function profileDir(name) {
  if (!name || !NAME_RE.test(name)) fail(`profile 名称不合法："${name}"（只允许字母数字、点、下划线、连字符）`);
  return path.join(PROFILES, name);
}

function mustProfile(name) {
  const dir = profileDir(name);
  if (!exists(dir)) fail(`profile "${name}" 不存在。`);
  return dir;
}

function updateMeta(dir, acc) {
  if (!acc.email) return;
  writeJson(path.join(dir, "meta.json"), {
    email: acc.email,
    alias_id: acc.aliasId,
    updated_at: new Date().toISOString(),
  });
}

/**
 * 切换/新增前，把“当前活的凭据”收进应该归属的 profile：
 *   1) 优先收进指针 profile（邮箱匹配时）
 *   2) 指针不匹配但别的 profile 记录的邮箱命中时，自动认领并纠正指针
 *   3) 都命不中 → mismatch，由调用方中止，避免凭据存错档案
 */
function findProfileByEmail(email) {
  for (const n of listProfileNames()) {
    const meta = readJson(path.join(PROFILES, n, "meta.json")) || {};
    if (meta.email === email) return n;
  }
  return null;
}

function safeCaptureCurrent(curName) {
  if (!slotExists()) return { status: "no-live" };
  const live = liveAccount();
  if (!live || !live.email) return { status: "no-live" };

  let target = null;
  if (curName && exists(path.join(PROFILES, curName, "meta.json"))) {
    const meta = readJson(path.join(PROFILES, curName, "meta.json")) || {};
    if (meta.email === live.email) target = curName;
  }
  if (!target) target = findProfileByEmail(live.email);
  if (!target) return { status: "mismatch", email: live.email };

  exportLive(path.join(PROFILES, target));
  updateMeta(path.join(PROFILES, target), live);
  if (getCurrent() !== target) setCurrent(target);
  return { status: "ok", profile: target };
}

function matchFailMsg(r, curNameHint) {
  return (
    `当前在线的邮箱（${r.email}）不属于任何已记录的 profile，为避免凭据存错档案已中止。\n` +
    `请先执行：am capture <名称>  把它归档，再继续。`
  );
}

// ---------- 子命令 ----------

async function cmdAdd(name, flags) {
  const dir = profileDir(name);
  if (exists(path.join(dir, "cred.reg")) && !flags.force) {
    fail(`profile "${name}" 已有凭据快照。若要重新登录覆盖，请加 --force`);
  }

  const cur = getCurrent();
  if (slotExists()) {
    const r = safeCaptureCurrent(cur);
    if (r.status === "mismatch") fail(matchFailMsg(r));
  }

  fs.mkdirSync(dir, { recursive: true });
  console.log(`为 profile "${name}" 开始 OAuth 登录，请在浏览器里完成授权……\n`);
  const r = runCli(["auth", "login"], dir);
  if (r.status !== 0) {
    fail(`\r\n登录未完成（exit ${r.status}）。可重新执行：am add ${name} --force`);
  }

  const acc = fetchAccount(dir);
  if (!exportLive(dir)) fail("登录成功但未能导出注册表凭据，请重试 am add " + name);
  updateMeta(dir, acc);
  setCurrent(name);
  console.log(`\n✓ profile "${name}" 已添加并成为当前邮箱：${acc.email || "(未能确认邮箱地址)"}`);
}

async function cmdCapture(name, flags) {
  const dir = profileDir(name);
  if (!slotExists()) fail("注册表里没有可归档的登录凭据（当前未登录）。请先 am add 或直接用 agently-cli auth login 登录。");
  if (exists(path.join(dir, "cred.reg")) && !flags.force) {
    fail(`profile "${name}" 已有凭据快照。若要用在线凭据覆盖，请加 --force`);
  }
  fs.mkdirSync(dir, { recursive: true });
  if (!exportLive(dir)) fail("导出注册表凭据失败。");
  const acc = fetchAccount(dir);
  updateMeta(dir, acc);
  if (!getCurrent()) setCurrent(name);
  console.log(`✓ 已把在线登录（${acc.email || "未知邮箱"}）归档为 profile "${name}"`);
}

async function cmdUse(name) {
  const dir = mustProfile(name);
  const cred = path.join(dir, "cred.reg");
  if (!exists(cred)) fail(`profile "${name}" 没有凭据快照（cred.reg）。它的登录可能已被顶掉，请重新 am add ${name} --force。`);

  const cur = getCurrent();
  if (cur === name) {
    const r = safeCaptureCurrent(cur);
    if (r.status === "mismatch") fail(matchFailMsg(r));
    const acc = fetchAccount(dir);
    console.log(`✓ 已经在 ${name}${acc.email ? `（${acc.email}）` : ""}，顺手把在线凭据刷新存档。`);
    return;
  }

  if (slotExists()) {
    const r = safeCaptureCurrent(cur);
    if (r.status === "mismatch") fail(matchFailMsg(r));
  }

  deleteSlot();
  if (!importCred(cred)) {
    fail(`导入 profile "${name}" 的凭据失败。注册表槽位现在是空的；恢复办法：am use <其他已存 profile> 或 am add ${name} --force 重新登录。`);
  }
  setCurrent(name);
  const acc = fetchAccount(dir);
  if (acc.email) updateMeta(dir, acc);
  console.log(`✓ 已切换到 ${name}${acc.email ? `（${acc.email}）` : ""}；裸 agently-cli 和 skill 也一起跟随。`);
}

function cmdList() {
  const names = listProfileNames();
  const cur = getCurrent();
  if (!names.length) {
    console.log("还没有任何 profile。");
    console.log("am add <名称>      新开登录并归档（例：am add 0736）");
    console.log("am capture <名称>  把当前在线登录归档（例：am capture 4072）");
    process.exit(0);
  }

  const live = liveAccount();

  const padW = (s, w) => {
    let width = 0;
    for (const ch of s) width += /[\u4e00-\u9fff\uff00-\uffef]/.test(ch) ? 2 : 1;
    return s + " ".repeat(Math.max(0, w - width));
  };

  console.log("");
  console.log(`  ${padW("名称", 16)}${padW("邮箱", 30)}${padW("凭据", 6)}标记`);
  for (const n of names) {
    const dir = path.join(PROFILES, n);
    const meta = readJson(path.join(dir, "meta.json")) || {};
    const hasCred = exists(path.join(dir, "cred.reg"));
    const marks = [];
    if (n === cur) marks.push("●当前");
    if (live && meta.email && live.email === meta.email) marks.push("●在线");
    console.log(`  ${padW(n, 16)}${padW(meta.email || "?", 30)}${padW(hasCred ? "✓" : "缺失", 6)}${marks.join(" ")}`);
  }
  console.log("");
  if (live && live.email) {
    const curMeta = cur ? readJson(path.join(PROFILES, cur, "meta.json")) || {} : {};
    const aligned = curMeta.email && live.email === curMeta.email;
    console.log(`当前在线：${live.email}${cur ? aligned ? `（与 profile "${cur}" 一致）` : `（与 profile "${cur}" 不一致，建议 am capture）` : "（未设置默认 profile）"}`);
  } else {
    console.log("当前注册表槽位：空（未登录）");
  }
  console.log("切换：am use <名称>（即时生效，无需重新授权）   单次指定：am -p <名称> <命令>");
}

function cmdCurrent() {
  const cur = getCurrent();
  if (!cur) {
    console.log("当前没有设置默认 profile。用 am use <名称> 切换。");
    return;
  }
  const meta = readJson(path.join(PROFILES, cur, "meta.json")) || {};
  const live = liveAccount();
  console.log(`当前 profile：${cur}${meta.email ? `（${meta.email}）` : ""}`);
  console.log(live && live.email ? `注册表在线邮箱：${live.email}` : "注册表在线邮箱：空");
}

async function cmdRm(name, flags) {
  const dir = profileDir(name);
  if (!exists(dir)) fail(`profile "${name}" 不存在`);
  if (!flags.yes) {
    if (!process.stdin.isTTY) fail("非交互环境删除 profile 需要加 -y");
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const ans = (await rl.question(`确认删除本地 profile "${name}"（含凭据快照）吗？(y/N) `)).trim().toLowerCase();
    rl.close();
    if (ans !== "y" && ans !== "yes") {
      console.log("已取消");
      return;
    }
  }
  fs.rmSync(dir, { recursive: true, force: true });
  if (getCurrent() === name) clearCurrent();
  console.log(`✓ 已删除本地 profile "${name}"`);
}

function cmdEnv(name) {
  const target = name || getCurrent();
  if (!target) fail("当前没有默认 profile，先 am use <名称>，或 am env <名称>");
  const dir = mustProfile(target);
  console.log(`# profile: ${target}`);
  console.log(`export AGENTLY_CLI_CONFIG_DIR='${dir}'`);
  console.log("");
  console.log("# PowerShell:");
  console.log(`$env:AGENTLY_CLI_CONFIG_DIR = '${dir}'`);
}

function cmdVersion() {
  console.log(`slotmail ${SLOTMAIL_VERSION} (am)`);
  console.log(`agently-cli: ${resolveCli()}`);
  console.log(`凭据槽位: ${REG_KEY}`);
}

function printHelp() {
  console.log(`slotmail ${SLOTMAIL_VERSION} (am) — agent 邮箱多账号切换器（凭据槽交换）

用法:
  am <agently-cli 命令...>          用当前邮箱透传执行 agently-cli
  am -p <名称> <命令...>            单次用指定邮箱执行，结束后自动切回原 profile
  am add <名称> [--force]           新开邮箱：OAuth 登录并将凭据归档为 profile
  am capture <名称> [--force]       把当前在线登录归档为 profile（同 am adopt）
  am use <名称>                     切换邮箱（导出旧槽位→导入新槽位，即时生效）
  am list                           查看所有 profile、在线邮箱、凭据状态
  am current                        显示当前 profile 与在线邮箱
  am env [名称]                     打印手动导出环境变量的方法
  am rm <名称> [-y]                 删除本地 profile
  am version                        版本信息

例:
  am add 0736          # 新登一个邮箱
  am capture 4072      # 收纳在线登录
  am list              # 全局概览
  am use 4072          # 瞬间切换，无需重新授权
  am +me               # 透传：查看当前邮箱
  am message +list     # 透传：收件箱

数据目录: ${ROOT}
凭据槽位: ${REG_KEY}
`);
}

// ---------- 入口 ----------

async function main() {
  let args = process.argv.slice(2);

  let profileOverride = null;
  if ((args[0] === "-p" || args[0] === "--profile") && args[1]) {
    profileOverride = args[1];
    args = args.slice(2);
  }

  const sub = args[0];
  if (sub === undefined || sub === "-h" || sub === "--help" || sub === "help") {
    printHelp();
    return;
  }
  if (sub === "-V" || sub === "-v" || sub === "--version" || sub === "version") {
    cmdVersion();
    return;
  }

  const flags = { yes: false, force: false };
  const rest = args.slice(1);
  for (const a of rest) {
    if (a === "-y" || a === "--yes") flags.yes = true;
    else if (a === "-f" || a === "--force") flags.force = true;
  }

  const isLocal = ["add", "capture", "adopt", "use", "list", "ls", "current", "rm", "remove", "env"].includes(sub);
  if (!isLocal) {
    // 透传给 agently-cli：-p 单次指定则先临时切换，结束后切回原 profile
    let dir = null;
    const cur = getCurrent();
    const prev = cur && exists(path.join(PROFILES, cur, "cred.reg")) ? cur : null;

    if (profileOverride) {
      const pdir = profileDir(profileOverride);
      const cred = path.join(pdir, "cred.reg");
      if (!exists(cred)) fail(`profile "${profileOverride}" 没有凭据快照，请先 am add ${profileOverride} --force。`);
      if (slotExists()) {
        const r = safeCaptureCurrent(cur);
        if (r.status === "mismatch") fail(matchFailMsg(r));
      }
      deleteSlot();
      if (!importCred(cred)) fail(`导入 profile "${profileOverride}" 凭据失败。`);
      dir = pdir;
    } else if (prev) {
      dir = path.join(PROFILES, cur);
    }

    const r = runCli(args, dir);

    // 收尾：命令可能触发 token 刷新，把在线凭据回写
    if (profileOverride && slotExists()) {
      exportLive(profileDir(profileOverride));
      // 单次执行结束，切回原 profile
      if (prev && prev !== profileOverride) {
        const pcred = path.join(PROFILES, prev, "cred.reg");
        deleteSlot();
        if (!importCred(pcred)) console.error(`警告：切回 ${prev} 失败，注册表槽位现在可能为空。`);
      }
    } else if (prev && slotExists()) {
      exportLive(path.join(PROFILES, prev));
    }
    process.exit(r.status === null ? 1 : r.status);
  }

  switch (sub) {
    case "add":
      if (!rest[0]) fail("用法: am add <名称>");
      await cmdAdd(rest[0], flags);
      break;
    case "capture":
    case "adopt":
      if (!rest[0]) fail("用法: am capture <名称>");
      await cmdCapture(rest[0], flags);
      break;
    case "use":
      if (!rest[0]) fail("用法: am use <名称>");
      await cmdUse(rest[0]);
      break;
    case "list":
    case "ls":
      cmdList();
      break;
    case "current":
      cmdCurrent();
      break;
    case "rm":
    case "remove":
      if (!rest[0]) fail("用法: am rm <名称> [-y]");
      await cmdRm(rest[0], flags);
      break;
    case "env":
      cmdEnv(rest[0]);
      break;
  }
}

main().catch((e) => {
  console.error(e && e.stack ? e.stack : String(e));
  process.exit(1);
});
