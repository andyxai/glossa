# 内置词典数据

本目录存放构建期生成的只读词典库：

- `wordnet.sqlite3`：Princeton WordNet 3.0（WordNet License）
- `cedict.sqlite3`：CC-CEDICT（源数据 CC BY-SA 4.0；本 sqlite 为改编库，同样按 CC BY-SA 4.0 分发，署名见仓库根目录 `NOTICE`）

词典库体积较大，不纳入版本控制。生成方式：

```bash
npm run dicts:fetch
npm run dicts:build
```

脚本与固定 sha256 见仓库根目录 `scripts/dicts/`。缺失数据时应用仍可启动，查词面板会提示“内置词典未安装”。
