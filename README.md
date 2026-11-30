# 爆款视频拆解工具

上传一段爆款视频 → 调大模型拆解成剧本、人物、场景、道具 → 生成人物三视图与场景/道具参考图 → 逐镜生成视频提示词 → 调 Seedance 出片。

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
  src/App.jsx             主壳：7 个步骤、模型配置弹框、一键全流程
  src/core/               api 封装、常量、下载工具
  src/components/         上传、拆解、结果、人物三视图、场景道具、分镜提示词、视频生成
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
- 改动提 PR，合并前至少自测一遍完整流程（上传 → 拆解 → 三视图 → 场景 → 道具 → 分镜提示词 → 视频）
- **发布权收在一个账号上**，避免两个人各自发布互相覆盖
- 涉及提示词的改动（`server.js` 里的 `charSheetPrompt`、`assetPrompts`，以及 `skills/*.md`）影响出图效果，改动请在 PR 里附一张前后对比截图

## 不要提交的东西

- `storage/`：里面有真实上传的视频、抽帧、生成的图和剧本，属于用户数据
- 任何 API Key、`.env` 文件

`.gitignore` 已经处理了这两类，别用 `git add -f` 强行加进去。

## 视频生成（第 7 步）

走火山方舟的**异步任务**接口，和图片生成不是同一个端点：

| 用途 | 接口 |
|---|---|
| 创建任务 | `POST {baseUrl}/contents/generations/tasks` |
| 查询任务 | `GET {baseUrl}/contents/generations/tasks/{id}` |
| 取视频 | 任务成功后下载 `content.video_url` 到 `storage/<sid>/clips/` |

要点：

- 视频模型名在「出图模型」弹框里单独填（默认 `doubao-seedance-2-5-260628`），地址与 Key 复用出图那套
- 官方返回的 `video_url` **24 小时过期**，所以拿到就立刻下载落地，页面播放走本地 `/api/clip_video`
- 前端每 6 秒轮询一次；关掉页面任务不会丢，回来接着查
- `ratio` 支持 16:9 / 9:16 / 1:1 / 4:3 / 21:9；`resolution` 支持 480p / 720p / 1080p；`duration` 4～30 秒
- 传首帧参考图时用的是 base64 data URI，若接口不认会**自动降级为纯文本重试一次**，并在页面提示

## 已知待办

- 出图尺寸对非常规比例依赖逐级回退，接第三方模型时需实测
- 视频暂不支持「用上一镜尾帧接下一镜」的连续生成（`return_last_frame` 未接入）
- 改 `server.js` 里的提示词会影响出片效果，改前建议先用 480p 试一条
