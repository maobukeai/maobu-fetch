import { readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("../src/", import.meta.url));
const tests = readdirSync(source, { recursive: true })
  .filter(name => name.endsWith(".test.ts"))
  .sort();
for (const name of tests) {
  const result = spawnSync(process.execPath, ["--import", "tsx", path.join(source, name)], { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`前端测试失败：${name}`);
}
console.log(`通过 ${tests.length} 个前端测试文件`);
