# Json编辑器（Lukit 插件）

遵循 [Lukit](https://github.com/taolito/lukit) Microsoft Fluent 2（WinUI 3）视觉规范打造的零依赖、纯离线 JSON / JSON5 编辑器与序列化插件，基于官方 `@taolito/lukit-plugin-sdk` 开发。

## 界面预览

### 源码视图（JSON5 注释兼容 · 对象/数组折叠 · 压缩复制预览）
![Json编辑器源码视图](docs/preview-main.png)

### 树形视图 & JSONPath 检索提取
![Json编辑器树形视图与JSONPath](docs/preview-tree.png)

### 内嵌 Fluent 2 插件设置（浅色冰霜模式 · 缩进配置）
![Json编辑器插件设置](docs/preview-settings.png)

## 核心功能

- **原生兼容 JSON5**：支持 `//` 单行注释、`/* */` 块级注释、尾随逗号、无引号键名、单引号字符串与十六进制数值，实时标注语法错误行列并支持一键定位。
- **源码视图代码块折叠**：行号槽自动识别多行 `{}` 对象与 `[]` 数组，支持单块或一键全部展开/收起，双击折叠行即可恢复直接编辑。
- **高频序列化一键复制**：支持**压缩复制**、**转义复制**（不覆盖编辑区原注释，底部提供只读预览抽屉）、**去转义**、**递归按键名排序（A → Z）**、**移除注释**及 **Unicode 编解码**。
- **树形浏览与宿主搜索联动**：在 Lukit 顶部搜索栏输入关键词即可实时高亮匹配，输入 `$.path` 可直接提取并复制目标 JSONPath 节点。
- **内嵌插件设置与云同步**：支持在插件设置中配置 `2 格 / 4 格 / Tab` 缩进（默认 `4 格`）、自动换行、预览抽屉与格式化自动排序，设置通过 Lukit `sync` API 自动同步，主题自动跟随宿主深浅色。

## 本地开发与打包

```bash
npm install
npm run dev      # 自动同步注册到本地 Lukit 并热重载
npm run pack     # 生成可导入 Lukit 插件商店的 ZIP 安装包与 SHA-256
```

## 快捷键

- `Ctrl+Shift+F`：格式化
- `Ctrl+Shift+M`：压缩复制
- `Ctrl+Shift+E`：转义复制
- `Esc`：关闭浮层 / 返回编辑 / 退出插件
