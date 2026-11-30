# 爆款视频拆解工具

上传一段爆款视频 → 调大模型拆解成剧本、人物、场景、道具 → 生成人物三视图与场景/道具参考图，为后续复刻拍摄做准备。

线上地址：https://video-generator-20269.app.workbuddy.host/?sharecode=RHBA4YZLOU

## 技术栈

| 层 | 用什么 |
|---|---|
| 前端 | React 18 + Vite 6 + MUI 6 + Emotion，源码在 `source/` |
| 后端 | Node + Express，入口 `server.js`，用 `ffmpeg-static` 抽帧 |
| 存储 | 不用数据库，全部按会话落本地文件，在 `storage/<会话ID>/` |

模型走 OpenAI 兼容接口，默认豆包（火山方舟）。**Key 由每个使用者在页面里自己填**，存在浏览器 localStorage，代码里没有任何密钥。

## 目录结构

```
server.js                 后端全部接口
skills/                   剧本规范 md（拆解时注入提示词）
public/                   发布用的静态产物（构建后同步进来）
source/                   前端源码
  src/App.jsx             主壳：5 个步骤、模型配置弹框、一键全流程
  src/core/               api 封装、常量、下载工具
  src/components/         上传、拆解、结果、人物三视图、场景道具
storage/                  会话数据（git 忽略，不要提交）
```

## 本地跑起来

```bash
# 1. 装依赖（根目录是后端，source 是前端）
npm install
cd source && npm install && cd ..

# 2. 启动（后端同时托管 public 里的前端）
PORT=3085 node server.js   # 也可以 npm start，不加 PORT 时默认 3000
```

打开 http://localhost:3085 。

要改前端并热更新，另开一个终端跑 `cd source && npm run dev`，同时保持后端在 3085 运行。

## 改了前端必须重新构建

源码改动不会自动出现在 `public/`，不构建就发布等于没改：

```bash
cd source && npm run build
cd .. && rm -rf public/assets && cp -r source/dist/assets public/assets && cp source/dist/index.html public/index.html
```

## 发布

在 WorkBuddy 里说「更新发布」，或在分享面板点「更新」。**链接保持不变**，已经发出去的链接会打开新版本。

注意：线上版本不会跟着代码自动变，每次改完都要手动更新发布一次。

## 协作约定

- `main` 分支保持可用，各自开分支改：`feature/xxx`、`fix/xxx`
- 改动提 PR，合并前至少自测一遍完整流程（上传 → 拆解 → 三视图 → 场景 → 道具）
- **发布权收在一个账号上**，避免两个人各自发布互相覆盖
- 涉及提示词的改动（`server.js` 里的 `charSheetPrompt`、`assetPrompts`，以及 `skills/*.md`）影响出图效果，改动请在 PR 里附一张前后对比截图

## 不要提交的东西

- `storage/`：里面有真实上传的视频、抽帧、生成的图和剧本，属于用户数据
- 任何 API Key、`.env` 文件

`.gitignore` 已经处理了这两类，别用 `git add -f` 强行加进去。

## 已知待办

- 第 7 步「视频生成（Seedance）」目前是占位，未接入
- 出图尺寸对非常规比例依赖逐级回退，接第三方模型时需实测
