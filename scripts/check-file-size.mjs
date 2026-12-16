// 兼容入口：pre-commit 与 package.json 历史路径不变，规则单点在 check-size.mjs。
import { run } from "./check-size.mjs";

process.exitCode = run(process.argv.slice(2));
