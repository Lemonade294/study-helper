# 学习助手 Study Helper

一个 **学习辅助型** 浏览器用户脚本（Tampermonkey 脚本）。它能识别网页上的题目，给你**引导式提示**和**完整解析**，帮你核对答案、整理错题。

> ⚠️ 定位说明：本工具**不会**自动填写答案、**不会**自动提交。它的目的是帮你理解题目、自己得出答案——不是替你交作业。

## 功能

- **识别题目**：自动扫描页面上的单选题、多选题、判断题、填空题、简答题
- **引导式提示**：只给方向性提示和知识点，不给答案（逼你先思考）
- **完整解析**：点击「解析」需要先确认"我试过了"，才给出解题思路、答案和理由
- **核对答案**：读取你在页面上填的答案，供你对照（不自动填）
- **错题本**：一键收录错题，本地保存，可导出 JSON
- **框选识别**：页面结构特殊时，手动选中题目文字也能添加
- **多模型支持**：DeepSeek / OpenAI / Kimi / 通义 / 本地 ollama 等任何 OpenAI 兼容接口

## 安装

1. 在浏览器安装 [Tampermonkey](https://www.tampermonkey.net/)（Chrome / Edge / Firefox 均可）
2. 点 Tampermonkey 图标 →「添加新脚本」→ 把 `study-helper.user.js` 的**全部内容**粘贴进去 → Ctrl+S 保存
3. 或者直接把 `.user.js` 文件拖进浏览器，Tampermonkey 会自动弹出安装页

## 配置 API Key（生成提示/解析必需）

1. 打开任意网页，点右下角 📖 按钮打开面板 →「设置」
2. 填写：
   - **API 接口地址**：默认 `https://api.deepseek.com/v1`（DeepSeek）
   - **API Key**：去对应平台申请
   - **模型名称**：默认 `deepseek-chat`
3. 保存

常用平台填法（均为 OpenAI 兼容）：

| 平台 | baseURL | model 示例 |
|------|---------|-----------|
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-chat` |
| OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini` |
| Kimi (月之暗面) | `https://api.moonshot.cn/v1` | `moonshot-v1-8k` |
| 通义千问 | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-plus` |
| 本地 Ollama | `http://localhost:11434/v1` | `llama3.1` |

> Key 只存在你本机浏览器里，解析请求由你的 Key 直接发到对应接口，不经过任何第三方中转。

## 使用

1. 打开题目页面，点右下角 📖
2. 点「**扫描题目**」→ 面板列出识别到的题目
3. 每道题：
   - **提示**：给方向性引导（不给答案）
   - **解析**：先想一遍、写出你的答案，再点（需确认"我试过了"）
   - **核对**：读你页面上的选择/填写，方便对照
   - **加入错题**：收录到错题本
   - **定位**：滚动到页面对应位置
4. 页面结构特殊识别不到时，用「**框选识别**」：先鼠标选中题目文字，再点按钮

## 本地测试

直接双击打开 `demo.html`（一个模拟题库页），安装脚本后扫描即可看到效果。也可以起个本地服务器：

```bash
cd study-helper
python -m http.server 8000
# 浏览器打开 http://localhost:8000/demo.html
```

## 常见题型识别适配

识别引擎是**通用启发式**，优先识别带 `radio` / `checkbox` 的标准题库页面。如果你常做的网站结构特殊（题目渲染成纯 `div`、选项没有 `input`），可以在脚本顶部的 `STEM_HINTS` 数组里加该网站的题目 class 名，或直接用「框选识别」兜底。

需要我针对某个具体网站做定制选择器，告诉我网址和页面结构即可。

## 文件说明

```
study-helper/
├── study-helper.user.js   核心脚本（粘贴到 Tampermonkey 即可）
├── demo.html              模拟题库演示页
└── README.md              本说明
```
