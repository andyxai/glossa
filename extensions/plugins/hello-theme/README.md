# 墨绿夜间（纯数据主题示例）

演示 `contributes.themes`：不写代码，只声明配色。宿主把主题追加到阅读设置的主题选择器，
选中后写入阅读器外壳变量与 EPUB iframe 样式。

- 必需 token：`bg`、`surface`、`ink`、`inkMuted`、`line`、`accent`。
- 可选 token：`surface2`、`inkFaint`、`accentHover`、`accentSoft`、`warm`、`danger`、
  `dangerSoft`、`contentBg`、`contentInk`、`contentLink`；未声明的从 `dark` 对应的
  内置底色补齐。
- 颜色只接受 hex、`rgb()`／`rgba()`、`hsl()`／`hsla()` 与 `transparent`，不接受
  `url()` 等外部资源。
- 内置 id `light`／`sepia`／`dark` 不可占用。

打包后从「设置 → 能力与插件 → 第三方插件 → 安装插件包…」选择 zip（开发构建默认允许
手动安装）：

```sh
node scripts/plugin-pack.mjs extensions/plugins/hello-theme \
  --out extensions/plugins/hello-theme.glossa.zip
```

安装后自动热重载，不需要重启；阅读设置里的主题区会多出「墨绿夜间」。开发、打包与排错
细节见 [第三方插件开发指南](../../../docs/PLUGIN_DEVELOPER_GUIDE.md)。
