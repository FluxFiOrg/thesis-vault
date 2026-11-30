import { readFileSync, writeFileSync } from "node:fs";
import { marked } from "marked";

const src = new URL("../docs/BACKEND.md", import.meta.url);
const out = new URL("../prototype/backend.html", import.meta.url);
const body = marked.parse(readFileSync(src, "utf8"));

writeFileSync(
  out,
  `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ThesisVault — backend notes</title>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet">
<style>
body{margin:0;background:#121212;color:#e8e8e8;font:14px/1.7 Inter,-apple-system,"PingFang TC","Noto Sans TC",sans-serif;-webkit-font-smoothing:antialiased}
main{max-width:860px;margin:24px auto;background:#1a1a1a;border:1px solid #ffffff10;border-radius:16px;padding:32px 40px}
a{color:#00EC97}h1{font-size:24px;font-weight:600;margin:0 0 8px}h2{font-size:17px;font-weight:600;margin:32px 0 8px;padding-top:20px;border-top:1px solid #ffffff10}
code{font-family:"JetBrains Mono",monospace;font-size:12px;background:#ffffff10;padding:1px 5px;border-radius:4px}
pre{background:#212121;border:1px solid #ffffff10;border-radius:10px;padding:12px 14px;overflow:auto}pre code{background:none;padding:0}
table{width:100%;border-collapse:collapse;font-size:13px;margin:8px 0}th{text-align:left;color:#9b9b9b;font-weight:400}th,td{padding:8px 10px;border-top:1px solid #ffffff10;vertical-align:top}
li{margin:3px 0}strong{color:#fff;font-weight:600}.top{display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;font-size:12.5px;color:#9b9b9b}
</style>
</head>
<body><main><div class="top"><span>Generated from docs/BACKEND.md</span><a href="index.html">← Back to prototype</a></div>
${body}</main></body>
</html>
`,
);
console.log("wrote", out.pathname);
