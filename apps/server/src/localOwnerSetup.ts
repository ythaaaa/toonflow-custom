import { isAbsolute, resolve } from "node:path";
import { emitKeypressEvents } from "node:readline";
import { createInterface } from "node:readline/promises";
import { env, stdin, stdout } from "node:process";
import { adminAccountSchema, createMultiTenant, passwordSchema } from "@toonflow/multi-tenant-auth";

async function ask(prompt: string) {
  const terminal = createInterface({ input: stdin, output: stdout });
  try { return await terminal.question(prompt); }
  finally { terminal.close(); }
}

async function askSecret(prompt: string) {
  if (!stdin.isTTY || typeof stdin.setRawMode !== "function" || !stdout.isTTY) {
    throw new Error("本地所有者初始化必须由部署者在交互式终端中运行");
  }
  emitKeypressEvents(stdin);
  stdin.setRawMode(true);
  stdin.resume();
  stdout.write(prompt);
  let value = "";
  try {
    return await new Promise<string>((resolve, reject) => {
      const onKey = (character: string, key: { name?: string; ctrl?: boolean; meta?: boolean }) => {
        if (key.ctrl && key.name === "c") {
          stdin.off("keypress", onKey);
          reject(new Error("已取消本地所有者初始化"));
        } else if (key.name === "return" || key.name === "enter") {
          stdin.off("keypress", onKey);
          resolve(value);
        } else if (key.name === "backspace") value = value.slice(0, -1);
        else if (!key.ctrl && !key.meta && character) value += character;
      };
      stdin.on("keypress", onKey);
    });
  } finally {
    stdin.setRawMode(false);
    stdout.write("\n");
  }
}

async function initializeLocalOwner() {
  if (!stdin.isTTY || !stdout.isTTY) throw new Error("本地所有者初始化必须由部署者在交互式终端中运行");

  const appDirectory = resolve(import.meta.dirname, "../../..");
  const dataDirectory = env.TOONFLOW_DATA_DIR ?? resolve(appDirectory, "data");
  if (!isAbsolute(dataDirectory)) throw new Error("TOONFLOW_DATA_DIR 必须是绝对路径");
  const control = createMultiTenant(dataDirectory);
  if (await control.isConfigured()) throw new Error("所有者身份已经初始化，拒绝重复设置");
  const confirmation = await ask("此操作会在当前本地部署创建唯一所有者。确认请输入 INIT LOCAL OWNER：");
  if (confirmation !== "INIT LOCAL OWNER") throw new Error("确认内容不匹配，未执行初始化");

  const userName = adminAccountSchema.parse((await ask("所有者账号：")).trim());
  const password = passwordSchema.parse(await askSecret("所有者密码（输入不回显）："));
  const passwordConfirmation = await askSecret("再次输入密码：");
  if (password !== passwordConfirmation) throw new Error("两次输入的密码不一致，未执行初始化");
  if (await control.isConfigured()) throw new Error("本地身份状态已改变，拒绝重复初始化");

  await control.setup(userName, password);
  console.log("本地所有者身份已初始化，多租户开关保持关闭。请在 Toonflow 中打开 #/multiTenant 并使用该账号登录。");
}

initializeLocalOwner().catch(error => {
  console.error(error instanceof Error ? error.message : "本地所有者初始化失败");
  process.exitCode = 1;
});
